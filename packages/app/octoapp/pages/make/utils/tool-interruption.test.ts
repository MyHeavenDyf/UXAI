import { describe, expect, test } from "bun:test"
import { isStaleToolContext, resolveToolStatus } from "./tool-interruption"
import { taskDisplayStatus } from "./task-call"

const idleReady = { sessionStatus: "idle", sessionStatusReady: true } as const

describe("isStaleToolContext", () => {
  test("keeps a tool running while the session is active, waiting or retrying", () => {
    expect(isStaleToolContext({ ...idleReady, sessionStatus: "busy", isLatestTurn: true })).toBe(false)
    expect(isStaleToolContext({ ...idleReady, waiting: true, isLatestTurn: true })).toBe(false)
    expect(isStaleToolContext({ ...idleReady, retrying: true, isLatestTurn: true })).toBe(false)
  })

  test("does not use idle before the status snapshot has loaded", () => {
    expect(
      isStaleToolContext({
        sessionStatus: "idle",
        sessionStatusReady: false,
        isLatestTurn: true,
        isLatestAssistantMessage: true,
      }),
    ).toBe(false)
  })

  test("marks a leftover tool in a finished turn as stale", () => {
    expect(
      isStaleToolContext({
        ...idleReady,
        isLatestTurn: true,
        isLatestAssistantMessage: true,
        assistantCompleted: true,
      }),
    ).toBe(true)
    expect(isStaleToolContext({ ...idleReady, isLatestTurn: false })).toBe(true)
    expect(isStaleToolContext({ ...idleReady, isLatestTurn: true, isLatestAssistantMessage: false })).toBe(true)
  })

  test("keeps a child agent's running task while the child session is active", () => {
    expect(
      isStaleToolContext({
        ...idleReady,
        isLatestTurn: true,
        isLatestAssistantMessage: true,
        assistantCompleted: false,
        childActive: true,
      }),
    ).toBe(false)
    expect(
      isStaleToolContext({
        ...idleReady,
        isLatestTurn: true,
        isLatestAssistantMessage: true,
        assistantCompleted: true,
        childActive: true,
      }),
    ).toBe(true)
  })

  test("marks an older task call stale when the same child session has a newer task call", () => {
    expect(
      isStaleToolContext({
        ...idleReady,
        isLatestTurn: true,
        isLatestAssistantMessage: true,
        childActive: true,
        hasNewerTaskCall: true,
      }),
    ).toBe(true)
  })
})

describe("resolveToolStatus", () => {
  test("keeps real running tools unchanged", () => {
    expect(resolveToolStatus({ stateStatus: "running", context: { isLatestTurn: true, sessionStatus: "busy", sessionStatusReady: true } })).toBe("running")
    expect(resolveToolStatus({ stateStatus: "pending", context: { isLatestTurn: true, sessionStatus: "busy", sessionStatusReady: true } })).toBe("running")
  })

  test("distinguishes user cancellation from abnormal interruption and unknown results", () => {
    expect(resolveToolStatus({ stateStatus: "error", stateError: "Cancelled" })).toBe("cancelled")
    expect(
      resolveToolStatus({
        stateStatus: "error",
        stateError: "Tool execution aborted",
        metadata: { interrupted: true, resultUnknown: true },
        context: { messageAborted: true },
      }),
    ).toBe("cancelled")
    expect(
      resolveToolStatus({
        stateStatus: "error",
        stateError: "Tool execution aborted",
        metadata: { interrupted: true, resultUnknown: true },
      }),
    ).toBe("unknown")
    expect(resolveToolStatus({ stateStatus: "error", stateError: "Tool execution aborted" })).toBe("interrupted")
    expect(resolveToolStatus({ stateStatus: "error", stateError: "boom" })).toBe("error")
  })

  test("prefers interrupted/resultUnknown metadata over a generic completed state", () => {
    expect(resolveToolStatus({ stateStatus: "completed", metadata: { interrupted: true } })).toBe("interrupted")
    expect(resolveToolStatus({ stateStatus: "completed", metadata: { resultUnknown: true } })).toBe("unknown")
  })

  test("only rewrites stale pending/running parts and never completed tools", () => {
    const stale = { isLatestTurn: true, isLatestAssistantMessage: true, sessionStatus: "idle", sessionStatusReady: true }
    expect(resolveToolStatus({ stateStatus: "running", context: stale })).toBe("unknown")
    expect(resolveToolStatus({ stateStatus: "pending", context: stale })).toBe("interrupted")
    expect(resolveToolStatus({ stateStatus: "completed", context: stale })).toBe("done")
  })
})

describe("taskDisplayStatus interruption context", () => {
  test("keeps a running child task and marks an older reused task stale", () => {
    const context = { isLatestTurn: true, isLatestAssistantMessage: true, sessionStatus: "idle", sessionStatusReady: true }
    expect(
      taskDisplayStatus({
        stateStatus: "running",
        metadata: { taskStatus: "pending" },
        context: { ...context, childActive: true },
      }),
    ).toBe("running")
    expect(
      taskDisplayStatus({
        stateStatus: "running",
        metadata: { taskStatus: "pending" },
        context: { ...context, childActive: true, hasNewerTaskCall: true },
      }),
    ).toBe("unknown")
    expect(
      taskDisplayStatus({
        stateStatus: "pending",
        context: { ...context, assistantCompleted: true },
      }),
    ).toBe("interrupted")
  })

  test("keeps user cancellation and abnormal interruption separate for task tools", () => {
    expect(taskDisplayStatus({ stateStatus: "error", stateError: "Cancelled" })).toBe("cancelled")
    expect(taskDisplayStatus({ stateStatus: "error", stateError: "Tool execution aborted" })).toBe("interrupted")
    expect(
      taskDisplayStatus({
        stateStatus: "error",
        stateError: "Tool execution aborted",
        metadata: { interrupted: true, resultUnknown: true },
      }),
    ).toBe("unknown")
  })
})
