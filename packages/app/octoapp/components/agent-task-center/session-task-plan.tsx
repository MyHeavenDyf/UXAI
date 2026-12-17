import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { useNavigate } from "@solidjs/router"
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
  watchAgentTask,
  type AgentTaskPlan,
} from "@/context/agent-task"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { useServer } from "@/context/server"
import { createAgentTaskClient, type AgentTaskClient } from "@/utils/agent-task-client"
import { AgentTopology } from "./agent-topology"
import { TaskPlanCard, blockedText } from "./task-plan-card"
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
/**
 * Narrow layout (UX-07): the header row may wrap and the progress bar steps
 * aside, so the dock never forces the composer wider than the viewport. CSS
 * only — no resize listener, no layout thrash.
 */
const NARROW_STYLE = `
@media (max-width: 560px) {
  [data-session-task-dock] .octo-task-dock-header { flex-wrap: wrap; row-gap: 4px; }
  [data-session-task-dock] .octo-task-dock-progress { display: none; }
}
`

/** The reads of one scope: the dock's actions reach them through the hook. */
type ReadScope = {
  attach: (planId: string) => void
  refresh: (planId: string) => Promise<void>
  load: () => Promise<boolean>
}

/**
 * Router navigation when the dock renders inside the app's router, `undefined`
 * when it does not (an isolated mount, a test): `useNavigate` throws without a
 * router, and the topology must not draw links that go nowhere.
 */
function useOptionalNavigate() {
  try {
    return useNavigate()
  } catch {
    return undefined
  }
}

/** Fetch + live-follow the plans of one session family. Shared by the composer dock. */
function useSessionPlan(sessionID: () => string | undefined, sessionIDs?: () => readonly string[]) {
  const sdk = useSDK()
  const sync = useSync()
  const server = useServer()
  const client = createMemo(() => {
    const current = server.current
    return current ? createAgentTaskClient({ ...current.http, directory: sdk.directory }) : undefined
  })
  const [plan, setPlan] = createSignal<AgentTaskPlan>()
  const [plans, setPlans] = createSignal<AgentTaskPlan[]>([])
  const [selectedId, setSelectedId] = createSignal<string>()
  const [busy, setBusy] = createSignal(false)
  const [pendingState, setPendingState] = createSignal<{ planId: string; label?: string }>()
  const [errorState, setErrorState] = createSignal<{ message: string; source: "read" | "action" }>()

  const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

  /**
   * Background-read generation. Every `load()` / `refresh()` takes the next one,
   * and a scope change, an explicit `select()` or an operator action
   * invalidates the reads issued before it: a read response may only land while
   * its own generation is still the newest (B11-a / B11-b). Revision is only a
   * secondary guard — two writes in the same millisecond carry the same
   * revision, so ordering can never rest on it.
   *
   * Operator actions deliberately do **not** share this token: a background
   * refresh must never cancel the action the operator is waiting for.
   */
  let reads = 0
  /** Newest revision on screen per plan: a slow response must not overwrite a newer snapshot. */
  let shown: { planId: string; revision: number } | undefined
  /** The plan the operator picked or acted on; a background re-list may not steal it. */
  let pinned: string | undefined
  /** The reads of the current scope; `undefined` until one exists. */
  let scope: ReadScope | undefined
  /** The most recent failure, replayed by `retry()`. */
  let failed: (() => void) | undefined

  /** The pending label only describes the plan it was issued for. */
  const pending = () => {
    const state = pendingState()
    return state && state.planId === selectedId() ? state.label : undefined
  }
  const error = () => errorState()?.message

  const show = (next: AgentTaskPlan) => {
    setSelectedId(next.planId)
    setPlan(next)
    // The switcher lists the same family: keep its entry as fresh as the card.
    setPlans((list) =>
      list.some((item) => item.planId === next.planId)
        ? list.map((item) => (item.planId === next.planId ? next : item))
        : list,
    )
  }

  const newer = (next: AgentTaskPlan) => {
    if (next.revision === undefined) return true
    if (shown?.planId === next.planId && next.revision < shown.revision) return false
    shown = { planId: next.planId, revision: next.revision }
    return true
  }

  /** A read response lands only while it is the newest read of this scope. */
  const applyRead = (next: AgentTaskPlan, started: number, expectPlanId?: string) => {
    if (started !== reads) return false
    const current = selectedId()
    if (expectPlanId !== undefined && current !== undefined && expectPlanId !== current) return false
    if (!newer(next)) return false
    show(next)
    return true
  }

  /** An action response lands only while its own target is still the selected plan. */
  const applyAction = (next: AgentTaskPlan, planId: string) => {
    if (selectedId() !== planId) return false
    if (!newer(next)) return false
    show(next)
    return true
  }

  const run = async (
    action: (client: AgentTaskClient, planId: string) => Promise<AgentTaskPlan>,
    label?: string,
  ) => {
    const current = plan()
    const target = client()
    if (!current || !target) return
    const planId = current.planId
    // The operator acted on the plan they saw: a later re-list may not move the
    // selection away from it, and a read issued before the action may not land
    // after its response.
    pinned = planId
    reads += 1
    // A new action supersedes whatever the last failure offered to replay.
    failed = undefined
    setBusy(true)
    setPendingState({ planId, ...(label === undefined ? {} : { label }) })
    setErrorState(undefined)
    try {
      applyAction(await action(target, planId), planId)
    } catch (cause) {
      setErrorState({ message: message(cause), source: "action" })
      failed = () => {
        if (selectedId() === planId) void run(action, label)
      }
    } finally {
      // Unconditional: no background refresh may leave the dock stuck busy.
      setBusy(false)
      setPendingState(undefined)
    }
  }

  const select = (planId: string) => {
    if (!client() || !scope) return
    pinned = planId
    // Reads in flight belong to the selection the operator just left.
    reads += 1
    const known = plans().find((item) => item.planId === planId)
    setSelectedId(planId)
    if (known) setPlan(known)
    scope.attach(planId)
    void scope.refresh(planId)
  }

  const retry = () => {
    const replay = failed
    failed = undefined
    replay?.()
  }

  createEffect(
    on(
      () => [sessionID(), sdk.directory, sessionIDs?.().join("\n")] as const,
      ([id]) => {
        reads += 1
        shown = undefined
        pinned = undefined
        failed = undefined
        setPlan(undefined)
        setPlans([])
        setSelectedId(undefined)
        setErrorState(undefined)
        setBusy(false)
        setPendingState(undefined)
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

        /** A read failure stays on screen until a read succeeds or the operator acts. */
        const failRead = (cause: unknown, replay: () => void) => {
          setErrorState({ message: message(cause), source: "read" })
          failed = replay
        }
        const readOk = () => {
          if (errorState()?.source !== "read") return
          setErrorState(undefined)
          failed = undefined
        }

        const refresh = async (planId: string) => {
          const started = ++reads
          try {
            const next = await fetchPlan(target, planId, controller.signal)
            if (!applyRead(next, started, planId)) return
            readOk()
          } catch (cause) {
            // A failed background refresh must not replace a plan already on
            // screen, and a superseded read has nothing to report.
            if (disposed || started !== reads) return
            failRead(cause, () => void refresh(planId))
          }
        }

        const attach = (planId: string) => {
          if (watched === planId) return
          unwatch?.()
          watched = planId
          unwatch = watchAgentTask(
            target,
            planId,
            () => {
              // An event is new server state: it always wins over an older
              // in-flight snapshot, so it is never deduplicated.
              void refresh(planId)
            },
            () => undefined,
          )
        }

        /** Resolves to whether a plan of this family was found (drives the idle backoff). */
        const load = async () => {
          const started = ++reads
          const ids = family()
          const belongs = (sessionID?: string) => belongsToFamily(sessionID, ids, parentOf)
          try {
            // Exact family query first: the server filters by owner, so a plan
            // buried under newer plans of other sessions is never missed.
            const exact = await collectPlanPages(target, { sessionIDs: [...ids] }, controller.signal, () => !disposed && started === reads)
            if (!exact) return false
            let candidates = exact.filter((item) => belongs(item.sessionID))
            if (candidates.length === 0) {
              // The client can only name sessions its store knows; a plan owned by
              // a delegated child the store never loaded still belongs to this
              // family, so fall back to a paged scan of the workspace.
              const scanned = await collectPlanPages(target, {}, controller.signal, () => !disposed && started === reads)
              if (!scanned) return false
              candidates = scanned.filter((item) => belongs(item.sessionID))
            }
            if (disposed || started !== reads) return false
            setPlans(candidates)
            // The operator's own choice outranks the default pick; a settled plan
            // must not hide one that is still running in the same family.
            const kept = pinned === undefined ? undefined : candidates.find((item) => item.planId === pinned)
            const found = kept ?? candidates.find((item) => planIsUnsettled(item)) ?? candidates[0]
            if (!found) return false
            if (pinned !== undefined && kept === undefined) pinned = undefined
            // A stale list response may neither overwrite the selected plan nor
            // take the watch over.
            if (!applyRead(found, started)) return false
            attach(found.planId)
            readOk()
            return true
          } catch (cause) {
            if (disposed || started !== reads) return false
            failRead(cause, () => void load())
            return false
          }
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
          if (planIsUnsettled(currentPlan) && !deduped(`plan:${currentPlan.planId}`)) void refresh(currentPlan.planId)
          // A plan another runtime created in this family only shows up on a
          // re-list (UX-01): the watch follows the selected plan alone.
          if (ticks % 10 === 0 && !deduped("load")) void load()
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

        scope = { attach, refresh, load }
        void load()
        schedule()
        if (typeof window !== "undefined") window.addEventListener("focus", onFocus)
        if (typeof document !== "undefined") document.addEventListener("visibilitychange", onFocus)

        onCleanup(() => {
          disposed = true
          // Everything in flight is superseded and aborted; the subscription
          // goes with it.
          reads += 1
          scope = undefined
          controller.abort()
          clearTimeout(timer)
          if (typeof window !== "undefined") window.removeEventListener("focus", onFocus)
          if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onFocus)
          unwatch?.()
          setPlan(undefined)
          setPlans([])
          setSelectedId(undefined)
          pinned = undefined
        })
        return undefined
      },
    ),
  )

  return { plan, plans, selectedId, select, busy, pending, error, retry, run }
}

const button = {
  padding: "3px 10px",
  "border-radius": "var(--octo-radius-md, 6px)",
  border: "1px solid var(--octo-border-default, rgba(0,0,0,0.12))",
  background: "var(--octo-surface-page, #fff)",
  color: "var(--octo-text-primary, #191919)",
  cursor: "pointer",
  "font-size": "12px",
} as const

const chip = { "font-size": "11px", padding: "1px 8px", "border-radius": "999px", "flex-shrink": 0 } as const

const progressText = (plan: AgentTaskPlan) => {
  const progress = planProgress(plan)
  return `${progress.done}/${progress.total} · ${progress.percent}%`
}

/**
 * DSH-style long-running task progress **above the composer**: a compact
 * summary row that expands into the plan card (the steps that need attention,
 * the primary action, sign-off) and the agent topology. It sits above the
 * input card with a gap, so it never competes with the titlebar or inflates
 * the composer.
 */
export function SessionTaskPlanDock(props: { sessionID?: string; sessionIDs?: readonly string[] }) {
  const state = useSessionPlan(() => props.sessionID, () => props.sessionIDs ?? [])
  const sync = useSync()
  const navigate = useOptionalNavigate()
  const [expanded, setExpanded] = createSignal(false)
  const [switcher, setSwitcher] = createSignal(false)
  const progress = createMemo(() => {
    const plan = state.plan()
    return plan ? planProgress(plan) : { total: 0, done: 0, percent: 0 }
  })
  /** Steps whose executor finished, whether or not the verdict is in: never conflated with verified progress. */
  const executed = createMemo(() => (state.plan()?.steps ?? []).filter((step) => step.status === "succeeded").length)
  const phase = createMemo(() => (state.plan() as RuntimePlan | undefined)?.phase)
  const blocked = createMemo(() => (state.plan() as RuntimePlan | undefined)?.blocked)
  /** A stop the server has not confirmed yet: the plan is not in a final state. */
  const stopping = createMemo(() => phase() === "pausing" || phase() === "resuming" || phase() === "cancelling")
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
    if (phase() === "cancelling") return step ? `取消中 · ${step.spec.title}` : "取消中"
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
  /** A session the store really knows; `undefined` keeps the topology from faking a link. */
  const sessionTitle = (sessionID: string) => {
    const info = sync.session.get(sessionID)
    return info ? (info.title ?? sessionID) : undefined
  }

  return (
    <Show when={state.plan() || state.error()}>
      <div
        data-session-task-dock
        style={{
          // Sits above the composer card, flush with its edges, with a gap
          // between the dock and the input box.
          margin: "0 0 12px",
          border: "1px solid var(--octo-border-divider, rgba(0,0,0,0.10))",
          "border-radius": "var(--octo-radius-md, 10px)",
          background: "var(--octo-surface-page, #fff)",
          padding: "6px 10px",
        }}
      >
        <style>{NARROW_STYLE}</style>
        <Show when={state.plan()}>
          {(plan) => (
            <>
              <div class="octo-task-dock-header" style={{ display: "flex", "align-items": "center", gap: "8px" }}>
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
                    color: "var(--octo-text-primary, #191919)",
                  }}
                >
                  <span style={{ "font-size": "12px", "font-weight": 600, color: "var(--octo-text-primary, #191919)" }}>长程任务</span>
                  {/* The steps below already name the plan; the title only earns its place while collapsed. */}
                  <Show when={!expanded()}>
                    <span
                      style={{
                        "font-size": "12px",
                        color: "var(--octo-text-primary, #191919)",
                        "max-width": "30%",
                        overflow: "hidden",
                        "text-overflow": "ellipsis",
                        "white-space": "nowrap",
                      }}
                    >
                      {plan().title ?? plan().planId}
                    </span>
                  </Show>
                  <span style={{ "font-size": "12px", color: "var(--octo-text-secondary, #666)" }}>
                    {progress().done}/{progress().total} · {progress().percent}%
                  </span>
                  <div
                    class="octo-task-dock-progress"
                    style={{
                      width: "90px",
                      height: "4px",
                      "flex-shrink": 0,
                      "border-radius": "999px",
                      background: "var(--octo-border-divider, rgba(0,0,0,0.07))",
                      overflow: "hidden",
                    }}
                  >
                    <div style={{ width: `${progress().percent}%`, height: "100%", background: "var(--octo-brand, #0a59f7)" }} />
                  </div>
                  <Show when={phase() === "pausing"}>
                    <span style={{ ...chip, color: "var(--octo-warning, #b26a00)", background: "var(--octo-warning-a10, rgba(178,106,0,0.10))" }}>暂停中</span>
                  </Show>
                  <Show when={phase() === "resuming"}>
                    <span style={{ ...chip, color: "var(--octo-brand, #0a59f7)", background: "var(--octo-brand-a8, rgba(10,89,247,0.08))" }}>恢复中</span>
                  </Show>
                  <Show when={phase() === "cancelling"}>
                    <span style={{ ...chip, color: "var(--octo-danger, #d93025)", background: "var(--octo-danger-a10, rgba(217,48,37,0.10))" }}>取消中</span>
                  </Show>
                  <Show when={blocked()}>
                    <span style={{ ...chip, color: "var(--octo-danger, #d93025)", background: "var(--octo-danger-a10, rgba(217,48,37,0.10))" }}>需要重新发起</span>
                  </Show>
                  <Show when={executed() !== progress().done}>
                    {/* Executed and verified are different facts; only verified moves the bar. */}
                    <span style={{ ...chip, color: "var(--octo-text-secondary, #666)", background: "var(--octo-surface-hover, rgba(0,0,0,0.05))" }}>
                      执行完成 {executed()}/{progress().total}
                    </span>
                  </Show>
                  <span
                    title={currentLabel()}
                    style={{
                      "font-size": "12px",
                      color: "var(--octo-text-secondary, #666)",
                      flex: 1,
                      "min-width": 0,
                      overflow: "hidden",
                      "text-overflow": "ellipsis",
                      "white-space": "nowrap",
                    }}
                  >
                    {currentLabel()}
                  </span>
                </button>
                <Show when={state.pending()}>
                  {(label) => (
                    <span style={{ "font-size": "12px", color: "var(--octo-brand, #0a59f7)", "flex-shrink": 0 }}>{label()}</span>
                  )}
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
                  style={{
                    border: "none",
                    background: "transparent",
                    padding: 0,
                    cursor: "pointer",
                    "font-size": "12px",
                    color: "var(--octo-brand, #0a59f7)",
                  }}
                >
                  {expanded() ? "收起" : "详情"}
                </button>
              </div>

              {/* Multi-plan family (UX-01): the operator picks the plan every
                  action below acts on. Collapsed by default so the dock stays a
                  single row; the list names each plan with its own progress. */}
              <Show when={state.plans().length > 1}>
                <div data-session-task-dock-plans style={{ "margin-top": "6px" }}>
                  <button
                    type="button"
                    data-session-task-dock-plan-switch
                    aria-expanded={switcher()}
                    style={button}
                    onClick={() => setSwitcher((value) => !value)}
                  >
                    {switcher() ? "收起计划列表" : `切换计划（${state.plans().length}）`}
                  </button>
                  <Show when={switcher()}>
                    <div style={{ display: "flex", "flex-direction": "column", gap: "4px", "margin-top": "4px" }}>
                      <For each={state.plans()}>
                        {(item) => (
                          <button
                            type="button"
                            data-session-task-plan-option={item.planId}
                            aria-pressed={state.selectedId() === item.planId}
                            onClick={() => state.select(item.planId)}
                            style={{
                              ...button,
                              display: "flex",
                              "align-items": "center",
                              gap: "8px",
                              "text-align": "left",
                              ...(state.selectedId() === item.planId
                                ? { "border-color": "var(--octo-brand, #0a59f7)", color: "var(--octo-brand, #0a59f7)" }
                                : {}),
                            }}
                          >
                            <span style={{ flex: 1, "min-width": 0, overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>
                              {item.title ?? item.planId}
                            </span>
                            <span style={{ color: "var(--octo-text-secondary, #666)", "flex-shrink": 0 }}>{progressText(item)}</span>
                            <span style={{ color: "var(--octo-text-secondary, #666)", "flex-shrink": 0 }}>
                              {planIsUnsettled(item) ? "进行中" : "已结束"}
                            </span>
                          </button>
                        )}
                      </For>
                    </div>
                  </Show>
                </div>
              </Show>

              {/* A stop the server could not confirm is not a finished plan. */}
              <Show when={stopping()}>
                <div
                  data-session-task-dock-unconfirmed
                  style={{ "margin-top": "6px", "font-size": "12px", color: "var(--octo-warning, #b26a00)" }}
                >
                  服务端尚未确认会话已停止：计划保持「{phase() === "cancelling" ? "取消中" : phase() === "pausing" ? "暂停中" : "恢复中"}
                  」，确认前不会重新排队。
                </div>
              </Show>
              <Show when={blocked()}>
                {(value) => (
                  <div data-session-task-dock-blocked style={{ "margin-top": "6px", "font-size": "12px", color: "var(--octo-danger, #d93025)" }}>
                    {blockedText(value())}
                  </div>
                )}
              </Show>
            </>
          )}
        </Show>

        <Show when={state.error()}>
          {(message) => (
            <div
              data-session-task-dock-error
              style={{ "margin-top": "6px", display: "flex", "align-items": "center", gap: "8px", "font-size": "12px", color: "var(--octo-danger, #d93025)" }}
            >
              <span style={{ flex: 1, "min-width": 0 }}>{message()}</span>
              <button type="button" data-session-task-dock-retry style={button} onClick={() => state.retry()}>
                重试
              </button>
            </div>
          )}
        </Show>

        <Show when={expanded() && state.plan()}>
          {(plan) => (
            /* The card bounds and scrolls its own step list, so the actions under it stay reachable. */
            <div style={{ "margin-top": "8px" }}>
              <TaskPlanCard
                plan={plan()}
                inline
                busy={state.busy()}
                pending={state.pending()}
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
              <AgentTopology
                plan={plan()}
                sessionTitle={sessionTitle}
                onOpenSession={navigate ? (sessionID) => navigate(`/make/${sessionID}`) : undefined}
              />
            </div>
          )}
        </Show>
      </div>
    </Show>
  )
}
