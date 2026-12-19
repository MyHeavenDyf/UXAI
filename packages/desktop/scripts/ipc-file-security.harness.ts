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
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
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
const dialogState: { open?: { canceled: boolean; filePaths: string[] } } = {}
const fetched: string[] = []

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
    showSaveDialog: async () => ({ canceled: true, filePath: undefined }),
  },
  net: {
    fetch: async (url: string) => {
      fetched.push(String(url))
      return new Response("payload")
    },
  },
  shell: { openPath: async () => "", openExternal: () => {}, showItemInFolder: () => {} },
  clipboard: { readImage: () => ({ isEmpty: () => true }), writeText: () => {} },
  BrowserWindow: { fromWebContents: () => null },
  Notification: class {},
  nativeTheme: { shouldUseDarkColors: false, on: () => {}, off: () => {} },
  nativeImage: { createFromPath: () => ({}), createFromDataURL: () => ({}) },
  protocol: { handle: () => {}, registerSchemesAsPrivileged: () => {} },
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

const resultsFile = process.env.IPC_SECURITY_RESULTS
if (resultsFile) writeFileSync(resultsFile, JSON.stringify(results, null, 2), "utf-8")
rmSync(root, { recursive: true, force: true })
const failed = results.filter((item) => !item.ok)
console.log(`ipc-file-security harness: ${results.length - failed.length} pass / ${failed.length} fail`)
process.exit(0)
