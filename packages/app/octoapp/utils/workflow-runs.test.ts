import { describe, expect, test } from "bun:test"
import type { RuntimeTrace } from "./runtime-composition"
import {
  applyWorkflowEvent,
  mergeWorkflowRuns,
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

  test("malformed events never invent a run", () => {
    expect(applyWorkflowEvent([], "tool-workflow/run-start", { runId: "run-1" }, 1000, 1)).toEqual([])
    expect(
      applyWorkflowEvent([], "tool-workflow/agent-start", { runId: "missing", seq: 1, label: "x", childId: "c" }),
    ).toEqual([])
    expect(applyWorkflowEvent([], "tool-workflow/agent-end", { runId: "missing", seq: 1, outcome: "completed" })).toEqual(
      [],
    )
    expect(applyWorkflowEvent([], "tool-workflow/run-end", { runId: "missing" })).toEqual([])
    expect(applyWorkflowEvent([], "workflow/run-start", { runId: "run-1", name: "ignored" })).toEqual([])
  })

  test("a tail window with only a terminal event keeps the run and fills it when the start arrives", () => {
    let runs = applyWorkflowEvent([], "tool-workflow/run-end", { runId: "run-tail", stopReason: "completed" }, 1400, 100)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ runId: "run-tail", name: "", stopReason: "completed", endedAt: 1400, endSeq: 100 })

    runs = applyWorkflowEvent(runs, "tool-workflow/run-start", { runId: "run-tail", name: "tail" }, 900, 50)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({
      runId: "run-tail",
      name: "tail",
      startedAt: 900,
      startSeq: 50,
      stopReason: "completed",
      endedAt: 1400,
      endSeq: 100,
    })
  })

  test("a duplicate terminal event never regresses the terminal state", () => {
    let runs = applyWorkflowEvent([], "tool-workflow/run-start", { runId: "run-1", name: "audit" }, 1000, 1)
    runs = applyWorkflowEvent(runs, "tool-workflow/run-end", { runId: "run-1", stopReason: "completed" }, 1200, 2)
    runs = applyWorkflowEvent(runs, "tool-workflow/run-end", { runId: "run-1", stopReason: "error" }, 1300, 3)
    expect(runs[0]).toMatchObject({ stopReason: "completed", endedAt: 1200, endSeq: 2 })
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
              callSeq: 0,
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

  test("two same-name runs associate only through the unique contained start", () => {
    const parsed = workflowRunsFromTrace(
      trace({
        events: [
          { type: "tool-workflow/run-start", seq: 1, time: 1000, data: { runId: "run-a", name: "audit" } },
          { type: "tool-workflow/run-start", seq: 5, time: 1100, data: { runId: "run-b", name: "audit" } },
          { type: "tool-workflow/run-end", seq: 6, time: 1200, data: { runId: "run-a", stopReason: "completed" } },
          { type: "tool-workflow/run-end", seq: 9, time: 1300, data: { runId: "run-b", stopReason: "completed" } },
        ],
        trace: {
          turns: [],
          toolCalls: [
            {
              callId: "call-a",
              name: "workflow",
              arguments: JSON.stringify({ meta: { name: "audit" } }),
              callSeq: 0,
              resultSeq: 3,
              output: 'workflow "audit" started in the background as job job_a.',
            },
            {
              callId: "call-b",
              name: "workflow",
              arguments: JSON.stringify({ meta: { name: "audit" } }),
              callSeq: 4,
              resultSeq: 8,
              output: 'workflow "audit" started in the background as job job_b.',
            },
          ],
        },
      }),
    )
    expect(parsed.find((run) => run.runId === "run-a")?.jobId).toBe("job_a")
    expect(parsed.find((run) => run.runId === "run-b")?.jobId).toBe("job_b")
  })

  test("an ambiguous or name-mismatched tool call leaves the job id unknown", () => {
    const ambiguous = workflowRunsFromTrace(
      trace({
        events: [
          { type: "tool-workflow/run-start", seq: 1, time: 1000, data: { runId: "run-a", name: "audit" } },
          { type: "tool-workflow/run-start", seq: 2, time: 1100, data: { runId: "run-b", name: "audit" } },
        ],
        trace: {
          turns: [],
          toolCalls: [
            {
              callId: "call-1",
              name: "workflow",
              arguments: JSON.stringify({ meta: { name: "audit" } }),
              callSeq: 0,
              resultSeq: 3,
              output: 'workflow "audit" started in the background as job job_x.',
            },
          ],
        },
      }),
    )
    expect(ambiguous.map((run) => run.jobId)).toEqual([undefined, undefined])

    const mismatched = workflowRunsFromTrace(
      trace({
        events: [{ type: "tool-workflow/run-start", seq: 1, time: 1000, data: { runId: "run-a", name: "audit" } }],
        trace: {
          turns: [],
          toolCalls: [
            {
              callId: "call-1",
              name: "workflow",
              arguments: JSON.stringify({ meta: { name: "other" } }),
              callSeq: 0,
              resultSeq: 2,
              output: 'workflow "other" started in the background as job job_y.',
            },
          ],
        },
      }),
    )
    expect(mismatched[0].jobId).toBeUndefined()
  })

  test("merging history into live runs keeps the terminal state", () => {
    const live: WorkflowRunView[] = [
      {
        runId: "run-1",
        name: "audit",
        agents: [{ seq: 1, label: "Scan", childId: "child-1", outcome: "completed" }],
        stopReason: "completed",
        endedAt: 1300,
        endSeq: 4,
        jobId: "job_1",
        mode: "background",
      },
    ]
    const stale: WorkflowRunView[] = [
      {
        runId: "run-1",
        name: "audit",
        agents: [{ seq: 1, label: "Scan", childId: "child-1" }],
        startSeq: 1,
      },
    ]
    expect(mergeWorkflowRuns(live, stale)[0]).toMatchObject({
      stopReason: "completed",
      jobId: "job_1",
      mode: "background",
      endSeq: 4,
    })
    expect(mergeWorkflowRuns(live, stale)[0].agents[0].outcome).toBe("completed")
  })

  test("a run crossing event 10,000 is not truncated", () => {
    const events = Array.from({ length: 10_600 }, (_, index) => {
      const seq = index + 1
      if (seq === 9_900) {
        return { type: "tool-workflow/run-start", seq, time: 1, data: { runId: "run-long", name: "long" } }
      }
      if (seq === 10_501) {
        return { type: "tool-workflow/run-end", seq, time: 2, data: { runId: "run-long", stopReason: "completed" } }
      }
      return { type: "turn/start", seq, time: 0, data: {} }
    })
    const parsed = workflowRunsFromTrace(trace({ events }))
    expect(parsed).toHaveLength(1)
    expect(parsed[0].runId).toBe("run-long")
    expect(parsed[0].stopReason).toBe("completed")
  })
})
