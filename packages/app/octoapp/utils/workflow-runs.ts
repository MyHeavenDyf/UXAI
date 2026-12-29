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

export type WorkflowRunMode = "foreground" | "background" | "unknown"

export type WorkflowRunView = {
  runId: string
  name: string
  agents: WorkflowAgentView[]
  stopReason?: WorkflowStopReason
  jobId?: string
  startedAt?: number
  endedAt?: number
  /** Internal ordering anchors used only to verify a tool call started this run. */
  startSeq?: number
  endSeq?: number
  /** Set only when a unique workflow tool call proves the execution mode. */
  mode?: WorkflowRunMode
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
      return replaceRun(runs, runId, (run) => ({
        ...run,
        name: run.name || name,
        startedAt: run.startedAt ?? time,
        startSeq: run.startSeq ?? seq,
      }))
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
    const existing = runs.find((run) => run.runId === runId)
    if (existing === undefined) {
      // A tail window may contain only the terminal event. Keep the run
      // identifiable until its start event arrives or an older page is loaded.
      return [
        ...runs,
        {
          runId,
          name: "",
          agents: [],
          stopReason: result,
          endedAt: time,
          endSeq: seq,
        },
      ]
    }
    return replaceRun(runs, runId, (run) => ({
      ...run,
      stopReason: run.stopReason ?? result,
      endedAt: run.endedAt ?? time,
      endSeq: run.endSeq ?? seq,
    }))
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

function toolCallMode(call: RuntimeTraceToolCall, jobId: string | undefined): WorkflowRunMode | undefined {
  if (jobId !== undefined) return "background"
  if (call.output?.startsWith('workflow "')) return "foreground"
  return undefined
}

/**
 * Associate one tool call with the single run whose durable start falls inside
 * the call's own [callSeq, resultSeq] interval. The name is a consistency
 * check, not the matching key; an ambiguous interval is left unassociated.
 */
function associateWorkflowToolCall(runs: WorkflowRunView[], call: RuntimeTraceToolCall): WorkflowRunView[] {
  if (call.name !== "workflow") return runs
  if (call.callSeq === undefined || call.resultSeq === undefined) return runs
  const { name, jobId } = workflowJobIdFromToolCall(call)
  if (name === undefined) return runs
  const mode = toolCallMode(call, jobId)
  if (mode === undefined) return runs
  const candidates = runs.filter(
    (run) =>
      run.mode === undefined &&
      run.jobId === undefined &&
      run.startSeq !== undefined &&
      run.startSeq >= call.callSeq! &&
      run.startSeq <= call.resultSeq!,
  )
  if (candidates.length !== 1) return runs
  const match = candidates[0]!
  if (match.name !== name) return runs
  return replaceRun(runs, match.runId, (run) => ({
    ...run,
    ...(jobId === undefined ? {} : { jobId }),
    mode,
  }))
}

/**
 * Build read-only run history from a trace page. Durable events are the
 * source of truth; a background job id is accepted only when a unique
 * workflow tool call contains the run's start event in its own interval.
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
    runs = associateWorkflowToolCall(runs, call)
  }
  return runs
}

/** Merge by runId, keeping terminal state and the richest known identity. */
export function mergeWorkflowRuns(current: WorkflowRunView[], incoming: WorkflowRunView[]): WorkflowRunView[] {
  const merged = new Map(current.map((run) => [run.runId, run]))
  for (const run of incoming) {
    const existing = merged.get(run.runId)
    if (!existing) {
      merged.set(run.runId, run)
      continue
    }
    merged.set(run.runId, {
      ...run,
      ...existing,
      name: existing.name || run.name,
      agents: mergeWorkflowAgents(existing.agents, run.agents),
      startedAt: existing.startedAt ?? run.startedAt,
      endedAt: existing.endedAt ?? run.endedAt,
      startSeq: existing.startSeq ?? run.startSeq,
      endSeq: existing.endSeq ?? run.endSeq,
      stopReason: existing.stopReason ?? run.stopReason,
      jobId: existing.jobId ?? run.jobId,
      mode: existing.mode ?? run.mode,
    })
  }
  return [...merged.values()].sort((a, b) => runOrder(a) - runOrder(b))
}

function runOrder(run: WorkflowRunView) {
  return run.startSeq ?? run.endSeq ?? Number.MAX_SAFE_INTEGER
}

function mergeWorkflowAgents(current: WorkflowAgentView[], incoming: WorkflowAgentView[]): WorkflowAgentView[] {
  const merged = new Map<number, WorkflowAgentView>()
  for (const agent of [...current, ...incoming]) {
    const existing = merged.get(agent.seq)
    if (!existing) {
      merged.set(agent.seq, agent)
      continue
    }
    merged.set(agent.seq, {
      ...agent,
      ...existing,
      outcome: existing.outcome ?? agent.outcome,
    })
  }
  return [...merged.values()].sort((a, b) => a.seq - b.seq)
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
