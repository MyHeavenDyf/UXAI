import { execFile, spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs"
import { createServer } from "node:net"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron"
import log from "electron-log/main.js"
import { getStore } from "./store"
import type { DesignHubStatus } from "../preload/types"

let child: ChildProcess | null = null
let hubUrl: string | null = null
let hubWindow: BrowserWindow | null = null
let starting: Promise<DesignHubStatus> | null = null
let lastError: string | undefined

function resolveHubDir(): string | null {
  const store = getStore()
  const stored = store.get("designHub.dir")
  const candidates = [
    process.env.OCTO_DESIGN_HUB_DIR,
    typeof stored === "string" ? stored : undefined,
    app.isPackaged ? join(process.resourcesPath, "design-hub") : undefined,
    join(app.getAppPath(), "resources", "design-hub"),
    join(process.cwd(), "resources", "design-hub"),
    app.isPackaged ? undefined : join(app.getAppPath(), "../../../ICT-Design-Hub-v1.0"),
    app.isPackaged ? undefined : join(homedir(), "code", "ICT-Design-Hub-v1.0"),
  ]
  return candidates.find((dir): dir is string => Boolean(dir) && existsSync(join(dir!, "server.js"))) ?? null
}

// 团队默认数据仓库：未显式配置数据目录且本机还没有该仓库时，首次启动自动 clone，
// 之后由 Hub 内的 sync.js 负责 pull / commit / push。可用 OCTO_DESIGN_HUB_REPO 覆盖
// （设为空 / off / none 可关闭自动 clone，使用纯本机目录）。
const DEFAULT_DATA_REPO = "https://gitee.com/anyexiake/ccae-data-store.git"
const GIT_CLONE_TIMEOUT = 120_000

function hasExplicitDataDir(): boolean {
  const stored = getStore().get("designHub.dataDir")
  return Boolean(process.env.OCTO_DESIGN_HUB_DATA || (typeof stored === "string" && stored))
}

function resolveDataRepo(): string | null {
  const stored = getStore().get("designHub.repoUrl")
  const value =
    process.env.OCTO_DESIGN_HUB_REPO ?? (typeof stored === "string" && stored ? stored : undefined) ?? DEFAULT_DATA_REPO
  const trimmed = value.trim()
  if (!trimmed || /^(off|none|0|false)$/i.test(trimmed)) return null
  return trimmed
}

function resolveDataDir(): string {
  const store = getStore()
  const stored = store.get("designHub.dataDir")
  return (
    process.env.OCTO_DESIGN_HUB_DATA ||
    (typeof stored === "string" && stored ? stored : undefined) ||
    join(app.getPath("userData"), "design-hub-data")
  )
}

function runGit(args: string[], timeout: number): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      {
        timeout,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        maxBuffer: 10 * 1024 * 1024,
      },
      (error, _stdout, stderr) => {
        if (!error) return resolve()
        const detail = String(stderr || error.message || error)
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(-3)
          .join(" ")
        reject(new Error(detail || "git 命令失败"))
      },
    )
  })
}

async function ensureDataDirReady(): Promise<string> {
  const dir = resolveDataDir()
  const gitDir = join(dir, ".git")
  if (existsSync(gitDir) || hasExplicitDataDir()) {
    mkdirSync(dir, { recursive: true })
    return dir
  }
  const repo = resolveDataRepo()
  if (!repo) {
    mkdirSync(dir, { recursive: true })
    return dir
  }
  // 先 clone 到临时目录，成功后再替换目标目录；已有非 Git 的本地数据（例如样例数据）
  // 会重命名保留为备份，避免误删。clone 失败则退回纯本机模式，不阻塞 Hub 启动。
  const staging = `${dir}.clone-${Date.now()}`
  let backup: string | null = null
  try {
    mkdirSync(dirname(dir), { recursive: true })
    rmSync(staging, { recursive: true, force: true })
    log.log("[design-hub] cloning data repository for first launch", { repo, dir })
    await runGit(["clone", "--quiet", repo, staging], GIT_CLONE_TIMEOUT)
    if (existsSync(dir)) {
      backup = `${dir}.local-${Date.now()}`
      renameSync(dir, backup)
    }
    try {
      renameSync(staging, dir)
    } catch (error) {
      if (backup) {
        try {
          renameSync(backup, dir)
          backup = null
        } catch {}
      }
      throw error
    }
    log.log("[design-hub] data repository ready", { dir, backup })
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    log.warn("[design-hub] auto clone data repository failed, falling back to local dir", {
      repo,
      dir,
      error: error instanceof Error ? error.message : String(error),
    })
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  }
  return dir
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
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

async function waitReady(url: string, timeoutMs = 15_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline && child) {
    try {
      const response = await fetch(url + "/db", { signal: AbortSignal.timeout(1500) })
      if (response.ok) return true
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return false
}

export function getDesignHubStatus(): DesignHubStatus {
  return {
    running: Boolean(child && hubUrl),
    url: hubUrl,
    dir: resolveHubDir(),
    dataDir: resolveDataDir(),
    error: lastError,
  }
}

export async function startDesignHub(): Promise<DesignHubStatus> {
  if (child && hubUrl) return getDesignHubStatus()
  if (starting) return starting
  starting = (async () => {
    const dir = resolveHubDir()
    if (!dir) {
      lastError = "未找到 ICT Design Hub 运行时目录，请重新安装或设置 OCTO_DESIGN_HUB_DIR"
      log.warn("[design-hub] runtime directory not found")
      return getDesignHubStatus()
    }
    try {
      const port = await getFreePort()
      const dataDir = await ensureDataDirReady()
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        PORT: String(port),
        HUB_DATA: dataDir,
      }
      delete env.HUB_BUCKET
      const proc = spawn(process.execPath, [join(dir, "server.js")], {
        cwd: dir,
        env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      })
      child = proc
      proc.stdout?.on("data", (chunk: Buffer) => log.log("[design-hub] stdout", chunk.toString().trimEnd()))
      proc.stderr?.on("data", (chunk: Buffer) => log.warn("[design-hub] stderr", chunk.toString().trimEnd()))
      proc.on("error", (error) => log.warn("[design-hub] spawn error", error))
      proc.on("exit", (code) => {
        log.log("[design-hub] server exited", { code })
        if (child === proc) {
          child = null
          hubUrl = null
        }
      })
      const url = `http://127.0.0.1:${port}`
      const ready = await waitReady(url)
      if (!ready) {
        lastError = "ICT Design Hub 服务启动超时"
        log.warn("[design-hub] server did not become ready", { dir, dataDir, port })
        if (child === proc) {
          child = null
          hubUrl = null
        }
        try {
          proc.kill()
        } catch {}
        return getDesignHubStatus()
      }
      hubUrl = url
      lastError = undefined
      log.log("[design-hub] server ready", { url, dir, dataDir })
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      log.warn("[design-hub] start failed", error)
    }
    return getDesignHubStatus()
  })()
  try {
    return await starting
  } finally {
    starting = null
  }
}

export function stopDesignHub() {
  const proc = child
  child = null
  hubUrl = null
  if (!proc || proc.killed) return
  try {
    proc.kill()
  } catch {}
}

export async function openDesignHubWindow(): Promise<DesignHubStatus> {
  const status = await startDesignHub()
  if (!status.url) return status
  if (hubWindow && !hubWindow.isDestroyed()) {
    if (hubWindow.webContents.getURL() !== status.url && status.url) {
      await hubWindow.loadURL(status.url)
    }
    hubWindow.show()
    hubWindow.focus()
    return status
  }
  const win = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    title: "ICT Design Hub",
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  hubWindow = win
  win.once("ready-to-show", () => win.show())
  win.on("closed", () => {
    if (hubWindow === win) hubWindow = null
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: "deny" }
  })
  await win.loadURL(status.url)
  return status
}

export async function chooseDesignHubDataDir(): Promise<DesignHubStatus> {
  const options: Electron.OpenDialogOptions = {
    title: "选择 ICT Design Hub 数据目录",
    buttonLabel: "使用此目录",
    defaultPath: existsSync(resolveDataDir()) ? resolveDataDir() : homedir(),
    properties: ["openDirectory", "createDirectory"],
  }
  const result =
    hubWindow && !hubWindow.isDestroyed()
      ? await dialog.showOpenDialog(hubWindow, options)
      : await dialog.showOpenDialog(options)
  if (result.canceled || !result.filePaths[0]) return getDesignHubStatus()
  const dataDir = result.filePaths[0]
  getStore().set("designHub.dataDir", dataDir)
  if (!existsSync(join(dataDir, ".git"))) {
    await dialog.showMessageBox({
      type: "info",
      title: "ICT Design Hub",
      message: "所选目录不是 Git 仓库",
      detail:
        "将作为纯本机数据目录使用。如需 GitHub 多人同步，请选择已克隆的数据仓库根目录（目录内应包含 .git）。",
    })
  }
  stopDesignHub()
  if (starting) await starting.catch(() => {})
  const status = await startDesignHub()
  if (status.url && hubWindow && !hubWindow.isDestroyed()) {
    await hubWindow.loadURL(status.url)
  }
  return status
}

export function registerDesignHubIpc() {
  ipcMain.handle("design-hub:status", () => getDesignHubStatus())
  ipcMain.handle("design-hub:start", () => startDesignHub())
  ipcMain.handle("design-hub:open", () => openDesignHubWindow())
  ipcMain.handle("design-hub:stop", () => {
    stopDesignHub()
    return getDesignHubStatus()
  })
  ipcMain.handle("design-hub:choose-data-dir", () => chooseDesignHubDataDir())
}
