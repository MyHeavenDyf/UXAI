import { Show, type JSX } from "solid-js"
import type { SessionStatus } from "@opencode-ai/sdk/v2/client"
import { InsightTurn, type OutputCard } from "./insight-turn"
import type { CriticFixState } from "../utils/critic-fix"
import { CriticReason } from "./critic-reason"

// SPEC-DES-014 §4.5:主对话里的「DMG 修改」卡片。头部是状态与操作,下面复用 InsightTurn 渲染修改过程
// 和 AI 的说明,与评审卡片(critic-review-card.tsx)一致。视觉后续由设计统一调整。

const GREY = { bg: "rgba(0,0,0,0.05)", color: "rgba(0,0,0,0.6)" }
const BLUE = { bg: "rgba(59,130,246,0.1)", color: "#3b82f6" }
const GREEN = { bg: "rgba(34,197,94,0.1)", color: "#22c55e" }

const BADGE: Record<CriticFixState["kind"], { text: string; bg: string; color: string }> = {
  loading: { text: "加载中", ...GREY },
  loadFailed: { text: "加载失败", bg: "rgba(239,68,68,0.08)", color: "#dc2626" },
  readonly: { text: "只读", ...GREY },
  running: { text: "修改中", ...BLUE },
  adopted: { text: "已采用", ...GREEN },
  discarded: { text: "已放弃", ...GREY },
  handled: { text: "已处理", ...GREY },
  failed: { text: "未完成", ...GREY },
  unchanged: { text: "未改动", ...GREY },
  pending: { text: "待采用", bg: "rgba(245,158,11,0.12)", color: "#b45309" },
}

export function CriticFixCard(props: {
  sessionID: string
  messageID?: string
  mainSessionID?: string
  fileName: string
  itemCount: number
  state: CriticFixState
  status: SessionStatus
  /** 主对话回复中不能采用(与切换历史版本一致) */
  canAdopt: boolean
  canReview: boolean
  /** 从报告点「去处理」定位过来时短暂高亮底部按钮 */
  highlight?: boolean
  onStop: () => void
  onRetryLoad: () => void
  onRetry: () => void
  onViewBefore: () => void
  onViewAfter: () => void
  onAdopt: () => void
  onDiscard: () => void
  onReview: () => void
  onOpenResult: (card: OutputCard) => void
  onOpenLocalFile?: (filePath: string) => void
  projectDir?: string
}): JSX.Element {
  const kind = () => props.state.kind
  const badge = () => BADGE[kind()]
  const recordReady = () => kind() !== "loading" && kind() !== "loadFailed"
  const note = (): JSX.Element => {
    const s = props.state
    switch (s.kind) {
      case "loading":
        return "正在加载修改记录…"
      case "loadFailed":
        return "修改记录加载失败，请重试。"
      case "readonly":
        return "请在原对话中处理。"
      case "running":
        return props.itemCount ? `正在修改 ${props.itemCount} 项问题，原页面不变。` : "原页面不变。"
      case "adopted":
        return "已采用，修改前的内容可从历史记录里恢复。"
      case "discarded":
        return "已放弃，原页面未改动。"
      case "handled":
        return "修改稿已处理。"
      case "failed":
        return (
          <>
            <CriticReason text={s.reason} />
            <div>原页面未改动。</div>
          </>
        )
      case "unchanged":
        return "没有改动页面，原因见下方说明。"
      case "pending":
        return "修改完成。请对照修改前后，选择是否采用；采用前原页面不变。"
    }
  }
  const linkStyle: JSX.CSSProperties = {
    "font-size": "12px",
    "line-height": "20px",
    color: "#0a59f7",
    background: "transparent",
    border: "none",
    padding: "0 4px",
  }
  const buttonStyle = (primary: boolean, enabled = true): JSX.CSSProperties => ({
    "font-size": "12px",
    "line-height": "20px",
    padding: "2px 12px",
    "border-radius": "999px",
    border: primary ? "1px solid #0a59f7" : "1px solid rgba(0,0,0,0.15)",
    background: primary ? "#0a59f7" : "transparent",
    color: primary ? "#fff" : "var(--octo-text-primary)",
    cursor: enabled ? "pointer" : "not-allowed",
    opacity: enabled ? 1 : 0.4,
  })
  const Link = (p: { onClick: () => void; children: JSX.Element; disabled?: boolean }) => (
    <button
      type="button"
      class="shrink-0"
      style={{ ...linkStyle, cursor: p.disabled ? "not-allowed" : "pointer", opacity: p.disabled ? 0.4 : 1 }}
      disabled={p.disabled}
      onClick={() => p.onClick()}
    >
      {p.children}
    </button>
  )

  return (
    <div
      class="mx-3 my-2"
      data-critic-fix-session={props.sessionID}
      data-critic-fix-state={kind()}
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
            d="M8.5 3 11 5.5 5 11.5H2.5V9L8.5 3Z"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linejoin="round"
          />
        </svg>
        <span
          class="truncate flex-1 min-w-0"
          style={{ color: "var(--octo-text-primary)", "font-weight": 500 }}
          title={props.fileName}
        >
          DMG 修改 · {props.fileName}
        </span>
        <span
          class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium shrink-0"
          style={{ background: badge().bg, color: badge().color }}
        >
          <Show when={kind() === "running" || kind() === "loading"}>
            <span class="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: badge().color }} />
          </Show>
          {badge().text}
        </span>
        <Show when={kind() === "running"}>
          <Link onClick={props.onStop}>停止</Link>
        </Show>
        <Show when={kind() === "loadFailed"}>
          <Link onClick={props.onRetryLoad}>重试</Link>
        </Show>
        <Show when={kind() === "failed" || kind() === "unchanged"}>
          <Link onClick={props.onRetry}>重新修改</Link>
        </Show>
        <Show when={kind() === "adopted"}>
          <Link onClick={props.onReview} disabled={!props.canReview}>
            重新评审
          </Link>
        </Show>
      </div>
      <div
        class="px-2.5 pb-1.5 text-xs leading-relaxed whitespace-pre-wrap"
        style={{ color: "var(--octo-text-secondary)", "user-select": "text" }}
      >
        {note()}
      </div>
      <Show when={recordReady() && props.messageID}>
        {(messageID) => (
          <div style={{ "border-top": "1px solid var(--octo-border-default)" }}>
            <InsightTurn
              sessionID={props.sessionID}
              messageID={messageID()}
              status={props.status}
              active={kind() === "running"}
              mainSessionID={props.mainSessionID}
              hideUserBubble={true}
              onAbort={props.onStop}
              onOpenResult={props.onOpenResult}
              onOpenLocalFile={props.onOpenLocalFile}
              projectDir={props.projectDir}
              onChildSession={() => {}}
            />
          </div>
        )}
      </Show>
      <Show when={kind() === "pending"}>
        <div
          class="px-2.5 py-2 flex flex-wrap items-center gap-2"
          style={{ "border-top": "1px solid var(--octo-border-default)" }}
        >
          <div class="flex items-center">
            <Link onClick={props.onViewBefore}>查看修改前</Link>
            <Link onClick={props.onViewAfter}>查看修改后</Link>
          </div>
          <span class="flex-1" />
          {/* 二选一,左栏再窄也放在同一行 */}
          <div
            class="flex items-center gap-2 shrink-0"
            data-critic-fix-decide=""
            style={{
              "white-space": "nowrap",
              "border-radius": "10px",
              outline: `2px solid ${props.highlight ? "#ea580c" : "transparent"}`,
              "outline-offset": "4px",
              transition: "outline-color 200ms ease",
            }}
          >
            <button type="button" style={buttonStyle(false)} onClick={() => props.onDiscard()}>
              保留修改前
            </button>
            <button
              type="button"
              style={buttonStyle(true, props.canAdopt)}
              disabled={!props.canAdopt}
              title={props.canAdopt ? undefined : "当前对话正在回复，请完成后再采用"}
              onClick={() => props.onAdopt()}
            >
              采用修改后
            </button>
          </div>
        </div>
      </Show>
    </div>
  )
}
