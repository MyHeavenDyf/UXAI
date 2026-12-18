import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { resetDatabase } from "../fixture/db"

/**
 * M10-0-1 acceptance (AT-01, injection 2): a runtime that fails to start is a
 * failed query, not a proven absence.
 *
 * The DSH binary of this suite exits before it prints the control-plane
 * handshake, so the host cannot ask anything about the session. A stop that
 * reports `no-runtime` here authorizes an `rmSync` of a log this host never
 * observed; the delete must be refused and no session data may be removed.
 */

const root = await mkdtemp(path.join(os.tmpdir(), "octo-m10-startfail-"))
const home = path.join(root, "dsh-home")
const workspace = path.join(root, "ws")
const brokenBin = path.join(root, "broken-dsh.js")
// `Flag` reads `process.env` on access, so these have to be set before the
// runtime modules are imported — and **restored afterwards**: the suite runs in
// one process, and a leaked `OPENCODE_RUNTIME_DSH_BIN` silently configures the
// runtime for every later file (`routes.test.ts` asserts the unconfigured path).
const injected = {
  OPENCODE_RUNTIME: "dsh",
  OPENCODE_RUNTIME_DSH_HOME: home,
  OPENCODE_RUNTIME_DSH_BIN: brokenBin,
  OPENCODE_RUNTIME_NODE_BIN: process.env.OCTO_NODE_BIN ?? "node",
  OPENCODE_RUNTIME_PROFILE: "octo",
  OPENCODE_RUNTIME_PROVIDER: "octo-m10",
  OPENCODE_RUNTIME_MODEL: "m10-model",
  OCTO_TOOL_BRIDGE_TEST: "1",
} as const
const previousEnv = new Map(Object.keys(injected).map((key) => [key, process.env[key]]))
Object.assign(process.env, injected)
const restoreEnv = () => {
  for (const [key, value] of previousEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

let deleteRuntimeSession: typeof import("../../src/runtime/session-view").deleteRuntimeSession
let RuntimeSessionMap: typeof import("../../src/runtime/session-map").RuntimeSessionMap

beforeAll(async () => {
  await mkdir(workspace, { recursive: true })
  await writeFile(brokenBin, "process.exit(1)\n")
  deleteRuntimeSession = (await import("../../src/runtime/session-view")).deleteRuntimeSession
  RuntimeSessionMap = (await import("../../src/runtime/session-map")).RuntimeSessionMap
})

afterAll(async () => {
  const { stopRuntime } = await import("../../src/runtime/service")
  await stopRuntime().catch(() => undefined)
  const { rm } = await import("node:fs/promises")
  await rm(root, { recursive: true, force: true }).catch(() => undefined)
  restoreEnv()
})

describe("M10-0-1 a runtime that fails to start", () => {
  test("deletes nothing (AT-01)", async () => {
    await resetDatabase()
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_m10_startfail",
      octoSessionID: "ses_m10_startfail_octo",
      directory: workspace,
      migrated: false,
    })
    RuntimeSessionMap.setRoute("ses_m10_startfail", { provider: "octo-m10", model: "m10-model" })
    const dir = path.join(home, "sessions", "--octo-m10-ws--", "ses_m10_startfail")
    await mkdir(dir, { recursive: true })
    const file = path.join(dir, "session.v4.jsonl.zstd")
    await writeFile(file, "log of a session this host cannot ask about")
    const { utimes } = await import("node:fs/promises")
    const old = new Date(Date.now() - 3_600_000)
    await utimes(file, old, old)
    // The directory's own mtime counts as a write too.
    await utimes(dir, old, old)

    expect(await deleteRuntimeSession("ses_m10_startfail_octo")).toBe(false)
    expect(await readFile(file, "utf8")).toBe("log of a session this host cannot ask about")
    expect(RuntimeSessionMap.byOctoSession("ses_m10_startfail_octo")).toBeDefined()
  }, 120_000)
})
