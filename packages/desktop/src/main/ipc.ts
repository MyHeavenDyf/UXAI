import { isSafePathSegment, sanitizeSessionSegment } from "./ipc-path-guards"
import { IpcPathDenied, assertPathUnderRoot, assertRemoteHttpUrl } from "./ipc-file-guard"
import {
  POWERSHELL_EXPAND_ARCHIVE_COMMAND,
  assertAllowedOpenApp,
  assertExternalLinkUrl,
  assertOpenPathTarget,
  powershellExpandArchiveEnv,
} from "./ipc-process-guard"
import { currentWorkspaceRoots, isPlausibleWorkspaceRoot } from "./workspace-roots"
import {
  authorizeDialogDirectory,
  authorizeDialogFile,
  authorizedRootsFile,
  fileAccessRoots,
  trustedWorkspaceRoots,
} from "./file-access-roots"
import { execFile, execFileSync, execSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync, cpSync, readdirSync, statSync, globSync, createWriteStream } from "node:fs"
// lstat 用 fs/promises 版(异步,handler 本就 async):避免把 lstatSync 加到上面那条被 jk 标记
// 包裹的 fs import 行上 —— 内网合并时该行常冲突,曾把我们加的 lstatSync 吃掉致 ReferenceError。
import { mkdir, readFile, writeFile, lstat, stat, unlink, rm, copyFile, rename } from "node:fs/promises"
import * as http from "node:http"
import { dirname, extname, join, basename, resolve as resolvePath, sep, isAbsolute } from "node:path"
import { homedir, networkInterfaces } from "node:os"
import { pathToFileURL, fileURLToPath } from "node:url"
import archiver from "archiver"
import { shellPath } from "shell-path"
// jk-j60099994-replace-with-dyf-bridge-ipc-import-jsonc-start
import { applyEdits, modify } from "jsonc-parser"
// jk-j60099994-replace-with-dyf-bridge-ipc-import-jsonc-end
import { BrowserWindow, Notification, app, clipboard, dialog, ipcMain, shell, net, systemPreferences } from "electron"
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron"
import log from "electron-log/main.js"
import { registerAsrIpc } from "./asr"

// jk-j60099994-replace-with-60062650-main-skills-ipc-1-start
// jk-j60099994-replace-with-60062650-main-skills-ipc-1-end

// jk-j60099994-replace-with-ipc-1-start
// jk-j60099994-replace-with-ipc-1-end

// jk-j60099994-replace-with-yjt-pixso-ipc-0-start
// jk-j60099994-replace-with-yjt-pixso-ipc-0-end

// M12-2-7: TLS verification is never disabled process-wide (it also leaked to
// the sidecar through the copied environment). Certificate exceptions, if ever
// needed, must be scoped to a host and checked deliberately.
import type {
  AuthStartupState,
  UpdateIssue,
  InitStep,
  StartLoginResult,
  ServerReadyData,
  SqliteMigrationProgress,
  TitlebarTheme,
  WindowConfig,
  WslConfig,
} from "../preload/types"
import * as FastuiDevServer from "./fastui-devserver"
import * as SkillRefresh from "./skill-refresh"
import * as FastuiExport from "./fastui-export"
import * as FastuiPrepare from "./fastui-prepare"
import { effectiveXdgConfigHome } from "./storage"
import { getStore } from "./store"
import { proxyConfigFile, maskProxyUrl, encodeProxyCredentials } from "./proxy-config"
import { encryptWithDek, generateDek, isProxyEncryptionAvailable, wrapDek } from "./proxy-secret"
import { resolveProxyEnv } from "./proxy-resolve"
import { setTitlebar, setTitlebarOverlayHidden, updateTitlebar, localStorageAuth } from "./windows"
import { downloadHuiCode, type HuiCodeInput } from "../excode/index"
import { convertTailwindToCSS } from "./tailwind-to-css"
import { convertCssToTailwind } from "./tailwind-from-css"
import { previewDistDir, getUploadsDir, setUploadsDir } from "./preview-server"
import {
  authorizeWorkspaceRoot,
  listDirectory,
  readAuthorizedWorkspaceRoots,
  type ListDirectoryOptions,
} from "./list-directory"
import { pipelineRequest } from "../network/pipelineRequest"
import { codeToHtml } from "./page-capture"
import { landingName } from "./landing-name"
import { checkScheduledFolder, saveScheduledResource, shareScheduledDownloads } from "./schedule-resources"
import { ensureSaveDialogExtension, saveDialogFiltersFor } from "./save-dialog-path"
import { toExactArrayBuffer } from "./buffer-slice"
import { importSharedSession, inspectSharedSession, prepareSharedSession } from "./shared-session"

const pickerFilters = (ext?: string[]) => {
  if (!ext || ext.length === 0) return undefined
  return [{ name: "Files", extensions: ext }]
}

const topixsoDir = app.isPackaged
  ? join(process.resourcesPath, "topixso")
  : join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "app", "octoapp", "pages", "make", "utils", "prototype-utils", "topixso")

// 判断图片类型
function detectImageExt(buf: Buffer): string {
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return "png"
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return "jpg"
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return "gif"
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return "webp"
  if (buf[0] === 0x42 && buf[1] === 0x4D) return "bmp"
  const head = buf.slice(0, 5).toString("utf-8").toLowerCase()
  if (head.startsWith("<svg") || head.startsWith("<?xml")) return "svg"
  return "png"
}

// ── SPEC-INS-014 Insight 本地工作目录布局(worktree)共享工具 ────────────────
// uploads(附件拷贝,v2 由 sources 改名)与 outputs(产物落地)用同一套文件名规则:landingName + 撞名加后缀。
// v2(会话隔离):outputs 从一开始按 <sessionId> 分桶;uploads 分两段——
//   预会话落地区 .octo/tmps/(扁平,不属于任何会话)→ 发送时 rename 进 .octo/<sessionId>/uploads/。
// (全局约定:所有本地落点收进 .octo 根,不再有 agent 命名层——会话归属哪个 agent 可由 sessionId 反查。)
// spec docs/specs/infra/insight-worktree-layout.md §2-4。

// 文件名规则见 ./landing-name.ts(SPEC-INS-026 §4.1 唯一清洗入口)。旧的 sanitizeWorktreeName
// (空格/括号→`_`、主名截 100)已废除:那条约束源自「文件名随 basename 进 S3 URL」,而文件名已退出 URL。

// 撞名加后缀(spec §3.3):目标已存在就 `name (2).ext`(操作系统下载器习惯),不覆盖。
function collisionFreePath(dir: string, filename: string): string {
  if (!existsSync(join(dir, filename))) return join(dir, filename)
  const dot = filename.lastIndexOf(".")
  const stem = dot > 0 ? filename.slice(0, dot) : filename
  const ext = dot > 0 ? filename.slice(dot) : ""
  let n = 2
  while (existsSync(join(dir, `${stem} (${n})${ext}`))) n++
  return join(dir, `${stem} (${n})${ext}`)
}

// 首次写入时确保目录存在,并在「这次才创建」时打 ensure-dir(spec §6)。
async function ensureWorktreeDir(dir: string): Promise<void> {
  const created = !existsSync(dir)
  await mkdir(dir, { recursive: true })
  if (created) console.log("[octo:worktree] ensure-dir", { dir, created: true })
}

// 会话目录名清洗(v2 会话隔离新增):纯 allow-list([A-Za-z0-9_-]),session id 来自路由参数,
// 渲染进程不是安全边界 —— 防御性拒绝路径穿越(.. / 分隔符)。spec §3.1。


// uploads 子路径清洗(design-files 面板「上传」):与 handlers/artifact.ts:16 同语义,
// 拒绝 .. / ~ / 空,去首尾斜杠。渲染端不是安全边界,主进程必须独立校验。
function sanitizeUploadsSubPath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "")
  if (normalized.includes("..") || normalized.includes("~") || normalized.length === 0) {
    return ""
  }
  return normalized
}

// 代码工作区统一文件树的目标目录清洗:relDir 是项目相对目录,**空串合法 (= 项目根)**,
// 含 .. / ~ 返回 null(拒绝)——与"空串=根"区分,调用方必须响亮报错而不是静默落到根。
// 渲染端不是安全边界,主进程必须独立校验。
function sanitizeProjectRelDir(rawPath: string): string | null {
  const normalized = rawPath.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "")
  if (normalized.includes("..") || normalized.includes("~")) {
    return null
  }
  return normalized
}

// write-file 白名单用(v2 会话隔离新增):判断路径是否落在 .octo/<sessionId>/{uploads,outputs} 下。
// sessionId 段可变,不能用固定子串匹配,按路径分段比对—— .octo 之后第一段是会话段、第二段必须是
// uploads/outputs(这样 .octo/<sessionId>/comments/... 等其它命名空间的第二段不是 uploads/outputs,天然不放行)。
function isInsightSessionWorktreePath(resolved: string): boolean {
  const segs = resolved.split(sep)
  const i = segs.lastIndexOf(".octo")
  return i !== -1 && i + 2 < segs.length && (segs[i + 2] === "uploads" || segs[i + 2] === "outputs")
}

// ── D-SEC-6①(R-163):文件类 IPC 的允许根 ────────────────────────────────
// 渲染进程不是安全边界:read / write / delete / rename / copy / stat / exists 一律先过
// `assertPathUnderRoot`(复用 list-directory 的 authorize:字面根 + realpath 根、符号链接感知)。
//
// 允许根(设计稿 §2 + OctoAgent 自有数据目录)统一由 `file-access-roots.ts` 推导,
// `local:` 协议(R-164)复用同一份清单,避免两条读通道口径漂移。

/** 校验渲染进程给的路径;通过则返回解析后的绝对路径(后续 I/O 用它,不要再用原始入参)。 */
async function authorizeIpcPath(path: string): Promise<string> {
  return assertPathUnderRoot(path, await fileAccessRoots(), await currentWorkspaceRoots())
}

/**
 * R-166 / D-SEC-6-5 (M11-0-2): verify a workspace directory the renderer
 * supplied WITHOUT registering it.
 *
 * Registering a renderer-controlled `baseDir` in `authorized-list-roots.json`
 * (what these handlers used to do) turns one call into permanent read/write
 * access to any directory. Only the main-process native dialog may add a root;
 * a renderer-supplied one must already be trusted — a dialog-authorized root,
 * the current workspace roots the main process derived from the sidecar, or a
 * directory the user picked in this session. Nothing is persisted.
 */
async function assertWorkspaceRoot(dir: string): Promise<void> {
  if (!isPlausibleWorkspaceRoot(dir)) throw new Error(`拒绝访问(非法工作区根): ${String(dir)}`)
  await assertPathUnderRoot(dir, await trustedWorkspaceRoots())
}

/** M12-2-7: the pipeline API may only target the public internet or the configured API host. */
function assertPipelineUrl(raw: string) {
  try {
    assertRemoteHttpUrl(raw)
    return
  } catch (cause) {
    if (!(cause instanceof IpcPathDenied)) throw cause
    const base =
      import.meta.env.VITE_OCTO_BASE_URL || process.env.VITE_OCTO_BASE_URL || "https://octo.hdesign.huawei.com"
    try {
      const target = new URL(raw)
      const allowed = new URL(base)
      if (target.protocol === allowed.protocol && target.host === allowed.host) return
    } catch {
      // fall through to the original rejection
    }
    throw cause
  }
}

/** M12-2-7: page capture may load the local preview server or the public internet. */
function assertCaptureUrl(raw: string) {
  try {
    const target = new URL(raw)
    if (target.protocol === "http:" && target.port === "51856" && (target.hostname === "127.0.0.1" || target.hostname === "localhost")) {
      return
    }
  } catch {
    // fall through
  }
  assertRemoteHttpUrl(raw)
}

const GIT_COMMAND_FLAGS: Record<string, ReadonlySet<string>> = {
  remote: new Set(["-v", "-vv", "--verbose", "add", "get-url", "set-url", "remove", "rename", "show"]),
  pull: new Set(["--rebase", "--no-rebase", "--ff-only", "--autostash", "--no-edit", "--no-stat", "-q", "--quiet", "-v", "--verbose"]),
  push: new Set(["--set-upstream", "-u", "--force-with-lease", "--tags", "--follow-tags", "--porcelain", "--dry-run", "-n", "--no-verify", "--delete"]),
  add: new Set(["--all", "-A", "--update", "-u", "--intent-to-add", "-N", "--force", "-f", "."]),
  commit: new Set(["-m", "--message", "-am", "-a", "--amend", "--no-edit", "--no-verify", "--allow-empty", "-q", "--quiet"]),
}

/**
 * M12-2-7: git flags after the subcommand are not shell-interpreted, but git
 * itself executes programs named by `ext::` remotes and `--upload-pack` /
 * `--receive-pack`, so those arguments must never reach it.
 */
function validateGitArgs(args: string[]) {
  const subcommand = args[0]
  const allowed = subcommand === undefined ? undefined : GIT_COMMAND_FLAGS[subcommand]
  if (allowed === undefined) throw new Error(`GIT_ARGS_REJECTED: ${JSON.stringify(args)}`)
  const valueFlags = new Set(["-m", "--message", "-am"])
  let expectValue = false
  for (const arg of args.slice(1)) {
    if (typeof arg !== "string" || arg.includes("\u0000") || arg.includes("\n") || arg.includes("\r")) {
      throw new Error(`GIT_ARGS_REJECTED: ${JSON.stringify(args)}`)
    }
    if (expectValue) {
      expectValue = false
      continue
    }
    if (arg === "--") continue
    if (arg.includes("::")) throw new Error(`GIT_ARGS_REJECTED: ${JSON.stringify(args)}`)
    if (arg.startsWith("-")) {
      const name = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg
      if (!allowed.has(name)) throw new Error(`GIT_ARGS_REJECTED: ${JSON.stringify(args)}`)
      if (valueFlags.has(name) && !arg.includes("=")) expectValue = true
    }
  }
}

/** R-163 (M11-0-4): a ZIP entry name must stay a relative path inside the archive. */
function assertSafeZipEntry(name: string): string {
  if (typeof name !== "string" || name.length === 0) throw new Error(`ZIP_ENTRY_REJECTED: ${String(name)}`)
  const normalized = name.replace(/\\/g, "/")
  if (
    normalized.startsWith("/") ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split("/").some((segment) => segment === "..")
  ) {
    throw new Error(`ZIP_ENTRY_REJECTED: ${name}`)
  }
  return normalized
}

function assertSafeZipFolder(folder: string): string {
  const normalized = folder.replace(/^\/+/, "").replace(/\/+$/, "")
  if (!normalized) return ""
  return assertSafeZipEntry(normalized)
}

// 网络错误可读化:fetch 把真实原因(DNS / TLS / 代理 / 连接被拒)藏在 error.cause 链里,
// IPC 序列化只保留顶层 message("fetch failed")——展开整条 cause 链拼进 message,
// 让渲染端错误提示与 main.log 都能看到可定位的原因,而不是四个字母查到死。
function describeNetworkError(err: unknown): string {
  const parts: string[] = []
  for (let cur: unknown = err; cur instanceof Error; cur = cur.cause) parts.push(cur.message)
  return parts.length > 0 ? parts.join(" ← ") : String(err)
}

// 产物落地幂等(spec §2/§4.2):幂等键 = **资源 URI(namespace)**——同一资源被多张卡引用、
// 或跨重启重开旧会话再触发 eager 落盘时,都复用首次落地的那一份(含用户改动),绝不 re-fetch/覆盖。
// **必须按 URI 记身份、不能按文件名**:文件名 ≠ 身份,两个不同 URI 都叫 report.md 不能 alias 成同一份
// (故撞名仍走 collisionFreePath 各留一份)。
//
// 幂等落在**磁盘持久清单** .octo/<sessionId>/outputs/.materialized.json(dotfile,服务端 listFiles 过滤,
// 不进文件管理;随会话目录生命周期,天然活过重启/重装)——这是修 #90 的关键:旧实现只有下面的进程内
// Map、跨重启即清空,重开旧会话查不到 → 撞名重落 `xxx (2)`,每装一次多一份。
// (业界同款:npm cacache / pip / MCP 缓存代理都用「跨重启存活的 逻辑键→已落地条目 清单」。)
//
// 下面这张内存 Map 仅作进程内快路径(免每次 materialize 读一次 JSON),键 = `${outputsDir}::${URI}`
// ——**带 outputsDir 前缀**是必须的:Map 是模块级跨会话共享,只按 URI 记会让同一 URI 在会话 A/B 间串场
// (B 命中 A 的落点)。带 dir 后它与「本会话持久清单」答案一致,纯缓存、无跨会话 alias。
const materializedByNamespace = new Map<string, string>()

const MATERIALIZED_MANIFEST = ".materialized.json"
type MaterializedEntry = { file: string; fetchedAt: number }

// 读某会话 outputs 的持久幂等清单(URI → {落地文件名, 时间})。缺文件/坏 JSON → 空表(退化为重新落盘)。
function readMaterializedManifest(outputsDir: string): Record<string, MaterializedEntry> {
  try {
    const parsed = JSON.parse(readFileSync(join(outputsDir, MATERIALIZED_MANIFEST), "utf-8"))
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, MaterializedEntry>) : {}
  } catch {
    return {}
  }
}

// 记一条 URI→文件名 到清单(读改写)。失败仅告警:内存 Map 仍在,只是这次跨重启幂等失效,不阻断落盘。
function recordMaterialized(outputsDir: string, namespace: string, file: string): void {
  try {
    const map = readMaterializedManifest(outputsDir)
    map[namespace] = { file, fetchedAt: Date.now() }
    writeFileSync(join(outputsDir, MATERIALIZED_MANIFEST), JSON.stringify(map, null, 2), "utf-8")
  } catch (err) {
    log.warn("[octo:worktree] materialize-manifest write failed", { outputsDir, err })
  }
}

type Deps = {
  killSidecar: () => Promise<void> | void
  awaitInitialization: (sendStep: (step: InitStep) => void) => Promise<ServerReadyData>
  getWindowConfig: () => Promise<WindowConfig> | WindowConfig
  consumeInitialDeepLinks: () => Promise<string[]> | string[]
  getDefaultServerUrl: () => Promise<string | null> | string | null
  setDefaultServerUrl: (url: string | null) => Promise<void> | void
  getWslConfig: () => Promise<WslConfig>
  setWslConfig: (config: WslConfig) => Promise<void> | void
  getDisplayBackend: () => Promise<string | null>
  setDisplayBackend: (backend: string | null) => Promise<void> | void
  parseMarkdown: (markdown: string) => Promise<string> | string
  checkAppExists: (appName: string) => Promise<boolean> | boolean
  wslPath: (path: string, mode: "windows" | "linux" | null) => Promise<string>
  resolveAppPath: (appName: string) => Promise<string | null>
  loadingWindowComplete: () => void
  runUpdater: (alertOnFail: boolean) => Promise<void> | void
  checkUpdate: () => Promise<{ updateAvailable: boolean; version?: string; releaseNotes?: string; forceUpdate?: boolean; failed?: boolean }>
  checkUpdateReadiness: () => Promise<{ ready: boolean; reason?: string }>
  installUpdate: () => Promise<UpdateIssue | undefined>
  setBackgroundColor: (color: string) => void
  // jk-j60099994-replace-with-ipc-2-start
  startLogin: () => Promise<StartLoginResult>
  cancelLogin: () => Promise<boolean>
  stopTokenExpirationCheck: () => void
  checkAuthReady: () => Promise<AuthStartupState>
  // jk-j60099994-replace-with-ipc-2-end
  // jk-j60099994-replace-with-60062650-main-skills-ipc-6-start
  // jk-j60099994-replace-with-60062650-main-skills-ipc-6-end
}

function addZipComment(zipPath: string, comment: string) {
  const buf = readFileSync(zipPath)
  const eocdSig = Buffer.from([0x50, 0x4b, 0x05, 0x06])
  const eocdOffset = buf.lastIndexOf(eocdSig)
  if (eocdOffset === -1) return

  const eocd = Buffer.from(buf.subarray(eocdOffset, eocdOffset + 22))
  const commentBuf = Buffer.from(comment, "utf-8")
  eocd.writeUInt16LE(commentBuf.length, 20)

  writeFileSync(zipPath, Buffer.concat([buf.subarray(0, eocdOffset), eocd, commentBuf]))
}

function readZipComment(zipPath: string): string {
  const buf = readFileSync(zipPath)
  const eocdSig = Buffer.from([0x50, 0x4b, 0x05, 0x06])
  const eocdOffset = buf.lastIndexOf(eocdSig)
  if (eocdOffset === -1) return ""
  const commentLen = buf.readUInt16LE(eocdOffset + 20)
  if (commentLen === 0) return ""
  return buf.subarray(eocdOffset + 22, eocdOffset + 22 + commentLen).toString("utf-8")
}

// 「拉取/提交代码」git 可执行文件解析。main/index.ts 对 process.env.PATH 的
// shellPath 修正是 fire-and-forget,App 启动早期赶不上;打包版经 Finder/Dock 启动时
// PATH 仅 launchd 的 /usr/bin:/bin:/usr/sbin:/sbin,Homebrew git 永远找不到——
// 典型表现是 DesignFilesPanel 切 Session 时 git remote -v 报 spawn git ENOENT。
// 首次调用等待一次 shell PATH(2s 超时兜底)并顺序探测常见安装位置,结果缓存。
let gitExecutablePromise: Promise<string | undefined> | undefined

function gitExecutable(): Promise<string | undefined> {
  gitExecutablePromise ??= (async () => {
    try {
      const pathFromShell = await Promise.race([
        shellPath(),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 2000)),
      ])
      if (pathFromShell) process.env.PATH = pathFromShell
    } catch {
      // shell 不可达:退回当前 PATH
    }
    for (const cmd of ["git", "/usr/bin/git", "/opt/homebrew/bin/git", "/usr/local/bin/git"]) {
      const found = await new Promise<boolean>((resolve) => {
        execFile(cmd, ["--version"], { windowsHide: true }, (err) => resolve(!err))
      })
      if (found) return cmd
    }
    return undefined
  })()
  return gitExecutablePromise
}

export function registerIpcHandlers(deps: Deps) {
  registerAsrIpc()
  const preparedShares = new Map<
    string,
    {
      owner: number
      uniqueId: string
      server: string
      prepared: Awaited<ReturnType<typeof prepareSharedSession>>
      timer: ReturnType<typeof setTimeout>
    }
  >()
  const owners = new Set<number>()
  const releaseShare = async (token: string, owner: number) => {
    const entry = preparedShares.get(token)
    if (!entry || entry.owner !== owner) return
    preparedShares.delete(token)
    clearTimeout(entry.timer)
    await rm(entry.prepared.temporary, { recursive: true, force: true })
  }
  const shareInput = async (event: IpcMainInvokeEvent) => {
    const uploadURL = process.env.OCTO_SHARE_API_URL || import.meta.env.OCTO_SHARE_API_URL
    if (!uploadURL) throw new Error("分享配置缺失：请配置环境变量 OCTO_SHARE_API_URL")
    if (!URL.canParse(uploadURL)) throw new Error("请配置有效的 OCTO_SHARE_API_URL")
    const win = BrowserWindow.fromWebContents(event.sender)
    const auth =
      win && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(uploadURL).hostname)
        ? await localStorageAuth(win)
        : null
    return {
      uploadURL,
      server: await deps.awaitInitialization(() => undefined),
      remoteFetch: ((input, init) => {
        const headers = new Headers(init?.headers)
        if (auth?.uiplusToken) headers.set("uiplustoken", auth.uiplusToken)
        if (auth?.uiplusCookie) headers.set("Cookie", auth.uiplusCookie)
        return net.fetch(input instanceof URL ? input.toString() : input, { ...init, headers, redirect: "error" })
      }) as typeof fetch,
    }
  }
  ipcMain.handle(
    "prepare-shared-session",
    async (event: IpcMainInvokeEvent, uniqueId: string, operationID?: string) => {
      const input = await shareInput(event)
      const prepared = await prepareSharedSession({
        ...input,
        uniqueId,
        progress: operationID
          ? (progress) => event.sender.send("session-transfer-progress", { operationID, ...progress })
          : undefined,
      })
      if (event.sender.isDestroyed()) {
        await rm(prepared.temporary, { recursive: true, force: true })
        throw new Error("分享窗口已关闭")
      }
      const token = randomUUID()
      const owner = event.sender.id
      const timer = setTimeout(() => {
        void releaseShare(token, owner).catch(log.warn)
      }, 10 * 60_000)
      timer.unref()
      preparedShares.set(token, { owner, uniqueId, server: input.server.url, prepared, timer })
      if (!owners.has(owner)) {
        owners.add(owner)
        event.sender.once("destroyed", () => {
          owners.delete(owner)
          for (const [key, entry] of preparedShares) {
            if (entry.owner === owner) void releaseShare(key, owner).catch(log.warn)
          }
        })
      }
      return { token, agent: prepared.agent, module: prepared.module }
    },
  )
  ipcMain.handle("release-shared-session", (event: IpcMainInvokeEvent, token: string) =>
    releaseShare(token, event.sender.id),
  )
  ipcMain.handle("inspect-portable-session", async (_event: IpcMainInvokeEvent, archive: string) => {
    if (typeof archive !== "string" || !isAbsolute(archive) || !(await stat(archive)).isFile()) {
      throw new Error("请选择有效的 Session 文件")
    }
    return inspectSharedSession(archive)
  })
  ipcMain.handle(
    "import-shared-session",
    async (
      event: IpcMainInvokeEvent,
      uniqueId: string,
      directory: string,
      scope?: "project" | "session",
      token?: string,
      operationID?: string,
    ) => {
      if (typeof directory !== "string" || !directory.trim() || !isAbsolute(directory)) {
        throw new Error("请先选择关联本地文件夹，再打开分享对话")
      }
      await assertWorkspaceRoot(directory)
      const input = await shareInput(event)
      const entry = token ? preparedShares.get(token) : undefined
      if (
        token &&
        (!entry || entry.owner !== event.sender.id || entry.uniqueId !== uniqueId || entry.server !== input.server.url)
      ) {
        throw new Error("分享准备已失效，请重新打开链接")
      }
      await mkdir(directory, { recursive: true })
      if (entry && token) {
        preparedShares.delete(token)
        clearTimeout(entry.timer)
      }
      // Directory/file restoration only starts after the renderer has switched to the identified module.
      return importSharedSession({
        ...input,
        uniqueId,
        directory,
        scope,
        operationID,
        prepared: entry?.prepared,
        log: (event, details) => log.info(`[octo:share-import] ${event}`, details),
      })
    },
  )
  ipcMain.handle("kill-sidecar", () => deps.killSidecar())
  ipcMain.handle("auth:start-login", () => deps.startLogin())
  ipcMain.handle("auth:cancel-login", () => deps.cancelLogin())
  ipcMain.on("auth:stop-token-check", () => deps.stopTokenExpirationCheck())
  ipcMain.handle("auth:check-ready", () => deps.checkAuthReady())

  // fastui 预览(SPEC-DES-004):卡片只记产物,点击时由主进程当场给地址 ——
  // 服务活着且应答就复用,否则当场挑端口起服务。约定为「返回结果对象、永不 throw」。
  // 目标统一是(工作区, 会话, 产物名),工程在哪由主进程按 SPEC-DES-008 §3.7 查,前端不拼路径。
  ipcMain.handle("fastui-preview-open", (_event: IpcMainInvokeEvent, target: FastuiDevServer.FastuiTarget) =>
    FastuiDevServer.open(target),
  )
  ipcMain.handle("fastui-preview-restart", (_event: IpcMainInvokeEvent, target: FastuiDevServer.FastuiTarget) =>
    FastuiDevServer.restart(target),
  )
  // 分享导入的工程在本机接手(octo-agent SPEC-DES-009):open / restart 返回 needsPrepare 时调,
  // 首装可能要几分钟,渲染进程按独立超时等。同样约定「返回结果对象、永不 throw」。
  ipcMain.handle("fastui-preview-prepare", (_event: IpcMainInvokeEvent, target: FastuiDevServer.FastuiTarget) =>
    FastuiPrepare.prepare(target),
  )
  // 这个(会话, 产物名)有没有 fastui 工程:导出按钮与老卡片转换用,与预览同一个查找函数
  ipcMain.handle("fastui-source-snapshot", (_event: IpcMainInvokeEvent, target: FastuiDevServer.FastuiTarget) =>
    FastuiDevServer.sourceSnapshot(target))
  ipcMain.handle("fastui-resolve", (_event: IpcMainInvokeEvent, target: FastuiDevServer.FastuiTarget) => {
    const r = FastuiDevServer.resolveProject(target)
    return r.ok ? { ok: true, projectDir: r.projectDir, name: r.name } : { ok: false, error: r.error }
  })
  // 文件属于哪个 fastui 工程:模型只给了被改文件的路径卡片时,前端据此按工程打开预览(SPEC-DES-008 §3.8)
  ipcMain.handle(
    "fastui-project-of",
    (_event: IpcMainInvokeEvent, target: FastuiDevServer.FastuiTarget & { filePath: string }) =>
      FastuiDevServer.projectOfFile(target),
  )
  // 导出代码包(SPEC-DES-001 §8.6.2):前端自己压缩会跟随工程根的 node_modules 链接
  // 把共享池那 1GB 打进去,而且拿不到 ZIP 的 UTF-8 flag(中文产物名在 Windows 会乱码),
  // 所以交给 skill 的 export-zip.mjs。同样约定「返回结果对象、永不 throw」。
  ipcMain.handle("fastui-export-zip", (_event: IpcMainInvokeEvent, target: FastuiDevServer.FastuiTarget) =>
    FastuiExport.exportZip(target),
  )
  ipcMain.handle("await-initialization", (event: IpcMainInvokeEvent) => {
    const send = (step: InitStep) => event.sender.send("init-step", step)
    return deps.awaitInitialization(send)
  })
  ipcMain.handle("get-window-config", () => deps.getWindowConfig())
  ipcMain.handle("consume-initial-deep-links", () => deps.consumeInitialDeepLinks())
  ipcMain.handle("get-default-server-url", () => deps.getDefaultServerUrl())
  ipcMain.handle("set-default-server-url", (_event: IpcMainInvokeEvent, url: string | null) =>
    deps.setDefaultServerUrl(url),
  )
  ipcMain.handle("get-wsl-config", () => deps.getWslConfig())
  ipcMain.handle("set-wsl-config", (_event: IpcMainInvokeEvent, config: WslConfig) => deps.setWslConfig(config))
  ipcMain.handle("get-display-backend", () => deps.getDisplayBackend())
  ipcMain.handle("set-display-backend", (_event: IpcMainInvokeEvent, backend: string | null) =>
    deps.setDisplayBackend(backend),
  )
  ipcMain.handle("parse-markdown", (_event: IpcMainInvokeEvent, markdown: string) => deps.parseMarkdown(markdown))
  ipcMain.handle("check-app-exists", (_event: IpcMainInvokeEvent, appName: string) => deps.checkAppExists(appName))
  ipcMain.handle("wsl-path", (_event: IpcMainInvokeEvent, path: string, mode: "windows" | "linux" | null) =>
    deps.wslPath(path, mode),
  )
  ipcMain.handle("resolve-app-path", (_event: IpcMainInvokeEvent, appName: string) => deps.resolveAppPath(appName))
  ipcMain.on("loading-window-complete", () => deps.loadingWindowComplete())
  ipcMain.handle("run-updater", (_event: IpcMainInvokeEvent, alertOnFail: boolean) => deps.runUpdater(alertOnFail))
  ipcMain.handle("check-update", () => deps.checkUpdate())
  ipcMain.handle("check-update-readiness", () => deps.checkUpdateReadiness())
  ipcMain.handle("install-update", () => deps.installUpdate())
  ipcMain.handle("set-background-color", (_event: IpcMainInvokeEvent, color: string) => deps.setBackgroundColor(color))
  // jk-j60099994-replace-with-ipc-3-start
  // jk-j60099994-replace-with-ipc-3-end
  ipcMain.handle("store-get", (_event: IpcMainInvokeEvent, name: string, key: string) => {
    try {
      const store = getStore(name)
      const value = store.get(key)
      if (value === undefined || value === null) return null
      return typeof value === "string" ? value : JSON.stringify(value)
    } catch {
      return null
    }
  })
  ipcMain.handle("store-set", (_event: IpcMainInvokeEvent, name: string, key: string, value: string) => {
    getStore(name).set(key, value)
  })
  ipcMain.handle("store-delete", (_event: IpcMainInvokeEvent, name: string, key: string) => {
    getStore(name).delete(key)
  })
  ipcMain.handle("store-clear", (_event: IpcMainInvokeEvent, name: string) => {
    getStore(name).clear()
  })
  ipcMain.handle("store-keys", (_event: IpcMainInvokeEvent, name: string) => {
    const store = getStore(name)
    return Object.keys(store.store)
  })
  ipcMain.handle("store-length", (_event: IpcMainInvokeEvent, name: string) => {
    const store = getStore(name)
    return Object.keys(store.store).length
  })

  // jk-j60099994-replace-with-60062650-main-skills-ipc-7-start
  // jk-j60099994-replace-with-60062650-main-skills-ipc-7-end

  ipcMain.handle(
    "open-directory-picker",
    async (
      _event: IpcMainInvokeEvent,
      opts?: { multiple?: boolean; title?: string; defaultPath?: string; persist?: boolean },
    ) => {
      const result = await dialog.showOpenDialog({
        properties: ["openDirectory", ...(opts?.multiple ? ["multiSelections" as const] : []), "createDirectory"],
        title: opts?.title ?? "Choose a folder",
        defaultPath: opts?.defaultPath,
      })
      if (result.canceled) return null
      // D-SEC-6①(6-3):主进程原生对话框选中的目录 = 用户显式授权,记为本次会话允许根。
      for (const dir of result.filePaths) authorizeDialogDirectory(dir)
      // 工作区目录(用户经原生对话框打开的代码工作区)需要跨重启保留:
      // 非 git 工作区不会出现在 /project(non-git 落到 global、worktree 为 "/"),
      // 首个 DSH 会话建立前也没有 runtime_session_map 记录,不持久化就会在重启后
      // 被 git-command / write-file-buffer / list-directory 的文件 IPC 白名单拒绝。
      // 只有主进程原生对话框的真实选择结果可以写入,渲染进程无法用任意路径触发。
      if (opts?.persist) {
        for (const dir of result.filePaths) await authorizeWorkspaceRoot(dir, authorizedRootsFile())
      }
      return opts?.multiple ? result.filePaths : result.filePaths[0]
    },
  )

  ipcMain.handle(
    "open-file-picker",
    async (
      _event: IpcMainInvokeEvent,
      opts?: { multiple?: boolean; title?: string; defaultPath?: string; accept?: string[]; extensions?: string[] },
    ) => {
      const result = await dialog.showOpenDialog({
        properties: ["openFile", ...(opts?.multiple ? ["multiSelections" as const] : [])],
        title: opts?.title ?? "Choose a file",
        defaultPath: opts?.defaultPath,
        filters: pickerFilters(opts?.extensions),
      })
      if (result.canceled) return null
      // D-SEC-6①(6-3):用户显式选中的文件 → 授权其所在目录(本次会话)。
      for (const file of result.filePaths) authorizeDialogFile(file)
      return opts?.multiple ? result.filePaths : result.filePaths[0]
    },
  )

  ipcMain.handle(
    "save-file-picker",
    async (event: IpcMainInvokeEvent, opts?: { title?: string; defaultPath?: string }) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      const dialogOpts = {
        title: opts?.title ?? "Save file",
        defaultPath: opts?.defaultPath,
        // win32:让"保存类型"下拉从 All Files 变为建议名类型,确认时刻即为无后缀名补全
        filters: saveDialogFiltersFor(opts?.defaultPath),
      }
      const result = await (win ? dialog.showSaveDialog(win, dialogOpts) : dialog.showSaveDialog(dialogOpts))
      if (result.canceled) return null
      const saved = result.filePath ? ensureSaveDialogExtension(opts?.defaultPath, result.filePath) : null
      // D-SEC-6①(6-3):「另存为」的落点由用户在主进程原生对话框里确认 → 授权其所在目录(本次会话)。
      if (saved) authorizeDialogFile(saved)
      return saved
    },
  )

  // D-SEC-5①(R-161):协议白名单 —— 只允许 http/https/mailto。
  // `file:` 会变成「本地任意读 / 本地程序启动」,自定义协议(smb:/javascript:/data:/应用私有 scheme)同样不接受。
  // 用 `ipcMain.on`(非 invoke)故无法把拒绝抛回渲染端,这里只记日志、不启动任何东西。
  ipcMain.on("open-link", (_event: IpcMainEvent, url: string) => {
    try {
      void shell.openExternal(assertExternalLinkUrl(url))
    } catch (err) {
      log.warn("[octo:open-link] denied", { url, reason: err instanceof Error ? err.message : String(err) })
    }
  })

  // D-SEC-5①(R-161):`app` 只能是应用内已知的「打开方式」枚举(渲染端 session-header 的固定清单),
  // 不再能执行任意程序;目标路径必须是绝对路径。不带 app 时行为不变(shell.openPath)。
  ipcMain.handle("open-path", async (_event: IpcMainInvokeEvent, path: string, app?: string) => {
    const target = await authorizeIpcPath(assertOpenPathTarget(path))
    if (!app) return shell.openPath(target)
    const allowed = assertAllowedOpenApp(app)
    await new Promise<void>((resolve, reject) => {
      const [cmd, args] =
        process.platform === "darwin" ? (["open", ["-a", allowed, target]] as const) : ([allowed, [target]] as const)
      execFile(cmd, args, (err) => (err ? reject(err) : resolve()))
    })
  })

  // 设备当前网卡 MAC 地址：
  // 取非回环(internal)、MAC 非全零且有地址的网卡——macOS 优先 en0，其次任一 IPv4 网卡。
  // 全部拿不到返回 null。
  ipcMain.handle("get-mac-address", () => {
    const entries = Object.entries(networkInterfaces()).flatMap(([name, infos]) =>
      (infos ?? [])
        .filter((info) => !info.internal && info.mac && info.mac !== "00:00:00:00:00:00")
        .map((info) => ({ name, mac: info.mac, family: info.family })),
    )
    const en0 = entries.find((e) => e.name === "en0" && e.family === "IPv4") ?? entries.find((e) => e.name === "en0")
    const ipv4 = entries.find((e) => e.family === "IPv4")
    return (en0 ?? ipv4 ?? entries[0])?.mac ?? null
  })

  // 设备当前网卡 IPv4 地址（需求 §send 帧 ctx.ip）：与 get-mac-address 同款网卡偏好
  // （en0 IPv4 优先 → en0 → 任一 IPv4 网卡）取该网卡的 IPv4 地址；拿不到返回 null。
  // 新增独立 IPC 而非改 get-mac-address 返回结构——避免破坏 desktop/renderer 版本
  // 错配时的 preload 契约。
  ipcMain.handle("get-ip-address", () => {
    const entries = Object.entries(networkInterfaces()).flatMap(([name, infos]) =>
      (infos ?? [])
        .filter((info) => !info.internal && info.family === "IPv4" && info.address)
        .map((info) => ({ name, address: info.address })),
    )
    const en0 = entries.find((e) => e.name === "en0") ?? entries[0]
    return en0?.address ?? null
  })

  // shell.showItemInFolder 返回 void,路径不存在时静默 no-op —— 用户从磁盘改名/移走文件后
  // 点「打开所在文件夹」会毫无反应。故这里先探路径再定位,把结果回传给渲染端。
  // 约定为「返回结果对象、永不 throw」(与 open-path 透传 shell.openPath 错误串同源):
  // 老调用方不 await 也拿不到 rejected promise,不会退化成 unhandled rejection。
  ipcMain.handle(
    "show-item-in-folder",
    async (_event: IpcMainInvokeEvent, path: string): Promise<{ ok: boolean; reason?: "not-found" }> => {
      try {
        await lstat(path)
      } catch {
        log.warn("[octo:path] show-item-in-folder target missing", { path })
        return { ok: false, reason: "not-found" }
      }
      shell.showItemInFolder(path)
      return { ok: true }
    },
  )

  // macOS TCC:askForMediaAccess 每进程仅弹一次系统授权框,关闭/拒绝后再次调用直接返回 false 且不弹框。
  // 记录是否已询问过,已询问且仍未授权时直接打开「系统设置 > 麦克风」让用户手动开启,无需重启应用。
  let micPermissionAsked = false

  ipcMain.handle("get-mic-access", () => {
    if (process.platform !== "darwin") return true
    return systemPreferences.getMediaAccessStatus("microphone") === "granted"
  })

  ipcMain.handle("ask-mic-access", async () => {
    if (process.platform !== "darwin") return true
    if (systemPreferences.getMediaAccessStatus("microphone") === "granted") return true
    if (micPermissionAsked) {
      void shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")
      return false
    }
    micPermissionAsked = true
    return systemPreferences.askForMediaAccess("microphone")
  })

  ipcMain.handle("download-resource", async (_event: IpcMainInvokeEvent, url: string, destPath: string) => {
    // D-SEC-6①:url 只允许 http(s)(拒绝 file: 本地读与其它协议);落点必须在允许根内。
    const target = assertRemoteHttpUrl(url)
    const dest = await authorizeIpcPath(destPath)
    // net.fetch 走 Chromium 网络栈(系统代理/PAC、系统证书),与渲染端/浏览器行为一致;
    // Node/undici fetch 只认启动时的环境变量代理,内网"浏览器可达、直连不通"的机器上必挂。
    const res = await net.fetch(target).catch((err: unknown) => {
      const reason = describeNetworkError(err)
      log.error("[octo:worktree] download-resource failed", { url, reason })
      throw new Error(`下载失败: ${reason} (${url})`)
    })
    if (!res.ok) {
      log.error("[octo:worktree] download-resource failed", { url, status: res.status, statusText: res.statusText })
      throw new Error(`下载失败: HTTP ${res.status} ${res.statusText} (${url})`)
    }
    const buf = Buffer.from(await res.arrayBuffer())
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(dest, buf)
  })

  // office「下载」按钮(§下载走本地拷贝):解析某资源 URI 已落地的本地副本路径,**不拉网络**。
  // 命中(内存 Map 快路径 / 磁盘持久清单)且文件仍在 → 返回绝对路径;否则返回 null(调用方兜底 web 下载)。
  // 查找口径与 download-resource-to-temp 一致(键=资源 URI + outputsDir),只是去掉 fetch 分支。
  ipcMain.handle(
    "resolve-materialized-path",
    async (_event: IpcMainInvokeEvent, namespace: string, baseDir?: string, sessionId?: string) => {
      const persistent = !!(baseDir && baseDir.length > 0 && sessionId && sessionId.length > 0)
      const dir = persistent
        ? join(baseDir!, ".octo", sanitizeSessionSegment(sessionId!), "outputs")
        : join(app.getPath("temp"), "octo")
      const cacheKey = `${dir}::${namespace}`
      const cached = materializedByNamespace.get(cacheKey)
      if (cached && existsSync(cached)) return cached
      if (persistent) {
        const entry = readMaterializedManifest(dir)[namespace]
        if (entry?.file) {
          const abs = join(dir, entry.file)
          if (existsSync(abs)) {
            materializedByNamespace.set(cacheKey, abs) // 回填快路径
            return abs
          }
        }
      }
      return null
    },
  )

  // office「下载」按钮:把**已落地的本地副本**原样拷到用户选定的目标路径。走 fs.copyFile 磁盘级拷贝
  // (二进制原样、不读进内存再写),而非 readFileBuffer + writeFileBuffer 的「读+写」。与 download-resource
  // (走网络拉 S3)互补:调用方优先 resolve-materialized-path + 本拷贝,本地副本不存在时才兜底 download-resource。
  ipcMain.handle("copy-file-to", async (_event: IpcMainInvokeEvent, srcPath: string, destPath: string) => {
    // D-SEC-6①:源与落点都必须在允许根内(此前是任意读 + 任意写)。
    const src = await authorizeIpcPath(srcPath)
    const dest = await authorizeIpcPath(destPath)
    await mkdir(dirname(dest), { recursive: true })
    await copyFile(src, dest)
  })

  // SPEC-INS-014 §4.1:把用户选的源文件**拷贝**进 worktree 预会话落地区(<baseDir>/.octo/tmps/)。
  // 对本地路径而言这不是上传,是磁盘流式拷贝(100MB 也无压力);原样拷贝、绝不转格式。
  // S3 上传是另一件只为 MCP 服务的事(走 lib/upload.ts,发预置时 lazy 触发),与本拷贝解耦。
  // v2:没有 sessionId 时也落这里(§4.1.2 预会话落地区);发送时由 move-pending-upload-to-session 挪进真会话。
  ipcMain.handle(
    "copy-file-to-worktree",
    async (_event: IpcMainInvokeEvent, srcPath: string, baseDir: string, filename: string) => {
      await assertWorkspaceRoot(baseDir)
      const source = await assertPathUnderRoot(srcPath, await trustedWorkspaceRoots())
      // 布局 SOT = SPEC-INS-014 §2。`.octo`/`tmps` 与渲染端判据
      // (packages/app/octoapp/pages/insight/utils/worktree-layout.ts)受进程边界隔离、不共享常量;
      // 改这里的落点必须同步改渲染端 worktree-layout.ts 与 spec §2(v7 曾漏改渲染端 → PR #424)。
      const dir = join(baseDir, ".octo", "tmps")
      await ensureWorktreeDir(dir)
      // 拒绝类失败响亮报错(SPEC-INS-026 §4.1):含分隔符 / `..` 的名字不静默改名,直接抛回渲染端提示用户。
      let safeName: string
      try {
        safeName = landingName(filename)
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        log.error("[octo:worktree] upload-name-rejected", { srcPath, filename, reason })
        console.error("[octo:worktree] upload-name-rejected", { srcPath, filename, reason })
        throw err
      }
      const dest = collisionFreePath(dir, safeName)
      try {
        await copyFile(source, dest)
        console.log("[octo:worktree] upload-copy ok", { srcPath, dest })
        return dest
      } catch (err) {
        // 拷贝失败不阻断 MCP 主流程(调用方 catch),本地能力线对该文件不可用。
        console.error("[octo:worktree] upload-copy failed", {
          srcPath,
          dest,
          reason: err instanceof Error ? err.message : String(err),
        })
        throw err
      }
    },
  )

  // SPEC-INS-014 §4.1 的字节版兄弟:同落点 <baseDir>/.octo/tmps/、同 landingName 清洗、同
  // collisionFreePath 撞名规则,唯一区别是源从「磁盘路径 copyFile」换成「渲染进程传来的
  // ArrayBuffer 直接 writeFile」——服务剪贴板粘贴的内存 blob(截图/复制的文件),它们
  // getPathForFile 拿不到源路径(2026-09 insight 图片去 S3 后必须有本地路径,见
  // octoapp/pages/insight/index.tsx copySourceToWorktree)。布局 SOT 仍是 SPEC-INS-014 §2,
  // 改落点需同步渲染端 worktree-layout.ts 与 copy-file-to-worktree(见其上方注释)。
  ipcMain.handle(
    "write-file-to-worktree",
    async (_event: IpcMainInvokeEvent, buffer: ArrayBuffer, baseDir: string, filename: string) => {
      await assertWorkspaceRoot(baseDir)
      const dir = join(baseDir, ".octo", "tmps")
      await ensureWorktreeDir(dir)
      let safeName: string
      try {
        safeName = landingName(filename)
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        log.error("[octo:worktree] write-name-rejected", { filename, reason })
        console.error("[octo:worktree] write-name-rejected", { filename, reason })
        throw err
      }
      const dest = collisionFreePath(dir, safeName)
      try {
        await writeFile(dest, Buffer.from(buffer))
        console.log("[octo:worktree] write-blob ok", { dest, bytes: buffer.byteLength })
        return dest
      } catch (err) {
        console.error("[octo:worktree] write-blob failed", {
          dest,
          reason: err instanceof Error ? err.message : String(err),
        })
        throw err
      }
    },
  )

  // SPEC-INS-014 §4.1.2(v2 新增):发送时把预会话落地区(.octo/tmps/)里的附件
  // rename 进真实会话目录(.octo/<sessionId>/uploads/)。同一文件系统内的原子操作,
  // 失败(源文件在拷贝完成后被删/移动,极少见)由调用方 catch、不阻断发送。
  ipcMain.handle(
    "move-pending-upload-to-session",
    async (_event: IpcMainInvokeEvent, srcPath: string, baseDir: string, sessionId: string) => {
      await assertWorkspaceRoot(baseDir)
      // M12-2-7: only a pending upload that actually lives in this workspace's
      // landing area may be moved into a session.
      const source = await assertPathUnderRoot(srcPath, [join(baseDir, ".octo", "tmps")])
      // 布局 SOT = SPEC-INS-014 §2;`.octo`/`uploads` 落点与渲染端判据须同步(见 copy-file-to-worktree 上方注释)。
      const dir = join(baseDir, ".octo", sanitizeSessionSegment(sessionId), "uploads")
      await ensureWorktreeDir(dir)
      const dest = collisionFreePath(dir, basename(source))
      try {
        await rename(source, dest)
        console.log("[octo:worktree] upload-move ok", { srcPath, dest, sessionId })
        return dest
      } catch (err) {
        console.error("[octo:worktree] upload-move failed", {
          srcPath,
          dest,
          sessionId,
          reason: err instanceof Error ? err.message : String(err),
        })
        throw err
      }
    },
  )

  // design-files 面板「上传」:把用户选的源文件**直接拷贝**进 <baseDir>/.octo/<sessionId>/uploads/[<subPath>/]。
  // 桌面端不走 HTTP/base64 —— fs.copyFile 走内核,无内存压力,500MB+ 也无压力(原先 base64+JSON 链路在
  // 大文件下会让 FileReader 静默返回空 data URL,后端写出 0 字节文件)。
  // 撞名走 collisionFreePath、名字清洗走 landingName,与 worktree 落地规则一致。
  ipcMain.handle(
    "copy-file-to-session-uploads",
    async (
      _event: IpcMainInvokeEvent,
      srcPath: string,
      baseDir: string,
      sessionId: string,
      subPath: string,
      filename: string,
    ) => {
      await assertWorkspaceRoot(baseDir)
      const source = await assertPathUnderRoot(srcPath, await trustedWorkspaceRoots())
      const uploadsRoot = join(baseDir, ".octo", sanitizeSessionSegment(sessionId), "uploads")
      const cleanSub = sanitizeUploadsSubPath(subPath)
      const targetDir = cleanSub ? join(uploadsRoot, cleanSub) : uploadsRoot
      await ensureWorktreeDir(targetDir)

      let safeName: string
      try {
        safeName = landingName(filename)
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        log.error("[octo:worktree] upload-name-rejected", { srcPath, filename, reason })
        throw err
      }
      const dest = collisionFreePath(targetDir, safeName)
      try {
        await copyFile(source, dest)
        console.log("[octo:worktree] upload-copy-to-session ok", { srcPath, dest, sessionId, subPath: cleanSub })
        return dest
      } catch (err) {
        console.error("[octo:worktree] upload-copy-to-session failed", {
          srcPath,
          dest,
          sessionId,
          reason: err instanceof Error ? err.message : String(err),
        })
        throw err
      }
    },
  )

  // 代码类型工作区(统一文件树)的上传落点:把源文件直接拷进 <baseDir>/<relDir>/ (项目相对目录,
  // 空串 = 项目根)。relDir 由 design-files 面板传入当前导航文件夹。与 copy-file-to-session-uploads
  // 同一套 landingName/collisionFreePath 规则;relDir 含 .. / ~ 时响亮报错(SPEC-INS-026 §4.1)。
  ipcMain.handle(
    "copy-file-to-project-dir",
    async (_event: IpcMainInvokeEvent, srcPath: string, baseDir: string, relDir: string, filename: string) => {
      await assertWorkspaceRoot(baseDir)
      const source = await assertPathUnderRoot(srcPath, await trustedWorkspaceRoots())
      const cleanDir = sanitizeProjectRelDir(relDir)
      if (cleanDir === null) {
        const reason = `LANDING_DIR_REJECTED: ${relDir}`
        log.error("[octo:worktree] upload-dir-rejected", { srcPath, relDir })
        throw new Error(reason)
      }
      const targetDir = cleanDir ? join(baseDir, cleanDir) : baseDir
      await ensureWorktreeDir(targetDir)

      let safeName: string
      try {
        safeName = landingName(filename)
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        log.error("[octo:worktree] upload-name-rejected", { srcPath, filename, reason })
        throw err
      }
      const dest = collisionFreePath(targetDir, safeName)
      try {
        await copyFile(source, dest)
        console.log("[octo:worktree] upload-copy-to-project ok", { srcPath, dest, relDir: cleanDir })
        return dest
      } catch (err) {
        console.error("[octo:worktree] upload-copy-to-project failed", {
          srcPath,
          dest,
          reason: err instanceof Error ? err.message : String(err),
        })
        throw err
      }
    },
  )

  // copy-file-to-project-dir 的字节版:渲染进程内存 blob(粘贴/选择的 File 对象,无源路径)直接写进
  // <baseDir>/<relDir>/,规则与 write-file-to-worktree 同一套,落点为代码工作区统一文件树。
  // 调用方:Make 页图片附件(doImageImport 代码工作区分支,relDir="" 落项目根)。
  ipcMain.handle(
    "write-file-to-project-dir",
    async (_event: IpcMainInvokeEvent, buffer: ArrayBuffer, baseDir: string, relDir: string, filename: string) => {
      await assertWorkspaceRoot(baseDir)
      const cleanDir = sanitizeProjectRelDir(relDir)
      if (cleanDir === null) {
        const reason = `LANDING_DIR_REJECTED: ${relDir}`
        log.error("[octo:worktree] upload-dir-rejected", { relDir })
        throw new Error(reason)
      }
      const targetDir = cleanDir ? join(baseDir, cleanDir) : baseDir
      await ensureWorktreeDir(targetDir)

      let safeName: string
      try {
        safeName = landingName(filename)
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        log.error("[octo:worktree] upload-name-rejected", { filename, reason })
        throw err
      }
      const dest = collisionFreePath(targetDir, safeName)
      try {
        await writeFile(dest, Buffer.from(buffer))
        console.log("[octo:worktree] upload-write-to-project ok", { dest, relDir: cleanDir, bytes: buffer.byteLength })
        return dest
      } catch (err) {
        console.error("[octo:worktree] upload-write-to-project failed", {
          dest,
          reason: err instanceof Error ? err.message : String(err),
        })
        throw err
      }
    },
  )

  // 「拉取/提交代码」:在指定目录执行白名单 git 子命令。
  ipcMain.handle(
    "git-command",
    async (
      _event: IpcMainInvokeEvent,
      cwd: string,
      args: string[],
    ): Promise<{ ok: boolean; code: number; stdout: string; stderr: string }> => {
      const allowed = new Set(["remote", "pull", "add", "commit", "push"])
      // 允许前导 -c 配置对
      const allowedCfg = new Set(["push.default=upstream"])
      if (typeof cwd !== "string" || !isAbsolute(cwd)) throw new Error(`GIT_CWD_REJECTED: ${cwd}`)
      await assertWorkspaceRoot(cwd)
      const original = Array.isArray(args) ? args : []
      const rest = [...original]
      const prefix: string[] = []
      while (rest.length >= 2 && rest[0] === "-c") {
        if (typeof rest[1] !== "string" || !allowedCfg.has(rest[1])) {
          throw new Error(`GIT_ARGS_REJECTED: ${JSON.stringify(args)}`)
        }
        prefix.push(rest.shift()!, rest.shift()!)
      }
      if (typeof rest[0] !== "string" || !allowed.has(rest[0])) {
        throw new Error(`GIT_ARGS_REJECTED: ${JSON.stringify(args)}`)
      }
      validateGitArgs(rest)
      if (!existsSync(cwd)) {
        // Node 对「cwd 不存在」与「二进制不存在」都报 spawn ENOENT,先校验 cwd 避免误诊
        log.error("[octo:git] cwd missing", { cwd })
        throw new Error(`GIT_CWD_MISSING: ${cwd}`)
      }
      const gitBin = await gitExecutable()
      if (!gitBin) {
        log.error("[octo:git] git executable not found", { cwd })
        throw new Error("GIT_NOT_FOUND: git 可执行文件未找到，请安装 git 后重试")
      }
      return await new Promise((resolve, reject) => {
        execFile(
          gitBin,
          [...prefix, ...rest],
          { cwd, encoding: "utf-8", windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
          (err, stdout, stderr) => {
            if (err && typeof err.code !== "number") {
              log.error("[octo:git] spawn failed", { git: gitBin, cwd, args: args.join(" "), code: err.code, reason: err.message })
              reject(err)
              return
            }
            resolve({ ok: !err, code: err ? (err.code as number) : 0, stdout: stdout ?? "", stderr: stderr ?? "" })
          },
        )
      })
    },
  )

  const download = shareScheduledDownloads(
    async (
      url: string,
      namespace: string,
      filename: string,
      baseDir?: string,
      sessionId?: string,
      scheduled = false,
    ) => {
      // R-166 / M11-0-2: only remote http(s) resources may be materialized
      // (`file:` and other protocols are refused before anything touches disk).
      const remoteUrl = assertRemoteHttpUrl(url)
      // 拒绝类失败响亮报错(SPEC-INS-026 §4.1):含分隔符 / `..` 的名字不静默改名。渲染端按
      // LANDING_NAME_REJECTED 前缀识别为「重试无用」,toast 提示并保留原链接供手动下载。
      let safeName: string
      try {
        safeName = landingName(filename)
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        log.error("[octo:worktree] materialize-rejected", { url, filename, sessionId, reason })
        console.error("[octo:worktree] materialize-rejected", { url, filename, sessionId, reason })
        throw err
      }
      // baseDir 与 sessionId 都提供时落 <baseDir>/.octo/<sessionId>/outputs/(用户可见、可管理、按会话隔离);
      // 缺一不可时 fallback 走 OS 临时目录(无项目场景 / 无会话 / 纯一次性预览,非持久)。
      const persistent = !!(baseDir && baseDir.length > 0 && sessionId && sessionId.length > 0)
      if (persistent) await assertWorkspaceRoot(baseDir!)
      const dir = persistent
        ? join(baseDir!, ".octo", sanitizeSessionSegment(sessionId!), "outputs")
        : join(app.getPath("temp"), "octo")

      // 内存快路径的键带上 dir(已含 sessionId):Map 是模块级、跨会话共享,只按 URI 记会让「同一 URI 被
      // 会话 A、B 分别引用」时 B 命中 A 的落点、指向 A 的会话目录。带 dir 前缀后,Map 成为「本会话清单」的
      // 忠实缓存,与持久清单答案一致(纯提速、无跨会话 alias)。
      if (scheduled) await checkScheduledFolder(dir, MATERIALIZED_MANIFEST)
      const cacheKey = `${dir}::${namespace}`

      // 幂等 ①:进程内快路径。命中且文件仍在 → 复用,绝不 re-fetch/覆盖。
      const cached = materializedByNamespace.get(cacheKey)
      if (cached && existsSync(cached)) {
        console.log("[octo:worktree] result-materialize", { filename: safeName, path: cached, sessionId, reused: true })
        return cached
      }

      await ensureWorktreeDir(dir)

      // 幂等 ②:磁盘持久清单(跨重启/重装存活,#90)。同样按 URI 命中、且落地文件仍在 → 复用并回填内存 Map。
      if (persistent) {
        const entry = readMaterializedManifest(dir)[namespace]
        if (entry?.file && (!scheduled || (basename(entry.file) === entry.file && !entry.file.startsWith(".")))) {
          const abs = join(dir, entry.file)
          if (existsSync(abs) && (!scheduled || (await lstat(abs)).isFile())) {
            materializedByNamespace.set(cacheKey, abs)
            console.log("[octo:worktree] result-materialize", {
              filename: safeName,
              path: abs,
              sessionId,
              reused: true,
            })
            return abs
          }
        }
      }

      // 前台维持原有选名时机；后台由独占写入处理同名并发。
      const destination = scheduled ? undefined : collisionFreePath(dir, safeName)
      // net.fetch 走 Chromium 网络栈,理由同 download-resource;失败落 main.log(electron-log),
      // 裸 console.log 进不了 main.log,内网远程排障只有这份文件可看。
      const res = await net.fetch(remoteUrl, scheduled ? {
        credentials: "omit", redirect: "error", signal: AbortSignal.timeout(30_000),
      } : undefined).catch((err: unknown) => {
        const reason = describeNetworkError(err)
        log.error("[octo:worktree] result-materialize-failed", { url, filename: safeName, sessionId, reason })
        throw new Error(`下载失败: ${reason} (${url})`)
      })
      if (!res.ok) {
        log.error("[octo:worktree] result-materialize-failed", {
          url,
          filename: safeName,
          sessionId,
          status: res.status,
          statusText: res.statusText,
        })
        throw new Error(`下载失败: HTTP ${res.status} ${res.statusText} (${url})`)
      }
      const buf = Buffer.from(await res.arrayBuffer())
      if (scheduled) await checkScheduledFolder(dir, MATERIALIZED_MANIFEST)
      const destPath = destination ?? await saveScheduledResource(dir, safeName, buf)
      if (destination) await writeFile(destination, buf)
      materializedByNamespace.set(cacheKey, destPath)
      if (persistent) recordMaterialized(dir, namespace, basename(destPath))
      console.log("[octo:worktree] result-materialize", {
        filename: safeName,
        path: destPath,
        sessionId,
        reused: false,
      })
      return destPath
    },
  )
  ipcMain.handle("download-resource-to-temp", (_event, url, namespace, filename, directory, sessionID) =>
    download(url, namespace, filename, directory, sessionID),
  )

  ipcMain.handle("write-file-buffer", async (_event: IpcMainInvokeEvent, path: string, buffer: ArrayBuffer) => {
    const target = await authorizeIpcPath(path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, Buffer.from(buffer))
  })

  ipcMain.handle("set-uploads-dir", async (_event: IpcMainInvokeEvent, dir: string) => {
    const target = await authorizeIpcPath(dir)
    await mkdir(target, { recursive: true })
    setUploadsDir(target)
  })

  ipcMain.handle("get-uploads-dir", async () => getUploadsDir())

  ipcMain.handle("save-upload-image", async (_event: IpcMainInvokeEvent, buffer: ArrayBuffer, sessionId: string) => {
    const baseDir = getUploadsDir()
    if (!baseDir || !sessionId) throw new Error("base dir or session not set")
    // R-163: 与本文件其它 4 处一致——渲染进程不是安全边界，`../` 不能逃逸 uploads 根。
    const uploadsDir = join(baseDir, sanitizeSessionSegment(sessionId), "uploads")
    await mkdir(uploadsDir, { recursive: true })
    const buf = Buffer.from(buffer)
    const hash = createHash("sha256").update(buf).digest("hex").slice(0, 16)
    const ext = detectImageExt(buf)
    const filename = `${hash}.${ext}`
    const filePath = join(uploadsDir, filename)
    if (!existsSync(filePath)) await writeFile(filePath, buf)
    // 返回的 URL 也要用净化后的片段，否则预览服务器按原始 id 找不到文件。
    return `/history/${sanitizeSessionSegment(sessionId)}/uploads/${filename}`
  })

  // 把图片写到 prototype.html 同级 uploads 目录，返回相对 URL（uploads/<hash>.<ext>）。
  // iframe 经 local:// 加载 prototype.html，相对路径自然解析到同目录 uploads/，由 local:// handler 直接读盘服务。
  ipcMain.handle("save-prototype-image", async (_event: IpcMainInvokeEvent, buffer: ArrayBuffer, dir: string) => {
    if (!dir) throw new Error("uploads dir not set")
    // D-SEC-6①:dir 由渲染进程给 → 必须落在允许根内(此前可往任意目录写图片)。
    const target = await authorizeIpcPath(dir)
    await mkdir(target, { recursive: true })
    const buf = Buffer.from(buffer)
    const hash = createHash("sha256").update(buf).digest("hex").slice(0, 16)
    const ext = detectImageExt(buf)
    const filename = `${hash}.${ext}`
    const filePath = join(target, filename)
    if (!existsSync(filePath)) await writeFile(filePath, buf)
    return `uploads/${filename}`
  })

  // insight markdown 编辑器自动保存:把编辑后的文本覆盖写回本地产物文件。
  // 渲染进程不是安全边界 —— 主进程独立校验路径,避免被构造路径越权写系统文件。见 §5 / §7。
  // 两类合法目标:
  //   ① uri 产物:downloadResourceToTemp 落到 <projectDir>/.octo/<sessionId>/outputs/ 或 OS 临时目录(octo/);
  //   ② .octo/downloads 下的产物。
  // D-SEC-6①(6-1=接受):**白名单外一律拒绝** —— 此前「白名单外只要目标已存在且为普通文件即可写」
  // 等于任意已存在文件覆盖写(~/.zshrc、~/.ssh/authorized_keys → 持久化向量)。符号链接拒绝保留。
  ipcMain.handle("write-file", async (_event: IpcMainInvokeEvent, path: string, content: string) => {
    const resolved = resolvePath(path)
    const tempRoot = resolvePath(join(app.getPath("temp"), "octo"))
    // SPEC-INS-014 v2:产物/附件落点变成 .octo/<sessionId>/{uploads,outputs}(会话段可变,故按
    // 分段比对而非固定子串);旧 v1 扁平路径(insight/sources、insight/outputs)不再放行 ——
    // Insight tab 是纯内存 signal、不跨重启持久化,不存在"存活 tab 引用旧路径"的场景。
    const inWorktree = isInsightSessionWorktreePath(resolved)
    const inDownloads = resolved.includes(`${sep}.octo${sep}downloads${sep}`)
    const inTemp = resolved === tempRoot || resolved.startsWith(tempRoot + sep)
    if (!inWorktree && !inDownloads && !inTemp) {
      throw new Error(`拒绝写入(白名单外路径): ${path}`)
    }
    // M12-2-7: the string whitelist was not a realpath boundary; an ancestor
    // symlink could still redirect the write outside the workspace.
    await assertPathUnderRoot(resolved, await fileAccessRoots(), await currentWorkspaceRoots())
    const lst = await lstat(resolved).catch(() => null)
    if (lst?.isSymbolicLink()) {
      throw new Error(`拒绝写入(目标为符号链接): ${path}`)
    }
    await mkdir(dirname(resolved), { recursive: true })
    await writeFile(resolved, content, "utf-8")
  })

  ipcMain.handle("read-file-buffer", async (_event: IpcMainInvokeEvent, path: string, strict?: boolean) => {
    // D-SEC-6①:授权在 try 之外 —— 拒绝必须抛,不能被下面的 ENOENT 兜底吞成 null。
    const target = await authorizeIpcPath(path)
    try {
      const buf = await readFile(target)
      return toExactArrayBuffer(buf)
    } catch (error) {
      if (strict && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      return null
    }
  })

  // 大文件归档:只 stat 不读盘,返回文件大小供渲染端判定是否走流式 fetch(local://).blob() 路径
  // (read-file-buffer 整份读,>1.8GiB 越 V8 ArrayBuffer / IPC 结构化克隆 ~2GB 上限,RangeError 静默成 null)。
  // 非普通文件(目录 / 不存在)返回 null。
  ipcMain.handle("stat-file", async (_event: IpcMainInvokeEvent, path: string) => {
    const target = await authorizeIpcPath(path)
    try {
      const s = await stat(target)
      if (!s.isFile()) return null
      return { size: s.size, mtimeMs: s.mtimeMs }
    } catch {
      return null
    }
  })

  // 递归列目录(M9-27:加了白名单边界)。渲染进程不是安全边界 —— 它能传任意路径让主进程递归 walk,
  // 等于一个全盘目录枚举器(~/.ssh 也能列)。边界全部收在主进程,策略与符号链接口径见 ./list-directory.ts:
  //   · 只允许三类根:已授权工作区(登记表)、应用数据目录(userData)、显式授权的产物目录
  //     (OS 临时目录 octo/、previewdist、uploads 根,以及经原生目录选择框授权的目录);
  //   · 字面 + realpath 双重归属校验,根内软链指到根外一律拒绝;遍历时软链一律不跟随、不列出;
  //   · 深度 / 条数 / 总大小上限,触顶即返回结构化截断信号({ entries, truncated, truncatedBy, limits }),
  //     不再静默返回「看起来完整」的部分列表;
  //   · node_modules 跳过改为参数 skipNodeModules(默认 true,既有调用方不传参 → 行为不变)。
  // 整条链路仍走异步 fs(原来的 readdirSync/statSync 在大目录上会把主进程主线程整段卡住)。
  // 返回值是结构化对象而非「带附加属性的数组」:实测数组的自有属性过不了 Electron IPC 的结构化克隆
  // (contextBridge 同样会丢),挂 truncated 的数组到渲染端只剩纯数组,截断信号会静默丢失。
  // preload 侧保留只取 entries 的旧形状适配器,给尚未迁移的调用方用(见 preload/index.ts)。
  ipcMain.handle(
    "list-directory",
    async (_event: IpcMainInvokeEvent, dirPath: string, options?: ListDirectoryOptions) => {
      const uploadsDir = getUploadsDir()
      const roots = [
        app.getPath("userData"),
        join(app.getPath("temp"), "octo"),
        previewDistDir(),
        ...(uploadsDir ? [uploadsDir] : []),
        ...(await readAuthorizedWorkspaceRoots(authorizedRootsFile())),
        // D-SEC-6-6 (M11-0-4): the same current-workspace roots the file IPC
        // guards use — list-directory and file reads must agree on the boundary.
        ...(await currentWorkspaceRoots()),
      ]
      try {
        return await listDirectory(dirPath, roots, options ?? {})
      } catch (err) {
        log.warn("[octo:list-directory] denied", { dirPath, reason: err instanceof Error ? err.message : String(err) })
        throw err
      }
    },
  )

  // 显式授权一个目录给 list-directory(用户经原生目录选择框确认 —— 这是唯一「用户同意」的授权入口)。
  // 典型场景:Agent 用 write 工具把产物写到了工作区之外(如 ~/Downloads),历史/归档要列它的同级目录。
  ipcMain.handle("authorize-list-root", async (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const result = win
      ? await dialog.showOpenDialog(win, { properties: ["openDirectory"], title: "选择允许读取的目录" })
      : await dialog.showOpenDialog({ properties: ["openDirectory"], title: "选择允许读取的目录" })
    if (result.canceled || !result.filePaths[0]) return null
    await authorizeWorkspaceRoot(result.filePaths[0], authorizedRootsFile())
    return result.filePaths[0]
  })

  // D-SEC-6①(6-3=保留):文件类 IPC 的**显式授权通道** —— 用户在主进程原生对话框里选一个目录,
  // 本次会话内放行(默认仍拒绝;不落盘,重启即失效,与 authorize-list-root 的持久登记区分)。
  ipcMain.handle("authorize-file-root", async (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const dialogOpts = { properties: ["openDirectory" as const], title: "选择允许读写的目录" }
    const result = win ? await dialog.showOpenDialog(win, dialogOpts) : await dialog.showOpenDialog(dialogOpts)
    if (result.canceled || !result.filePaths[0]) return null
    authorizeDialogDirectory(result.filePaths[0])
    return result.filePaths[0]
  })

  // 轻量存在性检查：只 stat 不读盘，供打开前预检用（避免为判断"文件在不在"把整份文件读进内存）。
  // 语义与 read-file-buffer 对齐：仅当目标是一个存在的普通文件时返回 true，其余(不存在/是目录/无权限等)一律 false。
  // D-SEC-6①(C 类):只回答**允许根内**的路径 —— 白名单外一律 false(不泄露存在性,也不抛,保持"预检永不抛"的既有约定)。
  ipcMain.handle("file-exists", async (_event: IpcMainInvokeEvent, path: string) => {
    const target = await authorizeIpcPath(path).catch((err: unknown) => {
      log.warn("[octo:path] file-exists denied", { path, reason: err instanceof Error ? err.message : String(err) })
      return null
    })
    if (!target) return false
    try {
      return (await stat(target)).isFile()
    } catch {
      return false
    }
  })

  // 目录存在性检查:仅当目标是一个存在的目录时返回 true(与 file-exists 对称)
  ipcMain.handle("dir-exists", async (_event: IpcMainInvokeEvent, path: string) => {
    const target = await authorizeIpcPath(path).catch((err: unknown) => {
      log.warn("[octo:path] dir-exists denied", { path, reason: err instanceof Error ? err.message : String(err) })
      return null
    })
    if (!target) return false
    try {
      return (await stat(target)).isDirectory()
    } catch {
      return false
    }
  })

  ipcMain.handle("delete-file", async (_event: IpcMainInvokeEvent, path: string, strict?: boolean) => {
    const target = await authorizeIpcPath(path)
    try {
      await unlink(target)
    } catch (error) {
      if (strict && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
  })

  // 原子重命名：同文件系统内 fs.rename 是原子的，供"写临时文件 → rename 到目标"模式使用，
  // 避免大文件/JSON 落盘过程中崩溃导致目标文件被截断（如 prototype data.js 本地编辑回写）。
  // 跨文件系统会失败，调用方应保证 src/dest 同目录。
  // D-SEC-6①:源与目标都必须在允许根内(此前是任意移动/覆盖)。
  ipcMain.handle("rename-file", async (_event: IpcMainInvokeEvent, srcPath: string, destPath: string) => {
    const src = await authorizeIpcPath(srcPath)
    const dest = await authorizeIpcPath(destPath)
    await rename(src, dest)
  })

  ipcMain.handle("read-clipboard-image", () => {
    const image = clipboard.readImage()
    if (image.isEmpty()) return null
    const buffer = image.toPNG().buffer
    const size = image.getSize()
    return { buffer, width: size.width, height: size.height }
  })

  // SPEC-INS-011:debug 工具 snapshot 用 —— 主进程写剪贴板(不受 renderer DevTools 缺用户手势限制)
  ipcMain.handle("write-clipboard-text", (_event: IpcMainInvokeEvent, text: string) => {
    clipboard.writeText(text)
  })

  ipcMain.on("show-notification", (_event: IpcMainEvent, title: string, body?: string) => {
    new Notification({ title, body }).show()
  })

  ipcMain.handle("get-window-count", () => BrowserWindow.getAllWindows().length)

  ipcMain.handle("get-window-focused", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    return win?.isFocused() ?? false
  })

  ipcMain.handle("set-window-focus", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    win?.focus()
  })

  ipcMain.handle("show-window", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    win?.show()
  })

  ipcMain.on("relaunch", () => {
    app.relaunch()
    app.exit(0)
  })

  ipcMain.handle("get-zoom-factor", (event: IpcMainInvokeEvent) => event.sender.getZoomFactor())
  ipcMain.handle("set-zoom-factor", (event: IpcMainInvokeEvent, factor: number) => {
    event.sender.setZoomFactor(factor)
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    updateTitlebar(win)
  })
  ipcMain.handle("set-titlebar", (event: IpcMainInvokeEvent, theme: TitlebarTheme) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    setTitlebar(win, theme)
  })
  ipcMain.handle("set-titlebar-overlay-hidden", (event: IpcMainInvokeEvent, hidden: boolean) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    setTitlebarOverlayHidden(win, hidden)
  })

  // Use ~/.config/octo/ (xdg-basedir convention) instead of Electron userData
  const getOctoConfigPath = () => {
    const xdgConfig = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
    return join(xdgConfig, "octo")
  }
  // 这四个必须是字符串常量,不能改成函数:内网合并代码(jk 标记段内)按裸变量字符串引用,
  // 函数化后 existsSync/join 收到的是函数,抛 "path must be of type string" → 添加技能报
  // "string 地址"错误(2026-10 内网事故)。registerIpcHandlers 在模块加载时执行(早于
  // setActiveStorage),所以这些值固定取主进程 env 的 XDG 路径,不随 app-data-fallback
  // 覆盖漂移 —— 已知且可接受(2026-10 用户决策)。
  const skillsConfigPath = join(getOctoConfigPath(), "skills.json")
  const skillConfigPath = join(getOctoConfigPath(), "skill_config.json")
  const assetsConfigPath = join(getOctoConfigPath(), "assets_config.json")
  const octoSkillDir = join(getOctoConfigPath(), "skill")

  /** 从 ~/.config/octo/skill 目录扫描，重新生成 skill_config.json（panel + agent 结构） */
  function regenerateSkillConfig() {
    try {
      if (!existsSync(octoSkillDir)) return false

      const skillNames = readdirSync(octoSkillDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .filter((name) => existsSync(join(octoSkillDir, name, "SKILL.md")))
        .sort()

      const panelSkills = skillNames.map((name, index) => ({
        label: name,
        description: name,
        path: `./skill/${name}/SKILL.md`,
        id: index + 1,
        enable: true,
      }))

      const skillMap: Record<string, { description: string; import: boolean; type: string }> = {}
      for (const name of skillNames) {
        skillMap[name] = { description: name, import: true, type: "octo_make" }
      }

      mkdirSync(dirname(skillConfigPath), { recursive: true })
      writeFileSync(
        skillConfigPath,
        JSON.stringify(
          {
            skill: skillMap,
            panel: { octo_make: panelSkills },
            agent: { octo_make: skillNames },
          },
          null,
          2,
        ),
        "utf-8",
      )
      return true
    } catch (err) {
      console.error("regenerateSkillConfig failed", err)
      return false
    }
  }

  /** 从 skills.json 同步生成 skill_config.json */
  function syncSkillConfig() {
    try {
      if (!existsSync(skillsConfigPath)) return
      const raw = JSON.parse(readFileSync(skillsConfigPath, "utf-8"))
      const skillEntries: Record<string, { description?: string; import?: boolean; type?: string }> = raw.skill ?? {}

      const skillMap: Record<string, { description?: string; import?: boolean; type?: string }> = {}
      const agentMap: Record<string, string[]> = { octo_insight: [], octo_make: [], octo_studio: [] }

      for (const [name, entry] of Object.entries(skillEntries)) {
        if (entry.import === false) continue
        skillMap[name] = { description: entry.description, import: entry.import, type: entry.type }
        const t = entry.type || "common"
        if (t === "common") {
          for (const key of Object.keys(agentMap)) {
            agentMap[key].push(name)
          }
        } else if (t in agentMap) {
          agentMap[t].push(name)
        }
      }

      writeFileSync(skillConfigPath, JSON.stringify({ skill: skillMap, agent: agentMap }, null, 2), "utf-8")
    } catch (err) {
      console.error("syncSkillConfig failed", err)
    }
  }

  // jk-j60099994-replace-with-60062650-main-skills-ipc-3-start
  // jk-j60099994-replace-with-60062650-main-skills-ipc-3-end

  ipcMain.handle("get-skills-config", () => {
    try {
      if (!existsSync(skillsConfigPath)) return {}
      return JSON.parse(readFileSync(skillsConfigPath, "utf-8"))
    } catch {
      return {}
    }
  })

  ipcMain.handle("set-skills-config", (_event: IpcMainInvokeEvent, config: Record<string, unknown>) => {
    try {
      // 写入 skill_config.json（新格式）
      mkdirSync(dirname(skillConfigPath), { recursive: true })
      writeFileSync(skillConfigPath, JSON.stringify(config, null, 2), "utf-8")
      // skill_config 是全局配置,写完即通知 sidecar 失效缓存,避免 server 继续读旧清单
      void SkillRefresh.refreshSidecarSkills()
    } catch (err) {
      console.error("set-skills-config failed", err)
      throw new Error(`Failed to save skill config: ${err instanceof Error ? err.message : String(err)}`)
    }
  })

  ipcMain.handle("get-skill-config", () => {
    try {
      if (!existsSync(skillConfigPath)) return {}
      return JSON.parse(readFileSync(skillConfigPath, "utf-8"))
    } catch {
      return {}
    }
  })

  ipcMain.handle("get-assets-config", () => {
    try {
      if (!existsSync(assetsConfigPath)) return {}
      return JSON.parse(readFileSync(assetsConfigPath, "utf-8"))
    } catch {
      return {}
    }
  })

  ipcMain.handle("set-assets-config", (_event: IpcMainInvokeEvent, config: Record<string, unknown>) => {
    try {
      mkdirSync(dirname(assetsConfigPath), { recursive: true })
      writeFileSync(assetsConfigPath, JSON.stringify(config, null, 2), "utf-8")
    } catch (err) {
      console.error("set-assets-config failed", err)
      throw new Error(`Failed to save assets config: ${err instanceof Error ? err.message : String(err)}`)
    }
  })

  // jk-j60099994-replace-with-60062650-main-skills-ipc-4-start
  ipcMain.handle("get-skills-by-usage", (_event: IpcMainInvokeEvent, usage: string) => {
    try {
      if (!existsSync(skillConfigPath)) return []
      const config = JSON.parse(readFileSync(skillConfigPath, "utf-8")) as { skill?: Record<string, Record<string, unknown>> }
      const result: Array<Record<string, unknown>> = []
      for (const entry of Object.values(config.skill ?? {})) {
        if (entry && typeof entry === "object" && entry.usage === usage) {
          result.push(entry)
        }
      }
      return result
    } catch (err) {
      console.error("get-skills-by-usage failed", err)
      return []
    }
  })

  ipcMain.handle("get-skill-key-by-name", (_event: IpcMainInvokeEvent, skillName: string) => {
    try {
      if (!existsSync(skillConfigPath)) return undefined
      const config = JSON.parse(readFileSync(skillConfigPath, "utf-8")) as { skill?: Record<string, Record<string, unknown>> }
      const entries = Object.entries(config.skill ?? {})
      for (const [key, entry] of entries) {
        if (entry && typeof entry === "object" && entry.skillName === skillName) {
          return key
        }
      }
      for (const [key, entry] of entries) {
        if (entry && typeof entry === "object" && entry.name === skillName) {
          return key
        }
      }
      return undefined
    } catch (err) {
      console.error("get-skill-key-by-name failed", err)
      return undefined
    }
  })
  
  ipcMain.handle("set-skill-config", (_event: IpcMainInvokeEvent, config: Record<string, unknown>) => {
    try {
      mkdirSync(dirname(skillConfigPath), { recursive: true })
      writeFileSync(skillConfigPath, JSON.stringify(config, null, 2), "utf-8")
      // skill_config 是全局配置,写完即通知 sidecar 失效缓存,避免 server 继续读旧清单
      void SkillRefresh.refreshSidecarSkills()
    } catch (err) {
      console.error("set-skill-config failed", err)
      throw new Error(`Failed to save skill config: ${err instanceof Error ? err.message : String(err)}`)
    }
  })

  ipcMain.handle("set-Design-System-Skill-Config", async (_event: IpcMainInvokeEvent, skillName: string) => {
  })
  // jk-j60099994-replace-with-60062650-main-skills-ipc-4-end

  ipcMain.handle("get-skill-content", async (_event: IpcMainInvokeEvent, skillName: string) => {
    try {
      if (!isSafePathSegment(skillName)) return { success: false, error: "invalid skill name" }
      const skillDir = join(getOctoConfigPath(), "skill", skillName)
      const skillMdPath = join(skillDir, "SKILL.md")

      if (!existsSync(skillMdPath)) {
        return { success: false, error: "SKILL.md not found" }
      }

      const content = readFileSync(skillMdPath, "utf-8")

      const allFiles = globSync("**/*", { cwd: skillDir })
      const files = allFiles
        .filter((f) => {
          const fullPath = join(skillDir, f)
          return existsSync(fullPath) && statSync(fullPath).isFile() && f !== "SKILL.md"
        })
        .slice(0, 10)
        .map((f) => `<file>${join(skillDir, f)}</file>`)
        .join("\n")

      return {
        success: true,
        name: skillName,
        content: content.trim(),
        baseDir: pathToFileURL(skillDir).href,
        files,
      }
    } catch (err) {
      console.error("get-skill-content failed", err)
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // jk-j60099994-replace-with-60062650-main-skills-ipc-5-start
  // D-SEC-6②(6-2=接受):sourcePath 不再由渲染进程给 —— 改为**主进程弹窗选目录**,
  // 目标名走 isSafePathSegment(basename),复制后仍 regenerateSkillConfig()。
  // (此前渲染进程可指定任意目录 → 任意目录复制进 skill 目录并进入模型可见范围 = 提示注入向量。)
  ipcMain.handle("add-skill", async (event: IpcMainInvokeEvent, sourcePath?: string) => {
    try {
      if (sourcePath) log.warn("[octo:skill] add-skill 忽略渲染进程传入的 sourcePath", { sourcePath })
      const win = BrowserWindow.fromWebContents(event.sender)
      const dialogOpts = { properties: ["openDirectory" as const], title: "选择要安装的 skill 目录" }
      const result = win ? await dialog.showOpenDialog(win, dialogOpts) : await dialog.showOpenDialog(dialogOpts)
      if (result.canceled || !result.filePaths[0]) return { success: false, error: "未选择目录" }

      const picked = result.filePaths[0]
      const skillName = basename(picked)
      if (!isSafePathSegment(skillName)) {
        return { success: false, error: "skill 目录名非法" }
      }

      const octoSkillDir = join(getOctoConfigPath(), "skill")
      mkdirSync(octoSkillDir, { recursive: true })

      const destDir = join(octoSkillDir, skillName)

      if (existsSync(destDir)) {
        return { success: false, error: "同名 skill 已存在" }
      }

      cpSync(picked, destDir, { recursive: true })

      // 重新生成 skill_config.json（从 ~/.config/octo/skill 目录扫描）
      regenerateSkillConfig()
      void SkillRefresh.refreshSidecarSkills()

      return { success: true, skillName }
    } catch (err) {
      console.error("add-skill failed", err)
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  // jk-j60099994-replace-with-60062650-main-skills-ipc-5-end

  ipcMain.handle("ensure-skill-config", () => {
    // 仅确保目录存在，不重新生成。如果文件不存在则创建空
    if (!existsSync(skillConfigPath)) {
      mkdirSync(dirname(skillConfigPath), { recursive: true })
      writeFileSync(skillConfigPath, "{}", "utf-8")
    }
  })

  ipcMain.handle("open-skill-folder", async () => {
    const octoSkillDir = join(getOctoConfigPath(), "skill")
    if (existsSync(octoSkillDir)) {
      await shell.openPath(octoSkillDir)
    } else {
      mkdirSync(octoSkillDir, { recursive: true })
      await shell.openPath(octoSkillDir)
    }
  })

  // ── 设置-MCP 页:编辑全局配置文件的 mcp 段 ──────────────────────────────
  // jsonc modify/applyEdits 保留注释(先例 cli/cmd/mcp.ts addMcpToConfig)。
  // 内置 MCP 名单与服务端 builtin-mcp.ts BUILTIN_MCP_KEYS 同步,内置条目不经此通道管理。
  // 写入后由 renderer 调 global.dispose 重建实例重读配置(见 packages/app settings-mcp.tsx)。
  const BUILTIN_MCP_KEYS = new Set(["uxr-tool", "pixso", "octo-d2c"])

  // 复刻 opencode config.ts globalConfigFile():先 ~/.config/octo 后 ~/.config/opencode,
  // 目录内 octo.json > octo.jsonc > opencode.json > opencode.jsonc > config.json,默认前者 octo.json。
  // 路径走 effectiveXdgConfigHome():server 端 loadGlobal 从 sidecar 自己的 octoConfig 读,
  // app-data-fallback 覆盖时两边必须同目录,否则 MCP 配置写入后 server 读不到。
  function globalMcpConfigFile() {
    const xdgConfig = effectiveXdgConfigHome()
    const names = ["octo.json", "octo.jsonc", "opencode.json", "opencode.jsonc", "config.json"]
    for (const dir of [join(xdgConfig, "octo"), join(xdgConfig, "opencode")]) {
      for (const name of names) {
        const file = join(dir, name)
        if (existsSync(file)) return file
      }
    }
    return join(xdgConfig, "octo", names[0])
  }

  ipcMain.handle(
    "mcp-config-write",
    (_event: IpcMainInvokeEvent, arg: { op: "set" | "remove"; name: string; value?: Record<string, unknown> }) => {
      try {
        if (!/^[a-zA-Z0-9_-]+$/.test(arg.name)) {
          throw new Error(`Invalid MCP server name: ${arg.name}`)
        }
        if (BUILTIN_MCP_KEYS.has(arg.name)) {
          throw new Error(`Built-in MCP server "${arg.name}" is managed by octo and cannot be modified`)
        }
        if (arg.op === "set" && (!arg.value || typeof arg.value !== "object" || Array.isArray(arg.value))) {
          throw new Error("MCP config value must be an object")
        }
        const file = globalMcpConfigFile()
        let text = "{}"
        if (existsSync(file)) text = readFileSync(file, "utf-8")
        // jsonc-parser 约定:value 传 undefined 即删除该 key
        const edits = modify(text, ["mcp", arg.name], arg.op === "set" ? arg.value : undefined, {
          formattingOptions: { tabSize: 2, insertSpaces: true },
        })
        const result = applyEdits(text, edits)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, result, "utf-8")
      } catch (err) {
        console.error("mcp-config-write failed", err)
        throw new Error(`Failed to write MCP config: ${err instanceof Error ? err.message : String(err)}`)
      }
    },
  )

  ipcMain.handle("html-to-pdf", async (_event: IpcMainInvokeEvent, html: string) => {
    const win = new BrowserWindow({
      width: 1920,
      height: 1080,
      show: false,
      // R-163 (M11-0-4): the hidden window renders renderer-supplied HTML, so
      // it gets the strict sandbox (no node, no same-origin escape, no popups).
      webPreferences: {
        offscreen: true,
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        webSecurity: true,
      },
    })
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    win.webContents.on("will-navigate", (event) => event.preventDefault())
    try {
      await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
      const pdfData = await win.webContents.printToPDF({
        printBackground: true,
        pageSize: { width: 1920 * 0.264583, height: 1080 * 0.264583 },
      })
      return pdfData.buffer as ArrayBuffer
    } finally {
      win.destroy()
    }
  })

  ipcMain.handle(
    "capture-preview-rect",
    async (event: IpcMainInvokeEvent, rect: { x: number; y: number; width: number; height: number }) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win) return null
      const image = await win.webContents.capturePage(rect)
      if (image.isEmpty()) return null
      return image.toDataURL()
    },
  )

  // 离屏窗口截图:先把当前页面 JSON 写入 previewdist/data.js 的 window.__A2UI_DATA__,
  // 让隐藏窗口启动时直接渲染当前页面(顶层窗口走 __A2UI_DATA__ 路径,不走 postMessage),
  // 截完恢复 data.js。可见界面(含归档弹窗/批注)完全不动,避免遮罩污染与闪烁。
  ipcMain.handle(
    "capture-preview-page",
    async (_event: IpcMainInvokeEvent, opts: { pageJson: unknown; waitForMs?: number }) => {
      const dataJsPath = join(previewDistDir(), "data.js")
      let backup = ""
      try {
        backup = await readFile(dataJsPath, "utf8").catch(() => "")
        const pageJsonObj = typeof opts.pageJson === "string" ? JSON.parse(opts.pageJson) : opts.pageJson
        await writeFile(dataJsPath, `window.__A2UI_DATA__ = ${JSON.stringify(pageJsonObj)};`, "utf8")

        const win = new BrowserWindow({
          width: 1920,
          height: 1080,
          show: false,
          frame: false,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        })
        try {
          await new Promise<void>((resolve) => {
            let done = false
            const finish = () => {
              if (!done) {
                done = true
                resolve()
              }
            }
            win.webContents.once("did-finish-load", finish)
            win.webContents.once("did-fail-load", finish)
            win.webContents.loadURL("http://127.0.0.1:51856").then(finish).catch(finish)
            setTimeout(finish, 15000)
          })
          // 等 runtime 渲染(含图标处理,必要时调用方可调大 waitForMs)
          await new Promise((r) => setTimeout(r, opts.waitForMs ?? 2000))
          const image = await win.webContents.capturePage({ x: 0, y: 0, width: 1920, height: 1080 })
          if (image.isEmpty()) return null
          return image.toDataURL()
        } finally {
          if (!win.isDestroyed()) win.destroy()
        }
      } finally {
        // 回退 data.js,不影响可见 iframe 与后续启动
        await writeFile(dataJsPath, backup, "utf8").catch(() => {})
      }
    },
  )

  // 将 Tailwind 转换为 CSS - By WangQiang - 该注释请勿删除
  ipcMain.handle("tailwind-to-css", (_event: IpcMainInvokeEvent, className: string) => {
    return convertTailwindToCSS(className)
  })

  // 将 CSS 转换为 Tailwind - By WangQiang - 该注释请勿删除
  ipcMain.handle("css-to-tailwind", (_event: IpcMainInvokeEvent, cssObject: Record<string, unknown>) => {
    return convertCssToTailwind(cssObject)
  })

  // pattern 资源目录: ~/.config/octo/prototype/{theme}/pattern/{category}/
  const patternDir = (category: string, theme: string) =>
    join(getOctoConfigPath(), "prototype", theme, "pattern", category)

  // 读取 pattern 资源目录下的 index.json 目录 - By WangQiang - 该注释请勿删除
  ipcMain.handle("get-pattern-index", (_event: IpcMainInvokeEvent, category: string, theme: string = "ICT3.1") => {
    // R-163: theme/category 直接拼进路径，渲染进程传 `../../..` 可遍历读任意目录的 index.json。
    if (!isSafePathSegment(category) || !isSafePathSegment(theme)) return null
    const indexPath = join(patternDir(category, theme), "index.json")
    if (!existsSync(indexPath)) return null
    try {
      return JSON.parse(readFileSync(indexPath, "utf-8"))
    } catch {
      return null
    }
  })

  // 读取 pattern 资源目录下的具体 pattern 文件 - By WangQiang - 该注释请勿删除
  ipcMain.handle(
    "get-pattern-file",
    (_event: IpcMainInvokeEvent, category: string, filename: string, theme: string = "ICT3.1") => {
      if (!isSafePathSegment(category) || !isSafePathSegment(theme) || !isSafePathSegment(filename)) return null
      const filePath = join(patternDir(category, theme), filename)
      if (!existsSync(filePath)) return null
      return readFileSync(filePath, "utf-8")
    },
  )

  // 读取 pattern 预览图片，返回 base64 data URL - By WangQiang - 该注释请勿删除
  const MIME_PREVIEW: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
  }
  ipcMain.handle(
    "get-pattern-preview",
    (_event: IpcMainInvokeEvent, category: string, filename: string, theme: string = "ICT3.1") => {
      if (!isSafePathSegment(category) || !isSafePathSegment(theme) || !isSafePathSegment(filename)) return null
      const filePath = join(patternDir(category, theme), filename)
      if (!existsSync(filePath)) return null
      const buf = readFileSync(filePath)
      const ext = extname(filename).toLowerCase()
      const mime = MIME_PREVIEW[ext] ?? "image/png"
      return `data:${mime};base64,${buf.toString("base64")}`
    },
  )

  // 读取 pattern assets 目录下所有静态资源文件 - By WangQiang - 该注释请勿删除
  ipcMain.handle(
    "get-pattern-assets",
    (_event: IpcMainInvokeEvent, category: string, folderName: string, theme: string = "ICT3.1") => {
      if (!isSafePathSegment(category) || !isSafePathSegment(theme) || !isSafePathSegment(folderName)) return []
      const assetsDir = join(patternDir(category, theme), folderName, "assets")
      if (!existsSync(assetsDir)) return []
      return readdirSync(assetsDir, { withFileTypes: true })
        .filter((d) => d.isFile())
        .map((d) => ({
          filename: d.name,
          buffer: readFileSync(join(assetsDir, d.name)).buffer,
        }))
    },
  )

  // 列出已部署的设计系统目录名 - By WangQiang - 该注释请勿删除
  ipcMain.handle("get-design-systems", () => {
    const root = join(getOctoConfigPath(), "prototype")
    if (!existsSync(root)) return [] as string[]
    try {
      return readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && existsSync(join(root, d.name, "components")))
        .map((d) => d.name)
        .sort()
    } catch {
      return [] as string[]
    }
  })

  // 导出 HUI 代码 - By WangQiang - 该注释请勿删除
  // 上层 options 只暴露 targetLib（选目标组件库 eview-react/eview-ui，可选）；
  // ipc 注入 templateDir（打包态 process.resourcesPath/hui-templates，按 lib 拆子目录由 resolveTemplateDir 拼）；
  // 二者合并后传给 downloadHuiCode 的 options。
  ipcMain.handle(
    "download-hui-code",
    (_event: IpcMainInvokeEvent, input: HuiCodeInput[], options?: { targetLib?: string }) => {
      const ipcOptions = app.isPackaged ? { templateDir: join(process.resourcesPath, "hui-templates") } : {}
      return downloadHuiCode(input, { ...ipcOptions, ...options })
    },
  )

  // 获取当前预览页面地址的文件路径 - By WangQiang - 该注释请勿删除
  ipcMain.handle("get-preview-dist-dir", () => previewDistDir())

  // 将页面转换为pixso转送码 - By WangQiang - 该注释请勿删除
  ipcMain.handle("run-pixso-build", async (_event: IpcMainInvokeEvent, input: string) => {
    // R-163 (M11-0-4): the renderer controls this string and it is handed to an
    // external build script. Keep it to a bounded JSON document (the product
    // contract); anything else is refused before the script is imported.
    if (typeof input !== "string" || input.length > 20_000_000) {
      throw new Error("PIXSO_INPUT_REJECTED: input must be a bounded string")
    }
    try {
      JSON.parse(input)
    } catch {
      throw new Error("PIXSO_INPUT_REJECTED: input must be valid JSON")
    }
    const { pathToFileURL } = await import("node:url")
    const { existsSync } = await import("node:fs")
    const { join } = await import("node:path")

    const buildJsPath = app.isPackaged ? join(process.resourcesPath, "toPixso", "build.js") : "D:/Code/toPixso/build.js"

    if (!existsSync(buildJsPath)) {
      throw new Error(`build.js not found at ${buildJsPath}`)
    }

    try {
      const mod = await import(pathToFileURL(buildJsPath).href)
      const result = await mod.default(input)
      return result
    } catch (err) {
      console.error("[pixso] build failed:", err)
      throw err
    }
  })

  // jk-j60099994-replace-with-yjt-pixso-ipc-1-start
  // jk-j60099994-replace-with-yjt-pixso-ipc-1-end

  ipcMain.handle(
    "export-zip",
    async (
      event: IpcMainInvokeEvent,
      opts: {
        defaultName: string
        files?: { path: string; content: string }[]
        sourceDir?: string
        /** sourceDir 内容在 zip 内的落点（相对路径，默认 ""＝根，如 "assets"） */
        destFolder?: string
        /** 多个源目录各自落到指定 destFolder（sourceDir 的批量版，供多 uploads 目录合并打包） */
        sourceDirs?: { dir: string; destFolder: string }[]
        comment?: string
      },
    ) => {
      // sourceDir 不存在时：有 files 就跳过 sourceDir 继续打代码；
      // 既无 files 又无可用 sourceDir/sourceDirs → 无内容，取消。
      // R-163 (M11-0-4): every directory read by export-zip comes from the
      // renderer, so it must be inside an allowed root first. Entries are
      // bounded to relative paths without `..` (no zip-slip).
      const sourceDir = opts.sourceDir ? await authorizeIpcPath(opts.sourceDir) : undefined
      const sourceDirExists = sourceDir ? existsSync(sourceDir) : false
      const validSourceDirs: { dir: string; destFolder: string }[] = []
      for (const s of opts.sourceDirs ?? []) {
        const dir = await authorizeIpcPath(s.dir)
        if (existsSync(dir)) validSourceDirs.push({ dir, destFolder: s.destFolder })
      }
      const files = (opts.files ?? []).map((file) => ({
        name: assertSafeZipEntry(file.path),
        content: file.content,
      }))
      const destFolder = assertSafeZipFolder(opts.destFolder ?? "")
      if (!files.length && !sourceDirExists && validSourceDirs.length === 0) return null

      const win = BrowserWindow.fromWebContents(event.sender)
      const dialogOpts = {
        title: "导出压缩包",
        defaultPath: opts.defaultName,
        filters: [{ name: "ZIP", extensions: ["zip"] }],
      }
      const result = win ? await dialog.showSaveDialog(win, dialogOpts) : await dialog.showSaveDialog(dialogOpts)
      if (result.canceled || !result.filePath) return null

      // 同 save-file-picker:Windows 隐藏扩展名下 filters 补不了结尾带 .xx 的改名,确认后补齐
      const destZip = ensureSaveDialogExtension(opts.defaultName, result.filePath)
      // sourceDir 在 zip 内的落点：相对路径，去前导/尾随 /；"" → 打到根（archive.directory 第二参 false）
      // archiver 合并 files + sourceDir（落到 destFolder）成一个 zip，替换原 powershell/tar + tmp workDir。
      // 三种输入都支持：仅 files / 仅 sourceDir / files + sourceDir。
      await new Promise<void>((resolve, reject) => {
        const output = createWriteStream(destZip)
        const archive = archiver("zip", { zlib: { level: 9 } })
        output.on("close", () => resolve())
        output.on("error", (err) => reject(err))
        archive.on("error", (err) => reject(err))
        archive.pipe(output)

        // ① files：文本文件按 path 写入 zip
        for (const file of files) {
          archive.append(Buffer.from(file.content, "utf-8"), { name: file.name })
        }

        // ② sourceDir：目录内容整体写入 zip 的 destFolder 下（仅当目录存在）
        //    archive.directory(src, false) → 内容打到根；传字符串 → 打到该子目录
        if (sourceDir && sourceDirExists) {
          archive.directory(sourceDir, destFolder || false)
        }

        // ②b sourceDirs：多个源目录各自落到指定 destFolder（供 pattern 侧 + make 侧 uploads 合并打包）
        for (const s of validSourceDirs) {
          const df = assertSafeZipFolder(s.destFolder ?? "")
          archive.directory(s.dir, df || false)
        }

        void archive.finalize()
      })

      if (opts.comment) addZipComment(destZip, opts.comment)

      return destZip
    },
  )

  ipcMain.handle("import-zip", async () => {
    const result = await dialog.showOpenDialog({
      title: "导入压缩包",
      filters: [{ name: "ZIP", extensions: ["zip"] }],
      properties: ["openFile"],
    })
    if (result.canceled || !result.filePaths[0]) return null

    const zipPath = result.filePaths[0]
    // D-SEC-6①:用户在**主进程原生对话框**里选中的文件 = 显式授权(6-3),记为本次会话允许根;
    // 解压落点收进允许根 `<app temp>/octo`(此前落在 OS 临时根下的裸目录)。
    authorizeDialogFile(zipPath)
    if (readZipComment(zipPath) !== "a2ui-pattern") return []

    const extractDir = join(app.getPath("temp"), "octo", `import-${Date.now()}`)
    await mkdir(extractDir, { recursive: true })

    try {
      await new Promise<void>((resolve, reject) => {
        if (process.platform === "win32") {
          // D-SEC-5①(R-162):命令串是**常量**,路径只经环境变量传入 —— 原来 `-Path '${zipPath}'`
          // 的单引号插值可被含 `'` 的路径闭合后注入任意 PowerShell。改用 -LiteralPath(不通配)。
          execFile(
            "powershell",
            ["-NoProfile", "-Command", POWERSHELL_EXPAND_ARCHIVE_COMMAND],
            { env: { ...process.env, ...powershellExpandArchiveEnv(zipPath, extractDir) } },
            (err) => (err ? reject(err) : resolve()),
          )
        } else {
          execFile("unzip", ["-o", zipPath, "-d", extractDir], (err) => (err ? reject(err) : resolve()))
        }
      })

      return readdirSync(extractDir)
        .filter((f) => f.endsWith(".json"))
        .map((name) => ({ name, content: readFileSync(join(extractDir, name), "utf-8") }))
    } finally {
      await rm(extractDir, { recursive: true, force: true }).catch(() => {})
    }
  })
  // 页面资源捕获(CDP):创建隐藏窗口加载指定 URL,拦截全部网络响应,将所有资源(CSS/JS/图片/字体)内联为 data URI,生成单个自包含 HTML 文件。
  ipcMain.handle(
    "capture-page",
    async (_event: IpcMainInvokeEvent, opts: { url: string; theme?: "light" | "dark"; waitForMs?: number }) => {
      assertCaptureUrl(opts?.url)
      return codeToHtml(opts)
    },
  )

  // Pipeline API IPC — renderer 通过 window.api.pipelineRequest 调用, 主进程用 net.fetch 请求真实接口(绕 CORS)
  ipcMain.handle(
    "pipeline-request",
    (
      _event: IpcMainInvokeEvent,
      url: string,
      method: string,
      uiplusToken: string,
      body?: any,
      headers?: Record<string, string>,
      timeoutMs?: number,
    ) => {
      assertPipelineUrl(url)
      return pipelineRequest(url, method, uiplusToken, body, headers, timeoutMs)
    },
  )

  ipcMain.handle("get-proxy-config", () => {
    // 密码不回传渲染进程:只返回 hasPassword 标志,设置页留空即沿用
    try {
      const resolved = resolveProxyEnv()
      if (!resolved) return null

      return {
        account: resolved.account ?? "",
        hasPassword: resolved.hasPassword,
        proxyHost: resolved.proxyHost,
        proxyOptionId: resolved.proxyOptionId,
        noProxy: resolved.noProxy,
      }
    } catch (error) {
      log.warn("[get-proxy-config] 读取代理配置失败", {
        configFile: proxyConfigFile(),
        error: error instanceof Error ? error.message : String(error),
      })
      return null
    }
  })

  // Proxy 配置: 验证代理连通性后写入 ~/.config/octo/proxy_config.json 并注入环境变量即时生效
  const PROXY_HOSTS = new Set([
    "proxy",
    "proxycn2",
    "proxyn",
    "proxyhk",
    "proxvuk",
    "proxyus",
    "proxyus-nrd",
    "proxyru",
    "proxybr",
    "proxybh",
    "proxyblr",
    "openproxy",
    "proxyza",
    "proxytr",
    "proxyca",
    "proxyde",
    "proxyjp",
    "proxvse-rd",
    "proxyde-rd",
    "proxytr-rd",
    "proxvus-rd",
    "proxyru-rd",
  ])

  // 配置失败时的 curl 对照诊断：区分「代理本身不通」「Node 证书校验失败(代理 MITM)」「NO_PROXY 把目标绕过代理直连」。
  // env 探针走注入的环境变量(与 fetch 同源)；显式 --proxy 探针绕过 env/no_proxy，
  // 用于把「代理不可达/认证失败」与「no_proxy 误伤导致直连失败」区分开。
  // curl 的真实失败原因(错误码+描述，如 "curl: (7) Failed to connect ...")在 stderr 里，
  // 不能只取 error.message 第一行(那只是 "Command failed: curl ..." 命令回显)。
  const collectProxyDiagnostics = (target: string, proxyUrl: string): string => {
    const redact = (s: string) => s.replace(/\/\/[^@/\s]+@/, "//***@")
    const runCurl = (args: string[], input?: string): { ok: boolean; output: string } => {
      try {
        const out = execFileSync("curl", args, { timeout: 15000, stdio: "pipe", encoding: "utf-8", input })
        return { ok: true, output: out.trim().slice(0, 120) }
      } catch (e) {
        const err = e as Error & { stderr?: string }
        const firstLine =
          (err.stderr ?? err.message)
            .toString()
            .trim()
            .split("\n")
            .find((l) => l.trim()) ?? "unknown error"
        return { ok: false, output: redact(firstLine.trim()).slice(0, 160) }
      }
    }
    const common = ["-sS", "--connect-timeout", "10", target]
    const strict = runCurl(common)
    const insecure = runCurl(["-k", ...common])
    // 凭据经 stdin 传入 curl 配置(-K -),避免出现在命令行参数里被进程列表窥探
    const explicitProxyConfig = `proxy = "${proxyUrl.replace(/(["\\])/g, "\\$1")}"`
    const explicit = runCurl(["-k", "--noproxy", "", "-K", "-", ...common], explicitProxyConfig)
    const fmt = (r: { ok: boolean; output: string }) => (r.ok ? r.output || "<空响应>" : `<失败: ${r.output}>`)

    let hint = ""
    if (!strict.ok && insecure.ok) {
      hint =
        "；提示: 严格证书校验失败而跳过证书成功，通常是代理对 HTTPS 做了证书替换(MITM)，需在系统钥匙串安装代理的根证书"
    } else if (!explicit.ok && /Could not resolve|ENOTFOUND/.test(explicit.output)) {
      // 代理域名(*.huawei.com)仅华为内网 DNS 可解析，公网 DNS(阿里/腾讯/谷歌)一律 NXDOMAIN(已实测)，
      // DNS 失败与账号密码/节点选择无关，只说明机器不在内网环境
      hint =
        "；提示: 代理域名 DNS 解析失败 — 代理域名仅华为内网 DNS 可解析，请连接公司 VPN 或确认在办公网内(与账号密码无关)"
    } else if (!explicit.ok) {
      hint = "；提示: 直接指定代理仍失败 — 代理节点不可达或认证失败，请检查账号密码及是否在华为内网(VPN)"
    } else if (explicit.ok && !strict.ok && !insecure.ok) {
      hint = "；提示: 显式走代理可通但常规探针不通 — 「跳过代理(NO_PROXY)」把目标域名绕过了代理，请检查 NO_PROXY 配置"
    }
    return `curl 对照诊断 — 严格证书: ${fmt(strict)} | 跳过证书(-k): ${fmt(insecure)} | 显式代理: ${fmt(explicit)}${hint}`
  }

  // fetch 的深层失败原因(ECONNREFUSED/CONNECT_TIMEOUT/证书错误等)在 cause 链里，
  // 顶层只有无信息的 "fetch failed"。展开链路供 toast/日志直接定位。
  const describeFetchError = (err: unknown): string => {
    const parts: string[] = []
    let current: unknown = err
    for (let depth = 0; current instanceof Error && depth < 5; depth++) {
      const code = (current as NodeJS.ErrnoException).code
      parts.push(
        code
          ? `${current.name} [${code}] ${current.message}`
          : parts.length
            ? `${current.name}: ${current.message}`
            : current.message,
      )
      current = (current as { cause?: unknown }).cause
    }
    return parts.join(" <- ")
  }

  ipcMain.handle(
    "configure-proxy",
    async (
      _event: IpcMainInvokeEvent,
      account: string,
      password: string,
      noProxyInput?: string,
      proxyHostInput?: string,
      proxyOptionIdInput?: string,
    ) => {
      const proxyHostName = proxyHostInput?.trim().replace(/^:/, "") || "proxyhk"
      const proxyHost = PROXY_HOSTS.has(proxyHostName) ? proxyHostName : "proxyhk"
      // http_proxy 和 https_proxy 都用同一个 http:// 代理地址
      const defaultNoProxy = "localhost,127.0.0.1,.local,.huawei.com,.inhuawei.com"
      const noProxy = noProxyInput?.trim() || defaultNoProxy
      const curlTarget = "https://ifconfig.me/ip"

      // 凭据静态加密是硬性要求:加密存储不可用时拒绝保存,不降级明文
      if (!isProxyEncryptionAvailable()) {
        return {
          success: false,
          curlUrl: curlTarget,
          error: "本机不支持加密存储(DPAPI/钥匙串/keyring 不可用),无法保存代理账号密码",
        }
      }

      // 密码留空 = 沿用已保存密码;更换账号时旧密码不适用,要求重新输入
      let effectivePassword = password
      if (!effectivePassword) {
        const stored = resolveProxyEnv()
        if (stored?.password === undefined) {
          return { success: false, curlUrl: curlTarget, error: "请输入密码" }
        }
        if (stored.account !== undefined && stored.account !== account) {
          return { success: false, curlUrl: curlTarget, error: "账号与已保存配置不一致,请输入密码" }
        }
        effectivePassword = stored.password
      }

      const encoded = encodeProxyCredentials(account, effectivePassword)
      const proxyUrl = `http://${encoded.account}:${encoded.password}@${proxyHost}.huawei.com:8080`

      log.info("[configure-proxy] 开始配置代理", { proxyHost, proxy: maskProxyUrl(proxyUrl), noProxy })

      // 先注入环境变量
      const prevEnv: Record<string, string | undefined> = {}
      for (const key of ["http_proxy", "https_proxy", "no_proxy", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"]) {
        prevEnv[key] = process.env[key]
      }
      process.env["http_proxy"] = proxyUrl
      process.env["https_proxy"] = proxyUrl
      process.env["no_proxy"] = noProxy
      process.env["HTTP_PROXY"] = proxyUrl
      process.env["HTTPS_PROXY"] = proxyUrl
      process.env["NO_PROXY"] = noProxy

      log.info("[configure-proxy] 环境变量已注入")

      // setGlobalProxyFromEnv 返回 restore 函数，验证失败时用于还原全局 dispatcher
      let restoreDispatcher: unknown
      try {
        // 与 webfetch 同栈验证：主进程 Node fetch(undici 全局 dispatcher) + setGlobalProxyFromEnv，
        // 证书正常校验。旧实现用 curl -k 会跳过证书校验——代理对 HTTPS 做证书替换(MITM)时
        // 验证通过但 sidecar 里 webfetch 实际失败。
        try {
          restoreDispatcher = (http as any).setGlobalProxyFromEnv()
        } catch (e) {
          throw new Error(`setGlobalProxyFromEnv 调用失败: ${e instanceof Error ? e.message : String(e)}`)
        }

        log.info("[configure-proxy] 执行 Node fetch 验证(与 webfetch 同栈)", { curlTarget, timeout: 20000 })

        const res = await fetch(curlTarget, { signal: AbortSignal.timeout(20000) })
        const verifyOutput = (await res.text()).trim()

        if (!verifyOutput.startsWith("119.")) {
          throw new Error(`代理返回的 IP 不是 119.x.x.x: ${verifyOutput.slice(0, 100)}`)
        }

        log.info("[configure-proxy] 代理验证通过", { ip: verifyOutput })

        log.info("[configure-proxy] 验证通过, 写入配置文件")

        // 写入 ~/.config/octo/proxy_config.json（独立文件，避免影响 octo.json 的 schema 校验；
        // 路径必须与 proxy-config.ts 统一，不跟随 XDG_CONFIG_HOME）
        const configFile = proxyConfigFile()
        mkdirSync(dirname(configFile), { recursive: true })

        // v2 加密格式:凭据 AES-256-GCM 信封加密,DEK 由 safeStorage 包裹,文件内不出现明文账号密码
        const dek = generateDek()
        writeFileSync(
          configFile,
          JSON.stringify(
            {
              version: 2 as const,
              scheme: "http",
              host: `${proxyHost}.huawei.com`,
              port: 8080,
              dekEnc: wrapDek(dek),
              accountEnc: encryptWithDek(dek, account),
              passwordEnc: encryptWithDek(dek, effectivePassword),
              no_proxy: noProxy,
              proxyOptionId: proxyOptionIdInput?.trim() || undefined,
            },
            null,
            2,
          ),
          { mode: 0o600 },
        )
        log.info("[configure-proxy] 配置写入成功(凭据已加密)", { configFile })

        // 保持环境变量注入状态，让 Node.js HTTP 模块即时生效（dispatcher 已在验证前设置）

        return { success: true, curlUrl: curlTarget }
      } catch (err) {
        // fetch failed 本身无信息，展开 cause 链给出真实原因(连接被拒/超时/证书/隧道错误)
        const errorMessage = describeFetchError(err) || (err instanceof Error ? err.message : String(err))

        // curl 对照诊断要趁 env 还指向新代理时执行
        const diagnostics = collectProxyDiagnostics(curlTarget, proxyUrl)

        // 失败时恢复之前的环境变量
        for (const key of ["http_proxy", "https_proxy", "no_proxy", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"] as const) {
          const val = prevEnv[key]
          if (val === undefined) {
            delete process.env[key]
          } else {
            process.env[key] = val
          }
        }
        if (typeof restoreDispatcher === "function") {
          try {
            ;(restoreDispatcher as () => void)()
          } catch {}
        }
        log.error("[configure-proxy] 配置失败", { error: errorMessage, diagnostics })
        return {
          success: false,
          curlUrl: curlTarget,
          error: diagnostics ? `${errorMessage}\n${diagnostics}` : errorMessage,
        }
      }
    },
  )

  // 查找topixso文件夹
  ipcMain.handle("get-topixso-dir", () => topixsoDir)
  return (directory: string, sessionID: string, uri: string, name: string) =>
    download(uri, uri, name, directory, sessionID, true)
}

export function sendSqliteMigrationProgress(win: BrowserWindow, progress: SqliteMigrationProgress) {
  win.webContents.send("sqlite-migration-progress", progress)
}

export function sendMenuCommand(win: BrowserWindow, id: string) {
  win.webContents.send("menu-command", id)
}

export function sendDeepLinks(win: BrowserWindow, urls: string[]) {
  win.webContents.send("deep-link", urls)
}
