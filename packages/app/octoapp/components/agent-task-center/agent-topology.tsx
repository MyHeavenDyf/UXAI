import { For, Show, createMemo } from "solid-js"
import type { JSX } from "solid-js"
import type { AgentTaskStatus } from "@/context/agent-task"
import type { RuntimePlan, RuntimeStep } from "./plan-runtime"
import { useTaskText, type TaskTextKey } from "./text"

const statusKey: Record<AgentTaskStatus, TaskTextKey> = {
  queued: "task.status.queued",
  running: "task.status.running",
  succeeded: "task.status.succeeded",
  failed: "task.status.failed",
  cancelled: "task.status.cancelled",
}

export type TopologyNodeStatus = "running" | "idle" | "waiting" | "blocked" | "lost"

const nodeStatusKey: Record<TopologyNodeStatus, TaskTextKey> = {
  running: "task.topology.running",
  idle: "task.topology.idle",
  waiting: "task.topology.waiting",
  blocked: "task.topology.blocked",
  lost: "task.topology.lost",
}

/**
 * Agent topology of one plan (M8 UX-02).
 *
 * The server reports who really executes a step — the product session and the
 * agent preset — so the dock can show the main agent and its delegated
 * executors with their steps and running state. A node is only a link when the
 * session store really knows that session: a delegated child the store never
 * loaded is shown, but not as a dead link.
 */
export type TopologyNode = {
  /** Stable key: `owner`, `session:<id>` or `step:<stepId>` (never an agent name). */
  key: string
  /** Product session that runs the node, when the server reports one. */
  sessionID?: string
  /** Agent preset the executor really runs as. */
  agent?: string
  /** Steps this node executes. */
  steps: Array<{
    stepId: string
    title: string
    status: AgentTaskStatus
    state?: string
    blocked?: boolean
    ownerAlive?: boolean
  }>
  /** The evidence-backed state shown on the node; waiting/blocked/lost are not idle. */
  status: TopologyNodeStatus
  /** True while at least one step of the node is running. */
  running: boolean
}

/**
 * Which node a step belongs to: its own session, else a step-specific node,
 * else the plan owner. Two steps with the same agent name but no reported
 * session must not be merged into one executor.
 */
function nodeKeyOf(plan: RuntimePlan, step: RuntimeStep) {
  if (step.workerSessionID !== undefined && step.workerSessionID !== plan.sessionID) return `session:${step.workerSessionID}`
  if (step.workerSessionID === undefined && step.workerAgent !== undefined) return `step:${step.stepId}`
  return "owner"
}

function nodeStatusOf(steps: TopologyNode["steps"]): TopologyNodeStatus {
  if (steps.some((step) => step.status === "running" && step.ownerAlive === false)) return "lost"
  if (steps.some((step) => step.blocked === true)) return "blocked"
  if (
    steps.some(
      (step) =>
        step.status === "queued" ||
        step.state === "awaiting_confirmation" ||
        step.state === "awaiting_disposition" ||
        step.state === "queued_after_interruption",
    )
  ) {
    return "waiting"
  }
  if (steps.some((step) => step.status === "running")) return "running"
  return "idle"
}

export function buildAgentTopology(plan: RuntimePlan): TopologyNode[] {
  const nodes = new Map<string, TopologyNode>()
  nodes.set("owner", {
    key: "owner",
    steps: [],
    status: "idle",
    running: false,
    ...(plan.sessionID === undefined ? {} : { sessionID: plan.sessionID }),
  })
  for (const step of plan.steps) {
    const key = nodeKeyOf(plan, step)
    let node = nodes.get(key)
    if (!node) {
      node = {
        key,
        steps: [],
        status: "idle",
        running: false,
        ...(key.startsWith("session:") ? { sessionID: key.slice("session:".length) } : {}),
      }
      nodes.set(key, node)
    }
    // The nodes are built here, so they are ours to fill in.
    if (node.agent === undefined && step.workerAgent !== undefined) node.agent = step.workerAgent
    node.steps.push({
      stepId: step.stepId,
      title: step.spec.title,
      status: step.status,
      ...(step.state === undefined ? {} : { state: step.state }),
      ...(step.blocked === undefined ? {} : { blocked: step.blocked }),
      ...(step.ownerAlive === undefined ? {} : { ownerAlive: step.ownerAlive }),
    })
  }
  for (const node of nodes.values()) {
    node.status = nodeStatusOf(node.steps)
    node.running = node.status === "running"
  }
  // The owner stays visible even when every step runs in a delegated session.
  return [...nodes.values()]
}

const statusColor = (status: AgentTaskStatus) =>
  status === "running"
    ? "var(--octo-brand, #0a59f7)"
    : status === "failed"
      ? "var(--octo-danger, #d93025)"
      : status === "succeeded"
        ? "var(--octo-success, #1a9c5b)"
        : "var(--octo-text-tertiary, #9a9a9a)"

const nodeStatusColor = (status: TopologyNodeStatus) =>
  status === "running"
    ? "var(--octo-brand, #0a59f7)"
    : status === "waiting"
      ? "var(--octo-warning, #b26a00)"
      : status === "blocked" || status === "lost"
        ? "var(--octo-danger, #d93025)"
        : "var(--octo-text-tertiary, #9a9a9a)"

export function AgentTopology(props: {
  plan: RuntimePlan
  /** Translator of the surrounding app; the topology falls back to the live provider, then to the source text. */
  t?: (key: string, params?: Record<string, string | number>) => string
  /** Title of a session the store knows; `undefined` when it does not know it. */
  sessionTitle?: (sessionID: string) => string | undefined
  /** Opens a real session. A node whose session the store does not know is not clickable. */
  onOpenSession?: (sessionID: string) => void
}): JSX.Element {
  const t = useTaskText(props.t)
  const nodes = createMemo(() => buildAgentTopology(props.plan))
  return (
    <div
      data-agent-topology
      style={{
        "margin-top": "8px",
        border: "1px solid var(--octo-border-divider, rgba(0,0,0,0.10))",
        "border-radius": "8px",
        padding: "6px 8px",
      }}
    >
      <div style={{ "font-size": "12px", "font-weight": 600, color: "var(--octo-text-primary, #191919)" }}>{t("task.topology.title")}</div>
      <For each={nodes()}>
        {(node) => {
          const known = () => node.sessionID !== undefined && props.sessionTitle?.(node.sessionID) !== undefined
          const label = () =>
            node.sessionID === undefined
              ? (node.agent ?? (node.key.startsWith("step:") ? t("task.topology.unassigned") : t("task.topology.mainAgent")))
              : (props.sessionTitle?.(node.sessionID) ?? node.sessionID)
          const stateLabel = () => t(nodeStatusKey[node.status])
          return (
            <div
              data-agent-topology-node={node.key}
              style={{ "margin-top": "6px", "padding-top": "6px", "border-top": "1px solid var(--octo-border-divider, rgba(0,0,0,0.06))" }}
            >
              <div style={{ display: "flex", "align-items": "center", gap: "6px", "flex-wrap": "wrap" }}>
                <span
                  aria-hidden="true"
                  title={stateLabel()}
                  style={{
                    width: "6px",
                    height: "6px",
                    "border-radius": "999px",
                    background: nodeStatusColor(node.status),
                    "flex-shrink": 0,
                  }}
                />
                <Show
                  when={known() && props.onOpenSession !== undefined}
                  fallback={
                    <span style={{ "font-size": "12px", color: "var(--octo-text-primary, #191919)" }}>{label()}</span>
                  }
                >
                  <button
                    type="button"
                    data-agent-topology-open
                    onClick={() => props.onOpenSession?.(node.sessionID!)}
                    style={{
                      border: "none",
                      background: "transparent",
                      padding: 0,
                      cursor: "pointer",
                      "font-size": "12px",
                      color: "var(--octo-brand, #0a59f7)",
                      "text-align": "left",
                    }}
                  >
                    {label()}
                  </button>
                </Show>
                <Show when={node.agent !== undefined}>
                  <span
                    style={{
                      "font-size": "11px",
                      padding: "1px 8px",
                      "border-radius": "999px",
                      color: "var(--octo-text-secondary, #666)",
                      background: "var(--octo-surface-hover, rgba(0,0,0,0.05))",
                    }}
                  >
                    {node.agent}
                  </span>
                </Show>
                <span style={{ "font-size": "11px", color: "var(--octo-text-secondary, #666)" }}>
                  {t("task.topology.summary", {
                    state: stateLabel(),
                    count: node.steps.length,
                  })}
                </span>
              </div>
              <div style={{ "margin-top": "2px" }}>
                <For each={node.steps}>
                  {(step) => (
                    <div style={{ display: "flex", gap: "6px", "font-size": "11px", color: "var(--octo-text-secondary, #666)" }}>
                      <span style={{ color: statusColor(step.status), "flex-shrink": 0 }}>{t(statusKey[step.status])}</span>
                      <span style={{ overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>{step.title}</span>
                    </div>
                  )}
                </For>
              </div>
            </div>
          )
        }}
      </For>
    </div>
  )
}
