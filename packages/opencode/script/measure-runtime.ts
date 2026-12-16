#!/usr/bin/env bun
/**
 * Phase 9 measurement: DSH runtime start latency and a bounded soak run.
 *
 * Usage (from packages/opencode):
 *   OCTO_DSH_BIN=<dsh>/lib/bin.js bunx --bun bun@1.3.13 run script/measure-runtime.ts [--soak-minutes 20]
 *
 * Isolation: a fresh `dshHome`, workspace and stub model provider under the
 * system temp directory; no user data, config or database is read or written.
 */
import { createServer } from "node:http"
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { execFileSync } from "node:child_process"
import os from "node:os"
import path from "node:path"

const DSH_BIN = process.env.OCTO_DSH_BIN
if (!DSH_BIN) throw new Error("OCTO_DSH_BIN must be set")

// Isolate every path the host would otherwise touch (data, config, state,
// cache, home and the database) before any runtime module is imported.
const isolated = await mkdtemp(path.join(os.tmpdir(), "octo-measure-env-"))
for (const dir of ["data", "config", "state", "cache", "home"]) {
  await mkdir(path.join(isolated, dir), { recursive: true })
}
process.env.XDG_DATA_HOME = path.join(isolated, "data")
process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
process.env.XDG_STATE_HOME = path.join(isolated, "state")
process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")

const soakArg = process.argv.indexOf("--soak-minutes")
const SOAK_MINUTES = soakArg === -1 ? 0 : Number(process.argv[soakArg + 1] ?? "0")
const PROFILE = "octo-measure"

const stub = createServer(async (req, res) => {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  void chunks
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
  const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
  send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
  send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "soak OK" } }] })
  send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
  res.write("data: [DONE]\n\n")
  res.end()
})
await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
const stubPort = (stub.address() as { port: number }).port

const root = await mkdtemp(path.join(os.tmpdir(), "octo-measure-"))
const dshHome = path.join(root, "dsh-home")
const workspace = path.join(root, "ws")
await mkdir(workspace, { recursive: true })
await chmod(root, 0o700)
await writeFile(
  path.join(workspace, "opencode.json"),
  JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    provider: {
      "octo-measure": {
        npm: "@ai-sdk/openai-compatible",
        name: "Octo Measure",
        options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "measure-key" },
        models: { "measure-model": { name: "Measure Model" } },
      },
    },
  }),
)

const profileDir = path.join(dshHome, "profiles", PROFILE)
await mkdir(path.join(profileDir, "node_modules", "@octo-agent-ai"), { recursive: true })
await writeFile(
  path.join(profileDir, "package.json"),
  JSON.stringify({
    name: `dsh-profile-${PROFILE}`,
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-sdk-app"] } },
  }),
)
await writeFile(path.join(profileDir, "cordis.yml"), "[]\n")
await writeFile(
  path.join(profileDir, "cordis.patch.yml"),
  [
    "- insert:",
    "    - id: session-controller",
    "      name: '@deepseek-ai/dsh-api-session-controller'",
    "",
    "    - id: workspace-controller",
    "      name: '@deepseek-ai/dsh-api-workspace-controller'",
    "",
    "    - id: octo-runtime",
    "      name: '@octo-agent-ai/dsh-runtime-plugin'",
    "",
    "    - id: octo-model-bridge",
    "      name: '@octo-agent-ai/dsh-model-bridge-plugin'",
    "",
  ].join("\n"),
)
const repoRoot = path.resolve(import.meta.dir, "..", "..", "..")
await symlink(path.join(repoRoot, "packages", "octo-runtime"), path.join(profileDir, "node_modules", "@octo-agent-ai", "dsh-runtime-plugin"))
await symlink(
  path.join(repoRoot, "packages", "octo-model-bridge"),
  path.join(profileDir, "node_modules", "@octo-agent-ai", "dsh-model-bridge-plugin"),
)

// The soak is a long-running process; fetch-debug and other INFO logs would
// dominate stdout and memory (R-56). Keep only warnings/errors from the logger.
const Log = await import("@opencode-ai/core/util/log")
await Log.init({ print: true, level: "ERROR" })

const { startModelBridge } = await import("../src/runtime/model-bridge")
const bridge = await startModelBridge({ directory: workspace, token: "measure-token" })
const { AgentRuntime } = await import("../src/runtime")

const start = async () =>
  AgentRuntime.start({
    dshBin: DSH_BIN,
    nodeBin: process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node",
    profile: PROFILE,
    dshHome,
    cwd: workspace,
    provider: "octo-measure",
    model: "measure-model",
    env: {
      PATH: "/usr/local/bin:/usr/bin:/bin",
      OCTO_MODEL_BRIDGE_URL: bridge.url,
      OCTO_MODEL_BRIDGE_TOKEN: "measure-token",
      OCTO_MODEL_BRIDGE_PROVIDERS: "octo-measure",
    },
  })

const rssKb = (pid: number | undefined) => {
  if (!pid) return 0
  try {
    return Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)]).toString().trim()) || 0
  } catch {
    return 0
  }
}

let failed: unknown
try {
// ── start latency ────────────────────────────────────────────────────────────
const latencies: number[] = []
for (let run = 0; run < 5; run++) {
  const began = Date.now()
  const runtime = await start()
  latencies.push(Date.now() - began)
  await runtime.dispose()
}
const sorted = [...latencies].sort((a, b) => a - b)
console.log("START_LATENCY_MS", JSON.stringify({ runs: latencies, median: sorted[2], min: sorted[0], max: sorted[4] }))

// ── soak ─────────────────────────────────────────────────────────────────────
if (SOAK_MINUTES > 0) {
  const deadline = Date.now() + SOAK_MINUTES * 60_000
  let turns = 0
  let failures = 0
  let restarts = 0
  let peakRssKb = 0
  let runtime = await start()
  try {
    while (Date.now() < deadline) {
      for (const index of [0, 1, 2]) {
        const sessionId = `ses_soak_${index}`
        try {
          await runtime.submit(sessionId, [{ type: "text", text: `soak turn ${turns}` }])
          // A hung wait must not stall the whole soak silently.
          await Promise.race([
            runtime.wait(sessionId),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error(`soak turn timed out after 5 minutes`)), 5 * 60_000),
            ),
          ])
          turns += 1
        } catch {
          failures += 1
        }
        peakRssKb = Math.max(peakRssKb, rssKb(runtime.pid))
      }
      if (turns > 0 && turns % 150 === 0) {
        await runtime.dispose()
        runtime = await start()
        restarts += 1
      }
    }
  } finally {
    await runtime.dispose()
  }
  console.log("SOAK", JSON.stringify({ minutes: SOAK_MINUTES, turns, failures, restarts, peakRssKb }))
  // A soak with failed turns is not a passed soak.
  if (failures > 0) {
    const soakError = new Error(`soak recorded ${failures} failed turn(s)`)
    failed = soakError
    console.error("MEASURE_FAILED", soakError.message)
  }
}
} catch (error) {
  failed = error
  console.error("MEASURE_FAILED", error instanceof Error ? error.message : String(error))
}

await bridge.close().catch(() => {})
await new Promise<void>((resolve) => stub.close(() => resolve()))
await rm(root, { recursive: true, force: true }).catch(() => {})
await rm(isolated, { recursive: true, force: true }).catch(() => {})
// The host keeps background handles alive; exit explicitly once the work is done.
process.exit(failed === undefined ? 0 : 1)
