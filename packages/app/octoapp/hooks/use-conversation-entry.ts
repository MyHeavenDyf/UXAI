import { useNavigate } from "@solidjs/router"
import { useGlobalSidebar } from "@/context/global-sidebar"
import { useLayout } from "@/context/layout"
import { useServer } from "@/context/server"
import { useMakeGroupsContext, setPendingGroup, clearPendingGroup } from "@/context/make-groups"
import {
  beginConversationIntent,
  clearConversationIntent,
  createDraftId,
  type ConversationScope,
} from "@/utils/conversation-intent"
import { writeLastDraftId } from "@/utils/draft-storage"
import { showOctoToast } from "@/pages/make/components/octo-toast"

export type NewConversationTarget = {
  projectId?: string
  directory?: string
  groupId?: string
}

export type DraftTarget = {
  id: string
  projectId?: string
  groupId?: string
  sessionId?: string
}

function newConversationTab(scope: ConversationScope) {
  return scope === "insight" ? "cowork" : "make"
}

/**
 * Shared explicit conversation entries. Every entry resolves its project,
 * directory, group and draft id before navigation and records a one-shot
 * intent; the main area consumes it without re-reading mutable global state.
 */
export function useConversationEntry(scope: ConversationScope, routeBase: string) {
  const navigate = useNavigate()
  const sidebar = useGlobalSidebar()
  const layout = useLayout()
  const server = useServer()
  const groups = useMakeGroupsContext()
  const namespace = () => groups?.namespace ?? scope

  const allProjects = () => {
    const boot = sidebar.bootstrap()
    if (!boot) return []
    const seen = new Set<string>()
    return [boot.defaultProject, ...boot.projects].filter((project): project is NonNullable<typeof project> => {
      if (!project || seen.has(project.id)) return false
      seen.add(project.id)
      return true
    })
  }

  const projectById = (id: string | undefined) => (id ? allProjects().find((project) => project.id === id) : undefined)
  const projectByPath = (path: string | undefined) =>
    path ? allProjects().find((project) => project.path === path) ?? sidebar.projectByPath(path) : undefined

  const currentTarget = (): NewConversationTarget | undefined => {
    const boot = sidebar.bootstrap()
    const directory = server.projects.last() || boot?.defaultProject?.path
    if (!directory) return undefined
    const project = projectByPath(directory)
    if (project) return { projectId: project.id, directory: project.path }
    // The directory is a real target (V1 legacy workspace or an index that has
    // not hydrated yet). Keep its identity; never silently retarget to the
    // default workspace.
    return { directory }
  }

  const prepare = (target: NewConversationTarget) => {
    const directory = target.directory
    const project = target.projectId ? projectById(target.projectId) : projectByPath(directory)
    // An explicit project that no longer resolves after the index hydrated was
    // removed; block instead of falling back to another directory.
    if (target.projectId && sidebar.bootstrap() && !project) {
      showOctoToast({ title: "无法新建对话", description: "目标项目不存在或已移除", variant: "error" })
      return undefined
    }
    const resolvedDirectory = project?.path ?? directory
    if (!resolvedDirectory) {
      showOctoToast({ title: "无法新建对话", description: "目标项目目录未就绪", variant: "error" })
      return undefined
    }
    const resolvedProjectId = project?.id ?? target.projectId
    const draftId = createDraftId()
    beginConversationIntent({
      scope,
      mode: "new",
      projectId: resolvedProjectId,
      directory: resolvedDirectory,
      groupId: target.groupId,
      draftId,
    })
    layout.lastSessionPerTab.setNewConversation(newConversationTab(scope), true)
    if (target.groupId) setPendingGroup(namespace(), target.groupId, resolvedDirectory)
    else clearPendingGroup(namespace())
    server.projects.touch(resolvedDirectory)
    if (resolvedProjectId) sidebar.markProjectRecent(resolvedProjectId)
    writeLastDraftId(scope, resolvedDirectory, draftId)
    return { draftId, directory: resolvedDirectory, groupId: target.groupId }
  }

  const startNew = (target: NewConversationTarget) => {
    const prepared = prepare(target)
    if (!prepared) return false
    const query = new URLSearchParams({ draft: prepared.draftId })
    if (prepared.groupId) query.set("groupId", prepared.groupId)
    navigate(`${routeBase}?${query.toString()}`)
    return true
  }

  const startNewCurrent = () => {
    const target = currentTarget()
    if (!target) {
      showOctoToast({ title: "无法新建对话", description: "请先选择项目", variant: "error" })
      return false
    }
    return startNew(target)
  }

  const openDraft = (draft: DraftTarget) => {
    const owned = !!draft.projectId
    const project = owned
      ? projectById(draft.projectId)
      : projectByPath(server.projects.last()) ?? sidebar.bootstrap()?.defaultProject
    if (!project) {
      showOctoToast({ title: "无法打开草稿", description: "草稿所属项目不存在或已移除", variant: "error" })
      return false
    }
    // A global draft keeps its null project/group ownership; only the
    // directory used to open the page comes from the current project.
    const groupId = owned ? draft.groupId : undefined
    beginConversationIntent({
      scope,
      mode: "draft",
      projectId: owned ? project.id : undefined,
      directory: project.path,
      groupId,
      draftId: draft.id,
      sessionId: draft.sessionId,
    })
    layout.lastSessionPerTab.setNewConversation(newConversationTab(scope), true)
    if (groupId) setPendingGroup(namespace(), groupId, project.path)
    else clearPendingGroup(namespace())
    server.projects.touch(project.path)
    if (owned) sidebar.markProjectRecent(project.id)
    if (!draft.sessionId) writeLastDraftId(scope, project.path, draft.id)
    const route = draft.sessionId
      ? `${routeBase}/${encodeURIComponent(draft.sessionId)}?draft=${encodeURIComponent(draft.id)}`
      : `${routeBase}?draft=${encodeURIComponent(draft.id)}`
    navigate(route)
    return true
  }

  const clearIntent = () => clearConversationIntent(scope)

  return { startNew, startNewCurrent, openDraft, clearIntent, prepare }
}
