import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { useNavigate } from "@solidjs/router"
import {
  approveAgentTaskStep,
  cancelAgentTask,
  continueAgentTask,
  disposeAgentTaskStep,
  forceAgentTaskStep,
  pauseAgentTask,
  planIsUnsettled,
  planNeedsOperator,
  planProgress,
  stepNeedsConfirmation,
  stepOrphaned,
  watchAgentTask,
  type AgentTaskMutation,
  type AgentTaskPlan,
  type AgentTaskStatus,
} from "@/context/agent-task"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { useServer } from "@/context/server"
import { createAgentTaskClient, type AgentTaskClient } from "@/utils/agent-task-client"
import { AgentTopology, buildAgentTopology } from "./agent-topology"
import { TaskPlanCard, blockedText } from "./task-plan-card"
import { useTaskText, type TaskPendingKey, type TaskTextKey } from "./text"
import {
  belongsToFamily,
  collectPlanPages,
  fetchPlan,
  mergePlanListWithDropped,
  PLAN_LIST_MAX,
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
 * Ceiling on one operator action (M9-22). A POST that never answers used to
 * keep `busy` true forever, which disabled every control in the dock including
 * 刷新; the action now aborts on its own and hands the plan back.
 */
const ACTION_TIMEOUT_MS = 20_000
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
/* M10-D-4: below 400px nothing in the dock may keep a fixed width. */
@media (max-width: 400px) {
  [data-session-task-dock] button { min-width: 0; }
  [data-session-task-dock] .octo-task-dock-header button { flex: 1 1 auto; }
  [data-session-task-dock] [data-session-task-dock-plans] button { width: 100%; }
  [data-session-task-dock] [data-agent-task-card] { margin: 0; padding: 8px 0; }
}
`

/** The reads of one scope: the dock's actions reach them through the hook. */
type ReadScope = {
  attach: (planId: string) => void
  refresh: (planId: string) => Promise<void>
  load: () => Promise<boolean>
  loadMore: () => Promise<void>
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
function useSessionPlan(
  sessionID: () => string | undefined,
  sessionIDs?: () => readonly string[],
  actionTimeoutMs?: () => number,
) {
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
  const [pendingState, setPendingState] = createSignal<{ planId: string; label?: TaskPendingKey }>()
  /**
   * M9-22: an action error belongs to the plan it was issued for. It is hidden
   * (and loses its retry) as soon as another plan is selected, and cleared by a
   * snapshot of that plan newer than the failure.
   */
  const [errorState, setErrorState] = createSignal<{ planId?: string; message: string; source: "read" | "action" }>()
  /** M12-1-5: the live event stream failed and the dock is relying on polling. */
  const [streamError, setStreamError] = createSignal(false)
  /** M10-D-3: the first list of a scope is still in flight and nothing is on screen yet. */
  const [loading, setLoading] = createSignal(false)
  /** M10-D-3: the plan the operator just picked whose snapshot has not landed yet. */
  const [switching, setSwitching] = createSignal<string>()
  /**
   * M10-D-7 / R-105: the server understood the action and refused it (`ok: false`).
   * Not an error — the snapshot behind it is authoritative — but the reason has
   * to reach the operator instead of reading as a silent success.
   */
  const [noticeState, setNoticeState] = createSignal<{ planId: string; reason?: string }>()
  /** The list was cut short by the protective page cap: the server still has more. */
  const [moreState, setMoreState] = createSignal<{ key: string; ids: string[]; cursor?: number }>()
  /** M11-0-12 / D-9: one in-flight continuation at a time (rapid clicks must not duplicate pages). */
  const [loadingMore, setLoadingMore] = createSignal(false)
  /** R-151: how many unique plans the client-side list bound dropped (0 when nothing was dropped). */
  const [cappedState, setCappedState] = createSignal(0)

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
  let shown = new Map<string, number>()
  /** The plan the operator picked or acted on; a background re-list may not steal it. */
  let pinned: string | undefined
  /** The reads of the current scope; `undefined` until one exists. */
  let scope: ReadScope | undefined
  /** The most recent failure, replayed by `retry()`. */
  let failed: (() => void) | undefined
  /** The snapshot the failed action was issued against: a newer one supersedes its error. */
  let actionErrorAt: { planId: string; revision: number } | undefined

  /** The pending label only describes the plan it was issued for. */
  const pending = () => {
    const state = pendingState()
    return state && state.planId === selectedId() ? state.label : undefined
  }
  const error = () => {
    const state = errorState()
    if (!state) return undefined
    if (state.source === "action" && state.planId !== selectedId()) return undefined
    return state.message
  }
  /** A replay only makes sense while the plan it failed on is still the selected one. */
  const retryable = () => {
    const state = errorState()
    if (!state) return false
    return state.source === "read" || state.planId === selectedId()
  }
  const truncated = () => moreState() !== undefined
  /** A refusal belongs to the plan it was issued for, like an action error. */
  const notice = () => {
    const state = noticeState()
    if (!state || state.planId !== selectedId()) return undefined
    return state
  }

  const show = (next: AgentTaskPlan) => {
    setSelectedId(next.planId)
    setPlan(next)
    if (
      errorState()?.source === "action" &&
      actionErrorAt?.planId === next.planId &&
      (next.revision ?? 0) > actionErrorAt.revision
    ) {
      setErrorState(undefined)
      actionErrorAt = undefined
      failed = undefined
    }
    // The switcher lists the same family: keep its entry as fresh as the card.
    setPlans((list) =>
      list.some((item) => item.planId === next.planId)
        ? list.map((item) => (item.planId === next.planId ? next : item))
        : list,
    )
  }

  const newer = (next: AgentTaskPlan) => {
    if (next.revision === undefined) return true
    const previous = shown.get(next.planId)
    if (previous !== undefined && next.revision < previous) return false
    shown.set(next.planId, next.revision)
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
    action: (client: AgentTaskClient, planId: string, signal: AbortSignal) => Promise<AgentTaskMutation>,
    label?: TaskPendingKey,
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
    setNoticeState(undefined)
    // M9-22: a hung POST must not keep every control disabled forever.
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), actionTimeoutMs?.() ?? ACTION_TIMEOUT_MS)
    try {
      const answer = await action(target, planId, controller.signal)
      applyAction(answer.plan, planId)
      // M10-D-7: `ok: false` is a refusal, not a failure: the snapshot behind
      // it still lands, and the reason is what the operator has to see.
      if (!answer.ok) setNoticeState({ planId, ...(answer.reason === undefined ? {} : { reason: answer.reason }) })
    } catch (cause) {
      setErrorState({ planId, message: message(cause), source: "action" })
      actionErrorAt = { planId, revision: shown.get(planId) ?? -1 }
      // The same closure is replayed: a retried `continue` keeps its
      // idempotency key (M9-20).
      failed = () => {
        if (selectedId() === planId) void run(action, label)
      }
    } finally {
      clearTimeout(timer)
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
    // An action error of the plan the operator just left is not theirs anymore.
    if (errorState()?.source === "action" && errorState()?.planId !== planId) {
      setErrorState(undefined)
      actionErrorAt = undefined
      failed = undefined
    }
    const known = plans().find((item) => item.planId === planId)
    setSelectedId(planId)
    if (known) setPlan(known)
    // M10-D-3: the plan on screen is the one from the list; its own snapshot
    // is still on its way, so the switch has to say so.
    setSwitching(planId)
    scope.attach(planId)
    void scope.refresh(planId)
  }

  const retry = () => {
    const replay = failed
    failed = undefined
    replay?.()
  }

  const loadMore = () => {
    void scope?.loadMore()
  }

  createEffect(
    on(
      // M9-22: only the primary session and the workspace open a scope.
      // `sessionIDs` grows when a delegated child is discovered, and tearing
      // the scope down for that dropped the selection, the pinned plan, the
      // errors and the in-flight action; `family()` / `load()` read it fresh.
      () => [sessionID(), sdk.directory] as const,
      ([id]) => {
        reads += 1
        shown = new Map()
        pinned = undefined
        failed = undefined
        actionErrorAt = undefined
        setPlan(undefined)
        setPlans([])
        setSelectedId(undefined)
        setErrorState(undefined)
        setBusy(false)
        setPendingState(undefined)
        setMoreState(undefined)
        setNoticeState(undefined)
        setSwitching(undefined)
        setLoading(false)
        setLoadingMore(false)
        setCappedState(0)
        setStreamError(false)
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
          } finally {
            // M10-D-3: the switch indicator ends with the newest read it was
            // raised for — a superseded one must not clear it early.
            if (started === reads && switching() === planId) setSwitching(undefined)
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
              setStreamError(false)
              void refresh(planId)
            },
            () => setStreamError(true),
          )
        }

        /** Resolves to whether a plan of this family was found (drives the idle backoff). */
        const load = async () => {
          const started = ++reads
          const ids = family()
          const key = [...ids].sort().join(",")
          const belongs = (sessionID?: string) => belongsToFamily(sessionID, ids, parentOf)
          try {
            // Exact family query first: the server filters by owner, so a plan
            // buried under newer plans of other sessions is never missed.
            const exact = await collectPlanPages(target, { sessionIDs: [...ids] }, controller.signal, () => !disposed && started === reads)
            if (!exact) return false
            // M9-24: the server expands `sessionIDs` to the whole delegated
            // subtree itself, so its answer is authoritative. Re-filtering it
            // with the local session store dropped the plans of children the
            // store never loaded.
            let candidates = exact.items
            let truncated = exact.truncated
            let cursor = exact.cursor
            if (candidates.length === 0) {
              // Fallback for a server that cannot expand the family: scan the
              // workspace and keep what the local store can prove is ours.
              const scanned = await collectPlanPages(target, {}, controller.signal, () => !disposed && started === reads)
              if (!scanned) return false
              candidates = scanned.items.filter((item) => belongs(item.sessionID))
              truncated = scanned.truncated
              cursor = scanned.cursor
            }
            if (disposed || started !== reads) return false
            // A filter change invalidates the pages loaded earlier.
            if (moreState() && moreState()!.key !== key) setMoreState(undefined)
            if (truncated) {
              // M9-25: never present a cut-short list as the whole family.
              // M10-D-9: the merge is bounded — the list used to grow for as
              // long as the operator kept loading.
              // R-151: the bound must say what it dropped, not truncate silently.
              setPlans((previous) => {
                const merged = mergePlanListWithDropped([candidates, previous])
                setCappedState(merged.dropped)
                return merged.plans
              })
              setMoreState({ key, ids: [...ids], ...(cursor === undefined ? {} : { cursor }) })
            } else {
              setPlans(candidates)
              setCappedState(0)
              setMoreState(undefined)
            }
            // The operator's own choice outranks the default pick; a settled plan
            // must not hide one that is still running in the same family.
            const kept = pinned === undefined ? undefined : candidates.find((item) => item.planId === pinned)
            // M9-22: the selection is pinned once the operator has seen a plan,
            // so a background re-list cannot steal it. A pinned plan that has
            // settled still yields to a family plan that is running, otherwise
            // a new task would never surface on its own.
            const yields =
              kept !== undefined &&
              !planIsUnsettled(kept) &&
              candidates.some((item) => item.planId !== kept.planId && planIsUnsettled(item))
            const found = kept !== undefined && !yields ? kept : (candidates.find((item) => planIsUnsettled(item)) ?? candidates[0])
            if (!found) return false
            // A stale list response may neither overwrite the selected plan nor
            // take the watch over.
            if (!applyRead(found, started)) return false
            pinned = found.planId
            attach(found.planId)
            readOk()
            return true
          } catch (cause) {
            if (disposed || started !== reads) return false
            failRead(cause, () => void load())
            return false
          } finally {
            // M10-D-3: the skeleton only covers the first read of a scope. Any
            // settled list read ends it — including one a newer read superseded,
            // which must never leave the dock waiting forever.
            if (!disposed) setLoading(false)
          }
        }

        /** Continue the truncated list from the cursor the last page ended on. */
        const loadMore = async () => {
          if (loadingMore()) return
          const state = moreState()
          if (!state) return
          setLoadingMore(true)
          const started = ++reads
          try {
            const next = await collectPlanPages(
              target,
              { sessionIDs: state.ids },
              controller.signal,
              () => !disposed && started === reads,
              { startBefore: state.cursor },
            )
            if (!next || disposed || started !== reads) return
            setPlans((previous) => {
              const merged = mergePlanListWithDropped([previous, next.items])
              setCappedState(merged.dropped)
              return merged.plans
            })
            setMoreState(next.truncated ? { ...state, ...(next.cursor === undefined ? {} : { cursor: next.cursor }) } : undefined)
          } catch (cause) {
            if (disposed || started !== reads) return
            failRead(cause, () => void loadMore())
          } finally {
            if (!disposed) setLoadingMore(false)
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
          if (typeof document !== "undefined" && document.visibilityState === "hidden") return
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

        scope = { attach, refresh, load, loadMore }
        setLoading(true)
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
          setMoreState(undefined)
          setLoading(false)
          setLoadingMore(false)
          setSwitching(undefined)
          setNoticeState(undefined)
          setStreamError(false)
        })
        return undefined
      },
    ),
  )

  return {
    plan,
    plans,
    selectedId,
    select,
    busy,
    pending,
    error,
    retryable,
    retry,
    run,
    truncated,
    capped: cappedState,
    loadMore,
    loading,
    switching,
    notice,
    streamError,
  }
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

const statusKey: Record<AgentTaskStatus, TaskTextKey> = {
  queued: "task.status.queued",
  running: "task.status.running",
  succeeded: "task.status.succeeded",
  failed: "task.status.failed",
  cancelled: "task.status.cancelled",
}

const acceptanceKey: Record<AgentTaskPlan["acceptance"], TaskTextKey> = {
  pending: "task.acceptance.pending",
  accepted: "task.acceptance.accepted",
  rejected: "task.acceptance.rejected",
  partial: "task.acceptance.partial",
  cancelled: "task.acceptance.cancelled",
}

/** The interruption state the server derives, as an i18n key (same order as the context's `stepStateText`). */
const stepStateKey = (step: AgentTaskPlan["steps"][number]): TaskTextKey => {
  if (step.confirmationExpired === true) return "task.state.confirmationExpired"
  if (step.resumeBlocked || step.state === "awaiting_confirmation") return "task.state.awaitingConfirmation"
  if (step.state === "recovering") return "task.state.recovering"
  if (step.state === "queued_after_interruption") return "task.state.queuedAfterInterruption"
  return statusKey[step.status]
}

/** The refusal reason the server sends, as the key of the sentence the operator reads. */
const refusedKey = (reason: string | undefined): TaskTextKey => {
  if (reason === "route-unknown") return "task.dock.actionRefused.routeUnknown"
  if (reason === "stop-unconfirmed") return "task.dock.actionRefused.stopUnconfirmed"
  return "task.dock.actionRefused.unknown"
}

/**
 * DSH-style long-running task progress **above the composer**: a compact
 * summary row that expands into the plan card (the steps that need attention,
 * the primary action, sign-off) and the agent topology. It sits above the
 * input card with a gap, so it never competes with the titlebar or inflates
 * the composer.
 */
export function SessionTaskPlanDock(props: {
  sessionID?: string
  sessionIDs?: readonly string[]
  /** Ceiling on one operator action; a hung request must not lock the dock (M9-22). */
  actionTimeoutMs?: number
  /** Translator of the surrounding app; the dock falls back to the live provider, then to the source text. */
  t?: (key: string, params?: Record<string, string | number>) => string
}) {
  const t = useTaskText(props.t)
  const state = useSessionPlan(
    () => props.sessionID,
    () => props.sessionIDs ?? [],
    () => props.actionTimeoutMs ?? ACTION_TIMEOUT_MS,
  )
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
  /**
   * A plan executed entirely by the main session has a single `owner` topology
   * node whose step list repeats the plan card above. Only show the topology
   * when there is an actual executor beyond the owner (delegated session/agent).
   */
  const hasDelegation = createMemo(() => {
    const plan = state.plan()
    return plan ? buildAgentTopology(plan).some((node) => node.key !== "owner") : false
  })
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
    if (phase() === "pausing") return step ? t("task.dock.current.pausing", { title: step.spec.title }) : t("task.dock.current.pausing.empty")
    if (phase() === "resuming") return step ? t("task.dock.current.resuming", { title: step.spec.title }) : t("task.dock.current.resuming.empty")
    if (phase() === "cancelling") return step ? t("task.dock.current.cancelling", { title: step.spec.title }) : t("task.dock.current.cancelling.empty")
    if (plan.paused) return step ? t("task.dock.current.paused", { title: step.spec.title }) : t("task.dock.current.paused.empty")
    if (!step) {
      if (plan.counts.failed > 0) return t("task.dock.current.failedSteps")
      if (plan.acceptance === "pending") return t("task.dock.current.pending")
      return t(acceptanceKey[plan.acceptance])
    }
    if (stepNeedsConfirmation(step)) return t("task.dock.current.awaitingConfirmation", { title: step.spec.title })
    if (stepOrphaned(step)) return t("task.dock.current.orphaned", { title: step.spec.title })
    return t("task.dock.current.step", { state: t(stepStateKey(step)), title: step.spec.title })
  })
  /** A session the store really knows; `undefined` keeps the topology from faking a link. */
  const sessionTitle = (sessionID: string) => {
    const info = sync.session.get(sessionID)
    return info ? (info.title ?? sessionID) : undefined
  }
  /** M10-D-7 / R-102: everything only an operator can move, in one number. */
  const needsOperator = createMemo(() => {
    const plan = state.plan()
    if (!plan) return undefined
    const value = planNeedsOperator(plan)
    return value.count > 0 ? value : undefined
  })

  return (
    <Show when={state.plan() || state.error() || state.loading()}>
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
        {/* M10-D-3: the dock used to stay invisible until the first plan
            arrived, so a slow list read looked like a session without tasks. */}
        <Show when={!state.plan() && state.loading()}>
          <div
            data-session-task-dock-skeleton
            role="status"
            aria-live="polite"
            aria-busy="true"
            style={{ display: "flex", "align-items": "center", gap: "8px", "font-size": "12px", color: "var(--octo-text-secondary, #666)" }}
          >
            <span style={{ "font-size": "12px", "font-weight": 600, color: "var(--octo-text-primary, #191919)" }}>{t("task.dock.title")}</span>
            <span>{t("task.dock.loading")}</span>
            <div
              class="octo-task-dock-progress"
              style={{ width: "90px", height: "4px", "flex-shrink": 0, "border-radius": "999px", background: "var(--octo-border-divider, rgba(0,0,0,0.07))" }}
            />
          </div>
        </Show>
        <Show when={state.plan()}>
          {(plan) => (
            <>
              <div class="octo-task-dock-header" style={{ display: "flex", "align-items": "center", gap: "8px" }}>
                <button
                  type="button"
                  data-session-task-dock-toggle
                  aria-expanded={expanded()}
                  aria-controls="octo-task-dock-detail"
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
                  <span style={{ "font-size": "12px", "font-weight": 600, color: "var(--octo-text-primary, #191919)" }}>
                    {t("task.dock.title")}
                  </span>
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
                    <span style={{ ...chip, color: "var(--octo-warning, #b26a00)", background: "var(--octo-warning-a10, rgba(178,106,0,0.10))" }}>
                      {t("task.chip.pausing")}
                    </span>
                  </Show>
                  <Show when={phase() === "resuming"}>
                    <span style={{ ...chip, color: "var(--octo-brand, #0a59f7)", background: "var(--octo-brand-a8, rgba(10,89,247,0.08))" }}>
                      {t("task.chip.resuming")}
                    </span>
                  </Show>
                  <Show when={phase() === "cancelling"}>
                    <span style={{ ...chip, color: "var(--octo-danger, #d93025)", background: "var(--octo-danger-a10, rgba(217,48,37,0.10))" }}>
                      {t("task.chip.cancelling")}
                    </span>
                  </Show>
                  <Show when={blocked()}>
                    <span style={{ ...chip, color: "var(--octo-danger, #d93025)", background: "var(--octo-danger-a10, rgba(217,48,37,0.10))" }}>
                      {t("task.chip.blocked")}
                    </span>
                  </Show>
                  {/* M10-D-7: the card's chips only exist while it is expanded;
                      these three have to be readable in the collapsed dock too. */}
                  <Show when={plan().waiting}>
                    {(waiting) => (
                      <span
                        data-session-task-dock-waiting
                        title={`${waiting().reason} · ${new Date(waiting().retryAt).toLocaleString()}`}
                        style={{ ...chip, color: "var(--octo-warning, #b26a00)", background: "var(--octo-warning-a10, rgba(178,106,0,0.10))" }}
                      >
                        {t("task.chip.waiting", { reason: waiting().reason, time: new Date(waiting().retryAt).toLocaleTimeString() })}
                      </span>
                    )}
                  </Show>
                  <Show when={plan().autoContinue === "pending"}>
                    <span
                      data-session-task-dock-autocontinue
                      style={{ ...chip, color: "var(--octo-brand, #0a59f7)", background: "var(--octo-brand-a8, rgba(10,89,247,0.08))" }}
                    >
                      {t("task.chip.autoContinue.pending")}
                    </span>
                  </Show>
                  <Show when={needsOperator()}>
                    {(value) => (
                      <span
                        data-session-task-dock-needs-operator
                        title={value().needs.join(" · ")}
                        style={{ ...chip, color: "var(--octo-danger, #d93025)", background: "var(--octo-danger-a10, rgba(217,48,37,0.10))" }}
                      >
                        {t("task.dock.needsOperator", { count: value().count })}
                      </span>
                    )}
                  </Show>
                  <Show when={executed() !== progress().done}>
                    {/* Executed and verified are different facts; only verified moves the bar. */}
                    <span style={{ ...chip, color: "var(--octo-text-secondary, #666)", background: "var(--octo-surface-hover, rgba(0,0,0,0.05))" }}>
                      {t("task.dock.executed", { done: executed(), total: progress().total })}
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
                <Show when={state.switching()}>
                  <span
                    data-session-task-dock-switching
                    role="status"
                    aria-live="polite"
                    style={{ "font-size": "12px", color: "var(--octo-brand, #0a59f7)", "flex-shrink": 0 }}
                  >
                    {t("task.dock.switching")}
                  </span>
                </Show>
                <Show when={state.pending()}>
                  {(label) => (
                    <span role="status" aria-live="polite" style={{ "font-size": "12px", color: "var(--octo-brand, #0a59f7)", "flex-shrink": 0 }}>
                      {t(label())}
                    </span>
                  )}
                </Show>
                <button
                  type="button"
                  style={button}
                  onClick={() =>
                    state.run(async (client, planId, signal) => ({ ok: true, plan: await fetchPlan(client, planId, signal) }), "task.pending.refresh")
                  }
                >
                  {t("task.dock.refresh")}
                </button>
                <button
                  type="button"
                  aria-expanded={expanded()}
                  aria-controls="octo-task-dock-detail"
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
                  {expanded() ? t("task.dock.collapse") : t("task.dock.expand")}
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
                    aria-controls="octo-task-dock-plan-list"
                    style={button}
                    onClick={() => setSwitcher((value) => !value)}
                  >
                    {switcher() ? t("task.dock.switcher.collapse") : t("task.dock.switcher.expand", { count: state.plans().length })}
                  </button>
                  <Show when={switcher()}>
                    <div
                      id="octo-task-dock-plan-list"
                      style={{ display: "flex", "flex-direction": "column", gap: "4px", "margin-top": "4px" }}
                    >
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
                              {planIsUnsettled(item) ? t("task.dock.plan.running") : t("task.dock.plan.settled")}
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
                  role="status"
                  aria-live="polite"
                  style={{ "margin-top": "6px", "font-size": "12px", color: "var(--octo-warning, #b26a00)" }}
                >
                  {t("task.dock.unconfirmed", {
                    phase:
                      phase() === "cancelling"
                        ? t("task.chip.cancelling")
                        : phase() === "pausing"
                          ? t("task.chip.pausing")
                          : t("task.chip.resuming"),
                  })}
                </div>
              </Show>
              <Show when={blocked()}>
                {(value) => (
                  <div data-session-task-dock-blocked style={{ "margin-top": "6px", "font-size": "12px", color: "var(--octo-danger, #d93025)" }}>
                    {blockedText(value(), t)}
                  </div>
                )}
              </Show>
            </>
          )}
        </Show>

        <Show when={state.notice()}>
          {(value) => (
            /* M10-D-7: the server refused the action and said why. It is not a
               transport error, so it neither hides the plan nor offers a replay
               — the control that issued it stays clickable (M9-19). */
            <div
              data-session-task-dock-notice
              role="status"
              aria-live="polite"
              style={{ "margin-top": "6px", "font-size": "12px", color: "var(--octo-warning, #b26a00)" }}
            >
              {t(refusedKey(value().reason), { reason: value().reason ?? "" })}
            </div>
          )}
        </Show>

        <Show when={state.streamError()}>
          <div
            data-session-task-sse-error
            role="status"
            style={{ "font-size": "11px", color: "var(--octo-warning, #b26a00)" }}
          >
            {t("task.dock.streamUnavailable")}
          </div>
        </Show>
        <Show when={state.error()}>
          {(message) => (
            <div
              data-session-task-dock-error
              role="alert"
              style={{ "margin-top": "6px", display: "flex", "align-items": "center", gap: "8px", "font-size": "12px", color: "var(--octo-danger, #d93025)" }}
            >
              <span style={{ flex: 1, "min-width": 0 }}>{message()}</span>
              {/* M9-22: no replay for a plan the operator is no longer looking at. */}
              <Show when={state.retryable()}>
                <button type="button" data-session-task-dock-retry style={button} onClick={() => state.retry()}>
                  {t("task.dock.retry")}
                </button>
              </Show>
            </div>
          )}
        </Show>

        {/* M9-25: a list cut short by the page cap must never read as the whole family. */}
        <Show when={state.truncated()}>
          <div
            data-session-task-dock-truncated
            style={{ "margin-top": "6px", display: "flex", "align-items": "center", gap: "8px", "font-size": "12px", color: "var(--octo-warning, #b26a00)" }}
          >
            <span style={{ flex: 1, "min-width": 0 }}>{t("task.dock.truncated")}</span>
            <button type="button" data-session-task-dock-load-more style={button} onClick={() => state.loadMore()}>
              {t("task.dock.loadMore")}
            </button>
          </div>
        </Show>

        {/* R-151: plans dropped by the client-side list bound are never reachable by
            "load more" — say how many are hidden instead of truncating silently. */}
        <Show when={state.capped() > 0}>
          <div
            data-session-task-dock-capped
            style={{ "margin-top": "6px", display: "flex", "align-items": "center", gap: "8px", "font-size": "12px", color: "var(--octo-warning, #b26a00)" }}
          >
            <span style={{ flex: 1, "min-width": 0 }}>{t("task.dock.listCapped", { max: PLAN_LIST_MAX, dropped: state.capped() })}</span>
          </div>
        </Show>

        <Show when={expanded() && state.plan()}>
          {(plan) => (
            /* The card bounds and scrolls its own step list, so the actions under it stay reachable. */
            <div id="octo-task-dock-detail" style={{ "margin-top": "8px" }}>
              <TaskPlanCard
                plan={plan()}
                inline
                busy={state.busy()}
                pending={state.pending()}
                t={props.t}
                // M9-20: one key per operator intent. `run` replays this very
                // closure when a lost response is retried, so the retry reuses
                // the key instead of enqueuing a second prompt.
                onContinue={() => {
                  const key = crypto.randomUUID()
                  state.run((client, planId, signal) => continueAgentTask(client, planId, key, signal), "task.pending.continue")
                }}
                onCancel={() => state.run((client, planId, signal) => cancelAgentTask(client, planId, signal), "task.pending.cancel")}
                onPause={() => state.run((client, planId, signal) => pauseAgentTask(client, planId, signal), "task.pending.pause")}
                onForce={(stepId) =>
                  state.run((client, planId, signal) => forceAgentTaskStep(client, planId, stepId, signal), "task.pending.confirm")
                }
                onDispose={(stepId, input) =>
                  state.run((client, planId, signal) => disposeAgentTaskStep(client, planId, stepId, input, signal), "task.pending.dispose")
                }
                onApprove={(stepId, input) =>
                  // The server records the host's local operator identity and
                  // ignores the `approver` the wire format still requires.
                  state.run(
                    (client, planId, signal) =>
                      approveAgentTaskStep(client, planId, stepId, { ...input, approver: "operator" }, signal),
                    "task.pending.approve",
                  )
                }
              />
              <Show when={hasDelegation()}>
                <AgentTopology
                  plan={plan()}
                  t={props.t}
                  sessionTitle={sessionTitle}
                  onOpenSession={navigate ? (sessionID) => navigate(`/make/${sessionID}`) : undefined}
                />
              </Show>
            </div>
          )}
        </Show>
      </div>
    </Show>
  )
}
