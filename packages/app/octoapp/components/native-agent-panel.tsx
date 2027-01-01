import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js"
import type { JSX } from "solid-js"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { useLanguage } from "@/context/language"
import { showToast } from "@opencode-ai/ui/toast"
import { useRuntimeComposition, type RuntimeGoal, type RuntimeTeamTasks } from "@/utils/runtime-composition"
import { octoWarn } from "@/utils/octo-log"

type GoalView = NonNullable<RuntimeGoal["goal"]>

const runtimeSession = (sync: ReturnType<typeof useSync>, sessionID: string) =>
  (sync.session.get(sessionID)?.slug ?? "").startsWith("dsh-")

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * M13: the engine bound to the current session.
 *
 * The session metadata is loaded asynchronously: a missing slug is not proof of
 * a legacy session. Wait for it before deciding, and re-read when the route
 * changes so a freshly created native session is not permanently classified as
 * legacy (which also hid the native goal bar).
 */
export function useSessionEngine(sessionID: () => string) {
  const composition = useRuntimeComposition(useSDK())
  const sync = useSync()
  const [engine, setEngine] = createSignal<"native" | "legacy" | undefined>()
  const id = createMemo(sessionID)
  const slug = createMemo(() => (id() ? sync.session.get(id())?.slug : undefined))
  let read = 0
  createEffect(
    on([id, slug], async ([currentId, currentSlug]) => {
      const ticket = ++read
      if (!currentId || currentSlug === undefined) {
        setEngine(undefined)
        return
      }
      if (!currentSlug.startsWith("dsh-")) {
        setEngine("legacy")
        return
      }
      try {
        const next = await composition.engine(currentId)
        if (ticket !== read) return
        setEngine(next.engine)
      } catch (error) {
        // The read decides whether the native goal bar renders, so a failure
        // must stay visible: a 401 means the request went out without
        // credentials the server accepts, and swallowing it here left only an
        // "unknown engine" with no trace of why.
        octoWarn("[native-agent-panel] engine read failed", { sessionID: currentId, error: message(error) })
        if (ticket === read) setEngine(undefined)
      }
    }),
  )
  return engine
}

const phaseText = (language: ReturnType<typeof useLanguage>, goal: RuntimeGoal["goal"]) => {
  if (!goal) return ""
  if (goal.phase === "active") {
    return goal.activation === "armed"
      ? language.t("native.goal.running")
      : language.t("native.goal.waiting")
  }
  if (goal.phase === "paused") return language.t("native.goal.paused")
  if (goal.phase === "blocked") return language.t("native.goal.blocked")
  return ""
}

const GOAL_ICON_PATHS = {
  goal: [
    "M14.5001 8C14.5 9.28552 14.1188 10.5422 13.4045 11.611C12.6903 12.6799 11.6752 13.5129 10.4875 14.0049C9.29982 14.4968 7.99295 14.6255 6.73212 14.3747C5.4713 14.124 4.31314 13.505 3.4041 12.596C2.49514 11.687 1.87614 10.5288 1.62537 9.26798C1.37459 8.00716 1.50331 6.70028 1.99525 5.51261C2.48719 4.32494 3.32025 3.30981 4.3891 2.59557C5.45795 1.88134 6.71458 1.50008 8.0001 1.5",
    "M11.5 8C11.5001 8.69227 11.2948 9.36901 10.9102 9.94463C10.5257 10.5202 9.97901 10.9689 9.33944 11.2338C8.69986 11.4987 7.99609 11.5681 7.31712 11.433C6.63816 11.2979 6.01449 10.9645 5.52501 10.475C5.03548 9.98552 4.70209 9.36185 4.56702 8.68289C4.43195 8.00392 4.50127 7.30015 4.76619 6.66057C5.03112 6.021 5.47976 5.47436 6.05538 5.08978C6.631 4.70519 7.30774 4.49995 8.00001 4.5",
    "M8.00024 7.99976L11.2 4.80005",
    "M12.4719 5.62245C12.4246 5.66972 12.3569 5.69025 12.2913 5.67715L10.7814 5.37555C10.7022 5.35972 10.6402 5.29781 10.6244 5.2186L10.3228 3.70866C10.3097 3.6431 10.3302 3.57533 10.3775 3.52806L12.1826 1.723C12.2863 1.61929 12.4627 1.65879 12.5122 1.79684L12.9271 2.95225C12.9472 3.00847 12.9915 3.05272 13.0477 3.07291L14.2031 3.48774C14.3412 3.5373 14.3807 3.71368 14.277 3.81739L12.4719 5.62245Z",
  ],
  pause: [
    "M8 14.5C11.5899 14.5 14.5 11.5899 14.5 8C14.5 4.41015 11.5899 1.5 8 1.5C4.41015 1.5 1.5 4.41015 1.5 8C1.5 11.5899 4.41015 14.5 8 14.5Z",
    "M6.5 5V11",
    "M9.5 5V11",
  ],
  play: [
    "M8 14.5C11.5899 14.5 14.5 11.5899 14.5 8C14.5 4.41015 11.5899 1.5 8 1.5C4.41015 1.5 1.5 4.41015 1.5 8C1.5 11.5899 4.41015 14.5 8 14.5Z",
    "M10.3329 7.91346C10.3996 7.95195 10.3996 8.04818 10.3329 8.08667L6.78304 10.1362C6.71638 10.1747 6.63304 10.1266 6.63304 10.0496L6.63304 5.95055C6.63304 5.87357 6.71638 5.82546 6.78304 5.86395L10.3329 7.91346Z",
  ],
  edit: [
    "M8.85596 2.19971H4.19971C3.09514 2.19971 2.19971 3.09514 2.19971 4.19971V11.8003C2.19971 12.9049 3.09514 13.8003 4.19971 13.8003H11.8003C12.9049 13.8003 13.8003 12.9049 13.8003 11.8003V7.89893",
    "M7.7849 8.23878L13.888 2.13574",
  ],
  trash: [
    "M1.28149 3.88831H14.7187",
    "M5.41602 3.88833V2.47962C5.41602 2.29282 5.52492 2.11366 5.71876 1.98157C5.9126 1.84948 6.17551 1.77527 6.44964 1.77527H9.55053C9.82466 1.77527 10.0876 1.84948 10.2814 1.98157C10.4753 2.11366 10.5842 2.29282 10.5842 2.47962V3.88833",
    "M2.57349 3.88831L3.19366 13.2943C3.21937 13.5502 3.33952 13.7872 3.53065 13.9593C3.72178 14.1313 3.97016 14.2259 4.22729 14.2246H11.7728C12.0299 14.2259 12.2783 14.1313 12.4694 13.9593C12.6605 13.7872 12.7807 13.5502 12.8064 13.2943L13.4266 3.88831",
    "M6.44946 6.98926V11.1238",
    "M9.55054 6.98926V11.1238",
  ],
  check: ["M2.25 8.5L5.49732 11.7473C5.90519 12.1552 6.57263 12.1344 6.95426 11.7018L13.75 4"],
  close: ["M2.5 2.5L13.5 13.5", "M13.5 2.5L2.5 13.5"],
} as const

function GoalIcon(props: { name: keyof typeof GOAL_ICON_PATHS }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1"
      aria-hidden="true"
      style={{ "flex-shrink": 0 }}
    >
      <For each={GOAL_ICON_PATHS[props.name]}>
        {(path) => <path d={path} vector-effect="non-scaling-stroke" />}
      </For>
    </svg>
  )
}

function GoalIconButton(props: {
  action: string
  label: string
  disabled?: boolean
  onClick: () => void
  children: JSX.Element
}) {
  return (
    <button
      type="button"
      data-native-goal-action={props.action}
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
      class="rounded-full bg-transparent hover:bg-[var(--octo-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A59F7]/40 disabled:hover:bg-transparent"
      style={{
        width: "28px",
        height: "28px",
        display: "inline-flex",
        "align-items": "center",
        "justify-content": "center",
        padding: 0,
        border: "none",
        color: "var(--octo-text-secondary, #777)",
        cursor: props.disabled ? "default" : "pointer",
        opacity: props.disabled ? 0.4 : 1,
        "flex-shrink": 0,
      }}
    >
      {props.children}
    </button>
  )
}

function GoalInlineEditor(props: {
  value: string
  label: string
  onInput: (value: string) => void
  onSave: () => void
  onCancel: () => void
}) {
  let ref: HTMLTextAreaElement | undefined
  const fit = () => {
    if (!ref) return
    ref.style.height = "auto"
    ref.style.height = `${ref.scrollHeight + ref.offsetHeight - ref.clientHeight}px`
  }
  onMount(() => {
    fit()
    ref?.focus()
    if (!ref) return
    const observer = new ResizeObserver(fit)
    observer.observe(ref)
    onCleanup(() => observer.disconnect())
  })
  createEffect(on(() => props.value, fit))
  return (
    <textarea
      ref={ref}
      data-native-goal-edit
      aria-label={props.label}
      rows={1}
      value={props.value}
      onInput={(event) => props.onInput(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault()
          props.onCancel()
          return
        }
        const composing = event.isComposing || event.keyCode === 229
        if (event.key !== "Enter" || event.shiftKey || composing) return
        event.preventDefault()
        props.onSave()
      }}
      onFocus={(event) => {
        event.currentTarget.style.borderColor = "var(--octo-brand, #0A59F7)"
      }}
      onBlur={(event) => {
        event.currentTarget.style.borderColor = "var(--octo-border-default, #E5E7EB)"
      }}
      style={{
        flex: "1 1 auto",
        "min-width": 0,
        "min-height": "28px",
        "max-height": "127px",
        margin: 0,
        padding: "3px 8px",
        border: "0.5px solid var(--octo-border-default, #E5E7EB)",
        "border-radius": "6px",
        outline: "none",
        background: "var(--octo-surface-page, #fff)",
        color: "var(--octo-text-primary, #191919)",
        "font-family": "inherit",
        "font-size": "13px",
        "line-height": "20px",
        "overflow-y": "auto",
        resize: "none",
      }}
    />
  )
}

/** DSH-like goal dock: one 36px row with phase, truncated objective and icon actions. */
export function NativeGoalBar(props: {
  sessionID: string
  waitingPermission?: boolean
  /** C06: open one of the session's changed files. */
  onOpenFile?: (path: string) => void
}): JSX.Element {
  const composition = useRuntimeComposition(useSDK())
  const sync = useSync()
  const language = useLanguage()
  const runtime = createMemo(() => runtimeSession(sync, props.sessionID))
  const [goal, setGoal] = createSignal<RuntimeGoal["goal"] | null>()
  const [coldGoal, setColdGoal] = createSignal<GoalView | null>(null)
  const [error, setError] = createSignal<string>()
  const [writeFailure, setWriteFailure] = createSignal(false)
  const [offline, setOffline] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [editing, setEditing] = createSignal(false)
  const [draft, setDraft] = createSignal("")
  const [confirmClear, setConfirmClear] = createSignal(false)
  /** C08: the session's native plan state, so goal / plan / permission waits stay distinguishable. */
  const [plan, setPlan] = createSignal<{ active: boolean; pending: boolean }>()
  const [planStale, setPlanStale] = createSignal(false)

  /**
   * C06: the files this session changed, from the store the workspace/changes
   * events already keep current — no extra read. The payload carries no
   * per-file timestamp, so the row states the count and the runtime's order
   * instead of claiming which file is the newest.
   */
  const changedFiles = createMemo(() => {
    const list = (sync.data as { session_diff?: Record<string, Array<{ file?: string }>> } | undefined)?.session_diff?.[
      props.sessionID
    ]
    return (list ?? []).flatMap((entry) => (typeof entry?.file === "string" && entry.file.length > 0 ? [entry.file] : []))
  })

  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  let read = 0
  let planRead = 0
  const scheduleRefresh = () => {
    if (refreshTimer !== undefined) return
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      void refresh()
      void refreshPlan()
    }, 300)
  }

  const refreshPlan = async () => {
    const id = props.sessionID
    if (!id || !runtime()) return
    const ticket = ++planRead
    try {
      const projection = await composition.projection(id, "plan")
      if (ticket !== planRead || id !== props.sessionID) return
      const value = projection.values.plan as { active?: unknown; pending?: unknown } | undefined
      if (value === undefined || typeof value.active !== "boolean") {
        setPlan(undefined)
        return
      }
      const next = { active: value.active, pending: value.pending === true }
      setPlan(next)
      if (!next.active && !next.pending) setPlanStale(false)
    } catch {
      if (ticket === planRead) setPlan(undefined)
    }
  }

  const refresh = async () => {
    if (!runtime()) return
    const ticket = ++read
    const sessionID = props.sessionID
    try {
      const next = await composition.goal(sessionID)
      if (ticket !== read || sessionID !== props.sessionID) return
      setOffline(false)
      if (next.live === false) {
        // M14 T3: the cold goal snapshot already carries its real id/revision.
        // Keep the durable version instead of inventing id 0 from the overview.
        setColdGoal(next.goal ?? null)
        setGoal(undefined)
        return
      }
      setColdGoal(null)
      setGoal(next.goal ?? null)
      if (!writeFailure()) setError(undefined)
    } catch (cause) {
      if (ticket !== read || sessionID !== props.sessionID) return
      const reason = message(cause)
      setOffline(/no server available|failed to fetch|network|offline|timed out|timeout/i.test(reason))
      if (!writeFailure()) setError(reason)
    }
  }

  createEffect(
    on(
      () => [props.sessionID, runtime()] as const,
      ([sessionID, onRuntime]) => {
        read += 1
        planRead += 1
        if (!sessionID) return
        setGoal(undefined)
        setColdGoal(null)
        setEditing(false)
        setConfirmClear(false)
        setError(undefined)
        setWriteFailure(false)
        setOffline(false)
        setPlan(undefined)
        setPlanStale(false)
        // The session metadata can arrive after the page mounts; read the goal
        // again once we know this is a runtime session instead of waiting for
        // the first event on the stream.
        if (onRuntime) {
          void refresh()
          void refreshPlan()
        }
      },
    ),
  )

  // One event stream for the goal strip; a refresh/reconnect rebuilds the
  // observation without sending a second create command.
  createEffect(
    on(
      () => [props.sessionID, runtime()] as const,
      ([id, onRuntime]) => {
        if (!id || !onRuntime) return
        const controller = new AbortController()
        void composition.events(id, scheduleRefresh, controller.signal).catch(() => {})
        onCleanup(() => {
          controller.abort()
          if (refreshTimer !== undefined) {
            clearTimeout(refreshTimer)
            refreshTimer = undefined
          }
        })
      },
    ),
  )

  // A new goal identity invalidates a stale inline edit / clear confirmation.
  createEffect(
    on(
      () => goal()?.id ?? coldGoal()?.id,
      () => {
        if (writeFailure()) return
        setEditing(false)
        setError(undefined)
        setConfirmClear(false)
        setPlanStale(false)
      },
      { defer: true },
    ),
  )

  const act = async (
    action: "edit" | "pause" | "resume" | "clear",
    extra: { objective?: string } = {},
  ) => {
    if (busy()) return
    const current = display()
    if (!current) return
    setBusy(true)
    setError(undefined)
    setWriteFailure(false)
    try {
      await composition.goalAction(props.sessionID, {
        action,
        ref: { id: current.id, revision: current.revision },
        ...extra,
      })
      if (action === "edit") setEditing(false)
      if (action === "clear") setConfirmClear(false)
      // C08: a plan drafted for the previous objective may no longer apply; the
      // host has no plan↔goal link, so say so instead of implying it still does.
      if (action === "edit" && (plan()?.active === true || plan()?.pending === true)) setPlanStale(true)
      setWriteFailure(false)
      setError(undefined)
      await refresh()
    } catch (cause) {
      // A refresh may succeed after a write was rejected; it must not erase
      // the reason or the unsubmitted draft the user is still looking at.
      setWriteFailure(true)
      setError(message(cause))
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  /** The live goal, or the durable snapshot when the session is cold. */
  const display = createMemo<GoalView | null>(() => {
    const live = goal()
    if (live) return live
    const cold = coldGoal()
    if (!cold) return null
    return { ...cold, activation: cold.activation ?? "disarmed" }
  })

  const visible = () => {
    const current = display()
    if (current === null) return false
    return current.phase !== "complete"
  }

  const label = () => {
    if (offline()) return language.t("native.goal.waitingConnection")
    return phaseText(language, display())
  }

  const rounds = () => {
    const current = display()
    if (current?.roundsStarted === undefined || current?.maxGoalRounds === undefined) return undefined
    return language.t("native.goal.rounds", { used: current.roundsStarted, max: current.maxGoalRounds })
  }

  /** C06: the round budget is spent; the next step is the user's call. */
  const atLimit = () => {
    const current = display()
    return (
      current?.roundsStarted !== undefined &&
      current?.maxGoalRounds !== undefined &&
      current.roundsStarted >= current.maxGoalRounds
    )
  }

  const phaseTitle = () => {
    const blocked = display()?.blockedReason
    if (blocked) return `${blocked.code}: ${blocked.message}`
    return rounds()
  }

  const resume = () => {
    const current = display()
    if (!current) return false
    return current.phase !== "active" || current.activation === "disarmed"
  }

  const actionDisabled = () => busy() || offline()
  const toggleDisabled = () => actionDisabled() || (!resume() && display()?.activation === undefined)

  const saveDraft = () => {
    if (busy() || draft().trim().length === 0) return
    void act("edit", { objective: draft().trim() })
  }

  const errorStyle = {
    flex: 1,
    "min-width": 0,
    color: "var(--octo-danger, #DC2626)",
    "font-size": "12px",
    "line-height": "20px",
    overflow: "hidden",
    "text-overflow": "ellipsis",
    "white-space": "nowrap",
  } as const

  const chipStyle = {
    "flex-shrink": 0,
    "font-size": "11px",
    "line-height": "16px",
    padding: "1px 6px",
    "border-radius": "999px",
    border: "1px solid var(--octo-border-default, #E5E7EB)",
    color: "var(--octo-text-secondary, #777)",
  } as const

  const chipWarnStyle = {
    ...chipStyle,
    color: "var(--octo-warning, #b26a00)",
    "border-color": "var(--octo-warning, #b26a00)",
  } as const

  const noticeStyle = {
    color: "var(--octo-text-secondary, #777)",
    "font-size": "11px",
    "line-height": "16px",
  } as const

  const barStyle = {
    isolation: "isolate",
    display: "flex",
    "align-items": "center",
    gap: "10px",
    "min-height": "36px",
    padding: "4px 5px 4px 12px",
    "border-radius": "12px",
    border: "1px solid var(--octo-border-default, #E5E7EB)",
    background: "var(--octo-surface-page, #fff)",
    "box-shadow": "0 1px 2px rgba(0,0,0,0.04)",
    "font-size": "13px",
    "line-height": "20px",
    "box-sizing": "border-box",
    "min-width": 0,
  } as const

  return (
    <Show when={visible()}>
      <div
        data-native-goal-bar
        role="region"
        aria-label={language.t("native.goal.label")}
        style={{ margin: "0 0 8px 0", display: "flex", "flex-direction": "column", gap: "6px" }}
      >
        <Show
          when={editing()}
          fallback={
            <div
              title={display()?.blockedReason?.message}
              style={barStyle}
            >
              <span style={{ color: "var(--octo-text-secondary, #777)", display: "inline-flex", "flex-shrink": 0 }}>
                <GoalIcon name="goal" />
              </span>
              <span
                data-native-goal-phase
                title={phaseTitle()}
                style={{
                  color: "var(--octo-text-primary, #191919)",
                  "font-weight": 500,
                  "font-size": "13px",
                  "line-height": "24px",
                  "flex-shrink": 0,
                }}
              >
                {label()}
              </span>
              <span
                data-native-goal-objective
                title={display()?.objective}
                style={{
                  flex: 1,
                  "min-width": 0,
                  color: "var(--octo-text-secondary, #777)",
                  "font-size": "13px",
                  "line-height": "20px",
                  overflow: "hidden",
                  "text-overflow": "ellipsis",
                  "white-space": "nowrap",
                }}
              >
                {display()?.objective}
              </span>
              <Show when={plan()?.pending === true}>
                <span data-native-goal-plan="pending" style={chipWarnStyle}>
                  {language.t("native.goal.planPending")}
                </span>
              </Show>
              <Show when={plan()?.active === true && plan()?.pending !== true}>
                <span data-native-goal-plan="active" style={chipStyle}>
                  {language.t("native.goal.planActive")}
                </span>
              </Show>
              <Show when={props.waitingPermission}>
                <span data-native-goal-permission style={chipWarnStyle}>
                  {language.t("native.goal.waitingPermission")}
                </span>
              </Show>
              <Show when={rounds()}>
                <span data-native-goal-rounds style={chipStyle}>
                  {rounds()}
                </span>
              </Show>
              <Show when={error()}>
                <span data-native-goal-error role="alert" title={error()} style={errorStyle}>
                  {language.t("native.goal.error", { reason: error() ?? "" })}
                </span>
              </Show>
              <Show when={!confirmClear()}>
                <div style={{ display: "flex", "align-items": "center", gap: "10px", "flex-shrink": 0 }}>
                  <GoalIconButton
                    action={resume() ? "resume" : "pause"}
                    label={language.t(resume() ? "native.goal.resume" : "native.goal.pause")}
                    disabled={toggleDisabled()}
                    onClick={() => void act(resume() ? "resume" : "pause")}
                  >
                    <GoalIcon name={resume() ? "play" : "pause"} />
                  </GoalIconButton>
                  <GoalIconButton
                    action="edit"
                    label={language.t("native.goal.edit")}
                    disabled={actionDisabled()}
                    onClick={() => {
                      setError(undefined)
                      setDraft(display()?.objective ?? "")
                      setEditing(true)
                    }}
                  >
                    <GoalIcon name="edit" />
                  </GoalIconButton>
                  <GoalIconButton
                    action="clear"
                    label={language.t("native.goal.clear")}
                    disabled={actionDisabled()}
                    onClick={() => setConfirmClear(true)}
                  >
                    <GoalIcon name="trash" />
                  </GoalIconButton>
                </div>
              </Show>
            </div>
          }
        >
          <div style={{ ...barStyle, "align-items": "flex-end", height: "auto" }}>
            <GoalInlineEditor
              value={draft()}
              label={language.t("native.goal.objective")}
              onInput={setDraft}
              onSave={saveDraft}
              onCancel={() => {
                setEditing(false)
                setError(undefined)
              }}
            />
            <Show when={error()}>
              <span data-native-goal-error role="alert" title={error()} style={errorStyle}>
                {language.t("native.goal.error", { reason: error() ?? "" })}
              </span>
            </Show>
            <div style={{ display: "flex", "align-items": "center", gap: "10px", "flex-shrink": 0 }}>
              <GoalIconButton
                action="save"
                label={language.t("native.goal.save")}
                disabled={busy() || offline() || draft().trim().length === 0}
                onClick={saveDraft}
              >
                <GoalIcon name="check" />
              </GoalIconButton>
              <GoalIconButton
                action="cancel"
                label={language.t("native.goal.cancel")}
                disabled={busy()}
                onClick={() => {
                  setEditing(false)
                  setError(undefined)
                }}
              >
                <GoalIcon name="close" />
              </GoalIconButton>
            </div>
          </div>
        </Show>

        <Show when={display()?.blockedReason}>
          {(reason) => (
            <div data-native-goal-blocked style={noticeStyle}>
              {language.t("native.goal.blockedReason", { code: reason().code, message: reason().message })}
            </div>
          )}
        </Show>

        <Show when={atLimit()}>
          <div data-native-goal-limit style={noticeStyle}>
            {language.t("native.goal.limitReached")}
          </div>
        </Show>

        <Show when={changedFiles().length > 0}>
          <div data-native-goal-artifacts style={noticeStyle}>
            {language.t("native.goal.artifacts", { count: changedFiles().length })}{" "}
            <For each={changedFiles().slice(0, 3)}>
              {(file) => (
                <button
                  type="button"
                  data-native-goal-artifact
                  disabled={!props.onOpenFile}
                  title={file}
                  onClick={() => props.onOpenFile?.(file)}
                  style={{
                    "font-size": "11px",
                    color: "var(--octo-text-secondary, #777)",
                    background: "transparent",
                    border: "none",
                    padding: 0,
                    cursor: props.onOpenFile ? "pointer" : "default",
                    "text-decoration": props.onOpenFile ? "underline" : "none",
                  }}
                >
                  {file.split(/[/\\]/).pop() ?? file}
                </button>
              )}
            </For>
            <Show when={changedFiles().length > 3}>
              <span>{language.t("native.goal.artifactsMore", { count: changedFiles().length - 3 })}</span>
            </Show>
          </div>
        </Show>

        <Show when={planStale()}>
          <div data-native-goal-plan-stale style={noticeStyle}>
            {language.t("native.goal.planStale")}
          </div>
        </Show>

        <Show when={confirmClear() && !editing()}>
          <div
            data-native-goal-clear-confirm
            style={{
              display: "flex",
              "align-items": "center",
              gap: "8px",
              "flex-wrap": "wrap",
              padding: "8px 12px",
              "border-radius": "12px",
              border: "1px solid var(--octo-border-default, #E5E7EB)",
              background: "var(--octo-surface-page, #fff)",
              color: "var(--octo-text-secondary, #777)",
              "font-size": "12px",
              "line-height": "18px",
            }}
          >
            <span style={{ flex: 1, "min-width": "160px" }}>{language.t("native.goal.clearConfirm")}</span>
            <button
              type="button"
              data-native-goal-action="clear-confirm"
              disabled={busy() || offline()}
              onClick={() => void act("clear")}
              style={{
                padding: "2px 8px",
                "border-radius": "6px",
                border: "1px solid var(--octo-border-default, #E5E7EB)",
                background: "var(--octo-surface-page, #fff)",
                color: "var(--octo-danger, #DC2626)",
                "font-size": "12px",
                cursor: busy() ? "default" : "pointer",
                opacity: busy() || offline() ? 0.4 : 1,
              }}
            >
              {language.t("native.goal.clearConfirmAction")}
            </button>
            <button
              type="button"
              disabled={busy()}
              onClick={() => {
                setConfirmClear(false)
                setError(undefined)
              }}
              style={{
                padding: "2px 8px",
                "border-radius": "6px",
                border: "1px solid var(--octo-border-default, #E5E7EB)",
                background: "var(--octo-surface-page, #fff)",
                color: "var(--octo-text-primary, #191919)",
                "font-size": "12px",
                cursor: busy() ? "default" : "pointer",
                opacity: busy() ? 0.4 : 1,
              }}
            >
              {language.t("common.cancel")}
            </button>
          </div>
        </Show>
      </div>
    </Show>
  )
}

/**
 * M13: the root-session Teams switch shown in the model/reasoning menu. Turning
 * it on requires an explicit confirmation; cancelling leaves the mode unchanged.
 */
export function NativeTeamToggle(props: { sessionID: string }): JSX.Element {
  const composition = useRuntimeComposition(useSDK())
  const sync = useSync()
  const language = useLanguage()
  const runtime = createMemo(() => runtimeSession(sync, props.sessionID))
  const [team, setTeam] = createSignal<RuntimeTeamTasks>()
  const [busy, setBusy] = createSignal(false)
  const [confirming, setConfirming] = createSignal(false)
  const [confirmSessionID, setConfirmSessionID] = createSignal<string>()
  const [error, setError] = createSignal<string>()
  const [notice, setNotice] = createSignal<string>()

  let read = 0
  let write = 0

  const refresh = async () => {
    const sessionID = props.sessionID
    if (!runtime()) return
    const ticket = ++read
    try {
      const next = await composition.teamTasks(sessionID)
      if (ticket !== read || sessionID !== props.sessionID || !runtime()) return
      setTeam(next)
    } catch (cause) {
      if (ticket !== read || sessionID !== props.sessionID) return
      setError(message(cause))
    }
  }

  // M14 T4: session metadata can arrive after the page mounts. Read once it is
  // available, and reset every pending confirmation/error when the target
  // session changes so an in-flight answer can never land on another task.
  createEffect(
    on(
      () => [props.sessionID, runtime()] as const,
      ([sessionID, onRuntime]) => {
        read += 1
        write += 1
        setTeam(undefined)
        setBusy(false)
        setConfirming(false)
        setConfirmSessionID(undefined)
        setError(undefined)
        setNotice(undefined)
        if (sessionID && onRuntime) void refresh()
      },
    ),
  )

  const setEnabled = async (enabled: boolean) => {
    const sessionID = props.sessionID
    const ticket = ++write
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      await composition.teamTaskEnabled(sessionID, enabled)
      if (ticket !== write || sessionID !== props.sessionID) return
      setConfirming(false)
      setConfirmSessionID(undefined)
      await refresh()
      if (!enabled) setNotice(language.t("native.team.closedImpact"))
    } catch (cause) {
      if (ticket !== write || sessionID !== props.sessionID) return
      setError(message(cause))
    } finally {
      if (ticket === write) setBusy(false)
    }
  }

  return (
    <Show when={runtime()}>
      <div
        data-native-team-toggle
        style={{ "border-top": "1px solid var(--octo-border-subtle, rgba(0,0,0,0.1))", padding: "8px" }}
      >
        <button
          type="button"
          aria-pressed={team()?.enabled === true}
          disabled={busy() || team() === undefined || team()?.live === false}
          onClick={() => {
            if (busy() || team() === undefined) return
            if (team()?.enabled === true) {
              void setEnabled(false)
              return
            }
            setConfirming(true)
            setConfirmSessionID(props.sessionID)
          }}
          style={{ display: "flex", width: "100%", "align-items": "center", "justify-content": "space-between" }}
        >
          <span>{language.t("native.team.toggle")}</span>
          <span data-native-team-state>
            {team() === undefined
              ? error()
                ? language.t("common.unknown")
                : language.t("common.loading")
              : team()?.enabled === true
                ? language.t("native.team.on")
                : language.t("native.team.off")}
          </span>
        </button>
        <Show when={confirming() && confirmSessionID() === props.sessionID}>
          <div data-native-team-confirm style={{ "margin-top": "6px", "font-size": "11px" }}>
            <div>{language.t("native.team.warning")}</div>
            <div style={{ display: "flex", gap: "6px", "margin-top": "4px" }}>
              <button
                type="button"
                disabled={busy()}
                onClick={() => {
                  if (confirmSessionID() !== props.sessionID) return
                  void setEnabled(true)
                }}
              >
                {language.t("native.team.enable")}
              </button>
              <button
                type="button"
                disabled={busy()}
                onClick={() => {
                  setConfirming(false)
                  setConfirmSessionID(undefined)
                }}
              >
                {language.t("common.cancel")}
              </button>
            </div>
          </div>
        </Show>
        <Show when={error()}>
          <div role="alert" style={{ color: "var(--octo-danger, #d93025)", "margin-top": "4px" }}>
            {error()}
          </div>
        </Show>
        <Show when={notice()}>
          <div role="status" style={{ "margin-top": "4px" }}>
            {notice()}
          </div>
        </Show>
      </div>
    </Show>
  )
}

/**
 * M15 T10: Teams is a session-scoped native mode. A new session has no id yet,
 * so this controlled toggle records the first-turn intent; the first send
 * enables Teams on the root session before the prompt is submitted.
 */
export function NewSessionTeamToggle(props: {
  enabled: boolean
  onChange: (enabled: boolean) => void
}): JSX.Element {
  const language = useLanguage()
  const [confirming, setConfirming] = createSignal(false)
  return (
    <div
      data-new-session-team-toggle
      style={{ "border-top": "1px solid var(--octo-border-subtle, rgba(0,0,0,0.1))", padding: "8px" }}
    >
      <button
        type="button"
        aria-pressed={props.enabled}
        onClick={() => {
          if (props.enabled) {
            props.onChange(false)
            setConfirming(false)
            return
          }
          setConfirming(true)
        }}
        style={{ display: "flex", width: "100%", "align-items": "center", "justify-content": "space-between" }}
      >
        <span>{language.t("native.team.toggle")}</span>
        <span data-new-session-team-state>
          {props.enabled ? language.t("native.team.on") : language.t("native.team.off")}
        </span>
      </button>
      <Show when={confirming() && !props.enabled}>
        <div data-new-session-team-confirm style={{ "margin-top": "6px", "font-size": "11px" }}>
          <div>{language.t("native.team.warning")}</div>
          <div style={{ "margin-top": "4px", color: "var(--octo-text-tertiary, #999)" }}>
            {language.t("native.team.firstTurn")}
          </div>
          <div style={{ display: "flex", gap: "6px", "margin-top": "4px" }}>
            <button
              type="button"
              onClick={() => {
                setConfirming(false)
                props.onChange(true)
              }}
            >
              {language.t("native.team.enable")}
            </button>
            <button type="button" onClick={() => setConfirming(false)}>
              {language.t("common.cancel")}
            </button>
          </div>
        </div>
      </Show>
    </div>
  )
}

/**
 * M14 T6: the native plan-mode status shown in the composer. The value comes
 * from DSH's `plan` session projection, not from local intent: it is the same
 * folded state the runtime uses, so a reload, resume or fork shows the real
 * mode. Exiting uses the runtime's own `/plan off` command.
 */
export function NativePlanStatus(props: { sessionID: string }): JSX.Element {
  const sdk = useSDK()
  const composition = useRuntimeComposition(sdk)
  const sync = useSync()
  const language = useLanguage()
  const runtime = createMemo(() => runtimeSession(sync, props.sessionID))
  const [plan, setPlan] = createSignal<{ active: boolean; pending: boolean }>()
  const [busy, setBusy] = createSignal(false)

  let read = 0
  let refreshTimer: ReturnType<typeof setTimeout> | undefined

  const refresh = async () => {
    const sessionID = props.sessionID
    if (!sessionID || !runtime()) return
    const ticket = ++read
    try {
      const projection = await composition.projection(sessionID, "plan")
      if (ticket !== read || sessionID !== props.sessionID || !runtime()) return
      const value = projection.values.plan as { active?: unknown; pending?: unknown } | undefined
      if (value === undefined || typeof value.active !== "boolean") {
        setPlan(undefined)
        return
      }
      setPlan({ active: value.active, pending: value.pending === true })
    } catch {
      if (ticket === read) setPlan(undefined)
    }
  }

  const scheduleRefresh = (event?: string) => {
    if (event === "part.delta" || event === "attempt.start" || event === "attempt.end") return
    if (refreshTimer !== undefined) return
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      void refresh()
    }, 250)
  }

  createEffect(
    on(
      () => [props.sessionID, runtime()] as const,
      ([sessionID, onRuntime]) => {
        read += 1
        setPlan(undefined)
        if (sessionID && onRuntime) void refresh()
      },
    ),
  )

  createEffect(
    on(
      () => [props.sessionID, runtime()] as const,
      ([sessionID, onRuntime]) => {
        if (!sessionID || !onRuntime) return
        const controller = new AbortController()
        void composition.events(sessionID, scheduleRefresh, controller.signal).catch(() => {})
        onCleanup(() => {
          controller.abort()
          if (refreshTimer !== undefined) {
            clearTimeout(refreshTimer)
            refreshTimer = undefined
          }
        })
      },
    ),
  )

  const exitPlan = async () => {
    const sessionID = props.sessionID
    if (busy() || !sessionID) return
    setBusy(true)
    try {
      const agent = sync.session.get(sessionID)?.agent
      const result = await sdk.client.session.command({
        sessionID,
        command: "plan",
        arguments: "off",
        ...(agent === undefined ? {} : { agent }),
      })
      if (result.error) throw result.error
      await refresh()
    } catch (cause) {
      showToast({
        title: language.t("native.plan.exitFailed"),
        description: cause instanceof Error ? cause.message : String(cause),
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Show when={plan()?.active === true || plan()?.pending === true}>
      <div
        data-native-plan-status
        style={{
          display: "flex",
          "align-items": "center",
          "justify-content": "space-between",
          gap: "8px",
          margin: "0 0 8px",
          padding: "6px 10px",
          "border-radius": "8px",
          background: "var(--octo-surface-subtle, rgba(0,0,0,0.04))",
          "font-size": "12px",
        }}
      >
        <span>{plan()?.pending ? language.t("native.plan.pending") : language.t("native.plan.active")}</span>
        <button
          type="button"
          disabled={busy()}
          onClick={() => void exitPlan()}
          style={{ cursor: busy() ? "default" : "pointer" }}
        >
          {language.t("native.plan.exit")}
        </button>
      </div>
    </Show>
  )
}

export { NativeCollabPanel } from "./collab-panel"
