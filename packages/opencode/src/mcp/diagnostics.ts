import { AsyncLocalStorage } from "node:async_hooks"
import { createHash } from "node:crypto"
import { appendFileSync, lstatSync, mkdirSync, renameSync } from "node:fs"
import path from "node:path"
import { sql } from "drizzle-orm"
import type { Database } from "@/storage/db"
import type { MessageV2 } from "@/session/message-v2"

type Call = { sessionID: string; messageID: string; callID: string; tool: string; modelID?: string; providerID?: string; snapshot?: string }
const active = new AsyncLocalStorage<Call>()
const limit = 2 * 1024 * 1024
const tables = ["message", "part", "permission", "session_message", "event", "agent_tool_call"]

// Only emit protocol identifiers and derived facts. Never serialize input, result, Error or stderr directly.
function identifier(value: string) {
  return /^[a-z0-9_.:-]{1,128}$/i.test(value) && !/^(sk-|ghp_|github_pat_|eyJ)|token|secret|password|api[_-]?key/i.test(value)
    ? value : "[redacted]"
}

function write(stage: string, fields: () => object | undefined, call = active.getStore()) {
  const dir = process.env.OCTO_DIAGNOSTICS_DIR
  if (!dir?.trim()) return
  try {
    const payload = fields()
    if (!payload) return
    const ids = call && {
      sessionID: identifier(call.sessionID), messageID: identifier(call.messageID),
      callID: identifier(call.callID), tool: identifier(call.tool),
      modelID: call.modelID?.split("/").slice(0, 3).map(identifier).join("/"),
      providerID: call.providerID && identifier(call.providerID),
    }
    const header = { time: new Date().toISOString(), pid: process.pid, ...ids, stage }
    const line = JSON.stringify({ ...header, ...payload }) + "\n"
    const bounded = Buffer.byteLength(line) <= 4096 ? line : JSON.stringify({ ...header, omitted: true }) + "\n"
    const file = path.join(dir, "tool-trace.jsonl")
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (stat && !stat.isFile()) return
    if (!stat) mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (stat && stat.size + Buffer.byteLength(bounded) > limit) renameSync(file, path.join(dir, "tool-trace.1.jsonl"))
    appendFileSync(file, bounded, { mode: 0o600 })
  } catch {
    // Missing permissions, full disks, malformed MCP values, etc. must not change execution.
  }
}

function object(value: unknown) {
  return value && typeof value === "object" ? value as Record<string, unknown> : {}
}

const field = /^(?:fileKey|fileId|nodeIds?|node_ids?|file_key|pageId|frameId|componentId|projectId|designId|designUrl|url|link|id|ids|path|type|mode|format|depth|scale|params|arguments|tool_name|data|options|outputDir|outputPath|platform|language|framework)$/i

function shape(input: unknown) {
  const args = object(input)
  const keys = Object.keys(args)
  const fields = Object.fromEntries(keys.filter((key) => field.test(key)).slice(0, 24).map((key) => {
    const v = args[key]
    if (typeof v === "string") return [key, { type: "string", length: v.length, blank: !v.trim() }]
    if (Array.isArray(v)) return [key, { type: "array", length: v.length }]
    return [key, { type: v === null ? "null" : typeof v }]
  }))
  return { count: keys.length, fields }
}

// A database error can include the entire query, prompts, paths and credentials.
// Keep recognizable signatures, not substrings around arbitrary errors.
function issue(value: unknown) {
  if (typeof value !== "string") return
  const text = value.slice(0, 4096)
  if (/no such column:\s*(?:[\w.]+\.)?[\\"'`\[]*data\b/i.test(text)) return "no such column: data"
  return /no such column|no such table|has no column named|database is locked|database disk image is malformed|SQLITE_(?:ERROR|BUSY|CONSTRAINT|CORRUPT|READONLY|CANTOPEN)|SQLiteError|invalid params|invalid arguments|invalid input|missing required|not connected|connection closed|timeout|timed out|permission denied|unauthorized|aborted|cancelled|ECONNRESET|ECONNREFUSED|ENOENT|EACCES|EPIPE|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|CERT_HAS_EXPIRED|SELF_SIGNED_CERT_IN_CHAIN|EINTEGRITY|E40[134]|ETARGET|npm (?:err!|error) code|MCP error -?\d{1,6}/i.exec(text)?.[0]
}

function exception(value: unknown, depth = 0): object {
  const err = object(value)
  const stack = typeof err.stack === "string" ? err.stack.slice(0, 8192).split("\n").slice(1, 17) : []
  return {
    name: typeof err.name === "string" && /^(?:[A-Za-z]{0,32}Error|Error)$/.test(err.name) ? err.name : "unknown",
    code: typeof err.code === "number" ? err.code : issue(err.code),
    issue: issue(err.message ?? value),
    // Avoid emitting absolute paths and user-controlled stack messages.
    stack: stack.flatMap((line) => {
      const match = /(?:[/\\]|\s|\()([\w.-]{1,60}\.[cm]?[jt]sx?):(\d+):(\d+)\)?\s*$/.exec(line)
      if (!match) return []
      const file = /^(?:node-[a-zA-Z0-9_-]{6,20}|index|session|prompt|processor|diagnostics|db|sqlite|mcp|tool|core|client|protocol|calls|store|projectors|sync)(?:\.test)?\.[cm]?[jt]sx?$/.test(match[1]) ? match[1] : "frame"
      return [file + ":" + match[2] + ":" + match[3]]
    }).slice(0, 8),
    cause: depth < 2 && err.cause !== undefined ? exception(err.cause, depth + 1) : undefined,
  }
}

function summary(result: unknown) {
  const data = object(result)
  const content = Array.isArray(data.content) ? data.content : []
  const text = content.slice(0, 8).map((item) => object(item).text).filter((v) => typeof v === "string")
  const structured = object(data.structuredContent)
  const signatures = [...text, structured.error, structured.message, object(structured.error).message].map(issue)
  return {
    isError: data.isError === true,
    items: content.length,
    textLengths: text.map((v) => v.length),
    structured: data.structuredContent !== undefined,
    issue: signatures.find((v) => v && /column|table|database|sqlite/i.test(v)) ??
      (data.isError === true ? signatures.find(Boolean) : undefined),
  }
}

// Only the equality flag leaves memory. Do not persist even a digest of user data.
function snapshot(args: unknown) {
  try {
    return createHash("sha256").update(JSON.stringify(args)).digest("hex")
  } catch {
    return undefined
  }
}

export function start(ids: Call, args: unknown) {
  if (!process.env.OCTO_DIAGNOSTICS_DIR?.trim()) return
  const call = { ...ids, snapshot: snapshot(args) }
  let stage = "mcp.request"
  write(stage, () => ({ args: shape(args) }), call)
  return {
    call,
    step(next: "plugin.before" | "permission" | "execute" | "plugin.after" | "postprocess" | "mcp.return", value?: unknown) {
      stage = next
      write(stage, () => {
        if (next === "permission") return { args: shape(value) }
        if (next === "plugin.after") return summary(value)
        if (next === "mcp.return") return {
          length: typeof object(value).output === "string" ? String(object(value).output).length : 0,
          truncated: object(object(value).metadata).truncated === true,
          mcpIsError: object(object(value).metadata).mcpIsError === true,
        }
        return {}
      }, call)
    },
    failed(error: unknown) {
      write(stage + ".error", () => ({ error: exception(error) }), call)
    },
  }
}

export function run<T>(trace: ReturnType<typeof start>, execute: () => T): T {
  return trace ? active.run(trace.call, execute) : execute()
}

export function send(server: string, name: string, args: unknown, schema: unknown) {
  write("client.callTool.request", () => {
    const required = object(schema).required
    const missing = Array.isArray(required) ? required.slice(0, 24).filter((k) =>
      typeof k === "string" && !Object.hasOwn(object(args), k),
    ).map((k) => field.test(k) ? k : "[other]") : []
    const original = active.getStore()?.snapshot
    return {
      server: identifier(server), name: identifier(name), args: shape(args), missing,
      argsUnchanged: original === undefined ? undefined : original === snapshot(args),
    }
  })
}

export function receive(result: unknown) {
  write("client.callTool.response", () => summary(result))
}

export function clientError(error: unknown) {
  write("client.callTool.error", () => ({ error: exception(error) }))
}

export function stderr(server: string, chunk: Buffer) {
  if (server !== "octo-d2c") return
  write("mcp.stderr", () => {
    const signature = issue(chunk.subarray(0, 4096).toString())
    return signature ? { server, issue: signature, bytes: chunk.length } : undefined
  })
}

export function connecting(server: string, command: string[], timeout: number) {
  if (server !== "octo-d2c") return
  write("mcp.connect.start", () => ({
    server, timeout, npx: /^npx(?:\.cmd)?$/i.test(command[0]),
    packageVersion: command.join(" ").match(/octo-mcp-(\d+\.\d+\.\d+)\.tgz/)?.[1],
  }))
}

export function connected(server: string, version: () => string | undefined) {
  if (server !== "octo-d2c") return
  write("mcp.connect.success", () => ({ server, version: version()?.match(/^\d+\.\d+\.\d+/)?.[0] }))
}

export function startupError(server: string, stage: "mcp.connect.error" | "mcp.tools.error", error: unknown) {
  if (server !== "octo-d2c") return
  write(stage, () => ({ server, error: exception(error) }))
}

export function tools(server: string, entries: { name: string }[]) {
  if (server !== "octo-d2c") return
  write("mcp.tools", () => ({
    server, count: entries.length, tools: entries.slice(0, 24).map((v) => identifier(v.name)),
  }))
}

export function persisted(part: MessageV2.ToolPart, error?: unknown) {
  write(error === undefined ? "part.persisted" : "part.persist.error", () => ({
    status: part.state.status,
    mcpIsError: part.state.status === "completed" && part.state.metadata?.mcpIsError === true,
    issue: part.state.status === "error" ? issue(part.state.error) : undefined,
    error: error === undefined ? undefined : exception(error),
  }), part)
}

export function schema(db: Database.TxOrDb) {
  write("sqlite.schema", () => ({
    tables: Object.fromEntries(tables.map((table) => {
      const rows = db.all<{ name: string }>(sql.raw("PRAGMA table_info(" + table + ")"))
      return [table, { columns: rows.length, hasData: rows.some((column) => column.name === "data") }]
    })),
  }))
}

export function sqliteError(stage: "sqlite.prepare.error" | "sqlite.exec.error", error: unknown) {
  write(stage, () => ({ error: exception(error) }))
}

export * as MCPDiagnostics from "./diagnostics.ts"
