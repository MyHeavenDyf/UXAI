// 通用能力：内嵌网页的本机工作区。内嵌的平台网页（如设计系统页）经宿主在本机存一份文件（草稿），
// 宿主只负责按「命名空间 / 键」读写目录，不理解内容。命名空间由宿主配置的内嵌页决定（网页自己不能选）。
//   <Octo 配置目录>/workspaces/<命名空间>/<键>/files/…     文件
//   <Octo 配置目录>/workspaces/<命名空间>/<键>/meta.json    网页自己的小块元数据（JSON）
// 也可以由宿主指定根目录（root，如会话工作目录）：这时目录是 <root>/<命名空间>-<键>/（files/、meta.json 同上），
// 用于放在会话工作目录里、在会话「文件管理」里看得到的草稿（如设计系统编辑会话的 ds-draft-<id>/）。
// Agent 的命令行也能直接读写同一目录（例如设计系统管理 Skill 改草稿）。
// 工作区目录里 files/ 以外还可以放别的文件（assets，如编辑页、本机服务脚本）；带 root 的工作区可以请宿主在本机运行其中的
// 服务脚本（serve：engine/*.mjs，用 Octo 自带的 Node 运行，打印一行 {"port":N}），返回 http://127.0.0.1:<端口>。
// 摘要算法：文件按相对路径排序，逐个 sha256(路径 \0 sha256(内容) \n)；平台后台和 Skill 脚本用同一算法判断内容是否变了。
import { spawn, type ChildProcess } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join, resolve, sep } from "node:path"
import { octoConfigDir } from "./storage"

const NAME = /^[a-z][a-z0-9-]{0,63}$/
const MAX_FILES = 2000
const MAX_BYTES = 32 * 1024 * 1024

export type WorkspaceFiles = Record<string, string> // 相对路径 → base64
export type WorkspaceSnapshot = { files: WorkspaceFiles; meta: unknown; hash: string }
export type WorkspaceStat = { hash: string; meta: unknown; files: number }

export function workspaceRoot(configDir = octoConfigDir()) {
  return join(configDir, "workspaces")
}
function dirOf(root: string, ns: string, key: string, flat = false) {
  if (!NAME.test(ns)) throw new Error(`工作区命名空间不合法：${ns}`)
  if (!NAME.test(key)) throw new Error(`工作区键不合法：${key}`)
  return flat ? join(root, `${ns}-${key}`) : join(root, ns, key)
}

function readTree(dir: string): Record<string, Buffer> {
  const out: Record<string, Buffer> = {}
  const walk = (rel: string) => {
    for (const name of readdirSync(join(dir, rel))) {
      const r = rel ? `${rel}/${name}` : name
      const st = lstatSync(join(dir, r))
      if (st.isDirectory()) walk(r)
      else if (st.isFile()) out[r] = readFileSync(join(dir, r))
    }
  }
  if (existsSync(dir)) walk("")
  return out
}

export function hashFiles(files: Record<string, Buffer>) {
  const h = createHash("sha256")
  for (const p of Object.keys(files).sort()) h.update(p).update("\0").update(createHash("sha256").update(files[p]).digest("hex")).update("\n")
  return h.digest("hex")
}

const readMeta = (dir: string) => {
  try {
    return JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")) as unknown
  } catch {
    return null
  }
}

/** flat：root 是宿主指定的目录（会话工作目录），工作区目录为 <root>/<ns>-<key>/ */
export function createWorkspaces(root = workspaceRoot(), flat = false) {
  const dirOf_ = (r: string, ns: string, key: string) => dirOf(r, ns, key, flat)
  return {
    /** 没有工作区（或没有文件）时返回 null */
    read(ns: string, key: string): WorkspaceSnapshot | null {
      const dir = dirOf_(root, ns, key)
      const files = readTree(join(dir, "files"))
      if (!Object.keys(files).length) return null
      return { files: Object.fromEntries(Object.entries(files).map(([p, b]) => [p, b.toString("base64")])), meta: readMeta(dir), hash: hashFiles(files) }
    },
    stat(ns: string, key: string): WorkspaceStat | null {
      const dir = dirOf_(root, ns, key)
      const files = readTree(join(dir, "files"))
      if (!Object.keys(files).length) return null
      return { hash: hashFiles(files), meta: readMeta(dir), files: Object.keys(files).length }
    },
    /** 整份替换（先写临时目录再换名）；meta 为 undefined 时保留原来的；assets 写在工作区目录里（files/、meta.json 以外，逐个覆盖） */
    write(ns: string, key: string, input: { files: WorkspaceFiles; meta?: unknown; assets?: WorkspaceFiles }) {
      const dir = dirOf_(root, ns, key)
      const entries = Object.entries(input.files ?? {})
      if (!entries.length) throw new Error("没有文件")
      if (entries.length > MAX_FILES) throw new Error(`文件太多（上限 ${MAX_FILES}）`)
      const bufs: Record<string, Buffer> = {}
      let total = 0
      for (const [p, b64] of entries) {
        const norm = String(p).replace(/\\/g, "/")
        if (typeof b64 !== "string" || !norm || norm.startsWith("/") || /^[a-zA-Z]:/.test(norm) || norm.split("/").some((s) => !s || s === "." || s === ".."))
          throw new Error(`文件路径不合法：${p}`)
        const buf = Buffer.from(b64, "base64")
        total += buf.length
        if (total > MAX_BYTES) throw new Error("文件太大（上限 32MB）")
        bufs[norm] = buf
      }
      mkdirSync(dir, { recursive: true })
      const tmp = join(dir, `files.writing-${process.pid}-${Date.now().toString(36)}`)
      rmSync(tmp, { recursive: true, force: true })
      const base = resolve(tmp)
      for (const [p, buf] of Object.entries(bufs)) {
        const abs = resolve(base, p)
        if (!abs.startsWith(base + sep)) throw new Error(`文件路径不合法：${p}`)
        mkdirSync(dirname(abs), { recursive: true })
        writeFileSync(abs, buf)
      }
      const old = join(dir, `files.old-${process.pid}`)
      rmSync(old, { recursive: true, force: true })
      if (existsSync(join(dir, "files"))) renameSync(join(dir, "files"), old)
      renameSync(tmp, join(dir, "files"))
      rmSync(old, { recursive: true, force: true })
      if (input.meta !== undefined) writeFileSync(join(dir, "meta.json"), JSON.stringify(input.meta ?? null, null, 2) + "\n")
      for (const [p, b64] of Object.entries(input.assets ?? {})) {
        const norm = String(p).replace(/\\/g, "/")
        if (typeof b64 !== "string" || !norm || norm.startsWith("/") || /^[a-zA-Z]:/.test(norm) || norm.split("/").some((x) => !x || x === "." || x === "..") || norm === "meta.json" || norm.split("/")[0] === "files")
          throw new Error(`文件路径不合法：${p}`)
        const abs = resolve(dir, norm)
        if (!abs.startsWith(resolve(dir) + sep)) throw new Error(`文件路径不合法：${p}`)
        mkdirSync(dirname(abs), { recursive: true })
        writeFileSync(abs, Buffer.from(b64, "base64"))
      }
      return { hash: hashFiles(bufs) }
    },
    remove(ns: string, key: string) {
      stopServe(dirOf_(root, ns, key))
      rmSync(dirOf_(root, ns, key), { recursive: true, force: true })
      return { ok: true }
    },
    serve(ns: string, key: string, entry: string, args: string[]) {
      return serveDir(dirOf_(root, ns, key), entry, args)
    },
  }
}

// ---------------------------------------------------------------- 本机服务脚本（每个工作区目录一个进程，Octo 退出时结束）
const serving = new Map<string, { proc: ChildProcess; url: Promise<string> }>()
const ENTRY = /^engine\/[\w.-]+\.mjs$/
function serveDir(dir: string, entry: string, args: string[]) {
  if (!ENTRY.test(entry)) throw new Error(`服务脚本不合法：${entry}`)
  if (!Array.isArray(args) || args.length > 20 || args.some((a) => typeof a !== "string" || a.length > 2000)) throw new Error("服务参数不合法")
  const file = join(dir, entry)
  if (!existsSync(file)) throw new Error(`工作区里没有 ${entry}`)
  const key = resolve(dir)
  const running = serving.get(key)
  if (running && running.proc.exitCode === null && !running.proc.killed) return running.url.then((url) => ({ url }))
  const proc = spawn(process.execPath, [file, ...args, "--dir", key], { cwd: key, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["ignore", "pipe", "pipe"] })
  const url = new Promise<string>((done, fail) => {
    let out = "", err = ""
    const timer = setTimeout(() => fail(new Error("本机服务启动超时")), 60_000)
    proc.stdout?.on("data", (d: Buffer) => {
      out += d.toString()
      const line = out.split("\n").find((l) => l.trim().startsWith("{"))
      if (!line) return
      try {
        const port = (JSON.parse(line) as { port?: unknown }).port
        if (typeof port !== "number") return
        clearTimeout(timer)
        done(`http://127.0.0.1:${port}`)
      } catch {}
    })
    proc.stderr?.on("data", (d: Buffer) => { err = (err + d.toString()).slice(-4000) })
    proc.on("exit", (code) => {
      clearTimeout(timer)
      if (serving.get(key)?.proc === proc) serving.delete(key)
      fail(new Error(`本机服务没有启动（退出码 ${code}）：${err.trim().slice(-500)}`))
    })
    proc.on("error", (e) => { clearTimeout(timer); fail(e) })
  })
  serving.set(key, { proc, url })
  url.catch(() => serving.delete(key))
  return url.then((u) => ({ url: u }))
}
function stopServe(dir: string) {
  const key = resolve(dir)
  serving.get(key)?.proc.kill()
  serving.delete(key)
}
/** Octo 退出时结束所有本机服务 */
export function stopAllServes() {
  for (const { proc } of serving.values()) proc.kill()
  serving.clear()
}

export type Workspaces = ReturnType<typeof createWorkspaces>
export type WorkspaceRequest = { op: "read" | "stat" | "write" | "remove" | "serve"; ns: string; key: string; files?: WorkspaceFiles; meta?: unknown; assets?: WorkspaceFiles; root?: string; entry?: string; args?: string[] }

/** 宿主指定的根目录（会话工作目录）：必须是已存在的绝对路径目录 */
function rootOf(root: string) {
  if (!isAbsolute(root)) throw new Error(`工作区根目录必须是绝对路径：${root}`)
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`工作区根目录不存在：${root}`)
  return resolve(root)
}

/** 渲染进程经 IPC 调用（preload 的 api.workspace）；带 root 时工作区放在 <root>/<ns>-<key>/ */
export function handleWorkspaceRequest(req: WorkspaceRequest, ws?: Workspaces) {
  const rooted = typeof req?.root === "string" && !!req.root
  ws ??= rooted ? createWorkspaces(rootOf(req.root!), true) : createWorkspaces()
  switch (req?.op) {
    case "read": return ws.read(req.ns, req.key)
    case "stat": return ws.stat(req.ns, req.key)
    case "write": return ws.write(req.ns, req.key, { files: req.files ?? {}, meta: req.meta, assets: req.assets })
    // 只给放在会话工作目录里的工作区（宿主指定了根目录）
    case "serve":
      if (!rooted) throw new Error("这个工作区不能运行本机服务")
      return ws.serve(req.ns, req.key, String(req.entry ?? ""), req.args ?? [])
    case "remove": return ws.remove(req.ns, req.key)
    default: throw new Error(`不支持的工作区操作：${String((req as { op?: unknown })?.op)}`)
  }
}
