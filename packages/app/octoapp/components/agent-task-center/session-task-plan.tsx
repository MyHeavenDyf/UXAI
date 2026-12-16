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
  planIsUnsettled,
  planProgress,
  stepOrphaned,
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
function useSessionPlan(sessionID: () => string | undefined, sessionIDs?: () => readonly string[]) {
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
  // Bumped whenever the watched session changes: a plan action from the previous
  // session must not land in the new session's dock (ninth review P1-32).
  let generation = 0
  /** Newest revision on screen per plan: a slow response must not overwrite a newer snapshot. */
  let shown: { planId: string; revision: number } | undefined

  const apply = (next: AgentTaskPlan) => {
    if (next.revision !== undefined) {
      if (shown?.planId === next.planId && next.revision < shown.revision) return
      shown = { planId: next.planId, revision: next.revision }
    }
    setPlan(next)
  }

  const run = async (action: (client: AgentTaskClient, planId: string) => Promise<AgentTaskPlan>) => {
    const current = plan()
    const target = client()
    if (!current || !target) return
    const started = generation
    setBusy(true)
    setError(undefined)
    try {
      const next = await action(target, current.planId)
      if (started !== generation) return
      apply(next)
    } catch (cause) {
      if (started === generation) setError(message(cause))
    } finally {
      if (started === generation) setBusy(false)
    }
  }

  createEffect(
    on(
      () => [sessionID(), sdk.directory, sessionIDs?.().join("\n")] as const,
      ([id]) => {
        generation += 1
        shown = undefined
        setPlan(undefined)
        setError(undefined)
        setBusy(false)
        const target = client()
        if (!id || !target) return undefined
        let disposed = false
        let unwatch: (() => void) | undefined
        let watched: string | undefined

        const refresh = (planId: string) =>
          getAgentTask(target, planId)
            .then((next) => {
              if (!disposed) apply(next)
            })
            .catch(() => undefined)

        const attach = (found: AgentTaskPlan) => {
          if (watched === found.planId) return
          unwatch?.()
          watched = found.planId
          unwatch = watchAgentTask(
            target,
            found.planId,
            () => {
              void refresh(found.planId)
            },
            () => undefined,
          )
        }

        const candidates = () => new Set((sessionIDs?.() ?? [id]).filter(Boolean))
        const load = () =>
          listAgentTasks(
            target,
            sessionIDs && sessionIDs().length > 0 ? { limit: 50 } : { sessionID: id, limit: 1 },
          )
            .then((page) => {
              if (disposed) return
              // A long-running task created by a plan/pattern child session belongs
              // to that child, not the main session. Match the whole session family.
              const ids = candidates()
              // Plans can be created by a delegated child (plan/pattern/subagent);
              // walk the session parent chain instead of requiring an exact id.
              const belongs = (sessionID?: string) => {
                if (!sessionID) return false
                let current: string | undefined = sessionID
                for (let depth = 0; depth < 4 && current; depth++) {
                  if (ids.has(current)) return true
                  current = sync.session.get(current)?.parentID
                }
                return false
              }
              const family = page.items.filter((item) => belongs(item.sessionID))
              // A settled plan must not hide one that is still running in the same family.
              const found =
                family.find((item) => planIsUnsettled(item)) ?? family[0] ?? (sessionIDs ? undefined : page.items[0])
              if (!found) return
              apply(found)
              attach(found)
            })
            .catch((cause) => {
              // A failed background refresh must not replace a plan already on screen.
              if (!disposed && !plan()) setError(message(cause))
            })

        void load()
        // The plan is created by the agent mid-turn; until it exists there is no
        // per-plan SSE to subscribe to. Poll while the session is running so the
        // dock appears without switching sessions.
        // The plan can be created by a tool call routed outside this page's own
        // submit path, and the session-status event may lag/arrive under a child
        // id. Poll while no plan and the page is visible so the dock appears
        // without switching sessions.
        let ticks = 0
        const timer = setInterval(() => {
          if (disposed) return
          if (typeof document !== "undefined" && document.visibilityState === "hidden") return
          const current = plan()
          if (!current) return void load()
          // The event bus is in-process: a write from another runtime only shows
          // up on a refetch, so an unsettled plan keeps refreshing itself (every
          // 10s) and a settled one is re-listed in case a newer plan took its place.
          if (++ticks % 5 !== 0) return
          if (planIsUnsettled(current)) void refresh(current.planId)
          else void load()
        }, 2_000)

        onCleanup(() => {
          disposed = true
          generation += 1
          setPlan(undefined)
          clearInterval(timer)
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
 * summary row that expands into the plan card (the steps that need attention,
 * the primary action, sign-off). It sits above the input card with a gap, so it
 * never competes with the titlebar or inflates the composer.
 */
export function SessionTaskPlanDock(props: { sessionID?: string; sessionIDs?: readonly string[] }) {
  const state = useSessionPlan(() => props.sessionID, () => props.sessionIDs ?? [])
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
    if (plan.paused) return step ? `已暂停 · ${step.spec.title}` : "已暂停"
    if (!step) {
      if (plan.counts.failed > 0) return "有失败步骤"
      if (plan.acceptance === "pending") return "待处理"
      return acceptanceText[plan.acceptance]
    }
    if (step.resumeBlocked) return `等待确认 · ${step.spec.title}`
    if (stepOrphaned(step)) return `执行进程已失联 · ${step.spec.title}`
    return `${stepStatusText[step.status]} · ${step.spec.title}`
  })

  return (
    <Show when={state.plan()}>
      {(plan) => (
        <div
          data-session-task-dock
          style={{
            // Sits above the composer card, flush with its edges, with a gap
            // between the dock and the input box.
            margin: "0 0 12px",
            border: "1px solid rgba(0,0,0,0.10)",
            "border-radius": "10px",
            background: "#fff",
            padding: "6px 10px",
          }}
        >
          <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
            <button
              type="button"
              data-session-task-dock-toggle
              onClick={() => setExpanded((value) => !value)}
              style={{
                flex: 1,
                "min-width": 0,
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
              {/* The steps below already name the plan; the title only earns its place while collapsed. */}
              <Show when={!expanded()}>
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
              </Show>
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
            </button>
            <button
              type="button"
              style={button}
              disabled={state.busy()}
              onClick={() => state.run((client, planId) => getAgentTask(client, planId))}
            >
              刷新
            </button>
            <button
              type="button"
              onClick={() => setExpanded((value) => !value)}
              style={{ border: "none", background: "transparent", padding: 0, cursor: "pointer", "font-size": "12px", color: "#0a59f7" }}
            >
              {expanded() ? "收起" : "详情"}
            </button>
          </div>
          <Show when={expanded()}>
            <div style={{ "max-height": "340px", "overflow-y": "auto", "margin-top": "8px" }}>
              <TaskPlanCard
                plan={plan()}
                inline
                busy={state.busy()}
                error={state.error()}
                // One key per click: a retried request reuses it, a second
                // genuine click is a new submission.
                onContinue={() =>
                  state.run((client, planId) => continueAgentTask(client, planId, crypto.randomUUID()))
                }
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
