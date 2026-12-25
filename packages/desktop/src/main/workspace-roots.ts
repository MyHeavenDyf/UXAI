/**
 * D-SEC-6-4①：「当前工作区根」的来源。
 *
 * D-SEC-6① 落地后，文件类 IPC（read / write / stat / delete / rename / copy / exists）只接受
 * **已授权工作区根**内的路径，而登记表 `authorized-list-roots.json` 此前只由主进程原生对话框写入
 * —— 用户当前打开、但没经对话框选过的项目目录会被拒（110 处调用点的回归面）。
 *
 * 这里补上「当前工作区根」这一类允许根，**来源由主进程自己推导**：
 *
 *   主进程 → 本机 sidecar `GET /project`（Basic 鉴权，server 端 DB 里「已打开项目」的 `worktree`）
 *   + `GET /experimental/runtime/workspaces`（DSH 会话映射 + 产品会话记录的工作区目录，覆盖非 git 工作区）
 *     —— 后者包括还没有 DSH 映射的旧会话：non-git 目录在 `/project` 里只落到 global 的 `worktree="/"`，
 *     仅靠 git 项目行和 DSH 映射会把这类已打开工作区拒在文件 IPC 白名单之外。
 *
 * 也就是 instance/workspace 状态本身，**不是渲染进程在每次调用时传进来的路径**；渲染进程无法
 * 用一次 IPC 调用把任意目录变成允许根。sidecar 未就绪 / 不可达 / 非 2xx 一律返回空表
 * （fail closed：不放行任何新根），结果按 TTL 缓存，避免每次 IPC 都打一次 sidecar。
 *
 * 过滤（宁可少放行，不可放宽 6-1）：
 *   · 必须是绝对路径；
 *   · 拒绝文件系统根、家目录本身及其祖先（否则等于放开 `~/.ssh`）、常见系统目录；
 *   · 必须真实存在且是目录。
 */
import log from "electron-log/main.js"
import { stat } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, parse, resolve, sep } from "node:path"

type ServerInfo = { url: string; username: string | null; password: string | null }

/** sidecar 就绪时由 index.ts 注入（与 fastui-export / skill-refresh 同一模式）。未就绪为 null。 */
let serverInfo: ServerInfo | null = null
let cache: { at: number; roots: string[] } | null = null
let inflight: Promise<string[]> | null = null

const TTL_MS = 5_000
const TIMEOUT_MS = 3_000

/** 精确匹配的常见系统目录（只拒这些本身，`/usr/local/projects` 这类子目录不受影响）。 */
const SYSTEM_ROOTS = new Set([
  "/etc",
  "/usr",
  "/bin",
  "/sbin",
  "/dev",
  "/proc",
  "/sys",
  "/System",
  "/Library",
  "/var",
  "/private",
  "/Applications",
  "C:\\Windows",
  "C:\\Program Files",
  "C:\\Program Files (x86)",
])

export function setWorkspaceRootsServerInfo(info: ServerInfo | null) {
  serverInfo = info
  cache = null
  inflight = null
}

/** 过滤规则：只放行「看起来是一个项目目录」的绝对路径。 */
export function isPlausibleWorkspaceRoot(dir: unknown): dir is string {
  if (typeof dir !== "string" || dir.length === 0 || !isAbsolute(dir)) return false
  const root = resolve(dir)
  if (root === parse(root).root) return false
  const home = resolve(homedir())
  if (root === home || home.startsWith(root.endsWith(sep) ? root : root + sep)) return false
  return !SYSTEM_ROOTS.has(root)
}

async function fetchRoots(info: ServerInfo): Promise<string[]> {
  const headers = new Headers()
  if (info.password) {
    const auth = Buffer.from(`${info.username ?? "opencode"}:${info.password}`).toString("base64")
    headers.set("authorization", `Basic ${auth}`)
  }
  const read = async (path: string): Promise<unknown> => {
    try {
      const res = await fetch(new URL(path, info.url), { headers, signal: AbortSignal.timeout(TIMEOUT_MS) })
      if (!res.ok) {
        log.warn("[octo:workspace-roots] sidecar 非 2xx（不放行该来源的新根）", { path, status: res.status })
        return undefined
      }
      return await res.json()
    } catch (error) {
      log.warn("[octo:workspace-roots] 查询 sidecar 失败（不放行该来源的新根）", { path, error: String(error) })
      return undefined
    }
  }
  const [projects, workspaces] = await Promise.all([
    read("/project"),
    read("/experimental/runtime/workspaces"),
  ])
  const projectDirs = Array.isArray(projects)
    ? projects.map((item) => (item as { worktree?: unknown })?.worktree)
    : []
  const workspaceDirs = Array.isArray((workspaces as { directories?: unknown } | undefined)?.directories)
    ? (workspaces as { directories: unknown[] }).directories
    : []
  const candidates = [
    ...new Set([...projectDirs, ...workspaceDirs].filter(isPlausibleWorkspaceRoot)),
  ]
  const existing = await Promise.all(
    candidates.map((dir) =>
      stat(dir)
        .then((s) => (s.isDirectory() ? dir : null))
        .catch(() => null),
    ),
  )
  return existing.filter((dir): dir is string => dir !== null)
}

/** 当前工作区根（主进程推导）；失败/未就绪一律空表。 */
export async function currentWorkspaceRoots(): Promise<string[]> {
  if (!serverInfo) return []
  if (cache && Date.now() - cache.at < TTL_MS) return cache.roots
  inflight ??= fetchRoots(serverInfo).finally(() => {
    inflight = null
  })
  const roots = await inflight
  cache = { at: Date.now(), roots }
  return roots
}
