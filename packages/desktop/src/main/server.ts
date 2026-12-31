// 内网合并时注入的 message-bridge 配置依赖这些导入。
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { parse } from "jsonc-parser"
import { app, utilityProcess } from "electron"
import type { Details } from "electron"
import { DEFAULT_SERVER_URL_KEY, WSL_ENABLED_KEY } from "./constants"
import { getUserShell, loadShellEnv, mergeShellEnv } from "./shell-env"
import { maskProxyUrl, proxyConfigFile } from "./proxy-config"
import { resolveProxyEnv, type ResolvedProxyEnv } from "./proxy-resolve"
import { bundledRipgrepPath, bundledPluginSdkPath } from "./migrate"
import { getStore } from "./store"
import { resolveRuntimeEnv } from "./runtime-env"
import { effectiveXdgConfigHome, type DesktopStorage } from "./storage"
import type { SqliteMigrationProgress } from "../preload/types"
import { handleScheduleResources, type ScheduleDownload } from "./schedule-resources"

export type WslConfig = { enabled: boolean }

export type HealthCheck = { wait: Promise<void> }

type SidecarMessage =
  | { type: "sqlite"; progress: SqliteMigrationProgress }
  | { type: "ready" }
  | { type: "stopped" }
  | { type: "error"; error: { message: string; stack?: string } }

export type SidecarListener = { stop: () => Promise<void> }

const SIDECAR_SERVICE_NAME = "opencode server"
const SIDECAR_START_STALL_TIMEOUT = 60_000
const SIDECAR_STOP_TIMEOUT = 6_000

type SpawnLocalServerOptions = {
  needsMigration: boolean
  storage: DesktopStorage
  userDataPath: string
  onSqliteProgress?: (progress: SqliteMigrationProgress) => void
  onStdout?: (message: string) => void
  onStderr?: (message: string) => void
  onExit?: (code: number) => void
  onScheduleResource?: ScheduleDownload
}

export function getDefaultServerUrl(): string | null {
  const value = getStore().get(DEFAULT_SERVER_URL_KEY)
  return typeof value === "string" ? value : null
}

export function setDefaultServerUrl(url: string | null) {
  if (url) {
    getStore().set(DEFAULT_SERVER_URL_KEY, url)
    return
  }

  getStore().delete(DEFAULT_SERVER_URL_KEY)
}

export function getWslConfig(): WslConfig {
  const value = getStore().get(WSL_ENABLED_KEY)
  return { enabled: typeof value === "boolean" ? value : false }
}

export function setWslConfig(config: WslConfig) {
  getStore().set(WSL_ENABLED_KEY, config.enabled)
}

export function preferAppEnv(userDataPath: string) {
  const shell = process.platform === "win32" ? null : getUserShell()
  Object.assign(
    process.env,
    mergeShellEnv(shell ? loadShellEnv(shell) : null, {
      ...process.env,
      OCTO_EXPERIMENTAL_ICON_DISCOVERY: "true",
      OCTO_EXPERIMENTAL_FILEWATCHER: "true",
      OCTO_CLIENT: "desktop",
      XDG_STATE_HOME: process.env.XDG_STATE_HOME ?? userDataPath,
    }),
  )
  // 诊断日志: 合并后最终生效的 XDG_*, 用于判断 sidecar 与主进程读写路径是否一致
  console.log("[server:preferAppEnv] final env", {
    platform: process.platform,
    shell: shell ?? "<skipped on win32>",
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    XDG_STATE_HOME: process.env.XDG_STATE_HOME,
    userDataPath,
  })
}

export async function spawnLocalServer(
  hostname: string,
  port: number,
  password: string,
  configureEnv: () => void,
  options: SpawnLocalServerOptions,
) {
  configureEnv?.()
  // post-ready 调用,safeStorage 可用:解密后的代理同时用于 fork env 与 StartCommand 兜底
  const proxyEnv = resolveProxyEnv()
  const sidecar = join(dirname(fileURLToPath(import.meta.url)), "sidecar.js")
  const child = utilityProcess.fork(sidecar, [], {
    cwd: process.cwd(),
    env: createSidecarEnv(proxyEnv, options.userDataPath),
    serviceName: SIDECAR_SERVICE_NAME,
    stdio: "pipe",
    // utilityProcess 默认 V8 堆预算仅 ~250MB(2026-10-15 用户侧长会话上下文物化尖峰
    // 150MB+ 直接 OOM,sidecar exited code 5),显式抬高到 2GB 与普通 Node 子进程对齐
    execArgv: ["--max-old-space-size=2048"],
  })
  let exited = false
  const exit = defer<number>()

  const onProcessGone = (_event: unknown, details: Details) => {
    if (details.type !== "Utility" || details.name !== SIDECAR_SERVICE_NAME) return
    options.onStderr?.(`utility process gone reason=${details.reason} exitCode=${details.exitCode}`)
  }

  app.on("child-process-gone", onProcessGone)
  child.once("exit", (code) => {
    exited = true
    app.off("child-process-gone", onProcessGone)
    options.onExit?.(code)
    exit.resolve(code)
  })
  child.on("error", (error) => options.onStderr?.(`utility process error: ${serializeError(error).message}`))
  child.on("message", async (message: unknown) => {
    if (!options.onScheduleResource) return
    const reply = await handleScheduleResources(message, options.onScheduleResource)
    if (reply && !exited) child.postMessage(reply)
  })

  child.stdout?.on("data", (chunk: Buffer) => options.onStdout?.(chunk.toString("utf8").trimEnd()))
  child.stderr?.on("data", (chunk: Buffer) => options.onStderr?.(chunk.toString("utf8").trimEnd()))

  await new Promise<void>((resolve, reject) => {
    let done = false
    let timeout: NodeJS.Timeout

    const fail = (error: Error) => {
      if (done) return
      done = true
      cleanup()
      reject(error)
    }

    const refreshTimeout = () => {
      clearTimeout(timeout)
      timeout = setTimeout(() => {
        fail(new Error(`Sidecar did not become ready within ${SIDECAR_START_STALL_TIMEOUT}ms: ${sidecar}`))
      }, SIDECAR_START_STALL_TIMEOUT)
    }

    const onMessage = (message: SidecarMessage) => {
      if (message.type === "sqlite") {
        refreshTimeout()
        options.onSqliteProgress?.(message.progress)
        return
      }
      if (message.type === "ready") {
        if (done) return
        done = true
        cleanup()
        resolve()
        return
      }
      if (message.type === "error") {
        fail(Object.assign(new Error(message.error.message), { stack: message.error.stack }))
      }
    }
    const onExit = (code: number) => {
      fail(new Error(`Sidecar exited before ready with code ${code}`))
    }
    const cleanup = () => {
      clearTimeout(timeout)
      child.off("message", onMessage)
      child.off("exit", onExit)
    }

    child.on("message", onMessage)
    child.on("exit", onExit)
    refreshTimeout()
    child.postMessage({
      type: "start",
      hostname,
      port,
      password,
      storage: options.storage,
      userDataPath: options.userDataPath,
      needsMigration: options.needsMigration,
      // 主进程 env 传递链断裂时的兜底:解密后的代理走消息通道(sidecar 自己解不了加密文件)
      proxyEnv: proxyEnv ? { httpProxy: proxyEnv.httpProxy, noProxy: proxyEnv.noProxy } : undefined,
    })
  }).catch((error) => {
    if (!exited) child.kill()
    throw error
  })

  const wait = (async () => {
    const url = `http://${hostname}:${port}`
    let healthy = false
    const gone = exit.promise.then((code) => {
      if (healthy) return
      throw new Error(`Sidecar exited before health check passed with code ${code}`)
    })

    const ready = async () => {
      while (true) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        if (await checkHealth(url, password)) {
          healthy = true
          return
        }
      }
    }

    await Promise.race([ready(), gone])
  })()

  let stopping: Promise<void> | undefined

  return {
    listener: {
      stop: () => {
        if (stopping) return stopping
        if (exited) return Promise.resolve()
        child.postMessage({ type: "stop" })
        stopping = Promise.race([
          exit.promise.then(() => undefined),
          delay(SIDECAR_STOP_TIMEOUT).then(() => {
            if (!exited) child.kill()
          }),
        ])
        return stopping
      },
    },
    health: { wait },
  }
}

export async function checkHealth(url: string, password?: string | null): Promise<boolean> {
  let healthUrl: URL
  try {
    healthUrl = new URL("/global/health", url)
  } catch {
    return false
  }

  const headers = new Headers()
  if (password) {
    const auth = Buffer.from(`opencode:${password}`).toString("base64")
    headers.set("authorization", `Basic ${auth}`)
  }

  try {
    const res = await fetch(healthUrl, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(3000),
    })
    return res.ok
  } catch {
    return false
  }
}

function createSidecarEnv(proxyEnv: ResolvedProxyEnv | null, userDataPath: string): Record<string, string> {
  const env = Object.fromEntries(
    Object.entries(process.env).flatMap(([key, value]) => (value === undefined ? [] : [[key, String(value)]])),
  )
  delete env.DEBUG
  if (process.platform === "linux") delete env.LD_PRELOAD

  // proxy_config.json 统一经 resolveProxyEnv(v2 解密/v1 直读)后强制覆盖,
  // 确保 sidecar 在 macOS shell 探测干扰后仍能读到代理
  if (proxyEnv?.httpProxy) {
    for (const key of ["http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY"] as const) {
      env[key] = proxyEnv.httpProxy
    }
  }
  if (proxyEnv?.noProxy) {
    env.no_proxy = proxyEnv.noProxy
    env.NO_PROXY = proxyEnv.noProxy
  }
  console.log("[server:createSidecarEnv] proxy config injected", {
    file: proxyConfigFile(),
    http_proxy: maskProxyUrl(proxyEnv?.httpProxy),
    no_proxy: proxyEnv?.noProxy,
  })

  // DB checkpoint 去 fsync(桌面端默认开启;系统级 OPENCODE_DB_SYNCHRONOUS 显式
  // 设置可覆盖,设 "NORMAL" 恢复默认持久性):慢盘/杀毒机器上 1MB WAL
  // checkpoint 实测 ~1s,关 fsync 后降到 ~0.2s。代价:仅掉电场景丢失最近
  // 几秒已提交事务(进程崩溃不丢);会话/消息数据可再生,桌面端接受该权衡。
  if (!env.OPENCODE_DB_SYNCHRONOUS) env.OPENCODE_DB_SYNCHRONOUS = "off"

  // 把内网知识库 base 注入 sidecar 供 knowledge_search 读(sidecar 进程读不到 .env / VITE_,
  // 故从 main 的编译期常量 import.meta.env.OCTO_KB_BASE_URL 透传)。
  // 已通过 shell/cross-env 显式设置 OCTO_KB_BASE_URL(如外网指 mock)时不覆盖。
  if (!env.OCTO_KB_BASE_URL && import.meta.env.OCTO_KB_BASE_URL) {
    env.OCTO_KB_BASE_URL = import.meta.env.OCTO_KB_BASE_URL
  }
  // 把 Insight uxr-tool MCP 地址注入 sidecar 供 builtin-mcp 读(同 OCTO_KB_BASE_URL,sidecar 读不到 .env)。
  // 已通过 shell/cross-env 显式设置时不覆盖;留空则 builtin-mcp 回落代码内默认 beta IP。
  if (!env.OCTO_UXR_MCP_URL && import.meta.env.OCTO_UXR_MCP_URL) {
    env.OCTO_UXR_MCP_URL = import.meta.env.OCTO_UXR_MCP_URL
  }
  if (!env.OCTO_SHARE_API_URL && import.meta.env.OCTO_SHARE_API_URL) {
    env.OCTO_SHARE_API_URL = import.meta.env.OCTO_SHARE_API_URL
  }
  if (!env.OCTO_SHARE_PAGE_URL && import.meta.env.OCTO_SHARE_PAGE_URL) {
    env.OCTO_SHARE_PAGE_URL = import.meta.env.OCTO_SHARE_PAGE_URL
  }
  if (!env.OCTO_PORTABLE_BLACKLIST_URL && import.meta.env.OCTO_PORTABLE_BLACKLIST_URL) {
    env.OCTO_PORTABLE_BLACKLIST_URL = import.meta.env.OCTO_PORTABLE_BLACKLIST_URL
  }
  // 把 Insight 文件上传服务地址注入 sidecar 供 octo-upload-inject 插件按需上传 S3(SPEC-INS-015)。
  // 同 OCTO_UXR_MCP_URL:sidecar 读不到 .env / VITE_,从 main 编译期常量透传;显式设置时不覆盖。
  if (!env.OCTO_UPLOAD_ENDPOINT && import.meta.env.OCTO_UPLOAD_ENDPOINT) {
    env.OCTO_UPLOAD_ENDPOINT = import.meta.env.OCTO_UPLOAD_ENDPOINT
  }
  // 模型用量上报接口地址,经 sidecar 读取;留空时后端不上报。
  if (!env.OCTO_MODEL_USAGE_URL && import.meta.env.OCTO_MODEL_USAGE_URL) {
    env.OCTO_MODEL_USAGE_URL = import.meta.env.OCTO_MODEL_USAGE_URL
  }
  if (!env.OCTO_REPORT_BASE_URL && import.meta.env.OCTO_REPORT_BASE_URL) {
    env.OCTO_REPORT_BASE_URL = import.meta.env.OCTO_REPORT_BASE_URL
  }
  if (!env.OCTO_ARTIFACT_SUCCESS && import.meta.env.OCTO_ARTIFACT_SUCCESS) {
    env.OCTO_ARTIFACT_SUCCESS = import.meta.env.OCTO_ARTIFACT_SUCCESS
  }
  // 工具渐进式披露默认开启(产品化,2026-11-28):桌面端 sidecar(打包/自动更新/崩溃
  // 重启都会重新走到这里)一律生效,不依赖用户或系统设置环境变量。显式值保留为现场
  // 逃生阀——系统 env 设 OCTO_TOOL_SEARCH=0/false 时关闭,排查两步链路问题无需发版。
  if (!env.OCTO_TOOL_SEARCH) env.OCTO_TOOL_SEARCH = "1"
  // 捆绑 rg 二进制的绝对路径。~/.cache/opencode/bin 不可写时(如曾用 sudo 跑 CLI 留下
  // root 属主目录),deployRipgrep 的预装拷贝与服务端 GitHub 兜底下载都会 EACCES 失败,
  // skill/glob/grep 全部不可用。显式告知路径让服务端跳过 which/缓存/下载三级解析。
  const bundledRg = bundledRipgrepPath()
  if (bundledRg) env.OPENCODE_RIPGREP_PATH = bundledRg

  // 捆绑 @opencode-ai/plugin SDK seed 目录。服务端据此跳过配置目录的 npm install 联网
  // (内网 registry 不可达时 npm 重试退避会卡 instance bootstrap ~5 分钟),直接本地拷贝。
  const bundledSdk = bundledPluginSdkPath()
  if (bundledSdk) env.OPENCODE_PLUGIN_SDK_DIR = bundledSdk

  // DeepSeek Harness 底座开关(阶段 8.5,显式 opt-in)。sidecar 以独立 Node 子进程
  // 承载 DSH(Electron 42 不在 DSH 指纹白名单,D-011/R-37);运行时不完整时保持
  // in-tree 后端,不在启动期失败。
  const runtime = resolveRuntimeEnv({
    userDataPath,
    env: process.env,
    resourcesPath: process.resourcesPath,
    electronExecPath: process.execPath,
  })
  if (runtime.enabled) {
    Object.assign(env, runtime.env)
  } else {
    // DSH is the default runtime; a disabled result means the packaged pieces
    // are missing. Say so explicitly and pin the fallback, so the server does
    // not half-boot into a failing DSH start (fifth review P0-01).
    env.OPENCODE_RUNTIME = "in-tree"
    console.warn("[server:createSidecarEnv] DSH runtime unavailable; falling back to the in-tree loop", {
      reason: runtime.reason,
    })
  }
  console.log("[server:createSidecarEnv] dsh runtime", { enabled: runtime.enabled, reason: runtime.reason })

  // jk-j60099994-replace-with-dyf-bridge-server-config-start
  // jk-j60099994-replace-with-dyf-bridge-server-config-end

  return env
}


function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

function serializeError(error: unknown) {
  if (error instanceof Error) return { message: error.message, stack: error.stack }
  return { message: String(error) }
}

function defer<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
