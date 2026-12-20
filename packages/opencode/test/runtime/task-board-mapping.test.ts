import { describe, expect, test } from "bun:test"
import {
  boardCreateRequest,
  boardDependencyUpdate,
  boardLinkOf,
  boardUpdateRequest,
  taskBoardMode,
  toBoardStatus,
  withBoardLink,
  type BoardStep,
} from "../../src/runtime/task-board"
import type { PlanStepSpec } from "../../src/runtime/task-plan"

function spec(overrides: Partial<PlanStepSpec> = {}): PlanStepSpec {
  return { id: "s1", title: "Step 1", ...overrides }
}

function step(overrides: Partial<BoardStep> = {}): BoardStep {
  return {
    spec: spec(),
    status: "queued",
    blocked: false,
    resumeBlocked: false,
    attempts: 0,
    maxAttempts: 1,
    state: "queued",
    ...overrides,
  }
}

describe("M11-B-3 task board mapping", () => {
  test("task board mode defaults to write on DSH and is never on in-tree", () => {
    expect(taskBoardMode({ flag: undefined, runtime: "dsh" })).toBe("write")
    expect(taskBoardMode({ flag: "write", runtime: "dsh" })).toBe("write")
    expect(taskBoardMode({ flag: "shadow", runtime: "dsh" })).toBe("shadow")
    expect(taskBoardMode({ flag: "write", runtime: "in-tree" })).toBe("off")
    expect(taskBoardMode({ flag: "nonsense", runtime: "dsh" })).toBe("off")
  })

  test("five product statuses and overlay states map to four DSH statuses", () => {
    expect(toBoardStatus(step({ status: "queued" }))).toBe("pending")
    expect(toBoardStatus(step({ status: "running" }))).toBe("in_progress")
    expect(toBoardStatus(step({ status: "succeeded" }))).toBe("completed")
    expect(toBoardStatus(step({ status: "cancelled" }))).toBe("deleted")
    expect(toBoardStatus(step({ status: "failed", attempts: 0, maxAttempts: 1 }))).toBe("pending")
    expect(toBoardStatus(step({ status: "failed", attempts: 1, maxAttempts: 1 }))).toBe("deleted")
    expect(toBoardStatus(step({ status: "failed", attempts: 1, maxAttempts: 1, resumeBlocked: true }))).toBe("pending")
    expect(toBoardStatus(step({ status: "failed", attempts: 1, maxAttempts: 1, state: "awaiting_disposition" }))).toBe("pending")
    expect(toBoardStatus(step({ status: "queued", state: "awaiting_confirmation" }))).toBe("pending")
  })

  test("board task create request uses the product title and prompt", () => {
    expect(boardCreateRequest(step({ spec: spec({ title: "Build", prompt: "Build the page" }) }))).toEqual({
      subject: "Build",
      description: "Build the page",
    })
    expect(boardCreateRequest(step({ spec: spec({ title: "Build" }) }))).toEqual({
      subject: "Build",
      description: "Build",
    })
  })

  test("dependencies map product step ids to DSH task ids", () => {
    const dependent = step({ spec: spec({ id: "s2", title: "Step 2", dependsOn: ["s0", "s1"] }) })
    expect(boardDependencyUpdate(dependent, new Map([["s0", "t0"], ["s1", "t1"]]))).toEqual({
      blockedBy: ["t0", "t1"],
    })
    expect(boardDependencyUpdate(step(), new Map())).toBeUndefined()
    expect(() => boardDependencyUpdate(dependent, new Map([["s0", "t0"]]))).toThrow(
      'step "s2" depends on "s1" with no DSH task link',
    )
  })

  test("board update requests carry the expected revision and require a link", () => {
    expect(boardUpdateRequest(step({ dshTaskId: "t1", dshRevision: 3 }), "claim", 3)).toEqual({
      taskId: "t1",
      expectedRevision: 3,
      action: "claim",
    })
    expect(() => boardUpdateRequest(step(), "claim", 0)).toThrow('step "s1" has no DSH task link')
  })

  test("board link helpers preserve the overlay and round-trip", () => {
    const payload = { attempts: 2, lastError: "boom" }
    const linked = withBoardLink(payload, { dshTaskId: "t1", dshRevision: 4 })
    expect(linked).toEqual({ attempts: 2, lastError: "boom", dshTaskId: "t1", dshRevision: 4 })
    expect(boardLinkOf(linked)).toEqual({ dshTaskId: "t1", dshRevision: 4 })
    expect(boardLinkOf(payload)).toBeUndefined()
    expect(boardLinkOf({ dshTaskId: "t1" })).toBeUndefined()
  })
})
