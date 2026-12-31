import { randomUUID } from "node:crypto"
import { EventEmitter } from "node:events"
import { existsSync, mkdirSync, rmSync } from "node:fs"
import * as http from "node:http"
import { createServer } from "node:net"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { getCACertificates, setDefaultCACertificates } from "node:tls"
import type { DownloadItem, Event, WebContents } from "electron"
import { app, autoUpdater as electronUpdater, BrowserWindow, dialog, nativeTheme, powerMonitor, session, systemPreferences } from "electron"
import pkg from "electron-updater"
import semver from "semver"
import {shellPath} from "shell-path"

import contextMenu from "electron-context-menu"
contextMenu({ showSaveImageAs: true, showLookUpSelection: false, showSearchWithGoogle: false, showSelectAll: false })

// on macOS apps run in `/` which can cause issues with ripgrep
try {
  process.chdir(homedir());
  (async ()=>{
    const pathFromShell = await shellPath();
    if (pathFromShell) {
      process.env.PATH = pathFromShell;
    }
  })()
} catch {}

process.env.OCTO_DISABLE_EMBEDDED_WEB_UI = "true"

const APP_NAMES: Record<string, string> = {
  dev: "Octo AI Dev",
  beta: "Octo AI Beta",
  prod: "Octo AI",
}
const APP_IDS: Record<string, string> = {
  dev: "ai.octo.desktop.dev",
  beta: "ai.octo.desktop.beta",
  prod: "ai.octo.desktop",
}
const TEST_ONBOARDING = process.env.OCTO_TEST_ONBOARDING === "1"
// UI E2E hook: point userData at a throw-away directory and skip every migration
// that would read the user's real application data.
const TEST_USER_DATA = process.env.OCTO_TEST_USER_DATA
const SKIP_MIGRATION = process.env.OCTO_TEST_SKIP_MIGRATION === "1"
const appId = app.isPackaged ? APP_IDS[CHANNEL] : "ai.octo.desktop.dev"
const onboardingTestRoot = setupOnboardingTestEnv()
app.setName(app.isPackaged ? APP_NAMES[CHANNEL] : "Octo AI Dev")
app.setAppUserModelId(appId)
app.setPath(
  "userData",
  TEST_USER_DATA ?? (onboardingTestRoot ? join(onboardingTestRoot, "desktop") : join(app.getPath("appData"), appId)),
)
if (TEST_USER_DATA) {
  mkdirSync(TEST_USER_DATA, { recursive: true })
  mkdirSync(join(TEST_USER_DATA, "session"), { recursive: true })
  app.setPath("sessionData", join(TEST_USER_DATA, "session"))
}
if (onboardingTestRoot) app.setPath("sessionData", join(onboardingTestRoot, "session"))
const testLogsRoot = TEST_USER_DATA ?? onboardingTestRoot
if (testLogsRoot) {
  const logs = join(testLogsRoot, "logs")
  mkdirSync(logs, { recursive: true })
  app.setPath("logs", logs)
}
const logger = initLogging()
const autoUpdater = process.platform === "win32" ? new WindowsUpdater() : pkg.autoUpdater

import type { UpdateProgress, InitStep, ServerReadyData, SqliteMigrationProgress, WslConfig } from "../preload/types"
import { checkAppExists, resolveAppPath, wslPath } from "./apps"
import { CHANNEL, UPDATER_ENABLED } from "./constants"
// jk-j60099994-replace-with-index-1-start
import {
  cancelLogin,
  checkAuthOnStartup,
  startLogin,
  stopTokenExpirationCheck,
  stopTokenRefresh,
} from "./auth-login"
// jk-j60099994-replace-with-index-1-end
// jk-j60099994-replace-with-60062650-desktop-main-index-3-start
// jk-j60099994-replace-with-60062650-desktop-main-index-3-end
import { registerIpcHandlers, sendDeepLinks, sendMenuCommand, sendSqliteMigrationProgress } from "./ipc"
import { parseSharedSessionLink } from "./shared-session"
import * as FastuiDevServer from "./fastui-devserver"
import * as FastuiExport from "./fastui-export"
import * as SkillRefresh from "./skill-refresh"
import { setWorkspaceRootsServerInfo } from "./workspace-roots"
import { initLogging } from "./logging"
import { parseMarkdown } from "./markdown"
import { isProxyConfigV2, proxyConfigFile, readProxyConfig, maskProxyUrl } from "./proxy-config"
import { isProxyEncryptionAvailable } from "./proxy-secret"
import { migrateProxyConfigToV2, resolveProxyEnv } from "./proxy-resolve"
import { normalizeReleaseNotes } from "./normalize-release-notes"
import { WindowsUpdater } from "./windows-updater"
import { checkUpdateReadiness } from "./update-readiness"
import { createMenu } from "./menu"
import { setUploadsDir, startPreviewServer } from "./preview-server"
import {
  getDefaultServerUrl,
  getWslConfig,
  preferAppEnv,
  setDefaultServerUrl,
  setWslConfig,
  spawnLocalServer,
  type HealthCheck,
  type SidecarListener,
} from "./server"
import {
  copyLegacyDataIfMissing,
  createAppDataFallbackStorage,
  getActiveStorage,
  octoConfigDir,
  persistAppDataFallback,
  resolveDesktopStorage,
  setActiveStorage,
  shouldRetryWithAppDataFallback,
  type DesktopStorage,
} from "./storage"
import {
  createLoadingWindow,
  createMainWindow,
  registerLocalProtocol,
  registerRendererProtocol,
  setBackgroundColor,
  setDockIcon,
} from "./windows"
import {
  migrate,
  migrateAppId,
  deploySkillsJson,
  deployBuiltinSkills,
  deployProtoTools,
  deployResourceLibraryScripts,
  deployRipgrep,
  migrateLegacyOctoConfig,
} from "./migrate"

const initEmitter = new EventEmitter()
let initStep: InitStep = { phase: "server_waiting" }

let mainWindow: BrowserWindow | null = null
let server: SidecarListener | null = null
const loadingComplete = defer<void>()

// ---------------------------------------------------------------------------
// Sidecar 自动重启:sidecar(utilityProcess)意外退出时渲染层只会对着旧 URL 无限重试
// (global-sdk 250ms 循环),整个应用假死。按 1s/5s/15s 有界重试,复用同端口同密码,
// 成功后渲染层自行恢复;耗尽后弹窗引导重启。killSidecar 是唯一"有意停止"漏斗
// (before-quit/will-quit/relaunch/installUpdate 都走它),置 intentional 标志防复活。
// ---------------------------------------------------------------------------
const SIDECAR_RESTART_DELAYS_MS = [1_000, 5_000, 15_000]
const SIDECAR_RESTART_UPTIME_RESET_MS = 60_000

type SidecarSpawnConfig = { hostname: string; port: number; password: string }
type StartSidecarFn = (storage: DesktopStorage) => Promise<{ listener: SidecarListener; health: HealthCheck }>

let sidecarSpawnConfig: SidecarSpawnConfig | null = null
let startSidecarFn: StartSidecarFn | null = null
let sidecarRestartTimer: NodeJS.Timeout | null = null
let sidecarRestartAttempts = 0
let sidecarIntentionalStop = false
let sidecarRelaunchPromptShown = false
let sidecarUptimeResetTimer: NodeJS.Timeout | null = null

const pendingDeepLinks: string[] = []

const serverReady = defer<ServerReadyData>()

useSystemCertificates()

function setupOnboardingTestEnv() {
  if (!TEST_ONBOARDING) return

  const root = join(tmpdir(), `opencode-onboarding-${randomUUID()}`)
  rmSync(root, { recursive: true, force: true })
  ;["data", "config", "cache", "state", "desktop", "session"].forEach((dir) =>
    mkdirSync(join(root, dir), { recursive: true }),
  )
  process.env.OCTO_DB = ":memory:"
  process.env.XDG_DATA_HOME = join(root, "data")
  process.env.XDG_CONFIG_HOME = join(root, "config")
  process.env.XDG_CACHE_HOME = join(root, "cache")
  process.env.XDG_STATE_HOME = join(root, "state")
  return root
}

logger.log("app starting", {
  version: app.getVersion(),
  packaged: app.isPackaged,
  onboardingTest: Boolean(onboardingTestRoot),
})

setupApp()

// 监听 defaultSession 的 will-download:仅观察(不 setSavePath / 不 cancel),
// 让 Electron 走默认保存对话框;下载 done 后把保存路径经 IPC 推给触发它的渲染进程。
// 渲染层可凭 payload.url 自行判断是否为「SDK 触发」的下载。
function setupDownloadInterceptor() {
  session.defaultSession.on("will-download", (_event: Event, item: DownloadItem, webContents: WebContents) => {
    const url = item.getURL()
    const filename = item.getFilename()
    logger.log("download started", { url, filename })

    item.once("done", (_e: Event, state: "completed" | "cancelled" | "interrupted") => {
      const path = state === "completed" ? item.getSavePath() : null
      logger.log("download done", { url, filename, state, path })
      if (webContents.isDestroyed()) return
      webContents.send("download-save-path", { url, filename, path, state })
    })
  })
}

function setupApp() {
  ensureLoopbackNoProxy()
  useEnvProxy()
  app.commandLine.appendSwitch("proxy-bypass-list", "<-loopback>")
  if (!app.isPackaged) app.commandLine.appendSwitch("remote-debugging-port", "9222")

  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }

  preferAppEnv(app.getPath("userData"))
  pendingDeepLinks.push(...process.argv.filter((arg) => parseSharedSessionLink(arg)))

  // macOS shell 探测可能覆盖 proxy 环境变量,补注一次确保 Node.js HTTP agent 读到代理
  useEnvProxy()

  app.on("second-instance", (_event: Event, argv: string[]) => {
    const urls = argv.filter((arg: string) => arg.startsWith("opencode://") || parseSharedSessionLink(arg))
    if (urls.length) {
      logger.log("deep link received via second-instance", { urls })
      emitDeepLinks(urls)
    }
    focusMainWindow()
  })

  app.on("open-url", (event: Event, url: string) => {
    event.preventDefault()
    logger.log("deep link received via open-url", { url })
    emitDeepLinks([url])
    focusMainWindow()
  })

  app.on("before-quit", () => {
  // jk-j60099994-replace-with-index-3-start
    cancelLogin()
    stopTokenExpirationCheck()
    stopTokenRefresh()
  // jk-j60099994-replace-with-index-3-end
    void killSidecar()
  })

  app.on("will-quit", () => {
    // fastui dev server 由主进程持有,退出时统一清理(SPEC-DES-004 §3.8)——
    // 没有数量上限,不清理的话设计师做几个页面就会留下一堆常驻 webpack,每个吃数百 MB
    FastuiDevServer.stopAll()
    void killSidecar()
  })

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      void killSidecar().finally(() => app.exit(0))
    })
  }

  void app.whenReady().then(async () => {
    // v1 明文代理配置迁移为 v2 加密格式;ready 前 useEnvProxy 解不了密,这里补注入
    migrateProxyConfigToV2()
    useEnvProxy()
    await session.defaultSession.setProxy({
      mode: "system"
    });
    setupDownloadInterceptor()
    if (!TEST_ONBOARDING && !SKIP_MIGRATION && !(TEST_USER_DATA && !process.env.OCTO_TEST_MIGRATION_SOURCE)) {
      migrateAppId()
      migrate()
    }
    // 存储模式要在 deploy 之前解析:deploy 的目标目录跟随 octoConfigDir()(即 sidecar
    // 实际读到的 XDG_CONFIG_HOME)。必须放在 migrateAppId/migrate 之后 —— fallback
    // 会在 userData 里建目录,先跑会让 migrateAppId 误判"已有内容"而跳过 Tauri 迁移。
    const userDataPath = app.getPath("userData")
    const storage = resolveDesktopStorage(userDataPath)
    setActiveStorage(storage)
    if (!TEST_ONBOARDING && !SKIP_MIGRATION) {
      // 必须在 deploySkillsJson 之前:它的 merge 逻辑要读目标目录现有 skills.json,
      // 先迁移才能保住用户已有的 skill 配置
      migrateLegacyOctoConfig({ rescueDir: join(userDataPath, "xdg-config", "octo") })
      deploySkillsJson()
      deployBuiltinSkills()
      deployProtoTools()
      await deployResourceLibraryScripts()
      deployRipgrep()
    }
    app.setAsDefaultProtocolClient("opencode")
    const shareScheme = CHANNEL === "beta" ? "octo-agent-beta" : "octo-agent"
    if (process.defaultApp && process.argv[1]) {
      app.setAsDefaultProtocolClient(shareScheme, process.execPath, [resolve(process.argv[1])])
    } else {
      app.setAsDefaultProtocolClient(shareScheme)
    }
    registerRendererProtocol()
    registerLocalProtocol()
    setDockIcon()
    nativeTheme.on("updated", () => setDockIcon())
    if (process.platform === "darwin") {
      systemPreferences.subscribeNotification("AppleInterfaceThemeChangedNotification", () => setDockIcon())
    }
    startPreviewServer()
    // fastui 预览(SPEC-DES-004):先收掉上次崩溃遗留的 dev server,再开始响应 skill 的起服务请求
    void FastuiDevServer.cleanupOrphans()
      .catch((error) => console.warn("[fastui] 清理遗留 dev server 失败", error))
      .finally(() => FastuiDevServer.startRequestWatcher())
    setupAutoUpdater()
    powerMonitor.on("resume", () => {
      BrowserWindow.getAllWindows().forEach((win) => win.webContents.send("power-resume"))
    })
    await initialize(storage)
  })
}

function useSystemCertificates() {
  try {
    setDefaultCACertificates([...new Set([...getCACertificates("default"), ...getCACertificates("system")])])
  } catch (error) {
    logger.warn("failed to load system certificates", error)
  }
}

function useEnvProxy() {
  // 先注入 ~/.config/octo/proxy_config.json 的代理，再 setGlobalProxyFromEnv()：
  // 后者读取调用时刻的 env，顺序反了首次调用就是 no-op（旧实现依赖 setupApp 补调第二次）
  const config = readProxyConfig()
  if (config) {
    if (isProxyConfigV2(config)) {
      // v2 加密存储:safeStorage 需 app ready。ready 前只补 no_proxy(不含敏感信息),
      // 凭据由 whenReady 里的 migrateProxyConfigToV2 + useEnvProxy 补注入;
      // ready 后再调用本函数(如 sidecar spawn 的 configureEnv)会走解密注入,不清空已有值
      if (config.no_proxy) {
        process.env.no_proxy = config.no_proxy
        process.env.NO_PROXY = config.no_proxy
      }
      const resolved = isProxyEncryptionAvailable() ? resolveProxyEnv() : null
      if (resolved?.httpProxy) {
        for (const key of ["http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY"] as const) {
          process.env[key] = resolved.httpProxy
        }
      } else if (!process.env.http_proxy) {
        logger.log("octo proxy config (v2 encrypted) pending app ready to decrypt", {
          file: proxyConfigFile(),
          host: `${config.host}:${config.port}`,
          no_proxy: config.no_proxy,
        })
      }
    } else {
      for (const key of ["http_proxy", "https_proxy", "no_proxy"] as const) {
        const value = config[key]
        if (!value) continue
        process.env[key] = value
        process.env[key.toUpperCase()] = value
      }
      logger.log("octo proxy config loaded", {
        file: proxyConfigFile(),
        http_proxy: maskProxyUrl(config.http_proxy),
        https_proxy: maskProxyUrl(config.https_proxy),
        no_proxy: config.no_proxy,
      })
    }
  }

  try {
    // Electron 42 runs Node 24.15.0 (Electron 41.2 为 24.14.1，均含该 API)。
    ;(http as any).setGlobalProxyFromEnv()
  } catch (error) {
    logger.warn("failed to load proxy environment", error)
  }
}

function emitDeepLinks(urls: string[]) {
  if (urls.length === 0) return
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()) {
    sendDeepLinks(mainWindow, urls)
    return
  }
  pendingDeepLinks.push(...urls)
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.show()
  mainWindow.focus()
  mainWindow.webContents.send("app-reopen")
}

function setInitStep(step: InitStep) {
  initStep = step
  logger.log("init step", { step })
  initEmitter.emit("step", step)
}

async function initialize(storage: DesktopStorage) {
  const userDataPath = app.getPath("userData")
  const needsMigration = !sqliteFileExists(storage)
  let overlay: BrowserWindow | null = null

  const port = await getSidecarPort()
  const hostname = "127.0.0.1"
  const url = `http://${hostname}:${port}`
  const password = randomUUID()

  sidecarSpawnConfig = { hostname, port, password }

  const startSidecar = (spawnStorage: DesktopStorage) =>
    spawnLocalServer(
      hostname,
      port,
      password,
      () => {
        ensureLoopbackNoProxy()
        useEnvProxy()
      },
      {
        needsMigration: !sqliteFileExists(spawnStorage),
        storage: spawnStorage,
        userDataPath,
        onSqliteProgress: (progress) => initEmitter.emit("sqlite", progress),
        onStdout: (message) => logger.log("sidecar stdout", { message }),
        onStderr: (message) => logger.warn("sidecar stderr", { message }),
        onExit: handleSidecarExit,
        onScheduleResource: (directory, sessionID, uri, name) => downloadScheduleResource(directory, sessionID, uri, name),
      },
    )
  startSidecarFn = startSidecar

  const loadingTask = (async () => {
    logger.log("sidecar connection started", { url })

    initEmitter.on("sqlite", (progress: SqliteMigrationProgress) => {
      setInitStep({ phase: "sqlite_waiting" })
      if (overlay) sendSqliteMigrationProgress(overlay, progress)
      if (mainWindow) sendSqliteMigrationProgress(mainWindow, progress)
    })

    logger.log("spawning sidecar", {
      url,
      storageMode: storage.mode,
      storageReason: storage.reason,
      configHome: octoConfigDir(storage),
      configHomeOverridden: Boolean(storage.env.XDG_CONFIG_HOME),
    })
    const { listener, health } = await startSidecar(storage).catch((error) => {
      if (!shouldRetryWithAppDataFallback(error, storage)) throw error

      persistAppDataFallback()
      const fallbackStorage = createAppDataFallbackStorage(userDataPath, serializeError(error).message)
      setActiveStorage(fallbackStorage)
      // 数据也搬:此路径只认 sqlite_cantopen 族错误(锁住/权限坏,非损坏),copy 只需
      // 读权限、新副本默认可写 —— 权限坏的场景 fallback 带着用户数据起;锁住则 copy
      // 失败仅警告,行为与之前一致。global.ts mkdir 容错后,此重试路径从「mkdir 崩溃
      // 无上报」变为可达,DB/登录态不搬会留在 legacy 位置不可见
      copyLegacyDataIfMissing(storage, fallbackStorage)
      logger.warn("retrying sidecar with app data storage", {
        storageMode: fallbackStorage.mode,
        storageReason: fallbackStorage.reason,
        configHomeOverridden: Boolean(fallbackStorage.env.XDG_CONFIG_HOME),
      })
      // 覆盖激活时,把 ~/.config/octo 的用户内容迁到新配置目录并重新部署内置 skill,
      // 否则 server 扫描目录为空(启动早期 deploy 已落在旧目录)
      if (fallbackStorage.env.XDG_CONFIG_HOME) {
        migrateLegacyOctoConfig()
        deploySkillsJson()
        deployBuiltinSkills()
      }
      return startSidecar(fallbackStorage)
    })
    server = listener
    // 导出代码包要问 server 要 skill 的实际位置(fastui-export.ts `skillDirFromServer`):
    // 自己算 `<octoConfig>/skill/` 会和 server 实际扫描目录对不上。重启成功后由
    // restartSidecar 重新设置。
    FastuiExport.setServerInfo({ url, username: "opencode", password })
    SkillRefresh.setSkillRefreshServerInfo({ url, username: "opencode", password })
    // D-SEC-6-4①:当前工作区根由主进程自己向 sidecar 查 GET /project 推导(文件类 IPC 的允许根)
    setWorkspaceRootsServerInfo({ url, username: "opencode", password })
    serverReady.resolve({
      url,
      username: "opencode",
      password,
    })

    await Promise.race([
      health.wait,
      delay(30_000).then(() => {
        throw new Error("Sidecar health check timed out")
      }),
    ]).catch((error) => {
      logger.error("sidecar health check failed", error)
    })

    logger.log("loading task finished")
  })()

  if (needsMigration) {
    const show = await Promise.race([loadingTask.then(() => false), delay(1_000).then(() => true)])
    if (show) {
      overlay = createLoadingWindow()
      await delay(1_000)
    }
  }

  try {
    await loadingTask
  } catch (error) {
    logger.error("initialize failed", error)
    overlay?.close()
    overlay = null
    await dialog.showMessageBox({
      type: "error",
      title: "Startup Error",
      message: `Failed to start the application: ${error instanceof Error ? error.message : String(error)}`,
    })
    app.exit(1)
    return
  }

  // jk-j60099994-replace-with-60062650-desktop-main-index-2-start
  // jk-j60099994-replace-with-60062650-desktop-main-index-2-end
  
  setInitStep({ phase: "done" })

  if (overlay) {
    // Safety timeout: if loading window never calls loadingWindowComplete, force-continue after 15s
    await Promise.race([
      loadingComplete.promise,
      delay(15_000).then(() => {
        logger.warn("loading window did not complete in time, forcing continue")
      }),
    ])
  }

  mainWindow = createMainWindow()
  wireMenu()


  overlay?.close()
}

function wireMenu() {
  if (!mainWindow) return
  createMenu({
    trigger: (id) => mainWindow && sendMenuCommand(mainWindow, id),
    checkForUpdates: () => {
      void checkForUpdates(true).catch((error) => {
        logger.error("menu update failed", error)
        dialog.showMessageBoxSync({
          type: "warning",
          title: "软件更新",
          message: "暂时无法完成更新，请稍后再试。",
          buttons: ["知道了"],
        })
      })
    },
    reload: () => mainWindow?.reload(),
    relaunch: () => {
      void killSidecar().finally(() => {
        app.relaunch()
        app.exit(0)
      })
    },
  })
}

const downloadScheduleResource = registerIpcHandlers({
  killSidecar: () => killSidecar(),
  awaitInitialization: async (sendStep) => {
    sendStep(initStep)
    const listener = (step: InitStep) => sendStep(step)
    initEmitter.on("step", listener)
    try {
      logger.log("awaiting server ready")
      const res = await serverReady.promise
      logger.log("server ready", { url: res.url })
      return res
    } finally {
      initEmitter.off("step", listener)
    }
  },
  getWindowConfig: () => ({ updaterEnabled: UPDATER_ENABLED }),
  consumeInitialDeepLinks: () => pendingDeepLinks.splice(0),
  getDefaultServerUrl: () => getDefaultServerUrl(),
  setDefaultServerUrl: (url) => setDefaultServerUrl(url),
  getWslConfig: () => Promise.resolve(getWslConfig()),
  setWslConfig: (config: WslConfig) => setWslConfig(config),
  getDisplayBackend: async () => null,
  setDisplayBackend: async () => undefined,
  parseMarkdown: async (markdown) => parseMarkdown(markdown),
  checkAppExists: (appName) => checkAppExists(appName),
  wslPath: async (path, mode) => wslPath(path, mode),
  resolveAppPath: async (appName) => resolveAppPath(appName),
  loadingWindowComplete: () => loadingComplete.resolve(),
  runUpdater: async (alertOnFail) => checkForUpdates(alertOnFail),
  checkUpdate: async () => checkUpdate(),
  checkUpdateReadiness: () => updateReadiness(),
  installUpdate: async () => installUpdate(),
  setBackgroundColor: (color) => setBackgroundColor(color),
  // jk-j60099994-replace-with-index-2-start
  startLogin: async () => {
    if (!mainWindow) throw new Error("主窗口不存在")
    return startLogin(mainWindow)
  },
  cancelLogin: async () => {
    cancelLogin()
    return true
  },
  stopTokenExpirationCheck: () => {
    cancelLogin()
    stopTokenExpirationCheck()
    stopTokenRefresh()
  },
  checkAuthReady: () => {
    if (!mainWindow || mainWindow.isDestroyed()) return Promise.resolve({ loginRequired: false })
    return checkAuthOnStartup(mainWindow).catch((error) => {
      logger.error("auth startup check failed", error)
      throw error
    })
  },
  // jk-j60099994-replace-with-index-2-end
  // jk-j60099994-replace-with-60062650-desktop-main-index-1-start
  // jk-j60099994-replace-with-60062650-desktop-main-index-1-end
})

async function killSidecar() {
  sidecarIntentionalStop = true
  if (sidecarRestartTimer) {
    clearTimeout(sidecarRestartTimer)
    sidecarRestartTimer = null
  }
  cancelSidecarUptimeReset()
  if (!server) return
  const current = server
  server = null
  await current.stop()
}

function cancelSidecarUptimeReset() {
  if (!sidecarUptimeResetTimer) return
  clearTimeout(sidecarUptimeResetTimer)
  sidecarUptimeResetTimer = null
}

function handleSidecarExit(code: number) {
  logger.warn("sidecar exited", { code })
  // server 没了就别再问它要 skill 位置 —— 留着会让每次导出白等一个查询超时
  FastuiExport.setServerInfo(null)
  SkillRefresh.setSkillRefreshServerInfo(null)
  setWorkspaceRootsServerInfo(null)
  // uptime 窗口已中断,旧 reset timer 不取消的话会在 crash 序列中途清零计数,
  // 耗尽保护被 ~45s 周期的 crash loop 无限绕过(E2E 实测踩过)
  cancelSidecarUptimeReset()
  scheduleSidecarRestart()
}

function scheduleSidecarRestart() {
  if (sidecarIntentionalStop) return
  // 去重:spawn 未就绪即退出的场景下,onExit 回调与 spawn promise 的 rejection 会先后到达
  if (sidecarRestartTimer) return
  // server 为 null 说明初始 spawn 从未就绪,属 initialize 的既有错误路径(弹窗+exit)管辖
  if (!server) return
  if (sidecarRestartAttempts >= SIDECAR_RESTART_DELAYS_MS.length) {
    void promptSidecarRelaunch()
    return
  }
  const delayMs = SIDECAR_RESTART_DELAYS_MS[sidecarRestartAttempts]
  sidecarRestartAttempts++
  sidecarRestartTimer = setTimeout(() => {
    sidecarRestartTimer = null
    void restartSidecar()
  }, delayMs)
}

async function restartSidecar() {
  const cfg = sidecarSpawnConfig
  const storage = getActiveStorage()
  if (sidecarIntentionalStop || !cfg || !storage || !startSidecarFn) return
  logger.warn("restarting sidecar", {
    attempt: sidecarRestartAttempts,
    url: `http://${cfg.hostname}:${cfg.port}`,
  })
  try {
    const { listener, health } = await startSidecarFn(storage)
    // spawn 期间用户可能正在退出应用(killSidecar 已置位),别把 sidecar 复活出来
    if (sidecarIntentionalStop) {
      await listener.stop().catch(() => {})
      return
    }
    server = listener
    FastuiExport.setServerInfo({
      url: `http://${cfg.hostname}:${cfg.port}`,
      username: "opencode",
      password: cfg.password,
    })
    SkillRefresh.setSkillRefreshServerInfo({
      url: `http://${cfg.hostname}:${cfg.port}`,
      username: "opencode",
      password: cfg.password,
    })
    setWorkspaceRootsServerInfo({
      url: `http://${cfg.hostname}:${cfg.port}`,
      username: "opencode",
      password: cfg.password,
    })
    health.wait.catch((error) => logger.error("sidecar health check failed after restart", error))
    // 稳定运行满窗口后清零计数,慢速 crash-loop 仍有界(3 次/窗口)。先取消旧 timer:
    // 不取消的话每代重启各留一个,更早世代的会在 crash 序列中途清零计数
    cancelSidecarUptimeReset()
    sidecarUptimeResetTimer = setTimeout(() => {
      sidecarUptimeResetTimer = null
      sidecarRestartAttempts = 0
    }, SIDECAR_RESTART_UPTIME_RESET_MS)
  } catch (error) {
    logger.error("sidecar restart failed", error)
    scheduleSidecarRestart()
  }
}

async function promptSidecarRelaunch() {
  if (sidecarIntentionalStop) return
  // 耗尽路径没有 timer 去重:spawn rejection 与 onExit 会先后走到这里,只弹一次
  if (sidecarRelaunchPromptShown) return
  sidecarRelaunchPromptShown = true
  const result = await dialog.showMessageBox({
    type: "error",
    title: "Server Error",
    message: "The background server stopped unexpectedly and could not be restarted.",
    detail: "Relaunch the app to recover.",
    buttons: ["Relaunch", "Ignore"],
    defaultId: 0,
  })
  if (result.response === 0) {
    await killSidecar().finally(() => {
      app.relaunch()
      app.exit(0)
    })
  }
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

async function getSidecarPort() {
  const fromEnv = process.env.OCTO_PORT
  if (fromEnv) {
    const parsed = Number.parseInt(fromEnv, 10)
    if (!Number.isNaN(parsed)) return parsed
  }

  return await new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (typeof address !== "object" || !address) {
        server.close()
        reject(new Error("Failed to get port"))
        return
      }
      const port = address.port
      server.close(() => resolve(port))
    })
  })
}

function sqliteFileExists(storage: DesktopStorage) {
  if (process.env.OCTO_DB === ":memory:") return true
  if (storage.databasePath === ":memory:") return true
  return existsSync(storage.databasePath)
}

function serializeError(error: unknown) {
  if (error instanceof Error) return { message: error.message, stack: error.stack }
  return { message: String(error) }
}

function sendUpdateProgress(progress: UpdateProgress) {
  BrowserWindow.getAllWindows().forEach((win) => win.webContents.send("update-download-progress", progress))
}

function setupAutoUpdater() {
  if (!UPDATER_ENABLED) return
  autoUpdater.logger = logger
  autoUpdater.channel = "latest"
  autoUpdater.allowPrerelease = false
  autoUpdater.allowDowngrade = false
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.on("download-progress", (progress) => {
    sendUpdateProgress(progress.percent)
  })
  logger.log("auto updater configured", {
    channel: autoUpdater.channel,
    allowPrerelease: autoUpdater.allowPrerelease,
    allowDowngrade: autoUpdater.allowDowngrade,
    currentVersion: app.getVersion(),
  })
}

let availableUpdateVersion: string | undefined
let availableUpdateReleaseNotes: string | undefined
let availableUpdateForceUpdate = false
let downloadedUpdateVersion: string | undefined

async function downloadUpdate(version: string) {
  await autoUpdater.downloadUpdate()
  logger.log("update download completed", { version })
  downloadedUpdateVersion = version
}

async function checkUpdate(download = false) {
  if (!UPDATER_ENABLED) return { updateAvailable: false }
  logger.log("checking for updates", {
    currentVersion: app.getVersion(),
    channel: autoUpdater.channel,
    allowPrerelease: autoUpdater.allowPrerelease,
    allowDowngrade: autoUpdater.allowDowngrade,
  })
  try {
    const result = await autoUpdater.checkForUpdates()
    const updateInfo = result?.updateInfo
    const forceUpdate = updateInfo !== undefined && "forceUpdate" in updateInfo && updateInfo.forceUpdate === true
    const releaseNotes = normalizeReleaseNotes(updateInfo?.releaseNotes)
    logger.log("update metadata fetched", {
      releaseVersion: updateInfo?.version ?? null,
      releaseDate: updateInfo?.releaseDate ?? null,
      releaseName: updateInfo?.releaseName ?? null,
      releaseNotes: releaseNotes ?? null,
      forceUpdate,
      files: updateInfo?.files?.map((file) => file.url) ?? [],
    })
    const version = result?.updateInfo?.version
    if (
      result?.isUpdateAvailable === false ||
      !version ||
      !semver.valid(version) ||
      !semver.gt(version, app.getVersion())
    ) {
      logger.log("no update available", {
        reason: "release version is not newer than current version",
        currentVersion: app.getVersion(),
        releaseVersion: version ?? null,
      })
      return { updateAvailable: false }
    }
    logger.log("update available", { version })
    if (downloadedUpdateVersion !== version) downloadedUpdateVersion = undefined
    availableUpdateVersion = version
    availableUpdateReleaseNotes = releaseNotes
    availableUpdateForceUpdate = forceUpdate
    if (download) {
      await downloadUpdate(version)
    }
    return { updateAvailable: true, version, releaseNotes, forceUpdate }
  } catch (error) {
    logger.error("update check failed", error)
    if (downloadedUpdateVersion) {
      return { updateAvailable: true, version: downloadedUpdateVersion, releaseNotes: availableUpdateReleaseNotes, forceUpdate: availableUpdateForceUpdate }
    }
    return { updateAvailable: false, failed: true }
  }
}

async function installUpdate(): Promise<import("../preload/types").UpdateIssue | undefined> {
  const before = await updateReadiness()
  if (!before.ready) return "busy"
  if (!downloadedUpdateVersion && availableUpdateVersion) {
    logger.log("downloading update before install", { version: availableUpdateVersion })
    sendUpdateProgress(0)
    const downloaded = await downloadUpdate(availableUpdateVersion).then(() => true).catch((error: unknown) => {
      logger.error("update download failed", error)
      return false
    })
    if (!downloaded) return "download"
  }
  if (!downloadedUpdateVersion) {
    logger.log("install update skipped", {
      reason: "no downloaded update ready",
    })
    return "unknown"
  }
  logger.log("installing downloaded update", {
    version: downloadedUpdateVersion,
  })
  sendUpdateProgress("checking")
  const after = await updateReadiness()
  if (!after.ready) return "busy"
  sendUpdateProgress("installing")
  if (autoUpdater instanceof WindowsUpdater) {
    const started = await autoUpdater.launchInstaller().then(() => true).catch((error: unknown) => {
      logger.error("update install failed", error)
      if (!autoUpdater.hasInstaller) downloadedUpdateVersion = undefined
      return false
    })
    if (!started) return "install"
    await killSidecar().catch((error: unknown) => logger.error("sidecar shutdown failed", error))
    electronUpdater.emit("before-quit-for-update")
    app.quit()
    return
  }
  return killSidecar().then(() => {
    autoUpdater.quitAndInstall(true, true)
    return undefined
  }).catch((error: unknown) => {
    logger.error("update install failed", error)
    return "install" as const
  })
}

function updateReadiness() {
  return checkUpdateReadiness(sidecarSpawnConfig ? {
    url: `http://${sidecarSpawnConfig.hostname}:${sidecarSpawnConfig.port}`,
    username: "opencode",
    password: sidecarSpawnConfig.password,
  } : undefined)
}

async function checkForUpdates(alertOnFail: boolean) {
  if (!UPDATER_ENABLED) return
  logger.log("checkForUpdates invoked", { alertOnFail })
  const result = await checkUpdate(true)
  if (!result.updateAvailable) {
    if (result.failed) {
      logger.log("no update decision", { reason: "update check failed" })
      if (!alertOnFail) return
      await dialog.showMessageBox({
        type: "warning",
        message: "暂时无法检查更新，请稍后再试。",
        title: "检查更新",
        buttons: ["知道了"],
      })
      return
    }

    logger.log("no update decision", { reason: "already up to date" })
    if (!alertOnFail) return
    await dialog.showMessageBox({
      type: "info",
      message: "当前已是最新版本。",
      title: "检查更新",
      buttons: ["知道了"],
    })
    return
  }

  const response = await dialog.showMessageBox({
    type: "info",
    message: `新版本（${result.version}）已下载，现在重启应用完成更新吗？`,
    title: "软件更新",
    buttons: ["立即重启", "以后再说"],
    defaultId: 0,
    cancelId: 1,
  })
  logger.log("update prompt response", {
    version: result.version ?? null,
    restartNow: response.response === 0,
  })
  if (response.response === 0) {
    const issue = await installUpdate().catch((error: unknown) => {
      logger.error("update failed", error)
      return "unknown" as const
    })
    if (issue) {
      await dialog.showMessageBox({
        type: "warning",
        title: "软件更新",
        message: {
          busy: "还有任务正在进行，等任务结束后就可以更新了。",
          download: "更新包下载未完成，请检查网络后重试。",
          install: "更新包已下载，请稍后再试。",
          unknown: "暂时无法完成更新，请稍后再试。",
        }[issue],
        buttons: ["知道了"],
      })
    }
  }
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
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
