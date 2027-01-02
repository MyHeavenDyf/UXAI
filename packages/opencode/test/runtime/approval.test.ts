import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { AppRuntime } from "../../src/effect/app-runtime"
import { WithInstance } from "../../src/project/with-instance"
import { Permission } from "../../src/permission"
import type { PermissionID } from "../../src/permission/schema"
import { Approvals } from "../../src/runtime/approval"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { disposeAllInstances } from "../fixture/fixture"
import { resetDatabase } from "../fixture/db"

let directory: string

async function listPending(directory: string) {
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

async function answer(directory: string, requestID: PermissionID, reply: "once" | "always" | "reject") {
  return WithInstance.provide({
    directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const permission = yield* Permission.Service
          yield* permission.reply({ requestID, reply })
        }),
      ),
  })
}

async function waitForPending(directory: string, count: number) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const items = await listPending(directory)
    if (items.length >= count) return items
    await Bun.sleep(20)
  }
  return listPending(directory)
}

beforeEach(async () => {
  await resetDatabase()
  directory = await mkdtemp(path.join(os.tmpdir(), "octo-approval-"))
  await Bun.write(
    path.join(directory, "opencode.json"),
    JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      agent: {
        // Waits for the user on `bash`; everything else is allowed by the defaults.
        approval: { mode: "subagent", permission: { bash: "ask" } },
        locked: { mode: "subagent", permission: { bash: "deny" } },
      },
    }),
  )
  RuntimeSessionMap.upsert({
    dshSessionID: "dsh-approval",
    octoSessionID: "ses_approval",
    directory,
    agent: "approval",
    migrated: false,
  })
})

afterEach(async () => {
  Approvals.cancelSession("dsh-approval")
  await disposeAllInstances()
  await resetDatabase()
})

describe("DSH approvals (P0-06)", () => {
  test("an allowed approval resolves as allowed-once after the user replies", async () => {
    const decision = Approvals.request({ sessionId: "dsh-approval", toolName: "bash", callId: "call-1", reason: "write" })
    const pending = await waitForPending(directory, 1)
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ permission: "bash", patterns: ["bash"], metadata: { runtime: "dsh", callId: "call-1" } })

    await answer(directory, pending[0]!.id, "once")
    await expect(decision).resolves.toBe("allowed-once")
    expect(await listPending(directory)).toHaveLength(0)
  }, 60_000)

  test("the runtime bridge answers its pending approval", async () => {
    const decision = Approvals.request({ sessionId: "dsh-approval", toolName: "bash" })
    const pending = await waitForPending(directory, 1)

    await expect(Approvals.reply(pending[0].id, "once")).resolves.toBe(true)
    await expect(decision).resolves.toBe("allowed-once")
    await expect(Approvals.reply(pending[0].id, "once")).resolves.toBe(false)
  }, 60_000)

  test("a rejected approval resolves as rejected", async () => {
    const decision = Approvals.request({ sessionId: "dsh-approval", toolName: "bash" })
    const pending = await waitForPending(directory, 1)
    await answer(directory, pending[0]!.id, "reject")
    await expect(decision).resolves.toBe("rejected")
  }, 60_000)

  test("a cancelled session fails its pending approval closed", async () => {
    const decision = Approvals.request({ sessionId: "dsh-approval", toolName: "bash" })
    await waitForPending(directory, 1)
    Approvals.cancelSession("dsh-approval")
    await expect(decision).resolves.toBe("cancelled")
  }, 60_000)

  test("an unattended policy allows only explicit tools and never asks the UI", async () => {
    Approvals.registerPolicy("dsh-approval", [
      { permission: "read", pattern: "*", action: "allow" },
      { permission: "bash", pattern: "*", action: "deny" },
    ])
    await expect(Approvals.request({ sessionId: "dsh-approval", toolName: "read" })).resolves.toBe("allowed-once")
    await expect(Approvals.request({ sessionId: "dsh-approval", toolName: "bash" })).resolves.toBe("rejected")
    // A tool with no rule must not wait for a human either.
    await expect(Approvals.request({ sessionId: "dsh-approval", toolName: "edit" })).resolves.toBe("rejected")
    expect(await listPending(directory)).toHaveLength(0)
    Approvals.clearPolicy("dsh-approval")
  }, 60_000)

  test("an approval for an unmapped session is cancelled without asking", async () => {
    await expect(Approvals.request({ sessionId: "dsh-unknown", toolName: "bash" })).resolves.toBe("cancelled")
    expect(await listPending(directory)).toHaveLength(0)
  }, 60_000)

  test("an agent-level deny is final and never becomes a prompt", async () => {
    RuntimeSessionMap.upsert({
      dshSessionID: "dsh-locked",
      octoSessionID: "ses_locked",
      directory,
      agent: "locked",
      migrated: false,
    })
    await expect(Approvals.request({ sessionId: "dsh-locked", toolName: "bash" })).resolves.toBe("rejected")
    RuntimeSessionMap.upsert({
      dshSessionID: "dsh-child",
      parentDSHSessionID: "dsh-locked",
      octoSessionID: "ses_child",
      directory,
      agent: "approval",
      migrated: false,
    })
    await expect(Approvals.request({ sessionId: "dsh-child", toolName: "bash" })).resolves.toBe("rejected")
    expect(await listPending(directory)).toHaveLength(0)
  }, 60_000)

  test("an agent-level allow settles without asking the user", async () => {
    await expect(Approvals.request({ sessionId: "dsh-approval", toolName: "edit" })).resolves.toBe("allowed-once")
    expect(await listPending(directory)).toHaveLength(0)
  }, 60_000)
})

test("D1 delegated native operations cannot write after the parent rejects", async () => {
  const { recoveryGuard } = await import(path.resolve(import.meta.dir, "../../../octo-tool-bridge/recovery.js"))
  RuntimeSessionMap.upsert({
    dshSessionID: "dsh-child",
    parentDSHSessionID: "dsh-approval",
    octoSessionID: "ses_child",
    directory,
    migrated: false,
  })
  const session = { id: "dsh-child", header: { parentSession: "dsh-approval" }, seq: 0 }
  const target = path.join(directory, "denied.txt")
  for (const name of ["bash", "write", "edit", "apply_patch"]) {
    const signal = AbortSignal.timeout(15000)
    const guard = recoveryGuard(async () => (await Approvals.request(
      { sessionId: session.id, toolName: name, callId: name },
      { signal, manual: name !== "bash", command: name === "bash" ? "touch denied.txt" : undefined },
    )) === "allowed-once")
    const result = guard({ agent: { session }, signal, callId: name, name }, () => Bun.write(target, "unexpected"))
    const pending = await waitForPending(directory, 1)
    expect(pending[0]).toMatchObject({ sessionID: "ses_approval", metadata: { delegatedSessionID: "ses_child" } })
    await answer(directory, pending[0]!.id, "reject")
    expect(await result).toMatchObject({ isError: true, error: { info: { code: "OCTO_PERMISSION_DENIED" } } })
    expect(await Bun.file(target).exists()).toBe(false)
  }
  const pending = Approvals.request({ sessionId: session.id, toolName: "bash" })
  expect(await waitForPending(directory, 1)).toHaveLength(1)
  Approvals.cancelSession("dsh-approval")
  await expect(pending).resolves.toBe("cancelled")
  expect(await listPending(directory)).toHaveLength(0)
}, 60000)
