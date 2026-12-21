import { For, Show, createMemo, createSignal } from "solid-js"
import type { JSX } from "solid-js"
import type { AgentTaskPlan, AgentTaskStep } from "@/context/agent-task"
import type { RuntimeAgentInstance } from "@/utils/runtime-composition"
import { useTaskText } from "./text"

export type AgentDagProps = {
  plans?: AgentTaskPlan[]
  planId?: string
  /** True while the explicitly requested plan is still being fetched. */
  planLoading?: boolean
  instance?: RuntimeAgentInstance
  instances?: RuntimeAgentInstance[]
  selectedStep?: string
  t?: (key: string, params?: Record<string, string | number>) => string
  onInspect?: (instance: RuntimeAgentInstance, stepId: string) => void
}

const stepMatches = (step: AgentTaskStep, instance: RuntimeAgentInstance) =>
  (instance.productSessionID !== undefined && step.workerSessionID === instance.productSessionID) ||
  (instance.runtimeInstanceID !== undefined && step.runtimeInstanceID === instance.runtimeInstanceID)

/**
 * M11-C-1 first slice: plan steps as dependency nodes with real dependsOn
 * edges, blocked/lost evidence and a click-through to the step's agent.
 *
 * The layout is a dependency list, not the virtualized swimlane DAG the task
 * book asks for; that remains open work.
 */
export function AgentDag(props: AgentDagProps): JSX.Element {
  const t = useTaskText(props.t)
  const [view, setView] = createSignal<"list" | "layers" | "lanes" | "graph">("layers")
  const [visibleCount, setVisibleCount] = createSignal(100)
  const [listScroll, setListScroll] = createSignal(0)
  const listRowHeight = 84
  const listWindowSize = 20
  const largePlan = () => (plan()?.steps.length ?? 0) > 500
  const plan = () => {
    const plans = props.plans ?? []
    // M12-0-1: a plan explicitly named by the caller is exact. When it is not
    // loaded yet the view says so — it never falls back to another plan.
    if (props.planId !== undefined) return plans.find((candidate) => candidate.planId === props.planId)
    const instance = props.instance
    if (instance !== undefined) {
      const matched = plans.find((candidate) => candidate.steps.some((step) => stepMatches(step, instance)))
      if (matched) return matched
      const owned = plans.find(
        (candidate) => instance.productSessionID !== undefined && candidate.sessionID === instance.productSessionID,
      )
      if (owned) return owned
    }
    return plans[0]
  }
  const edges = () =>
    (plan()?.steps ?? []).flatMap((step) =>
      (step.spec.dependsOn ?? []).map((from) => ({ from, to: step.stepId })),
    )
  const dependents = (stepId: string) =>
    (plan()?.steps ?? [])
      .filter((step) => step.spec.dependsOn?.includes(stepId) === true)
      .map((step) => step.stepId)
  const failed = (step: AgentTaskStep) =>
    step.blocked || step.ownerAlive === false || step.status === "failed"
  const impact = (stepId: string): string[] => {
    const collected = new Set<string>()
    const visit = (id: string) => {
      dependents(id).forEach((dependent) => {
        if (collected.has(dependent)) return
        collected.add(dependent)
        visit(dependent)
      })
    }
    visit(stepId)
    return [...collected]
  }
  const impactedSteps = createMemo(
    () =>
      new Set(
        (plan()?.steps ?? [])
          .filter(failed)
          .flatMap((step) => impact(step.stepId)),
      ),
  )
  const criticalPath = createMemo(() => {
    const steps = plan()?.steps ?? []
    const byId = new Map(steps.map((step) => [step.stepId, step]))
    const depth = new Map<string, number>()
    const height = new Map<string, number>()
    const depthVisiting = new Set<string>()
    const heightVisiting = new Set<string>()
    const depthOf = (stepId: string): number => {
      const cached = depth.get(stepId)
      if (cached !== undefined) return cached
      if (depthVisiting.has(stepId)) return 0
      depthVisiting.add(stepId)
      const dependencies = byId.get(stepId)?.spec.dependsOn ?? []
      const value = dependencies.length === 0 ? 1 : Math.max(...dependencies.map(depthOf)) + 1
      depthVisiting.delete(stepId)
      depth.set(stepId, value)
      return value
    }
    const heightOf = (stepId: string): number => {
      const cached = height.get(stepId)
      if (cached !== undefined) return cached
      if (heightVisiting.has(stepId)) return 0
      heightVisiting.add(stepId)
      const children = steps.filter((step) => step.spec.dependsOn?.includes(stepId) === true)
      const value = children.length === 0 ? 1 : Math.max(...children.map((step) => heightOf(step.stepId))) + 1
      heightVisiting.delete(stepId)
      height.set(stepId, value)
      return value
    }
    steps.map((step) => depthOf(step.stepId))
    steps.map((step) => heightOf(step.stepId))
    const pathLength = Math.max(0, ...steps.map((step) => depth.get(step.stepId) ?? 0))
    const critical = new Set(
      steps
        .filter(
          (step) =>
            (depth.get(step.stepId) ?? 0) + (height.get(step.stepId) ?? 0) - 1 === pathLength,
        )
        .map((step) => step.stepId),
    )
    return { critical, pathLength, depth }
  })
  const layers = createMemo(() => {
    const steps = plan()?.steps ?? []
    const depth = criticalPath().depth
    const grouped = steps.reduce((map, step) => {
      const layer = depth.get(step.stepId) ?? 0
      map.set(layer, [...(map.get(layer) ?? []), step])
      return map
    }, new Map<number, AgentTaskStep[]>())
    return [...grouped.entries()]
      .sort(([left], [right]) => left - right)
      .map(([layer, steps]) => ({ layer, steps }))
  })
  const visibleIds = createMemo(
    () => new Set((plan()?.steps ?? []).slice(0, visibleCount()).map((step) => step.stepId)),
  )
  const visibleSteps = (steps: readonly AgentTaskStep[]) =>
    steps.filter((step) => visibleIds().has(step.stepId))
  const listVirtual = createMemo(() => {
    const steps = plan()?.steps ?? []
    const start = Math.max(0, Math.floor(listScroll() / listRowHeight) - 2)
    const end = Math.min(steps.length, start + listWindowSize)
    return { steps: steps.slice(start, end), start, total: steps.length }
  })
  const visibleEdges = createMemo(() =>
    edges().filter((edge) => visibleIds().has(edge.from) && visibleIds().has(edge.to)),
  )
  const graphLayout = createMemo(() => {
    const columnWidth = 220
    const rowHeight = 64
    const nodeWidth = 190
    const nodeHeight = 44
    const padding = 12
    const groups = layers()
    const positions = new Map<string, { x: number; y: number }>()
    let maxRows = 0
    groups.forEach((group, column) => {
      maxRows = Math.max(maxRows, group.steps.length)
      group.steps.forEach((step, row) => {
        positions.set(step.stepId, { x: padding + column * columnWidth, y: padding + row * rowHeight })
      })
    })
    return {
      positions,
      nodeWidth,
      nodeHeight,
      width: padding * 2 + Math.max(1, groups.length) * columnWidth,
      height: padding * 2 + Math.max(1, maxRows) * rowHeight,
    }
  })
  const graphEdge = (edge: { from: string; to: string }) => {
    const layout = graphLayout()
    const from = layout.positions.get(edge.from)
    const to = layout.positions.get(edge.to)
    if (from === undefined || to === undefined) return undefined
    return {
      x1: from.x + layout.nodeWidth,
      y1: from.y + layout.nodeHeight / 2,
      x2: to.x,
      y2: to.y + layout.nodeHeight / 2,
    }
  }
  const agentLanes = createMemo(() => {
    const steps = plan()?.steps ?? []
    const grouped = steps.reduce((map, step) => {
      const lane = step.workerAgent ?? step.spec.agent ?? t("task.dag.unassigned")
      map.set(lane, [...(map.get(lane) ?? []), step])
      return map
    }, new Map<string, AgentTaskStep[]>())
    return [...grouped.entries()].map(([lane, steps]) => ({ lane, steps }))
  })
  const instanceOf = (step: AgentTaskStep) =>
    props.instances?.find((instance) => stepMatches(step, instance))
  const failedDependencyInstance = (
    step: AgentTaskStep,
    seen: Set<string> = new Set(),
  ): RuntimeAgentInstance | undefined => {
    if (seen.has(step.stepId)) return undefined
    seen.add(step.stepId)
    return (step.spec.dependsOn ?? []).flatMap((dependencyId) => {
      const dependency = plan()?.steps.find((candidate) => candidate.stepId === dependencyId)
      if (dependency === undefined) return []
      const direct = instanceOf(dependency)
      if (direct !== undefined && (dependency.status === "failed" || dependency.status === "cancelled")) {
        return [direct]
      }
      const nested = failedDependencyInstance(dependency, seen)
      return nested === undefined ? [] : [nested]
    })[0]
  }
  const inspectInstance = (step: AgentTaskStep) =>
    instanceOf(step) ?? (step.blocked ? failedDependencyInstance(step) : undefined)
  const stepNode = (step: AgentTaskStep) => {
    const instance = () => inspectInstance(step)
    return (
                  <div
                    data-agent-dag-node={step.stepId}
                    data-agent-dag-selected={props.selectedStep === step.stepId ? "true" : undefined}
                    data-agent-dag-critical={criticalPath().critical.has(step.stepId) ? "true" : undefined}
                    data-agent-dag-impacted={impactedSteps().has(step.stepId) ? "true" : undefined}
                    style={{
                      "margin-top": "6px",
                      "padding-top": "6px",
                      "border-top": "1px solid var(--octo-border-divider, rgba(0,0,0,0.06))",
                      "font-size": "11px",
                      ...(props.selectedStep === step.stepId
                        ? { outline: "1px solid var(--octo-brand, #0a59f7)", "border-radius": "4px" }
                        : {}),
                    }}
                  >
                    <div style={{ "font-weight": 600 }}>
                      {step.spec.title} · {step.status}
                      <Show when={criticalPath().critical.has(step.stepId)}>
                        <span data-agent-dag-critical-label> {t("task.dag.critical")}</span>
                      </Show>
                    </div>
                    <div style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>
                      {t("task.dag.worker")} {step.workerAgent ?? step.spec.agent ?? "—"}
                    </div>
                    <Show when={(step.spec.dependsOn?.length ?? 0) > 0}>
                      <div data-agent-dag-depends-on>
                        {t("task.dag.dependsOn")} {step.spec.dependsOn?.join(", ")}
                      </div>
                    </Show>
                    <Show when={dependents(step.stepId).length > 0}>
                      <div data-agent-dag-blocks>
                        {t("task.dag.blocks")} {dependents(step.stepId).join(", ")}
                      </div>
                    </Show>
                    <Show when={failed(step)}>
                      <div data-agent-dag-impact>
                        {t("task.dag.impact")} {impact(step.stepId).length}
                        {impact(step.stepId).length === 0 ? "" : `: ${impact(step.stepId).join(", ")}`}
                      </div>
                    </Show>
                    <Show when={step.blocked}>
                      <span data-agent-dag-blocked style={{ color: "var(--octo-danger, #d93025)" }}>
                        {t("task.dag.blocked")}
                      </span>
                    </Show>
                    <Show when={step.ownerAlive === false}>
                      <span data-agent-dag-lost style={{ color: "var(--octo-danger, #d93025)" }}>
                        {" "}
                        {t("task.dag.lost")}
                      </span>
                    </Show>
                    <Show when={step.lastError}>
                      <div data-agent-dag-last-error>
                        {t("task.dag.lastError")} {step.lastError}
                      </div>
                    </Show>
                    <Show when={instance() !== undefined && props.onInspect !== undefined ? instance() : undefined}>
                      {(matched) => (
                        <button
                          type="button"
                          data-agent-dag-inspect
                          onClick={() => props.onInspect?.(matched(), step.stepId)}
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
    )
  }
  const virtualList = () => (
    <div
      data-agent-dag-virtual-list
      style={{ "max-height": "420px", overflow: "auto", "margin-top": "6px" }}
      onScroll={(event) => setListScroll(event.currentTarget.scrollTop)}
    >
      <div style={{ position: "relative", height: `${listVirtual().total * listRowHeight}px` }}>
        <For each={listVirtual().steps}>
          {(step, index) => (
            <div
              style={{
                position: "absolute",
                top: `${(listVirtual().start + index()) * listRowHeight}px`,
                left: "0",
                right: "0",
              }}
            >
              {stepNode(step)}
            </div>
          )}
        </For>
      </div>
    </div>
  )
  return (
    <div data-agent-dag style={{ "margin-top": "8px" }}>
      <div style={{ "font-size": "12px", "font-weight": 600, color: "var(--octo-text-primary, #191919)" }}>
        {t("task.dag.title")}
      </div>
      <Show
        when={plan()}
        fallback={
          <Show
            when={props.planId !== undefined}
            fallback={
              <div data-agent-dag-empty style={{ "margin-top": "6px", "font-size": "11px" }}>
                {t("task.dag.empty")}
              </div>
            }
          >
            <div
              data-agent-dag-unavailable
              style={{ "margin-top": "6px", "font-size": "11px", color: "var(--octo-text-secondary, #777)" }}
            >
              {props.planLoading === true ? t("task.plan.loading") : t("task.plan.unavailable")}
            </div>
          </Show>
        }
      >
        {(current) => (
          <>
            <div data-agent-dag-plan style={{ "margin-top": "4px", "font-size": "11px", "font-weight": 600 }}>
              {current().title ?? current().planId}
            </div>
            <Show when={criticalPath().pathLength > 0}>
              <div data-agent-dag-critical-path style={{ "margin-top": "2px", "font-size": "10px" }}>
                {t("task.dag.criticalPath", { count: criticalPath().pathLength })}
              </div>
            </Show>
            <div data-agent-dag-edges style={{ "margin-top": "4px" }}>
              <For each={visibleEdges()}>
                {(edge) => (
                  <div
                    data-agent-dag-edge={`${edge.from}:${edge.to}`}
                    style={{ "font-size": "10px", color: "var(--octo-text-tertiary, #9a9a9a)" }}
                  >
                    {edge.from} → {edge.to}
                  </div>
                )}
              </For>
            </div>
            <div data-agent-dag-view-toggle style={{ "margin-top": "4px", display: "flex", gap: "6px" }}>
              <button
                type="button"
                data-agent-dag-view="list"
                aria-pressed={view() === "list"}
                onClick={() => setView("list")}
                style={{ "font-size": "10px", cursor: "pointer" }}
              >
                {t("task.dag.listView")}
              </button>
              <button
                type="button"
                data-agent-dag-view="layers"
                aria-pressed={view() === "layers"}
                onClick={() => setView("layers")}
                style={{ "font-size": "10px", cursor: "pointer" }}
              >
                {t("task.dag.layersView")}
              </button>
              <button
                type="button"
                data-agent-dag-view="lanes"
                aria-pressed={view() === "lanes"}
                onClick={() => setView("lanes")}
                style={{ "font-size": "10px", cursor: "pointer" }}
              >
                {t("task.dag.lanesView")}
              </button>
              <button
                type="button"
                data-agent-dag-view="graph"
                aria-pressed={view() === "graph"}
                onClick={() => setView("graph")}
                style={{ "font-size": "10px", cursor: "pointer" }}
              >
                {t("task.dag.graphView")}
              </button>
            </div>
            <Show
              when={largePlan()}
              fallback={
                <>
            <Show when={view() === "layers"}>
              <div
                data-agent-dag-layers
                style={{
                  display: "flex",
                  gap: "8px",
                  "overflow-x": "auto",
                  "align-items": "flex-start",
                  "margin-top": "6px",
                }}
              >
                <For each={layers()}>
                  {(group) => (
                    <div
                      data-agent-dag-layer={group.layer}
                      style={{ "min-width": "200px", flex: "1 1 200px" }}
                    >
                      <div style={{ "font-size": "10px", "font-weight": 600 }}>
                        {t("task.dag.layer", { count: group.layer })}
                      </div>
                      <For each={visibleSteps(group.steps)}>{(step) => stepNode(step)}</For>
                    </div>
                  )}
                </For>
              </div>
            </Show>
            <Show when={view() === "lanes"}>
              <div
                data-agent-dag-lanes
                style={{
                  display: "flex",
                  gap: "8px",
                  "overflow-x": "auto",
                  "align-items": "flex-start",
                  "margin-top": "6px",
                }}
              >
                <For each={agentLanes()}>
                  {(group) => (
                    <div
                      data-agent-dag-lane={group.lane}
                      style={{ "min-width": "200px", flex: "1 1 200px" }}
                    >
                      <div style={{ "font-size": "10px", "font-weight": 600 }}>{group.lane}</div>
                      <For each={visibleSteps(group.steps)}>{(step) => stepNode(step)}</For>
                    </div>
                  )}
                </For>
              </div>
            </Show>
            <Show when={view() === "graph"}>
              <div
                data-agent-dag-graph
                style={{ "overflow-x": "auto", "margin-top": "6px" }}
              >
                <div
                  style={{
                    position: "relative",
                    width: `${graphLayout().width}px`,
                    height: `${graphLayout().height}px`,
                  }}
                >
                  <svg
                    width={graphLayout().width}
                    height={graphLayout().height}
                    style={{ position: "absolute", inset: "0", "pointer-events": "none" }}
                  >
                    <For each={visibleEdges()}>
                      {(edge) => {
                        const line = graphEdge(edge)
                        return line === undefined ? null : (
                          <line
                            data-agent-dag-graph-edge={`${edge.from}:${edge.to}`}
                            x1={line.x1}
                            y1={line.y1}
                            x2={line.x2}
                            y2={line.y2}
                            stroke="var(--octo-text-tertiary, #9a9a9a)"
                            stroke-width="1.5"
                          />
                        )
                      }}
                    </For>
                  </svg>
                  <For each={layers()}>
                    {(group) => (
                      <For each={visibleSteps(group.steps)}>
                        {(step) => {
                          const position = graphLayout().positions.get(step.stepId)
                          return position === undefined ? null : (
                            <div
                              style={{
                                position: "absolute",
                                left: `${position.x}px`,
                                top: `${position.y}px`,
                                width: `${graphLayout().nodeWidth}px`,
                              }}
                            >
                              {stepNode(step)}
                            </div>
                          )
                        }}
                      </For>
                    )}
                  </For>
                </div>
              </div>
            </Show>
            <Show when={view() === "list"}>{virtualList()}</Show>
                </>
              }
            >
              <div data-agent-dag-large-plan style={{ "margin-top": "6px", "font-size": "10px" }}>
                {t("task.dag.largePlan")}
              </div>
              {virtualList()}
            </Show>
            <Show when={(plan()?.steps.length ?? 0) > visibleCount()}>
              <button
                type="button"
                data-agent-dag-show-more
                onClick={() => setVisibleCount((value) => value + 100)}
                style={{ "font-size": "10px", cursor: "pointer", "margin-top": "6px" }}
              >
                {t("task.dag.showMore")}
              </button>
            </Show>
          </>
        )}
      </Show>
    </div>
  )
}
