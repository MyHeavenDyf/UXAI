#!/usr/bin/env bun
/**
 * R-56 recovery benchmark: how long (and how much memory) does a DSH restart
 * take to resume a session whose history has N turns?
 *
 * The review (work package A) asks for 1k / 10k / 25k / 50k turn points. This
 * script writes synthetic history through the same migration path used for
 * legacy import (no model calls), then restarts the runtime and measures
 * `session/resume` wall time and the DSH child's RSS.
 *
 * Usage (from packages/opencode):
 *   OCTO_DSH_BIN=<dsh>/lib/bin.js bun run script/benchmark-recovery.ts --turns 1000,10000
 */
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { execFileSync } from "node:child_process"
import os from "node:os"
import path from "node:path"

const DSH_BIN = process.env.OCTO_DSH_BIN
if (!DSH_BIN) throw new Error("OCTO_DSH_BIN must be set")
const NODE_BIN = process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node"
const arg = process.argv.indexOf("--turns")
const TURNS = (arg === -1 ? "1000" : (process.argv[arg + 1] ?? "1000"))
  .split(",")
  .map((value) => Number(value.trim()))
  .filter((value) => Number.isInteger(value) && value > 0)
const PROFILE = "octo-recovery"

const isolated = await mkdtemp(path.join(os.tmpdir(), "octo-recovery-env-"))
for (const dir of ["data", "config", "state", "cache", "home"]) {
  await mkdir(path.join(isolated, dir), { recursive: true })
}
process.env.XDG_DATA_HOME = path.join(isolated, "data")
process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
process.env.XDG_STATE_HOME = path.join(isolated, "state")
process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")

const root = await mkdtemp(path.join(os.tmpdir(), "octo-recovery-"))
const dshHome = path.join(root, "dsh-home")
const workspace = path.join(root, "ws")
await mkdir(workspace, { recursive: true })
const stub = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/event-stream" })
  res.end("data: [DONE]\n\n")
})
await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
const stubPort = (stub.address() as { port: number }).port
await writeFile(
  path.join(workspace, "opencode.json"),
  JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    provider: {
      "octo-bench": {
        npm: "@ai-sdk/openai-compatible",
        name: "Recovery Stub",
        options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "stub" },
        models: { "stub-model": { name: "stub" } },
      },
    },
  }),
)
const profile = path.join(dshHome, "profiles", PROFILE)
await mkdir(path.join(profile, "node_modules", "@octo-agent-ai"), { recursive: true })
await writeFile(
  path.join(profile, "package.json"),
  JSON.stringify({
    name: `dsh-profile-${PROFILE}`,
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-sdk-app"] } },
  }),
)
await writeFile(path.join(profile, "cordis.yml"), "[]\n")
await writeFile(
  path.join(profile, "cordis.patch.yml"),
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
await symlink(path.join(repoRoot, "packages", "octo-runtime"), path.join(profile, "node_modules", "@octo-agent-ai", "dsh-runtime-plugin"))
await symlink(path.join(repoRoot, "packages", "octo-model-bridge"), path.join(profile, "node_modules", "@octo-agent-ai", "dsh-model-bridge-plugin"))

const { startModelBridge } = await import("../src/runtime/model-bridge")
const bridge = await startModelBridge({ directory: workspace, token: "recovery-token" })
const { AgentRuntime } = await import("../src/runtime")
const start = () =>
  AgentRuntime.start({
    dshBin: DSH_BIN!,
    nodeBin: NODE_BIN,
    profile: PROFILE,
    dshHome,
    cwd: workspace,
    provider: "octo-bench",
    model: "stub-model",
    env: {
      PATH: "/usr/local/bin:/usr/bin:/bin",
      DSH_TELEMETRY_DISABLED: "1",
      OCTO_MODEL_BRIDGE_URL: bridge.url,
      OCTO_MODEL_BRIDGE_TOKEN: "recovery-token",
      OCTO_MODEL_BRIDGE_PROVIDERS: "octo-bench",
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

const rows = (sessionID: string, turns: number) => {
  const messages: Array<{ info: Record<string, unknown>; parts: Array<Record<string, unknown>> }> = []
  for (let index = 0; index < turns; index++) {
    const user = `msg_u_${index}`
    const assistant = `msg_a_${index}`
    messages.push({
      info: { id: user, sessionID, role: "user", time: { created: index * 2 } },
      parts: [{ id: `prt_u_${index}`, sessionID, messageID: user, type: "text", text: `turn ${index} question` }],
    })
    messages.push({
      info: { id: assistant, sessionID, role: "assistant", time: { created: index * 2 + 1 }, providerID: "stub", modelID: "stub" },
      parts: [{ id: `prt_a_${index}`, sessionID, messageID: assistant, type: "text", text: `turn ${index} answer` }],
    })
  }
  return messages
}

let runtime = await start()
for (const turns of TURNS) {
  const sessionID = `ses_recover_${turns}`
  const began = Date.now()
    const migrated = await runtime.control.migrate(
    { id: sessionID, directory: workspace, createdAt: 1 },
    rows(sessionID, turns),
  )
  const migrateMs = Date.now() - began
    await runtime.dispose()
    runtime = await start()
    const resumeBegan = Date.now()
    await runtime.resume(sessionID)
    const state = await runtime.control.state(sessionID)
  const resumeMs = Date.now() - resumeBegan
  await new Promise((resolve) => setTimeout(resolve, 1500))
  console.log(
    "RECOVERY " +
      JSON.stringify({
        turns,
        events: migrated.events,
        migrateMs,
        resumeMs,
        active: state.active === true,
        rssKb: rssKb(runtime.pid),
      }),
  )
  await runtime.dispose()
  runtime = await start()
}
await runtime.dispose()
bridge.close()
stub.close()

// The model bridge, the stub provider and the DSH child keep handles open, so
// the script used to finish its measurements and then sit there forever.
await runtime.dispose().catch(() => {})
await bridge.close().catch(() => {})
await new Promise<void>((resolve) => stub.close(() => resolve()))
process.exit(0)
