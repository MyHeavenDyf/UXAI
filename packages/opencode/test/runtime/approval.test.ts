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
    expect(await listPending(directory)).toHaveLength(0)
  }, 60_000)

  test("an agent-level allow settles without asking the user", async () => {
    await expect(Approvals.request({ sessionId: "dsh-approval", toolName: "edit" })).resolves.toBe("allowed-once")
    expect(await listPending(directory)).toHaveLength(0)
  }, 60_000)

  test("a sandbox escalation is never settled silently by the tool's allow rules", async () => {
    // R1 E2E 回归:模型被拒后带 sandbox_permissions=danger-full-access 重试,升级
    // 审批曾被 agent 默认规则集的 write/bash allow 静默放行(无 dock、无人应答)。
    // 升级类请求必须走交互询问:pending 出现、键为 sandbox、由用户裁决。
    const decision = Approvals.request({
      sessionId: "dsh-approval",
      toolName: "write",
      callId: "call-esc",
      reason: "escalate sandbox to danger-full-access: the file lives outside the workspace",
    })
    const pending = await waitForPending(directory, 1)
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ permission: "sandbox", patterns: ["sandbox"] })
    await answer(directory, pending[0]!.id, "once")
    await expect(decision).resolves.toBe("allowed-once")
    expect(await listPending(directory)).toHaveLength(0)
  }, 60_000)

  test("an unattended policy rejects an escalation unless an explicit sandbox rule allows it", async () => {
    Approvals.registerPolicy("dsh-approval", [
      { permission: "write", pattern: "*", action: "allow" },
    ])
    await expect(
      Approvals.request({ sessionId: "dsh-approval", toolName: "write", reason: "escalate sandbox to danger-full-access: why" }),
    ).resolves.toBe("rejected")
    Approvals.registerPolicy("dsh-approval", [
      { permission: "write", pattern: "*", action: "allow" },
      { permission: "sandbox", pattern: "*", action: "allow" },
    ])
    await expect(
      Approvals.request({ sessionId: "dsh-approval", toolName: "write", reason: "escalate sandbox to danger-full-access: why" }),
    ).resolves.toBe("allowed-once")
    Approvals.clearPolicy("dsh-approval")
  }, 60_000)

  test("a tool-level deny still rejects a sandbox escalation (fail closed)", async () => {
    RuntimeSessionMap.upsert({
      dshSessionID: "dsh-locked",
      octoSessionID: "ses_locked",
      directory,
      agent: "locked",
      migrated: false,
    })
    await expect(
      Approvals.request({ sessionId: "dsh-locked", toolName: "bash", reason: "escalate sandbox to danger-full-access: why" }),
    ).resolves.toBe("rejected")
    expect(await listPending(directory)).toHaveLength(0)
  }, 60_000)
})
