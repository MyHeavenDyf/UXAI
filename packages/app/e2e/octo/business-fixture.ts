/**
 * Fixture for the business cases: one throw-away root with the D1–D5 datasets, an isolated
 * profile, and — for controlled replay (B) — a scripted OpenAI-compatible model on 127.0.0.1
 * that drives DSH tools deterministically. Real-model runs (A) use the same datasets and the
 * authorised provider instead; nothing but the model differs.
 *
 * Node-compatible: runs in the Playwright worker.
 */
import { createServer, type ServerResponse } from "node:http"
import { execFileSync } from "node:child_process"
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { once } from "node:events"
import { tmpdir } from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { createD1, createD2, createD3, createD5, removeDataset, type D1, type D2, type D3, type D5 } from "./datasets"
import { ASKS_FOR_WRITES, realModelConfig, realModelEnv, resolveRealModel, type RealModel } from "./real-model"

export const DSH_VERSION = "0.4.0-rc.2"
export const REPLAY_PROVIDER = "octo-test"
export const REPLAY_MODEL = "test-model"

export type ToolCall = { name: string; args: Record<string, unknown> }
export type Fault =
  /** Answer with an HTTP error status (401, 402, 403, 503 …). */
  | { kind: "status"; code: number }
  /** HTTP 200 with an error object inside the stream. */
  | { kind: "embedded"; code: number; message: string }
  /** Send `after` text chunks, then destroy the connection. */
  | { kind: "cut"; after: number }
  /** Send the text and end without a finish reason. */
  | { kind: "eof" }
  /** Never answer until the gate resolves (stop-while-waiting cases). */
  | { kind: "hang" }

export type Step =
  | { call: ToolCall | ToolCall[]; gate?: () => Promise<void> }
  | { text: string; chunks?: number; chunkDelayMs?: number; gate?: () => Promise<void>; holdAfter?: number }
  | { fault: Fault; text?: string; gate?: () => Promise<void> }

export type Script = {
  steps: Step[]
  /** Final answer after a refused tool call; the turn ends there. */
  onDenied?: string
  /** Steps used when a later turn reaches the same index again (an explicit re-send). */
  again?: Record<number, Step[]>
}

export type ModelEvent = {
  at: number
  tag: string
  index: number
  attempt: number
  model: string
  kind: "tools" | "text" | "fault" | "aux"
  detail: string
}

type Message = { role: string; content?: unknown; tool_call_id?: string; tool_calls?: { id?: string }[] }

const textOf = (content: unknown) => (typeof content === "string" ? content : JSON.stringify(content ?? ""))
const TAG = /\b([A-Z][A-Z0-9]{1,15})-([0-9a-f]{8})\b/
const DENIED = /not authorized|Command not authorized|未授权|denied|rejected|Previous outcome unknown|Interrupted operation/i

/** Run id of one scripted conversation: the tag names the script, the suffix keeps it unique. */
export const runId = (tag: string) => `${tag}-${randomUUID().replace(/-/g, "").slice(0, 8)}`

export async function businessFixture(input: {
  mode: "A" | "B"
  /** Permission rules for the isolated profile; writes and shell ask by default. */
  permission?: Record<string, string>
  /** Extra providers for model-switching cases: id -> model id. */
  extraModels?: Record<string, string>
}) {
  const dsh = path.resolve(process.env.OCTO_DSH_BIN ?? "../desktop/runtime/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js")
  const node = process.env.OCTO_NODE_BIN || path.resolve("../desktop/runtime/node/bin/node")
  const sdk = path.resolve(process.env.OPENCODE_PLUGIN_SDK_DIR || "../desktop/resources/plugin-sdk")
  const actual = JSON.parse(await readFile(path.resolve(dsh, "../../package.json"), "utf8")).version as string
  if (actual !== DSH_VERSION) throw new Error("Unexpected DSH " + actual)
  const real: RealModel | null = input.mode === "A" ? resolveRealModel() : null
  if (input.mode === "A" && !real) throw new Error("A 类执行需要授权真实模型凭据")
  const root = await mkdtemp(path.join(await realpath(tmpdir()), "octo-biz-"))
  const d1 = await createD1(root)
  const d2 = await createD2(d1.a)
  const d3 = await createD3(root)
  const d5 = await createD5(root)
  const events: ModelEvent[] = []
  const scripts = new Map<string, Script>()
  const attempts = new Map<string, number>()
  const entries = new Map<string, number>()
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    OPENCODE_TEST_HOME: root,
    OPENCODE_PLUGIN_SDK_DIR: sdk,
    XDG_CONFIG_HOME: path.join(root, "config"),
    XDG_DATA_HOME: path.join(root, "data"),
    XDG_STATE_HOME: path.join(root, "state"),
    XDG_CACHE_HOME: path.join(root, "cache"),
    OPENCODE_DB: path.join(root, "data", "octo.db"),
    OPENCODE_RUNTIME: "dsh",
    OPENCODE_RUNTIME_DSH_BIN: dsh,
    OPENCODE_RUNTIME_NODE_BIN: node,
    OPENCODE_RUNTIME_PROFILE: "octo",
    OPENCODE_RUNTIME_DSH_HOME: path.join(root, "dsh"),
    OPENCODE_RUNTIME_PROVIDER: real ? real.provider : REPLAY_PROVIDER,
    OPENCODE_RUNTIME_MODEL: real ? real.model : REPLAY_MODEL,
    OCTO_DISABLE_MEMORY: "1",
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
    ...(real ? realModelEnv(real) : {}),
  }
  await mkdir(path.join(env.XDG_CONFIG_HOME, "opencode"), { recursive: true })
  await mkdir(env.XDG_DATA_HOME, { recursive: true })
  const replayProvider = {
    npm: "@ai-sdk/openai-compatible",
    name: "Octo Test",
    options: { baseURL: "", apiKey: "test-key" },
    models: Object.fromEntries(
      [REPLAY_MODEL, ...Object.values(input.extraModels ?? {})].map((model) => [model, { name: model }]),
    ),
  }
  const config = real
    ? realModelConfig(real)
    : {
        model: `${REPLAY_PROVIDER}/${REPLAY_MODEL}`,
        mcp: Object.fromEntries(["octo-d2c", "uxr-tool", "pixso"].map((name) => [name, { enabled: false }])),
        enabled_providers: [REPLAY_PROVIDER],
        permission: input.permission ?? ASKS_FOR_WRITES,
        provider: { [REPLAY_PROVIDER]: replayProvider },
      }
  const configFile = path.join(env.XDG_CONFIG_HOME, "opencode", "opencode.json")
  const server = createServer(async (req, res) => {
    if (req.url !== "/v1/chat/completions") return res.writeHead(404).end()
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = JSON.parse(Buffer.concat(chunks).toString()) as {
      model: string
      stream?: boolean
      messages: Message[]
      tools?: { function: { name: string } }[]
    }
    const messages = body.messages ?? []
    const all = messages.map((message) => textOf(message.content)).join("\n")
    // The DSH loop appends its own system-reminder turn, so the prompt is the latest user
    // message that carries a run id, not necessarily the last user message.
    const user = [...messages].reverse().find((message) => message.role === "user" && TAG.test(textOf(message.content)))
    const userText = textOf(user?.content)
    const aux = (kind: string, detail: string) => events.push({ at: Date.now(), tag: "-", index: -1, attempt: 1, model: body.model, kind: "aux", detail: `${kind}: ${detail}` })
    const reply = (content: string) => {
      res.writeHead(200, { "content-type": "text/event-stream" })
      res.write("data: " + JSON.stringify({ id: "aux", object: "chat.completion.chunk", model: body.model, created: 1, choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] }) + "\n\n")
      res.write("data: " + JSON.stringify({ id: "aux", object: "chat.completion.chunk", model: body.model, created: 1, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) + "\n\n")
      res.end("data: [DONE]\n\n")
    }
    // Non-conversation requests of the host: title, memory extraction, compaction.
    if (all.includes("Generate the session title")) return reply("Session")
    const tail = textOf([...messages].reverse().find((message) => message.role === "user")?.content)
    if (/只输出 JSON 数组/.test(tail)) return reply("[]")
    if (tail.includes("CONTEXT CHECKPOINT COMPACTION")) return reply("## 摘要\n\n已保留的目标、文件与约束。")
    // The run id is written at the end of the prompt; a file name may contain an earlier one.
    const match = [...userText.matchAll(new RegExp(TAG.source, "g"))].at(-1) ?? null
    const script = match ? scripts.get(match[1]!) : undefined
    if (!match || !script || !body.tools?.length) {
      aux("unmatched", userText.slice(0, 120))
      return reply("[]")
    }
    const tag = match[1]!
    const prefix = `call_${tag}_`
    // Only this conversation's tool results count: an earlier turn's refusal must not deny a new turn.
    const done = new Set(
      messages
        .filter((message) => message.role === "tool" && message.tool_call_id?.startsWith(prefix))
        .map((message) => Number(message.tool_call_id!.slice(prefix.length).split("_")[0])),
    )
    const index = done.size ? Math.max(...done) + 1 : 0
    const key = `${tag}/${index}/${body.model}`
    const attempt = (attempts.set(key, (attempts.get(key) ?? 0) + 1), attempts.get(key)!)
    // A completed step reached again by a later turn (the user re-sent) takes its `again` entry.
    const entry = entries.get(key) ?? 0
    const again = script.again?.[index]
    const lastTool = [...messages].reverse().find((message) => message.role === "tool" && message.tool_call_id?.startsWith(prefix))
    const denied = Boolean(lastTool && DENIED.test(textOf(lastTool.content)))
    const step: Step | undefined = denied
      ? { text: script.onDenied ?? "操作未获授权，未执行。" }
      : again && entry > 0
        ? (again[entry - 1] ?? again.at(-1))
        : script.steps[index]
    const record = (kind: ModelEvent["kind"], detail: string) => events.push({ at: Date.now(), tag, index, attempt, model: body.model, kind, detail })
    const meta = { id: "chatcmpl-" + randomUUID(), object: "chat.completion.chunk", model: body.model, created: Math.floor(Date.now() / 1000) }
    const send = (delta: unknown, finish_reason: string | null) => res.write("data: " + JSON.stringify({ ...meta, choices: [{ index: 0, delta, finish_reason }] }) + "\n\n")
    if (!step) return reply("[]")
    if (!("fault" in step)) entries.set(key, entry + 1)
    if ("fault" in step && attempt === 1) {
      await step.gate?.()
      const fault = step.fault
      record("fault", fault.kind + ("code" in fault ? " " + fault.code : ""))
      if (fault.kind === "status") {
        res.writeHead(fault.code, { "content-type": "application/json" })
        return res.end(JSON.stringify({ error: { message: "cause-" + fault.code, code: fault.code } }))
      }
      res.writeHead(200, { "content-type": "text/event-stream" })
      if (fault.kind === "embedded") return res.end(`data: ${JSON.stringify({ error: { code: fault.code, message: fault.message } })}\n\n`)
      if (fault.kind === "hang") return
      res.flushHeaders()
      const text = step.text ?? ""
      const parts = text.length ? text.match(/.{1,8}/gs) ?? [] : []
      if (fault.kind === "cut") {
        parts.slice(0, fault.after).forEach((part) => send({ role: "assistant", content: part }, null))
        return res.write("", () => setTimeout(() => res.destroy(), 200))
      }
      parts.forEach((part) => send({ role: "assistant", content: part }, null))
      return res.end()
    }
    if ("call" in step) {
      await step.gate?.()
      const calls = Array.isArray(step.call) ? step.call : [step.call]
      const available = calls.filter((call) => body.tools!.some((tool) => tool.function.name === call.name))
      if (available.length !== calls.length) {
        record("fault", "tool not offered: " + calls.filter((call) => !available.includes(call)).map((call) => call.name).join(","))
        return reply("[]")
      }
      record("tools", calls.map((call) => `${call.name} ${JSON.stringify(call.args).slice(0, 200)}`).join(" | "))
      res.writeHead(200, { "content-type": "text/event-stream" })
      send(
        {
          role: "assistant",
          tool_calls: calls.map((call, position) => ({
            index: position,
            id: `${prefix}${index}_${entry}_${position}`,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          })),
        },
        null,
      )
      send({}, "tool_calls")
      return res.end("data: [DONE]\n\n")
    }
    // A step with holdAfter streams first and waits at its hold point; any other gate waits up front.
    if (!("holdAfter" in step) || step.holdAfter === undefined) await step.gate?.()
    const text = ("text" in step ? step.text : undefined) ?? ""
    const chunkCount = "chunks" in step ? step.chunks : undefined
    const chunkDelayMs = "chunkDelayMs" in step ? step.chunkDelayMs : undefined
    record("text", text.slice(0, 200))
    res.writeHead(200, { "content-type": "text/event-stream" })
    const parts = chunkCount ? (text.match(new RegExp(`.{1,${Math.ceil(text.length / chunkCount)}}`, "gs")) ?? [text]) : [text]
    for (let index = 0; index < parts.length; index++) {
      // holdAfter pauses the stream after that many chunks until the driver releases the gate.
      if ("holdAfter" in step && step.holdAfter !== undefined && index === step.holdAfter) await step.gate?.()
      send({ role: "assistant", content: parts[index] }, null)
      if (chunkDelayMs) await new Promise((resolve) => setTimeout(resolve, chunkDelayMs))
    }
    send({}, "stop")
    res.end("data: [DONE]\n\n")
  })
  const close = async () => {
    const stopped = new Promise<void>((resolve) => server.close(() => resolve()))
    server.closeAllConnections()
    await stopped
    await removeDataset(root)
  }
  try {
    if (!real) {
      server.listen(0, "127.0.0.1")
      await once(server, "listening")
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("missing port")
      replayProvider.options.baseURL = "http://127.0.0.1:" + address.port + "/v1"
    }
    await writeFile(configFile, JSON.stringify(config, null, 2))
    for (const dir of [d1.a, d1.b]) execFileSync("git", ["init", "-q"], { cwd: dir, env })
    return {
      root,
      id: runId("RUN"),
      mode: input.mode,
      model: real ? `${real.provider}/${real.model}` : `${REPLAY_PROVIDER}/${REPLAY_MODEL}`,
      real,
      d1,
      d2,
      d3,
      d5,
      profile: path.join(root, "profile"),
      migrationSource: path.join(root, "migration-source"),
      configFile,
      env,
      events,
      scripts,
      /** Registers a scripted conversation; the tag must match the run id used in the prompt. */
      script: (tag: string, script: Script) => scripts.set(tag, script),
      /** Number of model attempts recorded for a tag (all steps). */
      attempts: (tag: string) => events.filter((event) => event.tag === tag).length,
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}

export type BusinessFixture = Awaited<ReturnType<typeof businessFixture>>

/** Streams `text` in `chunks` pieces; used by the streaming cases. */
export const streamed = (text: string, chunks: number, chunkDelayMs: number): Step => ({ text, chunks, chunkDelayMs })

export type { D1, D2, D3, D5, ServerResponse }
