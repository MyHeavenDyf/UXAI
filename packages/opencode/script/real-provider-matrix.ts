#!/usr/bin/env bun
/**
 * Real-provider model matrix (task book M6: DeepSeek / GLM / other providers,
 * reasoning toggle, streaming, tools).
 *
 * Reads the user's own opencode configuration for provider endpoints and keys
 * — nothing is printed, logged or committed — and drives real DSH turns
 * through the product path for each selected model:
 *
 *   1. basic turn      — "reply with exactly MATRIX_OK"
 *   2. tool turn       — run `echo matrix-tool-ok` with the bash tool
 *   3. reasoning turn  — only when the config declares the model as reasoning
 *
 * Usage (from packages/opencode):
 *   OCTO_DSH_BIN=<dsh>/lib/bin.js OCTO_NODE_BIN=<node 24> \
 *     bunx --bun bun@1.3.13 run script/real-provider-matrix.ts [--models a,b]
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const arg = (name: string) => {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}
const ONLY = arg("--models")?.split(",").map((value) => value.trim()).filter(Boolean)

const isolated = await mkdtemp(path.join(os.tmpdir(), "octo-matrix-env-"))
for (const dir of ["data", "config", "state", "cache", "home"]) {
  await mkdir(path.join(isolated, dir), { recursive: true })
}
process.env.XDG_DATA_HOME = path.join(isolated, "data")
process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
process.env.XDG_STATE_HOME = path.join(isolated, "state")
process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")
// The matrix must not read the user's real data dir for anything else.
process.env.OPENCODE_RUNTIME = "dsh"
process.env.OPENCODE_RUNTIME_DSH_BIN = process.env.OCTO_DSH_BIN
process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(await mkdtemp(path.join(os.tmpdir(), "octo-matrix-dsh-")), "home")
process.env.OPENCODE_RUNTIME_PROFILE = "octo"
process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? "node"

/** The user's global opencode config (JSONC), read for provider endpoints and keys. */
async function readGlobalConfig() {
  const file = path.join(os.homedir(), ".config", "opencode", "opencode.jsonc")
  const raw = await readFile(file, "utf8")
  const withoutComments = raw.replace(/^\s*\/\/.*$/gm, "")
  return JSON.parse(withoutComments) as {
    provider?: Record<string, { npm?: string; name?: string; options?: Record<string, string>; models?: Record<string, Record<string, unknown>> }>
  }
}

const config = await readGlobalConfig()
const providers = config.provider ?? {}

/** Models to exercise: every configured model of the selected providers. */
const selected: Array<{ provider: string; model: string; baseURL?: string; reasoning: boolean }> = []
for (const [providerID, provider] of Object.entries(providers)) {
  if (ONLY && !ONLY.some((value) => value === providerID || value.startsWith(`${providerID}/`))) continue
  for (const [modelID, model] of Object.entries(provider.models ?? {})) {
    if (ONLY && !ONLY.includes(providerID) && !ONLY.includes(`${providerID}/${modelID}`)) continue
    selected.push({
      provider: providerID,
      model: modelID,
      baseURL: provider.options?.baseURL,
      reasoning: model?.reasoning === true || (model as { capabilities?: { reasoning?: boolean } })?.capabilities?.reasoning === true,
    })
  }
}
if (selected.length === 0) throw new Error("no models selected from the global opencode config")

const root = await mkdtemp(path.join(os.tmpdir(), "octo-matrix-"))
const workspace = path.join(root, "ws")
await mkdir(workspace, { recursive: true })
// The workspace config carries the same provider definitions (including keys);
// it lives in a temp directory and is deleted at the end. Keys are never
// printed or logged.
await writeFile(
  path.join(workspace, "opencode.json"),
  JSON.stringify({ $schema: "https://opencode.ai/config.json", provider: providers }),
  { mode: 0o600 },
)

const Log = await import("@opencode-ai/core/util/log")
await Log.init({ print: true, level: "ERROR" })
const { createRuntimeSession, promptRuntimeSession, getRuntimeSessionMessages } = await import("../src/runtime/session-view")
const { stopRuntime } = await import("../src/runtime/service")

const rows: Array<Record<string, unknown>> = []
for (const entry of selected) {
  const row: Record<string, unknown> = { provider: entry.provider, model: entry.model, reasoning: entry.reasoning }
  try {
    const session = await createRuntimeSession({ directory: workspace, title: `matrix ${entry.model}` })
    const route = { provider: entry.provider, model: entry.model }

    const began = Date.now()
    await promptRuntimeSession(session.id, [{ type: "text", text: "Reply with exactly this text and nothing else: MATRIX_OK" }], { route })
    const basicMs = Date.now() - began
    const basicRows = (await getRuntimeSessionMessages(session.id)) ?? []
    const basicText = basicRows
      .filter((message) => message.info.role === "assistant")
      .flatMap((message) => message.parts)
      .filter((part) => part.type === "text")
      .map((part) => String((part as { text?: string }).text ?? ""))
      .join("")
    row.basic = basicText.includes("MATRIX_OK") ? "ok" : `unexpected: ${basicText.slice(0, 60)}`
    row.basicMs = basicMs

    const toolBegan = Date.now()
    await promptRuntimeSession(
      session.id,
      [{ type: "text", text: "Use the bash tool to run exactly: echo matrix-tool-ok . Then reply with the tool output." }],
      { route },
    )
    const toolRows = (await getRuntimeSessionMessages(session.id)) ?? []
    const toolParts = toolRows.flatMap((message) => message.parts).filter((part) => part.type === "tool")
    const toolText = toolRows
      .filter((message) => message.info.role === "assistant")
      .flatMap((message) => message.parts)
      .filter((part) => part.type === "text")
      .map((part) => String((part as { text?: string }).text ?? ""))
      .join("")
    row.tool = toolParts.length > 0 && toolText.includes("matrix-tool-ok") ? "ok" : `no tool evidence (parts=${toolParts.length})`
    row.toolMs = Date.now() - toolBegan

    if (entry.reasoning) {
      await promptRuntimeSession(
        session.id,
        [{ type: "text", text: "Think step by step, then reply with exactly: REASONING_OK" }],
        { route },
      )
      const reasoningRows = (await getRuntimeSessionMessages(session.id)) ?? []
      const reasoningParts = reasoningRows.flatMap((message) => message.parts).filter((part) => part.type === "reasoning")
      row.reasoning = reasoningParts.length > 0 ? "ok" : "no reasoning parts"
    }
  } catch (error) {
    row.error = String((error as { message?: string } | undefined)?.message ?? error).slice(0, 200)
  }
  rows.push(row)
  console.log("MATRIX", JSON.stringify(row))
  // One runtime per route is kept by the service; stop it so the next model
  // starts clean and the machine does not accumulate processes.
  await stopRuntime().catch(() => {})
}

const ok = rows.filter((row) => row.basic === "ok").length
console.log("MATRIX_SUMMARY", JSON.stringify({ models: rows.length, basicOk: ok, toolOk: rows.filter((row) => row.tool === "ok").length }))

await rm(root, { recursive: true, force: true }).catch(() => {})
await rm(isolated, { recursive: true, force: true }).catch(() => {})
process.exit(0)
