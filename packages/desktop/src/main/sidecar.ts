import { drizzle } from "drizzle-orm/node-sqlite/driver"
import * as http from "node:http"
import * as tls from "node:tls"
import { isProxyConfigV2, readProxyConfig, maskProxyUrl } from "./proxy-config"

type NodeHttpWithEnvProxy = typeof http & {
  setGlobalProxyFromEnv: () => void
}

type NodeTlsWithSystemCertificates = typeof tls & {
  getCACertificates: (type: "default" | "system") => string[]
  setDefaultCACertificates: (certificates: string[]) => void
}

type SidecarProxyEnv = {
  httpProxy?: string
  noProxy?: string
}

type StartCommand = {
  type: "start"
  hostname: string
  port: number
  password: string
  storage: SidecarStorage
  userDataPath: string
  needsMigration: boolean
  proxyEnv?: SidecarProxyEnv
}

type StopCommand = { type: "stop" }
type SidecarCommand = StartCommand | StopCommand

type SidecarStorage = {
  mode: "legacy" | "app-data-fallback"
  env: Record<string, string>
}

type SidecarMessage =
  | { type: "sqlite"; progress: { type: "InProgress"; value: number } | { type: "Done" } }
  | { type: "ready" }
  | { type: "stopped" }
  | { type: "error"; error: { message: string; stack?: string } }

type ParentPort = {
  postMessage(message: SidecarMessage): void
  on(event: "message", listener: (event: { data: unknown }) => void): void
}

type Listener = {
  stop(close?: boolean): void | Promise<void>
}

const parentPort = getParentPort()
let listener: Listener | undefined

parentPort.on("message", (event) => {
  const command = parseCommand(event.data)
  if (!command) return
  if (command.type === "stop") {
    void stop()
    return
  }
  void start(command)
})

async function start(command: StartCommand) {
  try {
    prepareSidecarEnv(command.password, command.userDataPath, command.storage)
    ensureProxyFromConfig(command.proxyEnv)
    ensureLoopbackNoProxy()
    useSystemCertificates()
    const { Database, JsonMigration, Log, Server } = await import("virtual:opencode-server")
    useEnvProxy()
    await Log.init({ level: "INFO" })

    if (command.needsMigration) {
      await JsonMigration.run(drizzle({ client: Database.Client().$client }), {
        progress: (event: { current: number; total: number }) => {
          parentPort.postMessage({
            type: "sqlite",
            progress: {
              type: "InProgress",
              value: event.total === 0 ? 100 : Math.round((event.current / event.total) * 100),
            },
          })
        },
      })
      parentPort.postMessage({ type: "sqlite", progress: { type: "Done" } })
    }

    listener = await Server.listen({
      port: command.port,
      hostname: command.hostname,
      username: "opencode",
      password: command.password,
      cors: ["oc://renderer"],
    })
    parentPort.postMessage({ type: "ready" })
  } catch (error) {
    parentPort.postMessage({ type: "error", error: serializeError(error) })
    setImmediate(() => process.exit(1))
  }
}

async function stop() {
  try {
    await listener?.stop()
  } finally {
    listener = undefined
    parentPort.postMessage({ type: "stopped" })
    setImmediate(() => process.exit(0))
  }
}

// D-SEC-2①（R-157）：除既有的 OCTO_* 外，必须写服务端真正读取的 OPENCODE_SERVER_*。
// 服务端 AuthMiddleware 只读 Flag.OPENCODE_SERVER_PASSWORD / Flag.OPENCODE_SERVER_USERNAME
// （Flag 在模块加载时从 env 取值），而 Server.listen 的 ListenOptions 没有 username/password
// 字段 —— 只有在这里（动态 import server 之前）写 env 才能让鉴权真正生效。
// 导出仅为单测（与 parseCommand 同）。
export function prepareSidecarEnv(password: string, userDataPath: string, storage: SidecarStorage) {
  Object.assign(process.env, {
    OCTO_SERVER_USERNAME: "opencode",
    OCTO_SERVER_PASSWORD: password,
    OPENCODE_SERVER_USERNAME: "opencode",
    OPENCODE_SERVER_PASSWORD: password,
    XDG_STATE_HOME: process.env.XDG_STATE_HOME ?? userDataPath,
    ...storage.env,
  })
}

function ensureLoopbackNoProxy() {
  const loopback = ["127.0.0.1", "localhost", "::1"]
  const upsert = (key: string) => {
    const items = (process.env[key] ?? "")
      .split(",")
      .map((value: string) => value.trim())
      .filter((value: string) => Boolean(value))

    for (const host of loopback) {
      if (items.some((value: string) => value.toLowerCase() === host)) continue
      items.push(host)
    }

    process.env[key] = items.join(",")
  }

  upsert("NO_PROXY")
  upsert("no_proxy")
}

function useSystemCertificates() {
  try {
    const nodeTls = tls as NodeTlsWithSystemCertificates
    nodeTls.setDefaultCACertificates([
      ...new Set([...nodeTls.getCACertificates("default"), ...nodeTls.getCACertificates("system")]),
    ])
  } catch (error) {
    console.warn("failed to load system certificates", error)
  }
}

// 兜底：主进程 env 传递链断裂时（如 macOS shell 探测覆盖、fork 快照时序）补齐缺失的代理变量。
// 优先级：已有 env > StartCommand 携带(主进程解密后经消息通道传入) > proxy_config.json 文件。
// v2 文件的凭据是加密的,sidecar(utilityProcess)拿不到 safeStorage 无法自解,只能靠前两级。
// 只补缺失项，不覆盖已有值；须在 ensureLoopbackNoProxy 之前执行，让 loopback 合并进 no_proxy。
function ensureProxyFromConfig(proxyEnv?: SidecarProxyEnv) {
  if (proxyEnv?.httpProxy && !process.env.http_proxy && !process.env.HTTP_PROXY) {
    process.env.http_proxy = proxyEnv.httpProxy
    process.env.https_proxy = proxyEnv.httpProxy
    process.env.HTTP_PROXY = proxyEnv.httpProxy
    process.env.HTTPS_PROXY = proxyEnv.httpProxy
  }
  if (proxyEnv?.noProxy && !process.env.no_proxy && !process.env.NO_PROXY) {
    process.env.no_proxy = proxyEnv.noProxy
    process.env.NO_PROXY = proxyEnv.noProxy
  }

  const config = readProxyConfig()
  if (!config) {
    console.log("[sidecar:proxy] no proxy_config.json, env proxy:", maskProxyUrl(process.env.http_proxy ?? process.env.HTTP_PROXY) ?? "<unset>")
    return
  }

  if (isProxyConfigV2(config)) {
    // v2:文件里只有 no_proxy 可读;凭据依赖主进程 env / StartCommand 注入
    if (config.no_proxy && !process.env.no_proxy && !process.env.NO_PROXY) {
      process.env.no_proxy = config.no_proxy
      process.env.NO_PROXY = config.no_proxy
    }
    if (!process.env.http_proxy && !process.env.HTTP_PROXY) {
      console.warn("[sidecar:proxy] proxy_config.json 为加密存储且主进程未注入代理 env,网络将直连")
    }
  } else {
    for (const key of ["http_proxy", "https_proxy", "no_proxy"] as const) {
      const value = config[key]
      if (!value) continue
      if (!process.env[key] && !process.env[key.toUpperCase()]) {
        process.env[key] = value
        process.env[key.toUpperCase()] = value
      }
    }
  }
  console.log("[sidecar:proxy] proxy env ready", {
    fromConfigVersion: isProxyConfigV2(config) ? 2 : 1,
    effectiveHttpProxy: maskProxyUrl(process.env.http_proxy ?? process.env.HTTP_PROXY) ?? "<unset>",
    effectiveNoProxy: process.env.no_proxy ?? process.env.NO_PROXY ?? "<unset>",
  })
}

function useEnvProxy() {
  // setGlobalProxyFromEnv 在 env 无 proxy 变量时静默 no-op 且不报错,
  // 仅靠 try/catch 无法发现"OK 日志但实际直连"的情况,这里显式警告
  const hasProxyEnv = Boolean(
    process.env.http_proxy ?? process.env.HTTP_PROXY ?? process.env.https_proxy ?? process.env.HTTPS_PROXY,
  )
  if (!hasProxyEnv) {
    console.warn("[sidecar:proxy] proxy env MISSING — setGlobalProxyFromEnv is a NO-OP, all fetch will go DIRECT")
  }
  try {
    ;(http as NodeHttpWithEnvProxy).setGlobalProxyFromEnv()
    console.log(
      "[sidecar:proxy] setGlobalProxyFromEnv OK, proxy:",
      maskProxyUrl(process.env.http_proxy ?? process.env.HTTP_PROXY) ?? "<unset>",
    )
    // "OK" 仍是弱信号:读回 undici 全局 dispatcher 槽确认真的装上了 EnvHttpProxyAgent。
    // fetch(globalThis.fetch)走的正是这个槽;若槽里不是 EnvHttpProxyAgent,所有 fetch 都会直连。
    const dispatcher = (globalThis as unknown as Record<symbol, { constructor?: { name?: string } } | undefined>)[
      Symbol.for("undici.globalDispatcher.1")
    ]
    const dispatcherName = dispatcher?.constructor?.name
    if (hasProxyEnv && dispatcherName !== "EnvHttpProxyAgent") {
      console.warn(
        `[sidecar:proxy] dispatcher slot is "${dispatcherName ?? "<unset>"}" (expected EnvHttpProxyAgent) — fetch will go DIRECT`,
      )
    } else {
      console.log(`[sidecar:proxy] global dispatcher verified: ${dispatcherName ?? "<unset>"}`)
    }
  } catch (error) {
    console.warn("[sidecar:proxy] failed to load proxy environment", error)
  }
}

// 导出仅为单测:纯校验函数,无副作用
export function parseCommand(value: unknown): SidecarCommand | undefined {
  if (!value || typeof value !== "object") return
  const command = value as Partial<StartCommand | StopCommand>
  if (command.type === "stop") return { type: "stop" }
  if (command.type !== "start") return
  if (typeof command.hostname !== "string") return
  if (typeof command.port !== "number") return
  if (typeof command.password !== "string") return
  if (!isSidecarStorage(command.storage)) return
  if (typeof command.userDataPath !== "string") return
  if (typeof command.needsMigration !== "boolean") return
  return {
    type: "start",
    hostname: command.hostname,
    port: command.port,
    password: command.password,
    storage: command.storage,
    userDataPath: command.userDataPath,
    needsMigration: command.needsMigration,
    proxyEnv: parseSidecarProxyEnv(command.proxyEnv),
  }
}

// parseCommand 显式构造返回对象,新字段不在这里校验拷贝就会被静默剥离
function parseSidecarProxyEnv(value: unknown): SidecarProxyEnv | undefined {
  if (!value || typeof value !== "object") return undefined
  const proxyEnv = value as Partial<SidecarProxyEnv>
  const parsed: SidecarProxyEnv = {}
  if (typeof proxyEnv.httpProxy === "string" && proxyEnv.httpProxy) parsed.httpProxy = proxyEnv.httpProxy
  if (typeof proxyEnv.noProxy === "string" && proxyEnv.noProxy) parsed.noProxy = proxyEnv.noProxy
  return parsed.httpProxy || parsed.noProxy ? parsed : undefined
}

function isSidecarStorage(value: unknown): value is SidecarStorage {
  if (!value || typeof value !== "object") return false
  const storage = value as Partial<SidecarStorage>
  if (storage.mode !== "legacy" && storage.mode !== "app-data-fallback") return false
  if (!storage.env || typeof storage.env !== "object") return false
  return Object.values(storage.env).every((item) => typeof item === "string")
}

function serializeError(error: unknown) {
  if (error instanceof Error) return { message: error.message, stack: error.stack }
  return { message: String(error) }
}

function getParentPort() {
  const port = process.parentPort as ParentPort | undefined
  if (!port) throw new Error("Sidecar parent port unavailable")
  return port
}
