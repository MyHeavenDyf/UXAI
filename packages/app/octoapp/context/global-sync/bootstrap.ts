import { octoLog, octoLogLazy } from "@/utils/octo-log"
import type {
  Config,
  OpencodeClient,
  Path,
  PermissionRequest,
  Project,
  ProviderAuthResponse,
  ProviderListResponse,
  QuestionRequest,
  Session,
  Todo,
} from "@opencode-ai/sdk/v2/client"
import { showToast } from "@opencode-ai/ui/toast"
import { getFilename } from "@opencode-ai/core/util/path"
import { retry } from "@opencode-ai/core/util/retry"
import { batch } from "solid-js"
import { reconcile, type SetStoreFunction, type Store } from "solid-js/store"
import type { State, VcsCache } from "./types"
import { cmp, normalizeAgentList, normalizeProviderList } from "./utils"
import { formatServerError } from "@/utils/server-errors"
import { QueryClient, queryOptions } from "@tanstack/solid-query"
import { retryPermission } from "../permission-requests"
import { loadMcpQuery } from "../global-sync"

type GlobalStore = {
  ready: boolean
  path: Path
  project: Project[]
  session_todo: {
    [sessionID: string]: Todo[]
  }
  provider: ProviderListResponse
  provider_auth: ProviderAuthResponse
  config: Config
  reload: undefined | "pending" | "complete"
}

function waitForPaint() {
  return new Promise<void>((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      resolve()
    }
    const timer = setTimeout(finish, 50)
    if (typeof requestAnimationFrame !== "function") return
    requestAnimationFrame(() => {
      setTimeout(() => {
        clearTimeout(timer)
        finish()
      }, 0)
    })
  })
}

function errors(list: PromiseSettledResult<unknown>[]) {
  return list.filter((item): item is PromiseRejectedResult => item.status === "rejected").map((item) => item.reason)
}

const providerRev = new Map<string, number>()

export function isBootstrapRecent(input: { booting: boolean; bootedAt: number; now?: number }) {
  return input.booting || input.bootedAt === 0 || (input.now ?? Date.now()) - input.bootedAt < 1500
}

export function mergeSessionStatusSnapshot(input: {
  before: Record<string, string | undefined>
  current: State["session_status"]
  incoming: State["session_status"]
  /**
   * 信任服务端快照覆盖本地 busy:SSE 重连后触发(server.connected)。
   * 断连窗口内的事件不会重放,本地 busy 可能早已过期(会话实际已结束),
   * 此时服务端快照是权威;只有请求在途期间被事件更新过的条目(changed)才保留本地。
   * 常规 bootstrap 不传:保守保留 busy,防止比快照新的 start 事件被旧快照覆盖。
   */
  trustIncoming?: boolean
}) {
  return Object.entries(input.current).reduce<State["session_status"]>(
    (result, [sessionID, status]) => {
      const incoming = input.incoming[sessionID]
      const changed = JSON.stringify(status) !== input.before[sessionID]
      if (input.trustIncoming) {
        if (!changed) return result
      } else if (!changed && (status.type !== "busy" || incoming?.type === "busy")) return result
      result[sessionID] = status
      return result
    },
    { ...input.incoming },
  )
}

export function clearProviderRev(directory: string) {
  providerRev.delete(directory)
}

function runAll(list: Array<() => Promise<unknown>>) {
  return Promise.allSettled(list.map((item) => item()))
}

function showErrors(input: {
  errors: unknown[]
  title: string
  translate: (key: string, vars?: Record<string, string | number>) => string
  formatMoreCount: (count: number) => string
}) {
  if (input.errors.length === 0) return
  const message = formatServerError(input.errors[0], input.translate)
  const more = input.errors.length > 1 ? input.formatMoreCount(input.errors.length - 1) : ""
  showToast({
    variant: "error",
    title: input.title,
    description: message + more,
  })
}

// 配置族查询的缓存窗口:1s 等于没有——切目录/会话页重挂载/SSE 快速重连的
// bootstrap 会整批重拉(86KB/20KB 级响应)。提到 60s 依赖三条失效路径兜底:
// provider.updated 事件、updateConfig onSuccess(见 global-sync.tsx)、
// resumed=false / global.disposed 全量补拉入队前的显式失效(服务端可能已
// 重启换配置,不能把旧缓存当补拉结果发回去)。
const QUERY_STALE_TIME_MS = 60_000

export const loadGlobalConfigQuery = (sdk: OpencodeClient) =>
  queryOptions({
    queryKey: ["config"],
    staleTime: QUERY_STALE_TIME_MS,
    queryFn: () => retry(() => sdk.global.config.get().then((x) => x.data!)),
  })

export const loadProjectsQuery = (sdk: OpencodeClient) =>
  queryOptions({
    queryKey: ["project"],
    queryFn: () =>
      retry(() =>
        sdk.project.list().then((x) => {
          return (x.data ?? [])
            .filter((p) => !!p?.id)
            .filter((p) => !!p.worktree && !p.worktree.includes("opencode-test"))
            .slice()
            .sort((a, b) => cmp(a.id, b.id))
        }),
      ),
  })

export async function bootstrapGlobal(input: {
  globalSDK: OpencodeClient
  requestFailedTitle: string
  translate: (key: string, vars?: Record<string, string | number>) => string
  formatMoreCount: (count: number) => string
  setGlobalStore: SetStoreFunction<GlobalStore>
  queryClient: QueryClient
}) {
  const slow = [
    () => input.queryClient.fetchQuery(loadGlobalConfigQuery(input.globalSDK)),
    () => input.queryClient.fetchQuery(loadProvidersQuery(null, input.globalSDK)),
    () => input.queryClient.fetchQuery(loadPathQuery(null, input.globalSDK)),
    () =>
      input.queryClient
        .fetchQuery(loadProjectsQuery(input.globalSDK))
        .then((data) => input.setGlobalStore("project", data)),
  ]
  await runAll(slow)
  // showErrors({
  //   errors: errors(),
  //   title: input.requestFailedTitle,
  //   translate: input.translate,
  //   formatMoreCount: input.formatMoreCount,
  // })
}

function groupBySession<T extends { id: string; sessionID: string }>(input: T[]) {
  return input.reduce<Record<string, T[]>>((acc, item) => {
    if (!item?.id || !item.sessionID) return acc
    const list = acc[item.sessionID]
    if (list) list.push(item)
    if (!list) acc[item.sessionID] = [item]
    return acc
  }, {})
}

function projectID(directory: string, projects: Project[]) {
  return projects.find((project) => project.worktree === directory || project.sandboxes?.includes(directory))?.id
}

export function mergeSession(setStore: SetStoreFunction<State>, session: Session) {
  setStore("session", (list) => {
    const next = list.slice()
    const idx = next.findIndex((item) => item.id >= session.id)
    if (idx === -1) return [...next, session]
    if (next[idx]?.id === session.id) {
      next[idx] = session
      return next
    }
    next.splice(idx, 0, session)
    return next
  })
}

function warmSessions(input: {
  ids: string[]
  store: Store<State>
  setStore: SetStoreFunction<State>
  load: (sessionID: string) => Promise<Session | undefined>
}) {
  const known = new Set(input.store.session.map((item) => item.id))
  const ids = [...new Set(input.ids)].filter((id) => !!id && !known.has(id))
  if (ids.length === 0) return Promise.resolve()
  return Promise.all(
    ids.map(async (sessionID) => {
      const session = await input.load(sessionID)
      if (session?.id !== sessionID || input.store.deleted?.[sessionID]) return
      if (input.store.session.some((item) => item.id === sessionID)) return
      mergeSession(input.setStore, session)
    }),
  ).then(() => undefined)
}

export const loadProvidersQuery = (directory: string | null, sdk: OpencodeClient) =>
  queryOptions({
    queryKey: [directory, "providers"],
    staleTime: QUERY_STALE_TIME_MS,
    queryFn: async () => {
      octoLog("[octo:query] provider.list start", { directory, t: Date.now() })
      const x = await retry(() => sdk.provider.list())
      octoLogLazy(() => ["[octo:query] provider.list result", {
        directory,
        connected: x.data?.connected,
        all_ids: x.data?.all.map((p) => p.id),
        opencode: x.data?.all.find((p) => p.id === "opencode"),
        bpit: x.data?.all.find((p) => p.id === "bpit"),
        t: Date.now(),
      }])
      return normalizeProviderList(x.data!)
    },
  })

export const loadAgentsQuery = (directory: string | null, sdk: OpencodeClient) =>
  queryOptions({
    queryKey: [directory, "agents"],
    queryFn: () => retry(() => sdk.app.agents().then((x) => normalizeAgentList(x.data))),
  })

export const loadPathQuery = (directory: string | null, sdk: OpencodeClient) =>
  queryOptions<Path>({
    queryKey: [directory, "path"],
    staleTime: QUERY_STALE_TIME_MS,
    queryFn: () => retry(() => sdk.path.get().then((x) => x.data!)),
  })

// 此前 per-directory config 是裸 SDK 调用,绕过 react-query,没有 in-flight 去重:
// 每次 bootstrapDirectory(= 每次 SSE 重连 / queue drain)都对每个 directory 重发一次。
// staleTime 60s + 失效路径(见上方 QUERY_STALE_TIME_MS 注释)。
export const loadInstanceConfigQuery = (directory: string | null, sdk: OpencodeClient) =>
  queryOptions<Config>({
    queryKey: [directory, "instance-config"],
    staleTime: QUERY_STALE_TIME_MS,
    queryFn: () => retry(() => sdk.config.get().then((x) => x.data!)),
  })

export async function bootstrapDirectory(input: {
  fetchSessionMeta: (directory: string, sessionID: string) => Promise<Session | undefined>
  directory: string
  sdk: OpencodeClient
  store: Store<State>
  setStore: SetStoreFunction<State>
  vcsCache: VcsCache
  loadSessions: (directory: string) => Promise<void> | void
  translate: (key: string, vars?: Record<string, string | number>) => string
  global: {
    config: Config
    path: Path
    project: Project[]
    provider: ProviderListResponse
  }
  queryClient: QueryClient
  /** SSE 重连后的补拉:session_status 信任服务端快照,清掉断连期间过期的本地 busy */
  trustStatusSnapshot?: boolean
  /**
   * REST 补拉到的 pending 权限询问就位(warmSessions 完成、store 已写入)后回调。
   * 断连期间丢失的 permission.asked 事件只能靠补拉恢复,auto-accept 通道
   * 需要在这里补发应答(SSE 事件监听器只覆盖实时路径)。
   */
  onPermissionsLoaded?: (directory: string, permissions: PermissionRequest[]) => void
}) {
  const loading = input.store.status !== "complete"
  const load = (id: string) => input.fetchSessionMeta(input.directory, id)
  const seededProject = projectID(input.directory, input.global.project)
  const seededPath = input.global.path.directory === input.directory ? input.global.path : undefined
  if (seededProject) input.setStore("project", seededProject)
  if (seededPath) input.setStore("path", seededPath)
  if (Object.keys(input.store.config).length === 0 && Object.keys(input.global.config).length > 0) {
    input.setStore("config", reconcile(input.global.config, { merge: false }))
  }
  if (loading) input.setStore("status", "partial")

  const rev = (providerRev.get(input.directory) ?? 0) + 1
  providerRev.set(input.directory, rev)
  const sessionStatusBefore = Object.fromEntries(
    Object.entries(input.store.session_status).map(([sessionID, status]) => [sessionID, JSON.stringify(status)]),
  )
  const slow = [
    () => Promise.resolve(input.loadSessions(input.directory)),
    () =>
      input.queryClient
        .ensureQueryData(loadAgentsQuery(input.directory, input.sdk))
        .then((data) => input.setStore("agent", data)),
    () =>
      input.queryClient
        // 不用 ensureQueryData：它在缓存有数据时直接返回，即使已 stale。
        // fetchQuery 尊重 staleTime，配合配置更新时的显式 invalidate，保证重新
        // bootstrap 能拿到最新配置。
        .fetchQuery(loadInstanceConfigQuery(input.directory, input.sdk))
        .then((data) => {
          const activate = data.permission === "allow" &&
            (input.store.configStatus !== "ready" || input.store.config.permission !== "allow")
          batch(() => {
            input.setStore("config", reconcile(data, { merge: false }))
            input.setStore("configStatus", "ready")
            if (!activate) return
            const cached = Object.values(input.store.permission).flat()
            if (cached.length) input.onPermissionsLoaded?.(input.directory, cached)
          })
        })
        .catch((error) => {
          input.setStore("configStatus", "failed")
          throw error
        }),
    () =>
      retry(() =>
        input.sdk.session.status().then((x) =>
          input.setStore(
            "session_status",
            reconcile(
              mergeSessionStatusSnapshot({
                before: sessionStatusBefore,
                current: input.store.session_status,
                incoming: x.data!,
                trustIncoming: input.trustStatusSnapshot,
              }),
              { merge: false },
            ),
          ),
        ),
      ),
    !seededProject &&
      (() => retry(() => input.sdk.project.current()).then((x) => input.setStore("project", x.data!.id))),
    !seededPath &&
      (() =>
        input.queryClient.ensureQueryData(loadPathQuery(input.directory, input.sdk)).then((data) => {
          const next = projectID(data.directory ?? input.directory, input.global.project)
          if (next) input.setStore("project", next)
        })),
    () =>
      retry(() =>
        input.sdk.vcs.get().then((x) => {
          const next = x.data ?? input.store.vcs
          input.setStore("vcs", next)
          if (next) input.vcsCache.setStore("value", next)
        }),
      ),
    () => retry(() => input.sdk.command.list().then((x) => input.setStore("command", x.data ?? []))),
    async () => {
      const cached = () => Object.values(input.store.permission).flat()
      const before = new Set(cached().map((item) => item.id))
      const pending = await retryPermission(async () => {
        const result = await input.sdk.permission.list(undefined, {
          throwOnError: false,
          signal: AbortSignal.timeout(15000),
        })
        if (result?.error != null || !Array.isArray(result?.data) || result.response?.status >= 400) throw result
        if (result.data.some((item) => !item?.id || !item.sessionID)) throw new Error("Invalid permission list")
        return result.data
      }).catch(() => {
        input.onPermissionsLoaded?.(input.directory, cached())
      })
      if (!pending) return
      const valid = pending.filter((item) => !input.store.deleted?.[item.sessionID])
      await warmSessions({
        ids: valid.map((item) => item.sessionID),
        load,
        store: input.store,
        setStore: input.setStore,
      }).catch(() => console.warn("Could not load all pending permission sessions"))
      // Preserve SSE asks added during the fetch and skip requests removed during it.
      const current = cached()
      const ids = new Set(current.map((item) => item.id))
      const incoming = new Map(
        valid
          .filter((item) => !input.store.deleted?.[item.sessionID] && (!before.has(item.id) || ids.has(item.id)))
          .map((item) => [item.id, item]),
      )
      for (const item of current) {
        if (!before.has(item.id)) incoming.set(item.id, item)
      }
      const permissions = [...incoming.values()]
      const grouped = groupBySession(permissions)
      batch(() => {
        for (const sessionID of new Set([...Object.keys(input.store.permission), ...Object.keys(grouped)])) {
          const items = (grouped[sessionID] ?? []).sort((a, b) => cmp(a.id, b.id))
          input.setStore("permission", sessionID, reconcile(items, { key: "id" }))
        }
        input.onPermissionsLoaded?.(input.directory, permissions)
      })
    },
    () =>
      retry(() =>
        input.sdk.question.list().then((x) => {
          const ids = (x.data ?? []).map((question) => question?.sessionID).filter((id): id is string => !!id)
          const grouped = groupBySession((x.data ?? []).filter((q): q is QuestionRequest => !!q?.id && !!q.sessionID))
          return warmSessions({ ids, store: input.store, setStore: input.setStore, load }).then(() =>
            batch(() => {
              for (const sessionID of Object.keys(input.store.question)) {
                if (grouped[sessionID]) continue
                input.setStore("question", sessionID, [])
              }
              for (const [sessionID, questions] of Object.entries(grouped)) {
                input.setStore(
                  "question",
                  sessionID,
                  reconcile(
                    questions.filter((q) => !!q?.id).sort((a, b) => cmp(a.id, b.id)),
                    { key: "id" },
                  ),
                )
              }
            }),
          )
        }),
      ),
    () => input.queryClient.fetchQuery(loadMcpQuery(input.directory, input.sdk)),
    () =>
      input.queryClient.fetchQuery(loadProvidersQuery(input.directory, input.sdk)).catch((err) => {
        const project = getFilename(input.directory)
        showToast({
          variant: "error",
          title: input.translate("toast.project.reloadFailed.title", { project }),
          description: formatServerError(err, input.translate),
        })
      }),
  ].filter(Boolean) as (() => Promise<any>)[]

  await waitForPaint()
  const slowErrs = errors(await runAll(slow))
  if (slowErrs.length > 0) {
    console.error("Failed to finish bootstrap instance", slowErrs[0])
    const project = getFilename(input.directory)
    showToast({
      variant: "error",
      title: input.translate("toast.project.reloadFailed.title", { project }),
      description: formatServerError(slowErrs[0], input.translate),
    })
  }

  if (loading && slowErrs.length === 0) input.setStore("status", "complete")
}
