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
  /** Stable key: `owner`, `session:<id>` or `agent:<name>`. */
  key: string
  /** Product session that runs the node, when the server reports one. */
  sessionID?: string
  /** Agent preset the executor really runs as. */
  agent?: string
  /** Steps this node executes. */
  steps: Array<{ stepId: string; title: string; status: AgentTaskStatus; state?: string }>
  /** True while at least one step of the node is running. */
  running: boolean
}

/** Which node a step belongs to: its own session, else its agent, else the plan owner. */
function nodeKeyOf(plan: RuntimePlan, step: RuntimeStep) {
  if (step.workerSessionID !== undefined && step.workerSessionID !== plan.sessionID) return `session:${step.workerSessionID}`
  if (step.workerSessionID === undefined && step.workerAgent !== undefined) return `agent:${step.workerAgent}`
  return "owner"
}

export function buildAgentTopology(plan: RuntimePlan): TopologyNode[] {
  const nodes = new Map<string, TopologyNode>()
  nodes.set("owner", {
    key: "owner",
    steps: [],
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
    })
    if (step.status === "running") node.running = true
  }
  // A plan whose steps all run elsewhere has no owner row to show.
  return [...nodes.values()].filter((node) => node.key !== "owner" || node.steps.length > 0)
}

const statusColor = (status: AgentTaskStatus) =>
  status === "running"
    ? "var(--octo-brand, #0a59f7)"
    : status === "failed"
      ? "var(--octo-danger, #d93025)"
      : status === "succeeded"
        ? "var(--octo-success, #1a9c5b)"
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
              ? (node.agent ?? t("task.topology.mainAgent"))
              : (props.sessionTitle?.(node.sessionID) ?? node.sessionID)
          return (
            <div
              data-agent-topology-node={node.key}
              style={{ "margin-top": "6px", "padding-top": "6px", "border-top": "1px solid var(--octo-border-divider, rgba(0,0,0,0.06))" }}
            >
              <div style={{ display: "flex", "align-items": "center", gap: "6px", "flex-wrap": "wrap" }}>
                <span
                  aria-hidden="true"
                  title={node.running ? t("task.topology.running") : t("task.topology.idle")}
                  style={{
                    width: "6px",
                    height: "6px",
                    "border-radius": "999px",
                    background: node.running ? "var(--octo-brand, #0a59f7)" : "var(--octo-text-tertiary, #9a9a9a)",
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
                    state: node.running ? t("task.topology.running") : t("task.topology.idle"),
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
