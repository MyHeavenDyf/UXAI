import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSidebar } from "@/context/global-sidebar"
import { useServer } from "@/context/server"
import { usePlatform } from "@/context/platform"
import { showOctoToast } from "./components/octo-toast"
import { useNavigate } from "@solidjs/router"
import { GroupedSidebar } from "@/components/grouped-sidebar"
import { useProjectDir } from "@/hooks/use-project-dir"
import { useScheduleSessions } from "@/hooks/use-schedule-sessions"
import type { Session } from "@opencode-ai/sdk/v2/client"

const PAGE_SIZE = 30

export function MakeSidebar() {
  const globalSDK = useGlobalSDK()
  const sidebar = useGlobalSidebar()
  const server = useServer()
  const platform = usePlatform()
  const navigate = useNavigate()
  const projectDir = useProjectDir()
  const openDefaultWorkspace = () => {
    const project = sidebar.bootstrap()?.defaultProject
    if (!project) return
    server.projects.touch(project.path)
    navigate("/make")
  }
  const addProject = async () => {
    if (!platform.openDirectoryPickerDialog) {
      showOctoToast({ title: "无法选择文件夹", description: "当前环境不支持目录选择", variant: "error" })
      return
    }
    const picked = await platform.openDirectoryPickerDialog({ title: "新建项目", multiple: false })
    if (typeof picked !== "string" || !picked) return
    try {
      const result = await sidebar.associateProject(picked)
      if (result.status === "hidden") {
        showOctoToast({ title: "项目已从侧栏移除", description: "请在项目菜单的已移除项目中恢复" })
        return
      }
      server.projects.touch(result.project.path)
      navigate("/make")
    } catch (err) {
      showOctoToast({
        title: "无法关联项目",
        description: err instanceof Error ? err.message : String(err),
        variant: "error",
      })
    }
  }
  // 定时执行会话 → 尾部「定时任务」分区(与 insight 侧栏同一套分类)
  const { isScheduledSession } = useScheduleSessions(() => projectDir() || undefined)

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
      sectionTitle="最近"
      newButtonText="新建对话"
      trackerModule="design"
      isScheduledSession={isScheduledSession}
      sidebarSourceKey="make"
      inlineBeforeSection
      headerExtra={() => (
        <div class="flex flex-col gap-1 px-2 pb-1">
          <button
            type="button"
            class="flex h-[30px] w-full items-center rounded-[8px] px-2 text-left text-[12px] hover:bg-black/5"
            style={{ color: "#0A59F7" }}
            onClick={openDefaultWorkspace}
          >
            默认工作区
          </button>
          <button
            type="button"
            class="flex h-[30px] w-full items-center rounded-[8px] px-2 text-left text-[12px] hover:bg-black/5"
            style={{ color: "#0A59F7" }}
            onClick={() => void addProject()}
          >
            ＋ 新建项目
          </button>
        </div>
      )}
    />
  )
}
