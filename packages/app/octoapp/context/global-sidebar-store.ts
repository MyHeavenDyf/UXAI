import type {
  GlobalSidebarActivityResponse,
  GlobalSidebarBootstrapResponse,
  GlobalSidebarGroupsSessionsResponse,
  GlobalSidebarProjectsProbeResponse,
  GlobalSidebarProjectsRemovedResponse,
  GlobalSidebarProjectsSummaryResponse,
  GlobalSidebarSearchResponse,
  SidebarProject,
  GlobalSidebarSessionsLocateResponse,
  SidebarGroup,
  SidebarSession,
} from "@opencode-ai/sdk/v2/client"
import { createStore, produce } from "solid-js/store"
import { createSignal } from "solid-js"
import type { useGlobalSDK } from "./global-sdk"

type Section = "pinned" | "scheduled" | "recent"

type ActivitySnapshot = {
  items: GlobalSidebarActivityResponse["items"]
  projects: { projectId: string; running: number; pending: number }[]
}

type SummaryEntry = {
  data?: GlobalSidebarProjectsSummaryResponse
  loading: boolean
  error?: string
  loadingMore?: boolean
}

type GroupSessionsEntry = {
  data?: GlobalSidebarGroupsSessionsResponse
  loading: boolean
  loadingMore?: boolean
  error?: string
}

const summaryKey = (projectId: string, scope: string) => `${projectId}:${scope}`
const groupKey = (groupId: string, scope: string) => `${groupId}:${scope}`

function errorText(error: unknown) {
  if (error && typeof error === "object" && "data" in error) {
    const data = (error as { data?: { message?: unknown } }).data
    if (typeof data?.message === "string") return data.message
  }
  return error instanceof Error ? error.message : String(error)
}

function responseError(error: unknown, fallback: string) {
  const message = errorText(error)
  return new Error(message && message !== "undefined" ? message : fallback)
}

export function createGlobalSidebarStore(globalSDK: ReturnType<typeof useGlobalSDK>) {
    const [bootstrap, setBootstrap] = createSignal<GlobalSidebarBootstrapResponse>()
    const [ready, setReady] = createSignal(false)
    const [error, setError] = createSignal<string>()
    const [draftVersion, setDraftVersion] = createSignal(0)
    const [activity, setActivity] = createSignal<ActivitySnapshot>({ items: [], projects: [] })
    const [summaries, setSummaries] = createStore<Record<string, SummaryEntry>>({})
    const [groupSessions, setGroupSessions] = createStore<Record<string, GroupSessionsEntry>>({})
    const summaryPromises = new Map<string, Promise<void>>()
    const groupPromises = new Map<string, Promise<void>>()
    const summaryGenerations = new Map<string, number>()
    let bootstrapGeneration = 0
    let activityGeneration = 0
    let activityTimer: ReturnType<typeof setTimeout> | undefined

    const client = () => globalSDK.client.global.sidebar

    async function refreshBootstrap() {
      const generation = ++bootstrapGeneration
      try {
        const result = await client().bootstrap()
        if (generation !== bootstrapGeneration) return
        if (!result.data) throw new Error("Sidebar bootstrap response is empty")
        setBootstrap(result.data)
        setError(undefined)
        setReady(true)
      } catch (err) {
        if (generation !== bootstrapGeneration) return
        setError(errorText(err))
        setReady(true)
      }
    }

    async function refreshActivity() {
      const scopes = bootstrap()?.enabledScopes ?? []
      const generation = ++activityGeneration
      if (!scopes.length) {
        setActivity({ items: [], projects: [] })
        return
      }
      try {
        const pages = await Promise.all(scopes.map((scope) => client().activity({ scope })))
        if (generation !== activityGeneration) return
        if (pages.some((page) => !page.data)) return
        const responses = pages.map((page) => page.data!)
        const items = responses
          .flatMap((page) => page.items)
          .toSorted(
            (a, b) =>
              Number(b.state === "pending") - Number(a.state === "pending") ||
              a.projectId.localeCompare(b.projectId) ||
              a.sessionId.localeCompare(b.sessionId),
          )
        const projects = new Map<string, { projectId: string; running: number; pending: number }>()
        for (const page of responses) {
          for (const project of page.projects) {
            const current = projects.get(project.projectId) ?? { projectId: project.projectId, running: 0, pending: 0 }
            current.running += Number(project.running)
            current.pending += Number(project.pending)
            projects.set(project.projectId, current)
          }
        }
        setActivity({ items, projects: [...projects.values()] })
      } catch {
        // Keep the last available activity snapshot; the next event or focus refresh retries.
      }
    }

    function scheduleActivityRefresh() {
      if (activityTimer) return
      activityTimer = setTimeout(() => {
        activityTimer = undefined
        void refreshActivity()
      }, 100)
    }

    type DraftScope = "make" | "insight" | "studio" | "pattern" | "general" | "legacy"
    type DraftSaveInput = {
      scope: DraftScope
      projectId?: string
      groupId?: string
      sessionId?: string
      content: unknown
      previewText?: string
      baseRevision?: number
      nonEmpty?: boolean
      legacyKey?: string
    }
    type DraftImportInput = {
      legacyKey: string
      scope: DraftScope
      projectId?: string
      groupId?: string
      sessionId?: string
      content: unknown
      previewText?: string
      nonEmpty?: boolean
    }

    async function getDraft(id: string) {
      const result = await client().drafts.get({ id })
      if (!result.data) throw new Error("Sidebar draft response is empty")
      return result.data
    }

    async function saveDraft(id: string, input: DraftSaveInput) {
      const result = await client().drafts.save({ id, ...input })
      if (!result.data) throw new Error("Sidebar draft save response is empty")
      return result.data
    }

    async function consumeDraft(id: string, input: { revision: number; submissionId?: string; sessionId?: string }) {
      const result = await client().drafts.consume({ id, ...input })
      return result.data
    }

    async function deleteDraft(id: string) {
      const result = await client().drafts.delete({ id })
      if (!result.data) throw new Error("Sidebar draft delete response is empty")
      return result.data
    }

    async function listDrafts(input: {
      scope: DraftScope
      projectId?: string
      groupId?: string
      sessionId?: string
      includeEmpty?: boolean
      cursor?: string
      limit?: number
    }) {
      const result = await client().drafts.list({
        ...input,
        limit: input.limit?.toString() as never,
        includeEmpty: input.includeEmpty === undefined ? undefined : input.includeEmpty ? "true" : "false",
      })
      if (!result.data) throw new Error("Sidebar draft list response is empty")
      return result.data
    }

    async function addDraftAttachment(
      draftId: string,
      input: {
        source: "local" | "upload"
        path?: string
        filename?: string
        mime?: string
        kind?: string
        dataBase64?: string
      },
    ) {
      const result = await client().drafts.attachments.add({ id: draftId, ...input })
      if (!result.data) throw new Error("Sidebar draft attachment response is empty")
      return result.data
    }

    async function removeDraftAttachment(draftId: string, attachmentId: string) {
      const result = await client().drafts.attachments.remove({ id: draftId, attachmentId })
      if (!result.data) throw new Error("Sidebar draft attachment removal is empty")
      return result.data
    }

    async function importDraft(input: DraftImportInput) {
      const result = await client().drafts.import(input)
      if (!result.data) throw new Error("Sidebar draft import response is empty")
      return result.data
    }

    async function getSubmission(id: string) {
      const result = await client().submissions.get({ id })
      if (!result.data) throw new Error("Sidebar submission response is empty")
      return result.data
    }

    async function abandonSubmission(id: string) {
      const result = await client().submissions.abandon({ id })
      if (!result.data) throw new Error("Sidebar submission abandon response is empty")
      return result.data
    }

    async function associateProject(path: string) {
      const result = await client().projects.associate({ path })
      if (!result.data) throw new Error("Sidebar project association response is empty")
      await refreshBootstrap()
      return result.data
    }

    async function updateProject(id: string, input: { displayName?: string; pinned?: boolean }) {
      const result = await client().projects.update({ id, ...input })
      if (!result.data) throw new Error("Sidebar project update response is empty")
      await refreshBootstrap()
      return result.data
    }

    async function reorderProjects(zone: "pinned" | "normal", ids: string[]) {
      const result = await client().projects.reorder({ zone, ids })
      if (!result.data) throw new Error("Sidebar project reorder response is empty")
      await refreshBootstrap()
      return result.data
    }

    async function removeProject(id: string) {
      const result = await client().projects.remove({ id })
      if (!result.data) throw responseError(result.error, "Sidebar project removal response is empty")
      await refreshBootstrap()
      return result.data
    }

    async function restoreProject(id: string) {
      const result = await client().projects.restore({ id })
      if (!result.data) throw new Error("Sidebar project restore response is empty")
      await refreshBootstrap()
      return result.data
    }

    async function removedProjects(): Promise<GlobalSidebarProjectsRemovedResponse> {
      const result = await client().projects.removed()
      if (!result.data) throw new Error("Sidebar removed project response is empty")
      return result.data
    }

    async function probeProject(id: string): Promise<GlobalSidebarProjectsProbeResponse> {
      const result = await client().projects.probe({ id })
      if (!result.data) throw new Error("Sidebar project probe response is empty")
      return result.data
    }

    async function relocateProject(id: string, path: string): Promise<SidebarProject> {
      const result = await client().projects.relocate({ id, path })
      if (!result.data) throw responseError(result.error, "Sidebar project relocate response is empty")
      await refreshBootstrap()
      return result.data
    }

    async function refreshScope(projectId: string, scope: string) {
      invalidate(projectId)
      await loadSummary(projectId, scope, true)
    }

    async function createGroup(projectId: string, scope: DraftScope, name: string) {
      const result = await client().groups.create({ projectId, scope, name })
      if (!result.data) throw new Error("Sidebar group create response is empty")
      await refreshScope(projectId, scope)
      return result.data
    }

    async function renameGroup(projectId: string, groupId: string, scope: DraftScope, name: string) {
      const result = await client().groups.rename({ id: groupId, projectId, scope, name })
      if (!result.data) throw new Error("Sidebar group rename response is empty")
      await refreshScope(projectId, scope)
      return result.data
    }

    async function dissolveGroup(projectId: string, groupId: string, scope: DraftScope) {
      const result = await client().groups.dissolve({ id: groupId, projectId, scope })
      if (!result.data) throw new Error("Sidebar group dissolve response is empty")
      setDraftVersion((value) => value + 1)
      await refreshScope(projectId, scope)
      return result.data
    }

    async function reorderGroups(projectId: string, scope: DraftScope, ids: string[]) {
      const result = await client().groups.reorder({ projectId, scope, ids })
      if (!result.data) throw new Error("Sidebar group reorder response is empty")
      await refreshScope(projectId, scope)
      return result.data
    }

    async function moveSessionToGroup(
      projectId: string,
      scope: DraftScope,
      sessionId: string,
      groupId: string | null,
    ) {
      const result = await client().sessions.group({ sessionId, scope, projectId, groupId })
      if (!result.data) throw new Error("Sidebar session group response is empty")
      await refreshScope(projectId, scope)
      return result.data
    }

    async function reorderGroupSessions(
      projectId: string,
      scope: DraftScope,
      groupId: string,
      sessionIds: string[],
    ) {
      const result = await client().groups.reorderSessions({ id: groupId, projectId, scope, sessionIds })
      if (!result.data) throw new Error("Sidebar group session reorder response is empty")
      await refreshScope(projectId, scope)
      return result.data
    }

    function invalidate(projectId?: string) {
      if (!projectId) {
        setSummaries({})
        setGroupSessions({})
        return
      }
      setSummaries(
        produce((draft) => {
          for (const key of Object.keys(draft)) {
            if (key.startsWith(`${projectId}:`)) delete draft[key]
          }
        }),
      )
      setGroupSessions({})
    }

    async function loadSummary(projectId: string, scope: string, force = false) {
      const key = summaryKey(projectId, scope)
      if (!force && summaries[key]?.data) return
      const existing = summaryPromises.get(key)
      if (existing) return existing
      const generation = (summaryGenerations.get(key) ?? 0) + 1
      summaryGenerations.set(key, generation)
      setSummaries(key, { ...(summaries[key] ?? { loading: false }), loading: true, error: undefined })
      const promise = (async () => {
        try {
          const result = await client().projects.summary({ projectId, scope })
          if (summaryGenerations.get(key) !== generation) return
          if (!result.data) throw new Error("Sidebar summary response is empty")
          setSummaries(key, { data: result.data, loading: false, error: undefined })
        } catch (err) {
          if (summaryGenerations.get(key) !== generation) return
          setSummaries(key, { ...(summaries[key] ?? { loading: false }), loading: false, error: errorText(err) })
        }
      })()
      summaryPromises.set(key, promise)
      await promise.finally(() => summaryPromises.delete(key))
    }

    async function loadMoreGroups(projectId: string, scope: string) {
      const key = summaryKey(projectId, scope)
      const entry = summaries[key]
      const cursor = entry?.data?.groups.nextCursor
      if (!entry?.data || !cursor || entry.loadingMore) return
      setSummaries(key, { ...entry, loadingMore: true })
      try {
        const result = await client().projects.groups({ projectId, scope, cursor, limit: "20" })
        if (!result.data) throw new Error("Sidebar group page response is empty")
        const current = summaries[key]?.data ?? entry.data
        setSummaries(key, {
          ...(summaries[key] ?? entry),
          data: {
            ...current,
            groups: {
              items: [...current.groups.items, ...result.data.items],
              nextCursor: result.data.nextCursor,
              total: result.data.total,
            },
          },
          loadingMore: false,
        })
      } catch (err) {
        setSummaries(key, { ...(summaries[key] ?? entry), loadingMore: false, error: errorText(err) })
      }
    }

    async function loadMoreSessions(projectId: string, scope: string, section: Section) {
      const key = summaryKey(projectId, scope)
      const entry = summaries[key]
      const page = entry?.data?.[section]
      if (!entry?.data || !page || !page.nextCursor || entry.loadingMore) return
      setSummaries(key, { ...entry, loadingMore: true })
      try {
        const result = await client().projects.sessions({
          projectId,
          scope,
          section,
          cursor: page.nextCursor,
          limit: "20",
        })
        if (!result.data) throw new Error("Sidebar session page response is empty")
        const current = summaries[key]?.data ?? entry.data
        setSummaries(key, {
          ...(summaries[key] ?? entry),
          data: {
            ...current,
            [section]: {
              items: [...current[section].items, ...result.data.items],
              nextCursor: result.data.nextCursor,
              total: result.data.total,
            },
          },
          loadingMore: false,
        })
      } catch (err) {
        setSummaries(key, { ...(summaries[key] ?? entry), loadingMore: false, error: errorText(err) })
      }
    }

    async function loadGroupSessions(groupId: string, scope: string, force = false) {
      const key = groupKey(groupId, scope)
      if (!force && groupSessions[key]?.data) return
      const existing = groupPromises.get(key)
      if (existing) return existing
      setGroupSessions(key, { ...(groupSessions[key] ?? { loading: false }), loading: true, error: undefined })
      const promise = (async () => {
        try {
          const result = await client().groups.sessions({ groupId, scope, limit: "5" })
          if (!result.data) throw new Error("Sidebar group sessions response is empty")
          setGroupSessions(key, { data: result.data, loading: false, error: undefined })
        } catch (err) {
          setGroupSessions(key, {
            ...(groupSessions[key] ?? { loading: false }),
            loading: false,
            error: errorText(err),
          })
        }
      })()
      groupPromises.set(key, promise)
      await promise.finally(() => groupPromises.delete(key))
    }

    async function loadMoreGroupSessions(groupId: string, scope: string) {
      const key = groupKey(groupId, scope)
      const entry = groupSessions[key]
      const cursor = entry?.data?.nextCursor
      if (!entry?.data || !cursor || entry.loadingMore) return
      setGroupSessions(key, { ...entry, loadingMore: true })
      try {
        const result = await client().groups.sessions({ groupId, scope, cursor, limit: "20" })
        if (!result.data) throw new Error("Sidebar group sessions response is empty")
        const current = groupSessions[key]?.data ?? entry.data
        setGroupSessions(key, {
          ...(groupSessions[key] ?? entry),
          data: {
            ...current,
            items: [...current.items, ...result.data.items],
            nextCursor: result.data.nextCursor,
            total: result.data.total,
          },
          loadingMore: false,
        })
      } catch (err) {
        setGroupSessions(key, { ...(groupSessions[key] ?? entry), loadingMore: false, error: errorText(err) })
      }
    }

    async function locateSession(sessionId: string, scope: string): Promise<GlobalSidebarSessionsLocateResponse | undefined> {
      try {
        const result = await client().sessions.locate({ sessionId, scope })
        return result.data
      } catch {
        return undefined
      }
    }

    async function search(input: {
      scope: string
      q: string
      type: "project" | "group" | "session"
      includeArchived?: boolean
      cursor?: string
      limit?: number
    }): Promise<GlobalSidebarSearchResponse | undefined> {
      try {
        const result = await client().search({
          scope: input.scope,
          q: input.q,
          type: input.type,
          includeArchived: input.includeArchived ? "true" : undefined,
          cursor: input.cursor,
          limit: input.limit ? String(input.limit) : undefined,
        })
        return result.data
      } catch {
        return undefined
      }
    }

    function enabled(scope: string) {
      return bootstrap()?.enabledScopes.includes(scope as never) === true
    }

    function projectByPath(directory: string) {
      const projects = [...(bootstrap()?.projects ?? []), ...(bootstrap()?.defaultProject ? [bootstrap()!.defaultProject] : [])]
      const exact = projects.find((project) => project.path === directory)
      if (exact) return exact
      const normalized = directory.replaceAll("\\", "/").replace(/\/+$/, "")
      return projects.find((project) => project.path.replaceAll("\\", "/").replace(/\/+$/, "") === normalized)
    }

    function handleEvent(event: { type: string; properties?: unknown }) {
      if (
        event.type === "session.status" ||
        event.type === "session.idle" ||
        event.type === "session.created" ||
        event.type === "session.deleted" ||
        event.type === "permission.asked" ||
        event.type === "permission.replied" ||
        event.type === "question.asked" ||
        event.type === "question.replied" ||
        event.type === "question.rejected"
      ) {
        scheduleActivityRefresh()
        return
      }
      if (event.type === "sidebar.project.changed") {
        scheduleActivityRefresh()
        void refreshBootstrap()
        invalidate()
        return
      }
      if (
        event.type === "sidebar.group.changed" ||
        event.type === "sidebar.mapping.changed" ||
        event.type === "sidebar.draft.changed"
      ) {
        const properties = (event.properties ?? {}) as { projectId?: string; scope?: string }
        invalidate(properties.projectId)
        if (event.type === "sidebar.draft.changed" || event.type === "sidebar.group.changed") {
          setDraftVersion((value) => value + 1)
        }
        if (properties.projectId && properties.scope) {
          void loadSummary(properties.projectId, properties.scope, true)
        }
      }
    }

    return {
      bootstrap,
      ready,
      draftVersion,
      activity,
      refreshActivity,
      error,
      refreshBootstrap,
      enabled,
      projectByPath,
      summary: (projectId: string, scope: string) => summaries[summaryKey(projectId, scope)],
      loadSummary,
      loadMoreGroups,
      loadMoreSessions,
      groupSessions: (groupId: string, scope: string) => groupSessions[groupKey(groupId, scope)],
      loadGroupSessions,
      loadMoreGroupSessions,
      locateSession,
      search,
      invalidate,
      handleEvent,
      associateProject,
      updateProject,
      reorderProjects,
      removeProject,
      restoreProject,
      removedProjects,
      probeProject,
      relocateProject,
      createGroup,
      renameGroup,
      dissolveGroup,
      reorderGroups,
      moveSessionToGroup,
      reorderGroupSessions,
      getDraft,
      saveDraft,
      consumeDraft,
      deleteDraft,
      listDrafts,
      importDraft,
      addDraftAttachment,
      removeDraftAttachment,
      getSubmission,
      abandonSubmission,
    }
}
