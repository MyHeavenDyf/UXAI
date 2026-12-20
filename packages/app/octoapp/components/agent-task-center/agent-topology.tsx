import { For, Show, createMemo, createResource } from "solid-js"
import type { JSX } from "solid-js"
import type { AgentTaskStatus } from "@/context/agent-task"
import {
  useRuntimeComposition,
  type RuntimeAgentInstance,
  type RuntimeAgentInstances,
} from "@/utils/runtime-composition"
import type { RuntimePlan, RuntimeStep } from "./plan-runtime"
import { useTaskText, type TaskTextKey } from "./text"

const statusKey: Record<AgentTaskStatus, TaskTextKey> = {
  queued: "task.status.queued",
  running: "task.status.running",
  succeeded: "task.status.succeeded",
  failed: "task.status.failed",
  cancelled: "task.status.cancelled",
}

export type TopologyNodeStatus =
  | "running"
  | "idle"
  | "waiting"
  | "blocked"
  | "lost"
  | "failed"
  | "cancelled"
  | "succeeded"
  | "unknown"

/** The plan fields the topology reads; an instance-only view has no steps. */
type TopologyPlan = Pick<RuntimePlan, "sessionID" | "steps">

const nodeStatusKey: Record<TopologyNodeStatus, TaskTextKey> = {
  running: "task.topology.running",
  idle: "task.topology.idle",
  waiting: "task.topology.waiting",
  blocked: "task.topology.blocked",
  lost: "task.topology.lost",
  failed: "task.topology.failed",
  cancelled: "task.topology.cancelled",
  succeeded: "task.topology.succeeded",
  unknown: "task.topology.unknown",
}

/** A DSH instance status is evidence for the node; unknown values stay unknown. */
function instanceNodeStatus(status: string): TopologyNodeStatus {
  switch (status) {
    case "running":
      return "running"
    case "waiting_tool":
    case "waiting_agent":
    case "waiting_approval":
    case "queued":
      return "waiting"
    case "blocked":
      return "blocked"
    case "lost":
      return "lost"
    case "failed":
      return "failed"
    case "cancelled":
      return "cancelled"
    case "succeeded":
      return "succeeded"
    case "idle":
      return "idle"
    default:
      return "unknown"
  }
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
  /** The parent node's stable key, when the server reports a real edge. */
  parentKey?: string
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
function nodeKeyOf(plan: TopologyPlan, step: RuntimeStep) {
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

export function buildAgentTopology(plan: TopologyPlan, runtime?: RuntimeAgentInstances): TopologyNode[] {
  const nodes = new Map<string, TopologyNode>()
  const nodeBySession = new Map<string, string>()
  nodes.set("owner", {
    key: "owner",
    steps: [],
    status: "idle",
    running: false,
    ...(plan.sessionID === undefined ? {} : { sessionID: plan.sessionID }),
  })
  if (plan.sessionID !== undefined) nodeBySession.set(plan.sessionID, "owner")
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
    if (key !== "owner") node.parentKey = "owner"
    if (node.sessionID !== undefined) nodeBySession.set(node.sessionID, key)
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
  const instanceNodeKey = new Map<string, string>()
  const instanceStatus = new Map<string, TopologyNodeStatus>()
  for (const instance of runtime?.instances ?? []) {
    const key =
      instance.id === runtime?.rootID || instance.productSessionID === plan.sessionID
        ? "owner"
        : (instance.productSessionID === undefined ? undefined : nodeBySession.get(instance.productSessionID)) ??
          `instance:${instance.id}`
    let node = nodes.get(key)
    if (node === undefined) {
      node = { key, steps: [], status: "idle", running: false }
      if (instance.productSessionID !== undefined) {
        node.sessionID = instance.productSessionID
        nodeBySession.set(instance.productSessionID, key)
      }
      const agent = instance.agent ?? instance.preset
      if (agent !== undefined) node.agent = agent
      nodes.set(key, node)
    } else if (node.agent === undefined) {
      const agent = instance.agent ?? instance.preset
      if (agent !== undefined) node.agent = agent
    }
    instanceNodeKey.set(instance.id, key)
    instanceStatus.set(key, instanceNodeStatus(instance.status))
  }
  for (const instance of runtime?.instances ?? []) {
    const key = instanceNodeKey.get(instance.id)
    if (key === undefined || key === "owner") continue
    const node = nodes.get(key)
    if (node === undefined) continue
    const parentKey =
      instance.parentInstanceID === undefined ? undefined : instanceNodeKey.get(instance.parentInstanceID)
    if (parentKey !== undefined) node.parentKey = parentKey
  }
  for (const node of nodes.values()) {
    node.status = nodeStatusOf(node.steps)
    node.running = node.status === "running"
  }
  // A real instance status is evidence; an idle/unknown instance must not hide
  // a waiting/blocked/lost step that the plan overlay still proves.
  for (const [key, status] of instanceStatus) {
    const node = nodes.get(key)
    if (node === undefined) continue
    if (node.steps.length > 0 && (status === "idle" || status === "unknown")) continue
    node.status = status
    node.running = status === "running"
  }
  // Depth-first order by real parent edges. A node whose parent is missing
  // stays a root rather than inventing an edge.
  const children = new Map<string | undefined, TopologyNode[]>()
  for (const node of nodes.values()) {
    const parent = node.parentKey !== undefined && nodes.has(node.parentKey) ? node.parentKey : undefined
    const list = children.get(parent) ?? []
    list.push(node)
    children.set(parent, list)
  }
  const ordered: TopologyNode[] = []
  const visited = new Set<string>()
  const visit = (node: TopologyNode) => {
    if (visited.has(node.key)) return
    visited.add(node.key)
    ordered.push(node)
    for (const child of children.get(node.key) ?? []) visit(child)
  }
  for (const root of children.get(undefined) ?? []) visit(root)
  for (const node of nodes.values()) visit(node)
  return ordered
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
      : status === "blocked" || status === "lost" || status === "failed" || status === "cancelled"
        ? "var(--octo-danger, #d93025)"
        : status === "succeeded"
          ? "var(--octo-success, #1a9c5b)"
          : "var(--octo-text-tertiary, #9a9a9a)"

/**
 * The task center is also rendered standalone (tests, isolated mounts) without
 * the app's ServerProvider. A missing provider simply means "no live instance
 * data"; it must not make the pure plan topology unrenderable.
 */
export function optionalRuntimeComposition() {
  try {
    return useRuntimeComposition()
  } catch {
    return undefined
  }
}

export function AgentTopology(props: {
  plan?: RuntimePlan
  /** Session to read instances for when there is no product plan (AT-07 instance entry). */
  sessionID?: string
  /** Override the live `/agent-instances` read (tests and isolated mounts). */
  instances?: RuntimeAgentInstances
  /** Translator of the surrounding app; the topology falls back to the live provider, then to the source text. */
  t?: (key: string, params?: Record<string, string | number>) => string
  /** Title of a session the store knows; `undefined` when it does not know it. */
  sessionTitle?: (sessionID: string) => string | undefined
  /** Opens a real session. A node whose session the store does not know is not clickable. */
  onOpenSession?: (sessionID: string) => void
  /** Opens the M11-C-2 Inspector for the node's real agent instance. */
  onInspect?: (instance: RuntimeAgentInstance) => void
}): JSX.Element {
  const t = useTaskText(props.t)
  const composition = optionalRuntimeComposition()
  const topologyPlan = (): TopologyPlan => props.plan ?? { sessionID: props.sessionID, steps: [] }
  const [instances] = createResource(
    () => (composition !== undefined && topologyPlan().sessionID !== undefined ? topologyPlan().sessionID : undefined),
    async (sessionID) => {
      if (composition === undefined) return undefined
      return composition.agentInstances(sessionID).catch(() => undefined)
    },
  )
  const runtime = () => props.instances ?? instances()
  const nodes = createMemo(() => buildAgentTopology(topologyPlan(), runtime()))
  const teamFailure = () =>
    runtime()
      ?.instances.find((instance) => instance.teamFailure !== undefined)
      ?.teamFailure
  const depthOf = (node: TopologyNode) => {
    let depth = 0
    let parentKey = node.parentKey
    const seen = new Set<string>()
    while (parentKey !== undefined && !seen.has(parentKey)) {
      seen.add(parentKey)
      const parent = nodes().find((candidate) => candidate.key === parentKey)
      if (parent === undefined) break
      depth += 1
      parentKey = parent.parentKey
    }
    return depth
  }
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
      <Show when={teamFailure()}>
        {(reason) => (
          <div
            data-agent-topology-failure
            style={{
              "margin-top": "4px",
              "font-size": "11px",
              color: "var(--octo-danger, #d93025)",
            }}
          >
            {t("task.topology.teamFailure", { reason: reason() })}
          </div>
        )}
      </Show>
      <For each={nodes()}>
        {(node) => {
          const known = () => node.sessionID !== undefined && props.sessionTitle?.(node.sessionID) !== undefined
          const label = () =>
            node.sessionID === undefined
              ? (node.agent ??
                (node.key.startsWith("step:") || node.key.startsWith("instance:")
                  ? t("task.topology.unassigned")
                  : t("task.topology.mainAgent")))
              : (props.sessionTitle?.(node.sessionID) ?? node.sessionID)
          const stateLabel = () => t(nodeStatusKey[node.status])
          const inspect = () => {
            const list = runtime()?.instances ?? []
            if (node.key.startsWith("instance:")) {
              return list.find((item) => `instance:${item.id}` === node.key)
            }
            if (node.key === "owner") {
              return list.find(
                (item) =>
                  item.id === runtime()?.rootID ||
                  (node.sessionID !== undefined && item.productSessionID === node.sessionID),
              )
            }
            return node.sessionID === undefined
              ? undefined
              : list.find((item) => item.productSessionID === node.sessionID)
          }
          return (
            <div
              data-agent-topology-node={node.key}
              style={{
                "margin-top": "6px",
                "margin-left": `${depthOf(node) * 12}px`,
                "padding-top": "6px",
                "border-top": "1px solid var(--octo-border-divider, rgba(0,0,0,0.06))",
              }}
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
                <Show when={props.onInspect !== undefined ? inspect() : undefined}>
                  {(instance) => (
                    <button
                      type="button"
                      data-agent-topology-inspect
                      onClick={() => props.onInspect?.(instance())}
                      style={{
                        border: "none",
                        background: "transparent",
                        padding: 0,
                        cursor: "pointer",
                        "font-size": "11px",
                        color: "var(--octo-brand, #0a59f7)",
                      }}
                    >
                      {t("task.topology.inspect")}
                    </button>
                  )}
                </Show>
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
