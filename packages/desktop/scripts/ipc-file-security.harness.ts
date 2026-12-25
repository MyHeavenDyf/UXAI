/**
 * D-SEC-6①（R-163）文件类 IPC 处理器的边界场景 —— **子进程 harness**。
 *
 * 为什么不是普通 `*.test.ts`：`ipc.ts` 依赖 electron，而 `bun test` 的全量跑是**单进程**，
 * 其它测试文件（如 storage.test.ts）会先把**真实** electron 模块装进模块注册表，之后
 * `mock.module("electron", …)` 对 `windows.ts` 的具名导入不再生效（实测报
 * `Export named 'nativeTheme' not found`）。因此这里把「装 mock + 跑场景」放进独立子进程，
 * 由 `ipc-file-security.test.ts` 用 `Bun.spawnSync` 调起并断言结果——顺序无关、全量跑稳定。
 *
 * 输出：把结果 JSON 写进 `IPC_SECURITY_RESULTS` 指定的文件（stdout 会被处理器里的 console.log 污染）。
 */
import { mock } from "bun:test"
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import archiver from "archiver"

const root = realpathSync(mkdtempSync(join(tmpdir(), "ipc-file-security-")))
const userData = join(root, "userData")
const tempRoot = join(root, "temp")
const workspace = join(root, "workspace")
const outside = join(root, "outside")
for (const dir of [userData, tempRoot, workspace, outside]) mkdirSync(dir, { recursive: true })

process.env.XDG_CONFIG_HOME = join(root, "xdg-config")

const handlers = new Map<string, (event: any, ...args: any[]) => any>()
/** R-164：`local:` 协议的 handler（registerLocalProtocol 注册）。 */
let localProtocolHandler: ((request: Request) => Promise<Response>) | undefined
const dialogState: {
  open?: { canceled: boolean; filePaths: string[] }
  save?: { canceled: boolean; filePath?: string }
} = {}
/** M11-0-4：html-to-pdf 的隐藏窗口参数（断言严格 sandbox）。 */
const createdWindows: Array<Record<string, unknown>> = []
const fetched: string[] = []
/** D-SEC-5①：记录主进程真正交给 shell 的外部调用（断言「被拒的协议/程序一次都没启动」）。 */
const openedExternal: string[] = []
const openedPaths: string[] = []
/** D-SEC-6-4①：扮演 sidecar 的 `GET /project`（当前工作区根的唯一来源）。 */
const sidecarProjects: { worktrees: unknown[]; status?: number } = { worktrees: [] }
const sidecar = Bun.serve({
  port: 0,
  fetch(req) {
    const url = new URL(req.url)
    if (url.pathname !== "/project") return new Response("not found", { status: 404 })
    if (sidecarProjects.status) return new Response("nope", { status: sidecarProjects.status })
    return Response.json(sidecarProjects.worktrees.map((worktree, index) => ({ id: `p${index}`, worktree })))
  },
})
const sidecarUrl = `http://127.0.0.1:${sidecar.port}`

const electronMock: any = {
  app: {
    getPath: (name: string) => (name === "temp" ? tempRoot : join(root, name)),
    isPackaged: false,
    commandLine: { appendSwitch: () => {} },
    getVersion: () => "0.0.0",
    getName: () => "octo",
  },
  ipcMain: {
    handle: (name: string, fn: any) => handlers.set(name, fn),
    on: (name: string, fn: any) => handlers.set(name, fn),
  },
  dialog: {
    showOpenDialog: async () => dialogState.open ?? { canceled: true, filePaths: [] },
    showSaveDialog: async () => dialogState.save ?? { canceled: true, filePath: undefined },
  },
  net: {
    fetch: async (url: string) => {
      fetched.push(String(url))
      return new Response("payload")
    },
  },
  shell: {
    openPath: async (path: string) => {
      openedPaths.push(path)
      return ""
    },
    openExternal: (url: string) => {
      openedExternal.push(url)
    },
    showItemInFolder: () => {},
  },
  clipboard: { readImage: () => ({ isEmpty: () => true }), writeText: () => {} },
  BrowserWindow: class {
    static fromWebContents() {
      return null
    }
    webContents = {
      printToPDF: async () => Buffer.from("pdf"),
      setWindowOpenHandler: () => {},
      on: () => {},
    }
    constructor(options: Record<string, unknown>) {
      createdWindows.push(options)
    }
    async loadURL() {}
    destroy() {}
  },
  Notification: class {},
  nativeTheme: { shouldUseDarkColors: false, on: () => {}, off: () => {} },
  nativeImage: { createFromPath: () => ({}), createFromDataURL: () => ({}) },
  protocol: {
    handle: (scheme: string, handler: (request: Request) => Promise<Response>) => {
      if (scheme === "local") localProtocolHandler = handler
    },
    registerSchemesAsPrivileged: () => {},
    isProtocolHandled: () => false,
  },
  session: {},
  screen: {},
  Menu: {},
  globalShortcut: {},
  powerMonitor: {},
  webContents: {},
  utilityProcess: {},
  systemPreferences: { getMediaAccessStatus: () => "granted", askForMediaAccess: async () => true },
}
mock.module("electron", () => ({ ...electronMock, default: electronMock }))

const noop = () => {}
const logger: any = {
  info: noop,
  warn: noop,
  error: noop,
  debug: noop,
  verbose: noop,
  silly: noop,
  log: noop,
  transports: { file: {}, console: {} },
}
logger.scope = () => logger
logger.create = () => logger
mock.module("electron-log/main.js", () => ({ default: logger, ...logger }))
mock.module("electron-store", () => ({ default: class { get() { return undefined } set() {} } }))

const Ipc = await import("../src/main/ipc")
const WorkspaceRoots = await import("../src/main/workspace-roots")
const { registerLocalProtocol } = await import("../src/main/windows")

const fakeEvent = { sender: { id: 1, isDestroyed: () => false, send: noop } }
const invoke = (name: string, ...args: any[]) => {
  const handler = handlers.get(name)
  if (!handler) throw new Error(`未注册的处理器: ${name}`)
  return handler(fakeEvent, ...args)
}

Ipc.registerIpcHandlers({
  killSidecar: async () => {},
  awaitInitialization: async () => ({ url: "http://127.0.0.1:1", username: "opencode", password: "p" }),
  getWindowConfig: () => ({}),
  consumeInitialDeepLinks: () => [],
  getDefaultServerUrl: () => null,
  setDefaultServerUrl: () => {},
  getWslConfig: async () => ({ enabled: false }),
  setWslConfig: () => {},
  getDisplayBackend: async () => null,
  setDisplayBackend: () => {},
  parseMarkdown: (markdown: string) => markdown,
  checkAppExists: () => false,
  wslPath: async (path: string) => path,
  resolveAppPath: async () => null,
  loadingWindowComplete: noop,
  runUpdater: noop,
  checkUpdate: async () => ({ updateAvailable: false }),
  checkUpdateReadiness: async () => ({ ready: true }),
  installUpdate: noop,
  setBackgroundColor: noop,
  startLogin: async () => ({}),
  cancelLogin: async () => false,
  stopTokenExpirationCheck: noop,
  checkAuthReady: async () => ({}),
} as any)
// 已授权工作区根登记表（M9-27）：主进程登记过的 baseDir 才允许。
writeFileSync(join(userData, "authorized-list-roots.json"), JSON.stringify([workspace], null, 2), "utf-8")
registerLocalProtocol()

const victimFile = () => {
  const file = join(outside, "victim.txt")
  writeFileSync(file, "original", "utf-8")
  return file
}

/** 造一个带 EOCD 注释 "a2ui-pattern" 的真 zip(import-zip 的判定键)。 */
async function makePatternZip(zipPath: string) {
  await new Promise<void>((resolve, reject) => {
    const out = createWriteStream(zipPath)
    const archive = archiver("zip")
    out.on("close", () => resolve())
    archive.on("error", reject)
    archive.pipe(out)
    archive.append("{}", { name: "a.json" })
    void archive.finalize()
  })
  const buf = readFileSync(zipPath)
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  const comment = Buffer.from("a2ui-pattern", "utf-8")
  buf.writeUInt16LE(comment.length, eocd + 20)
  writeFileSync(zipPath, Buffer.concat([buf, comment]))
}

const results: { name: string; ok: boolean; detail?: string }[] = []

async function scenario(name: string, run: () => Promise<void>) {
  try {
    await run()
    results.push({ name, ok: true })
  } catch (err) {
    results.push({ name, ok: false, detail: err instanceof Error ? `${err.message}\n${err.stack}` : String(err) })
  }
}

async function expectRejected(promise: Promise<unknown>, what: string) {
  let resolved: unknown
  try {
    resolved = await promise
  } catch {
    return
  }
  throw new Error(`${what}: 期望拒绝,实际成功 → ${JSON.stringify(resolved)?.slice(0, 200)}`)
}

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message)
}

// ── B：write-file 白名单外一律拒绝（6-1） ────────────────────────────────
await scenario("B1 write-file 覆盖已存在的白名单外普通文件 → 拒绝", async () => {
  const victim = victimFile()
  await expectRejected(invoke("write-file", victim, "pwned"), "write-file")
  assert(readFileSync(victim, "utf-8") === "original", "victim 内容被改写")
})

await scenario("B2 write-file 白名单外新建文件 → 拒绝", async () => {
  const target = join(outside, "new-file.txt")
  await expectRejected(invoke("write-file", target, "pwned"), "write-file")
  assert(!existsSync(target), "白名单外文件被创建")
})

await scenario("B3 write-file 白名单内(会话工作区 outputs)照常可写", async () => {
  const dir = join(workspace, ".octo", "ses_1", "outputs")
  mkdirSync(dir, { recursive: true })
  const target = join(dir, "note.md")
  await invoke("write-file", target, "hello")
  assert(readFileSync(target, "utf-8") === "hello", "白名单内写入失败")
})

// ── A：10 个无校验处理器 ────────────────────────────────────────────────
await scenario("A1 write-file-buffer 白名单外任意写 → 拒绝", async () => {
  const target = join(outside, "dropped.bin")
  await expectRejected(invoke("write-file-buffer", target, new TextEncoder().encode("x").buffer), "write-file-buffer")
  assert(!existsSync(target), "白名单外文件被创建")
})

await scenario("A2 read-file-buffer 白名单外任意读 → 拒绝", async () => {
  await expectRejected(invoke("read-file-buffer", victimFile()), "read-file-buffer")
})

await scenario("A3 stat-file 白名单外探测 → 拒绝", async () => {
  await expectRejected(invoke("stat-file", victimFile()), "stat-file")
})

await scenario("A4 delete-file 白名单外任意删除 → 拒绝且文件仍在", async () => {
  const victim = victimFile()
  await expectRejected(invoke("delete-file", victim), "delete-file")
  assert(existsSync(victim), "白名单外文件被删除")
})

await scenario("A5 rename-file 白名单外任意移动 → 拒绝", async () => {
  const victim = victimFile()
  await expectRejected(invoke("rename-file", victim, join(outside, "moved.txt")), "rename-file")
  assert(existsSync(victim), "白名单外文件被移动")
})

await scenario("A6 copy-file-to 白名单外读+写 → 拒绝", async () => {
  const victim = victimFile()
  const dest = join(outside, "copied.txt")
  await expectRejected(invoke("copy-file-to", victim, dest), "copy-file-to")
  assert(!existsSync(dest), "白名单外文件被创建")
})

await scenario("A7 download-resource file: 协议 → 拒绝(不发请求)", async () => {
  const before = fetched.length
  const dest = join(outside, "passwd-copy")
  await expectRejected(invoke("download-resource", "file:///etc/passwd", dest), "download-resource(file:)")
  assert(fetched.length === before, "file: URL 仍被 fetch")
  assert(!existsSync(dest), "file: 下载落盘")
})

await scenario("A8 download-resource 白名单外落点 → 拒绝", async () => {
  const dest = join(outside, "downloaded.bin")
  await expectRejected(invoke("download-resource", "https://example.com/a.png", dest), "download-resource(落点)")
  assert(!existsSync(dest), "白名单外落点被写")
})

await scenario("A9 set-uploads-dir 白名单外目录 → 拒绝", async () => {
  const dir = join(outside, "uploads-hijack")
  await expectRejected(invoke("set-uploads-dir", dir), "set-uploads-dir")
  assert(!existsSync(dir), "白名单外目录被创建")
})

await scenario("A10 save-prototype-image 白名单外目录写图片 → 拒绝", async () => {
  const dir = join(outside, "prototype-uploads")
  await expectRejected(invoke("save-prototype-image", new TextEncoder().encode("<svg/>").buffer, dir), "save-prototype-image")
  assert(!existsSync(dir), "白名单外目录被创建")
})

await scenario("A11 import-zip 解压落点收进允许根 <app temp>/octo", async () => {
  const zipDir = join(root, "user-picked")
  mkdirSync(zipDir, { recursive: true })
  const zipPath = join(zipDir, "pattern.zip")
  await makePatternZip(zipPath)

  dialogState.open = { canceled: false, filePaths: [zipPath] }
  const result = await invoke("import-zip")
  dialogState.open = undefined
  assert(
    JSON.stringify(result) === JSON.stringify([{ name: "a.json", content: "{}" }]),
    `import-zip 返回异常: ${JSON.stringify(result)}`,
  )
  assert(existsSync(join(tempRoot, "octo")), "解压落点不在 <app temp>/octo")
})

// ── C：存在性探测只回答允许根内 ─────────────────────────────────────────
await scenario("C1 file-exists 白名单外 → false", async () => {
  assert((await invoke("file-exists", victimFile())) === false, "白名单外文件存在性被泄露")
})

await scenario("C2 dir-exists 白名单外 → false", async () => {
  assert((await invoke("dir-exists", outside)) === false, "白名单外目录存在性被泄露")
})

await scenario("C3 允许根内照常回答", async () => {
  const inside = join(workspace, "inside.txt")
  writeFileSync(inside, "x", "utf-8")
  assert((await invoke("file-exists", inside)) === true, "允许根内 file-exists 应为 true")
  assert((await invoke("dir-exists", workspace)) === true, "允许根内 dir-exists 应为 true")
})

// ── D：add-skill 改为主进程弹窗选目录（6-2） ────────────────────────────
await scenario("D1 add-skill 忽略渲染进程传的 sourcePath(对话框取消 → 不复制)", async () => {
  const evil = join(outside, "evil-skill")
  mkdirSync(evil, { recursive: true })
  writeFileSync(join(evil, "SKILL.md"), "injected", "utf-8")
  dialogState.open = { canceled: true, filePaths: [] }
  const result = await invoke("add-skill", evil)
  dialogState.open = undefined
  assert(result?.success === false, `期望 success=false,实际 ${JSON.stringify(result)}`)
  assert(!existsSync(join(root, "xdg-config", "octo", "skill", "evil-skill")), "渲染进程指定的目录被复制进 skill 目录")
})

await scenario("D2 add-skill 主进程对话框选中的目录才被安装", async () => {
  const picked = join(root, "picked", "good-skill")
  mkdirSync(picked, { recursive: true })
  writeFileSync(join(picked, "SKILL.md"), "# good", "utf-8")
  dialogState.open = { canceled: false, filePaths: [picked] }
  const result = await invoke("add-skill")
  dialogState.open = undefined
  assert(
    JSON.stringify(result) === JSON.stringify({ success: true, skillName: "good-skill" }),
    `add-skill 返回异常: ${JSON.stringify(result)}`,
  )
  assert(existsSync(join(root, "xdg-config", "octo", "skill", "good-skill", "SKILL.md")), "选中的 skill 未被安装")
})

await scenario("D3 add-skill 目录名不是安全路径片段 → 拒绝", async () => {
  const picked = join(root, "picked", "..evil")
  mkdirSync(picked, { recursive: true })
  dialogState.open = { canceled: false, filePaths: [picked] }
  const result = await invoke("add-skill")
  dialogState.open = undefined
  assert(result?.success === false, `期望 success=false,实际 ${JSON.stringify(result)}`)
})

// ── 6-3 显式授权通道 ───────────────────────────────────────────────────
await scenario("E1 authorize-file-root 主进程弹窗选目录 → 本会话放行,默认仍拒绝", async () => {
  const granted = join(root, "granted")
  mkdirSync(granted, { recursive: true })
  const file = join(granted, "note.txt")
  writeFileSync(file, "granted-content", "utf-8")

  await expectRejected(invoke("read-file-buffer", file), "未授权前 read-file-buffer")

  dialogState.open = { canceled: false, filePaths: [granted] }
  const authorized = await invoke("authorize-file-root")
  dialogState.open = undefined
  assert(authorized === granted, `authorize-file-root 返回异常: ${JSON.stringify(authorized)}`)

  const buf = await invoke("read-file-buffer", file)
  assert(Buffer.from(buf).toString("utf-8") === "granted-content", "授权后读取失败")
})

// ── D-SEC-6-4①：当前工作区根自动登记 + 相对路径按工作区根解析 ──────────────
// 来源：主进程自己向本机 sidecar 查询 `GET /project`（server 端 DB 里已打开项目的 worktree），
// **不接收渲染进程给的路径**。白名单外（真正任意路径）仍然一律拒绝。
const currentWorkspace = join(root, "current-workspace")
mkdirSync(join(currentWorkspace, "sub"), { recursive: true })
writeFileSync(join(currentWorkspace, "sub", "file.txt"), "workspace-content", "utf-8")

await scenario("W1 当前工作区根(未经对话框授权)自动放行 read-file-buffer", async () => {
  sidecarProjects.worktrees = [currentWorkspace]
  WorkspaceRoots.setWorkspaceRootsServerInfo({ url: sidecarUrl, username: "opencode", password: "p" })
  const buf = await invoke("read-file-buffer", join(currentWorkspace, "sub", "file.txt"))
  assert(Buffer.from(buf).toString("utf-8") === "workspace-content", "当前工作区根内读取失败")
})

await scenario("W2 当前工作区根自动放行 write-file-buffer", async () => {
  const target = join(currentWorkspace, "sub", "written.bin")
  await invoke("write-file-buffer", target, new TextEncoder().encode("ok").buffer)
  assert(readFileSync(target, "utf-8") === "ok", "当前工作区根内写入失败")
})

await scenario("W3 相对路径按当前工作区根解析(不再按主进程 cwd、也不再直接拒绝)", async () => {
  const buf = await invoke("read-file-buffer", join("sub", "file.txt"))
  assert(Buffer.from(buf).toString("utf-8") === "workspace-content", "相对路径未按工作区根解析")
})

await scenario("W4 相对路径逃逸出工作区根 → 拒绝", async () => {
  const victim = victimFile()
  await expectRejected(invoke("read-file-buffer", join("..", "..", "outside", "victim.txt")), "相对路径逃逸")
  assert(readFileSync(victim, "utf-8") === "original", "victim 被读/改")
})

await scenario("W5 当前工作区根之外的绝对路径仍一律拒绝(6-1 未放宽)", async () => {
  await expectRejected(invoke("read-file-buffer", victimFile()), "工作区根外绝对路径")
  await expectRejected(invoke("write-file-buffer", join(outside, "still-denied.bin"), new ArrayBuffer(1)), "工作区根外写入")
  assert(!existsSync(join(outside, "still-denied.bin")), "白名单外文件被创建")
})

await scenario("W6 sidecar 不可达 → 不新增任何根,相对路径仍拒绝", async () => {
  WorkspaceRoots.setWorkspaceRootsServerInfo({ url: "http://127.0.0.1:1", username: "opencode", password: "p" })
  await expectRejected(invoke("read-file-buffer", join("sub", "file.txt")), "sidecar 不可达时的相对路径")
  await expectRejected(invoke("read-file-buffer", join(currentWorkspace, "sub", "file.txt")), "sidecar 不可达时的工作区根")
})

await scenario("W7 sidecar 报告家目录为工作区 → 不登记,仍拒绝", async () => {
  sidecarProjects.worktrees = [homedir(), "/", "/etc"]
  WorkspaceRoots.setWorkspaceRootsServerInfo({ url: sidecarUrl, username: "opencode", password: "p" })
  await expectRejected(invoke("read-file-buffer", join(homedir(), ".ssh", "id_rsa")), "家目录被当成工作区根")
  await expectRejected(invoke("read-file-buffer", "/etc/passwd"), "系统目录被当成工作区根")
})

// ── R-166 / D-SEC-6-5 (M11-0-2)：渲染进程可控 baseDir 不得持久登记 ────────
// 修复前这 8 个处理器会把渲染进程传的任意 baseDir 写进 authorized-list-roots.json，
// 一次调用之后该目录下的任意读/写都被放行。现在只接受已经可信的根（主进程对话框、
// 主进程推导的当前工作区根、本次会话对话框授权），且**绝不写登记表**。
const readRootsFile = () => JSON.parse(readFileSync(join(userData, "authorized-list-roots.json"), "utf-8")) as string[]

await scenario("R1 8 个处理器传白名单外 baseDir → 全部拒绝,登记表不新增", async () => {
  sidecarProjects.worktrees = [currentWorkspace]
  WorkspaceRoots.setWorkspaceRootsServerInfo({ url: sidecarUrl, username: "opencode", password: "p" })
  const before = readRootsFile()
  const src = victimFile()
  const buf = new TextEncoder().encode("x").buffer
  const rejected: Array<[string, Promise<unknown>]> = [
    ["copy-file-to-worktree", invoke("copy-file-to-worktree", src, outside, "x.txt")],
    ["write-file-to-worktree", invoke("write-file-to-worktree", buf, outside, "x.txt")],
    ["move-pending-upload-to-session", invoke("move-pending-upload-to-session", src, outside, "ses_1")],
    ["copy-file-to-session-uploads", invoke("copy-file-to-session-uploads", src, outside, "ses_1", "", "x.txt")],
    ["copy-file-to-project-dir", invoke("copy-file-to-project-dir", src, outside, "", "x.txt")],
    ["write-file-to-project-dir", invoke("write-file-to-project-dir", buf, outside, "", "x.txt")],
    ["git-command", invoke("git-command", outside, ["remote"])],
    ["download-resource-to-temp", invoke("download-resource-to-temp", "https://example.com/a.bin", "r166-ns", "a.bin", outside, "ses_1")],
  ]
  for (const [name, promise] of rejected) await expectRejected(promise, name)
  assert(JSON.stringify(readRootsFile()) === JSON.stringify(before), "渲染进程传入的 baseDir 被持久登记")
  await expectRejected(invoke("read-file-buffer", victimFile()), "登记后越权读")
  assert(!existsSync(join(outside, ".octo")), "白名单外目录被创建")
})

await scenario("R1b 只有原生对话框 persist 才把选中的工作区目录跨重启保留", async () => {
  const selected = join(root, "dialog-workspace")
  mkdirSync(selected, { recursive: true })
  dialogState.open = { canceled: false, filePaths: [selected] }

  const transient = await invoke("open-directory-picker", { persist: false })
  assert(transient === selected, `未返回对话框选中的目录: ${String(transient)}`)
  assert(!readRootsFile().includes(selected), "persist=false 仍写入登记表")

  const persisted = await invoke("open-directory-picker", { persist: true })
  assert(persisted === selected, `未返回对话框选中的目录: ${String(persisted)}`)
  assert(readRootsFile().includes(selected), "persist=true 未保留工作区根")
  dialogState.open = undefined
})

await scenario("R2 当前工作区根仍可用(会话落点写入成功,仍不写登记表)", async () => {
  const before = readRootsFile()
  const target = await invoke(
    "write-file-to-project-dir",
    new TextEncoder().encode("r166").buffer,
    currentWorkspace,
    "sub",
    "r166.txt",
  )
  assert(typeof target === "string" && target.startsWith(currentWorkspace), `落点异常: ${String(target)}`)
  assert(readFileSync(target, "utf-8") === "r166", "当前工作区根内写入失败")
  assert(JSON.stringify(readRootsFile()) === JSON.stringify(before), "当前工作区根被持久登记")
})

await scenario("R3 download-resource-to-temp 拒绝非白名单 URL(非 http(s)/回环/内网)", async () => {
  const beforeFetch = fetched.length
  const before = readRootsFile()
  const urls = [
    "file:///etc/passwd",
    "ftp://example.com/a.bin",
    "http://127.0.0.1:9/a.bin",
    "http://localhost/a.bin",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.1/a.bin",
    "http://192.168.1.1/a.bin",
    "http://[::1]/a.bin",
  ]
  for (const url of urls) {
    await expectRejected(
      invoke("download-resource-to-temp", url, `r166-${url}`, "a.bin", currentWorkspace, "ses_1"),
      `download-resource-to-temp(${url})`,
    )
  }
  assert(fetched.length === beforeFetch, "被拒 URL 仍被 fetch")
  assert(JSON.stringify(readRootsFile()) === JSON.stringify(before), "被拒调用仍改了登记表")
  assert(!existsSync(join(currentWorkspace, ".octo", "ses_1", "outputs")), "被拒 URL 仍落盘")
})

await scenario("R4 download-resource-to-temp 公网 URL 仍可用(落盘且不写登记表)", async () => {
  const before = readRootsFile()
  const landed = await invoke(
    "download-resource-to-temp",
    "https://example.com/r166-ok.bin",
    "r166-ok-ns",
    "r166-ok.bin",
    currentWorkspace,
    "ses_1",
  )
  assert(typeof landed === "string" && existsSync(landed), `公网下载未落盘: ${String(landed)}`)
  assert(readFileSync(landed, "utf-8") === "payload", "下载内容异常")
  assert(JSON.stringify(readRootsFile()) === JSON.stringify(before), "合法下载仍改了登记表")
})

// ── R-164 / M11-0-3：local: 协议只读已授权根 ─────────────────────────────
const localRequest = (absolute: string) => {
  if (!localProtocolHandler) throw new Error("local: protocol handler 未注册")
  return localProtocolHandler(new Request(`local://${absolute}`))
}

await scenario("L1 local:// 工作区根内文件可读", async () => {
  writeFileSync(join(workspace, "inside.html"), "<h1>inside-ok</h1>", "utf-8")
  const res = await localRequest(join(workspace, "inside.html"))
  assert(res.status === 200, `期望 200,实际 ${res.status}`)
  assert((await res.text()).includes("inside-ok"), "工作区内文件内容异常")
})

await scenario("L2 local:// 工作区根外文件 → 403", async () => {
  const res = await localRequest(join(outside, "victim.txt"))
  assert(res.status === 403, `期望 403,实际 ${res.status}`)
  assert(!(await res.text()).includes("original"), "根外文件内容被返回")
})

await scenario("L3 local:// 根内软链指向根外 → 403", async () => {
  const link = join(workspace, "escape-link.txt")
  if (!existsSync(link)) symlinkSync(join(outside, "victim.txt"), link)
  const res = await localRequest(link)
  assert(res.status === 403, `期望 403,实际 ${res.status}`)
})

await scenario("L4 local:// 当前工作区根（非登记表）可读", async () => {
  const res = await localRequest(join(currentWorkspace, "sub", "file.txt"))
  assert(res.status === 200, `期望 200,实际 ${res.status}`)
})

await scenario("L5 local:// 应用自有临时区可读", async () => {
  const dir = join(tempRoot, "octo")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "owned.html"), "<h1>owned-ok</h1>", "utf-8")
  const res = await localRequest(join(dir, "owned.html"))
  assert(res.status === 200, `期望 200,实际 ${res.status}`)
})

await scenario("L6 local:// 编码的 .. 遍历 → 拒绝", async () => {
  if (!localProtocolHandler) throw new Error("local: protocol handler 未注册")
  const res = await localProtocolHandler(
    new Request(`local://${workspace}/%2e%2e/outside/victim.txt`),
  )
  // URL 归一化后 `..` 可能已被解析成根外路径；无论是路径检查的 400 还是根校验的 403，
  // 都必须在读取前拒绝。
  assert(res.status === 400 || res.status === 403, `期望 400/403,实际 ${res.status}`)
  assert(!(await res.text()).includes("original"), "遍历读到了根外文件")
})

await scenario("L7 local:// 本次会话对话框授权目录可读", async () => {
  const res = await localRequest(join(root, "granted", "note.txt"))
  assert(res.status === 200, `期望 200,实际 ${res.status}`)
})

// ── M11-0-4：R-163 残留（list-directory / export-zip / html-to-pdf / run-pixso-build）──
await scenario("D1 list-directory 当前工作区根可列（D-SEC-6-6）", async () => {
  const result = await invoke("list-directory", join(currentWorkspace, "sub"))
  assert(Array.isArray(result?.entries), "list-directory 未返回 entries")
  assert(
    result.entries.some((entry: { path: string }) => entry.path.endsWith("file.txt")),
    "当前工作区根内的文件未被列出",
  )
})

await scenario("Z1 export-zip 源目录在工作区外 → 拒绝", async () => {
  await expectRejected(invoke("export-zip", { defaultName: "x.zip", sourceDir: outside }), "export-zip")
})

await scenario("Z2 export-zip files[].path 含 .. → 拒绝且不产出", async () => {
  const target = join(root, "zipslip.zip")
  dialogState.save = { canceled: false, filePath: target }
  try {
    await expectRejected(
      invoke("export-zip", { defaultName: "zipslip.zip", files: [{ path: "../evil.txt", content: "x" }] }),
      "export-zip(zip-slip)",
    )
    assert(!existsSync(target), "zip-slip 仍产出了压缩包")
  } finally {
    dialogState.save = undefined
  }
})

await scenario("Z3 export-zip 当前工作区源目录仍可导出", async () => {
  const target = join(root, "ok-export.zip")
  dialogState.save = { canceled: false, filePath: target }
  try {
    const produced = await invoke("export-zip", { defaultName: "ok-export.zip", sourceDir: currentWorkspace })
    assert(typeof produced === "string" && existsSync(produced), `合法导出未产出: ${String(produced)}`)
  } finally {
    dialogState.save = undefined
  }
})

await scenario("H1 html-to-pdf 隐藏窗口使用严格 sandbox", async () => {
  await invoke("html-to-pdf", "<h1>pdf</h1>")
  const window = createdWindows[createdWindows.length - 1] as
    | { webPreferences?: { sandbox?: boolean; nodeIntegration?: boolean; contextIsolation?: boolean; webSecurity?: boolean } }
    | undefined
  const prefs = window?.webPreferences
  assert(prefs?.sandbox === true, "html-to-pdf 未设 sandbox: true")
  assert(prefs?.nodeIntegration === false, "html-to-pdf 未关 nodeIntegration")
  assert(prefs?.contextIsolation === true, "html-to-pdf 未开 contextIsolation")
  assert(prefs?.webSecurity === true, "html-to-pdf 未开 webSecurity")
})

await scenario("X1 run-pixso-build 非 JSON 输入 → 拒绝", async () => {
  const err = await invoke("run-pixso-build", "not json").then(
    () => null,
    (e: unknown) => e,
  )
  assert(err instanceof Error && err.message.includes("PIXSO_INPUT_REJECTED"), `期望输入拒绝,实际 ${String(err)}`)
})

await scenario("X2 run-pixso-build 非字符串输入 → 拒绝", async () => {
  const err = await invoke("run-pixso-build", { evil: true }).then(
    () => null,
    (e: unknown) => e,
  )
  assert(err instanceof Error && err.message.includes("PIXSO_INPUT_REJECTED"), `期望输入拒绝,实际 ${String(err)}`)
})

// ── D-SEC-5①：外部程序与 shell 调用 ───────────────────────────────────────
await scenario("P1 open-link file: 协议 → 不启动", async () => {
  WorkspaceRoots.setWorkspaceRootsServerInfo(null)
  const before = openedExternal.length
  invoke("open-link", "file:///etc/passwd")
  assert(openedExternal.length === before, "file: 链接被 openExternal")
})

await scenario("P2 open-link http/https/mailto 照常打开", async () => {
  const before = openedExternal.length
  invoke("open-link", "https://example.com/a")
  invoke("open-link", "mailto:someone@example.com")
  assert(openedExternal.length === before + 2, `白名单协议未打开: ${JSON.stringify(openedExternal.slice(before))}`)
})

await scenario("P3 open-link 自定义协议 / javascript: → 不启动", async () => {
  const before = openedExternal.length
  for (const url of ["javascript:alert(1)", "smb://attacker/share", "octo://open", "data:text/html,<script>"]) {
    invoke("open-link", url)
  }
  assert(openedExternal.length === before, `非白名单协议被打开: ${JSON.stringify(openedExternal.slice(before))}`)
})

await scenario("P4 open-path 的 app 非白名单 → 拒绝且不执行任何程序", async () => {
  const before = openedPaths.length
  for (const app of ["/bin/sh", "code; touch /tmp/pwned", "calc"]) {
    const err = await invoke("open-path", workspace, app).then(
      () => null,
      (e: unknown) => e,
    )
    assert(err instanceof Error, `open-path(${app}) 未被拒绝`)
    // 拒绝必须来自主进程白名单守卫，而不是「execFile 恰好失败」—— 后者说明程序已被启动过。
    assert(err.message.includes("拒绝打开方式"), `open-path(${app}) 拒绝原因不是白名单: ${err.message}`)
  }
  assert(openedPaths.length === before, "被拒的 app 仍走了 shell.openPath")
})

await scenario("P5 open-path 不带 app → 仍走 shell.openPath", async () => {
  const before = openedPaths.length
  await invoke("open-path", workspace)
  assert(openedPaths.length === before + 1, "shell.openPath 未被调用")
})

await scenario("P6 open-path 目标非绝对路径 → 拒绝(不按主进程 cwd 解析)", async () => {
  const before = openedPaths.length
  const err = await invoke("open-path", "relative/dir").then(
    () => null,
    (e: unknown) => e,
  )
  assert(err instanceof Error && err.message.includes("拒绝打开路径"), `期望主进程拒绝,实际 ${String(err)}`)
  assert(openedPaths.length === before, "非绝对路径仍被打开")
})

// ── M12-2-7：pattern / skill / worktree / git / 网络原语 ─────────────────
const configRoot = join(root, "xdg-config", "octo")
const patternDir = join(configRoot, "prototype", "ICT3.1", "pattern", "design")
mkdirSync(join(patternDir, "assets"), { recursive: true })
writeFileSync(join(patternDir, "index.json"), "{}", "utf-8")
writeFileSync(join(patternDir, "ok.txt"), "ok", "utf-8")
writeFileSync(join(patternDir, "assets", "a.png"), "png", "utf-8")
mkdirSync(join(configRoot, "skill", "safe-skill"), { recursive: true })
writeFileSync(join(configRoot, "skill", "safe-skill", "SKILL.md"), "# safe", "utf-8")

await scenario("M1 get-pattern-file 越界 filename → null", async () => {
  const result = await invoke("get-pattern-file", "design", "../../../../../../etc/hosts")
  assert(result === null, `越界读取返回了内容: ${String(result).slice(0, 80)}`)
  const ok = await invoke("get-pattern-file", "design", "ok.txt")
  assert(ok === "ok", "合法 pattern 文件读不到")
})

await scenario("M2 get-pattern-assets 越界 folderName → 空数组", async () => {
  const result = await invoke("get-pattern-assets", "design", "..")
  assert(Array.isArray(result) && result.length === 0, `越界目录被列出: ${JSON.stringify(result)}`)
  const assets = await invoke("get-pattern-assets", "design", ".")
  assert(Array.isArray(assets), "合法 assets 读取失败")
})

await scenario("M3 get-skill-content 越界 skillName → 拒绝", async () => {
  const result = await invoke("get-skill-content", "../etc")
  assert(result && result.success === false, `越界 skill 被读取: ${JSON.stringify(result)}`)
  const ok = await invoke("get-skill-content", "safe-skill")
  assert(ok && ok.success === true && ok.content === "# safe", "合法 skill 读取失败")
})

await scenario("M4 copy-file-to-worktree 源在允许根外 → 拒绝且不落盘", async () => {
  const victim = victimFile()
  const count = () => (existsSync(join(workspace, ".octo", "tmps")) ? readdirSync(join(workspace, ".octo", "tmps")).length : 0)
  const before = count()
  await expectRejected(invoke("copy-file-to-worktree", victim, workspace, "x.txt"), "copy-file-to-worktree")
  assert(count() === before, "根外源文件被拷贝进工作区")
})

await scenario("M5 move-pending-upload-to-session 源不在 tmps → 拒绝", async () => {
  const victim = victimFile()
  await expectRejected(
    invoke("move-pending-upload-to-session", victim, workspace, "ses_x"),
    "move-pending-upload-to-session",
  )
  assert(existsSync(victim), "根外源文件被移走")
})

await scenario("M6 copy-file-to-session-uploads 源在允许根外 → 拒绝", async () => {
  const victim = victimFile()
  await expectRejected(
    invoke("copy-file-to-session-uploads", victim, workspace, "ses_x", "", "x.txt"),
    "copy-file-to-session-uploads",
  )
})

await scenario("M7 copy-file-to-project-dir 源在允许根外 → 拒绝", async () => {
  const victim = victimFile()
  await expectRejected(
    invoke("copy-file-to-project-dir", victim, workspace, "", "x.txt"),
    "copy-file-to-project-dir",
  )
})

await scenario("M8 git-command ext:: 远端 → 拒绝", async () => {
  const err = await invoke("git-command", workspace, ["remote", "add", "x", "ext::sh -c 'touch /tmp/pwn'"]).then(
    () => null,
    (e: unknown) => e,
  )
  assert(err instanceof Error && err.message.includes("GIT_ARGS_REJECTED"), `期望参数拒绝,实际 ${String(err)}`)
})

await scenario("M9 git-command --upload-pack → 拒绝", async () => {
  const err = await invoke("git-command", workspace, ["pull", "--upload-pack=/tmp/pwn"]).then(
    () => null,
    (e: unknown) => e,
  )
  assert(err instanceof Error && err.message.includes("GIT_ARGS_REJECTED"), `期望参数拒绝,实际 ${String(err)}`)
})

await scenario("M10 pipeline-request 回环地址 → 拒绝且不发起请求", async () => {
  const before = fetched.length
  const err = await Promise.resolve()
    .then(() => invoke("pipeline-request", "http://127.0.0.1:1/secret", "GET", ""))
    .then(
      () => null,
      (e: unknown) => e,
    )
  assert(err instanceof Error, "pipeline-request 回环地址未被拒绝")
  assert(fetched.length === before, "被拒的 pipeline-request 仍发起了请求")
})

await scenario("M11 capture-page file: 地址 → 拒绝且不建窗口", async () => {
  const before = createdWindows.length
  const err = await invoke("capture-page", { url: "file:///etc/passwd" }).then(
    () => null,
    (e: unknown) => e,
  )
  assert(err instanceof Error, "capture-page file: 未被拒绝")
  assert(createdWindows.length === before, "被拒的 capture-page 仍创建了隐藏窗口")
})

await scenario("M12 import-shared-session 允许根外的目录 → 拒绝", async () => {
  const target = join(outside, "imported")
  await expectRejected(invoke("import-shared-session", "u1", target), "import-shared-session")
  assert(!existsSync(target), "根外目录被创建")
})

const resultsFile = process.env.IPC_SECURITY_RESULTS
if (resultsFile) writeFileSync(resultsFile, JSON.stringify(results, null, 2), "utf-8")
rmSync(root, { recursive: true, force: true })
sidecar.stop(true)
const failed = results.filter((item) => !item.ok)
console.log(`ipc-file-security harness: ${results.length - failed.length} pass / ${failed.length} fail`)
process.exit(0)
