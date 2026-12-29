import { channel } from "node:diagnostics_channel"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { sanitizeDesignTrace, type DesignTraceEvent } from "@opencode-ai/core/design-preview-trace"
import { DesignTimeline } from "@/session/design-timeline"

const events: DesignTraceEvent[] = []
const raw: unknown[] = []
const bus = channel("octo.design-preview")
const receive = (event: unknown) => {
  raw.push(event)
  const safe = sanitizeDesignTrace(event)
  if (safe) events.push(safe)
}
const root = { agent: "octo_make", sessionID: "s", messageID: "m", child: false }

beforeEach(() => {
  events.length = 0
  raw.length = 0
  bus.subscribe(receive)
})

afterEach(() => {
  bus.unsubscribe(receive)
  expect(raw).toEqual(events)
})

test("parallel child and parent tools count wall time only once across both execution paths", () => {
  let time = 0
  const clock = () => time
  const turn = new DesignTimeline.Turn(root, 0, undefined, clock)
  const parent = new DesignTimeline.Step(turn, "assistant", 1, 0)
  parent.start("task", "task", {})
  parent.link("task", "child")
  time = 5
  const child = new DesignTimeline.Turn(
    { agent: "octo_design", sessionID: "s2", messageID: "child", child: true },
    time,
    turn,
    clock,
  )
  const step = new DesignTimeline.Step(child, "assistant2", 1, time)
  step.bind("same", "missing")({ stage: "tool.persist" })
  step.start("same", "read", { filePath: "private/index.html" })
  time = 10
  parent.start("same", "bash", { command: "ls private" })
  parent.start("same", "bash", {})
  time = 25
  step.end("same", { output: "private", metadata: { truncated: true } })
  step.start("same", "read", {})
  step.end("same", undefined, "failure")
  step.close()
  child.end("success")
  time = 35
  parent.end("same", { metadata: { exit: 2 } })
  time = 60
  parent.end("task")
  parent.close()
  turn.end("success")

  const calls = events.filter((e) => e.stage === "tool.start")
  expect(events.find((e) => e.stage === "tool.persist")).toMatchObject({
    session: calls[0].session,
    turn: calls[0].turn,
    parentCall: calls[0].call,
    call: calls[1].call,
    scope: "missing",
  })
  expect(calls.map((e) => e.parallel)).toEqual([0, 1, 2])
  expect(new Set(calls.map((e) => e.call)).size).toBe(3)
  expect(events.filter((e) => e.stage === "tool.end")).toMatchObject([
    {
      seq: 2,
      parentCall: calls[0].call,
      tool: "read",
      target: "index",
      durationMs: 20,
      outputBytes: 7,
      truncated: true,
    },
    { seq: 3, tool: "bash", action: "list", outcome: "failure", exitCode: 2, durationMs: 25 },
    { seq: 1, tool: "task", durationMs: 60 },
  ])
  expect(events.at(-1)).toMatchObject({
    stage: "turn.end",
    durationMs: 60,
    summary: {
      tools: 3,
      reads: 1,
      commands: 1,
      tasks: 1,
      failures: 1,
      maxParallel: 2,
      toolBusyMs: 30,
      slowestTool: "bash",
      slowestCall: calls[2].call,
      slowestMs: 25,
    },
  })
  expect(JSON.stringify(events)).not.toContain("private")
  expect(DesignTimeline.get("assistant2")).toBeUndefined()
  expect(DesignTimeline.get("assistant")).toBeUndefined()
})

test("retries restart first response timing and close stranded calls even on cancellation", () => {
  let time = 0
  const turn = new DesignTimeline.Turn(root, 0, undefined, () => time)
  const step = new DesignTimeline.Step(turn, "assistant", 1, time)
  time = 7
  step.ready()
  step.dispatch()
  step.progress({ type: "text-delta", text: "" })
  time = 21
  step.progress({ type: "reasoning-delta", text: "private" })
  step.progress({ type: "tool-call" })
  step.start("id", "read", {})
  step.retry(100)
  step.retry(0)
  time = 121
  step.dispatch()
  step.progress({ type: "tool-input-start" })
  step.start("id", "bash", {})
  const permission = step.permission("id")
  time = 150
  permission?.("denied")
  step.end("id", undefined, "denied")
  step.reject("bad")
  step.start("bad", "execute_tool", {})
  step.end("bad", {})
  step.start("pending", "skill", {})
  step.modelEnd("cancelled")
  step.close()
  turn.end("cancelled")
  expect(events.filter((e) => e.stage === "model.first").map((e) => e.waitMs)).toEqual([14, 0])
  expect(events.filter((e) => e.stage === "model.retry").map((e) => e.waitMs)).toEqual([100])
  expect(events.find((e) => e.stage === "permission.end")).toMatchObject({ durationMs: 29, outcome: "denied" })
  expect(events.filter((e) => e.stage === "tool.end").map((e) => e.outcome)).toEqual([
    "interrupted",
    "denied",
    "failure",
    "interrupted",
  ])
  expect(events.at(-1)).toMatchObject({
    outcome: "cancelled",
    summary: { retries: 1, modelRequests: 2, maxFirstMs: 14, tools: 4, failures: 4 },
  })
  expect(JSON.stringify(events)).not.toContain("private")
})

test("shell timeout and abort are distinct, repeat guards stay observable after settlement", () => {
  const turn = new DesignTimeline.Turn(root, 0, undefined, () => 10)
  const step = new DesignTimeline.Step(turn, "shell", 1, 0)
  step.start("one", "bash", { command: "ls private" })
  step.end("one", { metadata: { exit: null } })
  step.start("two", "bash", { command: "ls private" })
  step.end("two", { metadata: { exit: null } }, "cancelled")
  step.permission("two", "repeat_guard")?.("denied")
  step.close()
  turn.end("cancelled")
  const results = events.filter((e) => e.stage === "tool.end")
  expect(results.map((e) => e.outcome)).toEqual(["timeout", "cancelled"])
  expect(results[0].targetKey).toBe(results[1].targetKey)
  expect(events.find((e) => e.stage === "permission.end")).toMatchObject({
    reason: "repeat_guard",
    seq: 2,
    outcome: "denied",
  })
})
