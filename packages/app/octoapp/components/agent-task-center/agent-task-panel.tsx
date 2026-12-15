import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import type { AgentTaskClient } from "@/utils/agent-task-client"
import {
  acceptanceText,
  approveAgentTaskStep,
  cancelAgentTask,
  continueAgentTask,
  forceAgentTaskStep,
  getAgentTask,
  listAgentTasks,
  planIsActive,
  planProgress,
  watchAgentTask,
  type AgentTaskPlan,
} from "@/context/agent-task"
import { TaskPlanCard } from "./task-plan-card"

const button = {
  padding: "3px 10px",
  "border-radius": "6px",
  border: "1px solid rgba(0,0,0,0.12)",
  background: "#fff",
  cursor: "pointer",
  "font-size": "12px",
} as const

export function AgentTaskPanel(props: { client: AgentTaskClient; onClose?: () => void; onPlans?: (plans: AgentTaskPlan[]) => void }) {
  const [plans, setPlans] = createSignal<AgentTaskPlan[]>([])
  const [selected, setSelected] = createSignal<AgentTaskPlan>()
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string>()
  let unwatch: (() => void) | undefined

  const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

  const publish = (next: AgentTaskPlan[]) => {
    setPlans(next)
    props.onPlans?.(next)
  }

  const apply = (plan: AgentTaskPlan) => {
    setSelected(plan)
    publish(plans().map((item) => (item.planId === plan.planId ? plan : item)))
  }

  const stopWatch = () => {
    unwatch?.()
    unwatch = undefined
  }

  const select = (plan: AgentTaskPlan) => {
    stopWatch()
    setSelected(plan)
    unwatch = watchAgentTask(
      props.client,
      plan.planId,
      () => {
        void getAgentTask(props.client, plan.planId)
          .then((next) => apply(next))
          .catch(() => undefined)
      },
      () => undefined,
    )
  }

  const refresh = async () => {
    setBusy(true)
    setError(undefined)
    try {
      const page = await listAgentTasks(props.client, { limit: 50 })
      publish(page.items)
      const current = selected()
      if (current) {
        const next = page.items.find((plan) => plan.planId === current.planId)
        if (next) setSelected(next)
      }
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }

  const run = async (action: (client: AgentTaskClient, planId: string) => Promise<AgentTaskPlan>) => {
    const current = selected()
    if (!current) return
    setBusy(true)
    setError(undefined)
    try {
      apply(await action(props.client, current.planId))
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }

  onMount(() => {
    void refresh()
  })
  onCleanup(stopWatch)

  const ordered = createMemo(() =>
    [...plans()].sort((a, b) => Number(planIsActive(b)) - Number(planIsActive(a))),
  )

  return (
    <div class="flex flex-col" style={{ height: "100%", "min-height": 0 }}>
      <div style={{ "flex-shrink": 0, display: "flex", "align-items": "center", gap: "8px", padding: "0 16px 6px 16px" }}>
        <Show when={selected()}>
          <button type="button" style={button} onClick={() => { stopWatch(); setSelected(undefined) }}>
            ← 返回
          </button>
          <span style={{ "font-size": "12px", color: "#777" }}>{selected()?.planId}</span>
        </Show>
        <div style={{ flex: 1 }} />
        <button type="button" style={button} disabled={busy()} onClick={() => void refresh()}>
          刷新
        </button>
      </div>

      <Show when={error()}>
        <div style={{ padding: "0 16px 6px 16px", "font-size": "12px", color: "#d93025" }}>{error()}</div>
      </Show>

      <div class="task-center-scroll flex-1 overflow-y-auto" style={{ "padding-left": "16px", "padding-right": "12px", "padding-bottom": "16px" }}>
        <Show when={selected()}>
          {(plan) => (
            <TaskPlanCard
              plan={plan()}
              busy={busy()}
              onRefresh={() => run((client, planId) => getAgentTask(client, planId))}
              onContinue={() => run((client, planId) => continueAgentTask(client, planId))}
              onCancel={() => run((client, planId) => cancelAgentTask(client, planId))}
              onForce={(stepId) => run((client, planId) => forceAgentTaskStep(client, planId, stepId))}
              onApprove={(stepId, input) => run((client, planId) => approveAgentTaskStep(client, planId, stepId, input))}
            />
          )}
        </Show>

        <Show when={!selected() && ordered().length === 0}>
          <div style={{ padding: "24px 8px", "font-size": "13px", color: "#999", "text-align": "center" }}>
            暂无长程任务
          </div>
        </Show>

        <Show when={!selected()}>
          <For each={ordered()}>
            {(plan) => {
              const progress = planProgress(plan)
              return (
                <button
                  type="button"
                  data-agent-task-row={plan.planId}
                  onClick={() => select(plan)}
                  style={{
                    width: "100%",
                    display: "flex",
                    "align-items": "center",
                    gap: "8px",
                    padding: "10px 8px",
                    border: "none",
                    "border-bottom": "1px solid rgba(0,0,0,0.06)",
                    background: "transparent",
                    cursor: "pointer",
                    "text-align": "left",
                  }}
                >
                  <span style={{ flex: 1, "font-size": "13px", color: "#191919", overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>
                    {plan.title ?? plan.planId}
                  </span>
                  <span style={{ "font-size": "12px", color: "#777" }}>
                    {progress.done}/{progress.total}
                  </span>
                  <span style={{ "font-size": "12px", color: planIsActive(plan) ? "#0a59f7" : "#777" }}>
                    {acceptanceText[plan.acceptance]}
                  </span>
                </button>
              )
            }}
          </For>
        </Show>
      </div>
    </div>
  )
}
