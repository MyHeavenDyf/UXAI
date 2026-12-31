import type {
  GlobalSidebarActivityResponse,
  GlobalSidebarBootstrapResponse,
  GlobalSidebarGroupsSessionsResponse,
  GlobalSidebarProjectsProbeResponse,
  GlobalSidebarProjectsRemovedResponse,
  GlobalSidebarProjectsSessionsResponse,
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
import { forgetDraftByDraftId } from "@/utils/draft-queue"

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
  stale?: boolean
}

type GroupSessionsEntry = {
  data?: GlobalSidebarGroupsSessionsResponse
  loading: boolean
  loadingMore?: boolean
  error?: string
  stale?: boolean
}

const summaryKey = (projectId: string, scope: string) => `${projectId}:${scope}`
const groupKey = (groupId: string, scope: string) => `${groupId}:${scope}`
const MAX_INACTIVE_SUMMARIES = 10
const MAX_INACTIVE_SUMMARY_ITEMS = 1000
const MAX_INACTIVE_GROUPS = 10
const MAX_INACTIVE_GROUP_ITEMS = 1000
const MAX_BACKGROUND_SUMMARIES = 2

/**
 * In-flight session location requests, keyed by sidebar service instance and
 * scope/session id. Entries are removed as soon as the request settles, so
 * this is coalescing only, never a stale cache.
 */
const locatePromises = new WeakMap<
  object,
  Map<string, Promise<GlobalSidebarSessionsLocateResponse | undefined>>
>()

function projectIdOfKey(key: string) {
  const index = key.indexOf(":")
  return index >= 0 ? key.slice(0, index) : key
}

function summaryItemCount(entry: SummaryEntry) {
  const data = entry.data
  if (!data) return 0
  return (
    data.groups.items.length +
    data.pinned.items.length +
    data.scheduled.items.length +
    data.recent.items.length
  )
}

function groupItemCount(entry: GroupSessionsEntry) {
  return entry.data?.items.length ?? 0
}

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
    const [recentVersion, setRecentVersion] = createSignal(0)
    const [activity, setActivity] = createSignal<ActivitySnapshot>({ items: [], projects: [] })
    const [summaries, setSummaries] = createStore<Record<string, SummaryEntry>>({})
    const [groupSessions, setGroupSessions] = createStore<Record<string, GroupSessionsEntry>>({})
    const summaryPromises = new Map<string, Promise<void>>()
    const summaryRefreshQueued = new Set<string>()
    const groupPromises = new Map<string, Promise<void>>()
    const summaryGenerations = new Map<string, number>()
    const groupGenerations = new Map<string, number>()
    const summaryAccess = new Map<string, number>()
    const groupAccess = new Map<string, number>()
    const activeProjects = new Set<string>()
    const activeGroups = new Set<string>()
    const searchPromises = new Map<string, Promise<GlobalSidebarSearchResponse | undefined>>()
    let accessClock = 0
    let activeSummaryLoads = 0
    const summaryQueue: Array<() => void> = []
    let bootstrapGeneration = 0
    let bootstrapPromise: Promise<void> | undefined
    let activityGeneration = 0
    let activityPromise: Promise<void> | undefined
    let activityTimer: ReturnType<typeof setTimeout> | undefined
    let reconcileTimer: ReturnType<typeof setTimeout> | undefined

    const client = () => globalSDK.client.global.sidebar

    function touch(access: Map<string, number>, key: string) {
      access.delete(key)
      access.set(key, ++accessClock)
    }

    function evictSummaries() {
      const keys = Object.keys(summaries)
      let inactive = keys.filter((key) => !activeProjects.has(projectIdOfKey(key))).length
      let items = 0
      for (const key of keys) items += summaryItemCount(summaries[key]!)
      if (inactive <= MAX_INACTIVE_SUMMARIES && items <= MAX_INACTIVE_SUMMARY_ITEMS) return
      const candidates = keys
        .filter((key) => !activeProjects.has(projectIdOfKey(key)))
        .toSorted((a, b) => (summaryAccess.get(a) ?? 0) - (summaryAccess.get(b) ?? 0))
      for (const key of candidates) {
        if (inactive <= MAX_INACTIVE_SUMMARIES && items <= MAX_INACTIVE_SUMMARY_ITEMS) return
        const entry = summaries[key]
        if (!entry) continue
        inactive -= 1
        items -= summaryItemCount(entry)
        summaryGenerations.set(key, (summaryGenerations.get(key) ?? 0) + 1)
        summaryPromises.delete(key)
        summaryAccess.delete(key)
        setSummaries(
          produce((draft) => {
            delete draft[key]
          }),
        )
      }
    }

    function evictGroups() {
      const keys = Object.keys(groupSessions)
      let inactive = keys.filter((key) => !activeGroups.has(projectIdOfKey(key))).length
      let items = 0
      for (const key of keys) items += groupItemCount(groupSessions[key]!)
      if (inactive <= MAX_INACTIVE_GROUPS && items <= MAX_INACTIVE_GROUP_ITEMS) return
      const candidates = keys
        .filter((key) => !activeGroups.has(projectIdOfKey(key)))
        .toSorted((a, b) => (groupAccess.get(a) ?? 0) - (groupAccess.get(b) ?? 0))
      for (const key of candidates) {
        if (inactive <= MAX_INACTIVE_GROUPS && items <= MAX_INACTIVE_GROUP_ITEMS) return
        const entry = groupSessions[key]
        if (!entry) continue
        inactive -= 1
        items -= groupItemCount(entry)
        groupGenerations.set(key, (groupGenerations.get(key) ?? 0) + 1)
        groupPromises.delete(key)
        groupAccess.delete(key)
        setGroupSessions(
          produce((draft) => {
            delete draft[key]
          }),
        )
      }
    }

    function setActiveProjects(ids: Iterable<string>) {
      activeProjects.clear()
      for (const id of ids) activeProjects.add(id)
      evictSummaries()
    }

    function setActiveGroups(ids: Iterable<string>) {
      activeGroups.clear()
      for (const id of ids) activeGroups.add(id)
      evictGroups()
    }

    function acquireSummarySlot() {
      if (activeSummaryLoads < MAX_BACKGROUND_SUMMARIES) {
        activeSummaryLoads += 1
        return Promise.resolve()
      }
      return new Promise<void>((resolve) => {
        summaryQueue.push(resolve)
      })
    }

    function releaseSummarySlot() {
      activeSummaryLoads -= 1
      const next = summaryQueue.shift()
      if (next) {
        activeSummaryLoads += 1
        next()
      }
    }

    async function refreshBootstrap(force = false) {
      if (!force && bootstrapPromise) return bootstrapPromise
      const generation = ++bootstrapGeneration
      const promise = (async () => {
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
      })()
      bootstrapPromise = promise
      try {
        await promise
      } finally {
        if (bootstrapPromise === promise) bootstrapPromise = undefined
      }
    }

    async function importLegacyProjectOrder(input: { source: string; paths: string[] }) {
      const result = await client().migration.importLegacy(input)
      if (!result.data) throw new Error("Sidebar legacy project import response is empty")
      if (!result.data.skipped) await refreshBootstrap(true)
      return result.data
    }

    async function retryMigration() {
      const result = await client().migration.retry()
      if (!result.data) throw new Error("Sidebar migration retry response is empty")
      await refreshBootstrap(true)
      return result.data
    }

    async function refreshActivity() {
      if (activityPromise) return activityPromise
      const scopes = bootstrap()?.enabledScopes ?? []
      const generation = ++activityGeneration
      if (!scopes.length) {
        setActivity({ items: [], projects: [] })
        return
      }
      const promise = (async () => {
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
      })()
      activityPromise = promise
      try {
        await promise
      } finally {
        if (activityPromise === promise) activityPromise = undefined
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
      forgetDraftByDraftId(id)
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
      await refreshBootstrap(true)
      return result.data
    }

    async function updateProject(id: string, input: { displayName?: string; pinned?: boolean }) {
      const result = await client().projects.update({ id, ...input })
      if (!result.data) throw new Error("Sidebar project update response is empty")
      await refreshBootstrap(true)
      return result.data
    }

    async function reorderProjects(zone: "pinned" | "normal", ids: string[]) {
      const result = await client().projects.reorder({ zone, ids })
      if (!result.data) throw new Error("Sidebar project reorder response is empty")
      await refreshBootstrap(true)
      return result.data
    }

    async function removeProject(id: string) {
      const result = await client().projects.remove({ id })
      if (!result.data) throw responseError(result.error, "Sidebar project removal response is empty")
      await refreshBootstrap(true)
      return result.data
    }

    async function restoreProject(id: string) {
      const result = await client().projects.restore({ id })
      if (!result.data) throw new Error("Sidebar project restore response is empty")
      await refreshBootstrap(true)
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
      await refreshBootstrap(true)
      return result.data
    }

    async function refreshScope(projectId: string, scope: string) {
      invalidateSummary(projectId)
      await loadSummary(projectId, scope, true)
    }

    async function ensureSummaryGroupVisible(projectId: string, scope: string, groupId: string) {
      for (let i = 0; i < 20; i++) {
        const data = summaries[summaryKey(projectId, scope)]?.data
        if (!data) return
        if (data.groups.items.some((group) => group.id === groupId)) return
        if (!data.groups.nextCursor) return
        await loadMoreGroups(projectId, scope)
      }
    }

    async function createGroup(projectId: string, scope: DraftScope, name: string) {
      const result = await client().groups.create({ projectId, scope, name })
      if (!result.data) throw new Error("Sidebar group create response is empty")
      await refreshScope(projectId, scope)
      await ensureSummaryGroupVisible(projectId, scope, result.data.id)
      return result.data
    }

    async function renameGroup(projectId: string, groupId: string, scope: DraftScope, name: string) {
      const result = await client().groups.rename({ id: groupId, projectId, scope, name })
      if (!result.data) throw new Error("Sidebar group rename response is empty")
      invalidateGroup(groupId, scope)
      await refreshScope(projectId, scope)
      return result.data
    }

    async function dissolveGroup(projectId: string, groupId: string, scope: DraftScope) {
      const result = await client().groups.dissolve({ id: groupId, projectId, scope })
      if (!result.data) throw new Error("Sidebar group dissolve response is empty")
      invalidateGroup(groupId, scope)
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
      invalidateGroupsForSession(sessionId, scope, groupId ?? undefined)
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
      invalidateGroup(groupId, scope)
      await refreshScope(projectId, scope)
      return result.data
    }

    async function updateSession(
      sessionId: string,
      input: {
        scope: DraftScope
        projectId: string
        pinned?: boolean
        sortOrder?: number
        archived?: boolean
      },
    ) {
      const result = await client().sessions.update({ sessionId, ...input })
      if (!result.data) throw new Error("Sidebar session update response is empty")
      invalidateSummary(input.projectId)
      await loadSummary(input.projectId, input.scope, true)
      return result.data
    }

    async function reorderSessions(input: {
      scope: DraftScope
      projectId: string
      section: "pinned" | "scheduled" | "recent"
      sessionIds: string[]
    }) {
      const result = await client().sessions.reorder(input)
      if (!result.data) throw new Error("Sidebar session reorder response is empty")
      invalidateSummary(input.projectId)
      await loadSummary(input.projectId, input.scope, true)
      return result.data
    }

    async function archivedSessions(input: {
      scope: DraftScope
      projectId: string
      q?: string
      cursor?: string
      limit?: number
    }): Promise<GlobalSidebarProjectsSessionsResponse> {
      const result = await client().projects.sessions({
        scope: input.scope,
        projectId: input.projectId,
        section: "archived",
        q: input.q,
        cursor: input.cursor,
        limit: input.limit ? String(input.limit) : undefined,
      })
      if (!result.data) throw new Error("Sidebar archived sessions response is empty")
      return result.data
    }

    function invalidate(projectId?: string) {
      const summaryKeys = new Set([...Object.keys(summaries), ...summaryPromises.keys()])
      const groupKeys = new Set([...Object.keys(groupSessions), ...groupPromises.keys()])
      const matches = (key: string) => !projectId || key.startsWith(`${projectId}:`)
      for (const key of summaryKeys) {
        if (!matches(key)) continue
        summaryGenerations.set(key, (summaryGenerations.get(key) ?? 0) + 1)
        summaryPromises.delete(key)
        summaryAccess.delete(key)
      }
      for (const key of groupKeys) {
        groupGenerations.set(key, (groupGenerations.get(key) ?? 0) + 1)
        groupPromises.delete(key)
        groupAccess.delete(key)
      }
      if (!projectId) {
        setSummaries(
          produce((draft) => {
            for (const key of Object.keys(draft)) delete draft[key]
          }),
        )
        setGroupSessions(
          produce((draft) => {
            for (const key of Object.keys(draft)) delete draft[key]
          }),
        )
        summaryAccess.clear()
        groupAccess.clear()
        return
      }
      setSummaries(
        produce((draft) => {
          for (const key of Object.keys(draft)) {
            if (key.startsWith(`${projectId}:`)) delete draft[key]
          }
        }),
      )
      setGroupSessions(
        produce((draft) => {
          for (const key of Object.keys(draft)) delete draft[key]
        }),
      )
      groupAccess.clear()
    }

    function invalidateSummary(projectId: string) {
      const keys = new Set([...Object.keys(summaries), ...summaryPromises.keys()])
      for (const key of keys) {
        if (!key.startsWith(`${projectId}:`)) continue
        summaryGenerations.set(key, (summaryGenerations.get(key) ?? 0) + 1)
        summaryPromises.delete(key)
        summaryAccess.delete(key)
      }
      setSummaries(
        produce((draft) => {
          for (const key of Object.keys(draft)) {
            if (key.startsWith(`${projectId}:`)) delete draft[key]
          }
        }),
      )
    }

    function invalidateGroupKey(key: string) {
      groupGenerations.set(key, (groupGenerations.get(key) ?? 0) + 1)
      groupPromises.delete(key)
      groupAccess.delete(key)
      setGroupSessions(
        produce((draft) => {
          delete draft[key]
        }),
      )
    }

    function invalidateGroup(groupId: string, scope: string) {
      invalidateGroupKey(groupKey(groupId, scope))
    }

    function invalidateGroupsForSession(sessionId: string, scope: string, targetGroupId?: string) {
      const target = targetGroupId ? groupKey(targetGroupId, scope) : undefined
      const keys = new Set([...Object.keys(groupSessions), ...groupPromises.keys()])
      for (const key of keys) {
        if (!key.endsWith(`:${scope}`)) continue
        if (key === target || groupSessions[key]?.data?.items.some((item) => item.id === sessionId)) {
          invalidateGroupKey(key)
        }
      }
    }

    async function loadSummary(projectId: string, scope: string, force = false) {
      const key = summaryKey(projectId, scope)
      touch(summaryAccess, key)
      if (!force && summaries[key]?.data && !summaries[key]?.stale) return
      const existing = summaryPromises.get(key)
      if (existing) {
        if (force || summaries[key]?.stale) summaryRefreshQueued.add(key)
        return existing
      }
      const generation = (summaryGenerations.get(key) ?? 0) + 1
      summaryGenerations.set(key, generation)
      setSummaries(key, {
        ...(summaries[key] ?? { loading: false }),
        loading: true,
        loadingMore: false,
        error: undefined,
      })
      const promise = (async () => {
        await acquireSummarySlot()
        try {
          if (summaryGenerations.get(key) !== generation) return
          const result = await client().projects.summary({ projectId, scope })
          if (summaryGenerations.get(key) !== generation) return
          if (!result.data) throw new Error("Sidebar summary response is empty")
          setSummaries(key, { data: result.data, loading: false, error: undefined, stale: false })
          evictSummaries()
        } catch (err) {
          if (summaryGenerations.get(key) !== generation) return
          setSummaries(key, { ...(summaries[key] ?? { loading: false }), loading: false, error: errorText(err) })
        } finally {
          releaseSummarySlot()
        }
      })()
      summaryPromises.set(key, promise)
      await promise.finally(() => {
        if (summaryPromises.get(key) === promise) summaryPromises.delete(key)
        if (summaryRefreshQueued.delete(key)) void loadSummary(projectId, scope, true)
      })
    }

    async function loadMoreGroups(projectId: string, scope: string) {
      const key = summaryKey(projectId, scope)
      touch(summaryAccess, key)
      const entry = summaries[key]
      const cursor = entry?.data?.groups.nextCursor
      if (!entry?.data || !cursor || entry.loadingMore || entry.loading) return
      const generation = summaryGenerations.get(key) ?? 0
      setSummaries(key, { ...entry, loadingMore: true })
      await acquireSummarySlot()
      try {
        if (summaryGenerations.get(key) !== generation) return
        const result = await client().projects.groups({ projectId, scope, cursor, limit: "20" })
        if (summaryGenerations.get(key) !== generation) return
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
        evictSummaries()
      } catch (err) {
        if (summaryGenerations.get(key) !== generation) return
        setSummaries(key, { ...(summaries[key] ?? entry), loadingMore: false, error: errorText(err) })
      } finally {
        releaseSummarySlot()
      }
    }

    async function loadMoreSessions(projectId: string, scope: string, section: Section) {
      const key = summaryKey(projectId, scope)
      touch(summaryAccess, key)
      const entry = summaries[key]
      const page = entry?.data?.[section]
      if (!entry?.data || !page || !page.nextCursor || entry.loadingMore || entry.loading) return
      const generation = summaryGenerations.get(key) ?? 0
      setSummaries(key, { ...entry, loadingMore: true })
      await acquireSummarySlot()
      try {
        if (summaryGenerations.get(key) !== generation) return
        const result = await client().projects.sessions({
          projectId,
          scope,
          section,
          cursor: page.nextCursor,
          limit: "20",
        })
        if (summaryGenerations.get(key) !== generation) return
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
        if (summaryGenerations.get(key) !== generation) return
        setSummaries(key, { ...(summaries[key] ?? entry), loadingMore: false, error: errorText(err) })
      } finally {
        releaseSummarySlot()
      }
    }

    async function loadGroupSessions(groupId: string, scope: string, force = false) {
      const key = groupKey(groupId, scope)
      touch(groupAccess, key)
      if (!force && groupSessions[key]?.data && !groupSessions[key]?.stale) return
      const existing = groupPromises.get(key)
      if (existing) return existing
      const generation = (groupGenerations.get(key) ?? 0) + 1
      groupGenerations.set(key, generation)
      setGroupSessions(key, { ...(groupSessions[key] ?? { loading: false }), loading: true, error: undefined })
      const promise = (async () => {
        await acquireSummarySlot()
        try {
          if (groupGenerations.get(key) !== generation) return
          const result = await client().groups.sessions({ groupId, scope, limit: "5" })
          if (groupGenerations.get(key) !== generation) return
          if (!result.data) throw new Error("Sidebar group sessions response is empty")
          setGroupSessions(key, { data: result.data, loading: false, error: undefined, stale: false })
          evictGroups()
        } catch (err) {
          if (groupGenerations.get(key) !== generation) return
          setGroupSessions(key, {
            ...(groupSessions[key] ?? { loading: false }),
            loading: false,
            error: errorText(err),
          })
        } finally {
          releaseSummarySlot()
        }
      })()
      groupPromises.set(key, promise)
      await promise.finally(() => {
        if (groupPromises.get(key) === promise) groupPromises.delete(key)
      })
    }

    async function loadMoreGroupSessions(groupId: string, scope: string) {
      const key = groupKey(groupId, scope)
      touch(groupAccess, key)
      const entry = groupSessions[key]
      const cursor = entry?.data?.nextCursor
      if (!entry?.data || !cursor || entry.loadingMore) return
      const generation = groupGenerations.get(key) ?? 0
      setGroupSessions(key, { ...entry, loadingMore: true })
      await acquireSummarySlot()
      try {
        if (groupGenerations.get(key) !== generation) return
        const result = await client().groups.sessions({ groupId, scope, cursor, limit: "20" })
        if (groupGenerations.get(key) !== generation) return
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
        evictGroups()
      } catch (err) {
        if (groupGenerations.get(key) !== generation) return
        setGroupSessions(key, { ...(groupSessions[key] ?? entry), loadingMore: false, error: errorText(err) })
      } finally {
        releaseSummarySlot()
      }
    }

    async function locateSession(sessionId: string, scope: string): Promise<GlobalSidebarSessionsLocateResponse | undefined> {
      const service = client() as object
      let pending = locatePromises.get(service)
      if (!pending) {
        pending = new Map()
        locatePromises.set(service, pending)
      }
      const key = `${scope}:${sessionId}`
      const existing = pending.get(key)
      if (existing) return existing
      const promise = (async () => {
        try {
          const result = await client().sessions.locate({ sessionId, scope })
          return result.data
        } catch {
          return undefined
        }
      })()
      pending.set(key, promise)
      try {
        return await promise
      } finally {
        if (pending.get(key) === promise) pending.delete(key)
        if (pending.size === 0) locatePromises.delete(service)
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
      const key = [
        input.scope,
        input.type,
        input.q,
        input.includeArchived ? "1" : "0",
        input.cursor ?? "",
        input.limit ?? "",
      ].join("|")
      const existing = searchPromises.get(key)
      if (existing) return existing
      const promise = (async () => {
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
      })()
      searchPromises.set(key, promise)
      try {
        return await promise
      } finally {
        if (searchPromises.get(key) === promise) searchPromises.delete(key)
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

    function markCachesStale() {
      setSummaries(
        produce((draft) => {
          for (const key of Object.keys(draft)) draft[key].stale = true
        }),
      )
      setGroupSessions(
        produce((draft) => {
          for (const key of Object.keys(draft)) draft[key].stale = true
        }),
      )
    }

    async function reconcile() {
      markCachesStale()
      await refreshBootstrap()
      await refreshActivity()
      const summariesToRefresh = Object.keys(summaries)
        .filter((key) => activeProjects.has(projectIdOfKey(key)))
        .map((key) => {
          const index = key.indexOf(":")
          return { projectId: key.slice(0, index), scope: key.slice(index + 1) }
        })
      for (const target of summariesToRefresh) {
        await loadSummary(target.projectId, target.scope, true)
      }
      const groupsToRefresh = Object.keys(groupSessions)
        .filter((key) => activeGroups.has(projectIdOfKey(key)))
        .map((key) => {
          const index = key.indexOf(":")
          return { groupId: key.slice(0, index), scope: key.slice(index + 1) }
        })
      for (const target of groupsToRefresh) {
        await loadGroupSessions(target.groupId, target.scope, true)
      }
    }

    function scheduleReconcile() {
      if (reconcileTimer) return
      reconcileTimer = setTimeout(() => {
        reconcileTimer = undefined
        void reconcile()
      }, 100)
    }

    function handleEvent(event: { type: string; properties?: unknown }) {
      if (event.type === "server.connected") {
        if (ready()) scheduleReconcile()
        return
      }
      if (
        event.type === "session.status" ||
        event.type === "session.idle" ||
        event.type === "session.created" ||
        event.type === "session.updated" ||
        event.type === "session.deleted" ||
        event.type === "permission.asked" ||
        event.type === "permission.replied" ||
        event.type === "question.asked" ||
        event.type === "question.replied" ||
        event.type === "question.rejected"
      ) {
        if (event.type === "session.created" || event.type === "session.updated" || event.type === "session.deleted") {
          setRecentVersion((value) => value + 1)
        }
        scheduleActivityRefresh()
        return
      }
      if (event.type === "sidebar.project.changed") {
        setRecentVersion((value) => value + 1)
        const properties = (event.properties ?? {}) as { projectId?: string }
        const scopes = new Set(
          Object.keys(summaries)
            .filter((key) => !properties.projectId || key.startsWith(`${properties.projectId}:`))
            .map((key) => key.slice(key.indexOf(":") + 1)),
        )
        scheduleActivityRefresh()
        void refreshBootstrap()
        if (properties.projectId) invalidateSummary(properties.projectId)
        else invalidate()
        for (const scope of scopes) {
          if (properties.projectId) void loadSummary(properties.projectId, scope, true)
        }
        return
      }
      if (event.type === "sidebar.group.changed") {
        setRecentVersion((value) => value + 1)
        const properties = (event.properties ?? {}) as { projectId?: string; scope?: string; groupId?: string }
        if (properties.groupId && properties.scope) invalidateGroup(properties.groupId, properties.scope)
        if (properties.projectId) invalidateSummary(properties.projectId)
        setDraftVersion((value) => value + 1)
        if (properties.projectId && properties.scope) {
          void loadSummary(properties.projectId, properties.scope, true)
        }
        return
      }
      if (event.type === "sidebar.mapping.changed") {
        setRecentVersion((value) => value + 1)
        const properties = (event.properties ?? {}) as {
          projectId?: string
          scope?: string
          sessionId?: string
          groupId?: string
        }
        if (properties.sessionId && properties.scope) {
          invalidateGroupsForSession(properties.sessionId, properties.scope, properties.groupId)
        }
        if (properties.projectId) invalidateSummary(properties.projectId)
        if (properties.projectId && properties.scope) {
          void loadSummary(properties.projectId, properties.scope, true)
        }
        return
      }
      if (event.type === "sidebar.draft.changed") {
        const properties = (event.properties ?? {}) as { projectId?: string; scope?: string }
        if (properties.projectId) invalidateSummary(properties.projectId)
        setDraftVersion((value) => value + 1)
        if (properties.projectId && properties.scope) {
          void loadSummary(properties.projectId, properties.scope, true)
        }
        return
      }
      if (event.type === "sidebar.session.changed") {
        setRecentVersion((value) => value + 1)
        const properties = (event.properties ?? {}) as { projectId?: string; scope?: string; sessionId?: string }
        if (properties.sessionId && properties.scope) {
          invalidateGroupsForSession(properties.sessionId, properties.scope)
        }
        if (properties.projectId) invalidateSummary(properties.projectId)
        if (properties.projectId && properties.scope) {
          void loadSummary(properties.projectId, properties.scope, true)
        }
      }
    }

    function summary(projectId: string, scope: string) {
      const key = summaryKey(projectId, scope)
      touch(summaryAccess, key)
      return summaries[key]
    }

    function cachedGroupSessions(groupId: string, scope: string) {
      const key = groupKey(groupId, scope)
      touch(groupAccess, key)
      return groupSessions[key]
    }

    return {
      bootstrap,
      ready,
      draftVersion,
      recentVersion,
      activity,
      refreshActivity,
      error,
      refreshBootstrap,
      retryMigration,
      importLegacyProjectOrder,
      reconcile,
      setActiveProjects,
      setActiveGroups,
      enabled,
      projectByPath,
      summary,
      loadSummary,
      loadMoreGroups,
      loadMoreSessions,
      groupSessions: cachedGroupSessions,
      loadGroupSessions,
      loadMoreGroupSessions,
      locateSession,
      updateSession,
      reorderSessions,
      archivedSessions,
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
