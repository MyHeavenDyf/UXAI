import type {
  GlobalSidebarBootstrapResponse,
  GlobalSidebarGroupsSessionsResponse,
  GlobalSidebarProjectsSummaryResponse,
  GlobalSidebarSessionsLocateResponse,
  SidebarGroup,
  SidebarSession,
} from "@opencode-ai/sdk/v2/client"
import { createStore, produce } from "solid-js/store"
import { createSignal } from "solid-js"
import type { useGlobalSDK } from "./global-sdk"

type Section = "pinned" | "scheduled" | "recent"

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

export function createGlobalSidebarStore(globalSDK: ReturnType<typeof useGlobalSDK>) {
    const [bootstrap, setBootstrap] = createSignal<GlobalSidebarBootstrapResponse>()
    const [ready, setReady] = createSignal(false)
    const [error, setError] = createSignal<string>()
    const [summaries, setSummaries] = createStore<Record<string, SummaryEntry>>({})
    const [groupSessions, setGroupSessions] = createStore<Record<string, GroupSessionsEntry>>({})
    const summaryPromises = new Map<string, Promise<void>>()
    const groupPromises = new Map<string, Promise<void>>()
    const summaryGenerations = new Map<string, number>()
    let bootstrapGeneration = 0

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
      if (event.type === "sidebar.project.changed") {
        void refreshBootstrap()
        invalidate()
        return
      }
      if (event.type === "sidebar.group.changed" || event.type === "sidebar.mapping.changed") {
        const properties = (event.properties ?? {}) as { projectId?: string; scope?: string }
        invalidate(properties.projectId)
        if (properties.projectId && properties.scope) {
          void loadSummary(properties.projectId, properties.scope, true)
        }
      }
    }

    return {
      bootstrap,
      ready,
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
      invalidate,
      handleEvent,
    }
}
