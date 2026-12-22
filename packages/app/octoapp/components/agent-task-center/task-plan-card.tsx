import { For, Show, createEffect, createMemo, createSignal, on } from "solid-js"
import { createStore, produce } from "solid-js/store"
import {
  formatElapsed,
  latestMilestones,
  needsSignOff,
  planIsActive,
  planProgress,
  stepElapsed,
  stepNeedsConfirmation,
  stepOrphaned,
  type AgentTaskPlan,
  type AgentTaskStep,
} from "@/context/agent-task"
import type { RuntimePlan, RuntimeStep } from "./plan-runtime"
import { useTaskText, type TaskPendingKey, type TaskTextKey, type TaskTranslate } from "./text"
import { STEP_ROW_ESTIMATE, VIRTUAL_STEP_THRESHOLD, virtualStepRange } from "./virtual-steps"
import { openWorkbenchStep } from "./workbench-link"

/** The CSS ceiling of the step list; the viewport of a list that reports no height. */
const STEPS_VIEWPORT = 260

/**
 * A passed verification's short verdict stays inline (e.g. "构建通过");
 * anything longer is evidence noise for a row the operator is scanning.
 * The full detail is still in the row's tooltip.
 */
const INLINE_VERIFICATION_DETAIL_MAX = 40

const statusKey: Record<AgentTaskStep["status"], TaskTextKey> = {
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

const statusColor: Record<AgentTaskStep["status"], string> = {
  queued: "var(--octo-text-tertiary, #9a9a9a)",
  running: "var(--octo-brand, #0a59f7)",
  succeeded: "var(--octo-success, #1a9c5b)",
  failed: "var(--octo-danger, #d93025)",
  cancelled: "var(--octo-text-tertiary, #9a9a9a)",
}

const chip: Record<string, { color: string; background: string }> = {
  pending: { color: "var(--octo-brand, #0a59f7)", background: "var(--octo-brand-a8, rgba(10,89,247,0.08))" },
  accepted: { color: "var(--octo-success, #1a9c5b)", background: "var(--octo-success-a10, rgba(26,156,91,0.10))" },
  partial: { color: "var(--octo-warning, #b26a00)", background: "var(--octo-warning-a10, rgba(178,106,0,0.10))" },
  rejected: { color: "var(--octo-danger, #d93025)", background: "var(--octo-danger-a10, rgba(217,48,37,0.10))" },
  cancelled: { color: "var(--octo-text-secondary, #6b6b6b)", background: "var(--octo-surface-hover, rgba(0,0,0,0.06))" },
}

const smallButton: Record<string, string> = {
  padding: "3px 10px",
  "border-radius": "var(--octo-radius-md, 6px)",
  border: "1px solid var(--octo-border-default, rgba(0,0,0,0.12))",
  background: "var(--octo-surface-page, #fff)",
  color: "var(--octo-text-primary, #191919)",
  cursor: "pointer",
}

// Keep a complete object: spreading `smallButton` into an inline JSX style made
// Solid's template diff restore the white background while keeping white text,
// leaving an apparently empty primary button.
const primaryButton: Record<string, string> = {
  ...smallButton,
  background: "var(--octo-brand, #0a59f7)",
  color: "#fff",
  "border-color": "var(--octo-brand, #0a59f7)",
}

/**
 * Operator actions share one geometry, so swapping the pause/continue label
 * never moves "取消任务" and the two states of the control look like the same
 * button. Every variant carries the same keys: a style object that drops a key
 * leaves the previous value behind on the node.
 */
const actionButton: Record<string, string> = {
  ...smallButton,
  "min-width": "76px",
  height: "26px",
  "box-sizing": "border-box",
  "font-size": "12px",
  "text-align": "center",
  color: "var(--octo-text-primary, #191919)",
  "border-color": "var(--octo-border-default, rgba(0,0,0,0.12))",
}

const primaryActionButton: Record<string, string> = {
  ...actionButton,
  background: "var(--octo-brand, #0a59f7)",
  color: "#fff",
  "border-color": "var(--octo-brand, #0a59f7)",
}

/** Greyed out instead of only `disabled`: a button that looks live but does nothing reads as a broken click. */
const disabledActionButton: Record<string, string> = {
  ...actionButton,
  background: "var(--octo-surface-hover, #f5f5f5)",
  color: "var(--octo-text-tertiary, #b3b3b3)",
  "border-color": "var(--octo-border-divider, rgba(0,0,0,0.08))",
  cursor: "not-allowed",
}

const disabledPrimaryActionButton: Record<string, string> = {
  ...disabledActionButton,
  background: "var(--octo-surface-hover, #ececec)",
  color: "var(--octo-text-tertiary, #b3b3b3)",
  "border-color": "var(--octo-border-divider, rgba(0,0,0,0.08))",
}

const ellipsis = {
  overflow: "hidden",
  "text-overflow": "ellipsis",
  "white-space": "nowrap",
} as const

/**
 * M10-D-4: below 400px the fixed geometries (button `min-width`, the 160px
 * disposition/sign-off inputs, the step rows) squeeze the card past the
 * viewport. CSS only — no resize listener, no layout thrash.
 */
const NARROW_STYLE = `
@media (max-width: 400px) {
  [data-component="agent-task-card"] button { min-width: 0; }
  [data-component="agent-task-card"] [data-agent-task-disposition-detail],
  [data-component="agent-task-card"] [data-agent-task-approve-detail] { min-width: 0; width: 100%; box-sizing: border-box; }
  [data-component="agent-task-card"] [data-agent-task-step] > div:first-child { flex-wrap: wrap; row-gap: 2px; }
  [data-component="agent-task-card"] [data-agent-task-steps] { max-height: 220px; }
}
`

/**
 * Why the plan cannot continue on its own (M8-07). `route-unknown` is the
 * only reason the server records today: the session never recorded the route
 * it runs on, so nothing may fall back to a default model.
 */
export function blockedText(blocked: { reason: string; at: number }, t: TaskTranslate) {
  if (blocked.reason === "route-unknown") return t("task.card.blocked.routeUnknown")
  return t("task.card.blocked.manual", { reason: blocked.reason })
}

export function TaskPlanCard(props: {
  plan: AgentTaskPlan
  busy?: boolean
  /**
   * What the in-flight operator action is, as an i18n key: a transition is not
   * a state change yet. The card's state machine compares keys, never rendered
   * text, so an English UI behaves exactly like a Chinese one.
   */
  pending?: TaskPendingKey
  /** Translator of the surrounding app; the card falls back to the live provider, then to the source text. */
  t?: (key: string, params?: Record<string, string | number>) => string
  compact?: boolean
  /** Nested inside the composer dock: the dock's summary row carries the status and refresh. */
  inline?: boolean
  error?: string
  onRefresh?: () => void
  onContinue?: () => void
  onCancel?: () => void
  onPause?: () => void
  onForce?: (stepId: string) => void
  /**
   * The operator's decision on a step that failed with an unknown external
   * effect (M8-05 / M9-18). `force` is rejected for those steps by the server.
   */
  onDispose?: (stepId: string, input: { action: "completed" | "terminated" | "retry"; detail?: string }) => void
  /**
   * Manual sign-off. The server records the host's local operator identity and
   * ignores any approver the client sends, so the card never asks for one.
   */
  onApprove?: (stepId: string, input: { detail?: string; evidence?: string; passed?: boolean; attempts?: number }) => void
}) {
  const progress = createMemo(() => planProgress(props.plan))
  const t = useTaskText(props.t)
  const elapsedKey = {
    second: "task.elapsed.second",
    minute: "task.elapsed.minute",
    hour: "task.elapsed.hour",
  } as const
  const elapsedText = (ms: number) => {
    const parts = formatElapsed(ms)
    return t("task.step.elapsed", { elapsed: t(elapsedKey[parts.unit], { value: parts.value }) })
  }
  const active = createMemo(() => planIsActive(props.plan))
  /**
   * Lifecycle phase reported by the server. `pausing`/`resuming` mean the
   * operator asked for a change whose stop could not be confirmed: nothing may
   * be requeued or re-claimed until it settles, so continue stays disabled.
   */
  const phase = createMemo(() => (props.plan as RuntimePlan).phase)
  /** `cancelling` is the same unconfirmed stop for a cancel (M8-04): not final. */
  const transitioning = createMemo(() => phase() === "pausing" || phase() === "resuming" || phase() === "cancelling")
  const cancelling = createMemo(() => phase() === "cancelling")
  /**
   * M9-08: `TaskPlan.cancel` leaves `paused: true` behind, so the raw flag
   * would offer 「继续执行」 on a cancelled plan. The phase is the truth; the
   * flag is only a fallback for a server that sends no phase at all.
   */
  const paused = createMemo(() => {
    const value = phase()
    if (value === undefined) return props.plan.paused === true
    return value === "paused" || value === "pausing"
  })
  /**
   * A cancelled plan can be neither continued nor cancelled again. An
   * unconfirmed stop (`cancelling`) is not a final state yet, whatever
   * acceptance the server already reports: it keeps its retry entry (M9-19).
   */
  const cancelled = createMemo(() => {
    if (transitioning()) return false
    return phase() === "cancelled" || props.plan.acceptance === "cancelled"
  })
  /** The plan cannot continue on its own and needs the user (M8-07). */
  const blocked = createMemo(() => (props.plan as RuntimePlan).blocked)
  /** Steps whose executor finished, whether or not the verdict is in. */
  const executed = createMemo(() => props.plan.steps.filter((step) => step.status === "succeeded").length)
  const milestones = createMemo(() => latestMilestones(props.plan))
  const [approveStep, setApproveStep] = createSignal<string>()
  const [detail, setDetail] = createSignal("")
  /** M10-D-2: the sign-off form takes focus when it opens and hands it back to its opener. */
  let signOffOrigin: HTMLElement | undefined
  let approveInput: HTMLInputElement | undefined
  /** M10-D-2: the same hand-off for the retry confirmation, which is a destructive second step. */
  let retryOrigin: HTMLElement | undefined
  let retryConfirm: HTMLButtonElement | undefined
  /**
   * M9-18: one decision per step, ever. `sent` stays set until the plan
   * snapshot shows the step out of `awaiting_disposition` (or the action
   * failed and the dock's error bar offers the replay), so a double click or a
   * lost response can never dispose the same step twice.
   */
  const [dispose, setDispose] = createStore<{ detail: Record<string, string>; armed?: string; sent: Record<string, string> }>({
    detail: {},
    sent: {},
  })

  /**
   * M10-D-9: a plan with hundreds of steps mounts only the rows inside the
   * scroll viewport. `heights` holds the measured height of every row that has
   * been on screen; the rest keeps the estimate, so the spacers stay close to
   * the real scroll height.
   */
  let stepsRef: HTMLDivElement | undefined
  const [scrollTop, setScrollTop] = createSignal(0)
  const [viewport, setViewport] = createSignal(STEPS_VIEWPORT)
  const [heights, setHeights] = createStore<Record<string, number>>({})
  const virtual = createMemo(() => props.plan.steps.length > VIRTUAL_STEP_THRESHOLD)
  const range = createMemo(() =>
    virtualStepRange({
      heights: props.plan.steps.map((step) => heights[step.stepId] ?? STEP_ROW_ESTIMATE),
      scrollTop: scrollTop(),
      viewport: viewport(),
    }),
  )
  const visibleSteps = createMemo(() => (virtual() ? props.plan.steps.slice(range().start, range().end) : props.plan.steps))
  /** A plan switch starts a new list: the old scroll position says nothing about it. */
  createEffect(
    on(
      () => props.plan.planId,
      () => {
        setScrollTop(0)
        if (stepsRef) stepsRef.scrollTop = 0
      },
    ),
  )

  /** M9-21: the card is reused under a non-keyed <Show>; a plan switch must not carry the form over. */
  createEffect(
    on(
      () => props.plan.planId,
      () => {
        setApproveStep(undefined)
        setDetail("")
        setDispose(produce((state) => {
          state.detail = {}
          state.sent = {}
          state.armed = undefined
        }))
      },
    ),
  )

  /** A step that left the disposition state takes its panel state with it. */
  createEffect(() => {
    const open = new Set(
      props.plan.steps.filter((step) => (step as RuntimeStep).state === "awaiting_disposition").map((step) => step.stepId),
    )
    for (const stepId of Object.keys(dispose.sent)) {
      if (open.has(stepId)) continue
      setDispose(
        produce((state) => {
          delete state.sent[stepId]
          delete state.detail[stepId]
          if (state.armed === stepId) state.armed = undefined
        }),
      )
    }
  })

  /** A failed action is reported by the dock: the operator may decide again. */
  createEffect(
    on(
      () => props.error,
      (message) => {
        if (!message) return
        setDispose(produce((state) => (state.sent = {})))
      },
    ),
  )

  /** The sign-off form closes itself once the verdict it submitted is on the snapshot. */
  createEffect(() => {
    const stepId = approveStep()
    if (!stepId) return
    const step = props.plan.steps.find((item) => item.stepId === stepId)
    if (!step || !needsSignOff(step)) setApproveStep(undefined)
  })

  /** M10-D-2: opening the form moves focus into it; closing it returns focus to the opener. */
  createEffect(
    on(approveStep, (stepId, previous) => {
      if (stepId) {
        queueMicrotask(() => approveInput?.focus())
        return
      }
      if (previous && signOffOrigin?.isConnected) signOffOrigin.focus()
    }),
  )

  /** M10-D-2: the retry confirmation is a second, destructive step — focus follows it. */
  createEffect(
    on(
      () => dispose.armed,
      (armed, previous) => {
        if (armed) {
          queueMicrotask(() => retryConfirm?.focus())
          return
        }
        if (previous && retryOrigin?.isConnected) retryOrigin.focus()
      },
    ),
  )

  const submitApproval = (passed: boolean) => {
    const stepId = approveStep()
    if (!stepId) return
    // M9-21: a stale form must never post plan A's step id to plan B.
    const step = props.plan.steps.find((candidate) => candidate.stepId === stepId)
    if (step === undefined) {
      setApproveStep(undefined)
      return
    }
    // The server rejects a passing verdict without a detail or an evidence
    // reference: the card asks for it before the click.
    if (passed && !detail().trim()) return
    props.onApprove?.(stepId, {
      ...(detail().trim() ? { detail: detail().trim() } : {}),
      passed,
      // M12.1-0-3: the sign-off names the attempt the operator saw.
      attempts: step.attempts,
    })
  }

  const sendDisposition = (stepId: string, action: "completed" | "terminated" | "retry") => {
    if (props.busy || dispose.sent[stepId] !== undefined) return
    const text = (dispose.detail[stepId] ?? "").trim()
    if (action === "completed" && !text) return
    setDispose("sent", stepId, action)
    setDispose("armed", undefined)
    props.onDispose?.(stepId, { action, ...(text ? { detail: text } : {}) })
  }

  /** Queued steps that can still run; dead branches are counted separately so "等待" never hides them. */
  const runnable = createMemo(() => props.plan.steps.filter((step) => step.status === "queued" && !step.blocked).length)
  const dead = createMemo(() => props.plan.steps.filter((step) => step.status === "queued" && step.blocked).length)

  /** A side-effect step waiting for confirmation gates the plan: it becomes the primary action. */
  const confirmSteps = createMemo(() => props.plan.steps.filter((step) => stepNeedsConfirmation(step)))
  const confirmStep = createMemo(() => confirmSteps()[0])
  const canPause = createMemo(
    () =>
      Boolean(props.onPause) &&
      !cancelled() &&
      !cancelling() &&
      phase() !== "resuming" &&
      !paused() &&
      props.plan.counts.running > 0,
  )
  const canCancel = createMemo(
    () => Boolean(props.onCancel) && !cancelled() && (active() || paused() || cancelling()),
  )
  /**
   * Pause and continue are one control seen from two states: while steps are
   * running the button pauses, otherwise it continues (a paused plan resumes,
   * a plan with nothing in flight gets the session to claim its queued steps).
   */
  const canResume = createMemo(
    () =>
      Boolean(props.onContinue) &&
      !cancelled() &&
      !cancelling() &&
      phase() !== "pausing" &&
      !canPause() &&
      (paused() || active()),
  )
  /** A pause/continue request in flight: its own click already decided the control is spent. */
  const togglePending = createMemo(() => props.pending === "task.pending.continue" || props.pending === "task.pending.pause")
  /**
   * M9-19: a transitional phase is an unconfirmed stop, and the server only
   * resolves it when the same operation is issued again. The control therefore
   * stays clickable and re-issues exactly the operation that produced the
   * phase (`pausing` → pause, `resuming` → continue); only `busy` disables it.
   */
  const toggleDisabled = createMemo(
    () =>
      props.busy === true ||
      togglePending() ||
      (phase() !== "pausing" && phase() !== "resuming" && !canPause() && !canResume()),
  )
  /**
   * The label answers the click itself: `pending` is set before the request
   * leaves, while the plan snapshot behind it only changes once the server has
   * confirmed the real stop/resume. Waiting for that snapshot is what made a
   * click look like nothing happened.
   */
  const toggleLabel = createMemo(() => {
    if (props.pending === "task.pending.continue") return t("task.action.continuing")
    if (props.pending === "task.pending.pause") return t("task.action.pausing")
    if (phase() === "pausing") return t("task.action.pausing")
    if (phase() === "resuming") return t("task.action.resuming")
    return canPause() ? t("task.action.pause") : t("task.action.resume")
  })

  /** A cancel whose stop is unconfirmed is not a finished plan: the control reports the wait. */
  const cancelDisabled = createMemo(() => props.busy === true)
  const cancelLabel = createMemo(() => {
    if (props.pending === "task.pending.cancel" || cancelling()) return t("task.action.cancelling")
    return t("task.action.cancel")
  })

  /** The operation the control re-issues: the phase decides before the snapshot does. */
  const toggleAction = createMemo(() => {
    if (phase() === "pausing") return props.onPause
    if (phase() === "resuming") return props.onContinue
    return canPause() ? props.onPause : props.onContinue
  })

  const chipStyle = { "font-size": "12px", padding: "1px 8px", "border-radius": "999px" } as const

  /** Pausing is an operator state on top of the plan's own outcome, so both stay visible. */
  const statusChips = () => (
    // M10-D-2: every chip is a state change the operator did not trigger
    // themselves (server phase, acceptance, auto-continue) — announced politely.
    <span role="status" aria-live="polite" style={{ display: "contents" }}>
      {/* The click is the first fact the operator has: the chip follows it, not the snapshot that arrives later. */}
      <Show when={phase() === "pausing" || props.pending === "task.pending.pause"}>
        <span style={{ ...chipStyle, color: "var(--octo-warning, #b26a00)", background: "var(--octo-warning-a10, rgba(178,106,0,0.10))" }}>
          {t("task.chip.pausing")}
        </span>
      </Show>
      <Show when={phase() === "resuming" || props.pending === "task.pending.continue"}>
        <span style={{ ...chipStyle, color: "var(--octo-brand, #0a59f7)", background: "var(--octo-brand-a8, rgba(10,89,247,0.08))" }}>
          {t("task.chip.resuming")}
        </span>
      </Show>
      <Show when={cancelling() || props.pending === "task.pending.cancel"}>
        <span style={{ ...chipStyle, color: "var(--octo-danger, #d93025)", background: "var(--octo-danger-a10, rgba(217,48,37,0.10))" }}>
          {t("task.chip.cancelling")}
        </span>
      </Show>
      <Show when={paused() && !transitioning()}>
        <span style={{ ...chipStyle, color: "var(--octo-warning, #b26a00)", background: "var(--octo-warning-a10, rgba(178,106,0,0.10))" }}>
          {t("task.chip.paused")}
        </span>
      </Show>
      <Show when={blocked()}>
        <span style={{ ...chipStyle, color: "var(--octo-danger, #d93025)", background: "var(--octo-danger-a10, rgba(217,48,37,0.10))" }}>
          {t("task.chip.blocked")}
        </span>
      </Show>
      {/* An unconfirmed stop is not a final outcome: it must not read as "已验收" / "已取消". */}
      <Show when={!transitioning() || (props.plan.acceptance !== "accepted" && props.plan.acceptance !== "cancelled")}>
        <span style={{ ...chipStyle, ...(chip[props.plan.acceptance] ?? chip.pending) }}>
          {t(acceptanceKey[props.plan.acceptance])}
        </span>
      </Show>
      <Show when={props.plan.autoContinue === "submitted"}>
        <span style={{ ...chipStyle, color: "var(--octo-brand, #0a59f7)", background: "var(--octo-brand-a8, rgba(10,89,247,0.08))" }}>
          {t("task.chip.autoContinue.submitted")}
        </span>
      </Show>
      {/* M9-23: a restart asked the session to continue and the server has not confirmed it yet. */}
      <Show when={props.plan.autoContinue === "pending"}>
        <span style={{ ...chipStyle, color: "var(--octo-brand, #0a59f7)", background: "var(--octo-brand-a8, rgba(10,89,247,0.08))" }}>
          {t("task.chip.autoContinue.pending")}
        </span>
      </Show>
      {/* M9-23: a transient provider condition (rate limit, network) with its own retry time. */}
      <Show when={props.plan.waiting}>
        {(waiting) => (
          <span
            data-agent-task-waiting
            title={`${waiting().reason} · ${new Date(waiting().retryAt).toLocaleString()}`}
            style={{ ...chipStyle, color: "var(--octo-warning, #b26a00)", background: "var(--octo-warning-a10, rgba(178,106,0,0.10))" }}
          >
            {t("task.chip.waiting", { reason: waiting().reason, time: new Date(waiting().retryAt).toLocaleTimeString() })}
          </span>
        )}
      </Show>
    </span>
  )

  return (
    <div
      data-component="agent-task-card"
      style={{
        margin: props.inline ? "0" : "0 12px",
        border: props.inline ? "none" : "1px solid var(--octo-border-divider, rgba(0,0,0,0.10))",
        "border-radius": props.inline ? "0" : "var(--octo-radius-md, 12px)",
        background: "var(--octo-surface-page, #fff)",
        padding: props.inline ? "0" : "12px 14px",
        display: "flex",
        "flex-direction": "column",
        gap: props.inline ? "6px" : "8px",
      }}
    >
      <style>{NARROW_STYLE}</style>
      <Show when={!props.inline}>
        <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
          <span style={{ "font-size": "14px", "font-weight": 600, color: "var(--octo-text-primary, #191919)", ...ellipsis }}>
            {props.plan.title ?? t("task.card.title")}
          </span>
          {statusChips()}
          <span style={{ "font-size": "12px", color: "var(--octo-text-secondary, #777)" }}>
            {progress().done}/{progress().total} · {progress().percent}%
          </span>
          <div style={{ flex: 1 }} />
          <Show when={props.onRefresh}>
            {/* M9-22: an in-flight action must never lock the operator out of a refresh. */}
            <button type="button" style={smallButton} onClick={() => props.onRefresh?.()}>
              {t("task.card.refresh")}
            </button>
          </Show>
        </div>

        <div style={{ height: "4px", "border-radius": "999px", background: "var(--octo-border-divider, rgba(0,0,0,0.07))", overflow: "hidden" }}>
          <div style={{ width: `${progress().percent}%`, height: "100%", background: "var(--octo-brand, #0a59f7)" }} />
        </div>

        <div style={{ display: "flex", gap: "10px", "font-size": "12px", color: "var(--octo-text-secondary, #666)", "flex-wrap": "wrap" }}>
          <span>
            {t("task.card.counts.succeeded")} {props.plan.counts.succeeded}
          </span>
          <Show when={executed() !== progress().done}>
            {/* Executed is not verified: an unverified success must not read as progress. */}
            <span>
              {t("task.card.counts.executed")} {executed()}
            </span>
            <span>
              {t("task.card.counts.verified")} {progress().done}
            </span>
          </Show>
          <span>
            {t("task.card.counts.running")} {props.plan.counts.running}
          </span>
          <span>
            {t("task.card.counts.queued")} {runnable()}
          </span>
          <Show when={dead() > 0}>
            <span style={{ color: "var(--octo-danger, #d93025)" }}>
              {t("task.card.counts.blocked")} {dead()}
            </span>
          </Show>
          <span>
            {t("task.card.counts.failed")} {props.plan.counts.failed}
          </span>
          <span>
            {t("task.card.counts.cancelled")} {props.plan.counts.cancelled}
          </span>
        </div>
      </Show>

      <Show when={blocked()}>
        {(value) => (
          <div data-agent-task-blocked style={{ "font-size": "12px", color: "var(--octo-danger, #d93025)" }}>
            {blockedText(value(), t)}
          </div>
        )}
      </Show>

      {/* Every step stays in plan order inside one bounded scroll area: there is
          no expand/collapse toggle, and the operator actions below the list
          never scroll out of reach. */}
      <div
        data-agent-task-steps
        ref={(element) => {
          stepsRef = element
          // A detached/zero-height box (a test DOM) falls back to the CSS ceiling.
          setViewport(element.clientHeight || STEPS_VIEWPORT)
        }}
        onScroll={(event) => {
          setScrollTop(event.currentTarget.scrollTop)
          setViewport(event.currentTarget.clientHeight || STEPS_VIEWPORT)
        }}
        style={{ display: "flex", "flex-direction": "column", gap: "2px", "max-height": "260px", "overflow-y": "auto" }}
      >
        <Show when={virtual()}>
          <div data-agent-task-steps-pad-top style={{ height: `${range().padTop}px`, "flex-shrink": 0 }} />
        </Show>
        <For each={visibleSteps()}>
          {(step) => {
            const verification = () => {
              const value = step.verification
              if (!value) return ""
              // The evidence id is an internal handle: it stays in the tooltip.
              // A passed step only keeps a short verdict inline; long shell/evidence
              // output lives in the tooltip. A failed verdict keeps its reason visible.
              const detail = value.passed
                ? value.detail && value.detail.length <= INLINE_VERIFICATION_DETAIL_MAX
                  ? value.detail
                  : ""
                : (value.detail ?? "")
              return [
                value.passed ? t("task.step.verification.passed") : t("task.step.verification.failed"),
                detail,
                value.approver ? t("task.step.verification.approver", { approver: value.approver }) : "",
              ]
                .filter(Boolean)
                .join(" · ")
            }
            const verificationTitle = () => {
              const value = step.verification
              if (!value) return ""
              return [
                verification(),
                value.passed && value.detail && value.detail.length > INLINE_VERIFICATION_DETAIL_MAX ? value.detail : "",
                value.evidenceId ? t("task.step.verification.evidence", { evidenceId: value.evidenceId }) : "",
              ]
                .filter(Boolean)
                .join(" · ")
            }
            /** Diagnostics about a live executor only mean something while the step can still run. */
            const unsettled = step.status === "queued" || step.status === "running"
            const workerAgent = () => (step as RuntimeStep).workerAgent
            return (
              <div
                data-agent-task-step={step.stepId}
                ref={(element) => {
                  // M10-D-9: the estimate is replaced by the real height as
                  // soon as the row has been on screen once.
                  queueMicrotask(() => {
                    const measured = element.offsetHeight
                    if (measured > 0 && Math.abs((heights[step.stepId] ?? 0) - measured) > 1) setHeights(step.stepId, measured)
                  })
                }}
                style={{ display: "flex", "flex-direction": "column", gap: "2px", padding: "3px 0" }}
              >
                <div style={{ display: "flex", "align-items": "center", gap: "8px", "font-size": "13px", color: "var(--octo-text-primary, #191919)" }}>
                  <span
                    aria-hidden="true"
                    style={{
                      width: "7px",
                      height: "7px",
                      "border-radius": "50%",
                      "flex-shrink": 0,
                      background: statusColor[step.status],
                    }}
                  />
                  <span
                    style={{ flex: 1, "min-width": 0, ...ellipsis }}
                    title={[step.spec.title, workerAgent() ? t("task.step.workerAgent", { agent: workerAgent()! }) : ""]
                      .filter(Boolean)
                      .join(" · ")}
                  >
                    {step.spec.title}
                  </span>
                  <span style={{ "font-size": "12px", color: statusColor[step.status], "flex-shrink": 0 }}>
                    {t(statusKey[step.status])}
                  </span>
                  <button
                    type="button"
                    data-agent-task-step-dag={step.stepId}
                    aria-label={t("task.step.openDag")}
                    title={t("task.step.openDag")}
                    onClick={(event) => {
                      event.stopPropagation()
                      openWorkbenchStep(props.plan.planId, step.stepId)
                    }}
                    style={{ "font-size": "10px", cursor: "pointer", "flex-shrink": 0 }}
                  >
                    DAG
                  </button>
                  <Show when={step.attempts > 1}>
                    <span style={{ "font-size": "12px", color: "var(--octo-text-tertiary, #999)", "flex-shrink": 0 }}>
                      {t("task.step.attempt", { count: step.attempts })}
                    </span>
                  </Show>
                  {/* How long this attempt has been running: a live step and a hung one look the same otherwise. */}
                  <Show when={stepElapsed(step)}>
                    {(elapsed) => (
                      <span style={{ "font-size": "11px", color: "var(--octo-text-tertiary, #999)", "flex-shrink": 0 }}>
                        {elapsedText(elapsed())}
                      </span>
                    )}
                  </Show>
                  <Show when={unsettled}>
                    <Show when={stepOrphaned(step)}>
                      <span style={{ "font-size": "11px", color: "var(--octo-danger, #d93025)", "flex-shrink": 0 }}>{t("task.step.orphaned")}</span>
                    </Show>
                    <Show when={(step as RuntimeStep).executorAlive === false}>
                      <span style={{ "font-size": "11px", color: "var(--octo-danger, #d93025)", "flex-shrink": 0 }}>{t("task.step.executorExited")}</span>
                    </Show>
                    <Show when={(step as RuntimeStep).leaseExpiresAt !== undefined && (step as RuntimeStep).leaseExpiresAt! <= Date.now()}>
                      <span style={{ "font-size": "11px", color: "var(--octo-danger, #d93025)", "flex-shrink": 0 }}>{t("task.step.leaseExpired")}</span>
                    </Show>
                  </Show>
                  {/* A side-effect step that failed with an unknown external effect waits for an operator (M8-05). */}
                  <Show when={(step as RuntimeStep).state === "awaiting_disposition"}>
                    <span style={{ "font-size": "11px", color: "var(--octo-warning, #b26a00)", "flex-shrink": 0 }}>{t("task.step.awaitingDisposition")}</span>
                  </Show>
                  {/* Only meaningful while it gates the step; otherwise it is noise. */}
                  <Show when={stepNeedsConfirmation(step) && step.spec.sideEffect}>
                    <span style={{ "font-size": "11px", color: "var(--octo-warning, #b26a00)", "flex-shrink": 0 }}>{t("task.step.sideEffect")}</span>
                  </Show>
                  <Show when={step.blocked}>
                    <span style={{ "font-size": "11px", color: "var(--octo-danger, #d93025)", "flex-shrink": 0 }}>{t("task.step.dependencyUnmet")}</span>
                  </Show>
                  <Show when={stepNeedsConfirmation(step)}>
                    <span style={{ "font-size": "11px", color: "var(--octo-danger, #d93025)", "flex-shrink": 0 }}>
                      {step.confirmationExpired === true ? t("task.step.confirmationExpired") : t("task.step.awaitingConfirmation")}
                    </span>
                    {/* The single gated step is handled by the primary action below. */}
                    <Show when={props.onForce && confirmSteps().length > 1}>
                      <button
                        type="button"
                        style={smallButton}
                        disabled={props.busy}
                        onClick={() => props.onForce?.(step.stepId)}
                      >
                        {t("task.step.force")}
                      </button>
                    </Show>
                  </Show>
                  <Show when={needsSignOff(step) && props.onApprove}>
                    <button
                      type="button"
                      data-agent-task-signoff={step.stepId}
                      style={smallButton}
                      disabled={props.busy}
                      onClick={(event) => {
                        // M10-D-2: the form that opens takes focus, and closing it hands focus back here.
                        signOffOrigin = event.currentTarget
                        setApproveStep(step.stepId)
                      }}
                    >
                      {t("task.step.signOff")}
                    </button>
                  </Show>
                </div>
                {/* A broken step names its executor so the operator knows who to inspect.
                    A healthy running step already reads as "运行中 · 已运行 X", so the
                    internal agent name stays in the title tooltip instead of adding noise. */}
                <Show when={step.status === "failed" && workerAgent()}>
                  {(agent) => (
                    <div style={{ "margin-left": "15px", "font-size": "11px", color: "var(--octo-text-secondary, #777)" }}>
                      {t("task.step.workerAgent", { agent: agent() })}
                    </div>
                  )}
                </Show>
                <Show when={verification()}>
                  <div
                    data-agent-task-verification={step.stepId}
                    title={verificationTitle()}
                    style={{
                      "margin-left": "15px",
                      "font-size": "11px",
                      color: "var(--octo-text-secondary, #777)",
                      "line-height": "1.4",
                      display: "-webkit-box",
                      "-webkit-line-clamp": 2,
                      "-webkit-box-orient": "vertical",
                      overflow: "hidden",
                    }}
                  >
                    {verification()}
                  </div>
                </Show>
                <Show when={step.lastError}>
                  <div
                    title={step.lastError}
                    style={{
                      "margin-left": "15px",
                      "font-size": "11px",
                      color: "var(--octo-danger, #d93025)",
                      display: "-webkit-box",
                      "-webkit-line-clamp": 2,
                      "-webkit-box-orient": "vertical",
                      overflow: "hidden",
                    }}
                  >
                    {step.lastError}
                  </div>
                </Show>
                {/* Why the step may not run again on its own (M7-1 / M7-4). */}
                <Show when={stepNeedsConfirmation(step) && step.spec.sideEffect}>
                  <div style={{ "margin-left": "15px", "font-size": "11px", color: "var(--octo-warning, #b26a00)", "line-height": "1.4" }}>
                    {step.confirmationExpired === true
                      ? t("task.step.sideEffectNote.expired")
                      : step.effectOutcome === "not-started"
                        ? t("task.step.sideEffectNote.notStarted")
                        : t("task.step.sideEffectNote.unknown")}
                  </div>
                </Show>
                {/* M9-18: a step that failed with an unknown external effect is
                    not "waiting for a confirmation" — force is rejected for it.
                    The operator decides what happened to the side effect. */}
                <Show when={(step as RuntimeStep).state === "awaiting_disposition" && props.onDispose}>
                  <div
                    data-agent-task-disposition={step.stepId}
                    // M10-D-3: the panel the operator just clicked says so while
                    // the decision is on its way, instead of only the card footer.
                    aria-busy={props.pending === "task.pending.dispose"}
                    style={{
                      "margin-left": "15px",
                      display: "flex",
                      "flex-direction": "column",
                      gap: "4px",
                      padding: "6px 8px",
                      border: "1px solid var(--octo-warning-a10, rgba(178,106,0,0.10))",
                      "border-radius": "var(--octo-radius-md, 6px)",
                      background: "var(--octo-surface-hover, rgba(0,0,0,0.03))",
                      "font-size": "11px",
                      color: "var(--octo-text-secondary, #666)",
                    }}
                  >
                    <div style={{ color: "var(--octo-warning, #b26a00)", "line-height": "1.4" }}>
                      {t("task.disposition.title", { title: step.spec.title })}
                    </div>
                    <Show when={step.lastError}>
                      <div style={{ color: "var(--octo-danger, #d93025)", "line-height": "1.4" }}>{step.lastError}</div>
                    </Show>
                    {/* M10-D-2: a placeholder is not a label; the input is named for assistive tech. */}
                    <label
                      for={`octo-disposition-detail-${step.stepId}`}
                      style={{ "font-size": "11px", color: "var(--octo-text-secondary, #666)" }}
                    >
                      {t("task.disposition.detail.label")}
                    </label>
                    <input
                      id={`octo-disposition-detail-${step.stepId}`}
                      data-agent-task-disposition-detail
                      aria-label={t("task.disposition.detail.label")}
                      value={dispose.detail[step.stepId] ?? ""}
                      placeholder={t("task.disposition.detail.placeholder")}
                      onInput={(event) => setDispose("detail", step.stepId, event.currentTarget.value)}
                      style={{ ...smallButton, cursor: "text", "min-width": "160px" }}
                    />
                    <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap" }}>
                      <button
                        type="button"
                        data-agent-task-disposition-action="completed"
                        style={smallButton}
                        disabled={
                          props.busy === true ||
                          dispose.sent[step.stepId] !== undefined ||
                          (dispose.detail[step.stepId] ?? "").trim().length === 0
                        }
                        onClick={() => sendDisposition(step.stepId, "completed")}
                      >
                        {t("task.disposition.action.completed")}
                      </button>
                      <button
                        type="button"
                        data-agent-task-disposition-action="terminated"
                        style={smallButton}
                        disabled={props.busy === true || dispose.sent[step.stepId] !== undefined}
                        onClick={() => sendDisposition(step.stepId, "terminated")}
                      >
                        {t("task.disposition.action.terminated")}
                      </button>
                      <button
                        type="button"
                        data-agent-task-disposition-action="retry"
                        style={smallButton}
                        disabled={props.busy === true || dispose.sent[step.stepId] !== undefined}
                        onClick={(event) => {
                          retryOrigin = event.currentTarget
                          setDispose("armed", step.stepId)
                        }}
                      >
                        {t("task.disposition.action.retry")}
                      </button>
                    </div>
                    {/* A retry runs the external operation again: it may happen twice. */}
                    <Show when={dispose.armed === step.stepId}>
                      <div style={{ color: "var(--octo-danger, #d93025)", "line-height": "1.4" }}>
                        {t("task.disposition.retryWarning")}
                      </div>
                      <div style={{ display: "flex", gap: "6px" }}>
                        <button
                          type="button"
                          data-agent-task-disposition-retry-confirm
                          ref={retryConfirm}
                          style={{ ...smallButton, color: "var(--octo-danger, #d93025)" }}
                          disabled={props.busy === true || dispose.sent[step.stepId] !== undefined}
                          onClick={() => sendDisposition(step.stepId, "retry")}
                        >
                          {t("task.disposition.confirmRetry")}
                        </button>
                        <button type="button" style={smallButton} onClick={() => setDispose("armed", undefined)}>
                          {t("task.action.cancel")}
                        </button>
                      </div>
                    </Show>
                    <Show when={dispose.sent[step.stepId] !== undefined}>
                      <div role="status" aria-live="polite" style={{ color: "var(--octo-text-tertiary, #999)" }}>
                        {t("task.disposition.sent", { action: t(`task.disposition.action.${dispose.sent[step.stepId] as "completed" | "terminated" | "retry"}`) })}
                      </div>
                    </Show>
                    <Show when={props.pending === "task.pending.dispose"}>
                      <div role="status" aria-live="polite" style={{ color: "var(--octo-brand, #0a59f7)" }}>
                        {t("task.pending.dispose")}
                      </div>
                    </Show>
                  </div>
                </Show>
              </div>
            )
          }}
        </For>
        <Show when={virtual()}>
          <div data-agent-task-steps-pad-bottom style={{ height: `${range().padBottom}px`, "flex-shrink": 0 }} />
        </Show>
      </div>

      <Show when={milestones().length > 0}>
        <div style={{ "font-size": "11px", color: "var(--octo-text-secondary, #777)", ...ellipsis }}>
          {t("task.card.milestones", { names: milestones().map((milestone) => milestone.name).join(" · ") })}
        </div>
      </Show>

      <Show when={approveStep()}>
        <div
          data-agent-task-approve-form
          // M10-D-3: the form the operator just submitted says so itself.
          aria-busy={props.pending === "task.pending.approve"}
          style={{ display: "flex", gap: "6px", "align-items": "center", "flex-wrap": "wrap" }}
        >
          {/* M10-D-2: the sign-off input is named, and opening the form moves focus into it. */}
          <label for="octo-approve-detail" style={{ "font-size": "11px", color: "var(--octo-text-secondary, #666)" }}>
            {t("task.approve.detail.label")}
          </label>
          <input
            id="octo-approve-detail"
            data-agent-task-approve-detail
            ref={approveInput}
            aria-label={t("task.approve.detail.label")}
            value={detail()}
            // The server requires a detail or an evidence reference for a
            // passing verdict; the approver is the host's local operator.
            placeholder={t("task.approve.detail.placeholder")}
            onInput={(event) => setDetail(event.currentTarget.value)}
            style={{ ...smallButton, cursor: "text", "min-width": "160px" }}
          />
          <button
            type="button"
            style={smallButton}
            disabled={props.busy || props.pending === "task.pending.approve" || !detail().trim()}
            onClick={() => submitApproval(true)}
          >
            {t("task.approve.confirm")}
          </button>
          {/* A human verdict can also reject: the backend records `passed: false`. */}
          <button
            type="button"
            style={{ ...smallButton, color: "var(--octo-danger, #d93025)" }}
            disabled={props.busy || props.pending === "task.pending.approve"}
            onClick={() => submitApproval(false)}
          >
            {t("task.approve.reject")}
          </button>
          <button type="button" style={smallButton} onClick={() => setApproveStep(undefined)}>
            {t("task.action.cancel")}
          </button>
          <Show when={props.pending === "task.pending.approve"}>
            <span role="status" aria-live="polite" style={{ "font-size": "11px", color: "var(--octo-brand, #0a59f7)" }}>
              {t("task.pending.approve")}
            </span>
          </Show>
        </div>
      </Show>

      <Show when={props.error}>
        <div role="alert" style={{ "font-size": "12px", color: "var(--octo-danger, #d93025)" }}>{props.error}</div>
      </Show>

      <Show when={props.pending}>
        <div role="status" aria-live="polite" style={{ "font-size": "12px", color: "var(--octo-brand, #0a59f7)", "text-align": "right" }}>
          {t(props.pending!)}
        </div>
      </Show>

      <Show when={props.onContinue || props.onCancel || props.onPause || props.onForce}>
        <div style={{ display: "flex", gap: "8px", "justify-content": "flex-end", "align-items": "center" }}>
          {/* Pause/continue and cancel stay visible: hiding them behind a "…"
              menu made the two actions that matter while a task runs one click
              harder to find. Their order is fixed — cancel left, the
              pause/continue control right — in every state. */}
          <Show when={canCancel()}>
            <button
              type="button"
              style={cancelDisabled() ? disabledActionButton : actionButton}
              disabled={cancelDisabled()}
              onClick={() => props.onCancel?.()}
            >
              {cancelLabel()}
            </button>
          </Show>
          <Show
            when={props.onForce && confirmStep()}
            fallback={
              /* A control that can do nothing at all (a cancelled plan) must not be on screen at all. */
              <Show
                when={
                  (props.onContinue || props.onPause) &&
                  (canPause() || canResume() || phase() === "pausing" || phase() === "resuming")
                }
              >
                <button
                  type="button"
                  data-agent-task-toggle
                  style={toggleDisabled() ? disabledPrimaryActionButton : primaryActionButton}
                  disabled={toggleDisabled()}
                  onClick={() => toggleAction()?.()}
                >
                  {toggleLabel()}
                </button>
              </Show>
            }
          >
            {/* Read the step at click time: a render-time accessor once handed
                `onForce` itself to the request (`steps/undefined/force` → 400). */}
            <button
              type="button"
              style={props.busy ? disabledPrimaryActionButton : primaryActionButton}
              disabled={props.busy}
              onClick={() => {
                const step = confirmStep()
                if (step) props.onForce?.(step.stepId)
              }}
            >
              {props.pending === "task.pending.confirm" ? t("task.action.confirming") : t("task.action.force")}
            </button>
          </Show>
        </div>
      </Show>
    </div>
  )
}
