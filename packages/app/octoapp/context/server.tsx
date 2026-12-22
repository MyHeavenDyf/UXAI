import { createSimpleContext } from "@opencode-ai/ui/context"
import { type Accessor, batch, createEffect, createMemo, onCleanup } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { Persist, persisted } from "@/utils/persist"
import { useCheckServerHealth } from "@/utils/server-health"
import { isValidUserPath } from "@/utils/path-valid"
import { pathKey } from "@/utils/path-key"
import type { Domain, ProductLine, Product, Version } from "@/network/types"

// workspace 分类标记(纯 UI 展示,不影响 agent 行为)。旧数据无 kind 视为 normal。
export type WorkspaceKind = "normal" | "code"
export type ProjectSelection = { domain?: Domain; productLine?: ProductLine; product?: Product; version?: Version }
export type ProjectSelectionRecord = Record<string, ProjectSelection>
type StoredProject = { worktree: string; expanded: boolean; kind?: WorkspaceKind }
type StoredServer = string | ServerConnection.HttpBase | ServerConnection.Http
const HEALTH_POLL_INTERVAL_MS = 10_000
const SELECTION_KEYS = ["domain", "productLine", "product", "version"] as const

// 升级前的结构:每个服务器只存一份"最后一次的选择",不区分目录
export const isLegacyProjectSelection = (value: unknown): value is ProjectSelection =>
  !!value && typeof value === "object" && !Array.isArray(value) && SELECTION_KEYS.some((key) => key in value)

// 选择数据是纯 JSON(网络接口对象):写回 store 前复制一份,脱离旧对象树
function detach<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

// 读某个目录的选择;旧结构只作为归一化(见下方 effect)跑完前的兜底
export const readProjectSelection = (raw: unknown, directory: string | undefined) => {
  if (!directory) return undefined
  if (isLegacyProjectSelection(raw)) return raw
  return (raw as ProjectSelectionRecord | undefined)?.[pathKey(directory)]
}

// 旧结构 → 按目录归一化:那份选择归属给升级时正在使用的目录。
// 只带走选择字段并复制一份:store 对"对象 → 对象"是合并语义,把旧对象原样放回去会让它自引用,
// 持久化 JSON.stringify 时抛"循环结构"。
export const normalizeProjectSelections = (raw: unknown, directory: string | undefined): ProjectSelectionRecord => {
  if (!isLegacyProjectSelection(raw)) return (raw ?? {}) as ProjectSelectionRecord
  if (!directory) return {}
  const selection = detach({ domain: raw.domain, productLine: raw.productLine, product: raw.product, version: raw.version })
  return { [pathKey(directory)]: selection }
}

// 记下某个目录的选择,其余目录保持不变
export const withProjectSelection = (raw: unknown, directory: string, data: ProjectSelection): ProjectSelectionRecord => ({
  ...(isLegacyProjectSelection(raw) ? {} : ((raw ?? {}) as ProjectSelectionRecord)),
  [pathKey(directory)]: detach(data),
})

// 整体替换某个服务器的选择记录:store 对"对象 → 对象"只并入新键、不删旧键,用 reconcile 才会删掉旧结构的键
export const replaceProjectSelections = (record: ProjectSelectionRecord) => reconcile(record)

export function normalizeServerUrl(input: string) {
  const trimmed = input.trim()
  if (!trimmed) return
  const withProtocol = /^https?:\/\//.test(trimmed) ? trimmed : `http://${trimmed}`
  return withProtocol.replace(/\/+$/, "")
}

export function serverName(conn?: ServerConnection.Any, ignoreDisplayName = false) {
  if (!conn) return ""
  if (conn.displayName && !ignoreDisplayName) return conn.displayName
  return conn.http.url.replace(/^https?:\/\//, "").replace(/\/+$/, "")
}

function projectsKey(key: ServerConnection.Key) {
  if (!key) return "local"
  if (key === "sidecar") return "local"
  if (isLocalHost(key)) return "local"
  return key
}

function isLocalHost(url: string) {
  const host = url.replace(/^https?:\/\//, "").split(":")[0]
  if (host === "localhost" || host === "127.0.0.1") return "local"
}

export function resolveServerList(input: {
  props?: Array<ServerConnection.Any>
  stored: StoredServer[]
}): Array<ServerConnection.Any> {
  const servers = [
    ...input.stored.map((value) =>
      typeof value === "string"
        ? {
            type: "http" as const,
            http: { url: value },
          }
        : value,
    ),
    ...(input.props ?? []),
  ]

  const deduped = new Map<ServerConnection.Key, ServerConnection.Any>()
  for (const value of servers) {
    const conn: ServerConnection.Any = "type" in value ? value : { type: "http", http: value }
    const key = ServerConnection.key(conn)
    if (deduped.has(key) && conn.type === "http" && !conn.authToken) continue
    deduped.set(key, conn)
  }

  return [...deduped.values()]
}

export namespace ServerConnection {
  type Base = { displayName?: string }

  export type HttpBase = {
    url: string
    username?: string
    password?: string
  }

  // Regular web connections
  export type Http = {
    type: "http"
    http: HttpBase
    authToken?: boolean
  } & Base

  export type Sidecar = {
    type: "sidecar"
    http: HttpBase
  } & (
    | // Regular desktop server
    { variant: "base" }
    // WSL server (windows only)
    | {
        variant: "wsl"
        distro: string
      }
  ) &
    Base

  // Remote server desktop can SSH into
  export type Ssh = {
    type: "ssh"
    host: string
    // SSH client exposes an HTTP server for the app to use as a proxy
    http: HttpBase
  } & Base

  export type Any =
    | Http
    // All these are desktop-only
    | (Sidecar | Ssh)

  export const key = (conn: Any): Key => {
    switch (conn.type) {
      case "http":
        return Key.make(conn.http.url)
      case "sidecar": {
        if (conn.variant === "wsl") return Key.make(`wsl:${conn.distro}`)
        return Key.make("sidecar")
      }
      case "ssh":
        return Key.make(`ssh:${conn.host}`)
    }
  }

  export type Key = string & { _brand: "Key" }
  export const Key = { make: (v: string) => v as Key }
}

export const { use: useServer, provider: ServerProvider } = createSimpleContext({
  name: "Server",
  init: (props: {
    defaultServer: ServerConnection.Key
    disableHealthCheck?: boolean
    servers?: Array<ServerConnection.Any>
  }) => {
    const checkServerHealth = useCheckServerHealth()

    const [store, setStore, _, ready] = persisted(
      Persist.global("server", ["server.v3"]),
      createStore({
        list: [] as StoredServer[],
        projects: {} as Record<string, StoredProject[]>,
        lastProject: {} as Record<string, string>,
        // 服务器 → 目录 → 选择(旧数据可能是"服务器 → 选择",读取时归一化)
        lastProjectSelection: {} as Record<string, ProjectSelectionRecord>,
      }),
    )

    const url = (x: StoredServer) => (typeof x === "string" ? x : "type" in x ? x.http.url : x.url)

    const allServers = createMemo((): Array<ServerConnection.Any> => {
      return resolveServerList({ stored: store.list, props: props.servers })
    })

    const [state, setState] = createStore({
      active: props.defaultServer,
      healthy: undefined as boolean | undefined,
    })

    const healthy = () => state.healthy

    function startHealthPolling(conn: ServerConnection.Any) {
      let alive = true
      let busy = false

      const run = () => {
        if (busy) return
        busy = true
        void check(conn)
          .then((next) => {
            if (!alive) return
            setState("healthy", next)
          })
          .finally(() => {
            busy = false
          })
      }

      run()
      const interval = setInterval(run, HEALTH_POLL_INTERVAL_MS)
      return () => {
        alive = false
        clearInterval(interval)
      }
    }

    function setActive(input: ServerConnection.Key) {
      if (state.active !== input) setState("active", input)
    }

    function add(input: ServerConnection.Http) {
      const url_ = normalizeServerUrl(input.http.url)
      if (!url_) return
      const conn: ServerConnection.Http = { ...input, authToken: undefined, http: { ...input.http, url: url_ } }
      return batch(() => {
        const existing = store.list.findIndex((x) => url(x) === url_)
        if (existing !== -1) {
          setStore("list", existing, conn)
        } else {
          setStore("list", store.list.length, conn)
        }
        setState("active", ServerConnection.key(conn))
        return conn
      })
    }

    function remove(key: ServerConnection.Key) {
      const list = store.list.filter((x) => url(x) !== key)
      batch(() => {
        setStore("list", list)
        if (state.active === key) {
          const next = list[0]
          setState("active", next ? ServerConnection.Key.make(url(next)) : props.defaultServer)
        }
      })
    }

    const isReady = createMemo(() => ready() && !!state.active)

    const check = (conn: ServerConnection.Any) => checkServerHealth(conn.http).then((x) => x.healthy)

    createEffect(() => {
      const current_ = current()
      if (!current_) return

      if (props.disableHealthCheck) {
        setState("healthy", true)
        return
      }
      setState("healthy", undefined)
      onCleanup(startHealthPolling(current_))
    })

    const origin = createMemo(() => projectsKey(state.active))
    const projectsList = createMemo(() => store.projects[origin()] ?? [])
    const lastProject = createMemo(() => store.lastProject[origin()])
    const lastProjectSelection = createMemo(() => readProjectSelection(store.lastProjectSelection[origin()], lastProject()))
    const current: Accessor<ServerConnection.Any | undefined> = createMemo(
      () => allServers().find((s) => ServerConnection.key(s) === state.active) ?? allServers()[0],
    )

    // 水合后把旧结构归一化一次并落盘:此后每个目录各记各的产品/版本
    createEffect(() => {
      if (!ready()) return
      const raw = store.lastProjectSelection[origin()]
      if (!isLegacyProjectSelection(raw)) return
      setStore("lastProjectSelection", origin(), replaceProjectSelections(normalizeProjectSelections(raw, lastProject())))
    })
    const isLocal = createMemo(() => {
      const c = current()
      return (c?.type === "sidecar" && c.variant === "base") || (c?.type === "http" && isLocalHost(c.http.url))
    })

    return {
      ready: isReady,
      healthy,
      isLocal,
      get key() {
        return state.active
      },
      get name() {
        return serverName(current())
      },
      get list() {
        return allServers()
      },
      get current() {
        return current()
      },
      setActive,
      add,
      remove,
      projects: {
        list: projectsList,
        // 新建工作区默认 code;存量无 kind 字段仍视为 normal(kindOf 兜底),已存在的不改分类
        open(directory: string, kind: WorkspaceKind = "code") {
          const key = origin()
          if (!key) return
          const current = store.projects[key] ?? []
          if (current.find((x) => x.worktree === directory)) return
          setStore("projects", key, [{ worktree: directory, expanded: true, kind }, ...current])
        },
        // 普通工作区 → 代码工作区单向升级(设置页入口),只翻 kind 标记、不提供反向。
        // 产物文件与 DB 引用的迁移由服务端 workspace-upgrade 接口负责,本方法在 run 成功后调用。
        upgradeToCode(directory: string) {
          const key = origin()
          if (!key) return
          const current = store.projects[key] ?? []
          const index = current.findIndex((x) => x.worktree === directory)
          if (index !== -1) setStore("projects", key, index, "kind", "code")
        },
        close(directory: string) {
          const key = origin()
          if (!key) return
          const current = store.projects[key] ?? []
          setStore(
            "projects",
            key,
            current.filter((x) => x.worktree !== directory),
          )
        },
        expand(directory: string) {
          const key = origin()
          if (!key) return
          const current = store.projects[key] ?? []
          const index = current.findIndex((x) => x.worktree === directory)
          if (index !== -1) setStore("projects", key, index, "expanded", true)
        },
        collapse(directory: string) {
          const key = origin()
          if (!key) return
          const current = store.projects[key] ?? []
          const index = current.findIndex((x) => x.worktree === directory)
          if (index !== -1) setStore("projects", key, index, "expanded", false)
        },
        move(directory: string, toIndex: number) {
          const key = origin()
          if (!key) return
          const current = store.projects[key] ?? []
          const fromIndex = current.findIndex((x) => x.worktree === directory)
          if (fromIndex === -1 || fromIndex === toIndex) return
          const result = [...current]
          const [item] = result.splice(fromIndex, 1)
          result.splice(toIndex, 0, item)
          setStore("projects", key, result)
        },
        last: lastProject,
        lastSelection: lastProjectSelection,
        saveSelection(data: ProjectSelection) {
          const directory = lastProject()
          if (!directory) return
          setStore("lastProjectSelection", origin(), withProjectSelection(store.lastProjectSelection[origin()], directory, data))
        },
        touch(directory: string) {
          if (!isValidUserPath(directory)) return  // 不存储无效路径
          setStore("lastProject", origin(), directory)
        },
      },
    }
  },
})
