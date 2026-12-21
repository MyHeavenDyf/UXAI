import { For, Show, createMemo, createSignal } from "solid-js"
import type { JSX } from "solid-js"
import type { AgentTaskPlan } from "@/context/agent-task"
import type { RuntimeAgentInstance, RuntimeTrace, RuntimeTraceEvent } from "@/utils/runtime-composition"
import { useTaskText } from "./text"

export type AgentTimelineProps = {
  trace?: RuntimeTrace
  events?: RuntimeTraceEvent[]
  planEvents?: PlanTimelineEvent[]
  instances?: RuntimeAgentInstance[]
  selectedInstanceID?: string
  onSelectInstance?: (instance: RuntimeAgentInstance) => void
  mergeAgents?: boolean
  onToggleMergeAgents?: () => void
  hasMore?: boolean
  loadingMore?: boolean
  onLoadMore?: () => void
  loadMoreError?: string
  /** The durable cursor stopped advancing; automatic polling is paused. */
  stalled?: boolean
  onRetry?: () => void
  /** Per-source merge state: which agents synced and which failed. */
  mergeSources?: Array<{ instanceID: string; label: string; error?: string; lastSuccessAt?: number }>
  onRetrySource?: (instanceID: string) => void
  loading?: boolean
  error?: string
  t?: (key: string, params?: Record<string, string | number>) => string
}

const clip = (value: string, max = 500) => (value.length > max ? `${value.slice(0, max)}…` : value)
const jsonText = (value: unknown) => {
  if (typeof value === "string") return clip(value)
  try {
    return clip(JSON.stringify(value) ?? String(value))
  } catch {
    return clip(String(value))
  }
}
const timeLabel = (time: number | undefined) => {
  if (time === undefined) return "—"
  const date = new Date(time)
  return Number.isNaN(date.getTime()) ? String(time) : date.toISOString()
}
const eventStep = (event: RuntimeTraceEvent) => {
  const data = event.data
  if (typeof data !== "object" || data === null) return undefined
  const turn = (data as { turn?: unknown }).turn
  const step = (data as { step?: unknown }).step
  return typeof turn === "number" && typeof step === "number" ? `${turn}:${step}` : undefined
}

export type PlanTimelineEvent = {
  id: string
  type:
    | "plan.created"
    | "plan.paused"
    | "plan.resumed"
    | "plan.cancelled"
    | "plan.milestone"
    | "step.checkpoint"
    | "step.claim"
    | "step.attempt"
    | "step.evidence"
    | "step.verification"
    | "agent.started"
    | "agent.finished"
  at: number
  planId?: string
  planTitle?: string
  stepId?: string
  stepTitle?: string
  agentID?: string
  agentLabel?: string
  data?: unknown
}

const timestampOf = (value: unknown) => {
  if (value === null || typeof value !== "object") return undefined
  const at = (value as { at?: unknown }).at
  return typeof at === "number" ? at : undefined
}

/** Timestamped product plan events; events without a real timestamp are not invented. */
export function planTimelineEvents(
  plans: readonly AgentTaskPlan[],
  instances: readonly RuntimeAgentInstance[] = [],
): PlanTimelineEvent[] {
  const events = plans.flatMap((plan) => [
    ...(plan.createdAt === undefined
      ? []
      : [
          {
            id: `created:${plan.planId}`,
            type: "plan.created" as const,
            at: plan.createdAt,
            planId: plan.planId,
            ...(plan.title === undefined ? {} : { planTitle: plan.title }),
          },
        ]),
    ...(plan.lifecycle ?? []).map((event, index) => ({
      id: `lifecycle:${plan.planId}:${index}:${event.at}`,
      type: event.type === "paused" ? ("plan.paused" as const) : event.type === "resumed" ? ("plan.resumed" as const) : ("plan.cancelled" as const),
      at: event.at,
      planId: plan.planId,
      ...(plan.title === undefined ? {} : { planTitle: plan.title }),
      data: event,
    })),
    ...plan.milestones.map((milestone, index) => ({
      id: `milestone:${plan.planId}:${index}`,
      type: "plan.milestone" as const,
      at: milestone.at,
      planId: plan.planId,
      ...(plan.title === undefined ? {} : { planTitle: plan.title }),
      data: milestone,
    })),
    ...plan.steps.flatMap((step) => [
      ...step.checkpoints.flatMap((checkpoint, index) => {
        const at = timestampOf(checkpoint)
        if (at === undefined) return []
        return [
          {
            id: `checkpoint:${plan.planId}:${step.stepId}:${index}`,
            type: "step.checkpoint" as const,
            at,
            planId: plan.planId,
            ...(plan.title === undefined ? {} : { planTitle: plan.title }),
            stepId: step.stepId,
            stepTitle: step.spec.title,
            data: checkpoint,
          },
        ]
      }),
      ...(step.claimedAt === undefined
        ? []
        : [
            {
              id: `claim:${plan.planId}:${step.stepId}:${step.claimedAt}`,
              type: "step.claim" as const,
              at: step.claimedAt,
              planId: plan.planId,
              ...(plan.title === undefined ? {} : { planTitle: plan.title }),
              stepId: step.stepId,
              stepTitle: step.spec.title,
              data: { workerAgent: step.workerAgent, workerSessionID: step.workerSessionID },
            },
          ]),
      ...(step.attemptHistory ?? []).map((attempt, index) => ({
        id: `attempt:${plan.planId}:${step.stepId}:${index}:${attempt.at}`,
        type: "step.attempt" as const,
        at: attempt.at,
        planId: plan.planId,
        ...(plan.title === undefined ? {} : { planTitle: plan.title }),
        stepId: step.stepId,
        stepTitle: step.spec.title,
        data: attempt,
      })),
      ...(step.attemptHistory ?? []).flatMap((attempt, attemptIndex) =>
        (attempt.evidence ?? []).flatMap((evidence, evidenceIndex) => {
          if (evidence.at === undefined) return []
          return [
            {
              id: `evidence:${plan.planId}:${step.stepId}:${attemptIndex}:${evidenceIndex}:${evidence.evidenceId}`,
              type: "step.evidence" as const,
              at: evidence.at,
              planId: plan.planId,
              ...(plan.title === undefined ? {} : { planTitle: plan.title }),
              stepId: step.stepId,
              stepTitle: step.spec.title,
              data: evidence,
            },
          ]
        }),
      ),
      ...[step.verification, ...(step.verificationHistory ?? [])].flatMap((verification, index) => {
        if (verification?.at === undefined) return []
        return [
          {
            id: `verification:${plan.planId}:${step.stepId}:${verification.at}:${index}`,
            type: "step.verification" as const,
            at: verification.at,
            planId: plan.planId,
            ...(plan.title === undefined ? {} : { planTitle: plan.title }),
            stepId: step.stepId,
            stepTitle: step.spec.title,
            data: verification,
          },
        ]
      }),
    ]),
  ])
  return [
    ...events,
    ...instances.flatMap((instance) => [
      ...(instance.startedAt === undefined
        ? []
        : [
            {
              id: `agent-start:${instance.id}`,
              type: "agent.started" as const,
              at: instance.startedAt,
              agentID: instance.id,
              agentLabel: instance.title ?? instance.agent ?? instance.id,
            },
          ]),
      ...(instance.finishedAt === undefined
        ? []
        : [
            {
              id: `agent-finish:${instance.id}`,
              type: "agent.finished" as const,
              at: instance.finishedAt,
              agentID: instance.id,
              agentLabel: instance.title ?? instance.agent ?? instance.id,
            },
          ]),
    ]),
  ].sort((a, b) => a.at - b.at)
}

/**
 * M11-C-3 first slice: real DSH events in log order, filterable by event type.
 *
 * The timeline reads the backend trace page; it does not synthesize events.
 * Agent/step filters, cursor paging and reconnect remain open work; timestamped
 * product plan events are merged in a separate section.
 */
export function AgentTimeline(props: AgentTimelineProps): JSX.Element {
  const eventTypeLabel = (type: string | undefined) => {
    switch (type) {
      case "goal/change":
        return t("task.timeline.goalChange")
      case "agent/inbox/spliced":
        return t("task.timeline.agentInbox")
      case "subagent/descriptor":
        return t("task.timeline.subagentDescriptor")
      case "subagent/catalog":
        return t("task.timeline.subagentCatalog")
      default:
        return type
    }
  }
  const t = useTaskText(props.t)
  const [typeFilter, setTypeFilter] = createSignal("all")
  const [stepFilter, setStepFilter] = createSignal("all")
  const [agentFilter, setAgentFilter] = createSignal("all")
  const allEvents = () => props.events ?? props.trace?.events ?? []
  const types = createMemo(() => [
    ...new Set(
      allEvents()
        .map((event) => event.type)
        .filter((type): type is string => typeof type === "string"),
    ),
  ])
  const steps = createMemo(() => [
    ...new Set(allEvents().map(eventStep).filter((step): step is string => step !== undefined)),
  ])
  const events = createMemo(() => {
    return allEvents().filter(
      (event) =>
        (typeFilter() === "all" || event.type === typeFilter()) &&
        (stepFilter() === "all" || eventStep(event) === stepFilter()) &&
        (props.mergeAgents !== true || agentFilter() === "all" || event.agentID === agentFilter()),
    )
  })
  const planEventLabel = (type: PlanTimelineEvent["type"]) => {
    switch (type) {
      case "plan.created":
        return t("task.timeline.planCreated")
      case "plan.paused":
        return t("task.timeline.planPaused")
      case "plan.resumed":
        return t("task.timeline.planResumed")
      case "plan.cancelled":
        return t("task.timeline.planCancelled")
      case "plan.milestone":
        return t("task.timeline.planMilestone")
      case "step.checkpoint":
        return t("task.timeline.stepCheckpoint")
      case "step.claim":
        return t("task.timeline.stepClaim")
      case "step.attempt":
        return t("task.timeline.stepAttempt")
      case "step.evidence":
        return t("task.timeline.stepEvidence")
      case "step.verification":
        return t("task.timeline.stepVerification")
      case "agent.started":
        return t("task.timeline.agentStarted")
      case "agent.finished":
        return t("task.timeline.agentFinished")
    }
  }
  const agentLabel = (id: string) => {
    const instance = props.instances?.find((candidate) => candidate.id === id)
    return instance?.title ?? instance?.agent ?? id
  }
  return (
    <div data-agent-timeline style={{ "margin-top": "8px" }}>
      <div style={{ "font-size": "12px", "font-weight": 600, color: "var(--octo-text-primary, #191919)" }}>
        {t("task.timeline.title")}
      </div>
      <Show when={props.loading}>
        <div data-agent-timeline-loading style={{ "margin-top": "6px", "font-size": "11px" }}>
          {t("task.timeline.loading")}
        </div>
      </Show>
      <Show when={!props.loading && props.error}>
        <div
          data-agent-timeline-error
          role="alert"
          style={{ "margin-top": "6px", "font-size": "11px", color: "var(--octo-danger, #d93025)" }}
        >
          {t("task.timeline.error", { reason: props.error ?? "" })}
        </div>
      </Show>
      <Show when={!props.loading && !props.error && !props.trace}>
        <div data-agent-timeline-empty style={{ "margin-top": "6px", "font-size": "11px" }}>
          {t("task.timeline.empty")}
        </div>
      </Show>
      <Show when={!props.loading && !props.error ? props.trace : undefined}>
        <>
            <div data-agent-timeline-filter style={{ "margin-top": "6px", display: "flex", gap: "6px", "align-items": "center" }}>
              <Show when={(props.instances?.length ?? 0) > 0}>
                <span style={{ "font-size": "11px" }}>{t("task.timeline.agent")}</span>
                <select
                  aria-label={t("task.timeline.agent")}
                  data-agent-timeline-agent
                  value={props.selectedInstanceID ?? ""}
                  onChange={(event) => {
                    const instance = props.instances?.find((candidate) => candidate.id === event.currentTarget.value)
                    if (instance !== undefined) props.onSelectInstance?.(instance)
                  }}
                  style={{ "font-size": "11px" }}
                >
                  <For each={props.instances}>
                    {(instance) => (
                      <option value={instance.id}>
                        {instance.title ?? instance.agent ?? instance.id}
                      </option>
                    )}
                  </For>
                </select>
              </Show>
              <Show when={(props.instances?.length ?? 0) > 1}>
                <button
                  type="button"
                  data-agent-timeline-merge-agents
                  aria-pressed={props.mergeAgents === true}
                  onClick={() => props.onToggleMergeAgents?.()}
                  style={{ "font-size": "11px", cursor: "pointer" }}
                >
                  {t("task.timeline.mergeAgents")}
                </button>
              </Show>
              <Show when={props.mergeAgents === true && (props.instances?.length ?? 0) > 1}>
                <span style={{ "font-size": "11px" }}>{t("task.timeline.agent")}</span>
                <select
                  aria-label={t("task.timeline.agent")}
                  data-agent-timeline-agent-filter
                  value={agentFilter()}
                  onChange={(event) => setAgentFilter(event.currentTarget.value)}
                  style={{ "font-size": "11px" }}
                >
                  <option value="all">{t("task.timeline.all")}</option>
                  <For each={props.instances}>
                    {(instance) => (
                      <option value={instance.id}>{instance.title ?? instance.agent ?? instance.id}</option>
                    )}
                  </For>
                </select>
              </Show>
              <span style={{ "font-size": "11px" }}>{t("task.timeline.filter")}</span>
              <select
                aria-label={t("task.timeline.filter")}
                value={typeFilter()}
                onChange={(event) => setTypeFilter(event.currentTarget.value)}
                style={{ "font-size": "11px" }}
              >
                <option value="all">{t("task.timeline.all")}</option>
                <For each={types()}>{(type) => <option value={type}>{type}</option>}</For>
              </select>
              <span style={{ "font-size": "11px" }}>{t("task.timeline.stepFilter")}</span>
              <select
                aria-label={t("task.timeline.stepFilter")}
                data-agent-timeline-step-filter
                value={stepFilter()}
                onChange={(event) => setStepFilter(event.currentTarget.value)}
                style={{ "font-size": "11px" }}
              >
                <option value="all">{t("task.timeline.allSteps")}</option>
                <For each={steps()}>{(step) => <option value={step}>{step}</option>}</For>
              </select>
            </div>
            <Show
              when={events().length > 0}
              fallback={
                <div data-agent-timeline-empty style={{ "margin-top": "6px", "font-size": "11px" }}>
                  {t("task.timeline.empty")}
                </div>
              }
            >
              <For each={events()}>
                {(event, index) => (
                  <div
                    data-agent-timeline-event={event.seq ?? index()}
                    data-agent-timeline-type={event.type ?? ""}
                    style={{ "margin-top": "6px", "font-size": "11px" }}
                  >
                    <div style={{ "font-weight": 600 }}>
                      {eventTypeLabel(event.type) ?? t("task.inspector.unknown")} · #{event.seq ?? "—"}
                      <Show when={event.agentID !== undefined}>
                        {" "}
                        · {agentLabel(event.agentID ?? "")}
                      </Show>
                    </div>
                    <div style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>{timeLabel(event.time)}</div>
                    <Show when={event.data !== undefined}>
                      <div style={{ "white-space": "pre-wrap" }}>{jsonText(event.data)}</div>
                    </Show>
                  </div>
                )}
              </For>
            </Show>
            <Show when={(props.planEvents?.length ?? 0) > 0}>
              <section data-agent-timeline-plan-events style={{ "margin-top": "10px" }}>
                <div style={{ "font-size": "11px", "font-weight": 600 }}>
                  {t("task.timeline.productEvents")}
                </div>
                <For each={props.planEvents}>
                  {(event) => (
                    <div
                      data-agent-timeline-plan-event={event.id}
                      data-agent-timeline-plan-event-type={event.type}
                      style={{ "margin-top": "6px", "font-size": "11px" }}
                    >
                      <div style={{ "font-weight": 600 }}>
                        {planEventLabel(event.type)} · {event.planTitle ?? event.planId ?? event.agentLabel}
                        {event.stepTitle === undefined ? "" : ` · ${event.stepTitle}`}
                      </div>
                      <div style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>{timeLabel(event.at)}</div>
                      <Show when={event.data !== undefined}>
                        <div style={{ "white-space": "pre-wrap" }}>{jsonText(event.data)}</div>
                      </Show>
                    </div>
                  )}
                </For>
              </section>
            </Show>
            <Show when={props.onLoadMore !== undefined && props.hasMore === true}>
              <button
                type="button"
                data-agent-timeline-load-more
                disabled={props.loadingMore}
                onClick={() => props.onLoadMore?.()}
                style={{ "margin-top": "6px", "font-size": "11px", cursor: "pointer" }}
              >
                {props.loadingMore ? t("task.timeline.loadingMore") : t("task.timeline.loadMore")}
              </button>
            </Show>
            <Show when={props.loadMoreError}>
              <div
                data-agent-timeline-load-more-error
                role="alert"
                style={{ "margin-top": "4px", "font-size": "11px", color: "var(--octo-danger, #d93025)" }}
              >
                {t("task.timeline.error", { reason: props.loadMoreError ?? "" })}
              </div>
            </Show>
            <Show when={props.mergeAgents === true && (props.mergeSources?.length ?? 0) > 0}>
              <div data-agent-timeline-sync style={{ "margin-top": "6px", "font-size": "11px" }}>
                <span data-agent-timeline-synced>
                  {t("task.timeline.synced", {
                    done: (props.mergeSources ?? []).filter((source) => source.error === undefined).length,
                    total: (props.mergeSources ?? []).length,
                  })}
                </span>
                <For each={(props.mergeSources ?? []).filter((source) => source.error !== undefined)}>
                  {(source) => (
                    <div
                      data-agent-timeline-source-error={source.instanceID}
                      role="alert"
                      style={{ color: "var(--octo-danger, #d93025)" }}
                    >
                      {source.label}: {source.error}
                      <Show when={props.onRetrySource !== undefined}>
                        <button
                          type="button"
                          data-agent-timeline-source-retry={source.instanceID}
                          onClick={() => props.onRetrySource?.(source.instanceID)}
                          style={{ "font-size": "11px", cursor: "pointer", "margin-left": "4px" }}
                        >
                          {t("task.timeline.retry")}
                        </button>
                      </Show>
                    </div>
                  )}
                </For>
              </div>
            </Show>
            <Show when={props.stalled === true}>
              <div data-agent-timeline-stalled role="status" style={{ "margin-top": "6px", "font-size": "11px", color: "var(--octo-warning, #b26a00)" }}>
                {t("task.timeline.stalled")}
                <Show when={props.onRetry !== undefined}>
                  <button
                    type="button"
                    data-agent-timeline-retry
                    onClick={() => props.onRetry?.()}
                    style={{ "font-size": "11px", cursor: "pointer", "margin-left": "4px" }}
                  >
                    {t("task.timeline.retry")}
                  </button>
                </Show>
              </div>
            </Show>
          </>
      </Show>
    </div>
  )
}
