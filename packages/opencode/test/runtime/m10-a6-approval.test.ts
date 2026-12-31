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

/**
 * M10-A-6 / P1: an approval nobody answers must not wait forever.
 *
 * Before this round `Approvals.request` had no timeout and no bound on the
 * number of concurrent asks: a session that keeps calling gated tools while no
 * client is watching grew `inflight` (and the product's pending permission
 * registry) without limit, and DSH waited on a request that could never be
 * answered. "Always allow" was not offered either (`always: []`).
 */

let directory: string

const saved = {
  timeout: process.env.OCTO_APPROVAL_TIMEOUT_MS,
  max: process.env.OCTO_APPROVAL_MAX_INFLIGHT,
}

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

async function answer(requestID: PermissionID, reply: "once" | "always" | "reject") {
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

async function waitForPending(count: number) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const items = await listPending()
    if (items.length >= count) return items
    await Bun.sleep(20)
  }
  return listPending()
}

beforeEach(async () => {
  await resetDatabase()
  directory = await mkdtemp(path.join(os.tmpdir(), "octo-approval-timeout-"))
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
  RuntimeSessionMap.upsert({
    dshSessionID: "dsh-locked",
    octoSessionID: "ses_locked",
    directory,
    agent: "locked",
    migrated: false,
  })
})

afterEach(async () => {
  Approvals.cancelSession("dsh-approval")
  Approvals.cancelSession("dsh-locked")
  await disposeAllInstances()
  await resetDatabase()
  if (saved.timeout === undefined) delete process.env.OCTO_APPROVAL_TIMEOUT_MS
  else process.env.OCTO_APPROVAL_TIMEOUT_MS = saved.timeout
  if (saved.max === undefined) delete process.env.OCTO_APPROVAL_MAX_INFLIGHT
  else process.env.OCTO_APPROVAL_MAX_INFLIGHT = saved.max
})

describe("M10-A-6: an approval nobody answers is bounded", () => {
  test("an unanswered approval is rejected and leaves nothing pending", async () => {
    process.env.OCTO_APPROVAL_TIMEOUT_MS = "300"
    const decision = Approvals.request({ sessionId: "dsh-approval", toolName: "bash", callId: "call-1" })
    await waitForPending(1)
    expect(Approvals.pending()).toHaveLength(1)

    // Nobody answers: the request must settle by itself, fail closed.
    expect(await decision).toBe("rejected")
    expect(Approvals.pending()).toHaveLength(0)
    // The product prompt is gone too — no stale row the UI can still answer.
    expect(await listPending()).toHaveLength(0)
  }, 60_000)

  test("inflight stays bounded while nobody answers", async () => {
    process.env.OCTO_APPROVAL_TIMEOUT_MS = "400"
    process.env.OCTO_APPROVAL_MAX_INFLIGHT = "2"

    let peak = 0
    const decisions = Array.from({ length: 8 }, (_, index) =>
      Approvals.request({ sessionId: "dsh-approval", toolName: "bash", callId: `call-${index}` }),
    )
    const sampler = setInterval(() => {
      peak = Math.max(peak, Approvals.pending().length)
    }, 10)

    const outcomes = await Promise.all(decisions)
    clearInterval(sampler)

    expect(peak).toBeLessThanOrEqual(2)
    expect(outcomes.every((outcome) => outcome === "rejected")).toBe(true)
    expect(Approvals.pending()).toHaveLength(0)
    expect(await listPending()).toHaveLength(0)
  }, 60_000)

  test("an approval answered in time is unaffected by the timeout", async () => {
    process.env.OCTO_APPROVAL_TIMEOUT_MS = "30000"
    const decision = Approvals.request({ sessionId: "dsh-approval", toolName: "bash" })
    const pending = await waitForPending(1)
    expect(pending).toHaveLength(1)
    await answer(pending[0]!.id, "once")
    await expect(decision).resolves.toBe("allowed-once")
  }, 60_000)
})

describe("M10-A-6: always-allow is offered under the preset's rules", () => {
  test("the product prompt carries an always-allow option", async () => {
    const decision = Approvals.request({ sessionId: "dsh-approval", toolName: "bash" })
    const pending = await waitForPending(1)
    expect(pending).toHaveLength(1)
    // DSH itself only has a one-shot grant; the durable "always" lives in the
    // product's own permission ruleset, so the ask must offer it.
    expect(pending[0]!.always).toEqual(["*"])
    await answer(pending[0]!.id, "reject")
    await expect(decision).resolves.toBe("rejected")
  }, 60_000)

  test("an always-allow grant never overrides an agent preset deny", async () => {
    const decision = Approvals.request({ sessionId: "dsh-approval", toolName: "bash" })
    const pending = await waitForPending(1)
    await answer(pending[0]!.id, "always")
    await expect(decision).resolves.toBe("allowed-once")

    // The grant is project-wide, the preset deny is not overridable by it.
    await expect(Approvals.request({ sessionId: "dsh-locked", toolName: "bash" })).resolves.toBe("rejected")
    expect(await listPending()).toHaveLength(0)
  }, 60_000)
})

describe("H07 recovery requires a fresh one-shot decision", () => {
  const request = (signal = new AbortController().signal) =>
    Approvals.request(
      { sessionId: "dsh-approval", toolName: "bash", callId: "retry-2" },
      { previous: "original-1", signal },
    )

  test("an unattended allow rule does not authorize an uncertain replay", async () => {
    Approvals.registerPolicy("dsh-approval", [{ permission: "bash", pattern: "*", action: "allow" }])
    try {
      expect(await request()).toBe("rejected")
      expect(await listPending()).toHaveLength(0)
    } finally {
      Approvals.clearPolicy("dsh-approval")
    }
  })

  test("previous grants cannot suppress the prompt or authorize the next replay", async () => {
    const first = Approvals.request({ sessionId: "dsh-approval", toolName: "bash" })
    await answer((await waitForPending(1))[0].id, "always")
    expect(await first).toBe("allowed-once")
    const retry = request()
    const [prompt] = await waitForPending(1)
    expect(prompt).toMatchObject({
      sessionID: "ses_approval",
      permission: "retry_interrupted_tool",
      metadata: { previousCallId: "original-1", callId: "retry-2" },
      always: [],
    })
    await answer(prompt.id, "once")
    expect(await retry).toBe("allowed-once")
    const next = request()
    await answer((await waitForPending(1))[0].id, "reject")
    expect(await next).toBe("rejected")
  }, 30000)

  test("disconnect withdraws the request before a late approval", async () => {
    const controller = new AbortController()
    const retry = request(controller.signal)
    const [prompt] = await waitForPending(1)
    controller.abort()
    expect(await retry).not.toBe("allowed-once")
    expect(await listPending()).toHaveLength(0)
    expect(await Approvals.reply(prompt.id, "once")).toBe(false)
  }, 30000)
})
