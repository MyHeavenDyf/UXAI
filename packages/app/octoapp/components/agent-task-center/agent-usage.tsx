import { For, Show, createMemo } from "solid-js"
import type { JSX } from "solid-js"
import {
  averageTtft,
  formatDuration,
  type RuntimeAgentInstance,
  type RuntimeTokenUsage,
  type SessionStats,
} from "@/utils/runtime-composition"
import type { AgentTaskPlan } from "@/context/agent-task"
import { useTaskText } from "./text"

export type AgentUsageProps = {
  usage?: RuntimeTokenUsage | null
  stats?: SessionStats
  family?: AgentUsageEntry[]
  plans?: AgentTaskPlan[]
  /** M12.1-0-4: task summary is scoped to the selected plan when one is given. */
  planId?: string
  startedAt?: number
  finishedAt?: number
  firstEventAt?: number
  reasoningTokens?: number
  cost?: number
  loading?: boolean
  error?: string
  t?: (key: string, params?: Record<string, string | number>) => string
}

export type AgentUsageEntry = {
  instance: RuntimeAgentInstance
  usage?: RuntimeTokenUsage | null
  stats?: SessionStats
  reasoningTokens?: number
  cost?: number
}

export type UsageTotals = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  reasoning: number
  cost: number
  turns: number
  steps: number
  llmMs: number
  toolMs: number
  ttftMs: number
  ttftSteps: number
  decodeTokens: number
  agents: number
  usageComplete: boolean
  reasoningComplete: boolean
  costComplete: boolean
  statsComplete: boolean
}

export type UsageGroup = {
  key: string
  label?: string
  totals: UsageTotals
  entries: AgentUsageEntry[]
}

export type TaskSummary = {
  plans: number
  succeeded: number
  failed: number
  cancelled: number
  retries: number
  accepted: number
  rejected: number
  partial: number
  pending: number
  cancelledAcceptance: number
  decided: number
  verified: number
  verifiedPassed: number
  passRate?: number
}

export type ModelCostInfo = {
  input: number
  output: number
  cache: { read: number; write: number }
  experimentalOver200K?: {
    input: number
    output: number
    cache: { read: number; write: number }
  }
}

/** Standard provider price calculation; undefined when the catalog has no pricing. */
export function usageCost(usage: RuntimeTokenUsage | null | undefined, cost: ModelCostInfo | undefined) {
  if (usage === null || usage === undefined || cost === undefined) return undefined
  const rates = cost.experimentalOver200K && usage.uncachedInputTokens + usage.cacheReadTokens > 200_000
    ? cost.experimentalOver200K
    : cost
  return (
    (usage.uncachedInputTokens * rates.input +
      usage.outputTokens * rates.output +
      usage.cacheReadTokens * rates.cache.read +
      usage.cacheWriteTokens * rates.cache.write) /
    1_000_000
  )
}

export function formatCost(cost: number | undefined) {
  return cost === undefined ? undefined : `$${cost.toFixed(6)}`
}

const emptyTotals = (): UsageTotals => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 0,
  cost: 0,
  turns: 0,
  steps: 0,
  llmMs: 0,
  toolMs: 0,
  ttftMs: 0,
  ttftSteps: 0,
  decodeTokens: 0,
  agents: 0,
  usageComplete: true,
  reasoningComplete: true,
  costComplete: true,
  statsComplete: true,
})

function addTotals(totals: UsageTotals, entry: AgentUsageEntry) {
  totals.agents += 1
  if (entry.usage === undefined || entry.usage === null) {
    totals.usageComplete = false
  } else {
    totals.input += entry.usage.uncachedInputTokens
    totals.output += entry.usage.outputTokens
    totals.cacheRead += entry.usage.cacheReadTokens
    totals.cacheWrite += entry.usage.cacheWriteTokens
  }
  if (entry.stats === undefined) {
    totals.statsComplete = false
  } else {
    totals.turns += entry.stats.turns
    totals.steps += entry.stats.steps
    totals.llmMs += entry.stats.llmMs
    totals.toolMs += entry.stats.toolMs
    totals.ttftMs += entry.stats.ttftMs
    totals.ttftSteps += entry.stats.ttftSteps
    totals.decodeTokens += entry.stats.decodeTokens
  }
  if (entry.reasoningTokens === undefined) {
    totals.reasoningComplete = false
  } else {
    totals.reasoning += entry.reasoningTokens
  }
  if (entry.cost === undefined) {
    totals.costComplete = false
  } else {
    totals.cost += entry.cost
  }
}

/** Aggregate real usage by Goal and by Agent; any missing member makes that total unknown. */
export function groupUsage(entries: readonly AgentUsageEntry[]) {
  const byGoal = new Map<string, UsageGroup>()
  const byAgent = new Map<string, UsageGroup>()
  const groupFor = (groups: Map<string, UsageGroup>, key: string, label?: string) => {
    const existing = groups.get(key)
    if (existing) return existing
    const created: UsageGroup = { key, ...(label === undefined ? {} : { label }), totals: emptyTotals(), entries: [] }
    groups.set(key, created)
    return created
  }
  for (const entry of entries) {
    const goal = entry.instance.goal?.objective
    const goalKey = goal ?? ""
    const goalGroup = groupFor(byGoal, goalKey, goal)
    goalGroup.entries.push(entry)
    addTotals(goalGroup.totals, entry)

    const agentLabel = entry.instance.title ?? entry.instance.agent ?? entry.instance.preset ?? entry.instance.id
    const agentGroup = groupFor(byAgent, entry.instance.id, agentLabel)
    agentGroup.entries.push(entry)
    addTotals(agentGroup.totals, entry)
  }
  return { byGoal: [...byGoal.values()], byAgent: [...byAgent.values()] }
}

/** Real plan counts/acceptance and step verification; a missing decision stays unknown. */
export function summarizePlans(plans: readonly AgentTaskPlan[]): TaskSummary {
  const steps = plans.flatMap((plan) => plan.steps)
  const counts = plans.reduce(
    (sum, plan) => ({
      succeeded: sum.succeeded + plan.counts.succeeded,
      failed: sum.failed + plan.counts.failed,
      cancelled: sum.cancelled + plan.counts.cancelled,
    }),
    { succeeded: 0, failed: 0, cancelled: 0 },
  )
  const acceptance = plans.reduce(
    (sum, plan) => ({
      ...sum,
      [plan.acceptance]: sum[plan.acceptance] + 1,
    }),
    { accepted: 0, rejected: 0, partial: 0, pending: 0, cancelled: 0 },
  )
  const verified = steps.filter((step) => step.verification !== undefined)
  const verifiedPassed = verified.filter((step) => step.verification?.passed === true).length
  const retries = steps.reduce((sum, step) => sum + Math.max(0, step.attempts - 1), 0)
  const decided = acceptance.accepted + acceptance.rejected + acceptance.partial
  return {
    plans: plans.length,
    ...counts,
    retries,
    accepted: acceptance.accepted,
    rejected: acceptance.rejected,
    partial: acceptance.partial,
    pending: acceptance.pending,
    cancelledAcceptance: acceptance.cancelled,
    decided,
    verified: verified.length,
    verifiedPassed,
    ...(decided > 0 ? { passRate: acceptance.accepted / decided } : {}),
  }
}

/**
 * M11-C-6 first slice: real session token usage and timing for the selected
 * agent. Reasoning/cost are not exposed by the DSH tokenUsage projection and
 * stay unknown; per-Goal aggregation and the global task center are open work.
 */
export function AgentUsage(props: AgentUsageProps): JSX.Element {
  const t = useTaskText(props.t)
  const hasUsage = () => props.usage !== undefined && props.usage !== null
  const hasStats = () => props.stats !== undefined
  const groups = createMemo(() => groupUsage(props.family ?? []))
  const hasFamily = () => (props.family?.length ?? 0) > 0
  const scopedPlans = () => {
    const plans = props.plans ?? []
    return props.planId === undefined ? plans : plans.filter((plan) => plan.planId === props.planId)
  }
  const taskSummary = createMemo(() => summarizePlans(scopedPlans()))
  const hasPlans = () => scopedPlans().length > 0
  const wallMs = () =>
    props.startedAt !== undefined && props.finishedAt !== undefined && props.finishedAt >= props.startedAt
      ? props.finishedAt - props.startedAt
      : undefined
  const startupMs = () =>
    props.startedAt !== undefined && props.firstEventAt !== undefined && props.firstEventAt >= props.startedAt
      ? props.firstEventAt - props.startedAt
      : undefined
  const runMs = () => (props.stats === undefined ? undefined : props.stats.llmMs + props.stats.toolMs)
  const waitMs = () => {
    const wall = wallMs()
    const startup = startupMs()
    const run = runMs()
    if (wall === undefined || startup === undefined || run === undefined) return undefined
    return Math.max(0, wall - startup - run)
  }
  const durationOrUnknown = (value: number | undefined) =>
    value === undefined ? t("task.inspector.unknown") : formatDuration(value)
  const tokens = (totals: UsageTotals) =>
    `${totals.usageComplete
      ? `${t("task.usage.input")} ${totals.input} · ${t("task.usage.output")} ${totals.output} · ${t("task.usage.cacheRead")} ${totals.cacheRead} · ${t("task.usage.cacheWrite")} ${totals.cacheWrite}`
      : t("task.inspector.unknown")} · ${t("task.usage.reasoning")} ${
      totals.reasoningComplete ? totals.reasoning : t("task.inspector.unknown")
    }`
  const timing = (totals: UsageTotals) =>
    totals.statsComplete
      ? `${t("task.usage.turns")} ${totals.turns} · ${t("task.usage.steps")} ${totals.steps} · ${t("task.usage.llm")} ${formatDuration(totals.llmMs)} · ${t("task.usage.tools")} ${formatDuration(totals.toolMs)} · ${t("task.usage.ttft")} ${formatDuration(totals.ttftSteps > 0 ? totals.ttftMs / totals.ttftSteps : undefined)}`
      : t("task.inspector.unknown")
  return (
    <div data-agent-usage data-agent-usage-plan={props.planId ?? ""} style={{ "margin-top": "8px" }}>
      <div style={{ "font-size": "12px", "font-weight": 600, color: "var(--octo-text-primary, #191919)" }}>
        {t("task.usage.title")}
      </div>
      <Show when={props.loading}>
        <div data-agent-usage-loading style={{ "margin-top": "6px", "font-size": "11px" }}>
          {t("task.usage.loading")}
        </div>
      </Show>
      <Show when={!props.loading && props.error}>
        <div
          data-agent-usage-error role="alert"
          style={{ "margin-top": "6px", "font-size": "11px", color: "var(--octo-danger, #d93025)" }}
        >
          {t("task.usage.error", { reason: props.error ?? "" })}
        </div>
      </Show>
      <Show when={!props.loading && !props.error && !hasUsage() && !hasStats()}>
        <div data-agent-usage-empty style={{ "margin-top": "6px", "font-size": "11px" }}>
          {t("task.usage.empty")}
        </div>
      </Show>
      <Show when={!props.loading && !props.error && (hasUsage() || hasStats())}>
        <div style={{ "margin-top": "6px", "font-size": "11px" }}>
          <Show when={hasUsage()}>
            <div data-agent-usage-input>
              {t("task.usage.input")} {props.usage?.uncachedInputTokens}
            </div>
            <div data-agent-usage-output>
              {t("task.usage.output")} {props.usage?.outputTokens}
            </div>
            <div data-agent-usage-cache-read>
              {t("task.usage.cacheRead")} {props.usage?.cacheReadTokens}
            </div>
            <div data-agent-usage-cache-write>
              {t("task.usage.cacheWrite")} {props.usage?.cacheWriteTokens}
            </div>
          </Show>
          <div data-agent-usage-reasoning>
            {t("task.usage.reasoning")}{" "}
            {props.reasoningTokens === undefined ? t("task.inspector.unknown") : props.reasoningTokens}
          </div>
          <div data-agent-usage-cost>
            {t("task.usage.cost")} {formatCost(props.cost) ?? t("task.inspector.unknown")}
          </div>
          <Show when={hasStats()}>
            <div data-agent-usage-turns>
              {t("task.usage.turns")} {props.stats?.turns}
            </div>
            <div data-agent-usage-steps>
              {t("task.usage.steps")} {props.stats?.steps}
            </div>
            <div data-agent-usage-llm>
              {t("task.usage.llm")} {formatDuration(props.stats?.llmMs)}
            </div>
            <div data-agent-usage-tools>
              {t("task.usage.tools")} {formatDuration(props.stats?.toolMs)}
            </div>
            <div data-agent-usage-ttft>
              {t("task.usage.ttft")} {formatDuration(averageTtft(props.stats))}
            </div>
            <div data-agent-usage-decode>
              {t("task.usage.decode")} {props.stats?.decodeTokens}
            </div>
          </Show>
        </div>
      </Show>
      <Show when={hasFamily()}>
        <div data-agent-usage-family style={{ "margin-top": "8px", "font-size": "11px" }}>
          <div style={{ "font-weight": 600 }}>{t("task.usage.family")}</div>
          <For each={groups().byGoal}>
            {(group) => (
              <div
                data-agent-usage-goal={group.key}
                style={{ "margin-top": "6px", "padding-top": "6px", "border-top": "1px solid var(--octo-border-divider, rgba(0,0,0,0.06))" }}
              >
                <div>
                  {t("task.usage.goal")} {group.label ?? t("task.inspector.unknown")}
                </div>
                <div>
                  {t("task.usage.agents")} {group.totals.agents}
                </div>
                <div data-agent-usage-goal-tokens>{t("task.usage.tokens")} {tokens(group.totals)}</div>
                <div data-agent-usage-goal-cost>
                  {t("task.usage.cost")}{" "}
                  {group.totals.costComplete
                    ? formatCost(group.totals.cost)
                    : t("task.inspector.unknown")}
                </div>
                <div data-agent-usage-goal-timing>{t("task.usage.timing")} {timing(group.totals)}</div>
              </div>
            )}
          </For>
          <For each={groups().byAgent}>
            {(group) => (
              <div data-agent-usage-agent={group.key} style={{ "margin-top": "4px" }}>
                <div>
                  {t("task.usage.agent")} {group.label ?? group.key}
                </div>
                <div data-agent-usage-agent-tokens>{t("task.usage.tokens")} {tokens(group.totals)}</div>
                <div data-agent-usage-agent-cost>
                  {t("task.usage.cost")}{" "}
                  {group.totals.costComplete
                    ? formatCost(group.totals.cost)
                    : t("task.inspector.unknown")}
                </div>
                <div data-agent-usage-agent-timing>
                  {t("task.usage.timing")} {timing(group.totals)}
                </div>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={startupMs() !== undefined || runMs() !== undefined || wallMs() !== undefined}>
        <div data-agent-usage-timing-breakdown style={{ "margin-top": "8px", "font-size": "11px" }}>
          <div style={{ "font-weight": 600 }}>{t("task.usage.timing")}</div>
          <div data-agent-usage-startup>
            {t("task.usage.startup")} {durationOrUnknown(startupMs())}
          </div>
          <div data-agent-usage-run>
            {t("task.usage.run")} {durationOrUnknown(runMs())}
          </div>
          <div data-agent-usage-wait>
            {t("task.usage.wait")} {durationOrUnknown(waitMs())}
          </div>
          <div data-agent-usage-wall>
            {t("task.usage.wall")} {durationOrUnknown(wallMs())}
          </div>
        </div>
      </Show>
      <Show when={hasPlans()}>
        <div data-agent-usage-tasks style={{ "margin-top": "8px", "font-size": "11px" }}>
          <div style={{ "font-weight": 600 }}>{t("task.usage.tasks")}</div>
          <div data-agent-usage-task-plans>
            {t("task.usage.plans")} {taskSummary().plans}
          </div>
          <div data-agent-usage-task-success>
            {t("task.usage.success")} {taskSummary().succeeded}
          </div>
          <div data-agent-usage-task-failed>
            {t("task.usage.failed")} {taskSummary().failed}
          </div>
          <div data-agent-usage-task-retries>
            {t("task.usage.retries")} {taskSummary().retries}
          </div>
          <div data-agent-usage-task-acceptance>
            {t("task.usage.acceptance")}{" "}
            {taskSummary().decided > 0
              ? `${taskSummary().accepted}/${taskSummary().decided}`
              : t("task.inspector.unknown")}
          </div>
          <div data-agent-usage-task-pass-rate>
            {t("task.usage.passRate")}{" "}
            {taskSummary().passRate === undefined
              ? t("task.inspector.unknown")
              : `${Math.round(taskSummary().passRate! * 100)}%`}
          </div>
          <div data-agent-usage-task-verified>
            {t("task.usage.verified")} {taskSummary().verifiedPassed}/{taskSummary().verified}
          </div>
        </div>
      </Show>
    </div>
  )
}
