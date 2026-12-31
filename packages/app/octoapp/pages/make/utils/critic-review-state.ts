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

/** 还有修改没处理完的页面(路径用 / 分隔):这些页面的「DMG预审」不可点(SPEC-DES-014 §10.5) */
const [criticPageLocks, setCriticPageLocks] = createSignal<Readonly<Record<string, "modifying" | "pending">>>({})
export { setCriticPageLocks }

const REVIEW_LOCK_MESSAGE = {
  modifying: "正在修改，完成后再评审",
  pending: "请先处理上一份修改稿",
}

/** 这个页面现在不能评审的原因;可以评审时返回 undefined */
export function criticPageLockMessage(filePath: string | undefined) {
  const lock = filePath ? criticPageLocks()[filePath.replace(/\\/g, "/")] : undefined
  return lock && REVIEW_LOCK_MESSAGE[lock]
}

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

/** startError:发起失败的报错原文。会话里没有回复,刷新后只能从这里取 */
type SourceRecord = CriticReviewMeta & { startError?: string }

function readSources(store: SourceStore | undefined): Array<[string, SourceRecord]> {
  try {
    const raw = store?.getItem(SOURCES_KEY)
    const list = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(list)
      ? (list as Array<[string, SourceRecord]>).filter((e) => Array.isArray(e) && !!e[1]?.source)
      : []
  } catch {
    return []
  }
}

export function rememberCriticSource(criticID: string, meta: SourceRecord, store = storage()) {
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
  return readRecord(criticID, store)
}

export function rememberCriticStartError(criticID: string, startError: string, store = storage()) {
  const record = readRecord(criticID, store)
  if (record) rememberCriticSource(criticID, { ...record, startError }, store)
}

export function criticStartErrorOf(criticID: string, store = storage()) {
  return readRecord(criticID, store)?.startError
}

function readRecord(criticID: string, store: SourceStore | undefined) {
  return readSources(store).find(([id]) => id === criticID)?.[1]
}
