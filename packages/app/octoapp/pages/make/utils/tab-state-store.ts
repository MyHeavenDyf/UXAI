import type { ResultTab } from "../components/result-viewer/tab-store"

/**
 * 每 session 的 ResultViewer tab 状态持久化(localStorage)。
 * 切换 session / 页面卸载(Make→Insight 等) / 刷新后,重新进入同一 session 时恢复 tabs。
 *
 * 内容策略:
 * - 无 filePath 的 tab(react-component/diagram 等纯内存内容)内联 content,受单 tab 上限约束
 * - 有 filePath 的 tab 只存元数据,恢复后由调用方从磁盘(/file/content)异步水合
 * - design-plan 不纳入:走独立 plan 流程(persistActivePlanDraft + 历史版本面板)
 */

const TAB_STATE_PREFIX = "octo:make:tabs:"
const MAX_PERSISTED_TABS = 20
/**
 * 单 tab 内联上限**保持 128KB**:无 filePath 的 tab(react-component / diagram 等纯内存
 * 内容)没有任何异步水合来源——切回会话时只有带 filePath 的 tab 会走 `/file/content`
 * 重读(make/index.tsx 的 tab 激活水合 effect 对无 filePath 的 tab 直接 return),
 * 所以内联内容不落盘就是静默丢数据。下调到 16KB 会让超过它的内存 tab 在切换会话后
 * 变空白,收益(更小的 stringify)由下面的延后写入覆盖,故不改上限。
 */
const MAX_INLINE_CONTENT_CHARS = 128 * 1024
/**
 * 内联内容总量不超过该值的存档**同步**写入:小存档的 stringify + setItem 是亚毫秒级,
 * 且保证同一 tick 内 save→load 读回完整内容。超过则走「同步写元数据保底 + 空闲帧补写
 * 完整内容」,把最坏 20×128KB 的序列化挪出切换会话的关键帧。
 */
const SYNC_WRITE_MAX_INLINE_CHARS = 64 * 1024

export interface PersistedTabState {
  tabs: ResultTab[]
  activeId: string | null
}

type SerializedTab = Omit<ResultTab, "createdAt"> & { createdAt: string }

type SerializedState = {
  version: 1
  savedAt: number
  activeId: string | null
  tabs: SerializedTab[]
}

function storageKey(sessionId: string): string {
  return TAB_STATE_PREFIX + sessionId
}

function isPersistable(tab: ResultTab): boolean {
  return tab.type !== "design-plan"
}

function serializeTab(tab: ResultTab): SerializedTab {
  const inlineContent = !tab.filePath && tab.content.length <= MAX_INLINE_CONTENT_CHARS ? tab.content : ""
  return { ...tab, content: inlineContent, createdAt: tab.createdAt.toISOString() }
}

function deserializeTab(entry: SerializedTab): ResultTab | null {
  if (!entry?.id || !entry?.type) return null
  const createdAt = new Date(entry.createdAt)
  if (Number.isNaN(createdAt.getTime())) return null
  return { ...entry, createdAt }
}

function persist(sessionId: string, state: SerializedState): void {
  try {
    localStorage.setItem(storageKey(sessionId), JSON.stringify(state))
  } catch {
    // 配额不足:只告警并放弃本次写入(下次 mutation 会再尝试)。不再「整份去掉 content
    // 再序列化一次」重试——失败路径上再付一次全量 stringify 正是要消除的开销。
    console.warn("[TabStateStore] save failed (quota exceeded)", sessionId)
  }
}

/** 尚未落盘的完整存档(每个 session 只保留最新一份,旧的在补写时被覆盖)。 */
const pendingWrites = new Map<string, SerializedState>()
let flushScheduled = false

/** 同步落盘所有延后写入:卸载/刷新前调用,保证最后一次写入不丢。 */
export function flushPendingTabWrites(): void {
  for (const [sessionId, state] of pendingWrites) {
    pendingWrites.delete(sessionId)
    persist(sessionId, state)
  }
}

function scheduleFlush(): void {
  if (flushScheduled) return
  flushScheduled = true
  const run = () => {
    flushScheduled = false
    flushPendingTabWrites()
  }
  if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 1_000 })
  else setTimeout(run, 0)
}

// onCleanup 不覆盖浏览器刷新,页面真正卸载时把挂起的写入同步刷掉。
if (typeof window !== "undefined") window.addEventListener("pagehide", flushPendingTabWrites)

function writeState(sessionId: string, state: SerializedState): void {
  pendingWrites.delete(sessionId)
  const inlineChars = state.tabs.reduce((total, tab) => total + tab.content.length, 0)
  if (inlineChars <= SYNC_WRITE_MAX_INLINE_CHARS) {
    persist(sessionId, state)
    return
  }
  // 大存档:先同步写一份去掉 content 的元数据保底(tab 列表/activeId 不丢),
  // 完整内容推迟到空闲帧补写,不在切换会话的关键帧上做全量序列化。
  persist(sessionId, { ...state, tabs: state.tabs.map((tab) => ({ ...tab, content: "" })) })
  pendingWrites.set(sessionId, state)
  scheduleFlush()
}

function restore(parsed: SerializedState): PersistedTabState | null {
  if (parsed?.version !== 1 || !Array.isArray(parsed.tabs)) return null
  const tabs = parsed.tabs.flatMap((t) => {
    const restored = deserializeTab(t)
    return restored ? [restored] : []
  })
  if (tabs.length === 0) return { tabs: [], activeId: null }
  const activeId = tabs.some((t) => t.id === parsed.activeId) ? (parsed.activeId as string) : null
  return { tabs, activeId }
}

export function saveSessionTabs(sessionId: string, tabs: ResultTab[], activeId: string | null): void {
  const persistableTabs = tabs.filter(isPersistable)
  // 超上限时按 lastActivatedAt 保留最近访问的 tab,activeId 始终保留
  const keepIds = new Set(
    persistableTabs
      .slice()
      .sort((a, b) => (b.lastActivatedAt ?? 0) - (a.lastActivatedAt ?? 0))
      .slice(0, MAX_PERSISTED_TABS)
      .map((t) => t.id),
  )
  if (activeId) keepIds.add(activeId)
  const kept = persistableTabs.filter((t) => keepIds.has(t.id))
  writeState(sessionId, {
    version: 1,
    savedAt: Date.now(),
    activeId,
    tabs: kept.map(serializeTab),
  })
}

export function loadSessionTabs(sessionId: string): PersistedTabState | null {
  // 挂起的完整存档是最新真相(尚未落盘),优先于 localStorage 里的元数据保底版本。
  const pending = pendingWrites.get(sessionId)
  if (pending !== undefined) return restore(pending)
  let raw: string | null = null
  try {
    raw = localStorage.getItem(storageKey(sessionId))
  } catch {
    return null
  }
  if (!raw) return null
  try {
    return restore(JSON.parse(raw) as SerializedState)
  } catch {
    return null
  }
}

export function clearSessionTabs(sessionId: string): void {
  // 挂起的写入必须一起丢弃,否则空闲帧会把刚清掉的 key 重新写回来。
  pendingWrites.delete(sessionId)
  try {
    localStorage.removeItem(storageKey(sessionId))
  } catch {
    // ignore
  }
}
