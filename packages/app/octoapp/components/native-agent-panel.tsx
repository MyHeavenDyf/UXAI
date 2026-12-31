import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js"
import type { JSX } from "solid-js"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { useLanguage } from "@/context/language"
import { showToast } from "@opencode-ai/ui/toast"
import {
  downloadArtifact,
  reasoningTokensFromTrace,
  useRuntimeComposition,
  type RuntimeAgentInstance,
  type RuntimeAgentInstances,
  type RuntimeGoal,
  type RuntimeJob,
  type RuntimeTokenUsage,
  type RuntimeTeamTask,
  type RuntimeTeamTasks,
  type RuntimeTrace,
  type SessionStats,
} from "@/utils/runtime-composition"
import { diffs as normalizeDiffs } from "@/utils/diffs"
import { formatElapsed, redactSensitive } from "./native-agent-text"
import { AgentInspector } from "./agent-task-center/agent-inspector"
import { AgentUsage } from "./agent-task-center/agent-usage"

type GoalView = NonNullable<RuntimeGoal["goal"]>

const OUTPUT_LIMIT = 50_000

/** Keep the newest output tail and count what was dropped from the front. */
const mergeOutputTail = (text: string, omitted: number, chunk: string) => {
  const combined = text + chunk
  if (combined.length <= OUTPUT_LIMIT) return { text: combined, omitted }
  const cut = combined.length - OUTPUT_LIMIT
  return { text: combined.slice(cut), omitted: omitted + cut }
}

type JobStopState = {
  status: "requested" | "confirmed" | "natural" | "unknown" | "error"
  reason?: string
}

type ReadFailures = { team?: string; jobs?: string; files?: string }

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
  const composition = useRuntimeComposition()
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
      } catch {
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
export function NativeGoalBar(props: { sessionID: string }): JSX.Element {
  const composition = useRuntimeComposition()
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

  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  let read = 0
  const scheduleRefresh = () => {
    if (refreshTimer !== undefined) return
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      void refresh()
    }, 300)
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
        if (!sessionID) return
        setGoal(undefined)
        setColdGoal(null)
        setEditing(false)
        setConfirmClear(false)
        setError(undefined)
        setWriteFailure(false)
        setOffline(false)
        // The session metadata can arrive after the page mounts; read the goal
        // again once we know this is a runtime session instead of waiting for
        // the first event on the stream.
        if (onRuntime) void refresh()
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
  const composition = useRuntimeComposition()
  const sync = useSync()
  const language = useLanguage()
  const sdk = useSDK()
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
      const next = await composition.teamTasks(sessionID, sdk.directory)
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
      await composition.teamTaskEnabled(sessionID, enabled, sdk.directory)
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
  const composition = useRuntimeComposition()
  const sync = useSync()
  const sdk = useSDK()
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

type JobEntry = { job: RuntimeJob; sessionID: string }
type FileEntry = { file: string; source: string; sessionID: string; status?: string }

/**
 * M13: the on-demand collaboration panel. It renders only when the session has
 * collaboration data (shared tasks, child members, background jobs or
 * deliverables). A collapsed panel probes once instead of keeping an event
 * subscription alive; expanding loads the full aggregate and subscribes to the
 * root + child sessions. The task board is read-only; the model owns all board
 * writes through DSH tools.
 */
export function NativeCollabPanel(props: {
  sessionID: string
  /** `child` opens a descendant; `parent` returns to the parent session. */
  onOpenSession?: (sessionID: string, kind: "child" | "parent") => void
  onOpenFile?: (file: string) => void
  /** Insert a stable member reference into the parent composer. */
  onReferenceMember?: (member: { sessionID: string; name: string; path: string }) => void
}): JSX.Element {
  const composition = useRuntimeComposition()
  const sync = useSync()
  const sdk = useSDK()
  const language = useLanguage()
  const runtime = createMemo(() => runtimeSession(sync, props.sessionID))
  const [expanded, setExpanded] = createSignal(false)
  const [hasData, setHasData] = createSignal(false)
  const status = createMemo(() => sync.data.session_status[props.sessionID]?.type ?? "idle")
  const [team, setTeam] = createSignal<RuntimeTeamTasks>()
  const [agents, setAgents] = createSignal<RuntimeAgentInstances>()
  const [jobs, setJobs] = createSignal<JobEntry[]>([])
  const [files, setFiles] = createSignal<FileEntry[]>([])
  const [error, setError] = createSignal<string>()
  const [outputs, setOutputs] = createSignal<
    Record<string, { text: string; error?: string; loading?: boolean; next?: number; omitted?: number }>
  >({})
  const [stopping, setStopping] = createSignal<string>()
  const [stopResults, setStopResults] = createSignal<Record<string, JobStopState>>({})
  const [readFailures, setReadFailures] = createSignal<ReadFailures>({})
  const [fileError, setFileError] = createSignal<string>()
  const [interrupting, setInterrupting] = createSignal<string>()
  const [confirmInterrupt, setConfirmInterrupt] = createSignal<string>()
  const [inspected, setInspected] = createSignal<RuntimeAgentInstance>()
  const [inspectedTrace, setInspectedTrace] = createSignal<RuntimeTrace>()
  const [inspectedUsage, setInspectedUsage] = createSignal<{
    usage: RuntimeTokenUsage | null
    stats?: SessionStats
  }>()
  const [inspecting, setInspecting] = createSignal(false)
  const [inspectError, setInspectError] = createSignal<string>()
  let inspectEpoch = 0
  const [shareQueue, setShareQueue] = createSignal<FileEntry[]>()
  const [sharing, setSharing] = createSignal(false)
  const [shareReceipt, setShareReceipt] = createSignal<{ count: number; files: string[] }>()
  const subscribed = new Set<string>()
  let refreshing = false
  let refreshEpoch = 0
  let probeEpoch = 0
  let subscriptionController: AbortController | undefined

  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  const scheduleRefresh = (event?: string) => {
    // Token streaming fires hundreds of events per second; none of them can
    // change the task board, job list or file diffs. Refresh only on structural
    // events so log growth never re-pulls every child's diff.
    if (event === "part.delta" || event === "attempt.start" || event === "attempt.end") return
    if (refreshTimer !== undefined) return
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      void refresh()
    }, 300)
  }

  const listen = (sessionID: string) => {
    const controller = subscriptionController
    if (!controller || controller.signal.aborted || subscribed.has(sessionID)) return
    subscribed.add(sessionID)
    void composition.events(sessionID, scheduleRefresh, controller.signal).catch(() => {})
  }

  // A27: keep an already-open job output growing. DSH emits only job
  // registered/settled session events, so a read-once output would freeze;
  // resume from the returned offset while the output stays open.
  let refreshingOutputs = false
  const refreshOutputs = async () => {
    if (refreshingOutputs) return
    refreshingOutputs = true
    try {
      for (const [jobId, item] of Object.entries(outputs())) {
        if (item.loading || item.next === undefined) continue
        const entry = jobs().find((candidate) => candidate.job.id === jobId)
        if (entry === undefined) continue
        try {
          const result = await composition.jobRead(entry.sessionID, entry.job.id, item.next)
          if (result.live === false) {
            setOutputs((value) => {
              const existing = value[jobId]
              if (existing === undefined) return value
              const reason = language.t("native.panel.waitingConnection")
              if (existing.error === reason) return value
              return { ...value, [jobId]: { ...existing, error: reason } }
            })
            continue
          }
          const text = redactSensitive(result.read?.text ?? "")
          const next = result.read?.next
          setOutputs((value) => {
            const existing = value[jobId]
            if (existing === undefined) return value
            const merged = mergeOutputTail(existing.text, existing.omitted ?? 0, text)
            if (
              merged.text === existing.text &&
              merged.omitted === (existing.omitted ?? 0) &&
              next === existing.next &&
              existing.error === undefined
            ) {
              return value
            }
            return { ...value, [jobId]: { ...existing, ...merged, next, error: undefined } }
          })
        } catch (cause) {
          const reason = message(cause)
          setOutputs((value) => {
            const existing = value[jobId]
            if (existing === undefined || existing.error === reason) return value
            return { ...value, [jobId]: { ...existing, error: reason } }
          })
        }
      }
    } finally {
      refreshingOutputs = false
    }
  }

  const updateVisibility = (failures: ReadFailures) => {
    const members = (agents()?.instances ?? []).filter((item) => item.id !== agents()?.rootID)
    const found =
      (team()?.tasks?.length ?? 0) > 0 ||
      members.length > 0 ||
      jobs().length > 0 ||
      files().length > 0 ||
      team()?.failure !== undefined ||
      failures.team !== undefined ||
      failures.jobs !== undefined ||
      failures.files !== undefined
    setHasData(found)
  }

  /**
   * A collapsed panel only needs to know whether it has anything to show.
   * This is a one-shot read, not an event subscription: the root's shared
   * tasks and child members are enough to decide in most cases; only when
   * those are empty do we read the root's jobs and changed files.
   */
  const probe = async () => {
    const requestedSession = props.sessionID
    if (!runtime() || !requestedSession || expanded()) return
    const ticket = ++probeEpoch
    const current = () => ticket === probeEpoch && props.sessionID === requestedSession && runtime()
    try {
      const [teamResult, agentResult] = await Promise.allSettled([
        composition.teamTasks(requestedSession, sdk.directory),
        composition.agentInstances(requestedSession),
      ])
      if (!current()) return
      let failed = false
      if (teamResult.status === "fulfilled") setTeam(teamResult.value)
      else failed = true
      const family = agentResult.status === "fulfilled" ? agentResult.value : undefined
      if (family) setAgents(family)
      else failed = true
      const tasks = teamResult.status === "fulfilled" ? teamResult.value.tasks ?? [] : []
      const members = (family?.instances ?? []).filter((item) => item.id !== family?.rootID)
      if (tasks.length > 0 || members.length > 0) {
        setHasData(true)
        return
      }
      const jobsResult = await composition.jobs(requestedSession).catch(() => {
        failed = true
        return undefined
      })
      if (!current()) return
      if (jobsResult?.live !== false) {
        const entries = (jobsResult?.jobs ?? []).map((job) => ({ job, sessionID: requestedSession }))
        setJobs(entries)
        if (entries.length > 0) {
          setHasData(true)
          return
        }
      }
      const diff = await sdk.client.session
        .diff({ sessionID: requestedSession, directory: sdk.directory })
        .catch(() => {
          failed = true
          return undefined
        })
      if (!current()) return
      const entries: FileEntry[] = normalizeDiffs(diff?.data).map((item) => ({
        file: item.file,
        source: requestedSession,
        sessionID: requestedSession,
        ...(item.status === undefined ? {} : { status: item.status }),
      }))
      setFiles(entries)
      if (entries.length > 0) {
        setHasData(true)
        return
      }
      if (!failed) setHasData(false)
    } catch {
      // A transient read failure keeps the last visibility decision. Expanding
      // the panel performs the full read and reports the failure there.
    }
  }

  const refresh = async () => {
    const requestedSession = props.sessionID
    if (!runtime() || !expanded() || refreshing) return
    const epoch = refreshEpoch
    refreshing = true
    try {
      const failures: ReadFailures = {}
      const [teamResult, agentResult] = await Promise.allSettled([
        composition.teamTasks(requestedSession, sdk.directory),
        composition.agentInstances(requestedSession),
      ])
      if (epoch !== refreshEpoch || props.sessionID !== requestedSession) return
      if (teamResult.status === "fulfilled") setTeam(teamResult.value)
      else failures.team = message(teamResult.reason)
      const family = agentResult.status === "fulfilled" ? agentResult.value : undefined
      if (family) setAgents(family)
      if (agentResult.status === "rejected") {
        // Without the family we cannot tell which child sessions should be
        // read. Keep the previous aggregate instead of presenting a root-only
        // list as if the children and their jobs had disappeared.
        failures.jobs = message(agentResult.reason)
        failures.files = message(agentResult.reason)
      } else {
        const children = family?.instances ?? []
        const sources = [
          ...new Set([
            requestedSession,
            ...children.map((item) => item.productSessionID).filter((id): id is string => Boolean(id)),
          ]),
        ]
        const jobResults = await Promise.allSettled(sources.map((id) => composition.jobs(id)))
        if (epoch !== refreshEpoch || props.sessionID !== requestedSession) return
        const jobFailure = jobResults.find(
          (result): result is PromiseRejectedResult => result.status === "rejected",
        )
        if (jobFailure) {
          failures.jobs = message(jobFailure.reason)
        } else {
          const allJobs: JobEntry[] = []
          const seenJobs = new Set<string>()
          jobResults.forEach((result, index) => {
            if (result.status !== "fulfilled" || result.value.live === false) return
            const sessionID = sources[index] ?? requestedSession
            for (const job of result.value.jobs ?? []) {
              if (seenJobs.has(job.id)) continue
              seenJobs.add(job.id)
              allJobs.push({ job, sessionID })
            }
          })
          setJobs(allJobs)
        }

        const diffResults = await Promise.allSettled(
          sources.map((id) => sdk.client.session.diff({ sessionID: id, directory: sdk.directory })),
        )
        if (epoch !== refreshEpoch || props.sessionID !== requestedSession) return
        const diffFailure = diffResults.find(
          (result): result is PromiseRejectedResult => result.status === "rejected",
        )
        if (diffFailure) {
          failures.files = message(diffFailure.reason)
        } else {
          const byFile = new Map<string, FileEntry>()
          diffResults.forEach((result, index) => {
            if (result.status !== "fulfilled") return
            const sourceSession = sources[index] ?? requestedSession
            const source =
              children.find((item) => item.productSessionID === sourceSession)?.title ??
              children.find((item) => item.productSessionID === sourceSession)?.agent ??
              sourceSession
            for (const diff of normalizeDiffs(result.value.data)) {
              const existing = byFile.get(diff.file)
              if (existing === undefined) {
                byFile.set(diff.file, {
                  file: diff.file,
                  source,
                  sessionID: sourceSession,
                  ...(diff.status === undefined ? {} : { status: diff.status }),
                })
              }
            }
          })
          setFiles([...byFile.values()])
        }

        // New team members can appear after the panel opened; subscribe to
        // them so their later events keep this aggregate current.
        for (const item of children) {
          if (item.productSessionID) listen(item.productSessionID)
        }
      }
      void refreshOutputs()
      setReadFailures(failures)
      setError(failures.team ?? failures.jobs ?? failures.files)
      updateVisibility(failures)
    } catch (cause) {
      if (props.sessionID === requestedSession) {
        setReadFailures({ team: message(cause) })
        setError(message(cause))
        setHasData(true)
      }
    } finally {
      refreshing = false
      // A session switch or effect rerun during an in-flight refresh leaves
      // the new generation with no data unless the stale pass hands off once.
      if (props.sessionID !== requestedSession || epoch !== refreshEpoch) void refresh()
    }
  }

  // A session switch resets the aggregate and the visibility decision. While
  // collapsed the panel only probes for data; expanding loads the full
  // aggregate and keeps a subscription alive until collapse or switch.
  createEffect(
    on(
      () => [props.sessionID, runtime()] as const,
      ([id, onRuntime]) => {
        refreshEpoch += 1
        probeEpoch += 1
        subscriptionController?.abort()
        subscriptionController = undefined
        subscribed.clear()
        setTeam(undefined)
        setAgents(undefined)
        setJobs([])
        setFiles([])
        setOutputs({})
        setFileError(undefined)
        setError(undefined)
        setStopping(undefined)
        setStopResults({})
        setReadFailures({})
        setInterrupting(undefined)
        setConfirmInterrupt(undefined)
        setShareQueue(undefined)
        setSharing(false)
        setShareReceipt(undefined)
        setHasData(false)
        if (!id || !onRuntime || expanded()) return
        void probe()
      },
    ),
  )

  createEffect(
    on(
      () => [props.sessionID, expanded(), runtime()] as const,
      ([id, open, onRuntime]) => {
        refreshEpoch += 1
        subscriptionController?.abort()
        subscriptionController = undefined
        subscribed.clear()
        if (!id || !open || !onRuntime) return
        subscriptionController = new AbortController()
        listen(id)
        void refresh()
        onCleanup(() => {
          refreshEpoch += 1
          subscriptionController?.abort()
          subscriptionController = undefined
          if (refreshTimer !== undefined) {
            clearTimeout(refreshTimer)
            refreshTimer = undefined
          }
        })
      },
    ),
  )

  // A status change is the cheap cue that a turn may have created tasks,
  // members, jobs or files. While a turn is running it can also create them
  // without changing status, so keep one root-session structural listener
  // while collapsed and busy. It only probes structure (never diffs or logs),
  // is debounced, and is aborted as soon as the panel expands or the turn ends.
  createEffect(
    on(
      () => status(),
      () => {
        if (!props.sessionID || !runtime() || expanded()) return
        void probe()
      },
      { defer: true },
    ),
  )

  let collapsedController: AbortController | undefined
  let collapsedProbeTimer: ReturnType<typeof setTimeout> | undefined
  createEffect(
    on(
      () => [props.sessionID, expanded(), runtime(), status()] as const,
      ([id, open, onRuntime, state]) => {
        collapsedController?.abort()
        collapsedController = undefined
        if (collapsedProbeTimer !== undefined) {
          clearTimeout(collapsedProbeTimer)
          collapsedProbeTimer = undefined
        }
        if (!id || open || !onRuntime || state !== "busy") return
        const controller = new AbortController()
        collapsedController = controller
        const scheduleProbe = (event?: string) => {
          if (event === "part.delta" || event === "attempt.start" || event === "attempt.end") return
          if (collapsedProbeTimer !== undefined) return
          collapsedProbeTimer = setTimeout(() => {
            collapsedProbeTimer = undefined
            void probe()
          }, 300)
        }
        void composition.events(id, scheduleProbe, controller.signal).catch(() => {})
        onCleanup(() => {
          controller.abort()
          if (collapsedController === controller) collapsedController = undefined
          if (collapsedProbeTimer !== undefined) {
            clearTimeout(collapsedProbeTimer)
            collapsedProbeTimer = undefined
          }
        })
      },
    ),
  )

  const outputPolling = createMemo(() => {
    if (!expanded()) return false
    const open = Object.keys(outputs())
    if (open.length === 0) return false
    const byID = new Map(jobs().map((entry) => [entry.job.id, entry]))
    return open.some((id) => {
      const item = outputs()[id]
      if (item === undefined) return false
      const entry = byID.get(id)
      if (entry === undefined) return false
      // A settled job is read once by refresh(); polling must stop instead of
      // re-reading the same final offset forever.
      return entry.job.status === "running" || entry.job.status === "stopping"
    })
  })
  createEffect(() => {
    if (!outputPolling()) return
    const timer = setInterval(() => void refreshOutputs(), 1000)
    onCleanup(() => clearInterval(timer))
  })

  const childMembers = createMemo(() =>
    (agents()?.instances ?? []).filter((item) => item.id !== agents()?.rootID),
  )
  const memberPath = (instance: RuntimeAgentInstance) => {
    const family = agents()?.instances ?? []
    const parts: string[] = []
    const seen = new Set<string>()
    let current: RuntimeAgentInstance | undefined = instance
    while (current && !seen.has(current.id)) {
      seen.add(current.id)
      parts.unshift(current.title ?? current.agent ?? current.id)
      const parent: string | undefined = current.parentDSHSessionID
      current = parent ? family.find((item) => item.id === `dsh:${parent}`) : undefined
    }
    return parts.join("/")
  }
  const running = createMemo(() => childMembers().filter((item) => item.running === true).length)
  const taskCount = createMemo(() => team()?.tasks?.length ?? 0)
  const jobCount = createMemo(() => jobs().length)
  const currentInstance = createMemo(() =>
    (agents()?.instances ?? []).find((item) => item.id === agents()?.requestedID),
  )
  const parentSession = createMemo(() => {
    const parent = currentInstance()?.parentDSHSessionID
    if (!parent) return undefined
    return (agents()?.instances ?? []).find((item) => item.id === `dsh:${parent}`)?.productSessionID
  })
  const unfinishedTasks = createMemo(
    () => (team()?.tasks ?? []).filter((task) => task.status === "pending" || task.status === "in_progress").length,
  )

  const toggleOutput = async (entry: JobEntry) => {
    const current = outputs()[entry.job.id]
    if (current && !current.loading) {
      setOutputs((value) => {
        const next = { ...value }
        delete next[entry.job.id]
        return next
      })
      return
    }
    setOutputs((value) => ({ ...value, [entry.job.id]: { text: "", loading: true } }))
    try {
      const result = await composition.jobRead(entry.sessionID, entry.job.id, 0)
      if (result.live === false) throw new Error(language.t("native.panel.waitingConnection"))
      const merged = mergeOutputTail("", 0, redactSensitive(result.read?.text ?? ""))
      setOutputs((value) => ({
        ...value,
        [entry.job.id]: { ...merged, next: result.read?.next },
      }))
    } catch (cause) {
      setOutputs((value) => ({ ...value, [entry.job.id]: { text: "", error: message(cause) } }))
    }
  }

  type JobWait =
    | { kind: "finished"; job: RuntimeJob }
    | { kind: "timeout" }
    | { kind: "read-failed"; reason: string }
    | { kind: "unknown"; reason: string }

  const waitForJob = async (entry: JobEntry): Promise<JobWait> => {
    for (let attempt = 0; attempt < 12; attempt++) {
      let result
      try {
        result = await composition.jobs(entry.sessionID)
      } catch (cause) {
        return { kind: "read-failed", reason: message(cause) }
      }
      if (result.live === false) {
        return { kind: "unknown", reason: language.t("native.panel.waitingConnection") }
      }
      const job = result.jobs?.find((item) => item.id === entry.job.id)
      if (!job) return { kind: "unknown", reason: language.t("native.jobs.none") }
      if (job.status === "completed" || job.status === "failed" || job.status === "killed") {
        return { kind: "finished", job }
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    return { kind: "timeout" }
  }

  const setStopResult = (jobId: string, result: JobStopState) => {
    setStopResults((value) => ({ ...value, [jobId]: result }))
  }

  const stopText = (result: JobStopState) => {
    if (result.status === "requested") return language.t("native.jobs.stopRequested")
    if (result.status === "confirmed") return language.t("native.jobs.stopConfirmed")
    if (result.status === "natural") return language.t("native.jobs.stopNatural")
    if (result.status === "error") {
      return language.t("native.jobs.stopError", { reason: result.reason ?? "" })
    }
    return language.t("native.jobs.stopUnknown")
  }

  const outputText = (jobId: string) => {
    const item = outputs()[jobId]
    if (item === undefined) return ""
    if (item.loading) return language.t("native.panel.waitingConnection")
    if (item.error !== undefined) return item.error
    const prefix =
      item.omitted === undefined
        ? ""
        : `${language.t("native.jobs.outputOmitted", { count: item.omitted })}\n`
    return prefix + item.text
  }

  const stopJob = async (entry: JobEntry) => {
    setStopping(entry.job.id)
    setError(undefined)
    setStopResult(entry.job.id, { status: "requested" })
    try {
      const outcome = await composition.jobKill(entry.sessionID, entry.job.id)
      if (outcome.outcome === "already-finished") {
        setStopResult(entry.job.id, { status: "natural" })
      } else if (outcome.outcome === "requested") {
        const wait = await waitForJob(entry)
        if (wait.kind === "finished") {
          setStopResult(entry.job.id, { status: wait.job.status === "killed" ? "confirmed" : "natural" })
        } else if (wait.kind === "timeout") {
          setStopResult(entry.job.id, { status: "unknown" })
        } else if (wait.kind === "read-failed") {
          setStopResult(entry.job.id, { status: "error", reason: wait.reason })
        } else {
          setStopResult(entry.job.id, { status: "unknown" })
        }
      } else {
        setStopResult(entry.job.id, {
          status: "error",
          reason: `unexpected job stop outcome: ${String(outcome.outcome)}`,
        })
      }
      await refresh()
    } catch (cause) {
      setStopResult(entry.job.id, { status: "error", reason: message(cause) })
      setError(message(cause))
    } finally {
      setStopping(undefined)
    }
  }

  const checkFile = async (file: string) => {
    const result = await sdk.client.file.read({ path: file, directory: sdk.directory })
    if (!result.data) throw new Error("empty file")
    return result.data
  }

  const previewFile = async (file: string) => {
    setFileError(undefined)
    try {
      await checkFile(file)
      props.onOpenFile?.(file)
    } catch {
      setFileError(language.t("native.deliverables.missing"))
    }
  }

  const exportFile = async (file: string) => {
    setFileError(undefined)
    try {
      const data = await checkFile(file)
      const name = file.split(/[/\\]/).pop() ?? file
      if (data.type === "binary") {
        const binary = atob(data.content)
        const bytes = new Uint8Array(binary.length)
        for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
        downloadArtifact(name, new Blob([bytes]))
        return
      }
      downloadArtifact(name, new Blob([data.content], { type: "text/plain;charset=utf-8" }))
    } catch {
      setFileError(language.t("native.deliverables.missing"))
    }
  }

  const openShare = (entry: FileEntry) => {
    setFileError(undefined)
    setShareReceipt(undefined)
    setShareQueue([entry])
  }

  const cancelShare = () => {
    if (sharing()) return
    setFileError(undefined)
    setShareQueue(undefined)
  }

  const confirmShare = async () => {
    const selected = shareQueue()
    if (selected === undefined || selected.length === 0 || sharing()) return
    setSharing(true)
    setFileError(undefined)
    try {
      // Re-check access at confirmation time, not only when the list was
      // rendered. A missing or removed deliverable sends nothing.
      for (const entry of selected) {
        const current = files().find((file) => file.file === entry.file && file.sessionID === entry.sessionID)
        if (current === undefined) throw new Error(language.t("native.deliverables.missing"))
        await checkFile(current.file)
      }
      const receipt = await composition.shareDeliverables(
        props.sessionID,
        selected.map((entry) => ({ sessionID: entry.sessionID, path: entry.file })),
      )
      setShareReceipt({ count: receipt.count, files: receipt.files.map((file) => file.path) })
      setShareQueue(undefined)
    } catch (cause) {
      setFileError(message(cause))
    } finally {
      setSharing(false)
    }
  }

  const interrupt = async (instance: RuntimeAgentInstance) => {
    const target = instance.productSessionID ?? instance.id
    setInterrupting(instance.id)
    setError(undefined)
    try {
      await composition.interruptSubagent(props.sessionID, target)
      await refresh()
    } catch (cause) {
      setError(message(cause))
    } finally {
      setInterrupting(undefined)
    }
  }

  const inspectMember = async (instance: RuntimeAgentInstance) => {
    const ticket = ++inspectEpoch
    setInspected(instance)
    setInspectedTrace(undefined)
    setInspectedUsage(undefined)
    setInspectError(undefined)
    setInspecting(true)
    try {
      const traceID =
        instance.productSessionID ?? (instance.id.startsWith("dsh:") ? instance.id.slice(4) : instance.id)
      const usageID = instance.id.startsWith("dsh:") ? instance.id.slice(4) : instance.id
      const [trace, usage] = await Promise.all([
        composition.trace(traceID),
        composition.usage(usageID),
      ])
      if (ticket !== inspectEpoch) return
      setInspectedTrace(trace)
      setInspectedUsage({ usage: usage.usage })
    } catch (cause) {
      if (ticket !== inspectEpoch) return
      setInspectError(message(cause))
    } finally {
      if (ticket === inspectEpoch) setInspecting(false)
    }
  }

  return (
    <Show when={runtime() && hasData()}>
      <div
        data-native-collab-panel
        style={{
          margin: "0 0 8px 0",
          "border-radius": "12px",
          border: "1px solid var(--octo-border-default, #E5E7EB)",
          background: "var(--octo-surface-page, #fff)",
          "box-shadow": "0 1px 2px rgba(0,0,0,0.04)",
          "font-size": "12px",
        }}
      >
        <div style={{ display: "flex", "align-items": "center", gap: "8px", padding: "6px 10px" }}>
          <button
            type="button"
            data-native-collab-toggle
            aria-expanded={expanded()}
            title={language.t("native.collab.hint")}
            onClick={() => setExpanded((value) => !value)}
            style={{ "font-weight": 600 }}
          >
            {language.t("native.collab.title")}
          </button>
          <Show when={running() > 0}>
            <span data-native-collab-running>{language.t("native.collab.running", { count: running() })}</span>
          </Show>
          <Show when={taskCount() > 0}>
            <span data-native-collab-tasks>{language.t("native.collab.tasks", { count: taskCount() })}</span>
          </Show>
          <Show when={jobCount() > 0}>
            <span data-native-collab-jobs>{language.t("native.collab.jobs", { count: jobCount() })}</span>
          </Show>
          <Show when={files().length > 0}>
            <span data-native-collab-deliverables>
              {language.t("native.collab.deliverables", { count: files().length })}
            </span>
          </Show>
          <Show when={expanded()}>
            <button type="button" data-native-collab-refresh onClick={() => void refresh()}>
              {language.t("native.panel.refresh")}
            </button>
          </Show>
          <Show when={parentSession()}>
            <button
              type="button"
              data-native-collab-back
              onClick={() => props.onOpenSession?.(parentSession()!, "parent")}
            >
              {language.t("native.team.back")}
            </button>
          </Show>
        </div>

        <Show when={expanded()}>
          <div style={{ padding: "0 10px 10px 10px", display: "flex", "flex-direction": "column", gap: "10px" }}>
            <Show when={error()}>
              <div role="alert" style={{ color: "var(--octo-danger, #d93025)" }}>
                {error()}
              </div>
            </Show>

            <section data-native-collab-section="team">
              <div style={{ "font-weight": 600 }}>{language.t("native.team.tasks")}</div>
              <Show when={team()?.live === false}>
                <div>{language.t("native.panel.waitingConnection")}</div>
              </Show>
              <Show when={team()?.failure}>
                <div role="alert" style={{ color: "var(--octo-danger, #d93025)" }}>
                  {language.t("native.team.failure", { reason: team()!.failure ?? "" })}
                </div>
              </Show>
              <Show when={team()?.enabled === false}>
                <div>{language.t("native.team.closed")}</div>
              </Show>
              <For
                each={team()?.tasks ?? []}
                fallback={<Show when={!readFailures().team}><div>{language.t("native.team.noTasks")}</div></Show>}
              >
                {(task: RuntimeTeamTask) => (
                  <div data-native-team-task style={{ padding: "4px 0", "border-bottom": "1px solid rgba(0,0,0,0.05)" }}>
                    <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap" }}>
                      <span>{task.subject}</span>
                      <span style={{ color: "var(--octo-text-secondary, #666)" }}>{task.status}</span>
                      <Show when={task.ownerName ?? task.ownerId}>
                        <span style={{ color: "var(--octo-text-secondary, #666)" }}>
                          {task.ownerName ?? task.ownerId}
                        </span>
                      </Show>
                    </div>
                    <Show when={task.blockedBy.length > 0}>
                      <div style={{ color: "var(--octo-warning, #b26a00)" }}>
                        {language.t("native.team.blockedBy", { ids: task.blockedBy.join(", ") })}
                      </div>
                    </Show>
                    <Show when={task.writeScopeWarnings.length > 0}>
                      <div style={{ color: "var(--octo-warning, #b26a00)" }}>
                        {language.t("native.team.overlap", { warnings: task.writeScopeWarnings.join("; ") })}
                      </div>
                    </Show>
                  </div>
                )}
              </For>
            </section>

            <section data-native-collab-section="members">
              <div style={{ "font-weight": 600 }}>{language.t("native.team.members")}</div>
              <For each={childMembers()}>
                {(instance: RuntimeAgentInstance) => (
                  <div data-native-team-member style={{ padding: "4px 0", "border-bottom": "1px solid rgba(0,0,0,0.05)" }}>
                    <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap", "align-items": "center" }}>
                      <span>{instance.title ?? instance.agent ?? instance.id}</span>
                      <span style={{ color: "var(--octo-text-secondary, #666)" }}>{instance.status}</span>
                      <Show when={instance.currentTask}>
                        <span>{instance.currentTask!.subject}</span>
                      </Show>
                      <Show when={instance.startedAt !== undefined}>
                        <span style={{ color: "var(--octo-text-tertiary, #999)" }}>
                          {formatElapsed(instance.startedAt, instance.finishedAt)}
                        </span>
                      </Show>
                      <Show when={instance.productSessionID}>
                        <button
                          type="button"
                          data-native-team-inspect
                          onClick={() => void inspectMember(instance)}
                        >
                          {language.t("native.team.inspect")}
                        </button>
                      </Show>
                      <Show when={instance.productSessionID && props.onReferenceMember}>
                        <button
                          type="button"
                          data-native-team-reference
                          title={language.t("native.team.referenceHint")}
                          onClick={() =>
                            props.onReferenceMember?.({
                              sessionID: instance.productSessionID!,
                              name: instance.title ?? instance.agent ?? instance.id,
                              path: memberPath(instance),
                            })
                          }
                        >
                          {language.t("native.team.reference")}
                        </button>
                      </Show>
                      <Show when={instance.productSessionID && props.onOpenSession}>
                        <button
                          type="button"
                          data-native-team-enter
                          onClick={() => props.onOpenSession?.(instance.productSessionID!, "child")}
                        >
                          {language.t("native.team.enter")}
                        </button>
                      </Show>
                      <Show when={instance.running === true}>
                        <button
                          type="button"
                          data-native-team-interrupt
                          disabled={interrupting() === instance.id}
                          onClick={() => setConfirmInterrupt(instance.id)}
                        >
                          {language.t("native.team.interrupt")}
                        </button>
                      </Show>
                      <Show when={confirmInterrupt() === instance.id}>
                        <div
                          data-native-team-interrupt-confirm
                          style={{
                            display: "flex",
                            "align-items": "center",
                            gap: "6px",
                            "flex-wrap": "wrap",
                            padding: "4px 6px",
                            "border-radius": "6px",
                            background: "rgba(0,0,0,0.03)",
                          }}
                        >
                          <span>
                            {language.t("native.team.interruptConfirm", {
                              name: instance.title ?? instance.agent ?? instance.id,
                            })}
                          </span>
                          <button
                            type="button"
                            disabled={interrupting() === instance.id}
                            onClick={() => {
                              setConfirmInterrupt(undefined)
                              void interrupt(instance)
                            }}
                          >
                            {language.t("native.team.interrupt")}
                          </button>
                          <button type="button" onClick={() => setConfirmInterrupt(undefined)}>
                            {language.t("common.cancel")}
                          </button>
                        </div>
                      </Show>
                    </div>
                  </div>
                )}
              </For>
            </section>

            <section data-native-collab-section="jobs">
              <div style={{ "font-weight": 600 }}>{language.t("native.jobs.title")}</div>
              <For
                each={jobs()}
                fallback={<Show when={!readFailures().jobs}><div>{language.t("native.jobs.none")}</div></Show>}
              >
                {(entry: JobEntry) => (
                  <div data-native-job style={{ padding: "4px 0", "border-bottom": "1px solid rgba(0,0,0,0.05)" }}>
                    <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap", "align-items": "center" }}>
                      <span>{entry.job.label}</span>
                      <span style={{ color: "var(--octo-text-secondary, #666)" }}>{entry.job.status}</span>
                      <span style={{ color: "var(--octo-text-tertiary, #999)" }}>
                        {formatElapsed(entry.job.startedAt, entry.job.finishedAt)}
                      </span>
                      <Show when={entry.job.exitCode !== undefined}>
                        <span>{language.t("native.jobs.exit", { code: entry.job.exitCode! })}</span>
                      </Show>
                      <Show when={entry.job.owner}>
                        <span data-native-job-owner style={{ color: "var(--octo-text-secondary, #666)" }}>
                          {language.t("native.jobs.owner", { owner: entry.job.owner! })}
                        </span>
                      </Show>
                      <Show when={entry.job.detail}>
                        <span
                          data-native-job-detail
                          title={entry.job.detail}
                          style={{
                            color: "var(--octo-text-tertiary, #999)",
                            "max-width": "280px",
                            overflow: "hidden",
                            "text-overflow": "ellipsis",
                            "white-space": "nowrap",
                          }}
                        >
                          {language.t("native.jobs.detail", { detail: entry.job.detail! })}
                        </span>
                      </Show>
                      <Show when={stopResults()[entry.job.id]}>
                        {(result) => (
                          <span
                            data-native-job-stop-status
                            style={{ color: "var(--octo-text-secondary, #666)" }}
                          >
                            {stopText(result())}
                          </span>
                        )}
                      </Show>
                      <button
                        type="button"
                        data-native-job-output
                        disabled={outputs()[entry.job.id]?.loading === true}
                        onClick={() => void toggleOutput(entry)}
                      >
                        {outputs()[entry.job.id]
                          ? language.t("native.jobs.hideOutput")
                          : language.t("native.jobs.output")}
                      </button>
                      <Show when={entry.job.status === "running" || entry.job.status === "stopping"}>
                        <button
                          type="button"
                          data-native-job-stop
                          disabled={stopping() === entry.job.id}
                          onClick={() => void stopJob(entry)}
                        >
                          {stopping() === entry.job.id
                            ? language.t("native.jobs.stopping")
                            : language.t("native.jobs.stop")}
                        </button>
                      </Show>
                    </div>
                    <Show when={outputs()[entry.job.id]}>
                      <pre
                        data-native-job-output-text
                        style={{
                          "max-height": "160px",
                          overflow: "auto",
                          "white-space": "pre-wrap",
                          "word-break": "break-word",
                          "margin-top": "4px",
                        }}
                      >
                        {outputText(entry.job.id)}
                      </pre>
                    </Show>
                  </div>
                )}
              </For>
            </section>

            <section data-native-collab-section="deliverables">
              <div style={{ "font-weight": 600 }}>{language.t("native.deliverables.title")}</div>
              <Show when={unfinishedTasks() > 0}>
                <div style={{ color: "var(--octo-warning, #b26a00)" }}>
                  {language.t("native.deliverables.unfinished", { count: unfinishedTasks() })}
                </div>
              </Show>
              <For
                each={files()}
                fallback={<Show when={!readFailures().files}><div>{language.t("native.deliverables.none")}</div></Show>}
              >
                {(entry: FileEntry) => (
                  <div data-native-deliverable style={{ padding: "4px 0", "border-bottom": "1px solid rgba(0,0,0,0.05)" }}>
                    <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap", "align-items": "center" }}>
                      <span>{entry.file}</span>
                      <span style={{ color: "var(--octo-text-secondary, #666)" }}>
                        {language.t("native.deliverables.source", { source: entry.source })}
                      </span>
                      <span style={{ color: "var(--octo-text-tertiary, #999)" }}>
                        {language.t("native.deliverables.unverified")}
                      </span>
                      <button type="button" data-native-deliverable-preview onClick={() => void previewFile(entry.file)}>
                        {language.t("native.deliverables.preview")}
                      </button>
                      <button type="button" data-native-deliverable-export onClick={() => void exportFile(entry.file)}>
                        {language.t("native.deliverables.export")}
                      </button>
                      <button
                        type="button"
                        disabled={sharing()}
                        data-native-deliverable-share
                        onClick={() => openShare(entry)}
                      >
                        {language.t("native.deliverables.share")}
                      </button>
                    </div>
                  </div>
                )}
              </For>
              <Show when={shareQueue()}>
                <div
                  data-native-share-confirm
                  style={{
                    margin: "6px 0",
                    padding: "8px",
                    border: "1px solid var(--octo-border-default, #E5E7EB)",
                    "border-radius": "8px",
                    background: "var(--octo-surface-soft, #F8FAFC)",
                  }}
                >
                  <div style={{ "font-weight": 600 }}>{language.t("native.deliverables.shareConfirm")}</div>
                  <div style={{ color: "var(--octo-text-secondary, #666)" }}>
                    {language.t("native.deliverables.shareScope")}
                  </div>
                  <ul style={{ margin: "4px 0", padding: "0 0 0 18px" }}>
                    <For each={shareQueue() ?? []}>
                      {(entry) => (
                        <li data-native-share-file>
                          {entry.file}
                        </li>
                      )}
                    </For>
                  </ul>
                  <div style={{ display: "flex", gap: "6px" }}>
                    <button
                      type="button"
                      disabled={sharing()}
                      data-native-share-confirm-action
                      onClick={() => void confirmShare()}
                    >
                      {language.t("native.deliverables.shareConfirmAction")}
                    </button>
                    <button
                      type="button"
                      disabled={sharing()}
                      data-native-share-cancel
                      onClick={cancelShare}
                    >
                      {language.t("common.cancel")}
                    </button>
                  </div>
                </div>
              </Show>
              <Show when={shareReceipt()}>
                {(receipt) => (
                  <div role="status" data-native-share-receipt>
                    {language.t("native.deliverables.shareSent", { count: receipt().count })}: {receipt().files.join(", ")}
                  </div>
                )}
              </Show>
              <Show when={fileError()}>
                <div role="alert" data-native-deliverable-error style={{ color: "var(--octo-danger, #d93025)" }}>
                  {fileError()}
                </div>
              </Show>
            </section>

            <Show when={inspected()}>
              {(instance) => (
                <div
                  data-native-member-inspector
                  style={{
                    margin: "8px 0 0 0",
                    "border-top": "1px solid var(--octo-border-divider, rgba(0,0,0,0.10))",
                    "padding-top": "8px",
                  }}
                >
                  <AgentInspector
                    instance={instance()}
                    trace={inspectedTrace()}
                    requestedModel={
                      (instance().productSessionID
                        ? sync.session.get(instance().productSessionID!)?.model
                        : undefined) ?? sync.session.get(props.sessionID)?.model
                    }
                    loading={inspecting()}
                    error={inspectError()}
                    onClose={() => {
                      inspectEpoch += 1
                      setInspected(undefined)
                      setInspectedTrace(undefined)
                      setInspectedUsage(undefined)
                      setInspectError(undefined)
                    }}
                  />
                  <AgentUsage
                    usage={inspectedUsage()?.usage}
                    stats={inspectedUsage()?.stats}
                    reasoningTokens={inspectedTrace() ? reasoningTokensFromTrace(inspectedTrace()) : undefined}
                    loading={inspecting()}
                    error={inspectError()}
                    t={language.t}
                  />
                </div>
              )}
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  )
}
