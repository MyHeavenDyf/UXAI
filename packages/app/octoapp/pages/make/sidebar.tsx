import { useGlobalSDK } from "@/context/global-sdk"
import { GroupedSidebar } from "@/components/grouped-sidebar"
import { useProjectDir } from "@/hooks/use-project-dir"
import { useScheduleSessions } from "@/hooks/use-schedule-sessions"
import type { Session } from "@opencode-ai/sdk/v2/client"
import { useLanguage } from "@/context/language"

const PAGE_SIZE = 30

export function MakeSidebar() {
  const language = useLanguage()
  const globalSDK = useGlobalSDK()
  const projectDir = useProjectDir()
  // 定时执行会话 → 尾部「定时任务」分区(与 insight 侧栏同一套分类)
  const {
    isScheduledSession,
    error: scheduleError,
    loading: scheduleLoading,
  } = useScheduleSessions(() => projectDir() || undefined)

  const fetchSessionPage = async (dir: string, cursor?: string) => {
    const client = globalSDK.createClient({ directory: dir })
    const result = await client.experimental.session.list({
      directory: dir,
      limit: PAGE_SIZE,
      cursor,
      agent: "octo_make",
      // 按侧栏「最近」显示顺序分页(sort_order 优先、time 次之),否则后续页
      // 会含 sort_order 更小的会话,追加后被 recentSessions 重排到已显示条目
      // 之上,把列表第一条顶下去。
      order: "sort_order",
    })
    const sessions = (result.data ?? []) as Session[]
    const next = result.response.headers.get("x-next-cursor")
    return { sessions, nextCursor: next ?? undefined }
  }

  const fetchPinnedSessions = async (dir: string) => {
    const client = globalSDK.createClient({ directory: dir })
    const result = await client.experimental.session.list({
      directory: dir,
      pinned: true,
      agent: "octo_make",
    })
    return (result.data ?? []) as Session[]
  }

  const fetchGroupSessions = async (dir: string) => {
    const client = globalSDK.createClient({ directory: dir })
    const result = await client.experimental.session.list({
      directory: dir,
      grouped: "true",
      agent: "octo_make",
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
    <GroupedSidebar
      namespace="make"
      routePrefix="/make"
      agentFilter="octo_make"
      fetchSessionPage={fetchSessionPage}
      fetchPinnedSessions={fetchPinnedSessions}
      fetchGroupSessions={fetchGroupSessions}
      fetchSessionById={fetchSessionById}
      buildSessionRoute={(s: Session) => `/make/${s.id}`}
      buildNewRoute={() => "/make"}
      buildDeleteFallback={() => "/make"}
      sectionTitle={language.t("sidebar.recent")}
      newButtonText={language.t("sidebar.newChat")}
      trackerModule="design"
      isScheduledSession={isScheduledSession}
      scheduleError={scheduleError()}
      scheduleLoading={scheduleLoading()}
      sidebarSourceKey="make"
      inlineBeforeSection
    />
  )
}
