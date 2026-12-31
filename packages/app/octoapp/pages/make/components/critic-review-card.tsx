import { Show, type JSX } from "solid-js"
import type { SessionStatus } from "@opencode-ai/sdk/v2/client"
import { InsightTurn, type OutputCard } from "./insight-turn"
import type { CriticState } from "../utils/critic-review"
import { CriticReason } from "./critic-reason"

// SPEC-DES-013 §3.6:主对话里的「DMG 预审」卡片。头部是评审状态与操作(停止 / 重新评审),
// 下面复用 InsightTurn 渲染 critic 会话的这一轮(快检工具调用、深评子任务卡片、报告卡片),
// 展示方式与改动前评审时一致。视觉后续由设计统一调整。

const BADGE: Record<CriticState["kind"], { text: string; bg: string; color: string }> = {
  loading: { text: "加载中", bg: "rgba(0,0,0,0.05)", color: "rgba(0,0,0,0.6)" },
  loadFailed: { text: "加载失败", bg: "rgba(239,68,68,0.08)", color: "#dc2626" },
  running: { text: "评审中", bg: "rgba(59,130,246,0.1)", color: "#3b82f6" },
  done: { text: "完成", bg: "rgba(34,197,94,0.1)", color: "#22c55e" },
  failed: { text: "未完成", bg: "rgba(0,0,0,0.05)", color: "rgba(0,0,0,0.6)" },
}

export function CriticReviewCard(props: {
  sessionID: string
  /** 评审这一轮的用户消息;会话里一条消息都没有(命令在建消息前就失败)时为空,只显示头部 */
  messageID?: string
  mainSessionID?: string
  fileName: string
  state: CriticState
  status: SessionStatus
  /** 本对话没有其他评审在进行,且页面路径可用 */
  canRerun: boolean
  /** 不能重新评审时给用户看的原因 */
  rerunBlockedBy?: string
  onStop: () => void
  /** 评审记录加载失败时重新加载 */
  onRetryLoad: () => void
  onRerun: () => void
  onOpenResult: (card: OutputCard) => void
  onOpenLocalFile?: (filePath: string) => void
  projectDir?: string
}): JSX.Element {
  const badge = () => BADGE[props.state.kind]
  // 加载中 / 加载失败时评审过程不完整,不渲染(避免显示半截过程)
  const recordReady = () => props.state.kind !== "loading" && props.state.kind !== "loadFailed"
  const note = () => {
    const s = props.state
    if (s.kind === "loading") return "正在加载评审记录…"
    if (s.kind === "loadFailed") return "评审记录加载失败，请重试。"
    if (s.kind === "done") return s.summary
    if (s.kind === "failed") return s.aborted ? "已中止" : s.reason
    return ""
  }
  const actionStyle: JSX.CSSProperties = {
    "font-size": "12px",
    "line-height": "20px",
    color: "#0a59f7",
    background: "transparent",
    border: "none",
    padding: "0 4px",
  }

  return (
    <div
      class="mx-3 my-2"
      data-critic-session={props.sessionID}
      style={{ "border-radius": "8px", border: "1px solid rgba(0,0,0,0.1)", background: "var(--octo-surface-page)" }}
    >
      <div class="px-2.5 py-1.5 flex items-center gap-2 text-xs">
        <svg
          width="14"
          height="14"
          viewBox="0 0 14 14"
          fill="none"
          style={{ color: "var(--octo-brand, #3b82f6)", "flex-shrink": 0 }}
        >
          <path
            d="M6 2.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7ZM8.6 8.6 11.5 11.5"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
          />
        </svg>
        <span
          class="truncate flex-1 min-w-0"
          style={{ color: "var(--octo-text-primary)", "font-weight": 500 }}
          title={props.fileName}
        >
          DMG 预审 · {props.fileName}
        </span>
        <span
          class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium shrink-0"
          style={{ background: badge().bg, color: badge().color }}
        >
          <Show when={props.state.kind === "running" || props.state.kind === "loading"}>
            <span class="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: badge().color }} />
          </Show>
          {badge().text}
        </span>
        <Show when={props.state.kind === "running"}>
          <button type="button" class="shrink-0 cursor-pointer" style={actionStyle} onClick={props.onStop}>
            停止
          </button>
        </Show>
        <Show when={props.state.kind === "loadFailed"}>
          <button type="button" class="shrink-0 cursor-pointer" style={actionStyle} onClick={props.onRetryLoad}>
            重试
          </button>
        </Show>
        <Show when={props.state.kind === "failed"}>
          <button
            type="button"
            class="shrink-0"
            style={{
              ...actionStyle,
              cursor: props.canRerun ? "pointer" : "not-allowed",
              opacity: props.canRerun ? 1 : 0.4,
            }}
            disabled={!props.canRerun}
            title={props.canRerun ? undefined : props.rerunBlockedBy}
            onClick={props.onRerun}
          >
            重新评审
          </button>
        </Show>
      </div>
      <Show when={note()}>
        <div
          class="px-2.5 pb-1.5 text-xs leading-relaxed whitespace-pre-wrap"
          style={{
            color:
              props.state.kind === "failed" || props.state.kind === "loadFailed"
                ? "rgba(0,0,0,0.6)"
                : "var(--octo-text-secondary)",
            "user-select": "text",
          }}
        >
          <Show when={props.state.kind === "failed"} fallback={note()}>
            <CriticReason text={note()} />
          </Show>
        </div>
      </Show>
      <Show when={recordReady() && props.messageID}>
        {(messageID) => (
          <div style={{ "border-top": "1px solid var(--octo-border-default)" }}>
            <InsightTurn
              sessionID={props.sessionID}
              messageID={messageID()}
              status={props.status}
              active={props.state.kind === "running"}
              mainSessionID={props.mainSessionID}
              hideUserBubble={true}
              collapseSubtaskContent={true}
              onAbort={props.onStop}
              onOpenResult={props.onOpenResult}
              onOpenLocalFile={props.onOpenLocalFile}
              projectDir={props.projectDir}
              // critic_batch 孙会话不同步(同 SPEC-DES-012 §3.3):不能交给 ensureChildSession,
              // 它在 agent 未知时会把孙会话加进 childSessionIDs,牵连主对话的忙碌判断
              onChildSession={() => {}}
            />
          </div>
        )}
      </Show>
    </div>
  )
}
