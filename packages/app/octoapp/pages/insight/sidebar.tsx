import { createEffect, createSignal, type JSX } from "solid-js"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSidebar } from "@/context/global-sidebar"
import { GroupedSidebar } from "@/components/grouped-sidebar"
import { disableIframesDuringDrag } from "@/utils/iframe-drag"
import { useProjectDir } from "@/hooks/use-project-dir"
import { useScheduleSessions } from "@/hooks/use-schedule-sessions"
import { tracker } from "@/utils/tracker"
import { trackInsight } from "./utils/interaction-tracking"
import type { Session } from "@opencode-ai/sdk/v2/client"
import { MakeSidebarV2 } from "@/pages/make/sidebar-v2"
import publicBrushSvg from "@/pages/_shell/icons/ic_public_brush.svg"
import { useConversationEntry } from "@/hooks/use-conversation-entry"

export const SIDEBAR_WIDTH_KEY = "octo:insight:sidebar-width"
export const SIDEBAR_MIN_W = 200
export const SIDEBAR_MAX_W = 360
export const SIDEBAR_DEFAULT_W = 296

export function initialSidebarWidth(): number {
  const stored = localStorage.getItem(SIDEBAR_WIDTH_KEY)
  if (stored) {
    const n = parseInt(stored, 10)
    if (!isNaN(n)) return Math.max(SIDEBAR_MIN_W, Math.min(SIDEBAR_MAX_W, n))
  }
  return SIDEBAR_DEFAULT_W
}

export function InsightSidebar(props: { top?: JSX.Element; bottom?: JSX.Element; onWidthChange?: (w: number) => void }): JSX.Element {
  const [width, setWidth] = createSignal(initialSidebarWidth())
  const globalSDK = useGlobalSDK()
  const projectDir = useProjectDir()
  const sidebar = useGlobalSidebar()
  const conversation = useConversationEntry("insight", "/insight")
  // 定时执行会话 → 尾部「定时任务」分区(history + "Scheduled: " 标题前缀分类)
  const { isScheduledSession } = useScheduleSessions(() => projectDir() || undefined)

  createEffect(() => props.onWidthChange?.(width()))

  function handleResize(e: MouseEvent) {
    e.preventDefault()
    const startX = e.clientX
    const startW = width()
    document.body.style.cursor = "col-resize"
    document.body.style.userSelect = "none"
    const restoreIframes = disableIframesDuringDrag()
    const onMove = (ev: MouseEvent) => setWidth(Math.max(SIDEBAR_MIN_W, Math.min(SIDEBAR_MAX_W, startW + ev.clientX - startX)))
    const onUp = () => {
      document.body.style.cursor = ""
      document.body.style.userSelect = ""
      restoreIframes()
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width()))
      document.removeEventListener("mousemove", onMove)
      document.removeEventListener("mouseup", onUp)
    }
    document.addEventListener("mousemove", onMove)
    document.addEventListener("mouseup", onUp)
  }

  const PAGE_SIZE = 30

  const fetchSessionPage = async (dir: string, cursor?: string) => {
    const insightApi = globalSDK.client.insight
    if (insightApi) {
      const offset = Number(cursor ?? 0)
      const result = await insightApi.sessions.list({ directory: dir, limit: PAGE_SIZE, offset: String(offset) })
      const items = (result.data?.items ?? []) as Session[]
      const total = Number(result.data?.total ?? 0)
      const nextOffset = offset + items.length
      return { sessions: items, nextCursor: nextOffset < total ? String(nextOffset) : undefined }
    }
    const client = globalSDK.createClient({ directory: dir })
    const result = await client.experimental.session.list({ directory: dir, roots: true, limit: PAGE_SIZE, cursor })
    const items = ((result.data ?? []) as Session[]) as Session[]
    const next = result.response.headers.get("x-next-cursor")
    return { sessions: items, nextCursor: next ?? undefined }
  }

  const fetchPinnedSessions = async (dir: string) => {
    const client = globalSDK.createClient({ directory: dir })
    const result = await client.experimental.session.list({
      directory: dir,
      pinned: true,
      roots: true,
      agent: "octo_insight",
    })
    return (result.data ?? []) as Session[]
  }

  const fetchGroupSessions = async (dir: string) => {
    const client = globalSDK.createClient({ directory: dir })
    const result = await client.experimental.session.list({
      directory: dir,
      grouped: "true",
      roots: true,
      agent: "octo_insight",
      limit: 9999,
    })
    return (result.data ?? []) as Session[]
  }

  const fetchSessionById = async (dir: string, sessionID: string) => {
    const client = globalSDK.createClient({ directory: dir })
    const result = await client.session.get({ sessionID, directory: dir })
    return (result.data as Session | undefined) ?? null
  }

  return (
    <div
      class="shrink-0 relative flex flex-col h-full"
      style={{ "--sidebar-width": `${width()}px` }}
    >
      <GroupedSidebar
        onNavigation={(target) => trackInsight("navigation-open", { target, source: "sidebar" })}
        onShowMoreGroups={() => trackInsight("group-show-more")}
        namespace="insight"
        routePrefix="/insight"
        agentFilter="octo_insight"
        rootSessionsOnly
        fetchSessionPage={fetchSessionPage}
        fetchPinnedSessions={fetchPinnedSessions}
        fetchGroupSessions={fetchGroupSessions}
        fetchSessionById={fetchSessionById}
        buildSessionRoute={(s: Session) => `/insight/${s.id}`}
        buildNewRoute={() => "/insight"}
        buildDeleteFallback={() => "/insight"}
        sectionTitle="最近"
        newButtonText="新建对话"
        newButtonIconSrc={sidebar.enabled("insight") ? publicBrushSvg : undefined}
        onNewSession={() => {
          conversation.startNewCurrent()
          return false
        }}
        onNewSessionInGroup={(group) => {
          conversation.startNew({
            projectId: sidebar.projectByPath(projectDir() || "")?.id,
            directory: projectDir() || undefined,
            groupId: group.id,
          })
          return true
        }}
        trackerModule="insight"
        isScheduledSession={isScheduledSession}
        trackLoadMoreRequest={false}
        onLoadMore={(limit) => tracker.interaction({
          module: "insight",
          name: "session-load-more",
          extend: JSON.stringify({ limit, source: "panel" }),
        })}
        sidebarSourceKey="insight"
        inlineBeforeSection
      />
      <div
        class="absolute top-0 bottom-0"
        style={{ right: "-3px", width: "6px", cursor: "col-resize", "z-index": "10" }}
        onMouseDown={handleResize}
      />
    </div>
  )
}

export function InsightV2Sidebar(props: { onWidthChange?: (w: number) => void }): JSX.Element {
  const [width, setWidth] = createSignal(initialSidebarWidth())

  createEffect(() => props.onWidthChange?.(width()))

  function handleResize(e: MouseEvent) {
    e.preventDefault()
    const startX = e.clientX
    const startW = width()
    document.body.style.cursor = "col-resize"
    document.body.style.userSelect = "none"
    const restoreIframes = disableIframesDuringDrag()
    const onMove = (ev: MouseEvent) =>
      setWidth(Math.max(SIDEBAR_MIN_W, Math.min(SIDEBAR_MAX_W, startW + ev.clientX - startX)))
    const onUp = () => {
      document.body.style.cursor = ""
      document.body.style.userSelect = ""
      restoreIframes()
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width()))
      document.removeEventListener("mousemove", onMove)
      document.removeEventListener("mouseup", onUp)
    }
    document.addEventListener("mousemove", onMove)
    document.addEventListener("mouseup", onUp)
  }

  return (
    <div class="shrink-0 relative flex flex-col h-full" style={{ "--sidebar-width": `${width()}px` }}>
      <MakeSidebarV2 scope="insight" routeBase="/insight" showProjectInfo />
      <div
        class="absolute top-0 bottom-0"
        style={{ right: "-3px", width: "6px", cursor: "col-resize", "z-index": "10" }}
        onMouseDown={handleResize}
      />
    </div>
  )
}
