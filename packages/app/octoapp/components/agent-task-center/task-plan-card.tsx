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
  queued: "#9a9a9a",
  running: "#0a59f7",
  succeeded: "#1a9c5b",
  failed: "#d93025",
  cancelled: "#9a9a9a",
}

const chip: Record<string, { color: string; background: string }> = {
  pending: { color: "#0a59f7", background: "rgba(10,89,247,0.08)" },
  accepted: { color: "#1a9c5b", background: "rgba(26,156,91,0.10)" },
  partial: { color: "#b26a00", background: "rgba(178,106,0,0.10)" },
  rejected: { color: "#d93025", background: "rgba(217,48,37,0.10)" },
  cancelled: { color: "#6b6b6b", background: "rgba(0,0,0,0.06)" },
}

const smallButton: Record<string, string> = {
  padding: "3px 10px",
  "border-radius": "6px",
  border: "1px solid rgba(0,0,0,0.12)",
  background: "#fff",
  cursor: "pointer",
}

// Keep a complete object: spreading `smallButton` into an inline JSX style made
// Solid's template diff restore the white background while keeping white text,
// leaving an apparently empty primary button.
const primaryButton: Record<string, string> = {
  ...smallButton,
  background: "#0a59f7",
  color: "#fff",
  "border-color": "#0a59f7",
}

const ellipsis = {
  overflow: "hidden",
  "text-overflow": "ellipsis",
  "white-space": "nowrap",
} as const

const textButton: Record<string, string> = {
  border: "none",
  background: "transparent",
  padding: "3px 0",
  color: "#666",
  "font-size": "12px",
  cursor: "pointer",
  "text-align": "left",
}

/**
 * A step the operator has to look at right now: running, failed, waiting for a
 * side-effect confirmation, waiting for a manual sign-off, the next one the
 * runner can claim, or a branch that can never run. Everything else (finished,
 * cancelled, queued behind a step that is still going) stays behind one summary
 * row, so the card shows what needs attention instead of the whole plan.
 */
const needsAttention = (step: AgentTaskStep, statusOf: (stepId: string) => AgentTaskStep["status"] | undefined) =>
  step.status === "running" ||
  step.status === "failed" ||
  step.resumeBlocked ||
  // A confirmation that expired unused: the step cannot run and cannot be
  // confirmed again until the operator acts (M7-1).
  step.confirmationExpired === true ||
  needsSignOff(step) ||
  // A dependency failed or was cancelled: this branch is dead, hiding it would
  // make the plan look like it is still queueing normally.
  (step.status === "queued" && step.blocked) ||
  // Queued with every dependency succeeded: the next claimable step.
  (step.status === "queued" &&
    (step.spec.dependsOn ?? []).every((dependency) => statusOf(dependency) === "succeeded"))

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
  const transitioning = createMemo(() => phase() === "pausing" || phase() === "resuming")
  const recoveryEpoch = createMemo(() => (props.plan as RuntimePlan).recoveryEpoch ?? 0)
  /** Steps whose executor finished, whether or not the verdict is in. */
  const executed = createMemo(() => props.plan.steps.filter((step) => step.status === "succeeded").length)
  const milestones = createMemo(() => latestMilestones(props.plan))
  const [approveStep, setApproveStep] = createSignal<string>()
  const [approver, setApprover] = createSignal("")
  const [detail, setDetail] = createSignal("")
  const [showAll, setShowAll] = createSignal(false)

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

  const stepStatus = createMemo(() => new Map(props.plan.steps.map((step) => [step.stepId, step.status])))
  const visibleSteps = createMemo(() =>
    props.plan.steps.filter((step) => needsAttention(step, (id) => stepStatus().get(id))),
  )
  const hiddenSteps = createMemo(() =>
    props.plan.steps.filter((step) => !needsAttention(step, (id) => stepStatus().get(id))),
  )
  const shownSteps = createMemo(() => (showAll() ? props.plan.steps : visibleSteps()))
  const hiddenSummary = createMemo(() => {
    const hidden = hiddenSteps()
    const done = hidden.filter((step) => step.status === "succeeded").length
    const cancelled = hidden.filter((step) => step.status === "cancelled").length
    const waiting = hidden.length - done - cancelled
    return [
      done > 0 ? `已完成 ${done}` : "",
      waiting > 0 ? `未开始 ${waiting}` : "",
      cancelled > 0 ? `已取消 ${cancelled}` : "",
    ]
      .filter(Boolean)
      .join(" · ")
  })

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

  const chipStyle = { "font-size": "12px", padding: "1px 8px", "border-radius": "999px" } as const

  /** Pausing is an operator state on top of the plan's own outcome, so both stay visible. */
  const statusChips = () => (
    <>
      <Show when={phase() === "pausing"}>
        <span style={{ ...chipStyle, color: "#b26a00", background: "rgba(178,106,0,0.10)" }}>暂停中</span>
      </Show>
      <Show when={phase() === "resuming"}>
        <span style={{ ...chipStyle, color: "#0a59f7", background: "rgba(10,89,247,0.08)" }}>恢复中</span>
      </Show>
      <Show when={paused() && !transitioning()}>
        <span style={{ ...chipStyle, color: "#b26a00", background: "rgba(178,106,0,0.10)" }}>已暂停</span>
      </Show>
      <span style={{ ...chipStyle, ...(chip[props.plan.acceptance] ?? chip.pending) }}>
        {acceptanceText[props.plan.acceptance]}
      </span>
      <Show when={props.plan.autoContinue === "submitted"}>
        <span style={{ ...chipStyle, color: "#0a59f7", background: "rgba(10,89,247,0.08)" }}>已自动继续</span>
      </Show>
      <Show when={recoveryEpoch() > 0}>
        <span style={{ ...chipStyle, color: "#666", background: "rgba(0,0,0,0.06)" }}>恢复代次 {recoveryEpoch()}</span>
      </Show>
    </>
  )

  return (
    <div
      data-component="agent-task-card"
      style={{
        margin: props.inline ? "0" : "0 12px",
        border: props.inline ? "none" : "1px solid rgba(0,0,0,0.10)",
        "border-radius": props.inline ? "0" : "12px",
        background: "#fff",
        padding: props.inline ? "0" : "12px 14px",
        display: "flex",
        "flex-direction": "column",
        gap: props.inline ? "6px" : "8px",
      }}
    >
      <Show when={!props.inline}>
        <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
          <span style={{ "font-size": "14px", "font-weight": 600, color: "#191919", ...ellipsis }}>
            {props.plan.title ?? "长程任务"}
          </span>
          {statusChips()}
          <span style={{ "font-size": "12px", color: "#777" }}>
            {progress().done}/{progress().total} · {progress().percent}%
          </span>
          <div style={{ flex: 1 }} />
          <Show when={props.onRefresh}>
            <button type="button" style={smallButton} disabled={props.busy} onClick={() => props.onRefresh?.()}>
              刷新
            </button>
          </Show>
        </div>

        <div style={{ height: "4px", "border-radius": "999px", background: "rgba(0,0,0,0.07)", overflow: "hidden" }}>
          <div style={{ width: `${progress().percent}%`, height: "100%", background: "#0a59f7" }} />
        </div>

        <div style={{ display: "flex", gap: "10px", "font-size": "12px", color: "#666", "flex-wrap": "wrap" }}>
          <span>成功 {props.plan.counts.succeeded}</span>
          <Show when={executed() !== progress().done}>
            {/* Executed is not verified: an unverified success must not read as progress. */}
            <span>执行完成 {executed()}</span>
            <span>验证通过 {progress().done}</span>
          </Show>
          <span>运行 {props.plan.counts.running}</span>
          <span>等待 {runnable()}</span>
          <Show when={dead() > 0}>
            <span style={{ color: "#d93025" }}>阻塞 {dead()}</span>
          </Show>
          <span>失败 {props.plan.counts.failed}</span>
          <span>取消 {props.plan.counts.cancelled}</span>
        </div>
      </Show>

      <div style={{ display: "flex", "flex-direction": "column", gap: "2px" }}>
        <For each={shownSteps()}>
          {(step) => {
            const verification = () => {
              const value = step.verification
              if (!value) return ""
              const parts = [
                value.passed ? "验证通过" : "验证未通过",
                value.detail ?? "",
                value.approver ? `签收 ${value.approver}` : "",
                value.evidenceId ? `证据 ${value.evidenceId.slice(0, 10)}…` : "",
              ].filter(Boolean)
              return parts.join(" · ")
            }
            return (
              <div data-agent-task-step={step.stepId} style={{ display: "flex", "flex-direction": "column", gap: "2px", padding: "3px 0" }}>
                <div style={{ display: "flex", "align-items": "center", gap: "8px", "font-size": "13px", color: "#191919" }}>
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
                  <Show when={step.attempts > 0}>
                    <span style={{ "font-size": "12px", color: "#999", "flex-shrink": 0 }}>
                      {step.attempts}/{step.maxAttempts}
                    </span>
                  </Show>
                  {/* How long this attempt has been running: a live step and a hung one look the same otherwise. */}
                  <Show when={stepElapsed(step)}>
                    {(elapsed) => (
                      <span style={{ "font-size": "11px", color: "#999", "flex-shrink": 0 }}>已运行 {formatElapsed(elapsed())}</span>
                    )}
                  </Show>
                  <Show when={stepOrphaned(step)}>
                    <span style={{ "font-size": "11px", color: "#d93025", "flex-shrink": 0 }}>执行进程已失联</span>
                  </Show>
                  <Show when={(step as RuntimeStep).executorAlive === false}>
                    <span style={{ "font-size": "11px", color: "#d93025", "flex-shrink": 0 }}>执行器已退出</span>
                  </Show>
                  <Show when={(step as RuntimeStep).leaseExpiresAt !== undefined && (step as RuntimeStep).leaseExpiresAt! <= Date.now()}>
                    <span style={{ "font-size": "11px", color: "#d93025", "flex-shrink": 0 }}>租约已过期</span>
                  </Show>
                  {/* Only meaningful while it gates the step; otherwise it is noise. */}
                  <Show when={stepNeedsConfirmation(step) && step.spec.sideEffect}>
                    <span style={{ "font-size": "11px", color: "#b26a00", "flex-shrink": 0 }}>副作用</span>
                  </Show>
                  <Show when={step.blocked}>
                    <span style={{ "font-size": "11px", color: "#d93025", "flex-shrink": 0 }}>依赖未满足</span>
                  </Show>
                  <Show when={stepNeedsConfirmation(step)}>
                    <span style={{ "font-size": "11px", color: "#d93025", "flex-shrink": 0 }}>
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
                <Show when={step.spec.agent || (step as RuntimeStep).workerAgent}>
                  {/* Who was planned and who really runs are different facts. */}
                  <div style={{ "margin-left": "15px", "font-size": "11px", color: "#777" }}>
                    预期 Agent {step.spec.agent ?? "未指定"} · 实际执行 Agent {(step as RuntimeStep).workerAgent ?? "未开始"}
                  </div>
                </Show>
                <Show when={verification()}>
                  <div
                    title={verification()}
                    style={{
                      "margin-left": "15px",
                      "font-size": "11px",
                      color: "#777",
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
                      color: "#d93025",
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
                  <div style={{ "margin-left": "15px", "font-size": "11px", color: "#b26a00", "line-height": "1.4" }}>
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
        <Show when={hiddenSteps().length > 0}>
          <button type="button" style={textButton} onClick={() => setShowAll((value) => !value)}>
            {showAll() ? "收起其余步骤" : `展开全部步骤（${hiddenSummary()}）`}
          </button>
        </Show>
      </div>

      <Show when={milestones().length > 0}>
        <div style={{ "font-size": "11px", color: "#777", ...ellipsis }}>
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
            style={{ ...smallButton, color: "#d93025" }}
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
        <div style={{ "font-size": "12px", color: "#d93025" }}>{props.error}</div>
      </Show>

      <Show when={props.pending}>
        <div style={{ "font-size": "12px", color: "#0a59f7", "text-align": "right" }}>{props.pending}</div>
      </Show>

      <Show when={props.onContinue || props.onCancel || props.onPause || props.onForce}>
        <div style={{ display: "flex", gap: "8px", "justify-content": "flex-end", "align-items": "center" }}>
          {/* Pause and cancel stay visible: hiding them behind a "…" menu made the
              two actions that matter while a task runs one click harder to find. */}
          <Show when={canPause()}>
            <button type="button" style={smallButton} disabled={props.busy || transitioning()} onClick={() => props.onPause?.()}>
              暂停
            </button>
          </Show>
          <Show when={canCancel()}>
            <button type="button" style={smallButton} disabled={props.busy} onClick={() => props.onCancel?.()}>
              取消任务
            </button>
          </Show>
          <Show
            when={props.onForce && confirmStep()}
            fallback={
              <Show when={canResume()}>
                <button
                  type="button"
                  style={primaryButton}
                  disabled={props.busy || transitioning()}
                  onClick={() => props.onContinue?.()}
                >
                  继续执行
                </button>
              </Show>
            }
          >
            {/* Read the step at click time: a render-time accessor once handed
                `onForce` itself to the request (`steps/undefined/force` → 400). */}
            <button
              type="button"
              style={primaryButton}
              disabled={props.busy}
              onClick={() => {
                const step = confirmStep()
                if (step) props.onForce?.(step.stepId)
              }}
            >
              确认恢复
            </button>
          </Show>
        </div>
      </Show>
    </div>
  )
}
