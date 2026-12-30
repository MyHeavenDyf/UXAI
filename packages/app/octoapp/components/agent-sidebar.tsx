import type { Session } from "@opencode-ai/sdk/v2/client"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { DialogDeleteSession } from "@/components/dialog-delete-session"
import { showToast } from "@opencode-ai/ui/toast"
import { batch, createEffect, createMemo, createResource, createSignal, on, onCleanup, onMount, Show, type JSX } from "solid-js"
import { createStore, produce, reconcile } from "solid-js/store"
import { useLocation, useNavigate } from "@solidjs/router"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { sessionTitle } from "@/utils/session-title"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { tracker } from "@/utils/tracker"
import { pickNextSession } from "@/utils/session-delete"
import { useSessionDelete } from "@/hooks/use-session-delete"
import { useSessionPin, peekRecentPositionBeforePin } from "@/hooks/use-session-pin"
// disableIframesDuringDrag is currently unused after recent refactors
// import { disableIframesDuringDrag } from "@/utils/iframe-drag"
import { SidebarShell, SidebarSectionHeader } from "@/components/sidebar-shell"
import { SessionList } from "@/components/session-list"
import { SessionContextMenu } from "@/components/session-context-menu"
import { IconScheduleClock } from "@/components/schedule-icons"

export type SidebarGroup = { id: string; name: string; studio_mode?: "conversation" | "board" }

export type SessionDropTarget =
  | { type: "session"; sessionId: string; position: "before" | "after"; section: "pinned" | "recent" | "group"; groupId?: string }
  | { type: "section"; section: "pinned" | "recent" }
  | { type: "group"; groupId: string }

export type BeforeSectionApi = {
  sessions: Session[]
  onSessionClick: (s: Session) => void
  onSessionContextMenu: (s: Session, e: MouseEvent) => void
  activeSessionId: () => string | undefined
  isContextTarget: (s: Session) => boolean
  isPinned: (s: Session) => boolean
  renamingId: () => string | null
  renameDraft: () => string
  onRenameInput: (v: string) => void
  onRenameSave: () => void
  onRenameCancel: () => void
  stable: () => boolean
  deleteSessions: (sessions: Session[]) => Promise<void>
  draggingSessionId: () => string | null
  dragOverSessionId: () => string | null
  sessionDropPosition: () => "before" | "after" | null
  onSessionDragStart: (session: Session) => void
  onSessionDragEnd: () => void
  onSessionDragOver: (e: DragEvent, session: Session) => void
  onSessionDragLeave: (e: DragEvent, session: Session) => void
  handleSessionDrop: (target: SessionDropTarget) => void
  /** Leading content renderer passed through to nested session rows (e.g. studio thumbnails). */
  renderLeading?: (session: Session) => JSX.Element
}

export type RecentSectionApi = {
  activeID: () => string | undefined
  sessions: () => Session[]
  append: (sessions: Session[]) => void
  allSessions?: () => Session[]
  dropGroup?: (id: string) => void
  renderList: (sessions: Session[], groupID?: string) => JSX.Element
  hasMore: () => boolean
  loading: () => boolean
  loadMore: () => void
}

export type AgentSidebarProps = {
  /** Studio renders pinned, grouped and recent rows inside its two scrollable panes. */
  studioLayout?: boolean
  renderRecent?: (api: RecentSectionApi) => JSX.Element
  /** Pagination trigger. Defaults to scroll/viewport loading; manual callers use RecentSectionApi.loadMore. */
  loadMoreMode?: "scroll" | "manual"
  /** Optional move policy, checked before pinning, grouping or reordering. */
  canMoveSession?: (source: Session, target: SessionDropTarget, destination?: Session) => boolean
  /** Classifies sessions created by scheduled-task runs. When provided, those
   *  sessions leave the "最近" section and render in a dedicated "定时任务"
   *  section at the top of the sidebar (above 置顶/分组/最近; insight/design sidebars). */
  isScheduledSession?: (session: Session) => boolean
  /** M11-0-12 / D-6: surface the schedule index's error/loading state in the sidebar. */
  scheduleError?: Error
  scheduleLoading?: boolean
  /** Keep matching rows from a separate data source when the primary list refreshes. */
  retainSessionOnRefresh?: (session: Session) => boolean
  /** Called after successful local deletion or a matching server deletion event. May be called more than once. */
  onSessionDeleted?: (session: Session) => void
  onNavigation?: (target: "project" | "skills" | "assets" | "design_system" | "best_practices" | "schedule" | "settings" | "update") => void
  // ── Data ──
  /** Current project directory. Caller is responsible for resolving this. */
  directory: string | null | undefined
  /** Agent string to filter sessions by */
  agentFilter: string
  rootSessionsOnly?: boolean
  /** Custom list params passed to client.session.list() */
  listParams?: Record<string, unknown>
  /** Custom session fetcher. When provided, replaces the default client.session.list() call.
   *  Should return ALL sessions for the directory; AgentSidebar handles sort/filter/pagination. */
  fetchSessions?: (directory: string) => Promise<Session[]>
  /** Server-side pagination fetcher. When provided, AgentSidebar fetches one page at a time
   *  on scroll instead of loading all sessions upfront. The cursor is an opaque string whose
   *  meaning is defined by the implementation (e.g. composite cursor for cursor-based APIs,
   *  offset for offset-based APIs). Return nextCursor=undefined when there are no more pages. */
  fetchSessionPage?: (directory: string, cursor?: string) => Promise<{ sessions: Session[], nextCursor?: string }>
  /** Show the first page while pinned and grouped sessions are being loaded. */
  showFirstPageEarly?: boolean
  /** Optional fetcher for pinned sessions. When provided, the returned sessions are merged into
   *  the list on first load so pinned sessions remain visible even if their update time is old.
   *  If omitted, AgentSidebar will not fetch pinned sessions separately. */
  fetchPinnedSessions?: (directory: string) => Promise<Session[]>
  /** Optional fetcher for sessions that belong to a group. When provided, the returned sessions are merged into
   *  the list on first load so group sessions are available immediately without scroll-loading. */
  fetchGroupSessions?: (directory: string) => Promise<Session[]>
  /** Optional fetcher for a single session by ID. Used to backfill the current active session
   *  when it is not included in the first page (e.g. deep-linked old sessions). */
  fetchSessionById?: (directory: string, sessionID: string) => Promise<Session | null | undefined>

  // ── Routes ──
  /** Build URL for an existing session */
  buildSessionRoute: (session: Session) => string
  /** Build URL for "new session" (lazy navigate) */
  buildNewRoute: () => string
  /** Build URL after deleting active session. Receives the deleted session. */
  buildDeleteFallback: (session: Session) => string
  /** Extract active session ID from current URL. Return undefined if none. */
  activeSessionId: () => string | undefined

  // ── UI ──
  sectionTitle: string
  sectionIcon?: () => JSX.Element
  newButtonText?: string
  trackerModule?: string
  /** Rendered above the main section. Receives the full session list and handlers so callers can render grouped sessions. */
  beforeSection?: (api: BeforeSectionApi) => JSX.Element
  inlineBeforeSection?: boolean

  /** Leading content rendered in each session row's left slot (e.g. studio thumbnails). Replaces the status indicator when provided. */
  renderLeading?: (session: Session) => JSX.Element
  /** Content rendered at the right edge of the new-session button row (passed to the shell). */
  newButtonSuffix?: () => JSX.Element
  /** Content rendered between the new-session button and the divider (passed to the shell). */
  headerExtra?: () => JSX.Element
  /** Called with the current session list whenever it changes (e.g. to batch-load thumbnails). */
  onSessionsChange?: (sessions: Session[]) => void

  /** Called when a session is clicked, before navigation. Useful for parent components to react to clicks even when the URL does not change. */
  onSessionClick?: (session: Session) => void
  /** Called when the user clicks the top "new session" button, before navigation. Returning false marks the action as fully
   *  handled by the caller (it owns tracking + navigation), so AgentSidebar skips its own navigate() — e.g. studio's
   *  composer-reset flow navigates with extra query state. */
  onNewSession?: () => boolean | void
  /** Called after scrolling reveals more recent sessions. */
  onLoadMore?: (limit: number) => void
  /** Whether to report the start of a server pagination request. Defaults to true. */
  trackLoadMoreRequest?: boolean

  // ── Groups (optional, for make/design) ──
  /** Available groups. When provided, the context menu shows a "移动到分组" submenu. */
  groups?: SidebarGroup[]
  /** Session-to-group mapping (sessionId -> { groupId, position }). Sessions with a mapping are excluded from "最近". */
  sessionGroupMapping?: Record<string, { groupId: string; position: number }>
  /** Called when the user selects a group in the "移动到分组" submenu. */
  onMoveToGroup?: (session: Session, groupId: string) => Promise<void> | void
  /** Called when the user clicks "移出此分组" in the context menu. */
  onRemoveFromGroup?: (session: Session) => Promise<void> | void
  /** Called when the user clicks "新建分组" in the "移动到分组" submenu. Implementations should open the create-group dialog, then move the current session into the newly created group. */
  onCreateGroupForSession?: (session: Session) => void
  /** Called when a session is reordered within a group via DnD. */
  onReorderGroupSessions?: (groupId: string, sourceId: string, targetId: string, position: "before" | "after") => Promise<void> | void

  // ── UI toggles ──
  showProjectInfo?: boolean
  showBottomNav?: boolean
  /** 是否显示底部导航中的"记忆"入口(打开记忆弹窗)。默认不显示,由需要的页面显式开启 */
  showMemoryEntry?: boolean

  // ── Settings (optional) ──
  showSettings?: boolean
  onSettingsClick?: () => void

  // ── Nav (optional) ──
  sidebarSourceKey?: "cowork" | "make" | "insight"
  /** Custom handler for skill button click. If provided, overrides default navigation to /skills. */
  onSkillClick?: () => void
  /** When true, highlights the skill button (for inline panel mode). */
  skillsActive?: boolean
}

// Module-level cache: AgentSidebar unmounts on every route switch (design↔insight),
// and createResource is per-instance — without caching, each remount fires
// fetchSessionPage + fetchPinnedSessions + fetchGroupSessions (3 requests) even
// when nothing changed. This seeds the fetcher from the last result within
// SIDEBAR_STALE_MS so rapid tab toggling (no session events between) is free.
// Bust on SSE session events / explicit refetch so stale data never lingers.
const SIDEBAR_STALE_MS = 30_000
const SIDEBAR_CACHE_MAX = 8
const sidebarCache = new Map<string, { sessions: Session[]; cursor?: string; at: number }>()

function writeSidebarCache(key: string, value: { sessions: Session[]; cursor?: string; at: number }) {
  sidebarCache.set(key, value)
  if (sidebarCache.size <= SIDEBAR_CACHE_MAX) return
  const oldest = [...sidebarCache.entries()].sort((a, b) => a[1].at - b[1].at)[0]
  if (oldest) sidebarCache.delete(oldest[0])
}

export function AgentSidebar(props: AgentSidebarProps) {
  const globalSDK = useGlobalSDK()
  const globalSync = useGlobalSync()
  const navigate = useNavigate()
  const location = useLocation()
  const dialog = useDialog()
  const layout = useLayout()
  const language = useLanguage()
  const removeSession = useSessionDelete()

  const resolvedDir = () => props.directory ?? undefined
  const matchesSession = (session: Session) =>
    session.agent === props.agentFilter && (!props.rootSessionsOnly || !session.parentID)
  const cacheKey = (dir: string) =>
    `${globalSDK.url}\n${props.agentFilter}\n${dir}${props.rootSessionsOnly ? "\nroots" : ""}`
  const [fetchedDir, setFetchedDir] = createSignal<string>()
  const [sessionList, setSessionList] = createStore<Session[]>([])
  let loadRevision = 0
  let loadEvents: PendingSessionEvent[] | undefined
  onCleanup(() => { loadRevision++ })

  const isOnboarding = createMemo(() => !resolvedDir())

  // Declared before createResource: the fetcher runs synchronously up to its
  // first await, and the cache-hit branch calls setSessionCursor synchronously.
  const [sessionCursor, setSessionCursor] = createSignal<string | undefined>(undefined)

  const [sessions, { refetch: refetchResource }] = createResource(
    () => isOnboarding() ? "" : (resolvedDir() ?? ""),
    async (d: string) => {
      const revision = ++loadRevision
      loadEvents = undefined
      if (!d) {
        setFetchedDir(d)
        return [] as Session[]
      }
      const key = cacheKey(d)
      const cached = sidebarCache.get(key)
      if (cached && Date.now() - cached.at < SIDEBAR_STALE_MS) {
        setSessionCursor(cached.cursor)
        setFetchedDir(d)
        return cached.sessions
      }
      try {
        if (props.fetchSessionPage) {
          const current = () => loadRevision === revision && resolvedDir() === d
          const page = props.fetchSessionPage(d)
          const pinnedRequest = props.fetchPinnedSessions?.(d) ?? Promise.resolve([])
          const groupRequest = props.fetchGroupSessions?.(d) ?? Promise.resolve([])
          if (props.showFirstPageEarly) {
            loadEvents = []
            if (fetchedDir() !== d) {
              let published = false
              setSessionCursor(undefined)
              const publish = (rows: Session[]) => {
                if (!current()) return
                batch(() => {
                  if (!published) {
                    published = true
                    setSessionList(reconcile(sessionList.filter((session) => session.directory === d), { key: "id" }))
                  }
                  setSessionList(produce((draft) => {
                    const ids = new Set(draft.map((session) => session.id))
                    draft.push(...rows.filter((session) => matchesSession(session) && !ids.has(session.id)))
                  }))
                  loadEvents?.forEach(applySessionEvent)
                })
              }
              void page.then((result) => publish(result.sessions), () => {})
              void pinnedRequest.then(publish, () => {})
              void groupRequest.then(publish, () => {})
            }
          }
          const requests = [page, pinnedRequest, groupRequest] as const
          const [result, pinned, grouped, complete] = props.showFirstPageEarly
            ? await Promise.allSettled(requests).then(([first, pins, groups]) => {
                for (const response of [first, pins, groups]) {
                  if (response.status === "rejected") console.error("[agent-sidebar] session fetch failed", response.reason)
                }
                const previous = sessionList.filter((session) => session.directory === d)
                return [
                  first.status === "fulfilled" ? first.value : { sessions: previous, nextCursor: sessionCursor() },
                  pins.status === "fulfilled" ? pins.value : previous.filter((session) => session.pinned),
                  groups.status === "fulfilled" ? groups.value : previous.filter((session) => props.sessionGroupMapping?.[session.id]),
                  first.status === "fulfilled" && pins.status === "fulfilled" && groups.status === "fulfilled",
                ] as const
              })
            : await Promise.all(requests).then(([first, pins, groups]) => [first, pins, groups, true] as const)
          if (!current()) return [] as Session[]
          setSessionCursor(result.nextCursor)
          const pinnedIds = new Set(pinned.map(s => s.id))
          const groupedDeduped = grouped.filter(s => !pinnedIds.has(s.id))
          const existingIds = new Set([...pinnedIds, ...groupedDeduped.map(s => s.id)])
          const sorted = result.sessions
            .filter(s => !existingIds.has(s.id))
            .sort((a, b) => (b.time.updated ?? 0) - (a.time.updated ?? 0))
          const merged = [...pinned, ...groupedDeduped, ...sorted].filter(matchesSession)
          if (complete && !loadEvents?.length) writeSidebarCache(key, { sessions: merged, cursor: result.nextCursor, at: Date.now() })
          setFetchedDir(d)
          return merged
        }
        const data = props.fetchSessions
          ? await props.fetchSessions(d)
          : ((await globalSDK.createClient({ directory: d }).session.list(props.listParams as any)).data ?? []) as Session[]
        const sorted = data.sort((a, b) => (b.time.updated ?? 0) - (a.time.updated ?? 0))
        const merged = sorted.filter(matchesSession)
        writeSidebarCache(key, { sessions: merged, cursor: undefined, at: Date.now() })
        setFetchedDir(d)
        return merged
      } catch (err) {
        if (resolvedDir() !== d) return [] as Session[]
        setFetchedDir(d)
        console.error("[agent-sidebar] session fetch failed", { dir: d, error: String(err) })
        return [] as Session[]
      }
    },
  )

  // Bust the per-directory sidebar cache. Called on SSE session events and every
  // explicit refetch so the fetcher always hits the network when data may have changed.
  const bustSidebarCache = () => {
    const d = resolvedDir()
    if (d) sidebarCache.delete(cacheKey(d))
  }
  // Wrap refetch to bust cache first — without this, refetch() would serve stale
  // cache instead of re-requesting from the server.
  const refetch = () => { bustSidebarCache(); return refetchResource() }

  const [loadingMoreSessions, setLoadingMoreSessions] = createSignal(false)
  const useServerPagination = () => !!props.fetchSessionPage
  const [pinnedCollapsed, setPinnedCollapsed] = createSignal(false)
  const [scheduleCollapsed, setScheduleCollapsed] = createSignal(false)
  // Declared before loadMoreFromServer and the auto-fill effects below: every
  // auto-fill path must gate on collapsed() — in inlineBeforeSection mode
  // (insight sidebar) collapsing the recent section unmounts SessionList but
  // keeps the scroll container alive, so scrollHeight <= clientHeight holds
  // and the "viewport not filled" heuristic would otherwise keep fetching
  // pages until the cursor is exhausted.
  const [collapsed, setCollapsed] = createSignal(false)

  const [draggingSessionId, setDraggingSessionId] = createSignal<string | null>(null)
  const [dragOverSessionId, setDragOverSessionId] = createSignal<string | null>(null)
  const [sessionDropPosition, setSessionDropPosition] = createSignal<"before" | "after" | null>(null)
  let restoreIframes: (() => void) | undefined
  let scrollContainer: HTMLDivElement | undefined

  const pinnedSessions = createMemo(() =>
    sessionList.filter(s => s.pinned).sort((a, b) => Number(a.sort_order) - Number(b.sort_order))
  )
  const recentSessions = createMemo(() =>
    sessionList
      .filter(s => !s.pinned && !props.sessionGroupMapping?.[s.id] && !props.isScheduledSession?.(s))
      .sort((a, b) => {
        const sa = Number(a.sort_order), sb = Number(b.sort_order)
        if (sa !== sb) return sa - sb
        return (b.time.updated ?? 0) - (a.time.updated ?? 0)
      })
  )
  // 定时执行会话分区:与「最近」同序(sort_order 优先、time 次之),置顶/进分组
  // 的仍留在原分区(用户显式动作优先于来源分类)。
  const scheduledSessions = createMemo(() =>
    props.isScheduledSession
      ? sessionList
          .filter(s => props.isScheduledSession!(s) && !s.pinned && !props.sessionGroupMapping?.[s.id])
          .sort((a, b) => {
            const sa = Number(a.sort_order), sb = Number(b.sort_order)
            if (sa !== sb) return sa - sb
            return (b.time.updated ?? 0) - (a.time.updated ?? 0)
          })
      : [],
  )

  const VISIBLE_BATCH = 30
  const [visibleCount, setVisibleCount] = createSignal(VISIBLE_BATCH)
  const displayedRecentSessions = createMemo(() =>
    useServerPagination() ? recentSessions() : recentSessions().slice(0, visibleCount())
  )
  const hasMoreSessions = createMemo(() =>
    useServerPagination() ? sessionCursor() !== undefined : visibleCount() < recentSessions().length
  )

  const loadMoreFromServer = async (fromScroll = false) => {
    if (collapsed() || loadingMoreSessions() || sessionCursor() === undefined) return
    const d = resolvedDir()
    if (!d || !props.fetchSessionPage) return
    if (props.trackLoadMoreRequest !== false) {
      tracker.interaction({ module: props.trackerModule ?? "session", name: "load-more-sessions" })
    }
    setLoadingMoreSessions(true)
    try {
      let cursor = sessionCursor()
      let emptyPages = 0
      let loadedAny = false
      while (cursor !== undefined && emptyPages < 10) {
        const result = await props.fetchSessionPage(d, cursor)
        if (resolvedDir() !== d) return
        setSessionCursor(result.nextCursor)
        cursor = result.nextCursor
        const sorted = result.sessions.sort((a, b) => (b.time.updated ?? 0) - (a.time.updated ?? 0))
        const filtered = sorted.filter(matchesSession)
        const existingIds = new Set(sessionList.map(s => s.id))
        const deduped = filtered.filter(s => !existingIds.has(s.id))
        if (deduped.length > 0) {
          const previousRecentCount = recentSessions().length
          setSessionList(produce((draft) => { draft.push(...deduped) }))
          loadedAny = true
          // 只有「最近」真正进了新会话才算翻页到位。定时执行会话会被分类进
          // 「定时任务」分区(置顶/分组同理不进「最近」):若本页全是这类会话
          // 就 break,高频任务的执行会话占满每页分页槽位后,「最近」永远长不
          // 回来、原对话被推到后续页整页不出现 —— 表现为"原对话从侧栏消失"。
          // 继续翻页直到「最近」有增量;空页计数兜底,单次调用最多扫 10 页。
          if (recentSessions().length > previousRecentCount) {
            if (fromScroll) props.onLoadMore?.(recentSessions().length)
            break
          }
        }
        emptyPages++
      }
      if (!loadedAny) setSessionCursor(undefined)
    } catch (err) {
      console.error("[agent-sidebar] loadMoreFromServer failed", { dir: d, error: String(err) })
    } finally {
      setLoadingMoreSessions(false)
    }
  }

  createEffect(on(resolvedDir, () => { userScrolled = false; setVisibleCount(VISIBLE_BATCH); setSessionCursor(undefined) }, { defer: true }))

  // Watching collapsed as well as the list: skip fill checks while the recent
  // section is collapsed (the list is hidden, so scrollHeight is meaningless),
  // and re-check on expand so a viewport grown while collapsed still auto-fills.
  createEffect(
    on([displayedRecentSessions, collapsed], () => {
      if (collapsed() || props.loadMoreMode === "manual") return
      requestAnimationFrame(() => {
        if (!scrollContainer || !scrollContainer.clientHeight) return
        if (hasMoreSessions() && scrollContainer.scrollHeight <= scrollContainer.clientHeight) {
          if (useServerPagination()) void loadMoreFromServer()
          else setVisibleCount((prev) => prev + VISIBLE_BATCH)
        }
      })
    }),
  )

  const { togglePin: togglePinSession } = useSessionPin()

  async function togglePin(id: string, options?: { skipRestore?: boolean }) {
    const idx = sessionList.findIndex(s => s.id === id)
    if (idx < 0) return
    const session = sessionList[idx]
    const d = resolvedDir()
    if (!d) return
    const newVal = !session.pinned
    tracker.interaction({ module: props.trackerModule ?? "session", name: newVal ? "pin-session" : "unpin-session" })
    const previousSortOrder = session.sort_order
    // Position to restore on unpin: sort_order alone can't pin the slot because
    // sessions created before any manual reorder share sort_order 0 and are then
    // ordered by activity time — which pin/unpin itself bumps. So we also
    // remember the neighbour below it and reinsert before it afterwards.
    const remembered = peekRecentPositionBeforePin(id)
    const restore = remembered?.order ?? 0
    const anchorId = remembered?.nextId
    const anchorAtEnd = remembered?.atEnd ?? false
    const recentBeforePin = recentSessions()
    const pos = recentBeforePin.findIndex(s => s.id === id)
    const nextId = pos >= 0 ? recentBeforePin[pos + 1]?.id : undefined
    const atEnd = pos >= 0 && pos === recentBeforePin.length - 1
    if (newVal) {
      batch(() => {
        setSessionList(idx, "sort_order", -1)
        setSessionList(idx, "pinned", true)
      })
    } else {
      batch(() => {
        setSessionList(idx, "pinned", false)
        setSessionList(idx, "sort_order", restore)
      })
    }
    bustSidebarCache()
    try {
      await togglePinSession(
        id,
        newVal,
        d,
        newVal
          ? { rememberRecentOrder: Number(previousSortOrder), rememberNextId: nextId, rememberAtEnd: atEnd }
          : { restoreRecentOrder: restore },
      )
    } catch (err) {
      // Revert optimistic update on failure
      batch(() => {
        setSessionList(idx, "pinned", !newVal)
        setSessionList(idx, "sort_order", previousSortOrder)
      })
      throw err
    }
    // Reinsert the unpinned session at its previous slot: before the session
    // that used to sit below it, or at the very bottom if it was last. Skipped
    // when the caller will reorder anyway (drag-drop). This runs outside the
    // pin try/catch: it is a cosmetic follow-up, so a failure here must not
    // revert an unpin that already succeeded server-side.
    if (!newVal && !options?.skipRestore && resolvedDir() === d) {
      try {
        const recent = recentSessions()
        if (anchorId && recent.some(s => s.id === anchorId)) {
          await reorderRecent(id, anchorId, "before")
        } else if (anchorAtEnd) {
          const last = recent.filter(s => s.id !== id).at(-1)
          if (last) await reorderRecent(id, last.id, "after")
        }
      } catch (err) {
        console.error("[agent-sidebar] restore unpinned session position failed", { id, anchorId, error: String(err) })
      }
    }
  }

  async function reorderPinned(sourceId: string, targetId: string, position: "before" | "after") {
    const ids = pinnedSessions().map(s => s.id).filter(id => id !== sourceId)
    const targetIdx = ids.indexOf(targetId)
    if (targetIdx === -1) return
    ids.splice(position === "before" ? targetIdx : targetIdx + 1, 0, sourceId)
    ids.forEach((id, i) => {
      const idx = sessionList.findIndex(s => s.id === id)
      if (idx >= 0) setSessionList(idx, "sort_order", i)
    })
    const d = resolvedDir()
    if (!d) return
    bustSidebarCache()
    const client = globalSDK.createClient({ directory: d })
    await client.session.reorder({ ids })
  }

  async function reorderRecent(sourceId: string, targetId: string, position: "before" | "after") {
    const ids = recentSessions().map(s => s.id).filter(id => id !== sourceId)
    const targetIdx = ids.indexOf(targetId)
    if (targetIdx === -1) { ids.push(sourceId) } else {
      ids.splice(position === "before" ? targetIdx : targetIdx + 1, 0, sourceId)
    }
    ids.forEach((id, i) => {
      const idx = sessionList.findIndex(s => s.id === id)
      if (idx >= 0) setSessionList(idx, "sort_order", i)
    })
    const d = resolvedDir()
    if (!d) return
    bustSidebarCache()
    const client = globalSDK.createClient({ directory: d })
    await client.session.reorder({ ids })
  }

  function handleSessionDragStart(session: Session) {
    const frames = [...document.querySelectorAll("iframe")]
    const saved = frames.map((f) => f.style.pointerEvents)
    frames.forEach((f) => (f.style.pointerEvents = "none"))
    restoreIframes = () => { frames.forEach((f, i) => (f.style.pointerEvents = saved[i])) }
    setTimeout(() => setDraggingSessionId(session.id), 0)
  }

  function handleSessionDragEnd() {
    setDraggingSessionId(null)
    setDragOverSessionId(null)
    setSessionDropPosition(null)
    restoreIframes?.()
    restoreIframes = undefined
  }

  function handleSessionDragOver(e: DragEvent, session: Session) {
    if (!draggingSessionId() || draggingSessionId() === session.id) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move"
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setDragOverSessionId(session.id)
    setSessionDropPosition(e.clientY - rect.top < rect.height / 2 ? "before" : "after")
  }

  function handleSessionDragLeave(e: DragEvent, session: Session) {
    const related = e.relatedTarget as Node | null
    if (related && (e.currentTarget as HTMLElement).contains(related)) return
    if (dragOverSessionId() === session.id) setDragOverSessionId(null)
  }

  async function performSessionMove(target: SessionDropTarget) {
    const sourceId = draggingSessionId()
    // Reset the drag UI up front (clears the highlight, restores iframe
    // pointer-events) instead of waiting for the awaited pin/unpin below, which
    // can take a network round-trip and would otherwise leave the sidebar in a
    // "still dragging" state after the drop.
    handleSessionDragEnd()
    if (!sourceId) return
    const source = sessionList.find(s => s.id === sourceId)
    if (!source) return
    if (
      props.canMoveSession?.(
        source,
        target,
        target.type === "session" ? sessionList.find((session) => session.id === target.sessionId) : undefined,
      ) === false
    ) return

    try {
      const mod = props.trackerModule ?? "session"
      const sourceIsPinned = !!source.pinned
      const sourceGroup = props.sessionGroupMapping?.[sourceId]?.groupId

      if (target.type === "session") {
        const { sessionId: targetId, position, section, groupId } = target
        if (sourceId === targetId) return
        if (section === "pinned") {
          if (!sourceIsPinned) {
            if (sourceGroup) props.onRemoveFromGroup?.(source)
            // Await the pin toggle so its server-side reorder lands before the
            // explicit drag reorder below (otherwise they can interleave and the
            // dragged position is lost on refetch).
            await togglePin(sourceId)
          }
          tracker.interaction({ module: mod, name: "reorder-pinned-session" })
          void reorderPinned(sourceId, targetId, position)
        } else if (section === "recent") {
          // Await the unpin toggle so its sort_order write lands before the drag
          // reorder below; concurrent requests can otherwise persist the wrong
          // order on the server. The drag reorder below sets the final position,
          // so skip the pin toggle's own position restore.
          if (sourceIsPinned) await togglePin(sourceId, { skipRestore: true })
          if (sourceGroup) props.onRemoveFromGroup?.(source)
          tracker.interaction({ module: mod, name: "reorder-recent-session" })
          void reorderRecent(sourceId, targetId, position)
        } else if (section === "group" && groupId) {
          if (sourceIsPinned) void togglePin(sourceId)
          if (sourceGroup !== groupId) {
            tracker.interaction({ module: mod, name: "drag-session-to-group" })
            await props.onMoveToGroup?.(source, groupId)
          } else {
            tracker.interaction({ module: mod, name: "reorder-group-session" })
          }
          void props.onReorderGroupSessions?.(groupId, sourceId, targetId, position)
        }
      } else if (target.type === "section") {
        if (target.section === "pinned") {
          if (!sourceIsPinned) {
            if (sourceGroup) props.onRemoveFromGroup?.(source)
            void togglePin(sourceId)
          }
          tracker.interaction({ module: mod, name: "drag-session-to-pinned" })
        } else if (target.section === "recent") {
          if (sourceIsPinned) void togglePin(sourceId)
          if (sourceGroup) props.onRemoveFromGroup?.(source)
          tracker.interaction({ module: mod, name: "drag-session-to-recent" })
        }
      } else if (target.type === "group" && target.groupId) {
        if (sourceIsPinned) void togglePin(sourceId)
        if (sourceGroup !== target.groupId) {
          tracker.interaction({ module: mod, name: "drag-session-to-group" })
          await props.onMoveToGroup?.(source, target.groupId)
        }
      }
    } catch (err) {
      console.error("[agent-sidebar] performSessionMove failed", { error: String(err) })
    }
  }

  createEffect(
    on(
      sessions,
      (data) => {
        if (!data) return
        const retained = props.retainSessionOnRefresh
          ? sessionList.filter(
              (session) =>
                props.retainSessionOnRefresh?.(session) &&
                !data.some((item) => item.id === session.id) &&
                session.directory === resolvedDir() &&
                session.agent === props.agentFilter,
            )
          : []
        batch(() => {
          setSessionList(reconcile([...data, ...retained], { key: "id" }))
          const events = loadEvents
          loadEvents = undefined
          events?.forEach(applySessionEvent)
        })
      },
      { defer: true },
    ),
  )

  // Notify callers (e.g. studio's thumbnail loader) whenever the session list
  // changes — initial load, SSE merges, pin/unpin mutations and reorders.
  createEffect(() => {
    if (sessionList.length === 0) return
    props.onSessionsChange?.(sessionList)
  })

  const stable = createMemo(() => fetchedDir() === resolvedDir())

  let refetchTimer: ReturnType<typeof setTimeout> | undefined
  let importScrollTimer: ReturnType<typeof setTimeout> | undefined
  let pendingScrollId: string | null = null
  let userScrolled = false
  let programmaticScroll = false
  let programmaticScrollTimer: ReturnType<typeof setTimeout> | undefined
  // scrollTop saved when the recent section collapses: unmounting SessionList
  // clamps the browser's scrollTop to 0, so without restoring it on expand the
  // list would always come back at the very top.
  let savedCollapseScrollTop = 0

  type PendingSessionEvent = {
    type: "session.created" | "session.updated" | "session.deleted"
    sessionID: string
    info: Session
  }
  const pendingSessionEvents: PendingSessionEvent[] = []

  // Smooth scrolling keeps emitting scroll events; onScroll refreshes the
  // timer while they arrive, so the flag clears shortly after scrolling stops
  // instead of after an arbitrary fixed delay.
  function armProgrammaticScrollReset() {
    clearTimeout(programmaticScrollTimer)
    programmaticScrollTimer = setTimeout(() => { programmaticScroll = false }, 250)
  }

  function scrollToSession(id: string) {
    const recentIndex = recentSessions().findIndex((session) => session.id === id)
    if (!useServerPagination() && recentIndex >= visibleCount()) setVisibleCount(recentIndex + 1)
    programmaticScroll = true
    clearTimeout(programmaticScrollTimer)
    setTimeout(() => {
      if (!scrollContainer) { programmaticScroll = false; return }
      const el = scrollContainer.querySelector<HTMLElement>(`[data-session-id="${id}"]`)
      if (!el) { programmaticScroll = false; return }
      const containerRect = scrollContainer.getBoundingClientRect()
      const itemRect = el.getBoundingClientRect()
      if (itemRect.top >= containerRect.top + 46 && itemRect.bottom <= containerRect.bottom) {
        programmaticScroll = false
        return
      }
      const elTop = itemRect.top - containerRect.top + scrollContainer.scrollTop
      scrollContainer.scrollTo({ top: Math.max(0, elTop - 46), behavior: "smooth" })
      armProgrammaticScrollReset()
    }, 50)
  }

  function toggleRecentCollapse() {
    tracker.interaction({ module: props.trackerModule ?? "session", name: "toggle-recent-section" })
    const collapsing = !collapsed()
    // Save before setCollapsed: unmounting the list immediately clamps scrollTop.
    if (collapsing && scrollContainer) savedCollapseScrollTop = scrollContainer.scrollTop
    setCollapsed(collapsing)
    if (collapsing) return
    // By the next frame the list is remounted and laid out; restore the saved
    // position (clamped by the browser if content shrank while collapsed) and
    // mark it programmatic so onScroll doesn't treat the restore as a manual
    // scroll (which would suppress auto-scroll-to-active on the next update).
    requestAnimationFrame(() => {
      if (!scrollContainer) return
      programmaticScroll = true
      scrollContainer.scrollTop = savedCollapseScrollTop
      armProgrammaticScrollReset()
    })
  }

  function applySessionEvent(ev: PendingSessionEvent) {
    const sessionID = ev.sessionID
    const info = ev.info
    if (info.directory !== resolvedDir()) return
    const idx = sessionList.findIndex(s => s.id === sessionID)
    if (ev.type === "session.created") {
      if (!matchesSession(info)) return
      if (idx === -1) setSessionList(produce((draft) => { draft.unshift(info) }))
    } else if (ev.type === "session.updated") {
      if (info.time.archived) {
        if (idx >= 0) setSessionList(produce((draft) => { draft.splice(idx, 1) }))
        return
      }
      if (!matchesSession(info)) {
        if (idx >= 0) setSessionList(produce((draft) => { draft.splice(idx, 1) }))
        return
      }
      if (idx >= 0) {
        setSessionList(produce((draft) => { draft[idx] = info }))
      } else {
        setSessionList(produce((draft) => { draft.unshift(info) }))
      }
    } else if (ev.type === "session.deleted") {
      if (idx >= 0) setSessionList(produce((draft) => { draft.splice(idx, 1) }))
    }
  }

  function flushSessionEvents() {
    if (pendingSessionEvents.length === 0) return
    const events = pendingSessionEvents.splice(0, pendingSessionEvents.length)
    // Merge events for the same session: keep the last state, but preserve
    // created/deleted boundaries so a create followed by an delete is handled.
    // If a created event is updated later, apply as created (then update in place);
    // if a created session is deleted, treat it as a no-op.
    const merged = new Map<string, PendingSessionEvent>()
    for (const ev of events) {
      const existing = merged.get(ev.sessionID)
      if (!existing) {
        merged.set(ev.sessionID, ev)
      } else if (existing.type === "session.created" && ev.type === "session.updated") {
        merged.set(ev.sessionID, { type: "session.created", sessionID: ev.sessionID, info: ev.info })
      } else if (existing.type === "session.created" && ev.type === "session.deleted") {
        merged.delete(ev.sessionID)
      } else if (existing.type === "session.updated" && ev.type === "session.deleted") {
        merged.set(ev.sessionID, ev)
      } else if (existing.type === "session.updated" && ev.type === "session.updated") {
        merged.set(ev.sessionID, ev)
      }
    }
    for (const ev of merged.values()) {
      applySessionEvent(ev)
    }
  }

  function scheduleSidebarAction(delay: number, action: () => void | Promise<void>) {
    if (useServerPagination() && pendingSessionEvents.length > 0) flushSessionEvents()
    clearTimeout(refetchTimer)
    refetchTimer = setTimeout(action, delay)
  }

  async function backfillActiveSession(sessionID = props.activeSessionId()) {
    if (!useServerPagination()) return
    const id = sessionID
    if (!id) return
    if (sessionList.some(s => s.id === id)) return
    const d = resolvedDir()
    if (!d) return
    try {
      const session = props.fetchSessionById ? await props.fetchSessionById(d, id) : undefined
      const info = session as Session | undefined
      if (!info) return
      if (resolvedDir() !== d) return
      if (info.directory !== d) return
      if (sessionList.some(s => s.id === id)) return
      if (!matchesSession(info) || info.time.archived) return
      setSessionList(produce((draft) => { draft.unshift(info) }))
      scrollToSession(id)
    } catch (err) {
      console.error("[agent-sidebar] backfill active session failed", { id, dir: d, error: String(err) })
    }
  }

  const unsub = globalSDK.event.listen((e) => {
    const t = e.details.type
    if (t === "session.created" || t === "session.updated" || t === "session.deleted") {
      bustSidebarCache()
      if (t === "session.updated") {
        const activeId = props.activeSessionId()
        if (activeId && !userScrolled) pendingScrollId = activeId
      }
      clearTimeout(refetchTimer)
      const evtProps = e.details.properties as { sessionID?: string; info?: Session }
      if (
        t === "session.deleted" &&
        evtProps.info &&
        evtProps.info.directory === resolvedDir() &&
        evtProps.info.agent === props.agentFilter
      )
        props.onSessionDeleted?.(evtProps.info)
      if (evtProps.sessionID && evtProps.info) {
        const event: PendingSessionEvent = { type: t, sessionID: evtProps.sessionID, info: evtProps.info }
        pendingSessionEvents.push(event)
        if (event.info.directory === resolvedDir()) loadEvents?.push(event)
      }
      // 去抖分路径:服务端分页侧栏(make/insight)的 flushSessionEvents 是纯本地
      // store 合并,无网络往返——固定 1s 会让"发送消息/touch 后会话归位顶部"滞后
      // 一秒,先停在旧位置再"闪"上去;50ms(约三帧)足够合并同一突发内的事件,
      // 又让重排即时可见。非分页路径走 refetch()(网络往返,首轮 MCP 初始化可能
      // 突发大量 session.updated),维持 1s 批量去抖。
      refetchTimer = setTimeout(async () => {
        if (useServerPagination()) {
          flushSessionEvents()
          if (pendingScrollId) {
            const id = pendingScrollId
            pendingScrollId = null
            if (!userScrolled) scrollToSession(id)
          }
        } else {
          pendingSessionEvents.length = 0
          await refetch()
          if (pendingScrollId) {
            const id = pendingScrollId
            pendingScrollId = null
            if (!userScrolled) scrollToSession(id)
          }
        }
      }, useServerPagination() ? 50 : 1000)
    }
  })
  onCleanup(unsub)

  onMount(() => {
    const el = scrollContainer
    if (!el) return
    const onScroll = () => {
      if (programmaticScroll) armProgrammaticScrollReset()
      else userScrolled = true
      if (
        props.loadMoreMode !== "manual" &&
        el.scrollHeight - el.scrollTop - el.clientHeight < 100 &&
        hasMoreSessions() &&
        !collapsed()
      ) {
        if (useServerPagination()) void loadMoreFromServer(true)
        else {
          setVisibleCount(prev => prev + VISIBLE_BATCH)
          props.onLoadMore?.(Math.min(visibleCount(), recentSessions().length))
        }
      }
    }
    el.addEventListener("scroll", onScroll, { passive: true })
    onCleanup(() => el.removeEventListener("scroll", onScroll))

    const resizeObserver = new ResizeObserver(() => {
      if (
        props.loadMoreMode !== "manual" &&
        hasMoreSessions() &&
        el.clientHeight > 0 &&
        el.scrollHeight <= el.clientHeight &&
        !collapsed()
      ) {
        if (useServerPagination()) void loadMoreFromServer()
        else setVisibleCount(prev => prev + VISIBLE_BATCH)
      }
    })
    resizeObserver.observe(el)
    onCleanup(() => resizeObserver.disconnect())
  })
  onCleanup(() => { clearTimeout(refetchTimer) })
  onCleanup(() => clearTimeout(importScrollTimer))
  onCleanup(() => clearTimeout(programmaticScrollTimer))

  // Listen for rename events from chat area to scroll to active session.
  // Guarded like the SSE path: a manual scroll must suppress the bounce-back
  // while reading a given session, including renames from the chat header.
  const handleSessionRenamed = () => {
    const activeId = props.activeSessionId()
    if (!activeId || userScrolled) return
    pendingScrollId = activeId
    scheduleSidebarAction(500, async () => {
      if (useServerPagination()) {
        if (pendingScrollId) {
          const id = pendingScrollId
          pendingScrollId = null
          if (!userScrolled) scrollToSession(id)
        }
      } else {
        await refetch()
        if (pendingScrollId) {
          const id = pendingScrollId
          pendingScrollId = null
          if (!userScrolled) scrollToSession(id)
        }
      }
    })
  }
  window.addEventListener("octo:session-renamed", handleSessionRenamed)
  onCleanup(() => window.removeEventListener("octo:session-renamed", handleSessionRenamed))

  const handleSessionImported = (event: Event) => {
    const detail = (event as CustomEvent<{ sessionID: string; directory: string; agent: string }>).detail
    if (!detail || detail.directory !== resolvedDir() || detail.agent !== props.agentFilter) return
    userScrolled = false
    clearTimeout(importScrollTimer)
    importScrollTimer = setTimeout(async () => {
      if (sessionList.some((session) => session.id === detail.sessionID)) {
        scrollToSession(detail.sessionID)
        return
      }
      if (useServerPagination()) {
        await backfillActiveSession(detail.sessionID)
        return
      }
      await refetch()
      scrollToSession(detail.sessionID)
    }, 100)
  }
  window.addEventListener("octo:session-imported", handleSessionImported)
  onCleanup(() => window.removeEventListener("octo:session-imported", handleSessionImported))

  const [activeNav, setActiveNav] = createSignal<string | null>(null)
  const [creating, setCreating] = createSignal(false)
  let createTimer: ReturnType<typeof setTimeout> | undefined

  onCleanup(() => clearTimeout(createTimer))

  // Refetch on active session change (safety net for event races)
  createEffect(on(props.activeSessionId, (newId, oldId) => {
    if (newId && newId !== oldId) {
      // Navigating to a different session re-enables auto-scroll; a manual
      // scroll should only suppress it while reading a given session.
      userScrolled = false
      scheduleSidebarAction(500, () => {
        if (!useServerPagination()) void refetch()
        else void backfillActiveSession()
      })
    }
  }))

  // Scroll to active session once session list data loads after mount (tab switch).
  // Uses a flag so user clicks on sessions don't re-trigger scrolling.
  let didInitialScroll = false
  createEffect(on(
    () => sessionList.length,
    (len) => {
      if (didInitialScroll) return
      if (len > 0) {
        didInitialScroll = true
        const id = props.activeSessionId()
        if (!id) return
        if (sessionList.some(s => s.id === id)) scrollToSession(id)
        else void backfillActiveSession()
      }
    },
  ))

  createEffect(on(sessions, (data) => {
    if (!data) return
    void backfillActiveSession()
  }, { defer: true }))
  // Scroll to active session after rename
  function scrollToActiveSession() {
    const id = props.activeSessionId()
    if (!id) return
    pendingScrollId = id
  }

  // ── Context menu ──
  const [contextMenu, setContextMenu] = createStore<{
    show: boolean
    x: number
    y: number
    session: Session | null
    hasMessages: boolean
  }>({ show: false, x: 0, y: 0, session: null, hasMessages: false })

  function handleMoveToGroup(session: Session, groupId: string) {
    const mod = props.trackerModule ?? "session"
    tracker.interaction({ module: mod, name: "move-session-to-group" })
    if (session.pinned) void togglePin(session.id, { skipRestore: true })
    void Promise.resolve(props.onMoveToGroup?.(session, groupId)).catch((error: unknown) => showToast({ title: language.t("sidebar.moveGroupFailed"), description: error instanceof Error ? error.message : String(error) }))
    closeContextMenu()
  }

  function handleRemoveFromGroup(session: Session) {
    tracker.interaction({ module: props.trackerModule ?? "session", name: "remove-session-from-group" })
    closeContextMenu()
    void Promise.resolve(props.onRemoveFromGroup?.(session)).then(async () => {
      if (!props.studioLayout) return
      const order = Math.max(0, ...sessionList.map((item) => Number(item.sort_order))) + 1
      await globalSDK.createClient({ directory: session.directory }).session.update({ sessionID: session.id, sort_order: order }, { throwOnError: true })
      const index = sessionList.findIndex((item) => item.id === session.id)
      if (index >= 0) setSessionList(index, "sort_order", order)
    }).catch((error: unknown) => showToast({ title: language.t("sidebar.removeGroupFailed"), description: error instanceof Error ? error.message : String(error) }))
  }

  function handleCreateGroupForSession(session: Session) {
    if (session.pinned) void togglePin(session.id, { skipRestore: true })
    props.onCreateGroupForSession?.(session)
    closeContextMenu()
  }

  function closeContextMenu() {
    setContextMenu("show", false)
  }

  // ── Rename ──
  const [renamingId, setRenamingId] = createSignal<string | null>(null)
  const [renameDraft, setRenameDraft] = createSignal("")

  function startRename(session: Session) {
    setRenamingId(session.id)
    setRenameDraft(sessionTitle(session.title) || language.t("sidebar.untitled"))
  }

  async function saveRename(session: Session) {
    const draft = renameDraft().trim()
    if (!draft || !session.id) { setRenamingId(null); return }
    if (draft === (sessionTitle(session.title) || language.t("sidebar.untitled"))) { setRenamingId(null); return }
    const idx = sessionList.findIndex((s) => s.id === session.id)
    if (idx >= 0) setSessionList(idx, "title", draft)
    setRenamingId(null)
    const mod = props.trackerModule ?? "session"
    tracker.interaction({ module: mod, name: "rename-session" })
    try {
      const client = globalSDK.createClient({ directory: session.directory })
      await client.session.update({ sessionID: session.id, title: draft })
      window.dispatchEvent(new CustomEvent("octo:session-renamed", { detail: { sessionID: session.id, title: draft } }))
    } catch (err) {
      showToast({ title: language.t("sidebar.renameFailed"), description: err instanceof Error ? err.message : String(err) })
      if (idx >= 0) setSessionList(idx, "title", session.title)
    }
    // If renamed session is the active one, scroll to it
    if (session.id === props.activeSessionId()) {
      scrollToActiveSession()
    }
  }

  // ── Delete ──
  async function deleteSession(session: Session) {
    tracker.interaction({ module: props.trackerModule ?? "session", name: "delete-session" })
    const nextSession = pickNextSession(sessionList.filter((s) => !s.time?.archived), session.id)

    const ok = await removeSession(globalSDK.createClient({ directory: session.directory }), session.id)
    if (!ok) return
    globalSync.child(session.directory, { bootstrap: false })[1]("deleted", session.id, true)
    bustSidebarCache()

    closeContextMenu()
    setSessionList(
      produce((draft) => {
        const i = draft.findIndex((s) => s.id === session.id)
        if (i !== -1) draft.splice(i, 1)
      }),
    )
    if (props.activeSessionId() === session.id) {
      navigate(nextSession ? props.buildSessionRoute(nextSession) : props.buildDeleteFallback(session))
    }
    props.onSessionDeleted?.(session)
  }

  async function deleteSessions(sessions: Session[]) {
    if (!sessions.length) return
    tracker.interaction({ module: props.trackerModule ?? "session", name: "delete-sessions-in-group" })
    const ids = new Set(sessions.map(s => s.id))
    const deleted = new Set<string>()
    await Promise.all(sessions.map(async (s) => {
      const ok = await removeSession(globalSDK.createClient({ directory: s.directory }), s.id)
      if (!ok) return
      deleted.add(s.id)
      globalSync.child(s.directory, { bootstrap: false })[1]("deleted", s.id, true)
    }))
    if (deleted.size) {
      bustSidebarCache()
      setSessionList(
        produce((draft) => {
          for (let i = draft.length - 1; i >= 0; i--) {
            if (deleted.has(draft[i].id)) draft.splice(i, 1)
          }
        }),
      )
    }
    const activeId = props.activeSessionId()
    if (activeId && ids.has(activeId)) {
      const remaining = sessionList.filter((s) => !ids.has(s.id) && !s.time?.archived)
      const nextSession = pickNextSession(remaining, activeId)
      navigate(nextSession ? props.buildSessionRoute(nextSession) : props.buildDeleteFallback(sessions[0]))
    }
    sessions.filter((session) => deleted.has(session.id)).forEach((session) => props.onSessionDeleted?.(session))
  }

  function handleContextMenuDelete(session: Session) {
    closeContextMenu()
    dialog.show(() => (
      <DialogDeleteSession
        name={sessionTitle(session.title) ?? language.t("command.session.new")}
        kind={props.studioLayout ? session.studio_mode === "board" ? language.t("sidebar.canvas") : language.t("sidebar.conversation") : undefined}
        onDelete={() => deleteSession(session)}
      />
    ))
  }

  function handleSessionClick(s: Session) {
    const mod = props.trackerModule ?? "session"
    tracker.interaction({ module: mod, name: "select-session" })
    props.onSessionClick?.(s)
    navigate(props.buildSessionRoute(s))
  }

  function handleSessionContextMenu(s: Session, e: MouseEvent) {
    if (renamingId()) setRenamingId(null)
    const hasMessages = s.time.updated > s.time.created
    setContextMenu({ show: true, x: e.clientX, y: e.clientY, session: s, hasMessages })
  }

  function handleRenameSave() {
    const session = sessionList.find((s) => s.id === renamingId())
    if (session) void saveRename(session)
  }

  // ── New session ──
  function newSession() {
    if (creating()) return
    setCreating(true)
    clearTimeout(createTimer)
    createTimer = setTimeout(() => setCreating(false), 500)
    if (props.sidebarSourceKey) {
      layout.lastSessionPerTab.setNewConversation(
        props.sidebarSourceKey === "insight" ? "cowork" : props.sidebarSourceKey,
        true,
      )
    }
    // Caller fully handled the action (returned false): it also owns tracking
    // and navigation (e.g. studio's composer-reset flow).
    if (props.onNewSession?.() === false) return
    const mod = props.trackerModule ?? "session"
    tracker.interaction({ module: mod, name: "new-session" })
    navigate(props.buildNewRoute())
  }

  const renderRecentList = (sessions: Session[], groupID?: string) => (
    <SessionList
      sessions={sessions}
      activeSessionId={props.activeSessionId()}
      stable={stable() || (!!props.showFirstPageEarly && sessions.length > 0)}
      isOnboarding={isOnboarding()}
      hoverOnActive
      leading={props.renderLeading}
      emptyText={props.studioLayout ? "" : undefined}
      onSessionClick={handleSessionClick}
      onSessionContextMenu={handleSessionContextMenu}
      onSessionActionClick={handleSessionContextMenu}
      isContextTarget={(s) => contextMenu.show && contextMenu.session?.id === s.id}
      renamingId={renamingId()}
      renameDraft={renameDraft()}
      onRenameInput={(v) => setRenameDraft(v)}
      onRenameSave={handleRenameSave}
      onRenameCancel={() => setRenamingId(null)}
      itemsDraggable
      draggingSessionId={draggingSessionId()}
      dragOverSessionId={dragOverSessionId()}
      sessionDropPosition={sessionDropPosition()}
      onSessionDragStart={handleSessionDragStart}
      onSessionDragEnd={handleSessionDragEnd}
      onSessionDragOver={handleSessionDragOver}
      onSessionDragLeave={handleSessionDragLeave}
      onSessionDrop={(e, session) => {
        e.preventDefault()
        performSessionMove({
          type: "session",
          sessionId: session.id,
          position: sessionDropPosition() ?? "before",
          section: groupID ? "group" : "recent",
          groupId: groupID,
        })
      }}
      onEmptyDrop={() => performSessionMove(groupID ? { type: "group", groupId: groupID } : { type: "section", section: "recent" })}
      plainEmptyDropZone
    />
  )

  // 顶部「定时任务」分区:定时执行会话的专用列表(时钟图标替代状态点),与
  // 「置顶/分组/最近」同级且置于最上;点击/右键/激活态与普通会话行一致;不参与
  // 拖拽排序(排序目标是「最近」列表,语义不符)。
  const renderScheduleSection = () => (
    <Show when={scheduledSessions().length > 0 || props.scheduleError || props.scheduleLoading}>
      <SidebarSectionHeader
        title={language.t("sidebar.schedule")}
        icon={() => <IconScheduleClock size={16} class="text-[#777777]" />}
        collapsed={scheduleCollapsed()}
        onToggleCollapse={() => {
          tracker.interaction({ module: props.trackerModule ?? "session", name: "toggle-schedule-section" })
          setScheduleCollapsed((v) => !v)
        }}
        class="section-header-inline"
      />
      <Show when={!scheduleCollapsed()}>
        <Show when={props.scheduleError}>
          <div role="alert" class="px-3 py-1 text-xs" style={{ color: "var(--octo-danger, #d93025)" }}>
            {language.t("schedule.sidebar.error")}
          </div>
        </Show>
        <Show when={props.scheduleLoading && !props.scheduleError}>
          <div role="status" class="px-3 py-1 text-xs" style={{ color: "var(--octo-text-tertiary, #999)" }}>
            {language.t("schedule.sidebar.loading")}
          </div>
        </Show>
        <div
          data-schedule-sidebar-limit-note
          class="px-3 py-1 text-xs"
          style={{ color: "var(--octo-text-tertiary, #999)" }}
        >
          {language.t("schedule.sidebar.limitNote")}
        </div>
        <SessionList
          sessions={scheduledSessions()}
          activeSessionId={props.activeSessionId()}
          stable={stable() || (!!props.showFirstPageEarly && scheduledSessions().length > 0)}
          hoverOnActive
          leading={() => <IconScheduleClock size={16} class="text-[rgba(0,0,0,0.6)]" />}
          emptyText={language.t("sidebar.noScheduledTasks")}
          onSessionClick={handleSessionClick}
          onSessionContextMenu={handleSessionContextMenu}
          onSessionActionClick={handleSessionContextMenu}
          isContextTarget={(s) => contextMenu.show && contextMenu.session?.id === s.id}
        />
      </Show>
    </Show>
  )

  return (
    <>
      <SidebarShell
        onNavigation={props.onNavigation}
        showProjectInfo={props.showProjectInfo}
        showBottomNav={props.showBottomNav}
        showMemoryEntry={props.showMemoryEntry}
        newButtonText={props.newButtonText ?? language.t("sidebar.newChat")}
        onNewClick={newSession}
        sectionTitle={props.sectionTitle}
        hideSectionHeader={!!props.renderRecent}
        sectionIcon={props.sectionIcon}
        listScrollRef={(el) => {
          scrollContainer = el
        }}
        newButtonSuffix={props.newButtonSuffix}
        headerExtra={props.headerExtra}
        beforeSection={() => (
          <Show when={!props.studioLayout}>
            {/* 定时任务分区置于最顶:与「置顶/分组/最近」同级的独立区(设计稿) */}
            {props.isScheduledSession ? renderScheduleSection() : undefined}
            <Show when={pinnedSessions().length > 0}>
              <div
                onDragOver={(e) => {
                  if (draggingSessionId()) {
                    e.preventDefault()
                    if (e.dataTransfer) e.dataTransfer.dropEffect = "move"
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  performSessionMove({ type: "section", section: "pinned" })
                }}
                classList={{
                  "rounded-[8px] bg-[rgba(10,89,247,0.06)]": !!(draggingSessionId() && pinnedSessions().length === 0),
                }}
              >
                <SidebarSectionHeader
                  title={language.t("sidebar.pinned")}
                  collapsed={pinnedCollapsed()}
                  onToggleCollapse={() => {
                    tracker.interaction({ module: props.trackerModule ?? "session", name: "toggle-pinned-section" })
                    setPinnedCollapsed((v) => !v)
                  }}
                  class="section-header-inline"
                />
                <Show when={!pinnedCollapsed()}>
                  <SessionList
                    sessions={pinnedSessions()}
                    activeSessionId={props.activeSessionId()}
                    stable={stable() || (!!props.showFirstPageEarly && pinnedSessions().length > 0)}
                    hoverOnActive
                    useIndex
                    leading={props.renderLeading}
                    onSessionClick={handleSessionClick}
                    onSessionContextMenu={handleSessionContextMenu}
                    onSessionActionClick={handleSessionContextMenu}
                    isContextTarget={(s) => contextMenu.show && contextMenu.session?.id === s.id}
                    renamingId={renamingId()}
                    renameDraft={renameDraft()}
                    onRenameInput={(v) => setRenameDraft(v)}
                    onRenameSave={handleRenameSave}
                    onRenameCancel={() => setRenamingId(null)}
                    itemsDraggable
                    draggingSessionId={draggingSessionId()}
                    dragOverSessionId={dragOverSessionId()}
                    sessionDropPosition={sessionDropPosition()}
                    onSessionDragStart={handleSessionDragStart}
                    onSessionDragEnd={handleSessionDragEnd}
                    onSessionDragOver={handleSessionDragOver}
                    onSessionDragLeave={handleSessionDragLeave}
                    onSessionDrop={(e, session) => {
                      e.preventDefault()
                      performSessionMove({
                        type: "session",
                        sessionId: session.id,
                        position: sessionDropPosition() ?? "before",
                        section: "pinned",
                      })
                    }}
                    onEmptyDrop={() => performSessionMove({ type: "section", section: "pinned" })}
                    plainEmptyDropZone
                  />
                </Show>
              </div>
            </Show>
            {props.beforeSection?.({
              sessions: sessionList,
              onSessionClick: handleSessionClick,
              onSessionContextMenu: handleSessionContextMenu,
              activeSessionId: props.activeSessionId,
              isContextTarget: (s) => contextMenu.show && contextMenu.session?.id === s.id,
              isPinned: (s) => s.pinned,
              renamingId,
              renameDraft,
              onRenameInput: (v) => setRenameDraft(v),
              onRenameSave: handleRenameSave,
              onRenameCancel: () => setRenamingId(null),
              stable,
              deleteSessions,
              draggingSessionId,
              dragOverSessionId,
              sessionDropPosition,
              onSessionDragStart: handleSessionDragStart,
              onSessionDragEnd: handleSessionDragEnd,
              onSessionDragOver: handleSessionDragOver,
              onSessionDragLeave: handleSessionDragLeave,
              handleSessionDrop: performSessionMove,
              renderLeading: props.renderLeading,
            })}
          </Show>
        )}
        inlineBeforeSection={props.inlineBeforeSection}
        collapsed={props.renderRecent ? false : collapsed()}
        onToggleCollapse={toggleRecentCollapse}
        activeNav={
          props.skillsActive || location.pathname === "/skills"
            ? "skill_market"
            : location.pathname === "/assets"
              ? "knowledge_base"
              : location.pathname === "/design-system"
                ? "design_system"
                : location.pathname === "/best-practices"
                  ? "best_practice"
                  : location.pathname === "/schedule"
                    ? "schedule"
                    : activeNav()
        }
        onNavClick={(key) => {
          if (
            key === "skill_market" ||
            key === "knowledge_base" ||
            key === "design_system" ||
            key === "best_practice" ||
            key === "schedule"
          ) {
            if (key === "skill_market" && props.onSkillClick) {
              props.onSkillClick()
            } else {
              if (props.sidebarSourceKey) layout.sidebarSource.set(props.sidebarSourceKey)
              navigate(
                key === "skill_market"
                  ? "/skills"
                  : key === "knowledge_base"
                    ? "/assets"
                    : key === "design_system"
                      ? "/design-system"
                      : key === "schedule"
                        ? "/schedule"
                        : "/best-practices",
              )
            }
            return
          }
          setActiveNav((v) => (v === key ? null : v))
        }}
        onSettingsClick={props.showSettings ? props.onSettingsClick : undefined}
      >
        <Show when={props.renderRecent} fallback={renderRecentList(displayedRecentSessions())}>
          {props.renderRecent?.({
            activeID: props.activeSessionId,
            sessions: recentSessions,
            allSessions: () => sessionList.filter((session) => !session.time.archived).sort((a, b) => Number(a.sort_order) - Number(b.sort_order) || b.time.updated - a.time.updated),
            append: (sessions) =>
              setSessionList(
                produce((draft) => {
                  sessions.forEach((session) => {
                    const index = draft.findIndex((item) => item.id === session.id)
                    if (index < 0) draft.push(session)
                    else draft[index] = session
                  })
                }),
              ),
            renderList: renderRecentList,
            dropGroup: (groupId) => { void performSessionMove({ type: "group", groupId }) },
            hasMore: hasMoreSessions,
            loading: loadingMoreSessions,
            loadMore: () => {
              void loadMoreFromServer()
            },
          })}
        </Show>
      </SidebarShell>
      <SessionContextMenu
        show={contextMenu.show && !!contextMenu.session}
        x={contextMenu.x}
        y={contextMenu.y}
        session={contextMenu.session}
        hasMessages={contextMenu.hasMessages}
        groups={props.groups}
        sessionGroupMapping={props.sessionGroupMapping}
        trackerModule={props.trackerModule}
        studioLayout={props.studioLayout}
        onClose={closeContextMenu}
        onRename={(s) => { closeContextMenu(); startRename(s) }}
        onTogglePin={(s) => { closeContextMenu(); togglePin(s.id) }}
        onViewSchedule={
          contextMenu.session && props.isScheduledSession?.(contextMenu.session)
            ? () => {
                if (props.sidebarSourceKey) layout.sidebarSource.set(props.sidebarSourceKey)
                navigate("/schedule")
              }
            : undefined
        }
        onDelete={handleContextMenuDelete}
        onMoveToGroup={handleMoveToGroup}
        onRemoveFromGroup={handleRemoveFromGroup}
        onCreateGroupForSession={handleCreateGroupForSession}
        onContextMenuBackdrop={(e) => {
          for (const el of document.elementsFromPoint(e.clientX, e.clientY)) {
            const sessionEl = el.closest('[data-session-id]')
            if (!sessionEl) continue
            const session = sessionList.find(s => s.id === sessionEl.getAttribute('data-session-id'))
            if (!session) continue
            if (renamingId()) setRenamingId(null)
            setContextMenu({ show: true, x: e.clientX, y: e.clientY, session, hasMessages: session.time.updated > session.time.created })
            return
          }
          closeContextMenu()
        }}
      />
    </>
  )
}
