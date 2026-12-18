import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { resetDatabase } from "../fixture/db"

/**
 * M10-0-1 acceptance (AT-01 / AT-21): what a delete may do when the runtime
 * cannot be asked.
 *
 * A stop used to fold "this host cannot reach a runtime" (connection, config
 * and start failures) into `no-runtime`, and `no-runtime` used to authorize an
 * `rmSync` of the session's log directory. R-108 only accepts a proven
 * absence, and a shared `DSH_HOME` may be written by another host.
 *
 * The three injected results:
 * - the session has no log on disk at all and no runtime of this host serves
 *   it: absence is proven, the product rows may go (`no-runtime`);
 * - another host is writing the session's log right now: the delete is refused
 *   and the log stays intact (AT-21);
 * - the log is quiet but this host cannot ask a runtime whether it is really
 *   quiet: a failed query is not proof, so the delete is refused. The two
 *   "cannot ask" injections (start failure, timeout) live in the two sibling
 *   suites, which need a broken DSH binary of their own.
 */

const root = await mkdtemp(path.join(os.tmpdir(), "octo-m10-delete-"))
const home = path.join(root, "dsh-home")
const workspace = path.join(root, "ws")
// Read once at import time by `Flag`, so it has to be set before any import.
process.env.OPENCODE_RUNTIME = "dsh"
process.env.OPENCODE_RUNTIME_DSH_HOME = home

let deleteRuntimeSession: typeof import("../../src/runtime/session-view").deleteRuntimeSession
let RuntimeSessionMap: typeof import("../../src/runtime/session-map").RuntimeSessionMap

const scope = "--octo-m10-ws--"

const logDirOf = (dshSessionID: string) => path.join(home, "sessions", scope, dshSessionID)

/** A session log directory as DSH writes it, with an explicit last write. */
const writeLog = async (dshSessionID: string, content: string, writtenAt: number) => {
  const dir = logDirOf(dshSessionID)
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, "session.v4.jsonl.zstd")
  await writeFile(file, content)
  const { utimes } = await import("node:fs/promises")
  const at = new Date(writtenAt)
  await utimes(file, at, at)
  // The directory's own mtime counts as a write too: a session created a
  // moment ago is not a quiet one.
  await utimes(dir, at, at)
  return file
}

beforeAll(async () => {
  await mkdir(workspace, { recursive: true })
  deleteRuntimeSession = (await import("../../src/runtime/session-view")).deleteRuntimeSession
  RuntimeSessionMap = (await import("../../src/runtime/session-map")).RuntimeSessionMap
})

afterAll(async () => {
  const { rm } = await import("node:fs/promises")
  await rm(root, { recursive: true, force: true }).catch(() => undefined)
})

describe("M10-0-1 delete protection", () => {
  test("a session with no log on disk and no runtime of this host is deleted (no-runtime)", async () => {
    await resetDatabase()
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_m10_absent",
      octoSessionID: "ses_m10_absent_octo",
      directory: workspace,
      migrated: false,
    })
    expect(existsSync(logDirOf("ses_m10_absent"))).toBe(false)
    expect(await deleteRuntimeSession("ses_m10_absent_octo")).toBe(true)
    expect(RuntimeSessionMap.byOctoSession("ses_m10_absent_octo")).toBeUndefined()
  })

  test("a log another host is writing right now is neither deleted nor damaged (AT-21)", async () => {
    await resetDatabase()
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_m10_inflight",
      octoSessionID: "ses_m10_inflight_octo",
      directory: workspace,
      migrated: false,
    })
    const file = await writeLog("ses_m10_inflight", "in-flight log of another host", Date.now())

    expect(await deleteRuntimeSession("ses_m10_inflight_octo")).toBe(false)
    expect(await readFile(file, "utf8")).toBe("in-flight log of another host")
    expect(RuntimeSessionMap.byOctoSession("ses_m10_inflight_octo")).toBeDefined()
  })

  test("a quiet log is not proof of absence: a runtime that cannot be asked refuses the delete", async () => {
    await resetDatabase()
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_m10_quiet",
      octoSessionID: "ses_m10_quiet_octo",
      directory: workspace,
      migrated: false,
    })
    // Written an hour ago: no in-flight evidence, and still no runtime of this
    // host that could confirm the session is idle somewhere else.
    const file = await writeLog("ses_m10_quiet", "quiet log", Date.now() - 3_600_000)

    expect(await deleteRuntimeSession("ses_m10_quiet_octo")).toBe(false)
    expect(await readFile(file, "utf8")).toBe("quiet log")
    expect(RuntimeSessionMap.byOctoSession("ses_m10_quiet_octo")).toBeDefined()
  })
})
