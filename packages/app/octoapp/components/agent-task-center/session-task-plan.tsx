import { Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import {
  acceptanceText,
  approveAgentTaskStep,
  cancelAgentTask,
  continueAgentTask,
  forceAgentTaskStep,
  getAgentTask,
  pauseAgentTask,
  listAgentTasks,
  planProgress,
  stepStatusText,
  watchAgentTask,
  type AgentTaskPlan,
} from "@/context/agent-task"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { useServer } from "@/context/server"
import { createAgentTaskClient, type AgentTaskClient } from "@/utils/agent-task-client"
import { TaskPlanCard } from "./task-plan-card"

/** Fetch + live-follow the plan of one session. Shared by the composer dock. */
function useSessionPlan(sessionID: () => string | undefined) {
  const sdk = useSDK()
  const sync = useSync()
  const server = useServer()
  const client = createMemo(() => {
    const current = server.current
    return current ? createAgentTaskClient({ ...current.http, directory: sdk.directory }) : undefined
  })
  const [plan, setPlan] = createSignal<AgentTaskPlan>()
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string>()

  const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

  const run = async (action: (client: AgentTaskClient, planId: string) => Promise<AgentTaskPlan>) => {
    const current = plan()
    const target = client()
    if (!current || !target) return
    setBusy(true)
    setError(undefined)
    try {
      setPlan(await action(target, current.planId))
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }

  createEffect(
    on(
      () => [sessionID(), sdk.directory] as const,
      ([id]) => {
        setPlan(undefined)
        setError(undefined)
        const target = client()
        if (!id || !target) return undefined
        let disposed = false
        let unwatch: (() => void) | undefined
        let timer: ReturnType<typeof setInterval> | undefined

        const attach = (found: AgentTaskPlan) => {
          unwatch?.()
          unwatch = watchAgentTask(
            target,
            found.planId,
            () => {
              void getAgentTask(target, found.planId)
                .then((next) => {
                  if (!disposed) setPlan(next)
                })
                .catch(() => undefined)
            },
            () => undefined,
          )
        }

        const load = () =>
          listAgentTasks(target, { sessionID: id, limit: 1 })
            .then((page) => {
              if (disposed) return
              const found = page.items[0]
              if (!found) return
              setPlan(found)
              attach(found)
              if (timer) clearInterval(timer)
              timer = undefined
            })
            .catch((cause) => {
              if (!disposed) setError(message(cause))
            })

        void load()
        // The plan is created by the agent mid-turn; until it exists there is no
        // per-plan SSE to subscribe to. Poll while the session is running so the
        // dock appears without switching sessions.
        timer = setInterval(() => {
          if (disposed || plan()) return
          if (sync.data.session_status[id]?.type !== "busy") return
          void load()
        }, 1_500)

        onCleanup(() => {
          disposed = true
          if (timer) clearInterval(timer)
          unwatch?.()
        })
        return undefined
      },
    ),
  )

  return { plan, busy, error, run }
}

const button = {
  padding: "3px 10px",
  "border-radius": "6px",
  border: "1px solid rgba(0,0,0,0.12)",
  background: "#fff",
  cursor: "pointer",
  "font-size": "12px",
} as const

/**
 * DSH-style long-running task progress **above the composer**: a compact
 * summary row that expands into the full plan card (steps, actions, sign-off).
 * Rendered inside the input card so it never competes with the titlebar.
 */
export function SessionTaskPlanDock(props: { sessionID?: string }) {
  const state = useSessionPlan(() => props.sessionID)
  const [expanded, setExpanded] = createSignal(false)
  const progress = createMemo(() => {
    const plan = state.plan()
    return plan ? planProgress(plan) : { total: 0, done: 0, percent: 0 }
  })
  const current = createMemo(() => {
    const plan = state.plan()
    if (!plan) return undefined
    return plan.steps.find((step) => step.status === "running") ??
      plan.steps.find((step) => step.resumeBlocked) ??
      plan.steps.find((step) => step.status === "queued" && !step.blocked)
  })
  const currentLabel = createMemo(() => {
    const plan = state.plan()
    const step = current()
    if (!plan) return ""
    if (plan.paused) return "已暂停"
    if (!step) {
      if (plan.counts.failed > 0) return "有失败步骤"
      if (plan.acceptance === "pending") return "待处理"
      return acceptanceText[plan.acceptance]
    }
    if (step.resumeBlocked) return `等待确认 · ${step.spec.title}`
    return `${stepStatusText[step.status]} · ${step.spec.title}`
  })

  return (
    <Show when={state.plan()}>
      {(plan) => (
        <div
          data-session-task-dock
          style={{
            margin: "0 12px 8px",
            border: "1px solid rgba(0,0,0,0.10)",
            "border-radius": "10px",
            background: "#fff",
            padding: "6px 10px",
          }}
        >
          <button
            type="button"
            data-session-task-dock-toggle
            onClick={() => setExpanded((value) => !value)}
            style={{
              width: "100%",
              display: "flex",
              "align-items": "center",
              gap: "8px",
              border: "none",
              background: "transparent",
              cursor: "pointer",
              padding: 0,
              "text-align": "left",
            }}
          >
            <span style={{ "font-size": "12px", "font-weight": 600, color: "#191919" }}>长程任务</span>
            <span
              style={{
                "font-size": "12px",
                color: "#191919",
                "max-width": "30%",
                overflow: "hidden",
                "text-overflow": "ellipsis",
                "white-space": "nowrap",
              }}
            >
              {plan().title ?? plan().planId}
            </span>
            <span style={{ "font-size": "12px", color: "#666" }}>
              {progress().done}/{progress().total} · {progress().percent}%
            </span>
            <div style={{ width: "90px", height: "4px", "flex-shrink": 0, "border-radius": "999px", background: "rgba(0,0,0,0.07)", overflow: "hidden" }}>
              <div style={{ width: `${progress().percent}%`, height: "100%", background: "#0a59f7" }} />
            </div>
            <span
              title={currentLabel()}
              style={{ "font-size": "12px", color: "#666", flex: 1, "min-width": 0, overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}
            >
              {currentLabel()}
            </span>
            <span style={{ "font-size": "12px", color: "#0a59f7" }}>{expanded() ? "收起" : "详情"}</span>
          </button>
          <Show when={expanded()}>
            <div style={{ "max-height": "340px", "overflow-y": "auto", "margin-top": "8px" }}>
              <TaskPlanCard
                plan={plan()}
                inline
                busy={state.busy()}
                error={state.error()}
                onRefresh={() => state.run((client, planId) => getAgentTask(client, planId))}
                onContinue={() => state.run((client, planId) => continueAgentTask(client, planId))}
                onCancel={() => state.run((client, planId) => cancelAgentTask(client, planId))}
                onPause={() => state.run((client, planId) => pauseAgentTask(client, planId))}
                onForce={(stepId) => state.run((client, planId) => forceAgentTaskStep(client, planId, stepId))}
                onApprove={(stepId, input) =>
                  state.run((client, planId) => approveAgentTaskStep(client, planId, stepId, input))
                }
              />
            </div>
          </Show>
        </div>
      )}
    </Show>
  )
}
