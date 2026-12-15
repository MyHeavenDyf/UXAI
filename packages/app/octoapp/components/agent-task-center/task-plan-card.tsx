import { For, Show, createMemo, createSignal } from "solid-js"
import {
  acceptanceText,
  latestMilestones,
  needsSignOff,
  planIsActive,
  planProgress,
  stepStatusText,
  type AgentTaskPlan,
  type AgentTaskStep,
} from "@/context/agent-task"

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

export function TaskPlanCard(props: {
  plan: AgentTaskPlan
  busy?: boolean
  compact?: boolean
  /** Nested inside the composer dock: hide the duplicated summary header. */
  inline?: boolean
  error?: string
  onRefresh?: () => void
  onContinue?: () => void
  onCancel?: () => void
  onPause?: () => void
  onForce?: (stepId: string) => void
  onApprove?: (stepId: string, input: { approver: string; detail?: string }) => void
}) {
  const progress = createMemo(() => planProgress(props.plan))
  const active = createMemo(() => planIsActive(props.plan))
  const paused = createMemo(() => props.plan.paused === true)
  const milestones = createMemo(() => latestMilestones(props.plan))
  const [approveStep, setApproveStep] = createSignal<string>()
  const [approver, setApprover] = createSignal("")
  const [detail, setDetail] = createSignal("")

  const submitApproval = () => {
    const stepId = approveStep()
    if (!stepId || !approver().trim()) return
    props.onApprove?.(stepId, { approver: approver().trim(), ...(detail().trim() ? { detail: detail().trim() } : {}) })
    setApproveStep(undefined)
    setDetail("")
  }

  const acceptanceChip = () => (
    <span
      style={{
        "font-size": "12px",
        padding: "1px 8px",
        "border-radius": "999px",
        ...(paused() ? { color: "#b26a00", background: "rgba(178,106,0,0.10)" } : (chip[props.plan.acceptance] ?? chip.pending)),
      }}
    >
      {paused() ? "已暂停" : acceptanceText[props.plan.acceptance]}
    </span>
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
      <Show
        when={!props.inline}
        fallback={
          <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
            {acceptanceChip()}
            <div style={{ flex: 1 }} />
            <Show when={props.onRefresh}>
              <button type="button" style={smallButton} disabled={props.busy} onClick={() => props.onRefresh?.()}>
                刷新
              </button>
            </Show>
          </div>
        }
      >
        <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
          <span style={{ "font-size": "14px", "font-weight": 600, color: "#191919", ...ellipsis }}>
            {props.plan.title ?? "长程任务"}
          </span>
          {acceptanceChip()}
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
          <span>运行 {props.plan.counts.running}</span>
          <span>等待 {props.plan.counts.queued}</span>
          <span>失败 {props.plan.counts.failed}</span>
          <span>取消 {props.plan.counts.cancelled}</span>
        </div>
      </Show>

      <div style={{ display: "flex", "flex-direction": "column", gap: "2px" }}>
        <For each={props.plan.steps}>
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
                  <Show when={step.spec.sideEffect}>
                    <span style={{ "font-size": "11px", color: "#b26a00", "flex-shrink": 0 }}>副作用</span>
                  </Show>
                  <Show when={step.blocked}>
                    <span style={{ "font-size": "11px", color: "#d93025", "flex-shrink": 0 }}>依赖未满足</span>
                  </Show>
                  <Show when={step.resumeBlocked}>
                    <span style={{ "font-size": "11px", color: "#d93025", "flex-shrink": 0 }}>等待确认</span>
                    <button
                      type="button"
                      style={smallButton}
                      disabled={props.busy}
                      onClick={() => props.onForce?.(step.stepId)}
                    >
                      确认恢复
                    </button>
                  </Show>
                  <Show when={needsSignOff(step) && props.onApprove}>
                    <button type="button" style={smallButton} disabled={props.busy} onClick={() => setApproveStep(step.stepId)}>
                      签收
                    </button>
                  </Show>
                </div>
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
              </div>
            )
          }}
        </For>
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
            onClick={submitApproval}
          >
            确认签收
          </button>
          <button type="button" style={smallButton} onClick={() => setApproveStep(undefined)}>
            取消
          </button>
        </div>
      </Show>

      <Show when={props.error}>
        <div style={{ "font-size": "12px", color: "#d93025" }}>{props.error}</div>
      </Show>

      <Show when={props.onContinue || props.onCancel || props.onPause}>
        <div style={{ display: "flex", gap: "8px", "justify-content": "flex-end" }}>
          <Show when={props.onCancel && (active() || paused())}>
            <button type="button" style={smallButton} disabled={props.busy} onClick={() => props.onCancel?.()}>
              取消任务
            </button>
          </Show>
          <Show when={props.onPause && active() && !paused()}>
            <button type="button" style={smallButton} disabled={props.busy} onClick={() => props.onPause?.()}>
              暂停
            </button>
          </Show>
          <Show when={props.onContinue && (active() || paused())}>
            <button
              type="button"
              style={primaryButton}
              disabled={props.busy}
              onClick={() => props.onContinue?.()}
            >
              继续执行
            </button>
          </Show>
        </div>
      </Show>
    </div>
  )
}
