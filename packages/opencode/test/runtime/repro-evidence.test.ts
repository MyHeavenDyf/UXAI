import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Bus } from "@/bus"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { attachRuntimeEventBridge } from "../../src/runtime/event-bridge"
import { fromAssistantStreamFrame, fromSessionEvent } from "../../src/runtime/events"
import { Evidence } from "../../src/runtime/evidence"
import { toWithParts } from "../../src/runtime/memory"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { TaskPlan } from "../../src/runtime/task-plan"
import { resetDatabase } from "../fixture/db"
import { tmpdir } from "../fixture/fixture"

/**
 * 复现用例（B05 / B13）。M0 只写测试、不改源码：
 * - `test.failing` 断言「修复后应有的正确行为」，因此在当前代码上必须失败；
 * - 缺陷修复后把上一行的 `test.failing` 改为 `test`。
 *
 * 全部走真实链路：真实 DSH 事件经 `fromSessionEvent` 归一化、真实
 * `attachRuntimeEventBridge`、真实 `TaskPlan.claim`、真实 `Evidence` 存储与
 * 真实 `Bus` 订阅，不使用 mock。
 */

type Seen = { type: string; properties: Record<string, unknown> }

const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

/** Attach one real bridge and return its event sink (no runtime process needed). */
function bridge() {
  let emit: (event: unknown) => void = () => {}
  attachRuntimeEventBridge({
    provider: "p",
    model: "m",
    onAnyEvent: (listener: (event: unknown) => void) => {
      emit = listener
      return () => {
        emit = () => {}
      }
    },
  } as never)
  return (event: unknown) => emit(event)
}

/** Collect bus events published for one directory while `run` emits runtime events. */
async function observe(directory: string, run: (emit: (event: unknown) => void) => void) {
  const seen: Seen[] = []
  const unsubscribe = await WithInstance.provide({
    directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const bus = yield* Bus.Service
          return yield* bus.subscribeAllCallback((event: Seen) => {
            seen.push(event)
          })
        }),
      ),
  })
  const emit = bridge()
  run(emit)
  await settle()
  unsubscribe()
  return seen
}

const toolCall = (
  sessionId: string,
  seq: number,
  callId: string,
  name: string,
  args: Record<string, unknown>,
  position: { turn: number; step: number } = { turn: 1, step: 1 },
) =>
  fromSessionEvent(sessionId, {
    type: "tool/call",
    seq,
    time: 100 + seq,
    data: { turn: position.turn, step: position.step, callId, name, arguments: JSON.stringify(args) },
  })

const toolResult = (sessionId: string, seq: number, callId: string, output: string, exitCode?: number) =>
  fromSessionEvent(sessionId, {
    type: "tool/result",
    seq,
    time: 200 + seq,
    data: {
      turn: 1,
      step: 1,
      message: {
        toolCallId: callId,
        content: [{ type: "text", text: output }],
        isError: false,
        // A real executor reports its exit code; without it the host must not
        // record command evidence (M2).
        ...(exitCode === undefined ? {} : { metadata: { exitCode } }),
      },
    },
  })

describe("M2 exit codes are never synthesized", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("a tool result without a real exit code is not command evidence", async () => {
    await using tmp = await tmpdir()
    const dsh = "ses_m2_exit_dsh"
    const octo = "ses_m2_exit_octo"
    RuntimeSessionMap.upsert({ dshSessionID: dsh, octoSessionID: octo, directory: tmp.path, migrated: false })
    const plan = TaskPlan.create({ title: "m2 exit", sessionID: octo, steps: [{ id: "a", title: "a" }] })
    const claim = TaskPlan.claim(plan.planId, "a")
    expect(claim.ok).toBe(true)

    const emit = bridge()
    // A tool that is not a command runner reports no exit status at all.
    emit(toolCall(dsh, 1, "call-exit", "read", { path: "deploy.sh" }))
    emit(toolResult(dsh, 2, "call-exit", "done"))

    const rows = Evidence.forStep(plan.planId, "a")
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ kind: "tool", tool: "read" })
    expect(rows[0]?.exitCode).toBeUndefined()

    // Claiming command verification on top of it must be refused.
    expect(() =>
      TaskPlan.complete(
        plan.planId,
        "a",
        {
          fence: claim.ok ? claim.fence : -1,
          verification: { passed: true, kind: "command", command: "deploy.sh", exitCode: 0 },
        },
        { requireEvidence: true },
      ),
    ).toThrow("requires trusted execution evidence")
  })

  test("the bash renderer's exit marker is read, and a clean run counts as exit 0", async () => {
    await using tmp = await tmpdir()
    const dsh = "ses_m2_bash_dsh"
    const octo = "ses_m2_bash_octo"
    RuntimeSessionMap.upsert({ dshSessionID: dsh, octoSessionID: octo, directory: tmp.path, migrated: false })
    const plan = TaskPlan.create({
      title: "m2 bash",
      sessionID: octo,
      steps: [
        { id: "clean", title: "clean" },
        { id: "failing", title: "failing" },
      ],
    })
    // Two claims in one session: the DSH turn/step recorded on the claim is what
    // tells the two tool calls apart.
    expect(TaskPlan.claim(plan.planId, "clean", { turn: 1, step: 1 }).ok).toBe(true)
    expect(TaskPlan.claim(plan.planId, "failing", { turn: 1, step: 2 }).ok).toBe(true)

    const emit = bridge()
    // DSH appends `[exit code: N]` only for a non-zero exit; its absence on a
    // non-error bash result is a clean exit.
    emit(toolCall(dsh, 1, "call-clean", "bash", { command: "true" }, { turn: 1, step: 1 }))
    emit(toolResult(dsh, 2, "call-clean", "ok"))
    emit(toolCall(dsh, 3, "call-fail", "bash", { command: "false" }, { turn: 1, step: 2 }))
    emit(toolResult(dsh, 4, "call-fail", "boom\n[exit code: 1]"))

    const clean = Evidence.forStep(plan.planId, "clean")
    const failing = Evidence.forStep(plan.planId, "failing")
    expect(clean[0]).toMatchObject({ kind: "command", exitCode: 0, command: "true" })
    expect(failing[0]).toMatchObject({ kind: "command", exitCode: 1, command: "false" })
  })

  test("a model verdict may not stand in for a product sign-off", async () => {
    await using tmp = await tmpdir()
    const dsh = "ses_m2_manual_dsh"
    const octo = "ses_m2_manual_octo"
    RuntimeSessionMap.upsert({ dshSessionID: dsh, octoSessionID: octo, directory: tmp.path, migrated: false })
    const plan = TaskPlan.create({ title: "m2 manual", sessionID: octo, steps: [{ id: "a", title: "a" }] })
    const claim = TaskPlan.claim(plan.planId, "a")
    expect(claim.ok).toBe(true)

    const emit = bridge()
    emit(toolCall(dsh, 1, "call-manual", "bash", { command: "check.sh" }))
    emit(toolResult(dsh, 2, "call-manual", "ok", 0))

    expect(() =>
      TaskPlan.complete(
        plan.planId,
        "a",
        { fence: claim.ok ? claim.fence : -1, verification: { passed: true, kind: "manual", detail: "I checked" } },
        { requireEvidence: true },
      ),
    ).toThrow("needs a command verdict")
  })
})

describe("M2 several claims in one turn", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("a single claim taken earlier in the turn binds the later call", async () => {
    await using tmp = await tmpdir()
    const dsh = "ses_multi_dsh"
    const octo = "ses_multi_octo"
    RuntimeSessionMap.upsert({ dshSessionID: dsh, octoSessionID: octo, directory: tmp.path, migrated: false })
    const plan = TaskPlan.create({
      title: "multi claim",
      sessionID: octo,
      steps: [
        { id: "a", title: "a" },
        { id: "b", title: "b" },
      ],
    })
    // The model claims one step in step 1 of the turn …
    expect(TaskPlan.claim(plan.planId, "a", { turn: 1, step: 1 }).ok).toBe(true)

    const emit = bridge()
    // … and runs its command in a later step of the same turn.
    emit(toolCall(dsh, 1, "call-a", "bash", { command: "a.sh" }, { turn: 1, step: 3 }))
    emit(toolResult(dsh, 2, "call-a", "a out", 0))

    expect(Evidence.forStep(plan.planId, "a").map((row) => row.command)).toEqual(["a.sh"])
  })

  test("two claims both preceding a call are refused, not attributed to the newest", async () => {
    await using tmp = await tmpdir()
    const dsh = "ses_two_dsh"
    const octo = "ses_two_octo"
    RuntimeSessionMap.upsert({ dshSessionID: dsh, octoSessionID: octo, directory: tmp.path, migrated: false })
    const plan = TaskPlan.create({
      title: "two claims",
      sessionID: octo,
      steps: [
        { id: "a", title: "a" },
        { id: "b", title: "b" },
      ],
    })
    expect(TaskPlan.claim(plan.planId, "a", { turn: 1, step: 1 }).ok).toBe(true)
    expect(TaskPlan.claim(plan.planId, "b", { turn: 1, step: 2 }).ok).toBe(true)

    const emit = bridge()
    // A call in step 1 still belongs to the claim taken in that step …
    emit(toolCall(dsh, 1, "call-a", "bash", { command: "a.sh" }, { turn: 1, step: 1 }))
    emit(toolResult(dsh, 2, "call-a", "a out", 0))
    // … but a call after both claims could belong to either: attributing it to
    // the newest claim would be a guess, so nothing is recorded.
    emit(toolCall(dsh, 3, "call-x", "bash", { command: "x.sh" }, { turn: 1, step: 3 }))
    emit(toolResult(dsh, 4, "call-x", "x out", 0))

    expect(Evidence.forStep(plan.planId, "a").map((row) => row.command)).toEqual(["a.sh"])
    expect(Evidence.forStep(plan.planId, "b")).toHaveLength(0)
  })

  test("two claims taken in the same step stay ambiguous and record nothing", async () => {
    await using tmp = await tmpdir()
    const dsh = "ses_ambig_dsh"
    const octo = "ses_ambig_octo"
    RuntimeSessionMap.upsert({ dshSessionID: dsh, octoSessionID: octo, directory: tmp.path, migrated: false })
    const plan = TaskPlan.create({
      title: "ambiguous",
      sessionID: octo,
      steps: [
        { id: "a", title: "a" },
        { id: "b", title: "b" },
      ],
    })
    expect(TaskPlan.claim(plan.planId, "a", { turn: 1, step: 1 }).ok).toBe(true)
    expect(TaskPlan.claim(plan.planId, "b", { turn: 1, step: 1 }).ok).toBe(true)

    const emit = bridge()
    emit(toolCall(dsh, 1, "call-x", "bash", { command: "x.sh" }, { turn: 1, step: 2 }))
    emit(toolResult(dsh, 2, "call-x", "x out", 0))

    // Evidence is never guessed: an ambiguous call records nothing.
    expect(Evidence.forStep(plan.planId, "a")).toHaveLength(0)
    expect(Evidence.forStep(plan.planId, "b")).toHaveLength(0)
  })
})

describe("B05 evidence attribution", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  // 前置自检：claim / Evidence / bridge 链路本身可用，避免把搭建失败误当成缺陷复现。
  test("setup sanity: a single claimed step records evidence through the bridge", async () => {
    await using tmp = await tmpdir()
    const dsh = "ses_b05_sanity_dsh"
    const octo = "ses_b05_sanity_octo"
    RuntimeSessionMap.upsert({ dshSessionID: dsh, octoSessionID: octo, directory: tmp.path, migrated: false })
    const plan = TaskPlan.create({ title: "sanity", sessionID: octo, steps: [{ id: "a", title: "a", sideEffect: true }] })
    const claim = TaskPlan.claim(plan.planId, "a")
    expect(claim.ok).toBe(true)
    expect(TaskPlan.activeClaim(octo)).toMatchObject({ planId: plan.planId, stepId: "a", fence: 1 })

    const emit = bridge()
    emit(toolCall(dsh, 1, "call-sanity", "bash", { command: "sanity.sh" }))
    emit(toolResult(dsh, 2, "call-sanity", "sanity out", 0))

    const rows = Evidence.forStep(plan.planId, "a")
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ stepId: "a", fence: 1, tool: "bash", command: "sanity.sh", exitCode: 0 })
    expect(rows[0]?.outputSummary).toBe("sanity out")
  })

  // B05 复现：缺陷修复后把 test.failing 改为 test
  test("B05-1 a tool result that arrives after a second claim still belongs to the step it started under", async () => {
    await using tmp = await tmpdir()
    const dsh = "ses_b05a_dsh"
    const octo = "ses_b05a_octo"
    RuntimeSessionMap.upsert({ dshSessionID: dsh, octoSessionID: octo, directory: tmp.path, migrated: false })
    const plan = TaskPlan.create({
      title: "parallel steps",
      sessionID: octo,
      steps: [
        { id: "a", title: "a", sideEffect: true },
        { id: "b", title: "b", sideEffect: true },
      ],
    })
    const claimA = TaskPlan.claim(plan.planId, "a")
    expect(claimA.ok).toBe(true)
    const fenceA = claimA.ok ? claimA.fence : -1

    const emit = bridge()
    // 调用开始时只有 step a 被 claim：归属必须在调用开始时绑定。
    emit(toolCall(dsh, 1, "call-a", "bash", { command: "a.sh" }))
    // 同一 session 的第二个 step 被并行 claim。
    const claimB = TaskPlan.claim(plan.planId, "b")
    expect(claimB.ok).toBe(true)
    // 结果迟到：到达时 session 上有两个 activeClaim。
    emit(toolResult(dsh, 2, "call-a", "a out", 0))
    await settle()

    const rowsA = Evidence.forStep(plan.planId, "a")
    expect(rowsA).toHaveLength(1)
    expect(rowsA[0]).toMatchObject({
      planId: plan.planId,
      stepId: "a",
      fence: fenceA,
      tool: "bash",
      command: "a.sh",
      exitCode: 0,
    })
    expect(rowsA[0]?.outputSummary).toBe("a out")
    // 另一个 step 不得被这次结果污染。
    expect(Evidence.forStep(plan.planId, "b")).toEqual([])
  })

  // B05 复现：缺陷修复后把 test.failing 改为 test
  test("B05-2 a late result of a superseded attempt is not credited to the new attempt", async () => {
    await using tmp = await tmpdir()
    const dsh = "ses_b05b_dsh"
    const octo = "ses_b05b_octo"
    RuntimeSessionMap.upsert({ dshSessionID: dsh, octoSessionID: octo, directory: tmp.path, migrated: false })
    const plan = TaskPlan.create({
      title: "retried step",
      sessionID: octo,
      steps: [{ id: "a", title: "a", sideEffect: true, maxAttempts: 2 }],
    })
    const first = TaskPlan.claim(plan.planId, "a")
    expect(first.ok).toBe(true)
    const fenceFirst = first.ok ? first.fence : -1

    const emit = bridge()
    // 旧 attempt 的调用开始。
    emit(toolCall(dsh, 1, "call-old", "bash", { command: "old.sh" }))
    // attempt 失败。M7-4：副作用步骤失败后不会自动重放，必须由产品重新确认；
    // 确认后 session 上换成新 fence 的 claim（本用例的原目标不变：旧 attempt
    // 的迟到结果不得记到新 attempt 上）。
    TaskPlan.fail(plan.planId, "a", "boom", undefined, fenceFirst)
    expect(TaskPlan.claim(plan.planId, "a")).toMatchObject({ ok: false, reason: "resume-blocked" })
    TaskPlan.forceStep(plan.planId, "a")
    const second = TaskPlan.claim(plan.planId, "a")
    expect(second.ok).toBe(true)
    const fenceSecond = second.ok ? second.fence : -1
    expect(fenceSecond).toBeGreaterThan(fenceFirst)
    emit(toolCall(dsh, 2, "call-new", "bash", { command: "new.sh" }))
    // 旧 attempt 的结果迟到。
    emit(toolResult(dsh, 3, "call-old", "old out", 0))
    emit(toolResult(dsh, 4, "call-new", "new out", 0))
    await settle()

    const current = Evidence.forStep(plan.planId, "a", fenceSecond)
    expect(current).toHaveLength(1)
    expect(current[0]).toMatchObject({ stepId: "a", fence: fenceSecond, tool: "bash", command: "new.sh", exitCode: 0 })
    expect(current[0]?.outputSummary).toBe("new out")
  })

  // B05 复现：缺陷修复后把 test.failing 改为 test
  test("B05-3 the same callId in a parent and a child session does not cross-contaminate evidence", async () => {
    await using tmp = await tmpdir()
    const parent = { dsh: "ses_b05c_parent_dsh", octo: "ses_b05c_parent_octo" }
    const child = { dsh: "ses_b05c_child_dsh", octo: "ses_b05c_child_octo" }
    RuntimeSessionMap.upsert({ dshSessionID: parent.dsh, octoSessionID: parent.octo, directory: tmp.path, migrated: false })
    RuntimeSessionMap.upsert({ dshSessionID: child.dsh, octoSessionID: child.octo, directory: tmp.path, migrated: false })
    // 被委派的子会话执行并持有该 step。
    const plan = TaskPlan.create({
      title: "delegated step",
      sessionID: child.octo,
      steps: [{ id: "a", title: "a", sideEffect: true }],
    })
    const claim = TaskPlan.claim(plan.planId, "a")
    expect(claim.ok).toBe(true)
    const fence = claim.ok ? claim.fence : -1

    const emit = bridge()
    // 两个 session 用了同名 callId。
    emit(toolCall(child.dsh, 1, "call-x", "bash", { command: "child.sh" }))
    emit(toolCall(parent.dsh, 2, "call-x", "read", { file_path: "/parent.txt" }))
    emit(toolResult(parent.dsh, 3, "call-x", "parent out", 0))
    emit(toolResult(child.dsh, 4, "call-x", "child out", 0))
    await settle()

    const rows = Evidence.forStep(plan.planId, "a")
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      planId: plan.planId,
      stepId: "a",
      fence,
      sessionID: child.octo,
      tool: "bash",
      command: "child.sh",
      exitCode: 0,
    })
    expect(rows[0]?.outputSummary).toBe("child out")
  })
})

describe("B13 live/history projection consistency", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  // B13 复现：缺陷修复后把 test.failing 改为 test
  test("B13-1 a second attempt of the same turn streams after an earlier assistant message committed", async () => {
    await using tmp = await tmpdir()
    const dsh = "ses_b13a_dsh"
    const octo = "ses_b13a_octo"
    RuntimeSessionMap.upsert({ dshSessionID: dsh, octoSessionID: octo, directory: tmp.path, migrated: false })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: dsh, seq: 1, turn: 1 })
      emit(
        fromSessionEvent(dsh, {
          type: "user/message",
          seq: 2,
          time: 10,
          data: { id: "u1", source: { kind: "user" }, content: [{ type: "text", text: "hi" }] },
        }),
      )
      // 第 1 个 step：带工具调用的 assistant 消息提交。
      emit(
        fromSessionEvent(dsh, {
          type: "assistant/message",
          seq: 3,
          time: 30,
          data: {
            message: {
              id: "msg_step1",
              source: { kind: "model", provider: "p", model: "m" },
              content: [{ type: "tool-call", id: "c1", name: "read", arguments: "{}" }],
            },
          },
        }),
      )
      // 同一 turn 的第 2 个 attempt：最终回答的实时流。
      emit(fromAssistantStreamFrame(dsh, { type: "chunk", attemptId: "att-2", revision: 1, index: 0, chunk: { type: "text-delta", text: "final " } }))
      emit(fromAssistantStreamFrame(dsh, { type: "chunk", attemptId: "att-2", revision: 2, index: 0, chunk: { type: "text-delta", text: "answer" } }))
      emit(
        fromSessionEvent(dsh, {
          type: "assistant/message",
          seq: 6,
          time: 60,
          data: {
            message: {
              id: "msg_step2",
              source: { kind: "model", provider: "p", model: "m" },
              content: [{ type: "text", text: "final answer" }],
            },
          },
        }),
      )
    })

    const deltas = seen.filter((event) => event.type === "message.part.delta")
    expect(deltas.map((event) => event.properties.delta)).toEqual(["final ", "answer"])
    // 临时行在第 2 个 step 提交时被移除，UI 不会同时看到两条。
    const removed = seen.filter((event) => event.type === "message.removed")
    expect(removed).toHaveLength(1)
    expect(removed[0]!.properties.messageID).toBe("msg_stream_att-2")
  })

  // B13 复现：缺陷修复后把 test.failing 改为 test
  test("B13-2 live rows carry the same ids and `created` as the history projection of the same log", async () => {
    await using tmp = await tmpdir()
    const dsh = "ses_b13b_dsh"
    const octo = "ses_b13b_octo"
    RuntimeSessionMap.upsert({ dshSessionID: dsh, octoSessionID: octo, directory: tmp.path, migrated: false })

    const log = [
      { type: "request/header", seq: 1, time: 5, data: { header: { config: { provider: "p", model: "m" } } } },
      { type: "user/message", seq: 2, time: 10, data: { id: "u1", source: { kind: "user" }, content: [{ type: "text", text: "hi" }] } },
      {
        type: "assistant/message",
        seq: 3,
        time: 30,
        data: {
          message: {
            id: "a1",
            source: { kind: "model", provider: "p", model: "m" },
            content: [
              { type: "text", text: "working" },
              { type: "tool-call", id: "c1", name: "bash", arguments: JSON.stringify({ command: "ls" }) },
            ],
          },
        },
      },
      { type: "tool/call", seq: 4, time: 31, data: { turn: 1, step: 1, callId: "c1", name: "bash", arguments: JSON.stringify({ command: "ls" }) } },
      {
        type: "tool/result",
        seq: 5,
        time: 40,
        data: { turn: 1, step: 1, message: { toolCallId: "c1", content: [{ type: "text", text: "a.txt" }], isError: false } },
      },
      {
        type: "assistant/message",
        seq: 6,
        time: 50,
        data: { message: { id: "a2", source: { kind: "model", provider: "p", model: "m" }, content: [{ type: "text", text: "done" }] } },
      },
      { type: "turn/end", seq: 7, time: 55, data: { reason: { kind: "stop" } } },
    ]

    // 历史读取：整段日志一次投影（session-view.ts 的 getRuntimeSessionMessages 路径）。
    const history = toWithParts(log, octo, {
      directory: tmp.path,
      resolveSessionID: (id: string) => RuntimeSessionMap.get(id)?.octoSessionID,
    })

    // 实时：同一条日志逐事件经 bridge 发布。
    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: dsh, seq: 0, turn: 1 })
      for (const event of log) emit(fromSessionEvent(dsh, event))
    })

    const liveInfos = new Map<string, { id: string; role: string; parentID?: string; time: { created: number } }>()
    const liveParts = new Map<string, Record<string, unknown>>()
    for (const event of seen) {
      if (event.type === "message.updated") {
        const info = event.properties.info as { id: string; role: string; parentID?: string; time: { created: number } }
        liveInfos.set(info.id, info)
      }
      if (event.type === "message.part.updated") {
        const part = event.properties.part as { id: string }
        liveParts.set(part.id, part)
      }
    }

    expect(history.map((row) => row.info.id as string)).toEqual(["msg_u1", "msg_a1", "msg_a2"])
    for (const row of history) {
      const live = liveInfos.get(row.info.id)
      expect(live).toBeDefined()
      expect(live!.role).toBe(row.info.role)
      expect(live!.time.created).toBe(row.info.time.created)
      expect(live!.parentID).toBe((row.info as { parentID?: string }).parentID)
      expect([...liveParts.values()].filter((part) => part.messageID === row.info.id).map((part) => part.id).sort()).toEqual(
        row.parts.map((part) => part.id).sort(),
      )
    }
  })

  test("B13-3 events of separate publish batches arrive on the bus in emission order", async () => {
    await using tmp = await tmpdir()
    const dsh = "ses_b13c_dsh"
    const octo = "ses_b13c_octo"
    RuntimeSessionMap.upsert({ dshSessionID: dsh, octoSessionID: octo, directory: tmp.path, migrated: false })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: dsh, seq: 0, turn: 1 })
      for (const [index, id] of ["m1", "m2", "m3", "m4", "m5", "m6"].entries()) {
        emit(
          fromSessionEvent(dsh, {
            type: "assistant/message",
            seq: index + 1,
            time: 100 + index,
            data: { message: { id, source: { kind: "model", provider: "p", model: "m" }, content: [{ type: "text", text: id }] } },
          }),
        )
      }
    })

    const ids = seen
      .filter((event) => event.type === "message.updated")
      .map((event) => (event.properties.info as { id: string }).id)
    expect(ids).toEqual(["msg_m1", "msg_m2", "msg_m3", "msg_m4", "msg_m5", "msg_m6"])
  })
})

// ---------------------------------------------------------------------------
// Test isolation: these suites repoint the process environment (XDG dirs,
// OPENCODE_DB, runtime flags). Bun runs every file in one process, so the
// original environment is restored afterwards — otherwise later files in a
// full-suite run inherit a temp data directory and fail.
// ---------------------------------------------------------------------------
const ORIGINAL_ENV = { ...process.env }
afterAll(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) delete process.env[key]
  }
  Object.assign(process.env, ORIGINAL_ENV)
})
