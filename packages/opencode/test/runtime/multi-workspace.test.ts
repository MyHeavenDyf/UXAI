import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { resetDatabase } from "../fixture/db"

/**
 * One DSH runtime per workspace (D-066 #1 / P0-02).
 *
 * The stand-in process answers `initialize` and then stays alive, which is all
 * the registry needs to prove that two workspaces own **different** child
 * processes, that reuse returns the same one, and that the LRU cap reclaims the
 * least recently used workspace.
 */
const fakeDsh = `
const readline = require("node:readline")
process.stderr.write('[octo-runtime] control-plane {"url":"http://127.0.0.1:1","token":"fake"}\\n')
const send = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n")
const rl = readline.createInterface({ input: process.stdin })
rl.on("line", (line) => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (message.method === "initialize") send({ jsonrpc: "2.0", id: message.id, result: {} })
})
`

const previous = { ...process.env }

beforeAll(async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "octo-multi-ws-"))
  const dshBin = path.join(root, "fake-dsh.js")
  await Bun.write(dshBin, fakeDsh)
  process.env.OPENCODE_RUNTIME = "dsh"
  process.env.OPENCODE_RUNTIME_DSH_BIN = dshBin
  process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
  process.env.OPENCODE_RUNTIME_PROFILE = "octo"
  process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? "/usr/local/bin/node"
  process.env.OPENCODE_RUNTIME_PROVIDER = "octo-test"
  process.env.OPENCODE_RUNTIME_MODEL = "test-model"
  process.env.OPENCODE_RUNTIME_MAX_WORKSPACES = "2"
  await resetDatabase()
})

afterAll(async () => {
  const { stopRuntime } = await import("../../src/runtime/service")
  await stopRuntime()
  await resetDatabase()
  process.env = previous
})

describe("per-workspace runtimes", () => {
  test("two workspaces own different child processes and reuse their own", async () => {
    const { getRuntime, runningWorkspaces, stopRuntime } = await import("../../src/runtime/service")
    const a = await mkdtemp(path.join(os.tmpdir(), "octo-ws-a-"))
    const b = await mkdtemp(path.join(os.tmpdir(), "octo-ws-b-"))

    const runtimeA = await getRuntime(a)
    const runtimeB = await getRuntime(b)
    expect(runtimeA.pid).toBeNumber()
    expect(runtimeB.pid).toBeNumber()
    expect(runtimeA.pid).not.toBe(runtimeB.pid)

    // The same directory always maps back to the same process.
    expect((await getRuntime(a)).pid).toBe(runtimeA.pid)
    expect(runningWorkspaces()).toContain(a)
    expect(runningWorkspaces()).toContain(b)
    await stopRuntime(a)
    expect(runningWorkspaces()).not.toContain(a)
    expect(runningWorkspaces()).toContain(b)
    // The other workspace is still usable.
    expect((await getRuntime(b)).pid).toBe(runtimeB.pid)
  }, 120_000)

  test("the workspace cap reclaims the least recently used runtime", async () => {
    const { getRuntime, runningWorkspaces } = await import("../../src/runtime/service")
    // The previous test left one runtime; start two more with a cap of 2.
    const c = await mkdtemp(path.join(os.tmpdir(), "octo-ws-c-"))
    const d = await mkdtemp(path.join(os.tmpdir(), "octo-ws-d-"))
    await getRuntime(c)
    await getRuntime(d)
    const live = runningWorkspaces()
    expect(live.length).toBeLessThanOrEqual(2)
    expect(live).toContain(d)
  }, 120_000)
})
