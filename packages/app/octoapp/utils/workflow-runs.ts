import type { RuntimeTrace, RuntimeTraceToolCall } from "./runtime-composition"

export type WorkflowAgentOutcome = "completed" | "failed" | "cancelled"
export type WorkflowStopReason = "completed" | "cancelled" | "error"

export type WorkflowAgentView = {
  seq: number
  label: string
  phase?: string
  childId: string
  outcome?: WorkflowAgentOutcome
}

export type WorkflowRunView = {
  runId: string
  name: string
  agents: WorkflowAgentView[]
  stopReason?: WorkflowStopReason
  jobId?: string
  startedAt?: number
  endedAt?: number
  /** Internal ordering anchor used only to match a tool result to its run. */
  startSeq?: number
}

type WorkflowEventData = {
  runId?: unknown
  name?: unknown
  seq?: unknown
  label?: unknown
  phase?: unknown
  childId?: unknown
  outcome?: unknown
  stopReason?: unknown
}

function record(value: unknown): WorkflowEventData | undefined {
  if (value === null || typeof value !== "object") return undefined
  return value as WorkflowEventData
}

function string(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function outcome(value: unknown): WorkflowAgentOutcome | undefined {
  return value === "completed" || value === "failed" || value === "cancelled" ? value : undefined
}

function stopReason(value: unknown): WorkflowStopReason | undefined {
  return value === "completed" || value === "cancelled" || value === "error" ? value : undefined
}

function replaceRun(runs: WorkflowRunView[], runId: string, update: (run: WorkflowRunView) => WorkflowRunView) {
  const index = runs.findIndex((run) => run.runId === runId)
  if (index < 0) return runs
  const next = runs.slice()
  next[index] = update(runs[index])
  return next
}

/**
 * Fold one durable `tool-workflow/*` event into the run view. Unknown or
 * malformed events are ignored: the panel never invents a run from a guess.
 */
export function applyWorkflowEvent(
  runs: WorkflowRunView[],
  event: string,
  data: unknown,
  time?: number,
  seq?: number,
): WorkflowRunView[] {
  const value = record(data)
  const runId = string(value?.runId)
  if (!value || !runId) return runs

  if (event === "tool-workflow/run-start") {
    const name = string(value.name)
    if (!name) return runs
    const existing = runs.find((run) => run.runId === runId)
    if (existing) {
      return replaceRun(runs, runId, (run) => ({ ...run, name, startedAt: run.startedAt ?? time, startSeq: run.startSeq ?? seq }))
    }
    return [
      ...runs,
      {
        runId,
        name,
        agents: [],
        startedAt: time,
        startSeq: seq,
      },
    ]
  }

  if (event === "tool-workflow/agent-start") {
    const agentSeq = number(value.seq)
    const label = string(value.label)
    const childId = string(value.childId)
    if (agentSeq === undefined || !label || !childId) return runs
    return replaceRun(runs, runId, (run) => {
      const existing = run.agents.find((agent) => agent.seq === agentSeq)
      const agent: WorkflowAgentView = {
        seq: agentSeq,
        label,
        ...(string(value.phase) === undefined ? {} : { phase: string(value.phase) }),
        childId,
        ...(existing?.outcome === undefined ? {} : { outcome: existing.outcome }),
      }
      return {
        ...run,
        agents: existing
          ? run.agents.map((current) => (current.seq === agentSeq ? agent : current))
          : [...run.agents, agent].sort((a, b) => a.seq - b.seq),
      }
    })
  }

  if (event === "tool-workflow/agent-end") {
    const agentSeq = number(value.seq)
    const result = outcome(value.outcome)
    if (agentSeq === undefined || result === undefined) return runs
    return replaceRun(runs, runId, (run) => ({
      ...run,
      agents: run.agents.map((agent) => (agent.seq === agentSeq ? { ...agent, outcome: result } : agent)),
    }))
  }

  if (event === "tool-workflow/run-end") {
    const result = stopReason(value.stopReason)
    if (result === undefined) return runs
    return replaceRun(runs, runId, (run) => ({ ...run, stopReason: result, endedAt: time }))
  }

  return runs
}

/** Extract the job id and workflow name a background `workflow` tool result carries. */
export function workflowJobIdFromToolCall(call: RuntimeTraceToolCall): { name?: string; jobId?: string } {
  if (call.name !== "workflow") return {}
  let name: string | undefined
  try {
    const args = JSON.parse(call.arguments) as { meta?: { name?: unknown } }
    name = string(args.meta?.name)
  } catch {
    name = undefined
  }
  const match = call.output?.match(/as job ([^\s]+)/)
  const jobId = match?.[1]?.replace(/\.$/, "")
  return { ...(name === undefined ? {} : { name }), ...(jobId === undefined ? {} : { jobId }) }
}

/**
 * Build read-only run history from a trace page. Durable events are the
 * source of truth; the tool result only supplies the background job id.
 */
export function workflowRunsFromTrace(trace: RuntimeTrace): WorkflowRunView[] {
  const events = trace.events
    .filter((event) => typeof event.type === "string" && event.type.startsWith("tool-workflow/"))
    .slice()
    .sort((a, b) => (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER))
  let runs: WorkflowRunView[] = []
  for (const event of events) {
    if (!event.type) continue
    runs = applyWorkflowEvent(runs, event.type, event.data, event.time, event.seq)
  }
  for (const call of trace.trace.toolCalls) {
    const { name, jobId } = workflowJobIdFromToolCall(call)
    if (!name || !jobId) continue
    const candidates = runs.filter((run) => run.name === name && run.jobId === undefined)
    if (candidates.length === 0) continue
    const beforeResult = call.resultSeq === undefined ? candidates : candidates.filter((run) => (run.startSeq ?? 0) <= call.resultSeq!)
    const match = (beforeResult.length > 0 ? beforeResult : candidates).reduce((best, run) =>
      (run.startSeq ?? 0) >= (best.startSeq ?? 0) ? run : best,
    )
    runs = replaceRun(runs, match.runId, (run) => ({ ...run, jobId }))
  }
  return runs
}

/** Group agents by their declared phase, preserving sequence order. */
export function workflowPhases(run: WorkflowRunView): Array<{ phase: string; agents: WorkflowAgentView[] }> {
  const groups = new Map<string, WorkflowAgentView[]>()
  for (const agent of run.agents) {
    const phase = agent.phase ?? ""
    const list = groups.get(phase) ?? []
    list.push(agent)
    groups.set(phase, list)
  }
  return [...groups.entries()].map(([phase, agents]) => ({ phase, agents }))
}
