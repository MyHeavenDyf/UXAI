import { createInflightCache } from "@/utils/inflight-cache"
import { retry } from "@opencode-ai/core/util/retry"
import type {
  Config,
  OpencodeClient,
  Path,
  PermissionRequest,
  Project,
  ProviderAuthResponse,
  ProviderListResponse,
  Session,
  Todo,
} from "@opencode-ai/sdk/v2/client"
import { showToast } from "@opencode-ai/ui/toast"
import { getFilename } from "@opencode-ai/core/util/path"
import { batch, createContext, getOwner, onCleanup, onMount, type ParentProps, untrack, useContext } from "solid-js"
import { createStore, produce, reconcile } from "solid-js/store"
import { useLanguage } from "@/context/language"
import type { InitError } from "../pages/error"
import { useGlobalSDK } from "./global-sdk"
import {
  bootstrapDirectory,
  bootstrapGlobal,
  clearProviderRev,
  isBootstrapRecent,
  loadGlobalConfigQuery,
  loadPathQuery,
  loadProvidersQuery,
} from "./global-sync/bootstrap"
import { createChildStoreManager } from "./global-sync/child-store"
import { abortActiveSessionRequests } from "./global-sync/abort-active-sessions"
import { activeSessions } from "./global-sync/active-sessions"
import { applyDirectoryEvent, applyGlobalEvent, cleanupDroppedSessionCaches } from "./global-sync/event-reducer"
import { clearSessionPrefetchDirectory } from "./global-sync/session-prefetch"
import { estimateRootSessionTotal, loadRootSessionsWithFallback, mergeLoadedSessions } from "./global-sync/session-load"
import { trimSessions } from "./global-sync/session-trim"
import type { ProjectMeta } from "./global-sync/types"
import { SESSION_RECENT_LIMIT } from "./global-sync/types"
import { formatServerError } from "@/utils/server-errors"
import { getAuthGeneration } from "@/utils/auth-generation"
import { queryOptions, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/solid-query"
import { createRefreshQueue, type RefreshQueueOpts } from "./global-sync/queue"
import type { RefreshControl } from "./global-sync/queue"
import { directoryKey, directoryTargets, replaceProviderList } from "./global-sync/utils"
import { createPerfLogger, disposePerfLogger, newPerfTraceId, PERF_PREFIX, PERF_TRACE_HEADER, type PerfLogger } from "@/utils/perf-log"

// 整体卸载后返回的空 logger：不创建调度器、不入队、不抛错。
const NOOP_PERF_LOGGER: PerfLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
}

function safeRoutingPatchFields(config: Config) {
  const keys = Object.keys(config)
  if (keys.length !== 1 || keys[0] !== "modelRouting") return undefined
  const routing = config.modelRouting
  if (!routing || typeof routing !== "object") return undefined
  const fields = Object.keys(routing)
  if (!fields.length || fields.some((field) => field !== "failoverEnabled" && field !== "idleTimeoutMs")) return undefined
  return fields.map((field) => `modelRouting.${field}`)
}

// jk-j60099994-replace-with-60062650-global-sync-2-start
// jk-j60099994-replace-with-60062650-global-sync-2-end

type GlobalStore = {
  ready: boolean
  error?: InitError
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

export const loadSessionsQueryKey = (directory: string) => [directory, "loadSessions"] as const

export const mcpQueryKey = (directory: string) => [directory, "mcp"] as const

export const loadMcpQuery = (directory: string, sdk: OpencodeClient) =>
  queryOptions({
    queryKey: mcpQueryKey(directory),
    staleTime: 1000,
    queryFn: () => sdk.mcp.status().then((r) => r.data ?? {}),
  })

export const lspQueryKey = (directory: string) => [directory, "lsp"] as const

export const loadLspQuery = (directory: string, sdk: OpencodeClient) =>
  queryOptions({
    queryKey: lspQueryKey(directory),
    staleTime: 1000,
    queryFn: () => sdk.lsp.status().then((r) => r.data ?? []),
  })

function createGlobalSync() {
  const globalSDK = useGlobalSDK()
  const language = useLanguage()
  const owner = getOwner()
  if (!owner) throw new Error("GlobalSync must be created within owner")

  // jk-j60099994-replace-with-60062650-global-sync-3-start
  // jk-j60099994-replace-with-60062650-global-sync-3-end
  const sdkCache = new Map<string, OpencodeClient>()
  // 与 sdkCache 同生命周期：logger 必须随缓存条目一起释放，否则旧目录的 logger
  // 会继续持有调度器引用，dispose 后仍可能重新入队。
  const perfCache = new Map<string, PerfLogger>()
  // 整体卸载标记：卸载后不再创建 / 缓存 client 与 logger，防止异步回调把已释放的资源重建。
  let disposed = false
  const booting = new Map<string, Promise<void>>()
  const sessionLoads = new Map<string, Promise<void>>()
  const sessionMeta = new Map<string, { limit: number }>()
  const permissionSyncListeners = new Set<(directory: string, permissions: PermissionRequest[]) => void>()
  // 当前活跃目录:其 bootstrap 必须先于后台补拉执行。
  // 用普通变量而非 createSignal:该值只在调度时读取,不需要响应式;同时避免与
  // 打包流水线注入的 import(该文件含 jk- 注入标记块)产生重复声明。
  let activeDirectory: string | undefined
  const setActiveDirectory = (directory?: string) => {
    activeDirectory = directory
  }

  const [configQuery, providerQuery, pathQuery] = useQueries(() => ({
    queries: [
      loadGlobalConfigQuery(globalSDK.client),
      loadProvidersQuery(null, globalSDK.client),
      loadPathQuery(null, globalSDK.client),
    ],
  }))

  const [globalStore, setGlobalStore] = createStore<GlobalStore>({
    get ready() {
      return bootstrap.isPending
    },
    project: [],
    session_todo: {},
    provider_auth: {},
    get path() {
      const EMPTY = { state: "", config: "", worktree: "", directory: "", home: "" }
      if (pathQuery.isLoading) return EMPTY
      return pathQuery.data ?? EMPTY
    },
    get provider() {
      const EMPTY = { all: [], connected: [], default: {} }
      if (providerQuery.isLoading) return EMPTY
      return providerQuery.data ?? EMPTY
    },
    get config() {
      if (configQuery.isLoading) return {}
      return configQuery.data ?? {}
    },
    get reload() {
      return updateConfigMutation.isPending ? "pending" : undefined
    },
  })
  const queryClient = useQueryClient()

  let bootedAt = 0
  let bootingRoot = false
  let eventFrame: number | undefined
  let eventTimer: ReturnType<typeof setTimeout> | undefined

  onCleanup(() => {
    if (eventFrame !== undefined) cancelAnimationFrame(eventFrame)
    if (eventTimer !== undefined) clearTimeout(eventTimer)
  })

  const setProjects = (next: Project[] | ((draft: Project[]) => Project[])) => {
    setGlobalStore("project", next)
  }

  const setBootStore = ((...input: unknown[]) => {
    if (input[0] === "project" && Array.isArray(input[1])) {
      setProjects(input[1] as Project[])
      return input[1]
    }
    return (setGlobalStore as (...args: unknown[]) => unknown)(...input)
  }) as typeof setGlobalStore

  const bootstrap = useQuery(() => ({
    queryKey: ["bootstrap"],
    queryFn: async () => {
      bootingRoot = true
      try {
        await bootstrapGlobal({
          globalSDK: globalSDK.client,
          requestFailedTitle: language.t("common.requestFailed"),
          translate: language.t,
          formatMoreCount: (count) => language.t("common.moreCountSuffix", { count }),
          setGlobalStore: setBootStore,
          queryClient,
        })
        bootedAt = Date.now()
        return bootedAt
      } finally {
        bootingRoot = false
      }
    },
  }))

  const set = ((...input: unknown[]) => {
    if (input[0] === "project" && (Array.isArray(input[1]) || typeof input[1] === "function")) {
      setProjects(input[1] as Project[] | ((draft: Project[]) => Project[]))
      return input[1]
    }
    return (setGlobalStore as (...args: unknown[]) => unknown)(...input)
  }) as typeof setGlobalStore

  const setSessionTodo = (sessionID: string, todos: Todo[] | undefined) => {
    if (!sessionID) return
    if (!todos) {
      setGlobalStore(
        "session_todo",
        produce((draft) => {
          delete draft[sessionID]
        }),
      )
      return
    }
    setGlobalStore("session_todo", sessionID, reconcile(todos, { key: "id" }))
  }

  const paused = () => untrack(() => globalStore.reload) !== undefined

  const isActive = (directory: string) => {
    if (!activeDirectory) return false
    return directoryKey(activeDirectory) === directoryKey(directory)
  }

  const queue = createRefreshQueue({
    paused,
    key: directoryKey,
    bootstrap: () => queryClient.fetchQuery({ queryKey: ["bootstrap"] }),
    bootstrapInstance,
    log: (event, fields) => {
      if (import.meta.env?.DEV) console.debug("[octo:queue]", event, fields)
    },
  })

  const sdkFor = (directory: string) => {
    const key = directoryKey(directory)
    const cached = sdkCache.get(key)
    if (cached) return cached
    const sdk = globalSDK.createClient({
      directory,
      throwOnError: true,
    })
    // 整体卸载后不再写缓存：迟到的异步回调即使再取 client，也不会把已清理的缓存重建起来。
    if (!disposed) sdkCache.set(key, sdk)
    return sdk
  }

  // Share only the network request. Each caller still checks its own cache before applying it.
  const metadata = createInflightCache<string, Session, { directory: string; sessionID: string }>({
    load: async (_, input) => {
      const sdk = sdkFor(input.directory)
      const result = await retry(() =>
        sdk.session.get({ sessionID: input.sessionID }, { signal: AbortSignal.timeout(15000) }),
      )
      return result.data?.id === input.sessionID ? result.data : undefined
    },
  })
  const fetchSessionMeta = (directory: string, sessionID: string) =>
    metadata.get(`${directoryKey(directory)}\n${sessionID}`, { directory, sessionID })

  const perfFor = (directory: string) => {
    // 整体卸载后一律返回空 logger：异步回调不得重新创建 PerfLogger / Scheduler。
    if (disposed) return NOOP_PERF_LOGGER
    const key = directoryKey(directory)
    const cached = perfCache.get(key)
    if (cached) return cached
    const logger = createPerfLogger(sdkFor(directory), { directory, identity: globalSDK.logIdentity })
    perfCache.set(key, logger)
    return logger
  }

  const children = createChildStoreManager({
    owner,
    isBooting: (directory) => booting.has(directory),
    isLoadingSessions: (directory) => sessionLoads.has(directory),
    onBootstrap: (directory) => {
      // 收敛队列外入口:child()/peek() 触发的目录级 bootstrap 不再直接执行。
      // 活跃目录不排队——首条消息不能排在后台补拉之后;并发由「同一时刻只有一个
      // 活跃目录」约束。其它目录(侧边栏会话行、权限/通知等被动触发)全部入队。
      if (isActive(directory)) {
        // 清掉排队项,避免直连一次、队列轮到时又执行一次。
        queue.clear(directory)
        void bootstrapInstance(directory)
        return
      }
      queue.push(directory)
    },
    onDispose: (directory) => {
      const key = directoryKey(directory)
      queue.clear(key)
      sessionMeta.delete(key)
      const logger = perfCache.get(key)
      if (logger) disposePerfLogger(logger)
      perfCache.delete(key)
      sdkCache.delete(key)
      clearProviderRev(key)
      clearSessionPrefetchDirectory(key)
    },
    translate: language.t,
    getSdk: sdkFor,
    global: {
      provider: globalStore.provider,
    },
  })

  const abortActiveSessions = (taskGeneration: number, fenceGeneration: number) =>
    abortActiveSessionRequests({
      directories: Object.keys(children.children),
      activeDirectory,
      storeFor: (directory) => children.children[directory]?.[0],
      sdkFor: (directory) => sdkFor(directory),
      authGeneration: taskGeneration,
      isCurrent: () => getAuthGeneration() === fenceGeneration,
    })

  const onAuthTransition = (event: Event) => {
    const detail = (event as CustomEvent<{ type?: string; generation?: number; previousGeneration?: number }>).detail
    if (detail?.type !== "sign-out" && detail?.type !== "account-switch") return
    const fenceGeneration = detail.generation ?? getAuthGeneration()
    // Tasks belonged to the login session that ended; cancellation is scoped to that generation.
    const taskGeneration = detail.previousGeneration ?? fenceGeneration
    void abortActiveSessions(taskGeneration, fenceGeneration).then((result) => {
      // A newer login already owns the session; never surface stale cleanup results.
      if (getAuthGeneration() !== fenceGeneration) return
      const label = detail.type === "account-switch" ? "已切换账号" : "已退出登录"
      if (result.succeeded > 0 && result.failed === 0 && result.unknown === 0) {
        showToast({ title: `${label}，本次生成已停止` })
        return
      }
      if (result.failed > 0 || result.unknown > 0) {
        showToast({ title: `${label}，部分生成未能确认停止` })
        return
      }
      if (result.skipped > 0) {
        showToast({ title: `${label}，未发现需要停止的生成` })
      }
    })
  }
  window.addEventListener("octo:auth-transition", onAuthTransition)
  onCleanup(() => window.removeEventListener("octo:auth-transition", onAuthTransition))

  async function loadSessions(directory: string) {
    const key = directoryKey(directory)
    const pending = sessionLoads.get(key)
    if (pending) return pending

    children.pin(key)
    const [store, setStore] = children.child(directory, { bootstrap: false })
    const meta = sessionMeta.get(key)
    if (meta && meta.limit >= store.limit) {
      const next = trimSessions(store.session, {
        limit: store.limit,
        permission: store.permission,
        active: activeSessions(directory),
      })
      if (next.length !== store.session.length) {
        setStore("session", reconcile(next, { key: "id" }))
        cleanupDroppedSessionCaches(store, setStore, next, setSessionTodo)
      }
      children.unpin(key)
      return
    }

    const limit = Math.max(store.limit + SESSION_RECENT_LIMIT, SESSION_RECENT_LIMIT)
    const promise = queryClient
      .fetchQuery({
        queryKey: loadSessionsQueryKey(key),
        queryFn: () => {
          const client = sdkFor(directory)
          const perf = perfFor(directory)
          const traceId = newPerfTraceId()
          const startedAt = performance.now()
          return loadRootSessionsWithFallback({
            directory,
            limit,
            list: (query) => client.session.list(query, { headers: { [PERF_TRACE_HEADER]: traceId } }),
          })
            .then((x) => {
              const totalMs = Math.round((performance.now() - startedAt) * 10) / 10
              perf.info(PERF_PREFIX.session, "request.complete", {
                traceId,
                directory,
                limit,
                trigger: "session-list",
                totalDurationMs: totalMs,
                resultCount: (x.data ?? []).length,
                limited: x.limited,
              })
              if (totalMs > 500) perf.warn(PERF_PREFIX.slow, "session.request", { traceId, totalMs })
              return x
            })
            .then((x) => {
              const nonArchived = (x.data ?? [])
                .filter((s) => !!s?.id)
                .filter((s) => !s.time?.archived)
                .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
              const limit = store.limit
              const active = activeSessions(directory)
              const merged = mergeLoadedSessions({
                loaded: nonArchived,
                current: store.session,
                active,
                count: (x.data ?? []).length,
                limit: x.limit,
                limited: x.limited,
              })
              const sessions = trimSessions(merged, { limit, permission: store.permission, active })
              batch(() => {
                setStore(
                  "sessionTotal",
                  estimateRootSessionTotal({
                    count: nonArchived.length,
                    limit: x.limit,
                    limited: x.limited,
                  }),
                )
                setStore("session", reconcile(sessions, { key: "id" }))
                cleanupDroppedSessionCaches(store, setStore, sessions, setSessionTodo)
              })
              sessionMeta.set(key, { limit })
            })
            .catch((err) => {
              console.error("Failed to load sessions", err)
              const project = getFilename(directory)
              showToast({
                variant: "error",
                title: language.t("toast.session.listFailed.title", { project }),
                description: formatServerError(err, language.t),
              })
            })
            .then(() => null)
        },
      })
      .then(() => {})

    sessionLoads.set(key, promise)
    void promise.finally(() => {
      sessionLoads.delete(key)
      children.unpin(key)
    })
    return promise
  }

  async function bootstrapInstance(directory: string, opts?: RefreshQueueOpts, control?: RefreshControl) {
    const key = directoryKey(directory)
    if (!key) return
    const pending = booting.get(key)
    if (pending) return pending

    children.pin(key)
    const promise = Promise.resolve().then(async () => {
      // 目录已被移除/队列已 dispose:不要用 ensureChild 把已销毁的 store 复活。
      if (control?.cancelled()) return
      const child = children.ensureChild(directory)
      const cache = children.vcsCache.get(key)
      if (!cache) return
      const sdk = sdkFor(directory)
      await bootstrapDirectory({
        directory,
        global: {
          config: globalStore.config,
          path: globalStore.path,
          project: globalStore.project,
          provider: globalStore.provider,
        },
        sdk,
        store: child[0],
        setStore: child[1],
        vcsCache: cache,
        fetchSessionMeta,
        loadSessions,
        translate: language.t,
        queryClient,
        trustStatusSnapshot: opts?.trustStatusSnapshot,
        onPermissionsLoaded: (directory, permissions) => {
          for (const listener of permissionSyncListeners) {
            try {
              listener(directory, permissions)
            } catch (err) {
              console.error("permission sync listener failed", err)
            }
          }
        },
      })
    })

    booting.set(key, promise)
    void promise.finally(() => {
      booting.delete(key)
      children.unpin(key)
    })
    return promise
  }

  const unsub = globalSDK.event.listen((e) => {
    const directory = e.name
    const key = directoryKey(directory)
    const event = e.details
    const recent = isBootstrapRecent({ booting: bootingRoot, bootedAt })

    const eventType: string = event.type
    if (eventType === "provider.updated") {
      void queryClient.invalidateQueries({ predicate: (query) => query.queryKey[1] === "providers" })
      return
    }

    // jk-j60099994-replace-with-60062650-global-sync-1-start
    // jk-j60099994-replace-with-60062650-global-sync-1-end

    if (directory === "global") {
      applyGlobalEvent({
        event,
        project: globalStore.project,
        refresh: () => {
          if (recent) return
          bootstrap.refetch()
        },
        setGlobalProject: setProjects,
      })
      if (event.type === "server.connected" || event.type === "global.disposed") {
        if (recent) return
        // server.connected 且服务端标记 resumed=true 时，断连窗口内的事件已由
        // Last-Event-ID 增量补发，无需全量 bootstrap（此前每次重连 = N directory ×
        // 13 请求 + 全局 4 + 每会话强制重拉，本次日志在发消息后第 47 秒触发了一次）。
        // resumed=false（首次连接 / 服务端重启 / 缓冲已轮转）才回退到全量补拉。
        const properties = (event as { properties?: { resumed?: unknown } }).properties
        const resumed = event.type === "server.connected" && properties?.resumed === true
        if (resumed) return
        // 全量补拉 = 服务端可能已重启/换配置(配置族查询 staleTime 已提到 60s),
        // 入队前先失效,保证「补拉」真的拉而不是把旧缓存原样发回去。
        void queryClient.invalidateQueries({ queryKey: ["config"] })
        void queryClient.invalidateQueries({
          predicate: (query) =>
            query.queryKey[1] === "providers" ||
            query.queryKey[1] === "path" ||
            query.queryKey[1] === "instance-config",
        })
        // 补拉时信任服务端快照,清掉已实际结束但本地仍 busy 的会话
        // (否则「生成中」永久卡死,只能手动刷新)。
        const opts: RefreshQueueOpts | undefined =
          event.type === "server.connected" ? { trustStatusSnapshot: true } : undefined
        for (const directory of Object.keys(children.children)) {
          queue.push(directory, opts, isActive(directory) ? "high" : "normal")
        }
      }
      return
    }

    // One physical workspace can be opened under two spellings: the raw SDK path
    // (`/var/...`, sent by the client) and the server-resolved real path
    // (`/private/var/...`, used on events). Both produce a child store, so the
    // page read one while events were written into the other. Fan the event out
    // to every child that represents the event directory.
    const targets = directoryTargets(children.children, directory, (candidate) => candidate[0].path?.directory)
    if (targets.length === 0) return
    for (const childKey of targets) {
      const [store, setStore] = children.children[childKey]!
      children.mark(childKey)
      applyDirectoryEvent({
        event,
        directory,
        store,
        setStore,
        push: queue.push,
        setSessionTodo,
        vcsCache: children.vcsCache.get(childKey),
        loadLsp: () => {
          void queryClient.fetchQuery(loadLspQuery(childKey, sdkFor(directory)))
        },
        invalidateMcp: () => {
          void queryClient.invalidateQueries({ queryKey: mcpQueryKey(childKey) })
        },
      })
    }
  })

  onCleanup(unsub)
  onCleanup(() => {
    queue.dispose()
  })
  onCleanup(() => {
    for (const directory of Object.keys(children.children)) {
      children.disposeDirectory(directoryKey(directory))
    }
  })
  // 整体卸载：强制释放所有 PerfLogger 与 SDK 缓存，不依赖目录缓存的淘汰条件，
  // 否则旧 Scheduler 会随模块级注册表泄漏，迟到的异步回调还可能把缓存重新建起来。
  onCleanup(() => {
    disposed = true
    for (const logger of perfCache.values()) disposePerfLogger(logger)
    perfCache.clear()
    sdkCache.clear()
  })

  onMount(() => {
    if (typeof requestAnimationFrame === "function") {
      eventFrame = requestAnimationFrame(() => {
        eventFrame = undefined
        eventTimer = setTimeout(() => {
          eventTimer = undefined
          void globalSDK.event.start()
        }, 0)
      })
    } else {
      eventTimer = setTimeout(() => {
        eventTimer = undefined
        void globalSDK.event.start()
      }, 0)
    }
  })

  const projectApi = {
    loadSessions,
    meta(directory: string, patch: ProjectMeta) {
      children.projectMeta(directory, patch)
    },
    icon(directory: string, value: string | undefined) {
      children.projectIcon(directory, value)
    },
  }

  const updateConfigMutation = useMutation(() => ({
    mutationFn: (config: Config) => {
      const fields = safeRoutingPatchFields(config)
      return globalSDK.client.global.config.update(
        { config },
        fields ? { headers: { "x-opencode-config-fields": fields.join(",") } } : undefined,
      )
    },
    onSuccess: (_data, config) => {
      queryClient.invalidateQueries({ queryKey: ["config"] })
      // per-directory instance-config 必须一起失效，否则重新 bootstrap 会拿到旧配置。
      queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[1] === "instance-config",
      })
      // Auto 两个运行时字段不影响 Provider 目录或 Agent/Command 初始化，避免保存设置时触发全量刷新。
      if (safeRoutingPatchFields(config)) return
      queryClient.invalidateQueries({ queryKey: [null, "providers"] })
      // per-directory instance-config 必须一起失效，否则重新 bootstrap 会拿到旧配置。
      queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[1] === "instance-config",
      })
      bootstrap.refetch()
    },
    // 配置更新期间(paused)入队的目录不会自动 drain,结束后必须显式唤醒,
    // 否则这些目录会一直滞留到下一次 push。
    onSettled: () => queue.resume(),
  }))

  const commandRefreshes = new Map<string, Promise<void>>()

  async function refreshCommands(): Promise<void> {
    await Promise.all(
      Object.keys(children.children).map(async (key) => {
        const existing = children.children[key]
        if (!existing) return
        // 同 directory 的并发 command.list() 合并为一次,避免重连/刷新时放大请求。
        const pending = commandRefreshes.get(key)
        if (pending) return pending
        const task = (async () => {
          try {
            const res = await sdkFor(key).command.list()
            existing[1]("command", res.data ?? [])
          } catch (err) {
            console.error("Failed to refresh command store", { directory: key, err })
          }
        })().finally(() => {
          if (commandRefreshes.get(key) === task) commandRefreshes.delete(key)
        })
        commandRefreshes.set(key, task)
        return task
      }),
    )
  }

  let skillRefresh: Promise<void> | undefined

  async function refreshSkills(directory?: string): Promise<void> {
    // 带上真实目录，避免 /skill/refresh 在无 directory 时回落到 sidecar 的 cwd，
    // 触发 Home 目录实例初始化。Skill 缓存本身仍是全局失效。
    // 同一时间窗口内的重复 refresh 合并为一次(skill 缓存是 invalidateAll,一次即可)。
    if (skillRefresh) return skillRefresh
    skillRefresh = (async () => {
      try {
        await globalSDK.client.app.skills2.refresh(directory ? { directory } : undefined)
        await refreshCommands()
      } finally {
        skillRefresh = undefined
      }
    })()
    return skillRefresh
  }

  return {
    data: globalStore,
    set,
    get ready() {
      return globalStore.ready
    },
    get error() {
      return globalStore.error
    },
    child: children.child,
    fetchSessionMeta,
    peek: children.peek,
    abortActiveSessions,
    // bootstrap,
    updateConfig: updateConfigMutation.mutateAsync,
    /** 路由内组件(sync.tsx)上报当前目录,用于 bootstrap 优先级。 */
    setActiveDirectory,
    get configReady() {
      return configQuery.isSuccess
    },
    refreshConfig: async () => {
      // updateConfig onSuccess 的 invalidate 已触发重取;cancelRefetch:false 复用在途请求,避免重复 GET
      const result = await configQuery.refetch({ throwOnError: true, cancelRefetch: false })
      if (!result.data) throw new Error("Failed to load global config")
      return result.data
    },
    refreshSkills,
    replaceProviders: (providers: ProviderListResponse["all"]) => {
      queryClient.setQueriesData<ProviderListResponse>(
        { predicate: (query) => query.queryKey[1] === "providers" },
        (current) => replaceProviderList(current ?? { all: [], connected: [], default: {} }, providers),
      )
    },
    invalidateProviders: () => {
      queryClient.invalidateQueries({ queryKey: ["config"] })
      queryClient.invalidateQueries({ queryKey: [null, "providers"] })
    },
    project: projectApi,
    todo: {
      set: setSessionTodo,
    },
    onPermissionsLoaded(listener: (directory: string, permissions: PermissionRequest[]) => void) {
      permissionSyncListeners.add(listener)
      return () => permissionSyncListeners.delete(listener)
    },
  }
}

const GlobalSyncContext = createContext<ReturnType<typeof createGlobalSync>>()

export function GlobalSyncProvider(props: ParentProps) {
  const value = createGlobalSync()
  // jk-j60099994-replace-with-60062650-global-sync-4-start
  // jk-j60099994-replace-with-60062650-global-sync-4-end
  return <GlobalSyncContext.Provider value={value}>{props.children}</GlobalSyncContext.Provider>
}

export function useGlobalSync() {
  const context = useContext(GlobalSyncContext)
  if (!context) throw new Error("useGlobalSync must be used within GlobalSyncProvider")
  return context
}
