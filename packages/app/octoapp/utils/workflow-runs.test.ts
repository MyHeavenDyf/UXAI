import { describe, expect, test } from "bun:test"
import type { RuntimeTrace } from "./runtime-composition"
import {
  applyWorkflowEvent,
  workflowJobIdFromToolCall,
  workflowPhases,
  workflowRunsFromTrace,
  type WorkflowRunView,
} from "./workflow-runs"

const trace = (overrides: Partial<RuntimeTrace> = {}): RuntimeTrace => ({
  sessionID: "ses_1",
  dshSessionID: "dsh_1",
  fromSeq: 0,
  limit: 1000,
  events: [],
  messages: [],
  trace: { turns: [], toolCalls: [] },
  nextFromSeq: 0,
  hasMore: false,
  ...overrides,
})

describe("M15 workflow run projection", () => {
  test("durable events create and settle a run with ordered agents", () => {
    let runs: WorkflowRunView[] = []
    runs = applyWorkflowEvent(runs, "tool-workflow/run-start", { runId: "run-1", name: "audit" }, 1000, 1)
    runs = applyWorkflowEvent(
      runs,
      "tool-workflow/agent-start",
      { runId: "run-1", seq: 2, label: "Scan B", phase: "scan", childId: "child-2" },
      1100,
      2,
    )
    runs = applyWorkflowEvent(
      runs,
      "tool-workflow/agent-start",
      { runId: "run-1", seq: 1, label: "Scan A", phase: "scan", childId: "child-1" },
      1200,
      3,
    )
    runs = applyWorkflowEvent(
      runs,
      "tool-workflow/agent-end",
      { runId: "run-1", seq: 2, outcome: "completed" },
      1300,
      4,
    )
    runs = applyWorkflowEvent(runs, "tool-workflow/run-end", { runId: "run-1", stopReason: "error" }, 1400, 5)

    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({
      runId: "run-1",
      name: "audit",
      stopReason: "error",
      startedAt: 1000,
      endedAt: 1400,
    })
    expect(runs[0].agents.map((agent) => agent.seq)).toEqual([1, 2])
    expect(runs[0].agents[1].outcome).toBe("completed")
    expect(workflowPhases(runs[0])).toEqual([
      {
        phase: "scan",
        agents: [
          { seq: 1, label: "Scan A", phase: "scan", childId: "child-1" },
          { seq: 2, label: "Scan B", phase: "scan", childId: "child-2", outcome: "completed" },
        ],
      },
    ])
  })

  test("malformed or orphan events never invent a run", () => {
    expect(applyWorkflowEvent([], "tool-workflow/run-start", { runId: "run-1" }, 1000, 1)).toEqual([])
    expect(
      applyWorkflowEvent([], "tool-workflow/agent-start", { runId: "missing", seq: 1, label: "x", childId: "c" }),
    ).toEqual([])
    expect(applyWorkflowEvent([], "tool-workflow/agent-end", { runId: "missing", seq: 1, outcome: "completed" })).toEqual(
      [],
    )
    expect(applyWorkflowEvent([], "tool-workflow/run-end", { runId: "missing", stopReason: "completed" })).toEqual([])
    expect(applyWorkflowEvent([], "workflow/run-start", { runId: "run-1", name: "ignored" })).toEqual([])
  })

  test("a background tool result supplies the job id for the matching run", () => {
    const parsed = workflowRunsFromTrace(
      trace({
        events: [
          { type: "tool-workflow/run-start", seq: 1, time: 1000, data: { runId: "run-1", name: "audit" } },
          {
            type: "tool-workflow/agent-start",
            seq: 2,
            time: 1100,
            data: { runId: "run-1", seq: 1, label: "Scan", childId: "child-1" },
          },
          { type: "tool-workflow/run-end", seq: 3, time: 1200, data: { runId: "run-1", stopReason: "completed" } },
        ],
        trace: {
          turns: [],
          toolCalls: [
            {
              callId: "call-1",
              name: "workflow",
              arguments: JSON.stringify({ meta: { name: "audit", description: "audit the tree" } }),
              resultSeq: 4,
              output:
                'workflow "audit" started in the background as job job_123. Its return value arrives with the completion notice; check on it with job_output, stop it with job_kill.',
            },
          ],
        },
      }),
    )
    expect(parsed).toHaveLength(1)
    expect(parsed[0].jobId).toBe("job_123")
    expect(parsed[0].agents).toHaveLength(1)
  })

  test("a foreground workflow has no job id and its tool call still names the run", () => {
    expect(
      workflowJobIdFromToolCall({
        callId: "call-2",
        name: "workflow",
        arguments: JSON.stringify({ meta: { name: "audit", description: "x" } }),
        resultSeq: 8,
        output: 'workflow "audit" completed (1 agent).\nReturn value:\n[]',
      }),
    ).toEqual({ name: "audit" })
  })
})
