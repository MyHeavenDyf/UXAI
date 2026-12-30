import type {
  GlobalSidebarActivityResponse,
  GlobalSidebarDraftsListResponse,
  GlobalSidebarProjectsSummaryResponse,
  GlobalSidebarSearchResponse,
  SidebarGroup,
  SidebarProject,
  SidebarSession,
  Session,
} from "@opencode-ai/sdk/v2/client"
import { For, Show, createEffect, createMemo, createSignal, onCleanup, type JSX } from "solid-js"
import { useLocation, useNavigate } from "@solidjs/router"
import { SidebarShell } from "@/components/sidebar-shell"
import { Icon } from "@opencode-ai/ui/icon"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { useGlobalSDK } from "@/context/global-sdk"
import { DialogDeleteSession } from "@/components/dialog-delete-session"
import { DialogCreateGroup } from "@/components/dialog-create-group"
import { SessionContextMenu } from "@/components/session-context-menu"
import { GroupContextMenu } from "@/components/group-context-menu"
import { ProjectContextMenu } from "@/components/project-context-menu"
import { V2ContextMenu, V2MenuItem, V2MenuSeparator } from "@/components/v2-context-menu"
import { useSessionDelete } from "@/hooks/use-session-delete"
import { useSessionOpener } from "@/hooks/use-session-opener"
import { DialogArchivedSessions } from "./dialog-archived-sessions"
import { DialogProjectOnboarding } from "@/components/dialog-project-onboarding"
import folderSvg from "@/pages/_shell/icons/folder.svg"
import folderOpenedSvg from "@/pages/_shell/icons/ic_bpit_floder_opened.svg"
import pinPng from "@/pages/_shell/icons/pin.png"
import squareAndPencilPng from "@/pages/_shell/icons/square_and_pencil.png"
import folderBadgePlusSvg from "@/pages/_shell/icons/folder_badge_plus.svg"
import publicBrushSvg from "@/pages/_shell/icons/ic_public_brush.svg"
import alarmSvg from "@/pages/_shell/icons/alarm.svg"
import "@/pages/make/components/voice-input.css"
import textAndArrowUpAndDownSvg from "@/pages/_shell/icons/text_and_arrow_up_and_down.svg"
import chevronDownSvg from "@/pages/_shell/icons/chevron_down.svg"
import publicPlusLineSvg from "@/pages/_shell/icons/ic_public_plus_line.svg"
import alarmSessionSvg from "@/pages/_shell/icons/alarm_session.svg"
import docPlaintextEnvelopeSvg from "@/pages/_shell/icons/doc_plaintext_and_envelope_open.svg"
import messageOnMessageSvg from "@/pages/_shell/icons/message_on_message.svg"
import { useGlobalSidebar } from "@/context/global-sidebar"
import { useLayout } from "@/context/layout"
import { useMakeGroupsContext } from "@/context/make-groups"
import { useConversationEntry } from "@/hooks/use-conversation-entry"
import { clearConversationIntent } from "@/utils/conversation-intent"
import { usePlatform } from "@/context/platform"
import { useServer } from "@/context/server"
import { showOctoToast } from "./components/octo-toast"

const NAV_ROUTES: Record<string, string> = {
  skill_market: "/skills",
  knowledge_base: "/assets",
  design_system: "/design-system",
  best_practice: "/best-practices",
  schedule: "/schedule",
}

// Hidden for now; keep the search implementation intact so it can be
// re-enabled by flipping this flag.
const SESSION_SEARCH_ENABLED = false

function projectName(project: SidebarProject, fallback = "默认工作区") {
  if (project.kind === "default") return project.displayName ?? fallback
  return project.displayName ?? project.path.split(/[\\/]/).filter(Boolean).at(-1) ?? project.id
}

type V2Scope = "make" | "insight"
type SidebarSearchItem = GlobalSidebarSearchResponse["items"][number]
type SidebarActivityItem = GlobalSidebarActivityResponse["items"][number]

type SidebarSearchGroup = {
  id: string
  name: string
  path?: string
  projects: SidebarSearchItem[]
  groups: SidebarSearchItem[]
  sessions: SidebarSearchItem[]
}

function activityModule(scope: string) {
  if (scope === "make") return "Make"
  if (scope === "insight") return "Insight"
  if (scope === "studio") return "Studio"
  if (scope === "pattern") return "Pattern"
  if (scope === "general") return "General"
  if (scope === "legacy") return "Legacy"
  return scope
}

function activityRoute(scope: string, sessionId: string) {
  const id = encodeURIComponent(sessionId)
  if (scope === "insight") return `/insight/${id}`
  if (scope === "studio") return `/studio/${id}`
  if (scope === "pattern") return `/pattern/${id}`
  return `/make/${id}`
}

/** 当前路由里的会话 ID（/make/:id 或 /insight/:id）。 */
function routeSessionId(routeBase: string, pathname: string) {
  const prefix = `${routeBase}/`
  if (!pathname.startsWith(prefix)) return undefined
  const rest = pathname.slice(prefix.length).replace(/\/$/, "")
  if (!rest || rest.includes("/")) return undefined
  try {
    return decodeURIComponent(rest)
  } catch {
    return rest
  }
}

function activityStateLabel(item: SidebarActivityItem) {
  if (item.state !== "pending") return "运行中"
  if (item.kind === "question") return "问题待确认"
  if (item.kind === "permission") return "权限待确认"
  return "待确认"
}

function ActivitySection() {
  const sidebar = useGlobalSidebar()
  const navigate = useNavigate()
  const server = useServer()
  const items = () => sidebar.activity().items
  const projectLabel = (projectId: string) => {
    const current = sidebar.bootstrap()
    if (!current) return projectId
    const project = [current.defaultProject, ...current.projects].find((item) => item?.id === projectId)
    return project ? projectName(project) : projectId
  }
  const open = (item: SidebarActivityItem) => {
    if (item.directory) server.projects.touch(item.directory)
    navigate(activityRoute(item.scope, item.sessionId))
  }
  return (
    <Show when={items().length > 0}>
      <SectionLabel total={items().length}>后台任务</SectionLabel>
      <For each={items()}>
        {(item) => (
          <button
            type="button"
            class="mx-1 mb-1 flex min-w-0 flex-col gap-0.5 rounded-[8px] px-2 py-1.5 text-left transition-colors hover:bg-black/5"
            data-activity-session={item.sessionId}
            title={`${item.title || "未命名会话"} · ${projectLabel(item.projectId)} · ${item.directory}`}
            onClick={() => open(item)}
          >
            <span class="flex min-w-0 items-center gap-1">
              <span
                class="shrink-0 text-[10px] font-medium"
                style={{ color: item.state === "pending" ? "#C7254E" : "#0A59F7" }}
              >
                {activityStateLabel(item)}
              </span>
              <span class="shrink-0 text-[10px]" style={{ color: "#8A5A00" }}>
                {activityModule(item.scope)}
              </span>
              <span class="min-w-0 flex-1 truncate text-[12px]">{item.title || "未命名会话"}</span>
            </span>
            <span class="truncate text-[10px]" style={{ color: "#999" }}>
              {projectLabel(item.projectId)} · {item.directory}
            </span>
          </button>
        )}
      </For>
    </Show>
  )
}

function RemovedProjectsSection(props: { open?: boolean; onClose?: () => void; onRestored?: (project: SidebarProject) => void }) {
  const sidebar = useGlobalSidebar()
  const platform = usePlatform()
  const [uncontrolledOpen, setUncontrolledOpen] = createSignal(false)
  const open = () => props.open ?? uncontrolledOpen()
  const [items, setItems] = createSignal<SidebarProject[]>([])
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [busy, setBusy] = createSignal<string>()
  function reportError(title: string, err: unknown) {
    showOctoToast({ title, description: err instanceof Error ? err.message : String(err), variant: "error" })
  }
  async function load() {
    setLoading(true)
    setError(undefined)
    try {
      setItems(await sidebar.removedProjects())
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }
  function toggle() {
    if (props.open !== undefined) {
      props.onClose?.()
      return
    }
    const next = !uncontrolledOpen()
    setUncontrolledOpen(next)
    if (next) void load()
  }
  createEffect(() => {
    if (props.open) void load()
  })
  async function relocate(project: SidebarProject) {
    if (busy()) return
    if (!platform.openDirectoryPickerDialog) {
      reportError("无法重新定位", new Error("当前环境不支持目录选择"))
      return
    }
    const picked = await platform.openDirectoryPickerDialog({ title: "重新定位项目", multiple: false })
    if (typeof picked !== "string" || !picked) return
    if (!window.confirm(`将“${projectName(project)}”重新定位到 ${picked}？旧路径会保留为历史路径，现有会话和草稿不变。`)) return
    setBusy(project.id)
    try {
      await sidebar.relocateProject(project.id, picked)
      showOctoToast({ title: "项目已重新定位", description: "旧路径已保留，现有会话和草稿未改动" })
      await load()
    } catch (err) {
      reportError("重新定位项目失败", err)
    } finally {
      setBusy(undefined)
    }
  }
  async function restore(project: SidebarProject) {
    if (busy()) return
    setBusy(project.id)
    try {
      const probe = await sidebar.probeProject(project.id).catch(() => undefined)
      if (probe && !probe.available) {
        showOctoToast({
          title: "项目路径不可用",
          description: probe.reason ?? "请重新定位后再恢复",
          variant: "warn",
          action: { label: "重新定位", onClick: () => void relocate(project) },
        })
        return
      }
      const restored = await sidebar.restoreProject(project.id)
      props.onRestored?.(restored)
      await load()
    } catch (err) {
      reportError("恢复项目失败", err)
    } finally {
      setBusy(undefined)
    }
  }
  return (
    <Show when={props.open === undefined || props.open}>
    <div class="mx-2 mb-1">
      <Show when={props.open === undefined}>
        <button
          type="button"
          class="flex h-[30px] w-full items-center gap-2 rounded-[8px] px-2 text-left text-[12px] hover:bg-black/5"
          style={{ color: "#666" }}
          onClick={toggle}
        >
          已移除项目
        </button>
      </Show>
      <Show when={props.open !== undefined}>
        <div class="flex h-[30px] items-center justify-between px-2 text-[12px]" style={{ color: "#666" }}>
          <span>已移除项目</span>
          <button type="button" class="hover:underline" onClick={props.onClose}>关闭</button>
        </div>
      </Show>
      <Show when={open()}>
        <div class="mt-1 flex flex-col gap-1 rounded-[8px] border border-black/10 p-1">
          <Show when={loading()}>
            <div class="px-2 py-1 text-[11px]" style={{ color: "#999" }}>加载中…</div>
          </Show>
          <Show when={error()}>
            <div class="flex items-center gap-2 px-2 py-1 text-[11px]" style={{ color: "#C7254E" }}>
              <span class="min-w-0 flex-1 truncate">{error()}</span>
              <button type="button" class="shrink-0 hover:underline" onClick={() => void load()}>重试</button>
            </div>
          </Show>
          <Show when={!loading() && !error() && items().length === 0}>
            <div class="px-2 py-1 text-[11px]" style={{ color: "#999" }}>没有已移除项目</div>
          </Show>
          <For each={items()}>
            {(project) => (
              <div class="flex flex-col gap-0.5 rounded-[6px] px-2 py-1.5" data-removed-project={project.id}>
                <span class="truncate text-[12px]">{projectName(project)}</span>
                <span class="truncate text-[10px]" style={{ color: "#999" }}>{project.path}</span>
                <span class="flex items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    class="text-[11px] hover:underline"
                    style={{ color: "#0A59F7" }}
                    disabled={busy() === project.id}
                    onClick={() => void restore(project)}
                  >
                    恢复
                  </button>
                  <button
                    type="button"
                    class="text-[11px] hover:underline"
                    style={{ color: "#0A59F7" }}
                    disabled={busy() === project.id}
                    onClick={() => void relocate(project)}
                  >
                    重新定位
                  </button>
                </span>
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
    </Show>
  )
}

function SearchPanel(props: {
  groups: SidebarSearchGroup[]
  expanded: Set<string>
  updating: boolean
  error?: string
  includeArchived: boolean
  onIncludeArchived: (value: boolean) => void
  onToggle: (projectId: string) => void
  onOpenProject: (group: SidebarSearchGroup) => void
  onOpenGroup: (item: SidebarSearchItem) => void
  onOpenSession: (item: SidebarSearchItem) => void
  onRetry: () => void
}) {
  return (
    <div class="flex flex-col gap-1">
      <label class="mx-2 flex items-center gap-2 text-[11px]" style={{ color: "#666" }}>
        <input
          type="checkbox"
          checked={props.includeArchived}
          onChange={(event) => props.onIncludeArchived(event.currentTarget.checked)}
        />
        <span>包含已归档</span>
      </label>
      <Show when={props.updating}>
        <div class="mx-2 mb-1 rounded-[8px] px-2 py-2 text-[11px]" style={{ background: "rgba(10,89,247,0.08)", color: "#0A59F7" }}>
          正在更新搜索结果
        </div>
      </Show>
      <Show when={props.error}>
        <div class="mx-2 mb-1 flex items-center gap-2 rounded-[8px] px-2 py-2 text-[11px]" style={{ background: "rgba(199,37,78,0.08)", color: "#C7254E" }}>
          <span class="min-w-0 flex-1">{props.error}</span>
          <button type="button" class="shrink-0 hover:underline" onClick={props.onRetry}>重试</button>
        </div>
      </Show>
      <Show when={!props.updating && !props.error && props.groups.length === 0}>
        <div class="px-3 py-2 text-[12px]" style={{ color: "#999" }}>没有匹配的项目、分组或会话</div>
      </Show>
      <For each={props.groups}>
        {(group) => (
          <div class="flex flex-col" data-search-project={group.id}>
            <button
              type="button"
              class="flex h-[34px] min-w-0 items-center gap-2 rounded-[8px] px-2 text-left text-[12px] hover:bg-black/5"
              onClick={() => props.onToggle(group.id)}
            >
              <span class="shrink-0 text-[10px]" style={{ color: "#777" }}>{props.expanded.has(group.id) ? "▾" : "▸"}</span>
              <span class="min-w-0 flex-1 truncate font-medium">{group.name}</span>
              <Show when={group.path}>
                <span class="max-w-[120px] truncate text-[10px]" style={{ color: "#999" }}>{group.path}</span>
              </Show>
            </button>
            <Show when={props.expanded.has(group.id)}>
              <div class="ml-4 flex flex-col gap-1">
                <Show when={group.projects.length > 0}>
                  <button
                    type="button"
                    class="flex h-[30px] min-w-0 items-center gap-2 rounded-[8px] px-2 text-left text-[12px] hover:bg-black/5"
                    onClick={() => props.onOpenProject(group)}
                  >
                    <span class="shrink-0 text-[10px]" style={{ color: "#0A59F7" }}>项目</span>
                    <span class="min-w-0 flex-1 truncate">{group.name}</span>
                  </button>
                </Show>
                <For each={group.groups}>
                  {(item) => (
                    <button
                      type="button"
                      class="flex h-[30px] min-w-0 items-center gap-2 rounded-[8px] px-2 text-left text-[12px] hover:bg-black/5"
                      onClick={() => props.onOpenGroup(item)}
                    >
                      <span class="shrink-0 text-[10px]" style={{ color: "#8A5A00" }}>分组</span>
                      <span class="min-w-0 flex-1 truncate">{item.title}</span>
                    </button>
                  )}
                </For>
                <For each={group.sessions}>
                  {(item) => (
                    <button
                      type="button"
                      class="flex h-[30px] min-w-0 items-center gap-2 rounded-[8px] px-2 text-left text-[12px] hover:bg-black/5"
                      onClick={() => props.onOpenSession(item)}
                    >
                      <span class="shrink-0 text-[10px]" style={{ color: "#555" }}>会话</span>
                      <span class="min-w-0 flex-1 truncate">{item.title || "未命名会话"}</span>
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </div>
        )}
      </For>
    </div>
  )
}

function SectionLabel(props: { children: string; total?: number; action?: JSX.Element }) {
  return (
    <div class="flex items-center gap-1 px-3 pt-2 pb-1 text-[11px] leading-4" style={{ color: "#999" }}>
      <span>{props.children}</span>
      <Show when={props.total !== undefined}>
        <span>{props.total}</span>
      </Show>
      <Show when={props.action}>
        <span class="ml-auto">{props.action}</span>
      </Show>
    </div>
  )
}

function SessionRow(props: {
  session: SidebarSession
  groups?: SidebarGroup[]
  siblings?: SidebarSession[]
  onReorder?: (ids: string[]) => Promise<void> | void
  scope: V2Scope
  routeBase: string
}) {
  const sidebar = useGlobalSidebar()
  const shared = useMakeGroupsContext()
  const navigate = useNavigate()
  const location = useLocation()
  const server = useServer()
  const globalSDK = useGlobalSDK()
  const dialog = useDialog()
  const removeSession = useSessionDelete()
  const openSession = useSessionOpener()
  const sharedHere = () =>
    shared && sidebar.projectByPath(server.projects.last())?.id === props.session.projectId ? shared : undefined
  const [menuOpen, setMenuOpen] = createSignal(false)
  const [menuMode, setMenuMode] = createSignal<"primary" | "full">("primary")
  const [menuPoint, setMenuPoint] = createSignal({ x: 0, y: 0 })
  const [busy, setBusy] = createSignal(false)
  const [renaming, setRenaming] = createSignal(false)
  const [renameDraft, setRenameDraft] = createSignal("")
  let menuButton: HTMLButtonElement | undefined
  const active = () => location.pathname === `${props.routeBase}/${props.session.id}`
  const canMove = () => !!props.session.groupId || (props.groups?.length ?? 0) > 0
  const index = () => (props.siblings ?? []).findIndex((item) => item.id === props.session.id)
  const canMoveOrder = (delta: number) => {
    const target = index() + delta
    return index() >= 0 && target >= 0 && target < (props.siblings?.length ?? 0)
  }
  const open = () => {
    sidebar.markProjectRecent(props.session.projectId)
    clearConversationIntent(props.scope)
    openSession({
      sessionID: props.session.id,
      directory: props.session.directory,
      module: props.scope,
    })
  }
  const reportError = (title: string, err: unknown) => {
    showOctoToast({ title, description: err instanceof Error ? err.message : String(err), variant: "error" })
  }
  const legacySession = (): Session => ({
    id: props.session.id,
    slug: props.session.id,
    projectID: props.session.projectId,
    directory: props.session.directory,
    title: props.session.title,
    agent: props.session.agent,
    scope: props.session.scope,
    sidebar_project_id: props.session.projectId,
    version: "0",
    time: {
      created: Number(props.session.timeCreated),
      updated: Number(props.session.timeUpdated),
      ...(props.session.archived && props.session.timeArchived
        ? { archived: Number(props.session.timeArchived) }
        : {}),
    },
    sort_order: props.session.sortOrder,
    pinned: props.session.pinned,
  })
  const sessionGroupMapping = () =>
    props.session.groupId
      ? { [props.session.id]: { groupId: props.session.groupId, position: index() >= 0 ? index() : 0 } }
      : undefined
  const nextSession = () => {
    const list = props.siblings ?? []
    const position = list.findIndex((item) => item.id === props.session.id)
    if (position < 0) return undefined
    return list[position + 1] ?? list[position - 1]
  }
  const move = async (groupId: string | null) => {
    if (busy()) return
    setBusy(true)
    setMenuOpen(false)
    try {
      if (sharedHere()) {
        if (groupId) await sharedHere()!.moveSessionToGroup(props.session.id, groupId)
        else await sharedHere()!.removeSessionFromGroup(props.session.id)
      } else {
        await sidebar.moveSessionToGroup(props.session.projectId, props.scope, props.session.id, groupId)
      }
    } catch (err) {
      reportError("移动会话失败", err)
    } finally {
      setBusy(false)
    }
  }
  const createGroupForSession = () => {
    if (busy()) return
    setMenuOpen(false)
    dialog.show(() => (
      <DialogCreateGroup
        existingNames={props.groups?.map((group) => group.name) ?? []}
        onCreate={async (name) => {
          try {
            const groupId = sharedHere()
              ? await sharedHere()!.addGroup(name)
              : (await sidebar.createGroup(props.session.projectId, props.scope, name)).id
            if (!groupId) return
            await move(groupId)
          } catch (err) {
            reportError("新建分组失败", err)
          }
        }}
      />
    ))
  }
  const togglePin = async () => {
    if (busy()) return
    setBusy(true)
    setMenuOpen(false)
    try {
      await sidebar.updateSession(props.session.id, {
        scope: props.scope,
        projectId: props.session.projectId,
        pinned: !props.session.pinned,
      })
    } catch (err) {
      reportError("置顶会话失败", err)
    } finally {
      setBusy(false)
    }
  }
  const moveOrder = async (delta: number) => {
    if (busy() || !props.onReorder || !canMoveOrder(delta)) return
    const ids = (props.siblings ?? []).map((item) => item.id)
    const [id] = ids.splice(index(), 1)
    ids.splice(index() + delta, 0, id)
    setBusy(true)
    setMenuOpen(false)
    try {
      await props.onReorder(ids)
    } catch (err) {
      reportError("调整会话顺序失败", err)
    } finally {
      setBusy(false)
    }
  }
  const archive = async () => {
    if (busy()) return
    if (!window.confirm(`归档会话“${props.session.title || "未命名会话"}”？`)) return
    setBusy(true)
    setMenuOpen(false)
    try {
      await sidebar.updateSession(props.session.id, {
        scope: props.scope,
        projectId: props.session.projectId,
        archived: true,
      })
      if (active()) {
        if (props.session.directory) server.projects.touch(props.session.directory)
        navigate(`${props.routeBase}?projectId=${encodeURIComponent(props.session.projectId)}`)
      }
    } catch (err) {
      reportError("归档会话失败", err)
    } finally {
      setBusy(false)
    }
  }
  const startRename = () => {
    setMenuOpen(false)
    setRenameDraft(props.session.title || "未命名会话")
    setRenaming(true)
  }
  const cancelRename = () => {
    setRenaming(false)
    setRenameDraft("")
  }
  const saveRename = async () => {
    if (busy()) return
    const draft = renameDraft().trim()
    const current = props.session.title || "未命名会话"
    if (!draft || draft === current) {
      cancelRename()
      return
    }
    setBusy(true)
    try {
      const client = globalSDK.createClient({ directory: props.session.directory })
      await client.session.update({ sessionID: props.session.id, title: draft })
      window.dispatchEvent(new CustomEvent("octo:session-renamed", { detail: { sessionID: props.session.id, title: draft } }))
      await sidebar.loadSummary(props.session.projectId, props.scope, true)
      cancelRename()
    } catch (err) {
      reportError("重命名失败", err)
    } finally {
      setBusy(false)
    }
  }
  const deleteSession = async () => {
    if (busy()) return
    const next = nextSession()
    setBusy(true)
    try {
      const client = globalSDK.createClient({ directory: props.session.directory })
      const ok = await removeSession(client, props.session.id)
      if (!ok) return
      await sidebar.loadSummary(props.session.projectId, props.scope, true)
      if (active()) {
        if (next) navigate(`${props.routeBase}/${next.id}`)
        else {
          if (props.session.directory) server.projects.touch(props.session.directory)
          navigate(`${props.routeBase}?projectId=${encodeURIComponent(props.session.projectId)}`)
        }
      }
    } catch (err) {
      reportError("删除会话失败", err)
    } finally {
      setBusy(false)
    }
  }
  const handleDelete = () => {
    setMenuOpen(false)
    dialog.show(() => (
      <DialogDeleteSession
        name={props.session.title || "未命名会话"}
        onDelete={deleteSession}
      />
    ))
  }
  const copySession = async () => {
    if (busy()) return
    setBusy(true)
    setMenuOpen(false)
    try {
      const client = globalSDK.createClient({ directory: props.session.directory })
      const result = await client.session.fork({
        sessionID: props.session.id,
        title: `复制·${props.session.title || "未命名会话"}`,
        directory: props.session.directory,
      })
      if (!result.data) throw new Error("创建复制会话失败")
      sidebar.markProjectRecent(props.session.projectId)
      server.projects.touch(props.session.directory)
      navigate(`${props.routeBase}/${result.data.id}`)
    } catch (err) {
      reportError("复制会话失败", err)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Show
        when={!renaming()}
        fallback={
          <div class="w-full rounded-[8px] flex items-center" style={{ height: "36px", padding: "0 24px 0 40px" }}>
            <input
              aria-label="重命名会话"
              value={renameDraft()}
              onInput={(event) => setRenameDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                event.stopPropagation()
                if (event.key === "Enter") {
                  event.preventDefault()
                  void saveRename()
                }
                if (event.key === "Escape") {
                  event.preventDefault()
                  cancelRename()
                }
              }}
              onBlur={() => void saveRename()}
              class="w-full text-[12px] leading-[20px]"
              style={{
                color: active() ? "#0A59F7" : "rgba(0,0,0,0.9)",
                border: "1px solid #0a59f7",
                "border-radius": "6px",
                padding: "4px",
                background: "transparent",
                outline: "none",
              }}
              ref={(el) => { requestAnimationFrame(() => el?.focus()) }}
            />
          </div>
        }
      >
        <div
          class="group relative flex items-center rounded-[8px] transition-colors"
          classList={{
            "bg-[rgba(10,89,247,0.08)]": active(),
            "hover:bg-black/5": !active(),
          }}
          data-session-id={props.session.id}
          onContextMenu={(event) => {
            event.preventDefault()
            setMenuMode("full")
            setMenuPoint({ x: event.clientX, y: event.clientY })
            setMenuOpen(true)
          }}
        >
          <button
            type="button"
            class="flex h-[30px] min-w-0 flex-1 items-center gap-2 rounded-[8px] px-3 text-left text-[12px] leading-5"
            style={{ color: active() ? "#0A59F7" : "rgba(0,0,0,0.9)" }}
            title={props.session.title || "未命名会话"}
            onClick={open}
          >
            <Show when={props.session.pinned}>
              <span class="shrink-0 text-[10px]" style={{ color: "#F5A623" }}>★</span>
            </Show>
            <span class="min-w-0 flex-1 truncate">{props.session.title || "未命名会话"}</span>
          </button>
          <Show when={props.session.scheduled}>
            <Tooltip placement="top" gutter={3} arrow value="定时任务" contentClass="make-voice-tooltip make-sidebar-more-tooltip" class="flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[6px] hover:bg-[rgba(0,0,0,0.05)]">
              <img
                src={alarmSessionSvg}
                alt=""
                draggable={false}
                style={{ width: "16px", height: "16px", display: "block", "flex-shrink": "0" }}
              />
            </Tooltip>
          </Show>
          <button
            type="button"
            ref={(el) => { menuButton = el }}
            class="flex h-[26px] w-[24px] shrink-0 items-center justify-center rounded-[6px] text-[14px] hover:bg-black/5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
            title="会话操作"
            aria-label="会话操作"
            disabled={busy()}
            onClick={() => {
              setMenuMode("primary")
              setMenuOpen((value) => !value)
            }}
          >
            <Icon name="ellipsis" size="normal" style={{ color: "rgba(0,0,0,0.6)" }} />
          </button>
        </div>
      </Show>
      <Show when={menuOpen()}>
        <SessionContextMenu
          show={menuOpen()}
          variant="v2"
          primary={menuMode() === "primary"}
          x={menuPoint().x}
          y={menuPoint().y}
          session={legacySession()}
          hasMessages
          groups={props.groups}
          sessionGroupMapping={sessionGroupMapping()}
          trackerModule={props.scope}
          triggerEl={menuMode() === "primary" ? () => menuButton : undefined}
          onClose={() => setMenuOpen(false)}
          onRename={() => {
            setMenuOpen(false)
            startRename()
          }}
          onTogglePin={() => void togglePin()}
          onViewSchedule={props.session.scheduled ? () => navigate("/schedule") : undefined}
          onCopy={() => void copySession()}
          onArchive={() => void archive()}
          onMoveUp={props.onReorder ? () => void moveOrder(-1) : undefined}
          onMoveDown={props.onReorder ? () => void moveOrder(1) : undefined}
          canMoveUp={canMoveOrder(-1)}
          canMoveDown={canMoveOrder(1)}
          onDelete={handleDelete}
          onMoveToGroup={(_, groupId) => void move(groupId)}
          onRemoveFromGroup={() => void move(null)}
          onCreateGroupForSession={() => void createGroupForSession()}
        />
      </Show>
    </>
  )
}

function MoreDotsIcon(props: { active: boolean }): JSX.Element {
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      aria-hidden="true"
      style={{ width: "16px", height: "16px", display: "block", "flex-shrink": "0" }}
    >
      <circle cx="3.33337402" cy="8" r="0.875" fill={props.active ? "rgb(10,89,247)" : "rgb(119,119,119)"} />
      <circle cx="8" cy="8" r="0.875" fill={props.active ? "rgb(10,89,247)" : "rgb(119,119,119)"} />
      <circle cx="12.666626" cy="8" r="0.875" fill={props.active ? "rgb(10,89,247)" : "rgb(119,119,119)"} />
    </svg>
  )
}

function GroupBlock(props: {
  group: SidebarGroup
  projectId: string
  projectPath: string
  groups: SidebarGroup[]
  activity?: { running: number; pending: number }
  onMove?: (direction: -1 | 1) => Promise<void> | void
  scope: V2Scope
  routeBase: string
}) {
  const sidebar = useGlobalSidebar()
  const shared = useMakeGroupsContext()
  const dialog = useDialog()
  const navigate = useNavigate()
  const server = useServer()
  const conversation = useConversationEntry(props.scope, props.routeBase)
  const sharedHere = () =>
    shared && sidebar.projectByPath(server.projects.last())?.id === props.projectId ? shared : undefined
  const [menuOpen, setMenuOpen] = createSignal(false)
  const [menuMode, setMenuMode] = createSignal<"primary" | "full">("primary")
  const [menuPoint, setMenuPoint] = createSignal({ x: 0, y: 0 })
  const [busy, setBusy] = createSignal(false)
  const entry = () => sidebar.groupSessions(props.group.id, props.scope)
  const open = () => sidebar.expandedGroup(props.group.id)
  const index = () => props.groups.findIndex((item) => item.id === props.group.id)
  const canMove = (direction: -1 | 1) => {
    const target = index() + direction
    return index() >= 0 && target >= 0 && target < props.groups.length
  }
  const toggle = () => {
    const next = !open()
    sidebar.setGroupExpanded(props.group.id, next)
    if (next) void sidebar.loadGroupSessions(props.group.id, props.scope)
  }
  createEffect(() => {
    if (open() && !entry()) void sidebar.loadGroupSessions(props.group.id, props.scope)
  })
  const rename = () => {
    if (busy()) return
    setMenuOpen(false)
    dialog.show(() => (
      <DialogCreateGroup
        title="编辑对话分组"
        actionLabel="保存"
        initialName={props.group.name}
        existingNames={props.groups.map((group) => group.name)}
        onCreate={async (name) => {
          try {
            if (sharedHere()) await sharedHere()!.renameGroup(props.group.id, name)
            else await sidebar.renameGroup(props.projectId, props.group.id, props.scope, name)
          } catch (err) {
            showOctoToast({
              title: "重命名分组失败",
              description: err instanceof Error ? err.message : String(err),
              variant: "error",
            })
          }
        }}
      />
    ))
  }
  const dissolve = async () => {
    if (busy()) return
    if (!window.confirm("解散分组？组内会话将回到项目。")) return
    setBusy(true)
    setMenuOpen(false)
    try {
      if (sharedHere()) await sharedHere()!.removeGroup(props.group.id)
      else await sidebar.dissolveGroup(props.projectId, props.group.id, props.scope)
    } catch (err) {
      showOctoToast({
        title: "解散分组失败",
        description: err instanceof Error ? err.message : String(err),
        variant: "error",
      })
    } finally {
      setBusy(false)
    }
  }
  const menuGroup = () => ({
    id: props.group.id,
    name: props.group.name,
    created_at: Number(props.group.timeCreated),
  })
  const menuGroups = () =>
    props.groups.map((group) => ({
      id: group.id,
      name: group.name,
      created_at: Number(group.timeCreated),
    }))
  const moveGroupSessions = async (targetGroupId: string | null) => {
    if (busy()) return
    const targetName = targetGroupId
      ? props.groups.find((group) => group.id === targetGroupId)?.name ?? "目标分组"
      : "项目根级"
    const count = Number(props.group.sessionCount)
    const message = targetGroupId
      ? `将“${props.group.name}”中的 ${count} 个会话移动到“${targetName}”？原分组将移除。`
      : `将“${props.group.name}”中的 ${count} 个会话移回项目根级？原分组将移除。`
    if (!window.confirm(message)) return
    setBusy(true)
    setMenuOpen(false)
    const shared = sharedHere()
    try {
      await sidebar.loadGroupSessions(props.group.id, props.scope)
      let current = sidebar.groupSessions(props.group.id, props.scope)
      for (let i = 0; current?.data?.nextCursor && i < 100; i++) {
        await sidebar.loadMoreGroupSessions(props.group.id, props.scope)
        current = sidebar.groupSessions(props.group.id, props.scope)
      }
      if (!current?.data) throw new Error("无法加载分组会话")
      for (const session of current.data.items) {
        if (shared) {
          if (targetGroupId) await shared.moveSessionToGroup(session.id, targetGroupId)
          else await shared.removeSessionFromGroup(session.id)
        } else {
          await sidebar.moveSessionToGroup(props.projectId, props.scope, session.id, targetGroupId)
        }
      }
      if (shared) await shared.removeGroup(props.group.id)
      else await sidebar.dissolveGroup(props.projectId, props.group.id, props.scope)
      showOctoToast({ title: targetGroupId ? "已移动分组" : "已移回项目根级" })
    } catch (err) {
      showOctoToast({
        title: "移动分组失败",
        description: err instanceof Error ? err.message : String(err),
        variant: "error",
      })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div class="relative flex flex-col" data-group-id={props.group.id}>
      <div
        class="group relative flex items-center rounded-[8px] transition-colors hover:bg-black/5"
        onContextMenu={(event) => {
          event.preventDefault()
          setMenuMode("full")
          setMenuPoint({ x: event.clientX, y: event.clientY })
          setMenuOpen(true)
        }}
      >
        <button
          type="button"
          class="flex h-[32px] min-w-0 flex-1 items-center gap-2 rounded-[8px] px-3 text-left text-[12px] leading-5"
          style={{ color: "rgba(0,0,0,0.9)" }}
          onClick={toggle}
        >
          <div class="flex min-w-0 flex-1 items-center gap-2">
            <img
              src={messageOnMessageSvg}
              alt=""
              draggable={false}
              style={{ width: "16px", height: "16px", display: "block", "flex-shrink": "0" }}
            />
            <span class="min-w-0 truncate font-medium">{props.group.name}</span>
            <Icon
              name={open() ? "chevron-down" : "chevron-right"}
              size="small"
              class="shrink-0"
              style={{ color: "rgba(0,0,0,0.45)" }}
            />
          </div>
          <Show when={Number(props.activity?.pending ?? 0) > 0}>
            <span class="shrink-0 text-[10px]" style={{ color: "#C7254E" }}>待确认 {Number(props.activity?.pending ?? 0)}</span>
          </Show>
          <Show when={Number(props.activity?.running ?? 0) > 0}>
            <span class="shrink-0 text-[10px]" style={{ color: "#0A59F7" }}>运行 {Number(props.activity?.running ?? 0)}</span>
          </Show>
        </button>
        <Tooltip placement="top" gutter={3} arrow value="更多操作" contentClass="make-voice-tooltip make-sidebar-more-tooltip" class="mr-[8px] shrink-0">
          <button
            type="button"
            class={`flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[6px] text-[14px] transition-opacity ${
              menuOpen() && menuMode() === "primary"
                ? "bg-[rgba(10,89,247,0.08)] opacity-100"
                : "opacity-0 hover:bg-[rgba(0,0,0,0.05)] group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
            }`}
            aria-label="分组操作"
            disabled={busy()}
            onClick={(event) => {
              setMenuMode("primary")
              const rect = event.currentTarget.getBoundingClientRect()
              setMenuPoint({ x: Math.max(8, rect.right - 200), y: rect.bottom + 4 })
              setMenuOpen((value) => !value)
            }}
          >
            <MoreDotsIcon active={menuOpen() && menuMode() === "primary"} />
          </button>
        </Tooltip>
      </div>
      <V2ContextMenu
        show={menuOpen() && menuMode() === "full"}
        x={menuPoint().x}
        y={menuPoint().y}
        onClose={() => setMenuOpen(false)}
      >
        <V2MenuItem
          label="新建对话"
          icon={<Icon name="plus" size="normal" style={{ color: "rgba(0,0,0,0.6)", "flex-shrink": "0" }} />}
          onClick={() => {
            setMenuOpen(false)
            conversation.startNew({
              projectId: props.projectId,
              directory: props.projectPath,
              groupId: props.group.id,
            })
          }}
        />
        <Show when={props.onMove && props.groups.length > 1}>
          <V2MenuSeparator />
          <V2MenuItem
            label="上移分组"
            icon={<Icon name="arrow-up" size="normal" style={{ color: "rgba(0,0,0,0.6)", "flex-shrink": "0" }} />}
            disabled={!canMove(-1)}
            onClick={() => {
              setMenuOpen(false)
              void props.onMove?.(-1)
            }}
          />
          <V2MenuItem
            label="下移分组"
            icon={<Icon name="arrow-down" size="normal" style={{ color: "rgba(0,0,0,0.6)", "flex-shrink": "0" }} />}
            disabled={!canMove(1)}
            onClick={() => {
              setMenuOpen(false)
              void props.onMove?.(1)
            }}
          />
        </Show>
        <V2MenuSeparator />
        <V2MenuItem
          label="重命名"
          icon={<img src={squareAndPencilPng} width={18} height={18} alt="" draggable={false} />}
          onClick={() => void rename()}
        />
        <V2MenuItem
          label="移除分组"
          danger
          icon={<Icon name="trash" size="normal" style={{ color: "#C7254E", "flex-shrink": "0" }} />}
          onClick={() => void dissolve()}
        />
      </V2ContextMenu>
      <GroupContextMenu
        show={menuOpen() && menuMode() === "primary"}
        variant="v2"
        primary
        x={menuPoint().x}
        y={menuPoint().y}
        group={menuGroup()}
        groups={menuGroups()}
        onClose={() => setMenuOpen(false)}
        onNewSession={() => {
          conversation.startNew({
            projectId: props.projectId,
            directory: props.projectPath,
            groupId: props.group.id,
          })
        }}
        onRename={() => void rename()}
        onRemove={() => void dissolve()}
        onMoveGroup={(_, targetGroupId) => void moveGroupSessions(targetGroupId)}
      />
      <Show when={open()}>
        <div class="flex flex-col pl-4">
          <Show when={entry()?.loading}>
            <div class="px-3 py-1 text-[11px]" style={{ color: "#999" }}>加载中…</div>
          </Show>
          <Show when={entry()?.error}>
            <div class="px-3 py-1 text-[11px]" style={{ color: "#C7254E" }}>{entry()!.error}</div>
          </Show>
          <For each={entry()?.data?.items ?? []}>
            {(session) => (
              <SessionRow
                session={session}
                groups={sidebar.summary(props.projectId, props.scope)?.data?.groups.items ?? []}
                siblings={entry()?.data?.items ?? []}
                scope={props.scope}
                routeBase={props.routeBase}
                onReorder={async (ids) => {
                  if (sharedHere()) await sharedHere()!.reorderGroupSessions(props.group.id, ids)
                  else await sidebar.reorderGroupSessions(props.projectId, props.scope, props.group.id, ids)
                }}
              />
            )}
          </For>
          <Show when={entry()?.data?.nextCursor}>
            <button
              type="button"
              class="px-3 py-1 text-left text-[11px] hover:underline"
              style={{ color: "#0A59F7" }}
              disabled={entry()?.loadingMore}
              onClick={() => void sidebar.loadMoreGroupSessions(props.group.id, props.scope)}
            >
              {entry()?.loadingMore ? "加载中…" : "显示更多"}
            </button>
          </Show>
        </div>
      </Show>
    </div>
  )
}

function CollapsibleSectionLabel(props: { children: string; collapsed: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      class="flex items-center gap-1 px-3 pt-2 pb-1 text-left text-[11px] leading-4"
      style={{ color: "#999" }}
      onClick={props.onToggle}
    >
      <span>{props.children}</span>
      <Icon
        name={props.collapsed ? "chevron-right" : "chevron-down"}
        size="small"
        style={{ color: "rgba(0,0,0,0.45)" }}
      />
    </button>
  )
}

function GlobalRecentSection(props: { scope: V2Scope; routeBase: string }) {
  const sidebar = useGlobalSidebar()
  const globalSDK = useGlobalSDK()
  const [sessions, setSessions] = createSignal<SidebarSession[]>([])
  const [collapsed, setCollapsed] = createSignal(false)
  const [loading, setLoading] = createSignal(false)
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [nextCursor, setNextCursor] = createSignal<string>()
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  const projectMap = () => {
    const boot = sidebar.bootstrap()
    const map = new Map<string, SidebarProject>()
    if (!boot) return map
    map.set(boot.defaultProject.id, boot.defaultProject)
    for (const project of boot.projects) map.set(project.id, project)
    return map
  }

  const toSidebarSession = (session: Session, projects: Map<string, SidebarProject>): SidebarSession | undefined => {
    if (session.scope !== props.scope) return undefined
    const projectId = session.sidebar_project_id ?? sidebar.projectByPath(session.directory)?.id
    if (!projectId) return undefined
    const project = projects.get(projectId)
    if (!project || project.hiddenAt) return undefined
    return {
      id: session.id,
      projectId,
      groupId: undefined,
      scope: props.scope,
      section: "recent",
      title: session.title,
      agent: session.agent,
      directory: session.directory,
      pinned: session.pinned,
      sortOrder: Number(session.sort_order) || 0,
      scheduled: session.title.startsWith("Scheduled:"),
      archived: !!session.time.archived,
      timeCreated: session.time.created,
      timeUpdated: session.time.updated,
      timeArchived: session.time.archived,
    }
  }

  const load = async (cursor?: string) => {
    const sessionApi = globalSDK.client?.experimental?.session
    if (!sessionApi) return
    const current = ++generation
    if (cursor) setLoadingMore(true)
    else setLoading(true)
    setError(undefined)
    try {
      const result = await sessionApi.list({
        roots: true,
        limit: 30,
        cursor,
        agent: props.scope === "make" ? "octo_make" : "octo_insight",
        order: "updated",
      })
      if (current !== generation) return
      const projects = projectMap()
      const items = ((result.data ?? []) as Session[])
        .map((session) => toSidebarSession(session, projects))
        .filter((session): session is SidebarSession => !!session)
      setSessions((previous) => {
        if (!cursor) return items
        const seen = new Set(previous.map((session) => session.id))
        return [...previous, ...items.filter((session) => !seen.has(session.id))]
      })
      setNextCursor(result.response.headers.get("x-next-cursor") ?? undefined)
    } catch (err) {
      if (current !== generation) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (current === generation) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }

  createEffect(() => {
    if (!sidebar.ready() || !sidebar.enabled(props.scope)) return
    sidebar.recentVersion?.()
    sidebar.bootstrap()
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => void load(), 150)
    onCleanup(() => {
      if (timer) clearTimeout(timer)
    })
  })

  return (
    <Show when={sessions().length > 0 || loading() || error()}>
      <CollapsibleSectionLabel collapsed={collapsed()} onToggle={() => setCollapsed((value) => !value)}>
        最近
      </CollapsibleSectionLabel>
      <Show when={!collapsed()}>
        <div class="flex flex-col pl-4">
          <Show when={loading() && sessions().length === 0}>
            <div class="px-3 py-1 text-[11px]" style={{ color: "#999" }}>加载中…</div>
          </Show>
          <For each={sessions()}>
            {(session) => (
              <SessionRow
                session={session}
                groups={sidebar.summary(session.projectId, props.scope)?.data?.groups.items}
                scope={props.scope}
                routeBase={props.routeBase}
              />
            )}
          </For>
          <Show when={nextCursor()}>
            <button
              type="button"
              class="px-3 py-1 text-left text-[11px] hover:underline disabled:opacity-40"
              style={{ color: "#0A59F7" }}
              disabled={loadingMore()}
              onClick={() => void load(nextCursor())}
            >
              {loadingMore() ? "加载中…" : "显示更多"}
            </button>
          </Show>
          <Show when={error()}>
            <div class="px-3 py-1 text-[11px]" style={{ color: "#C7254E" }}>{error()}</div>
          </Show>
        </div>
      </Show>
    </Show>
  )
}

function UngroupedGroupSection(props: {
  summary: GlobalSidebarProjectsSummaryResponse
  scope: V2Scope
  routeBase: string
}) {
  const sidebar = useGlobalSidebar()
  const dialog = useDialog()
  const conversation = useConversationEntry(props.scope, props.routeBase)
  const [open, setOpen] = createSignal(true)
  const [menuOpen, setMenuOpen] = createSignal(false)
  const [menuPoint, setMenuPoint] = createSignal({ x: 0, y: 0 })
  const [busy, setBusy] = createSignal(false)
  const reportError = (title: string, err: unknown) => {
    showOctoToast({ title, description: err instanceof Error ? err.message : String(err), variant: "error" })
  }
  const sections = ["pinned", "scheduled", "recent"] as const
  const sessions = createMemo(() => {
    const seen = new Set<string>()
    const result: SidebarSession[] = []
    for (const section of sections) {
      for (const item of props.summary[section].items) {
        if (seen.has(item.id)) continue
        seen.add(item.id)
        result.push(item)
      }
    }
    return result
  })
  const groups = () => props.summary.groups.items
  const menuGroup = () => ({ id: "__ungrouped__", name: "未分组", created_at: 0 })
  const menuGroups = () =>
    groups().map((group) => ({
      id: group.id,
      name: group.name,
      created_at: Number(group.timeCreated),
    }))
  const moveUngroupedTo = async (targetGroupId: string) => {
    const all = sessions()
    if (!all.length) return
    setBusy(true)
    try {
      for (const session of all) {
        await sidebar.moveSessionToGroup(props.summary.project.id, props.scope, session.id, targetGroupId)
      }
    } catch (err) {
      reportError("移动会话失败", err)
    } finally {
      setBusy(false)
    }
  }
  const rename = () => {
    if (busy()) return
    setMenuOpen(false)
    dialog.show(() => (
      <DialogCreateGroup
        existingNames={groups().map((group) => group.name)}
        onCreate={async (name) => {
          try {
            const created = await sidebar.createGroup(props.summary.project.id, props.scope, name)
            if (created.id) await moveUngroupedTo(created.id)
          } catch (err) {
            reportError("新建分组失败", err)
          }
        }}
      />
    ))
  }
  const hasMore = () => sections.some((section) => !!props.summary[section].nextCursor)
  const loadingMore = () => !!sidebar.summary(props.summary.project.id, props.scope)?.loadingMore
  const loadMore = async () => {
    for (const section of sections) {
      if (props.summary[section].nextCursor) {
        await sidebar.loadMoreSessions(props.summary.project.id, props.scope, section)
      }
    }
  }
  return (
    <Show when={sessions().length > 0}>
      <div class="relative flex flex-col" data-ungrouped-group>
        <div class="group relative flex items-center rounded-[8px] transition-colors hover:bg-[rgba(0,0,0,0.05)]">
          <button
            type="button"
            class="flex h-[32px] min-w-0 flex-1 items-center gap-2 rounded-[8px] px-3 text-left text-[12px] leading-5"
            style={{ color: "rgba(0,0,0,0.9)" }}
            onClick={() => setOpen((value) => !value)}
          >
            <div class="flex min-w-0 flex-1 items-center gap-2">
              <img
                src={messageOnMessageSvg}
                alt=""
                draggable={false}
                style={{ width: "16px", height: "16px", display: "block", "flex-shrink": "0" }}
              />
              <span class="min-w-0 truncate font-medium">未分组</span>
              <Icon
                name={open() ? "chevron-down" : "chevron-right"}
                size="small"
                class="shrink-0"
                style={{ color: "rgba(0,0,0,0.45)" }}
              />
            </div>
          </button>
          <Tooltip placement="top" gutter={3} arrow value="更多操作" contentClass="make-voice-tooltip make-sidebar-more-tooltip" class="mr-[8px] shrink-0">
            <button
              type="button"
              class={`flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[6px] text-[14px] transition-opacity ${
                menuOpen()
                  ? "bg-[rgba(10,89,247,0.08)] opacity-100"
                  : "opacity-0 hover:bg-[rgba(0,0,0,0.05)] group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
              }`}
              aria-label="更多操作"
              disabled={busy()}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect()
                setMenuPoint({ x: Math.max(8, rect.right - 200), y: rect.bottom + 4 })
                setMenuOpen((value) => !value)
              }}
            >
              <MoreDotsIcon active={menuOpen()} />
            </button>
          </Tooltip>
        </div>
        <GroupContextMenu
          show={menuOpen()}
          variant="v2"
          primary
          hideRootTarget
          x={menuPoint().x}
          y={menuPoint().y}
          group={menuGroup()}
          groups={menuGroups()}
          onClose={() => setMenuOpen(false)}
          onNewSession={() => {
            setMenuOpen(false)
            conversation.startNew({
              projectId: props.summary.project.id,
              directory: props.summary.project.path,
            })
          }}
          onRename={() => rename()}
          onRemove={() => setMenuOpen(false)}
          onMoveGroup={(_, targetGroupId) => {
            setMenuOpen(false)
            if (!targetGroupId) return
            const target = groups().find((group) => group.id === targetGroupId)
            if (!target) return
            if (!window.confirm(`将“未分组”中的 ${sessions().length} 个会话移动到“${target.name}”？`)) return
            void moveUngroupedTo(targetGroupId)
          }}
        />
        <Show when={open()}>
          <div class="flex flex-col pl-4">
            <For each={sessions()}>
              {(session) => {
                const section =
                  session.section === "pinned" || session.section === "scheduled" ? session.section : "recent"
                const page = () => props.summary[section]
                return (
                  <SessionRow
                    session={session}
                    groups={props.summary.groups.items}
                    siblings={page().items}
                    scope={props.scope}
                    routeBase={props.routeBase}
                    onReorder={async (ids) => {
                      await sidebar.reorderSessions({
                        scope: props.scope,
                        projectId: props.summary.project.id,
                        section,
                        sessionIds: ids,
                      })
                    }}
                  />
                )
              }}
            </For>
            <Show when={hasMore()}>
              <button
                type="button"
                class="px-3 py-1 text-left text-[11px] hover:underline"
                style={{ color: "#0A59F7" }}
                disabled={loadingMore()}
                onClick={() => void loadMore()}
              >
                {loadingMore() ? "加载中…" : "显示更多"}
              </button>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  )
}

function GroupSection(props: { summary: GlobalSidebarProjectsSummaryResponse; scope: V2Scope; routeBase: string }) {
  const sidebar = useGlobalSidebar()
  const server = useServer()
  const shared = useMakeGroupsContext()
  const sharedHere = () =>
    shared && sidebar.projectByPath(server.projects.last())?.id === summary().project.id ? shared : undefined
  const summary = () => props.summary
  const groupActivity = (groupId: string) => {
    let pending = 0
    let running = 0
    for (const item of sidebar.activity().items) {
      if (item.groupId !== groupId) continue
      if (item.state === "pending") pending += 1
      else running += 1
    }
    return { pending, running }
  }
  const groups = () => {
    if (!sharedHere() || !sharedHere()!.groups.length) return summary().groups.items
    if (sidebar.projectByPath(server.projects.last())?.id !== summary().project.id) return summary().groups.items
    return sharedHere()!.groups.map((group) => {
      const known = summary().groups.items.find((item) => item.id === group.id)
      return {
        id: group.id,
        projectId: summary().project.id,
        scope: props.scope,
        name: group.name,
        position: known?.position ?? 0,
        sessionCount: known?.sessionCount ?? 0,
        draftCount: known?.draftCount ?? 0,
        timeCreated: known?.timeCreated ?? group.created_at,
        timeUpdated: known?.timeUpdated ?? group.created_at,
      }
    })
  }
  const visibleGroups = () => {
    if (!sharedHere() || !sharedHere()!.groups.length) return summary().groups.items
    if (sidebar.projectByPath(server.projects.last())?.id !== summary().project.id) return summary().groups.items
    return groups().slice(0, summary().groups.items.length)
  }
  const moveGroup = async (group: SidebarGroup, direction: -1 | 1) => {
    const list = groups()
    const index = list.findIndex((item) => item.id === group.id)
    const target = list[index + direction]
    if (index < 0 || !target) return
    try {
      if (sharedHere()) {
        await sharedHere()!.moveGroup(group.id, target.id, direction < 0 ? "before" : "after")
        return
      }
      const ids = list.map((item) => item.id)
      const [id] = ids.splice(index, 1)
      ids.splice(index + direction, 0, id)
      await sidebar.reorderGroups(summary().project.id, props.scope, ids)
    } catch (err) {
      showOctoToast({
        title: "调整分组顺序失败",
        description: err instanceof Error ? err.message : String(err),
        variant: "error",
      })
    }
  }
  return (
    <>
      <Show when={visibleGroups().length > 0}>
        <For each={visibleGroups()}>
          {(group) => (
            <GroupBlock
              group={group}
              projectId={summary().project.id}
              projectPath={summary().project.path}
              groups={groups()}
              activity={groupActivity(group.id)}
              scope={props.scope}
              routeBase={props.routeBase}
              onMove={(direction) => moveGroup(group, direction)}
            />
          )}
        </For>
      </Show>
      <Show when={summary().groups.nextCursor}>
        <button
          type="button"
          class="px-3 py-1 text-left text-[11px] hover:underline"
          style={{ color: "#0A59F7" }}
          disabled={sidebar.summary(summary().project.id, props.scope)?.loadingMore}
          onClick={() => void sidebar.loadMoreGroups(summary().project.id, props.scope)}
        >
          {sidebar.summary(summary().project.id, props.scope)?.loadingMore
            ? "加载中…"
            : `显示更多分组（共 ${Number(summary().groups.total)} 个）`}
        </button>
      </Show>
    </>
  )
}

function ProjectBlock(props: {
  project: SidebarProject
  open: boolean
  onToggle: () => void
  onOpen: () => void
  openRequest?: { id: string; seq: number }
  activity?: { running: number; pending: number }
  scope: V2Scope
  routeBase: string
  onManageRemoved?: () => void
  onCollapseAll?: () => void
  draggingId?: string
  onDragStart?: (id: string) => void
  onDragEnd?: () => void
  onDropProject?: (sourceId: string, targetId: string) => void
}) {
  const sidebar = useGlobalSidebar()
  const dialog = useDialog()
  const navigate = useNavigate()
  const server = useServer()
  const platform = usePlatform()
  const conversation = useConversationEntry(props.scope, props.routeBase)
  const [menuOpen, setMenuOpen] = createSignal(false)
  const [menuMode, setMenuMode] = createSignal<"primary" | "full">("primary")
  const [menuPoint, setMenuPoint] = createSignal({ x: 0, y: 0 })
  const [busy, setBusy] = createSignal(false)
  let menuButton: HTMLButtonElement | undefined
  const [pathAvailable, setPathAvailable] = createSignal<boolean>()
  const [pathReason, setPathReason] = createSignal<string>()
  const [checkingPath, setCheckingPath] = createSignal(false)
  const entry = () => sidebar.summary(props.project.id, props.scope)
  const isDefault = () => props.project.kind === "default"
  const primaryMenuOpen = () => menuOpen() && menuMode() === "primary"
  const open = () => props.open
  const toggle = () => {
    const next = !open()
    props.onToggle()
    if (next) void sidebar.loadSummary(props.project.id, props.scope)
  }

  createEffect(() => {
    const request = props.openRequest
    if (!request || request.id !== props.project.id) return
    props.onOpen()
    void sidebar.loadSummary(props.project.id, props.scope)
  })

  const reportError = (title: string, err: unknown) => {
    showOctoToast({ title, description: err instanceof Error ? err.message : String(err), variant: "error" })
  }

  const checkPath = async () => {
    setCheckingPath(true)
    try {
      const result = await sidebar.probeProject(props.project.id)
      setPathAvailable(result.available)
      setPathReason(result.reason)
    } catch (err) {
      setPathAvailable(false)
      setPathReason(err instanceof Error ? err.message : String(err))
    } finally {
      setCheckingPath(false)
    }
  }

  const openPrimaryMenu = (event: MouseEvent) => {
    setMenuMode("primary")
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    setMenuPoint({ x: Math.max(8, rect.right - 200), y: rect.bottom + 4 })
    setMenuOpen((value) => !value)
  }

  const openFullMenu = (event: MouseEvent) => {
    event.preventDefault()
    setMenuMode("full")
    setMenuPoint({ x: event.clientX, y: event.clientY })
    setMenuOpen(true)
    setPathAvailable(undefined)
    setPathReason(undefined)
    void checkPath()
  }

  const copyPath = async () => {
    try {
      if (platform.writeClipboardText) await platform.writeClipboardText(props.project.path)
      else await navigator.clipboard.writeText(props.project.path)
      showOctoToast({ title: "已复制路径" })
    } catch (err) {
      reportError("复制路径失败", err)
    }
  }

  const createGroup = () => {
    if (busy()) return
    setMenuOpen(false)
    dialog.show(() => (
      <DialogCreateGroup
        existingNames={entry()?.data?.groups.items.map((group) => group.name) ?? []}
        onCreate={async (name) => {
          try {
            await sidebar.createGroup(props.project.id, props.scope, name)
          } catch (err) {
            reportError("新建分组失败", err)
          }
        }}
      />
    ))
  }

  const relocate = async () => {
    if (busy()) return
    if (!platform.openDirectoryPickerDialog) {
      reportError("无法重新定位", new Error("当前环境不支持目录选择"))
      return
    }
    const picked = await platform.openDirectoryPickerDialog({ title: "重新定位项目", multiple: false })
    if (typeof picked !== "string" || !picked) return
    if (!window.confirm(`将“${projectName(props.project)}”重新定位到 ${picked}？旧路径会保留为历史路径，现有会话和草稿不变。`)) return
    setMenuOpen(false)
    setBusy(true)
    try {
      await sidebar.relocateProject(props.project.id, picked)
      showOctoToast({ title: "项目已重新定位", description: "旧路径已保留，现有会话和草稿未改动" })
      setPathAvailable(true)
      setPathReason(undefined)
      props.onOpen()
    } catch (err) {
      reportError("重新定位项目失败", err)
    } finally {
      setBusy(false)
    }
  }

  const togglePin = async () => {
    if (busy()) return
    setBusy(true)
    setMenuOpen(false)
    try {
      await sidebar.updateProject(props.project.id, { pinned: !props.project.pinned })
    } catch (err) {
      reportError("更新项目失败", err)
    } finally {
      setBusy(false)
    }
  }

  const rename = () => {
    setMenuOpen(false)
    dialog.show(() => (
      <DialogCreateGroup
        title="修改项目显示名"
        actionLabel="保存"
        label="项目显示名"
        placeholder="请输入项目显示名"
        entityLabel="项目"
        initialName={projectName(props.project)}
        onCreate={async (value) => {
          try {
            await sidebar.updateProject(props.project.id, { displayName: value.trim() })
          } catch (err) {
            reportError("重命名项目失败", err)
          }
        }}
      />
    ))
  }

  const remove = async () => {
    const counts = sidebar.activity().projects.find((item) => item.projectId === props.project.id)
    if (counts && (Number(counts.pending) > 0 || Number(counts.running) > 0)) {
      const active = sidebar.activity().items.filter((item) => item.projectId === props.project.id)
      const target = active.find((item) => item.state === "pending") ?? active[0]
      showOctoToast({
        title: "项目仍有活动任务",
        description: `待确认 ${Number(counts.pending)} / 运行中 ${Number(counts.running)}，请先处理后再移除。`,
        variant: "warn",
        action: target
          ? {
              label: "查看任务",
              onClick: () => {
                if (target.directory) server.projects.touch(target.directory)
                navigate(activityRoute(target.scope, target.sessionId))
              },
            }
          : undefined,
      })
      return
    }
    if (!window.confirm("从侧栏移除项目？本地文件、会话和草稿会保留。")) return
    const current = sidebar.projectByPath(server.projects.last())
    setMenuOpen(false)
    setBusy(true)
    try {
      await sidebar.removeProject(props.project.id)
      if (current?.id === props.project.id) {
        const fallback = sidebar.bootstrap()?.defaultProject
        if (fallback) {
          server.projects.touch(fallback.path)
          sidebar.markProjectRecent(fallback.id)
        }
        navigate(props.routeBase)
      }
    } catch (err) {
      reportError("移除项目失败", err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div class="relative flex flex-col" data-sidebar-project={props.project.id}>
      <div
        class="group relative flex items-center rounded-[8px] transition-colors hover:bg-[rgba(0,0,0,0.05)]"
        draggable={!isDefault()}
        onDragStart={(event) => {
          if (isDefault()) return
          event.dataTransfer?.setData("text/plain", props.project.id)
          if (event.dataTransfer) event.dataTransfer.effectAllowed = "move"
          props.onDragStart?.(props.project.id)
        }}
        onDragEnd={() => props.onDragEnd?.()}
        onDragOver={(event) => {
          if (isDefault() || !props.draggingId || props.draggingId === props.project.id) return
          event.preventDefault()
        }}
        onDrop={(event) => {
          event.preventDefault()
          if (isDefault() || !props.draggingId || props.draggingId === props.project.id) return
          props.onDropProject?.(props.draggingId, props.project.id)
        }}
        onContextMenu={openFullMenu}
      >
        <button
          type="button"
          class="flex h-[34px] min-w-0 flex-1 items-center gap-2 rounded-[8px] px-2 text-left text-[12px] leading-5"
          style={{ color: "rgba(0,0,0,0.9)" }}
          title={props.project.path}
          onClick={toggle}
        >
          <div class="flex min-w-0 flex-1 items-center gap-2">
            <span class="flex shrink-0 items-center justify-center" style={{ width: "16px", height: "16px" }}>
              <img
                src={open() ? folderOpenedSvg : folderSvg}
                style={{ width: "16px", height: "16px", "flex-shrink": "0" }}
                alt=""
                draggable={false}
              />
            </span>
            <span class="min-w-0 truncate font-medium">{projectName(props.project)}</span>
            <Show when={!isDefault()}>
              <span class="flex shrink-0 items-center justify-center" title="拖动项目排序" aria-hidden="true">
                <img
                  src={textAndArrowUpAndDownSvg}
                  style={{ width: "16px", height: "16px", display: "block", "flex-shrink": "0" }}
                  alt=""
                  draggable={false}
                />
              </span>
            </Show>
            <img
              src={chevronDownSvg}
              style={{
                width: "16px",
                height: "16px",
                display: "block",
                "flex-shrink": "0",
                transform: open() ? "rotate(90deg)" : undefined,
              }}
              alt=""
              draggable={false}
            />
          </div>
          <Show when={Number(props.activity?.pending ?? 0) > 0}>
            <span class="shrink-0 text-[10px]" style={{ color: "#C7254E" }}>待确认 {Number(props.activity?.pending ?? 0)}</span>
          </Show>
          <Show when={Number(props.activity?.running ?? 0) > 0}>
            <span class="shrink-0 text-[10px]" style={{ color: "#0A59F7" }}>运行 {Number(props.activity?.running ?? 0)}</span>
          </Show>
          <Show when={props.project.pinned}>
            <span class="shrink-0 text-[10px]" style={{ color: "#F5A623" }}>★</span>
          </Show>
          <Show when={props.project.hiddenAt}>
            <span class="shrink-0 text-[10px]" style={{ color: "#999" }}>已隐藏</span>
          </Show>
        </button>
        <Show when={!isDefault()}>
          <Tooltip placement="top" gutter={3} arrow value="更多操作" contentClass="make-voice-tooltip make-sidebar-more-tooltip" class="shrink-0">
            <button
              type="button"
              ref={(el) => { menuButton = el }}
              class={`flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[6px] text-[14px] transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 ${
                primaryMenuOpen()
                  ? "bg-[rgba(10,89,247,0.08)] opacity-100"
                  : "opacity-0 hover:bg-[rgba(0,0,0,0.05)]"
              }`}
              aria-label="项目操作"
              draggable={false}
              onClick={openPrimaryMenu}
            >
              <svg
                viewBox="0 0 16 16"
                width="16"
                height="16"
                fill="none"
                aria-hidden="true"
                style={{ width: "16px", height: "16px", display: "block", "flex-shrink": "0" }}
              >
                <circle cx="3.33337402" cy="8" r="0.875" fill={primaryMenuOpen() ? "rgb(10,89,247)" : "rgb(119,119,119)"} />
                <circle cx="8" cy="8" r="0.875" fill={primaryMenuOpen() ? "rgb(10,89,247)" : "rgb(119,119,119)"} />
                <circle cx="12.666626" cy="8" r="0.875" fill={primaryMenuOpen() ? "rgb(10,89,247)" : "rgb(119,119,119)"} />
              </svg>
            </button>
          </Tooltip>
        </Show>
        <Tooltip placement="top" gutter={3} arrow value="添加分组" contentClass="make-voice-tooltip make-sidebar-more-tooltip" class="ml-[4px] mr-[8px] shrink-0">
          <button
            type="button"
            class={`flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[6px] text-[14px] hover:bg-[rgba(0,0,0,0.05)] transition-opacity ${
              primaryMenuOpen()
                ? "opacity-100"
                : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
            }`}
            aria-label="在该项目新建会话"
            draggable={false}
            onClick={() => {
              conversation.startNew({ projectId: props.project.id, directory: props.project.path })
            }}
          >
            <img
              src={publicPlusLineSvg}
              alt=""
              draggable={false}
              style={{ width: "16px", height: "16px", display: "block", "flex-shrink": "0" }}
            />
          </button>
        </Tooltip>
      </div>
      <ProjectContextMenu
        show={menuOpen() && menuMode() === "primary"}
        x={menuPoint().x}
        y={menuPoint().y}
        project={props.project}
        triggerEl={() => menuButton}
        onClose={() => setMenuOpen(false)}
        onArchive={() => {
          setMenuOpen(false)
          dialog.show(() => <DialogProjectOnboarding onSelect={() => {}} />)
        }}
        onOpenFolder={() => {
          setMenuOpen(false)
          void platform.openPath?.(props.project.path)
        }}
      />
      <V2ContextMenu
        show={menuOpen() && menuMode() === "full"}
        x={menuPoint().x}
        y={menuPoint().y}
        onClose={() => setMenuOpen(false)}
      >
        <V2MenuItem
          label="新建对话"
          icon={<Icon name="new-session" size="normal" style={{ color: "rgba(0,0,0,0.6)", "flex-shrink": "0" }} />}
          onClick={() => {
            setMenuOpen(false)
            conversation.startNew({ projectId: props.project.id, directory: props.project.path })
          }}
        />
        <V2MenuItem
          label="归档到代码仓"
          icon={<img src={docPlaintextEnvelopeSvg} alt="" draggable={false} style={{ width: "16px", height: "16px", display: "block", "flex-shrink": "0" }} />}
          onClick={() => {
            setMenuOpen(false)
            dialog.show(() => <DialogProjectOnboarding onSelect={() => {}} />)
          }}
        />
        <V2MenuItem
          label="查看文件夹地址"
          icon={<img src={folderSvg} alt="" draggable={false} style={{ width: "16px", height: "16px", display: "block", "flex-shrink": "0" }} />}
          onClick={() => {
            setMenuOpen(false)
            void platform.openPath?.(props.project.path)
          }}
        />
        <V2MenuSeparator />
        <V2MenuItem
          label="新建分组"
          icon={<Icon name="bubble-group" size="normal" style={{ color: "rgba(0,0,0,0.6)", "flex-shrink": "0" }} />}
          onClick={() => void createGroup()}
        />
        <Show when={pathAvailable() === false}>
          <div class="mb-1 rounded-[6px] px-2 py-1 text-[11px]" style={{ background: "rgba(245,166,35,0.12)", color: "#8A5A00" }}>
            路径不可用：{pathReason() ?? "目录不存在或不可访问"}
          </div>
        </Show>
        <Show when={checkingPath()}>
          <div class="px-2 py-1 text-[11px]" style={{ color: "#999" }}>正在检查路径…</div>
        </Show>
        <V2MenuSeparator />
        <V2MenuItem
          label={props.project.pinned ? "取消置顶" : "置顶项目"}
          icon={<img src={pinPng} width={18} height={18} alt="" draggable={false} />}
          onClick={() => void togglePin()}
        />
        <V2MenuItem
          label="修改显示名"
          icon={<img src={squareAndPencilPng} width={18} height={18} alt="" draggable={false} />}
          onClick={() => void rename()}
        />
        <V2MenuItem
          label="复制路径"
          icon={<Icon name="copy" size="normal" style={{ color: "rgba(0,0,0,0.6)", "flex-shrink": "0" }} />}
          onClick={() => {
            setMenuOpen(false)
            void copyPath()
          }}
        />
        <V2MenuItem
          label="重新定位"
          icon={<Icon name="folder" size="normal" style={{ color: "rgba(0,0,0,0.6)", "flex-shrink": "0" }} />}
          onClick={() => void relocate()}
        />
        <V2MenuSeparator />
        <V2MenuItem
          label="已归档会话"
          icon={<Icon name="archive" size="normal" style={{ color: "rgba(0,0,0,0.6)", "flex-shrink": "0" }} />}
          onClick={() => {
            setMenuOpen(false)
            dialog.show(() => (
              <DialogArchivedSessions
                projectId={props.project.id}
                projectName={projectName(props.project)}
                scope={props.scope}
                routeBase={props.routeBase}
              />
            ))
          }}
        />
        <Show when={props.onCollapseAll || props.onManageRemoved}>
          <V2MenuSeparator />
        </Show>
        <Show when={props.onCollapseAll}>
          <V2MenuItem
            label="全部收起"
            icon={<Icon name="collapse" size="normal" style={{ color: "rgba(0,0,0,0.6)", "flex-shrink": "0" }} />}
            onClick={() => {
              setMenuOpen(false)
              props.onCollapseAll?.()
            }}
          />
        </Show>
        <Show when={props.onManageRemoved}>
          <V2MenuItem
            label="管理已移除项目"
            icon={<Icon name="folder" size="normal" style={{ color: "rgba(0,0,0,0.6)", "flex-shrink": "0" }} />}
            onClick={() => {
              setMenuOpen(false)
              props.onManageRemoved?.()
            }}
          />
        </Show>
        <V2MenuSeparator />
        <V2MenuItem
          label="从侧栏移除"
          danger
          icon={<Icon name="trash" size="normal" style={{ color: "#C7254E", "flex-shrink": "0" }} />}
          onClick={() => void remove()}
        />
      </V2ContextMenu>
      <Show when={open()}>
        <div class="flex flex-col pl-3">
          <Show when={entry()?.loading && !entry()?.data}>
            <div class="px-3 py-1 text-[11px]" style={{ color: "#999" }}>加载中…</div>
          </Show>
          <Show when={entry()?.error}>
            <div class="flex items-center gap-2 px-3 py-1 text-[11px]" style={{ color: "#C7254E" }}>
              <span class="min-w-0 flex-1 truncate">{entry()!.error}</span>
              <button
                type="button"
                class="shrink-0 hover:underline"
                style={{ color: "#0A59F7" }}
                onClick={() => void sidebar.loadSummary(props.project.id, props.scope, true)}
              >
                重试
              </button>
            </div>
          </Show>
          <Show when={entry()?.data}>
            {(data) => <ProjectContent summary={data()} scope={props.scope} routeBase={props.routeBase} />}
          </Show>
        </div>
      </Show>
    </div>
  )
}

function DraftSection(props: { summary: GlobalSidebarProjectsSummaryResponse; scope: V2Scope; routeBase: string }) {
  const sidebar = useGlobalSidebar()
  const conversation = useConversationEntry(props.scope, props.routeBase)
  const [items, setItems] = createSignal<GlobalSidebarDraftsListResponse["items"]>([])
  const [error, setError] = createSignal<string>()
  let loading = false

  async function load() {
    if (loading) return
    loading = true
    setError(undefined)
    try {
      const result = await sidebar.listDrafts({ scope: props.scope, projectId: props.summary.project.id, limit: 20 })
      setItems(result.items)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      loading = false
    }
  }

  createEffect(() => {
    Number(props.summary.draftCount)
    void load()
  })

  const groupName = (id: string | undefined) => {
    if (!id) return undefined
    return props.summary.groups.items.find((group) => group.id === id)?.name ?? id
  }

  return (
    <Show when={Number(props.summary.draftCount) > 0 || items().length > 0}>
      <SectionLabel total={Number(props.summary.draftCount)}>草稿</SectionLabel>
      <For each={items()}>
        {(draft) => (
          <button
            type="button"
            class="flex h-[30px] w-full items-center gap-2 rounded-[8px] px-3 text-left text-[12px] leading-5 transition-colors hover:bg-black/5"
            style={{ color: "rgba(0,0,0,0.9)" }}
            title={draft.previewText || "草稿"}
            onClick={() => conversation.openDraft({
              id: draft.id,
              projectId: draft.projectId,
              groupId: draft.groupId,
              sessionId: draft.sessionId,
            })}
          >
            <span class="min-w-0 flex-1 truncate">{draft.previewText.split("\n")[0] || "附件草稿"}</span>
            <Show when={groupName(draft.groupId)}>
              <span class="max-w-[80px] shrink-0 truncate text-[10px]" style={{ color: "#999" }}>{groupName(draft.groupId)}</span>
            </Show>
            <span class="shrink-0 text-[10px]" style={{ color: "#B3B3B3" }}>
              {new Date(Number(draft.timeUpdated)).toLocaleDateString()}
            </span>
          </button>
        )}
      </For>
      <Show when={error()}>
        <div class="px-3 py-1 text-[11px]" style={{ color: "#C7254E" }}>{error()}</div>
      </Show>
    </Show>
  )
}

function GlobalDraftSection(props: { scope: V2Scope; routeBase: string }) {
  const sidebar = useGlobalSidebar()
  const conversation = useConversationEntry(props.scope, props.routeBase)
  const [items, setItems] = createSignal<GlobalSidebarDraftsListResponse["items"]>([])
  const [error, setError] = createSignal<string>()
  let loading = false

  async function load() {
    if (loading) return
    loading = true
    setError(undefined)
    try {
      const result = await sidebar.listDrafts({ scope: props.scope, limit: 50 })
      setItems(result.items.filter((item) => !item.projectId && !item.groupId))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      loading = false
    }
  }

  createEffect(() => {
    sidebar.draftVersion()
    void load()
  })

  return (
    <Show when={items().length > 0 || error()}>
      <SectionLabel total={items().length}>草稿</SectionLabel>
      <For each={items()}>
        {(draft) => (
          <button
            type="button"
            class="flex h-[30px] w-full items-center gap-2 rounded-[8px] px-3 text-left text-[12px] leading-5 transition-colors hover:bg-black/5"
            style={{ color: "rgba(0,0,0,0.9)" }}
            title={draft.previewText || "草稿"}
            onClick={() => conversation.openDraft({
              id: draft.id,
              projectId: draft.projectId,
              groupId: draft.groupId,
              sessionId: draft.sessionId,
            })}
          >
            <span class="min-w-0 flex-1 truncate">{draft.previewText.split("\n")[0] || "空草稿"}</span>
            <span class="shrink-0 text-[10px]" style={{ color: "#B3B3B3" }}>
              {new Date(Number(draft.timeUpdated)).toLocaleDateString()}
            </span>
          </button>
        )}
      </For>
      <Show when={error()}>
        <div class="px-3 py-1 text-[11px]" style={{ color: "#C7254E" }}>{error()}</div>
      </Show>
    </Show>
  )
}

function ProjectContent(props: { summary: GlobalSidebarProjectsSummaryResponse; scope: V2Scope; routeBase: string }) {
  return (
    <div class="flex flex-col">
      <DraftSection summary={props.summary} scope={props.scope} routeBase={props.routeBase} />
      <GroupSection summary={props.summary} scope={props.scope} routeBase={props.routeBase} />
      <UngroupedGroupSection summary={props.summary} scope={props.scope} routeBase={props.routeBase} />
      <Show
        when={
          props.summary.groups.items.length === 0 &&
          props.summary.pinned.items.length === 0 &&
          props.summary.scheduled.items.length === 0 &&
          props.summary.recent.items.length === 0 &&
          Number(props.summary.draftCount) === 0
        }
      >
        <div class="px-3 py-1 text-[11px]" style={{ color: "#999" }}>暂无会话</div>
      </Show>
    </div>
  )
}

export function MakeSidebarV2(props: { scope?: V2Scope; routeBase?: string; showProjectInfo?: boolean } = {}) {
  const scope = () => props.scope ?? "make"
  const routeBase = () => props.routeBase ?? "/make"
  const sidebar = useGlobalSidebar()
  const navigate = useNavigate()
  const location = useLocation()
  const layout = useLayout()
  const platform = usePlatform()
  const server = useServer()
  const conversation = useConversationEntry(scope(), routeBase())
  const [busy, setBusy] = createSignal(false)
  const [openRequest, setOpenRequest] = createSignal<{ id: string; seq: number }>()
  const [removedOpen, setRemovedOpen] = createSignal(false)
  const [hiddenNotice, setHiddenNotice] = createSignal<{ id: string; name: string }>()
  const [searchQuery, setSearchQuery] = createSignal("")
  const [searchOpen, setSearchOpen] = createSignal(false)
  const [draggingProjectId, setDraggingProjectId] = createSignal<string>()
  const [includeArchived, setIncludeArchived] = createSignal(false)
  const [searchProjectItems, setSearchProjectItems] = createSignal<SidebarSearchItem[]>([])
  const [searchGroupItems, setSearchGroupItems] = createSignal<SidebarSearchItem[]>([])
  const [searchSessionItems, setSearchSessionItems] = createSignal<SidebarSearchItem[]>([])
  const [searchExpanded, setSearchExpanded] = createSignal<Set<string>>(new Set())
  const [searchLoading, setSearchLoading] = createSignal(false)
  const [searchError, setSearchError] = createSignal<string>()
  const [migrationRetrying, setMigrationRetrying] = createSignal(false)
  const [migrationDetails, setMigrationDetails] = createSignal(false)
  let searchGeneration = 0
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  let searchScroll: HTMLDivElement | undefined
  let searchInput: HTMLInputElement | undefined
  let savedSearchScroll = 0
  let locatedSessionId: string | undefined
  let locatingSessionId: string | undefined
  let locateGeneration = 0
  const boot = () => sidebar.bootstrap()
  const migration = () => boot()?.migration
  const retryMigration = async () => {
    if (migrationRetrying()) return
    setMigrationRetrying(true)
    try {
      await sidebar.retryMigration()
    } catch (err) {
      showOctoToast({
        title: "项目索引更新失败",
        description: err instanceof Error ? err.message : String(err),
        variant: "error",
      })
    } finally {
      setMigrationRetrying(false)
    }
  }
  createEffect(() => {
    const state = migration()?.state
    if (state !== "pending" && state !== "running") return
    const timer = setTimeout(() => void sidebar.refreshBootstrap(), 1000)
    onCleanup(() => clearTimeout(timer))
  })
  let legacyProjectsImported = false
  createEffect(() => {
    if (legacyProjectsImported || !sidebar.ready() || !sidebar.enabled(scope())) return
    legacyProjectsImported = true
    const paths = server.projects
      .list()
      .map((project) => project.worktree)
      .filter((item): item is string => typeof item === "string" && item.length > 0)
    if (paths.length === 0) return
    void sidebar.importLegacyProjectOrder({ source: "server.projects.v3", paths }).catch(() => {})
  })
  const projects = () => {
    const current = boot()
    if (!current) return []
    return [current.defaultProject, ...current.projects].filter((project): project is SidebarProject => !!project)
  }
  createEffect(() => {
    if (!sidebar.ready() || !sidebar.enabled(scope())) {
      locateGeneration += 1
      locatingSessionId = undefined
      return
    }
    const id = routeSessionId(routeBase(), location.pathname)
    if (!id) {
      locateGeneration += 1
      locatedSessionId = undefined
      locatingSessionId = undefined
      return
    }
    if (id === locatedSessionId) {
      // Returning to an already located session invalidates any request for a
      // different session that is still in flight, so it cannot leave the
      // locating marker stuck or overwrite the current state.
      if (locatingSessionId !== undefined && locatingSessionId !== id) {
        locateGeneration += 1
        locatingSessionId = undefined
      }
      return
    }
    if (id === locatingSessionId) return
    const generation = ++locateGeneration
    locatingSessionId = id
    const valid = () =>
      generation === locateGeneration && routeSessionId(routeBase(), location.pathname) === id
    const currentViewRevision = () => sidebar.viewRevision?.() ?? 0
    let viewRevision = currentViewRevision()
    void sidebar
      .locateSession(id, scope())
      .then(async (located) => {
        if (!valid() || locatingSessionId !== id) return
        locatingSessionId = undefined
        if (!located) return
        locatedSessionId = id
        sidebar.markProjectRecent(located.project.id)
        // A manual collapse/expand while the request was in flight wins over
        // the automatic expansion.
        if (currentViewRevision() !== viewRevision) return
        sidebar.setProjectExpanded(located.project.id, true)
        viewRevision = currentViewRevision()
        setOpenRequest({ id: located.project.id, seq: Date.now() })
        await sidebar.loadSummary(located.project.id, scope())
        if (!valid() || currentViewRevision() !== viewRevision) return
        if (!located.group) return
        sidebar.setGroupExpanded(located.group.id, true)
        viewRevision = currentViewRevision()
        await ensureGroupVisible(located.project.id, located.group.id)
        if (!valid() || currentViewRevision() !== viewRevision) return
        await sidebar.loadGroupSessions(located.group.id, scope())
      })
      .catch(() => {
        if (generation === locateGeneration && locatingSessionId === id) locatingSessionId = undefined
      })
  })
  const searchActive = () => SESSION_SEARCH_ENABLED && searchQuery().trim().length > 0
  const searchUpdating = () => searchLoading() || (!!boot() && boot()!.migration.state !== "done")
  const searchGroups = createMemo<SidebarSearchGroup[]>(() => {
    const groups = new Map<string, SidebarSearchGroup>()
    const ensure = (projectId: string, name: string, path?: string) => {
      let entry = groups.get(projectId)
      if (!entry) {
        entry = { id: projectId, name: name || "未命名项目", path, projects: [], groups: [], sessions: [] }
        groups.set(projectId, entry)
      }
      if (!entry.name && name) entry.name = name
      if (!entry.path && path) entry.path = path
      return entry
    }
    for (const item of searchProjectItems()) {
      ensure(item.projectId ?? item.id, item.projectName ?? item.title, item.path).projects.push(item)
    }
    for (const item of searchGroupItems()) {
      if (!item.projectId) continue
      ensure(item.projectId, item.projectName ?? "", item.path).groups.push(item)
    }
    for (const item of searchSessionItems()) {
      if (!item.projectId) continue
      ensure(item.projectId, item.projectName ?? "", item.path).sessions.push(item)
    }
    return [...groups.values()]
  })

  async function runSearch(q: string, archived: boolean, generation: number) {
    const [projectPage, groupPage, sessionPage] = await Promise.all([
      sidebar.search({ scope: scope(), q, type: "project", includeArchived: archived, limit: 50 }),
      sidebar.search({ scope: scope(), q, type: "group", includeArchived: archived, limit: 50 }),
      sidebar.search({ scope: scope(), q, type: "session", includeArchived: archived, limit: 50 }),
    ])
    if (generation !== searchGeneration) return
    if (!projectPage || !groupPage || !sessionPage) {
      setSearchProjectItems([])
      setSearchGroupItems([])
      setSearchSessionItems([])
      setSearchError("搜索失败，请重试")
      setSearchLoading(false)
      return
    }
    setSearchProjectItems(projectPage.items)
    setSearchGroupItems(groupPage.items)
    setSearchSessionItems(sessionPage.items)
    setSearchError(undefined)
    setSearchLoading(false)
  }

  createEffect(() => {
    const q = searchQuery().trim()
    const archived = includeArchived()
    if (searchTimer) clearTimeout(searchTimer)
    const generation = ++searchGeneration
    if (!q) {
      setSearchProjectItems([])
      setSearchGroupItems([])
      setSearchSessionItems([])
      setSearchLoading(false)
      setSearchError(undefined)
      setSearchExpanded(new Set<string>())
      return
    }
    setSearchLoading(true)
    setSearchError(undefined)
    searchTimer = setTimeout(() => void runSearch(q, archived, generation), 150)
  })

  onCleanup(() => {
    if (searchTimer) clearTimeout(searchTimer)
    searchGeneration += 1
  })

  function updateSearch(value: string) {
    if (!searchQuery().trim() && value.trim()) savedSearchScroll = searchScroll?.scrollTop ?? 0
    if (!value.trim() && searchQuery().trim()) {
      setTimeout(() => {
        if (searchScroll) searchScroll.scrollTop = savedSearchScroll
      }, 0)
    }
    setSearchQuery(value)
  }

  function closeSearch() {
    if (searchTimer) clearTimeout(searchTimer)
    searchGeneration += 1
    setSearchQuery("")
    setSearchOpen(false)
    setSearchExpanded(new Set<string>())
    setTimeout(() => {
      if (searchScroll) searchScroll.scrollTop = savedSearchScroll
    }, 0)
  }

  createEffect(() => {
    if (!searchOpen()) return
    requestAnimationFrame(() => searchInput?.focus())
  })

  createEffect(() => {
    if (!SESSION_SEARCH_ENABLED) return
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault()
        setSearchOpen(true)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    onCleanup(() => window.removeEventListener("keydown", onKeyDown))
  })

  function toggleSearchProject(id: string) {
    setSearchExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function ensureGroupVisible(projectId: string, groupId?: string) {
    if (!groupId) return
    await sidebar.loadSummary(projectId, scope())
    for (let i = 0; i < 20; i++) {
      const summary = sidebar.summary(projectId, scope())?.data
      if (!summary) return
      if (summary.groups.items.some((group) => group.id === groupId)) return
      if (!summary.groups.nextCursor) return
      await sidebar.loadMoreGroups(projectId, scope())
    }
  }

  function openProjectResult(group: SidebarSearchGroup) {
    closeSearch()
    sidebar.setProjectExpanded(group.id, true)
    setOpenRequest({ id: group.id, seq: Date.now() })
  }

  async function openGroupResult(item: SidebarSearchItem) {
    if (!item.projectId) return
    const groupId = item.groupId ?? item.id
    closeSearch()
    sidebar.setProjectExpanded(item.projectId, true)
    setOpenRequest({ id: item.projectId, seq: Date.now() })
    sidebar.setGroupExpanded(groupId, true)
    await ensureGroupVisible(item.projectId, groupId)
    await sidebar.loadGroupSessions(groupId, scope())
  }

  function openSessionResult(item: SidebarSearchItem) {
    if (!item.projectId) return
    clearConversationIntent(scope())
    closeSearch()
    sidebar.setProjectExpanded(item.projectId, true)
    setOpenRequest({ id: item.projectId, seq: Date.now() })
    if (item.groupId) {
      sidebar.setGroupExpanded(item.groupId, true)
      void ensureGroupVisible(item.projectId, item.groupId)
      void sidebar.loadGroupSessions(item.groupId, scope())
    }
    navigate(`${routeBase()}/${item.id}`)
  }

  function retrySearch() {
    const q = searchQuery().trim()
    if (!q) return
    if (searchTimer) clearTimeout(searchTimer)
    const generation = ++searchGeneration
    setSearchError(undefined)
    setSearchLoading(true)
    void runSearch(q, includeArchived(), generation)
  }

  const activeNav = () => {
    if (location.pathname === "/skills") return "skill_market"
    if (location.pathname === "/assets") return "knowledge_base"
    if (location.pathname === "/design-system") return "design_system"
    if (location.pathname === "/best-practices") return "best_practice"
    if (location.pathname === "/schedule") return "schedule"
    return null
  }
  const addProject = async () => {
    if (busy()) return
    if (!platform.openDirectoryPickerDialog) {
      showOctoToast({ title: "无法选择文件夹", description: "当前环境不支持目录选择", variant: "error" })
      return
    }
    setBusy(true)
    try {
      const result = await platform.openDirectoryPickerDialog({ title: "新建本地文件夹", multiple: false })
      if (typeof result !== "string" || !result) return
      const associated = await sidebar.associateProject(result)
      if (associated.status === "hidden") {
        setHiddenNotice({ id: associated.project.id, name: projectName(associated.project) })
        return
      }
      setOpenRequest({ id: associated.project.id, seq: Date.now() })
    } catch (err) {
      showOctoToast({
        title: "无法新建本地文件夹",
        description: err instanceof Error ? err.message : String(err),
        variant: "error",
      })
    } finally {
      setBusy(false)
    }
  }

  const restoreNotice = async () => {
    const notice = hiddenNotice()
    if (!notice || busy()) return
    setBusy(true)
    try {
      await sidebar.restoreProject(notice.id)
      setHiddenNotice(undefined)
      setOpenRequest({ id: notice.id, seq: Date.now() })
    } catch (err) {
      showOctoToast({
        title: "恢复项目失败",
        description: err instanceof Error ? err.message : String(err),
        variant: "error",
      })
    } finally {
      setBusy(false)
    }
  }

  const reorderProject = async (sourceId: string, targetId: string) => {
    const source = projects().find((project) => project.id === sourceId)
    const target = projects().find((project) => project.id === targetId)
    if (!source || !target || source.kind === "default" || target.kind === "default") return
    if (source.pinned !== target.pinned) return
    const zone = source.pinned ? "pinned" : "normal"
    const ids = projects()
      .filter((project) => project.kind !== "default" && project.pinned === source.pinned)
      .map((project) => project.id)
    const from = ids.indexOf(sourceId)
    const to = ids.indexOf(targetId)
    if (from < 0 || to < 0 || from === to) return
    const [id] = ids.splice(from, 1)
    ids.splice(to, 0, id)
    try {
      await sidebar.reorderProjects(zone, ids)
    } catch (err) {
      showOctoToast({
        title: "调整项目顺序失败",
        description: err instanceof Error ? err.message : String(err),
        variant: "error",
      })
    }
  }

  const newSession = () => {
    conversation.startNewCurrent()
  }
  return (
    <SidebarShell
      variant="v2"
      showScheduleShortcut={false}
      showProjectInfo={props.showProjectInfo ?? true}
      showMemoryEntry
      newButtonText="新建对话"
      newButtonIconSrc={publicBrushSvg}
      onNewClick={newSession}
      listScrollRef={(el) => {
        searchScroll = el
      }}
      headerExtra={() => (
        <div class="mb-2 flex flex-col gap-2">
          <div class="flex items-center gap-2 px-1">
            <button
              type="button"
              class="flex h-[32px] min-w-0 flex-1 items-center gap-[6px] rounded-[8px] px-2 text-left text-[12px] hover:bg-black/5 disabled:opacity-40"
              style={{ color: "rgba(0,0,0,0.9)" }}
              disabled={busy()}
              onClick={() => void addProject()}
            >
              <img
                src={folderBadgePlusSvg}
                alt=""
                draggable={false}
                style={{ width: "16px", height: "16px", "flex-shrink": "0" }}
              />
              <span class="truncate">新建本地文件夹</span>
            </button>
            <span aria-hidden="true" style={{ width: "1px", height: "16px", background: "rgba(0, 0, 0, 0.1)", "flex-shrink": "0" }} />
            <button
              type="button"
              class="flex h-[32px] min-w-0 flex-1 items-center gap-2 rounded-[8px] px-2 text-left text-[12px] hover:bg-black/5"
              style={{ color: "rgba(0,0,0,0.9)" }}
              onClick={() => navigate("/schedule")}
            >
              <img
                src={alarmSvg}
                alt=""
                draggable={false}
                style={{ width: "16px", height: "16px", "flex-shrink": "0" }}
              />
              <span class="truncate">定时任务</span>
            </button>
            <Show when={SESSION_SEARCH_ENABLED}>
              <button
                type="button"
                class="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] hover:bg-black/5"
                title="搜索 (⌘K)"
                aria-label="搜索"
                style={{ background: searchOpen() ? "rgba(10,89,247,0.08)" : undefined }}
                onClick={() => {
                  if (searchActive()) {
                    closeSearch()
                    return
                  }
                  setSearchOpen((value) => !value)
                }}
              >
                <Icon
                  name="magnifying-glass"
                  size="normal"
                  style={{ color: searchOpen() ? "#0A59F7" : "rgba(0,0,0,0.6)" }}
                />
              </button>
            </Show>
          </div>
          <Show when={SESSION_SEARCH_ENABLED && (searchOpen() || searchActive())}>
            <div class="relative mb-2">
              <span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2">
                <Icon name="magnifying-glass" size="small" style={{ color: "rgba(0,0,0,0.45)" }} />
              </span>
              <input
                ref={(el) => {
                  searchInput = el
                }}
                type="search"
                placeholder="搜索项目、分组、会话"
                aria-label="搜索项目、分组、会话"
                value={searchQuery()}
                onInput={(event) => updateSearch(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Escape") return
                  event.preventDefault()
                  closeSearch()
                  event.currentTarget.blur()
                }}
                class="h-[32px] w-full rounded-[8px] bg-[rgba(0,0,0,0.03)] pl-9 pr-3 text-[12px] outline-none transition-colors focus:bg-[rgba(0,0,0,0.05)]"
              />
            </div>
          </Show>
        </div>
      )}
      sectionTitle="本地文件夹"
      hideSectionHeader
      collapsed={false}
      inlineBeforeSection
      onCollapseAll={() => {
        sidebar.collapseAllProjects()
        setOpenRequest(undefined)
      }}
      onManageRemoved={() => setRemovedOpen(true)}
      activeNav={activeNav()}
      onNavigation={(target) => {
        if (target === "skills" || target === "assets") layout.sidebarSource.set("cowork")
      }}
      onNavClick={(key) => {
        if (key === "skill_market" || key === "knowledge_base") layout.sidebarSource.set("cowork")
        const route = NAV_ROUTES[key]
        if (route) navigate(route)
      }}
    >
      <div class="flex flex-col gap-1 px-1 pb-3">
        <Show when={sidebar.ready()} fallback={<div class="px-3 py-2 text-[12px]" style={{ color: "#999" }}>加载中…</div>}>
          <Show
            when={sidebar.error()}
            fallback={
              <Show
                when={!searchActive()}
                fallback={
                  <SearchPanel
                    groups={searchGroups()}
                    expanded={searchExpanded()}
                    updating={searchUpdating()}
                    error={searchError()}
                    includeArchived={includeArchived()}
                    onIncludeArchived={(value) => setIncludeArchived(value)}
                    onToggle={toggleSearchProject}
                    onOpenProject={openProjectResult}
                    onOpenGroup={(item) => void openGroupResult(item)}
                    onOpenSession={openSessionResult}
                    onRetry={retrySearch}
                  />
                }
              >
                <>
                <Show
                  when={migration() && (migration()!.state !== "done" || (migration()!.conflicts?.length ?? 0) > 0)}
                >
                  <div class="mx-2 mb-2 rounded-[8px] px-2 py-2 text-[11px]" style={{ background: "rgba(245,166,35,0.12)", color: "#8A5A00" }}>
                    <Show
                      when={migration()!.state === "failed"}
                      fallback={
                        <Show
                          when={migration()!.state === "done"}
                          fallback={<span>正在准备项目索引…</span>}
                        >
                          <div class="flex items-center gap-2">
                            <span class="min-w-0 flex-1">
                              项目索引已更新：新增项目 {Number(migration()!.projects?.stats?.created ?? 0)}，关联会话{" "}
                              {Number(migration()!.links?.stats?.sessionsLinked ?? 0)}，待核对{" "}
                              {migration()!.conflicts?.length ?? 0}
                            </span>
                            <button
                              type="button"
                              class="shrink-0 hover:underline"
                              style={{ color: "#0A59F7" }}
                              onClick={() => setMigrationDetails((value) => !value)}
                            >
                              {migrationDetails() ? "收起" : "查看"}
                            </button>
                          </div>
                          <Show when={migrationDetails()}>
                            <div class="mt-1 flex flex-col gap-0.5">
                              <For each={(migration()!.conflicts ?? []).slice(0, 20)}>
                                {(conflict) => (
                                  <span class="truncate">
                                    {conflict.kind}
                                    {conflict.sessionID ? ` · ${conflict.sessionID}` : ""}
                                    {conflict.pathKey ? ` · ${conflict.pathKey}` : ""}
                                  </span>
                                )}
                              </For>
                            </div>
                          </Show>
                        </Show>
                      }
                    >
                      <div class="flex items-center gap-2">
                        <span class="min-w-0 flex-1">
                          项目索引更新失败：{migration()!.error ?? "请重试"}
                        </span>
                        <button
                          type="button"
                          class="shrink-0 hover:underline disabled:opacity-40"
                          style={{ color: "#0A59F7" }}
                          disabled={migrationRetrying()}
                          onClick={() => void retryMigration()}
                        >
                          {migrationRetrying() ? "重试中…" : "重试"}
                        </button>
                      </div>
                    </Show>
                  </div>
                </Show>
                <Show when={boot() && Number(boot()!.conflicts.count) > 0}>
                  <div class="mx-2 mb-2 rounded-[8px] px-2 py-2 text-[11px]" style={{ background: "rgba(245,166,35,0.12)", color: "#8A5A00" }}>
                    发现 {Number(boot()!.conflicts.count)} 组同路径项目，暂未自动合并。
                  </div>
                </Show>
                <Show when={hiddenNotice()}>
                  {(notice) => (
                    <div class="mx-2 mb-1 flex items-center gap-2 rounded-[8px] px-2 py-2 text-[11px]" style={{ background: "rgba(245,166,35,0.12)", color: "#8A5A00" }}>
                      <span class="min-w-0 flex-1 truncate">已移除：{notice().name}</span>
                      <button type="button" class="shrink-0 hover:underline" style={{ color: "#0A59F7" }} onClick={() => void restoreNotice()}>
                        恢复
                      </button>
                      <button type="button" class="shrink-0 hover:underline" onClick={() => setHiddenNotice(undefined)}>
                        关闭
                      </button>
                    </div>
                  )}
                </Show>
                <ActivitySection />
                <GlobalDraftSection scope={scope()} routeBase={routeBase()} />
                <Show when={removedOpen()}>
                  <RemovedProjectsSection
                    open
                    onClose={() => setRemovedOpen(false)}
                    onRestored={(project) => setOpenRequest({ id: project.id, seq: Date.now() })}
                  />
                </Show>
                <For each={projects()}>
                  {(project) => (
                    <ProjectBlock
                      project={project}
                      open={sidebar.expandedProject(project.id)}
                      onToggle={() => sidebar.setProjectExpanded(project.id, !sidebar.expandedProject(project.id))}
                      onOpen={() => sidebar.setProjectExpanded(project.id, true)}
                      openRequest={openRequest()}
                      activity={sidebar.activity().projects.find((item) => item.projectId === project.id)}
                      scope={scope()}
                      routeBase={routeBase()}
                      onManageRemoved={() => setRemovedOpen(true)}
                      onCollapseAll={() => {
                        sidebar.collapseAllProjects()
                        setOpenRequest(undefined)
                      }}
                      draggingId={draggingProjectId()}
                      onDragStart={setDraggingProjectId}
                      onDragEnd={() => setDraggingProjectId(undefined)}
                      onDropProject={(sourceId, targetId) => void reorderProject(sourceId, targetId)}
                    />
                  )}
                </For>
                <GlobalRecentSection scope={scope()} routeBase={routeBase()} />
                <Show when={projects().length === 0 && boot()?.migration.state === "done"}>
                  <div class="px-3 py-2 text-[12px]" style={{ color: "#999" }}>暂无项目</div>
                </Show>
                </>
              </Show>
            }
          >
            <div class="px-3 py-2 text-[12px]" style={{ color: "#C7254E" }}>
              {sidebar.error()}
              <button
                type="button"
                class="ml-2 hover:underline"
                style={{ color: "#0A59F7" }}
                onClick={() => void sidebar.refreshBootstrap()}
              >
                重试
              </button>
            </div>
          </Show>
        </Show>
      </div>
    </SidebarShell>
  )
}
