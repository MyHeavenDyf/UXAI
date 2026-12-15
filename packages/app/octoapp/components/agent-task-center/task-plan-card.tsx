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

export function TaskPlanCard(props: {
  plan: AgentTaskPlan
  busy?: boolean
  compact?: boolean
  /** Nested inside another card (composer dock): drop the outer margins. */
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

  return (
    <div
      data-component="agent-task-card"
      style={{
        margin: props.inline ? "0" : "0 12px",
        border: props.inline ? "none" : "1px solid rgba(0,0,0,0.10)",
        "border-radius": "12px",
        background: "#fff",
        padding: "12px 14px",
        display: "flex",
        "flex-direction": "column",
        gap: "8px",
      }}
    >
      <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
        <span style={{ "font-size": "14px", "font-weight": 600, color: "#191919" }}>
          {props.plan.title ?? "长程任务"}
        </span>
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
        <span style={{ "font-size": "12px", color: "#777" }}>
          {progress().done}/{progress().total} · {progress().percent}%
        </span>
        <div style={{ "flex": 1 }} />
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

      <div style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
        <For each={props.plan.steps}>
          {(step) => (
            <div
              data-agent-task-step={step.stepId}
              style={{
                display: "flex",
                "align-items": "center",
                gap: "8px",
                "font-size": "13px",
                color: "#191919",
                padding: "4px 0",
              }}
            >
              <span
                style={{
                  width: "7px",
                  height: "7px",
                  "border-radius": "50%",
                  "flex-shrink": 0,
                  background: statusColor[step.status],
                }}
              />
              <span style={{ "min-width": 0, overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>
                {step.spec.title}
              </span>
              <span style={{ "font-size": "12px", color: statusColor[step.status] }}>{stepStatusText[step.status]}</span>
              <Show when={step.attempts > 0}>
                <span style={{ "font-size": "12px", color: "#999" }}>
                  第 {step.attempts}/{step.maxAttempts} 次
                </span>
              </Show>
              <Show when={step.spec.sideEffect}>
                <span style={{ "font-size": "11px", color: "#b26a00" }}>副作用</span>
              </Show>
              <Show when={step.blocked}>
                <span style={{ "font-size": "11px", color: "#d93025" }}>依赖未满足</span>
              </Show>
              <div style={{ flex: 1 }} />
              <Show when={step.resumeBlocked}>
                <span style={{ "font-size": "11px", color: "#d93025" }}>等待确认</span>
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
          )}
        </For>
      </div>

      <Show when={props.plan.steps.some((step) => step.lastError)}>
        <div style={{ "font-size": "12px", color: "#d93025" }}>
          <For each={props.plan.steps.filter((step) => step.lastError)}>
            {(step) => (
              <div>
                {step.spec.title}: {step.lastError}
              </div>
            )}
          </For>
        </div>
      </Show>

      <Show when={props.plan.steps.some((step) => step.verification)}>
        <div style={{ "font-size": "12px", color: "#666" }}>
          <For each={props.plan.steps.filter((step) => step.verification)}>
            {(step) => (
              <div>
                {step.spec.title} · {step.verification?.passed ? "验证通过" : "验证未通过"}
                {step.verification?.detail ? ` · ${step.verification.detail}` : ""}
                {step.verification?.evidenceId ? ` · 可信证据 ${step.verification.evidenceId.slice(0, 12)}…` : ""}
                {step.verification?.approver ? ` · 签收 ${step.verification.approver}` : ""}
              </div>
            )}
          </For>
        </div>
      </Show>

      <Show when={milestones().length > 0}>
        <div style={{ "font-size": "12px", color: "#666" }}>
          <For each={milestones()}>{(milestone) => <div>里程碑：{milestone.name}</div>}</For>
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
              style={{ ...smallButton, background: "#0a59f7", color: "#fff", "border-color": "#0a59f7" }}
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
