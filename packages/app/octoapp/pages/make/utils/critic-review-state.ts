import { createSignal } from "solid-js"
import type { CriticReviewMeta } from "./critic-review"

// SPEC-DES-013:评估按钮(action-bar)与 make 页之间的通道。
// 按钮只派发事件,由 make 页拍快照、建 critic 子会话、执行命令;make 页回写「本对话是否有评审进行中」。

export const CRITIC_REVIEW_EVENT = "octo:critic-review"

export type CriticReviewEventDetail = { filePath: string }

export function requestCriticReview(filePath: string) {
  window.dispatchEvent(new CustomEvent<CriticReviewEventDetail>(CRITIC_REVIEW_EVENT, { detail: { filePath } }))
}

/** 当前对话有评审进行中(含正在发起):「DMG预审」项不可点(同一个对话一次只评一个页面) */
const [criticReviewBusy, setCriticReviewBusy] = createSignal(false)
export { criticReviewBusy, setCriticReviewBusy }

// ── 发起记录:critic 会话 id → 评审元数据 ─────────────────────────────────────
// 元数据本来写在命令的用户消息 part 上;命令在建用户消息之前就失败时(命令不存在、模型不可用等)
// 会话里一条消息都没有,卡片和「重新评审」只能靠这份本地记录。持久化到 localStorage,重启后仍可重新评审。

const SOURCES_KEY = "octo:make:critic-sources"
const SOURCES_MAX = 200

type SourceStore = Pick<Storage, "getItem" | "setItem">

function storage(): SourceStore | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage
  } catch {
    return undefined
  }
}

function readSources(store: SourceStore | undefined): Array<[string, CriticReviewMeta]> {
  try {
    const raw = store?.getItem(SOURCES_KEY)
    const list = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(list)
      ? (list as Array<[string, CriticReviewMeta]>).filter((e) => Array.isArray(e) && !!e[1]?.source)
      : []
  } catch {
    return []
  }
}

export function rememberCriticSource(criticID: string, meta: CriticReviewMeta, store = storage()) {
  if (!store) return
  const list = readSources(store).filter(([id]) => id !== criticID)
  list.push([criticID, meta])
  try {
    store.setItem(SOURCES_KEY, JSON.stringify(list.slice(-SOURCES_MAX)))
  } catch {
    // 配额满等:只影响「无消息会话」的重新评审,不阻断评审
  }
}

export function criticSourceOf(criticID: string, store = storage()): CriticReviewMeta | undefined {
  return readSources(store).find(([id]) => id === criticID)?.[1]
}
