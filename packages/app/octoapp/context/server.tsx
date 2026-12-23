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
type ProjectSelectionsByDirectory = Record<string, ProjectSelection>
type StoredProject = { worktree: string; expanded: boolean; kind?: WorkspaceKind }
type StoredServer = string | ServerConnection.HttpBase | ServerConnection.Http
const HEALTH_POLL_INTERVAL_MS = 10_000
const SELECTION_KEYS = ["domain", "productLine", "product", "version"] as const

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value)
const isSelectionKey = (key: string) => SELECTION_KEYS.some((selection) => selection === key)

// 业务选择仍是"每个服务器一份";下面的按目录形状只用于兼容上一版用户数据
export const isProjectSelection = (value: unknown): value is ProjectSelection =>
  isPlainObject(value) && SELECTION_KEYS.some((key) => value[key] !== undefined)

export const isProjectSelectionsByDirectory = (value: unknown): value is ProjectSelectionsByDirectory => {
  if (!isPlainObject(value) || isProjectSelection(value)) return false
  const entries = Object.values(value)
  return entries.length > 0 && entries.every(isPlainObject)
}

const isMixedProjectSelection = (value: unknown): value is ProjectSelection =>
  isProjectSelection(value) &&
  Object.entries(value as Record<string, unknown>).some(([key, entry]) => !isSelectionKey(key) && isPlainObject(entry))

const isCleanProjectSelection = (value: unknown): value is ProjectSelection =>
  isProjectSelection(value) && !isMixedProjectSelection(value)

const pickSelectionFields = (value: ProjectSelection): ProjectSelection => {
  const selection: ProjectSelection = {}
  if (value.domain !== undefined) selection.domain = value.domain
  if (value.productLine !== undefined) selection.productLine = value.productLine
  if (value.product !== undefined) selection.product = value.product
  if (value.version !== undefined) selection.version = value.version
  return selection
}

const pickFromDirectoryRecord = (
  record: ProjectSelectionsByDirectory,
  directory: string | undefined,
): ProjectSelection | undefined => {
  if (directory) {
    const direct = record[pathKey(directory)]
    if (isProjectSelection(direct)) return pickSelectionFields(direct)
  }
  const nonEmpty = Object.values(record).filter(isProjectSelection)
  if (nonEmpty.length === 1) return pickSelectionFields(nonEmpty[0]!)
  // 多个目录都有记录且无法确定当前目录时不猜,保留原数据等待更多信息
  if (nonEmpty.length > 1) return undefined
  return {}
}

export const readProjectSelection = (raw: unknown, directory: string | undefined) => {
  if (!isPlainObject(raw)) return undefined
  if (isProjectSelection(raw)) return pickSelectionFields(raw)
  if (isProjectSelectionsByDirectory(raw)) return pickFromDirectoryRecord(raw, directory)
  return undefined
}

// 返回需要写回的单份选择;undefined 表示保持原数据不动
export const resolveProjectSelectionMigration = (
  raw: unknown,
  directory: string | undefined,
): ProjectSelection | undefined => {
  if (isProjectSelection(raw)) return isMixedProjectSelection(raw) ? pickSelectionFields(raw) : undefined
  if (isProjectSelectionsByDirectory(raw)) return pickFromDirectoryRecord(raw, directory)
  return undefined
}

const cloneJson = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T

// 完整替换,避免 Solid store 合并留下旧目录键或混合字段
export const replaceProjectSelection = (value: ProjectSelection) =>
  reconcile(cloneJson(pickSelectionFields(value)))

export const cloneLegacyProjectSelection = (value: unknown) => cloneJson(value)

// 被覆盖前需要留底的旧值:非空对象且不是"干净的单份选择"。按排除法判定,未知或损坏的形状也不会被静默覆盖;
// 已有备份则不再写:首次备份保留的就是迁移前的原始数据
export const needsProjectSelectionBackup = (raw: unknown, backup: unknown) =>
  backup === undefined && isPlainObject(raw) && Object.keys(raw).length > 0 && !isCleanProjectSelection(raw)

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
        lastProjectSelection: {} as Record<string, ProjectSelection>,
        lastProjectSelectionBackup: {} as Record<string, unknown>,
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
    const lastProjectSelection = createMemo(() =>
      readProjectSelection(store.lastProjectSelection[origin()] as unknown, lastProject()),
    )
    const current: Accessor<ServerConnection.Any | undefined> = createMemo(
      () => allServers().find((s) => ServerConnection.key(s) === state.active) ?? allServers()[0],
    )

    // 兼容上一版按目录存储的选择:先备份旧值,再收拢成单份业务选择;此后切目录不再改变选择
    createEffect(() => {
      if (!ready()) return
      const migrations: Array<{ key: string; raw: unknown; selection: ProjectSelection }> = []
      for (const key of Object.keys(store.lastProjectSelection)) {
        const raw = store.lastProjectSelection[key] as unknown
        const selection = resolveProjectSelectionMigration(raw, store.lastProject[key])
        if (!selection) continue
        migrations.push({ key, raw, selection })
      }
      if (migrations.length === 0) return
      batch(() => {
        for (const item of migrations) {
          if (needsProjectSelectionBackup(item.raw, store.lastProjectSelectionBackup[item.key])) {
            setStore("lastProjectSelectionBackup", item.key, cloneLegacyProjectSelection(item.raw))
          }
          setStore("lastProjectSelection", item.key, replaceProjectSelection(item.selection))
        }
      })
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
          const key = origin()
          const raw = store.lastProjectSelection[key] as unknown
          if (needsProjectSelectionBackup(raw, store.lastProjectSelectionBackup[key])) {
            setStore("lastProjectSelectionBackup", key, cloneLegacyProjectSelection(raw))
          }
          setStore("lastProjectSelection", key, replaceProjectSelection(data))
        },
        touch(directory: string) {
          if (!isValidUserPath(directory)) return  // 不存储无效路径
          setStore("lastProject", origin(), directory)
        },
      },
    }
  },
})
