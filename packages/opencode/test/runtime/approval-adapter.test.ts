import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { AppRuntime } from "../../src/effect/app-runtime"
import { WithInstance } from "../../src/project/with-instance"
import { Permission } from "../../src/permission"
import type { PermissionID } from "../../src/permission/schema"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { disposeAllInstances } from "../fixture/fixture"
import { resetDatabase } from "../fixture/db"
import { dshNodeBin } from "./fixtures/node-bin"

/**
 * A minimal DSH stand-in that speaks just enough of the stdio protocol to send
 * one `approval/request` after `initialize` and record the host's answer. It
 * exercises the real adapter path (transport → Approvals → product permission
 * service → outcome back to the runtime) without depending on a sandbox mode
 * that happens to require approval.
 */
function fakeDsh(sessionID: string, output: string, approval?: { toolName: string; reason: string }) {
  const toolName = approval?.toolName ?? "bash"
  const reason = approval?.reason ?? "needs approval"
  return `
const readline = require("node:readline")
const fs = require("node:fs")
const SessionID = ${JSON.stringify(sessionID)}
const Output = ${JSON.stringify(output)}
const send = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n")
process.stderr.write('[octo-runtime] control-plane {"url":"http://127.0.0.1:1","token":"fake"}\\n')
const rl = readline.createInterface({ input: process.stdin })
let asked = false
rl.on("line", (line) => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: {} })
    if (!asked) {
      asked = true
      send({
        jsonrpc: "2.0",
        id: "srv-approval-1",
        method: "approval/request",
        params: { sessionId: SessionID, toolName: ${JSON.stringify(toolName)}, callId: "call-approval", reason: ${JSON.stringify(reason)} },
      })
    }
    return
  }
  if (message.id === "srv-approval-1") {
    fs.writeFileSync(Output, JSON.stringify(message.result ?? message.error ?? null))
    setTimeout(() => process.exit(0), 10)
  }
})
`
}

let directory: string

const nodeBin = await dshNodeBin()
const describeDsh = nodeBin ? describe : describe.skip

beforeEach(async () => {
  await resetDatabase()
  directory = await mkdtemp(path.join(os.tmpdir(), "octo-approval-adapter-"))
  // `bash` must reach the user: the default agent allows it outright.
  await Bun.write(
    path.join(directory, "opencode.json"),
    JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      agent: { approval: { mode: "subagent", permission: { bash: "ask" } } },
    }),
  )
})

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

async function listPending() {
  return WithInstance.provide({
    directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const permission = yield* Permission.Service
          return yield* permission.list()
        }),
      ),
  })
}

async function reply(requestID: PermissionID) {
  return WithInstance.provide({
    directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const permission = yield* Permission.Service
          yield* permission.reply({ requestID, reply: "once" })
        }),
      ),
  })
}

describeDsh("runtime adapter approvals (P0-06)", () => {
  test("answers DSH approval/request with the product decision", async () => {
    const { AgentRuntime } = await import("../../src/runtime/adapter")
    const output = path.join(directory, "outcome.json")
    const dshBin = path.join(directory, "fake-dsh.js")
    const sessionID = "fake-dsh-session"
    await Bun.write(dshBin, fakeDsh(sessionID, output))
    RuntimeSessionMap.upsert({ dshSessionID: sessionID, octoSessionID: "ses_fake", directory, agent: "approval", migrated: false })

    const runtime = await AgentRuntime.start({
      dshBin,
      profile: "fake",
      dshHome: directory,
      cwd: directory,
      provider: "octo-test",
      model: "test-model",
      // Bun's `node` shim cannot host DSH; use the real Node binary.
      nodeBin,
      approvalRequests: true,
    })

    let pending = await listPending()
    for (let attempt = 0; attempt < 100 && pending.length === 0; attempt += 1) {
      await Bun.sleep(50)
      pending = await listPending()
    }
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ permission: "bash", metadata: { runtime: "dsh", callId: "call-approval" } })

    await reply(pending[0]!.id)
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (await Bun.file(output).exists()) break
      await Bun.sleep(50)
    }
    expect(JSON.parse(await Bun.file(output).text())).toEqual({ outcome: "allowed-once" })

    await runtime.dispose()
  }, 120_000)

  test("a plugin_manager approval carries its native reason for the permission UI", async () => {
    const { AgentRuntime } = await import("../../src/runtime/adapter")
    const output = path.join(directory, "outcome-plugin.json")
    const dshBin = path.join(directory, "fake-dsh-plugin.js")
    const sessionID = "fake-dsh-plugin-session"
    const reason =
      'plugin_manager {"action":"install_bundle","spec":"@example/plugin@1.0.0"}. Profile changes persist across sessions; installed Host code runs outside the workspace sandbox.'
    await Bun.write(dshBin, fakeDsh(sessionID, output, { toolName: "plugin_manager", reason }))
    RuntimeSessionMap.upsert({
      dshSessionID: sessionID,
      octoSessionID: "ses_fake_plugin",
      directory,
      agent: "approval",
      migrated: false,
    })

    const runtime = await AgentRuntime.start({
      dshBin,
      profile: "fake",
      dshHome: directory,
      cwd: directory,
      provider: "octo-test",
      model: "test-model",
      nodeBin,
      approvalRequests: true,
    })

    try {
      let pending = await listPending()
      for (let attempt = 0; attempt < 100 && pending.length === 0; attempt += 1) {
        await Bun.sleep(50)
        pending = await listPending()
      }
      expect(pending).toHaveLength(1)
      expect(pending[0]).toMatchObject({
        permission: "plugin_manager",
        patterns: ["plugin_manager"],
        metadata: { runtime: "dsh", callId: "call-approval", reason },
      })

      await reply(pending[0]!.id)
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (await Bun.file(output).exists()) break
        await Bun.sleep(50)
      }
      expect(JSON.parse(await Bun.file(output).text())).toEqual({ outcome: "allowed-once" })
    } finally {
      await runtime.dispose()
    }
  }, 120_000)
})
