// 通用能力：内嵌网页的本机工作区。内嵌的平台网页（如设计系统页）经宿主在本机存一份文件（草稿），
// 宿主只负责按「命名空间 / 键」读写目录，不理解内容。命名空间由宿主配置的内嵌页决定（网页自己不能选）。
//   <Octo 配置目录>/workspaces/<命名空间>/<键>/files/…     文件
//   <Octo 配置目录>/workspaces/<命名空间>/<键>/meta.json    网页自己的小块元数据（JSON）
// Agent 的命令行也能直接读写同一目录（例如设计系统管理 Skill 改本机草稿）。
// 摘要算法：文件按相对路径排序，逐个 sha256(路径 \0 sha256(内容) \n)；平台后台和 Skill 脚本用同一算法判断内容是否变了。
import { createHash } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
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
function dirOf(root: string, ns: string, key: string) {
  if (!NAME.test(ns)) throw new Error(`工作区命名空间不合法：${ns}`)
  if (!NAME.test(key)) throw new Error(`工作区键不合法：${key}`)
  return join(root, ns, key)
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

export function createWorkspaces(root = workspaceRoot()) {
  return {
    /** 没有工作区（或没有文件）时返回 null */
    read(ns: string, key: string): WorkspaceSnapshot | null {
      const dir = dirOf(root, ns, key)
      const files = readTree(join(dir, "files"))
      if (!Object.keys(files).length) return null
      return { files: Object.fromEntries(Object.entries(files).map(([p, b]) => [p, b.toString("base64")])), meta: readMeta(dir), hash: hashFiles(files) }
    },
    stat(ns: string, key: string): WorkspaceStat | null {
      const dir = dirOf(root, ns, key)
      const files = readTree(join(dir, "files"))
      if (!Object.keys(files).length) return null
      return { hash: hashFiles(files), meta: readMeta(dir), files: Object.keys(files).length }
    },
    /** 整份替换（先写临时目录再换名）；meta 为 undefined 时保留原来的 */
    write(ns: string, key: string, input: { files: WorkspaceFiles; meta?: unknown }) {
      const dir = dirOf(root, ns, key)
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
      return { hash: hashFiles(bufs) }
    },
    remove(ns: string, key: string) {
      rmSync(dirOf(root, ns, key), { recursive: true, force: true })
      return { ok: true }
    },
  }
}

export type Workspaces = ReturnType<typeof createWorkspaces>
export type WorkspaceRequest = { op: "read" | "stat" | "write" | "remove"; ns: string; key: string; files?: WorkspaceFiles; meta?: unknown }

/** 渲染进程经 IPC 调用（preload 的 api.workspace） */
export function handleWorkspaceRequest(req: WorkspaceRequest, ws: Workspaces = createWorkspaces()) {
  switch (req?.op) {
    case "read": return ws.read(req.ns, req.key)
    case "stat": return ws.stat(req.ns, req.key)
    case "write": return ws.write(req.ns, req.key, { files: req.files ?? {}, meta: req.meta })
    case "remove": return ws.remove(req.ns, req.key)
    default: throw new Error(`不支持的工作区操作：${String((req as { op?: unknown })?.op)}`)
  }
}
