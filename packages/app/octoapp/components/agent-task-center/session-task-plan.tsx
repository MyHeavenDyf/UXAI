import { Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import {
  acceptanceText,
  approveAgentTaskStep,
  cancelAgentTask,
  continueAgentTask,
  forceAgentTaskStep,
  pauseAgentTask,
  planIsUnsettled,
  planProgress,
  stepNeedsConfirmation,
  stepOrphaned,
  stepStateText,
  stepStatusText,
  watchAgentTask,
  type AgentTaskPlan,
} from "@/context/agent-task"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { useServer } from "@/context/server"
import { createAgentTaskClient, type AgentTaskClient } from "@/utils/agent-task-client"
import { TaskPlanCard } from "./task-plan-card"
import {
  belongsToFamily,
  collectPlanPages,
  fetchPlan,
  sessionFamily,
  type RuntimePlan,
  type SessionNode,
} from "./plan-runtime"

/** Poll cadence while no plan exists; an unsettled plan refreshes every 5th tick. */
const POLL_MS = 2_000
/**
 * Ceiling of the empty-poll backoff. A session without a plan never needs the
 * 2s cadence: every empty `load()` costs a family query plus — when the family
 * query comes back empty — a paged scan of the whole workspace, and ordinary
 * sessions stay plan-less forever. Doubling from `POLL_MS` up to this cap keeps
 * a plan created by another runtime visible within ~30s (and immediately on
 * focus) while cutting the request rate of a plan-less session by ~15x.
 */
const IDLE_POLL_MAX_MS = 30_000
/** Two triggers for the same target inside this window collapse into one request. */
const DEDUPE_MS = 1_000

/** Fetch + live-follow the plan of one session family. Shared by the composer dock. */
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
  const [pending, setPending] = createSignal<string>()
  const [error, setError] = createSignal<string>()

  const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))
  /**
   * Request generation. Every `load()`, `refresh()` and `run()` takes the next
   * one, and a scope change / unmount invalidates all of them: a response may
   * only land while its own generation is still the newest (B11-a / B11-b).
   * Revision is only a secondary guard — two writes in the same millisecond
   * carry the same revision, so ordering can never rest on it.
   */
  let generation = 0
  /** Newest revision on screen per plan: a slow response must not overwrite a newer snapshot. */
  let shown: { planId: string; revision: number } | undefined
  /** The plan the dock currently shows; a response about another plan may not steal it. */
  let selected: string | undefined

  const stale = (started: number, expectPlanId?: string) =>
    started !== generation || (expectPlanId !== undefined && selected !== undefined && expectPlanId !== selected)

  const apply = (next: AgentTaskPlan, started: number, expectPlanId?: string) => {
    if (stale(started, expectPlanId)) return false
    if (next.revision !== undefined) {
      if (shown?.planId === next.planId && next.revision < shown.revision) return false
      shown = { planId: next.planId, revision: next.revision }
    }
    selected = next.planId
    setPlan(next)
    return true
  }

  const run = async (
    action: (client: AgentTaskClient, planId: string) => Promise<AgentTaskPlan>,
    label?: string,
  ) => {
    const current = plan()
    const target = client()
    if (!current || !target) return
    const started = ++generation
    const planId = current.planId
    setBusy(true)
    setPending(label)
    setError(undefined)
    try {
      const next = await action(target, planId)
      apply(next, started, planId)
    } catch (cause) {
      if (started === generation) setError(message(cause))
    } finally {
      if (started === generation) {
        setBusy(false)
        setPending(undefined)
      }
    }
  }

  createEffect(
    on(
      () => [sessionID(), sdk.directory, sessionIDs?.().join("\n")] as const,
      ([id]) => {
        generation += 1
        shown = undefined
        selected = undefined
        setPlan(undefined)
        setError(undefined)
        setBusy(false)
        setPending(undefined)
        const target = client()
        if (!id || !target) return undefined
        let disposed = false
        const controller = new AbortController()
        let unwatch: (() => void) | undefined
        let watched: string | undefined
        let lastTrigger: { key: string; at: number } | undefined

        const parentOf = (sessionID: string) => sync.session.get(sessionID)?.parentID
        const family = () =>
          sessionFamily({
            ids: [...(sessionIDs?.() ?? []), id],
            lookup: (sessionID) => sync.session.get(sessionID),
            all: Array.isArray(sync.data?.session) ? (sync.data.session as SessionNode[]) : undefined,
          })

        const refresh = async (planId: string) => {
          const started = ++generation
          try {
            const next = await fetchPlan(target, planId, controller.signal)
            apply(next, started, planId)
          } catch {
            // A failed background refresh must not replace a plan already on screen.
          }
        }

        const attach = (found: AgentTaskPlan) => {
          if (watched === found.planId) return
          unwatch?.()
          watched = found.planId
          unwatch = watchAgentTask(
            target,
            found.planId,
            () => {
              // An event is new server state: it always wins over an older
              // in-flight snapshot, so it is never deduplicated.
              void refresh(found.planId)
            },
            () => undefined,
          )
        }

        /** Resolves to whether a plan of this family was found (drives the idle backoff). */
        const load = async () => {
          const started = ++generation
          const ids = family()
          const belongs = (sessionID?: string) => belongsToFamily(sessionID, ids, parentOf)
          // Exact family query first: the server filters by owner, so a plan
          // buried under newer plans of other sessions is never missed.
          const exact = await collectPlanPages(target, { sessionIDs: [...ids] }, controller.signal, () => !disposed && started === generation)
          if (!exact) return false
          let candidates = exact.filter((item) => belongs(item.sessionID))
          if (candidates.length === 0) {
            // The client can only name sessions its store knows; a plan owned by
            // a delegated child the store never loaded still belongs to this
            // family, so fall back to a paged scan of the workspace.
            const scanned = await collectPlanPages(target, {}, controller.signal, () => !disposed && started === generation)
            if (!scanned) return false
            candidates = scanned.filter((item) => belongs(item.sessionID))
          }
          // A settled plan must not hide one that is still running in the same family.
          const found = candidates.find((item) => planIsUnsettled(item)) ?? candidates[0]
          if (!found) return false
          // A stale list response may neither overwrite the selected plan nor
          // take the watch over.
          if (!apply(found, started)) return false
          attach(found)
          return true
        }

        const deduped = (key: string) => {
          const now = Date.now()
          if (lastTrigger && lastTrigger.key === key && now - lastTrigger.at < DEDUPE_MS) return true
          lastTrigger = { key, at: now }
          return false
        }

        let ticks = 0
        /** Consecutive loads that found no plan: drives the idle backoff below. */
        let empty = 0
        const tick = () => {
          if (disposed) return
          if (typeof document !== "undefined" && document.visibilityState === "hidden") return
          const currentPlan = plan()
          if (!currentPlan) {
            if (!deduped("load"))
              void load().then((found) => {
                if (!found && !disposed) empty += 1
              })
            return
          }
          empty = 0
          // The event bus is in-process: a write from another runtime only shows
          // up on a refetch, so an unsettled plan keeps refreshing itself (every
          // 10s) and a settled one is re-listed in case a newer plan took its place.
          if (++ticks % 5 !== 0) return
          if (planIsUnsettled(currentPlan)) {
            if (!deduped(`plan:${currentPlan.planId}`)) void refresh(currentPlan.planId)
            return
          }
          if (!deduped("load")) void load()
        }
        // Focus refresh: coming back to the window must not show a stale plan.
        const onFocus = () => {
          if (disposed) return
          // The user is looking at the dock again: drop the backoff so the next
          // scheduled tick is back at the base cadence.
          empty = 0
          const currentPlan = plan()
          if (!currentPlan) {
            if (!deduped("load")) void load()
            return
          }
          if (!deduped(`plan:${currentPlan.planId}`)) void refresh(currentPlan.planId)
        }

        /** Next tick: base cadence while a plan is on screen, doubling backoff while none is. */
        let timer: ReturnType<typeof setTimeout> | undefined
        const schedule = () => {
          if (disposed) return
          const delay = plan() ? POLL_MS : Math.min(POLL_MS * 2 ** empty, IDLE_POLL_MAX_MS)
          timer = setTimeout(() => {
            tick()
            schedule()
          }, delay)
        }

        void load()
        schedule()
        if (typeof window !== "undefined") window.addEventListener("focus", onFocus)
        if (typeof document !== "undefined") document.addEventListener("visibilitychange", onFocus)

        onCleanup(() => {
          disposed = true
          // Everything in flight is superseded and aborted; the subscription
          // goes with it.
          generation += 1
          controller.abort()
          clearTimeout(timer)
          if (typeof window !== "undefined") window.removeEventListener("focus", onFocus)
          if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onFocus)
          unwatch?.()
          setPlan(undefined)
          selected = undefined
        })
        return undefined
      },
    ),
  )

  return { plan, busy, pending, error, run }
}

const button = {
  padding: "3px 10px",
  "border-radius": "6px",
  border: "1px solid rgba(0,0,0,0.12)",
  background: "#fff",
  cursor: "pointer",
  "font-size": "12px",
} as const

const chip = { "font-size": "11px", padding: "1px 8px", "border-radius": "999px", "flex-shrink": 0 } as const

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
  /** Steps whose executor finished, whether or not the verdict is in: never conflated with verified progress. */
  const executed = createMemo(() => (state.plan()?.steps ?? []).filter((step) => step.status === "succeeded").length)
  const phase = createMemo(() => (state.plan() as RuntimePlan | undefined)?.phase)
  const recoveryEpoch = createMemo(() => (state.plan() as RuntimePlan | undefined)?.recoveryEpoch ?? 0)
  const current = createMemo(() => {
    const plan = state.plan()
    if (!plan) return undefined
    return plan.steps.find((step) => step.status === "running") ??
      plan.steps.find((step) => stepNeedsConfirmation(step)) ??
      plan.steps.find((step) => step.status === "queued" && !step.blocked)
  })
  const currentLabel = createMemo(() => {
    const plan = state.plan()
    const step = current()
    if (!plan) return ""
    // A transition the server has not confirmed yet outranks the step state.
    if (phase() === "pausing") return step ? `暂停中 · ${step.spec.title}` : "暂停中"
    if (phase() === "resuming") return step ? `恢复中 · ${step.spec.title}` : "恢复中"
    if (plan.paused) return step ? `已暂停 · ${step.spec.title}` : "已暂停"
    if (!step) {
      if (plan.counts.failed > 0) return "有失败步骤"
      if (plan.acceptance === "pending") return "待处理"
      return acceptanceText[plan.acceptance]
    }
    if (stepNeedsConfirmation(step)) return `等待确认 · ${step.spec.title}`
    if (stepOrphaned(step)) return `执行进程已失联 · ${step.spec.title}`
    return `${stepStateText(step)} · ${step.spec.title}`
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
              <Show when={phase() === "pausing"}>
                <span style={{ ...chip, color: "#b26a00", background: "rgba(178,106,0,0.10)" }}>暂停中</span>
              </Show>
              <Show when={phase() === "resuming"}>
                <span style={{ ...chip, color: "#0a59f7", background: "rgba(10,89,247,0.08)" }}>恢复中</span>
              </Show>
              <Show when={executed() !== progress().done}>
                {/* Executed and verified are different facts; only verified moves the bar. */}
                <span style={{ ...chip, color: "#666", background: "rgba(0,0,0,0.05)" }}>
                  执行完成 {executed()}/{progress().total}
                </span>
              </Show>
              <Show when={recoveryEpoch() > 0}>
                <span style={{ ...chip, color: "#666", background: "rgba(0,0,0,0.05)" }}>恢复代次 {recoveryEpoch()}</span>
              </Show>
              <span
                title={currentLabel()}
                style={{ "font-size": "12px", color: "#666", flex: 1, "min-width": 0, overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}
              >
                {currentLabel()}
              </span>
            </button>
            <Show when={state.pending()}>
              {(label) => <span style={{ "font-size": "12px", color: "#0a59f7", "flex-shrink": 0 }}>{label()}</span>}
            </Show>
            <button
              type="button"
              style={button}
              disabled={state.busy()}
              onClick={() => state.run((client, planId) => fetchPlan(client, planId), "刷新中…")}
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
                pending={state.pending()}
                error={state.error()}
                // One key per click: a retried request reuses it, a second
                // genuine click is a new submission.
                onContinue={() =>
                  state.run((client, planId) => continueAgentTask(client, planId, crypto.randomUUID()), "继续中…")
                }
                onCancel={() => state.run((client, planId) => cancelAgentTask(client, planId), "取消中…")}
                onPause={() => state.run((client, planId) => pauseAgentTask(client, planId), "暂停中…")}
                onForce={(stepId) =>
                  state.run((client, planId) => forceAgentTaskStep(client, planId, stepId), "确认中…")
                }
                onApprove={(stepId, input) =>
                  state.run((client, planId) => approveAgentTaskStep(client, planId, stepId, input), "提交中…")
                }
              />
            </div>
          </Show>
        </div>
      )}
    </Show>
  )
}
