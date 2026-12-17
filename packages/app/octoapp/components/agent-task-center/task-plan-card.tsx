import { For, Show, createMemo, createSignal } from "solid-js"
import {
  acceptanceText,
  formatElapsed,
  latestMilestones,
  needsSignOff,
  planIsActive,
  planProgress,
  stepElapsed,
  stepNeedsConfirmation,
  stepOrphaned,
  stepStatusText,
  type AgentTaskPlan,
  type AgentTaskStep,
} from "@/context/agent-task"
import type { RuntimePlan, RuntimeStep } from "./plan-runtime"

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
 * Why the plan cannot continue on its own (M8-07). `route-unknown` is the
 * only reason the server records today: the session never recorded the route
 * it runs on, so nothing may fall back to a default model.
 */
export function blockedText(blocked: { reason: string; at: number }) {
  if (blocked.reason === "route-unknown") return "需要重新发起：会话没有记录运行路由，先发送一条消息后再继续。"
  return `需要人工处理：${blocked.reason}`
}

export function TaskPlanCard(props: {
  plan: AgentTaskPlan
  busy?: boolean
  /** What the in-flight operator action is, e.g. "取消中…": a transition is not a state change yet. */
  pending?: string
  compact?: boolean
  /** Nested inside the composer dock: the dock's summary row carries the status and refresh. */
  inline?: boolean
  error?: string
  onRefresh?: () => void
  onContinue?: () => void
  onCancel?: () => void
  onPause?: () => void
  onForce?: (stepId: string) => void
  onApprove?: (stepId: string, input: { approver: string; detail?: string; passed?: boolean }) => void
}) {
  const progress = createMemo(() => planProgress(props.plan))
  const active = createMemo(() => planIsActive(props.plan))
  const paused = createMemo(() => props.plan.paused === true)
  /**
   * Lifecycle phase reported by the server. `pausing`/`resuming` mean the
   * operator asked for a change whose stop could not be confirmed: nothing may
   * be requeued or re-claimed until it settles, so continue stays disabled.
   */
  const phase = createMemo(() => (props.plan as RuntimePlan).phase)
  /** `cancelling` is the same unconfirmed stop for a cancel (M8-04): not final. */
  const transitioning = createMemo(() => phase() === "pausing" || phase() === "resuming" || phase() === "cancelling")
  const cancelling = createMemo(() => phase() === "cancelling")
  /** The plan cannot continue on its own and needs the user (M8-07). */
  const blocked = createMemo(() => (props.plan as RuntimePlan).blocked)
  /** Steps whose executor finished, whether or not the verdict is in. */
  const executed = createMemo(() => props.plan.steps.filter((step) => step.status === "succeeded").length)
  const milestones = createMemo(() => latestMilestones(props.plan))
  const [approveStep, setApproveStep] = createSignal<string>()
  const [approver, setApprover] = createSignal("")
  const [detail, setDetail] = createSignal("")

  const submitApproval = (passed: boolean) => {
    const stepId = approveStep()
    if (!stepId || !approver().trim()) return
    props.onApprove?.(stepId, {
      approver: approver().trim(),
      ...(detail().trim() ? { detail: detail().trim() } : {}),
      passed,
    })
    setApproveStep(undefined)
    setDetail("")
  }

  /** Queued steps that can still run; dead branches are counted separately so "等待" never hides them. */
  const runnable = createMemo(() => props.plan.steps.filter((step) => step.status === "queued" && !step.blocked).length)
  const dead = createMemo(() => props.plan.steps.filter((step) => step.status === "queued" && step.blocked).length)

  /** A side-effect step waiting for confirmation gates the plan: it becomes the primary action. */
  const confirmSteps = createMemo(() => props.plan.steps.filter((step) => stepNeedsConfirmation(step)))
  const confirmStep = createMemo(() => confirmSteps()[0])
  const canPause = createMemo(
    () => Boolean(props.onPause) && !paused() && !transitioning() && props.plan.counts.running > 0,
  )
  const canCancel = createMemo(() => Boolean(props.onCancel) && (active() || paused()))
  /**
   * Pause and continue are one control seen from two states: while steps are
   * running the button pauses, otherwise it continues (a paused plan resumes,
   * a plan with nothing in flight gets the session to claim its queued steps).
   */
  const canResume = createMemo(
    () => Boolean(props.onContinue) && !canPause() && !transitioning() && (paused() || active()),
  )
  /** A pause/continue request in flight: its own click already decided the control is spent. */
  const togglePending = createMemo(
    () => props.pending?.startsWith("继续") === true || props.pending?.startsWith("暂停") === true,
  )
  /**
   * The control stays in place through a transition: it reports what the
   * server is doing instead of disappearing, so "取消任务" never slides.
   */
  const toggleDisabled = createMemo(
    () => props.busy || togglePending() || transitioning() || (!canPause() && !canResume()),
  )
  /**
   * The label answers the click itself: `pending` is set before the request
   * leaves, while the plan snapshot behind it only changes once the server has
   * confirmed the real stop/resume. Waiting for that snapshot is what made a
   * click look like nothing happened.
   */
  const toggleLabel = createMemo(() => {
    if (props.pending?.startsWith("继续")) return "继续中…"
    if (props.pending?.startsWith("暂停")) return "暂停中…"
    if (phase() === "pausing") return "暂停中…"
    if (phase() === "resuming") return "恢复中…"
    return canPause() ? "暂停" : "继续执行"
  })

  /** A cancel whose stop is unconfirmed is not a finished plan: the control reports the wait. */
  const cancelDisabled = createMemo(() => props.busy === true || cancelling())
  const cancelLabel = createMemo(() => {
    if (props.pending?.startsWith("取消") || cancelling()) return "取消中…"
    return "取消任务"
  })

  const chipStyle = { "font-size": "12px", padding: "1px 8px", "border-radius": "999px" } as const

  /** Pausing is an operator state on top of the plan's own outcome, so both stay visible. */
  const statusChips = () => (
    <>
      {/* The click is the first fact the operator has: the chip follows it, not the snapshot that arrives later. */}
      <Show when={phase() === "pausing" || props.pending?.startsWith("暂停")}>
        <span style={{ ...chipStyle, color: "var(--octo-warning, #b26a00)", background: "var(--octo-warning-a10, rgba(178,106,0,0.10))" }}>暂停中</span>
      </Show>
      <Show when={phase() === "resuming" || props.pending?.startsWith("继续")}>
        <span style={{ ...chipStyle, color: "var(--octo-brand, #0a59f7)", background: "var(--octo-brand-a8, rgba(10,89,247,0.08))" }}>恢复中</span>
      </Show>
      <Show when={cancelling() || props.pending?.startsWith("取消")}>
        <span style={{ ...chipStyle, color: "var(--octo-danger, #d93025)", background: "var(--octo-danger-a10, rgba(217,48,37,0.10))" }}>取消中</span>
      </Show>
      <Show when={paused() && !transitioning()}>
        <span style={{ ...chipStyle, color: "var(--octo-warning, #b26a00)", background: "var(--octo-warning-a10, rgba(178,106,0,0.10))" }}>已暂停</span>
      </Show>
      <Show when={blocked()}>
        <span style={{ ...chipStyle, color: "var(--octo-danger, #d93025)", background: "var(--octo-danger-a10, rgba(217,48,37,0.10))" }}>需要重新发起</span>
      </Show>
      {/* An unconfirmed stop is not a final outcome: it must not read as "已验收" / "已取消". */}
      <Show when={!transitioning() || (props.plan.acceptance !== "accepted" && props.plan.acceptance !== "cancelled")}>
        <span style={{ ...chipStyle, ...(chip[props.plan.acceptance] ?? chip.pending) }}>
          {acceptanceText[props.plan.acceptance]}
        </span>
      </Show>
      <Show when={props.plan.autoContinue === "submitted"}>
        <span style={{ ...chipStyle, color: "var(--octo-brand, #0a59f7)", background: "var(--octo-brand-a8, rgba(10,89,247,0.08))" }}>已自动继续</span>
      </Show>
    </>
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
      <Show when={!props.inline}>
        <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
          <span style={{ "font-size": "14px", "font-weight": 600, color: "var(--octo-text-primary, #191919)", ...ellipsis }}>
            {props.plan.title ?? "长程任务"}
          </span>
          {statusChips()}
          <span style={{ "font-size": "12px", color: "var(--octo-text-secondary, #777)" }}>
            {progress().done}/{progress().total} · {progress().percent}%
          </span>
          <div style={{ flex: 1 }} />
          <Show when={props.onRefresh}>
            <button type="button" style={smallButton} disabled={props.busy} onClick={() => props.onRefresh?.()}>
              刷新
            </button>
          </Show>
        </div>

        <div style={{ height: "4px", "border-radius": "999px", background: "var(--octo-border-divider, rgba(0,0,0,0.07))", overflow: "hidden" }}>
          <div style={{ width: `${progress().percent}%`, height: "100%", background: "var(--octo-brand, #0a59f7)" }} />
        </div>

        <div style={{ display: "flex", gap: "10px", "font-size": "12px", color: "var(--octo-text-secondary, #666)", "flex-wrap": "wrap" }}>
          <span>成功 {props.plan.counts.succeeded}</span>
          <Show when={executed() !== progress().done}>
            {/* Executed is not verified: an unverified success must not read as progress. */}
            <span>执行完成 {executed()}</span>
            <span>验证通过 {progress().done}</span>
          </Show>
          <span>运行 {props.plan.counts.running}</span>
          <span>等待 {runnable()}</span>
          <Show when={dead() > 0}>
            <span style={{ color: "var(--octo-danger, #d93025)" }}>阻塞 {dead()}</span>
          </Show>
          <span>失败 {props.plan.counts.failed}</span>
          <span>取消 {props.plan.counts.cancelled}</span>
        </div>
      </Show>

      <Show when={blocked()}>
        {(value) => (
          <div data-agent-task-blocked style={{ "font-size": "12px", color: "var(--octo-danger, #d93025)" }}>
            {blockedText(value())}
          </div>
        )}
      </Show>

      {/* Every step stays in plan order inside one bounded scroll area: there is
          no expand/collapse toggle, and the operator actions below the list
          never scroll out of reach. */}
      <div
        data-agent-task-steps
        style={{ display: "flex", "flex-direction": "column", gap: "2px", "max-height": "260px", "overflow-y": "auto" }}
      >
        <For each={props.plan.steps}>
          {(step) => {
            const verification = () => {
              const value = step.verification
              if (!value) return ""
              // The evidence id is an internal handle: it stays in the tooltip.
              return [
                value.passed ? "验证通过" : "验证未通过",
                value.detail ?? "",
                value.approver ? `签收 ${value.approver}` : "",
              ]
                .filter(Boolean)
                .join(" · ")
            }
            /** Diagnostics about a live executor only mean something while the step can still run. */
            const unsettled = step.status === "queued" || step.status === "running"
            return (
              <div data-agent-task-step={step.stepId} style={{ display: "flex", "flex-direction": "column", gap: "2px", padding: "3px 0" }}>
                <div style={{ display: "flex", "align-items": "center", gap: "8px", "font-size": "13px", color: "var(--octo-text-primary, #191919)" }}>
                  <span
                    style={{
                      width: "7px",
                      height: "7px",
                      "border-radius": "50%",
                      "flex-shrink": 0,
                      background: statusColor[step.status],
                    }}
                  />
                  <span style={{ flex: 1, "min-width": 0, ...ellipsis }} title={step.spec.title}>
                    {step.spec.title}
                  </span>
                  <span style={{ "font-size": "12px", color: statusColor[step.status], "flex-shrink": 0 }}>
                    {stepStatusText[step.status]}
                  </span>
                  <Show when={step.attempts > 1}>
                    <span style={{ "font-size": "12px", color: "var(--octo-text-tertiary, #999)", "flex-shrink": 0 }}>
                      第 {step.attempts} 次
                    </span>
                  </Show>
                  {/* How long this attempt has been running: a live step and a hung one look the same otherwise. */}
                  <Show when={stepElapsed(step)}>
                    {(elapsed) => (
                      <span style={{ "font-size": "11px", color: "var(--octo-text-tertiary, #999)", "flex-shrink": 0 }}>已运行 {formatElapsed(elapsed())}</span>
                    )}
                  </Show>
                  <Show when={unsettled}>
                    <Show when={stepOrphaned(step)}>
                      <span style={{ "font-size": "11px", color: "var(--octo-danger, #d93025)", "flex-shrink": 0 }}>执行进程已失联</span>
                    </Show>
                    <Show when={(step as RuntimeStep).executorAlive === false}>
                      <span style={{ "font-size": "11px", color: "var(--octo-danger, #d93025)", "flex-shrink": 0 }}>执行器已退出</span>
                    </Show>
                    <Show when={(step as RuntimeStep).leaseExpiresAt !== undefined && (step as RuntimeStep).leaseExpiresAt! <= Date.now()}>
                      <span style={{ "font-size": "11px", color: "var(--octo-danger, #d93025)", "flex-shrink": 0 }}>租约已过期</span>
                    </Show>
                  </Show>
                  {/* A side-effect step that failed with an unknown external effect waits for an operator (M8-05). */}
                  <Show when={(step as RuntimeStep).state === "awaiting_disposition"}>
                    <span style={{ "font-size": "11px", color: "var(--octo-warning, #b26a00)", "flex-shrink": 0 }}>等待处置</span>
                  </Show>
                  {/* Only meaningful while it gates the step; otherwise it is noise. */}
                  <Show when={stepNeedsConfirmation(step) && step.spec.sideEffect}>
                    <span style={{ "font-size": "11px", color: "var(--octo-warning, #b26a00)", "flex-shrink": 0 }}>副作用</span>
                  </Show>
                  <Show when={step.blocked}>
                    <span style={{ "font-size": "11px", color: "var(--octo-danger, #d93025)", "flex-shrink": 0 }}>依赖未满足</span>
                  </Show>
                  <Show when={stepNeedsConfirmation(step)}>
                    <span style={{ "font-size": "11px", color: "var(--octo-danger, #d93025)", "flex-shrink": 0 }}>
                      {step.confirmationExpired === true ? "确认已过期" : "等待确认"}
                    </span>
                    {/* The single gated step is handled by the primary action below. */}
                    <Show when={props.onForce && confirmSteps().length > 1}>
                      <button
                        type="button"
                        style={smallButton}
                        disabled={props.busy}
                        onClick={() => props.onForce?.(step.stepId)}
                      >
                        确认恢复
                      </button>
                    </Show>
                  </Show>
                  <Show when={needsSignOff(step) && props.onApprove}>
                    <button type="button" style={smallButton} disabled={props.busy} onClick={() => setApproveStep(step.stepId)}>
                      签收
                    </button>
                  </Show>
                </div>
                {/* Only while it can still matter: who is executing a live or broken step. */}
                <Show when={(step.status === "running" || step.status === "failed") && (step as RuntimeStep).workerAgent}>
                  {(agent) => (
                    <div style={{ "margin-left": "15px", "font-size": "11px", color: "var(--octo-text-secondary, #777)" }}>执行 Agent {agent()}</div>
                  )}
                </Show>
                <Show when={verification()}>
                  <div
                    title={[verification(), step.verification?.evidenceId ? `证据 ${step.verification.evidenceId}` : ""]
                      .filter(Boolean)
                      .join(" · ")}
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
                      ? "上一次的确认已过期且未被使用：重新确认后才会再次执行。"
                      : step.effectOutcome === "not-started"
                        ? "上次执行在产生外部副作用前就失败了。"
                        : "上次执行结果不确定：外部操作可能已经发生，重新确认后才会再次执行。"}
                  </div>
                </Show>
              </div>
            )
          }}
        </For>
      </div>

      <Show when={milestones().length > 0}>
        <div style={{ "font-size": "11px", color: "var(--octo-text-secondary, #777)", ...ellipsis }}>
          里程碑：{milestones().map((milestone) => milestone.name).join(" · ")}
        </div>
      </Show>

      <Show when={approveStep()}>
        <div style={{ display: "flex", gap: "6px", "align-items": "center", "flex-wrap": "wrap" }}>
          <input
            value={approver()}
            placeholder="签收人（产品用户 id）"
            onInput={(event) => setApprover(event.currentTarget.value)}
            style={{ ...smallButton, cursor: "text", "min-width": "160px" }}
          />
          <input
            value={detail()}
            placeholder="验证说明（可选）"
            onInput={(event) => setDetail(event.currentTarget.value)}
            style={{ ...smallButton, cursor: "text", "min-width": "160px" }}
          />
          <button
            type="button"
            style={smallButton}
            disabled={props.busy || !approver().trim()}
            onClick={() => submitApproval(true)}
          >
            确认签收
          </button>
          {/* A human verdict can also reject: the backend records `passed: false`. */}
          <button
            type="button"
            style={{ ...smallButton, color: "var(--octo-danger, #d93025)" }}
            disabled={props.busy || !approver().trim()}
            onClick={() => submitApproval(false)}
          >
            驳回
          </button>
          <button type="button" style={smallButton} onClick={() => setApproveStep(undefined)}>
            取消
          </button>
        </div>
      </Show>

      <Show when={props.error}>
        <div style={{ "font-size": "12px", color: "var(--octo-danger, #d93025)" }}>{props.error}</div>
      </Show>

      <Show when={props.pending}>
        <div style={{ "font-size": "12px", color: "var(--octo-brand, #0a59f7)", "text-align": "right" }}>{props.pending}</div>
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
              <Show when={props.onContinue || props.onPause}>
                <button
                  type="button"
                  data-agent-task-toggle
                  style={toggleDisabled() ? disabledPrimaryActionButton : primaryActionButton}
                  disabled={toggleDisabled()}
                  onClick={() => (canPause() ? props.onPause?.() : props.onContinue?.())}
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
              {props.pending?.startsWith("确认") ? "确认中…" : "确认恢复"}
            </button>
          </Show>
        </div>
      </Show>
    </div>
  )
}
