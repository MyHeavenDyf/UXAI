/**
 * list-directory 的边界策略(任务书 M9-27)。
 *
 * 渲染进程不是安全边界:它可以传任意路径让主进程递归 walk,等于给了一个「全盘目录枚举器」
 * (~/.ssh、~/.aws 都能列)。这里把边界收在主进程:
 *
 * ① 白名单根(allowed roots)—— 只有下面三类目录可以被遍历:
 *    · 已授权的工作区目录:主进程自己被要求在其下落地过产物的 baseDir(经 authorizeWorkspaceRoot 持久登记);
 *    · 应用数据目录:app.getPath("userData");
 *    · 显式授权的产物目录:OS 临时目录下的 octo/、previewdist、uploads 根,以及经原生目录选择框
 *      明确授权的目录(见 ipc.ts 的 authorize-list-root)。
 * ② realpath 校验 —— 请求路径先按字面判是否落在某个根内,再 realpath 后判是否仍落在该根的 realpath 内;
 *    任一不成立即拒绝(后者专门拦「根内软链指向根外」的逃逸)。
 * ③ 符号链接策略 —— **一律不跟随、不列出**:遍历时遇到软链条目直接跳过(既不下降也不 stat),
 *    所以即便软链目标在根内也不会被列出。请求路径本身若是软链,则按其 realpath 归属判断。
 * ④ 上限 —— 深度 / 条数 / 总大小任一触顶立即停止,并返回结构化截断信号
 *    ({ entries, truncated, truncatedBy, limits }),不再静默返回「看起来完整」的部分列表。
 * ⑤ node_modules 跳过是参数(skipNodeModules,默认 true —— 既有调用方不传参,行为不变)。
 *
 * 返回值是**结构化对象**而不是带附加属性的数组:实测数组的自有属性过不了 Electron IPC 的结构化克隆
 * (也过不了 contextBridge),挂 `truncated` 的数组到渲染端就只剩纯数组,截断信号会静默丢失。
 * preload 侧另留一个只取 entries 的旧形状适配器,给还没迁移的调用方用(见 preload/index.ts)。
 */
import { mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"

export type ListDirectoryEntry = { path: string; type: "file" | "directory"; size?: number }

export type ListDirectoryLimits = { maxDepth: number; maxEntries: number; maxTotalSize: number }

export type TruncationReason = "depth" | "entries" | "size"

export type ListDirectoryOptions = {
  /** 是否跳过名为 node_modules 的目录;默认 true(保持既有调用方行为)。 */
  skipNodeModules?: boolean
  /** 相对所列目录的最大深度:1 = 只列本层文件。 */
  maxDepth?: number
  /** 最多返回多少条。 */
  maxEntries?: number
  /** 最多累计多少字节(按 stat 到的文件大小累加)。 */
  maxTotalSize?: number
}

export type ListDirectoryResult = {
  entries: ListDirectoryEntry[]
  /** 结果是否因触顶而不完整 —— 为 true 时调用方必须显式处理,不能当成完整列表。 */
  truncated: boolean
  truncatedBy?: TruncationReason
  limits: ListDirectoryLimits
}

export const DEFAULT_LIMITS: ListDirectoryLimits = {
  maxDepth: 32,
  maxEntries: 20000,
  maxTotalSize: 2 * 1024 * 1024 * 1024,
}

export class ListDirectoryDenied extends Error {
  constructor(reason: string) {
    super(`LIST_DIRECTORY_DENIED: ${reason}`)
    this.name = "ListDirectoryDenied"
  }
}

const within = (path: string, root: string) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)

/**
 * 字面根比较的大小写折叠。macOS / Windows 默认是大小写不敏感文件系统，而 `local:` 是
 * standard scheme：`local:///Users/...` 经 URL 解析后 host 会被小写化成 `users`，
 * 主进程还原出的路径因此是 `/users/...`。不折叠会把所有首段含大写的路径误拒（403）。
 * realpath 归属比较保持精确：大小写敏感卷上指向另一个目录的路径仍会被拒。
 */
const foldPathCase = (path: string) =>
  process.platform === "win32" || process.platform === "darwin" ? path.toLowerCase() : path

/**
 * realpath 到「最深的已存在祖先」:请求目录可能尚不存在(既有调用方靠「返回空数组」兜底),
 * 但它上面的软链逃逸仍然必须拦 —— 所以拿存在的祖先做归属判断。
 */
async function realpathOfExisting(path: string): Promise<string | null> {
  let current = path
  while (true) {
    try {
      return await realpath(current)
    } catch {
      const parent = dirname(current)
      if (parent === current) return null
      current = parent
    }
  }
}

async function realpathRoots(roots: string[]): Promise<string[]> {
  const resolved = await Promise.all(roots.map((root) => realpath(root).catch(() => null)))
  return resolved.filter((root): root is string => root !== null)
}

/**
 * 校验 dirPath 是否可遍历,返回可安全遍历的 realpath 目录。
 * 目录本身不存在时返回 null(调用方按旧行为返回空数组)。
 *
 * 导出供 D-SEC-6① 的文件类 IPC 守卫(`ipc-file-guard.ts`)复用同一套
 * 「字面根 + realpath 根、符号链接感知」的归属判断,避免两处各写一份边界。
 */
export async function authorize(dirPath: string, allowedRoots: string[]): Promise<string | null> {
  if (typeof dirPath !== "string" || dirPath.length === 0 || !isAbsolute(dirPath)) {
    throw new ListDirectoryDenied(`不是绝对路径: ${String(dirPath)}`)
  }
  const lexical = resolve(dirPath)
  const lexicalRoots = allowedRoots.map((root) => resolve(root))
  if (!lexicalRoots.some((root) => within(foldPathCase(lexical), foldPathCase(root)))) {
    throw new ListDirectoryDenied(`不在已授权目录内: ${dirPath}`)
  }
  const realRoots = await realpathRoots(allowedRoots)
  // 目录本身存在 → 用它自己的 realpath;不存在 → 退到最深的已存在祖先(拦软链逃逸),之后按旧行为返回空数组。
  const own = await realpath(lexical).catch(() => null)
  const real = own ?? (await realpathOfExisting(lexical))
  if (real === null || !realRoots.some((root) => within(real, root))) {
    throw new ListDirectoryDenied(`经符号链接逃逸出已授权目录: ${dirPath}`)
  }
  return own
}

export async function listDirectory(
  dirPath: string,
  allowedRoots: string[],
  options: ListDirectoryOptions = {},
): Promise<ListDirectoryResult> {
  const limits: ListDirectoryLimits = {
    maxDepth: options.maxDepth ?? DEFAULT_LIMITS.maxDepth,
    maxEntries: options.maxEntries ?? DEFAULT_LIMITS.maxEntries,
    maxTotalSize: options.maxTotalSize ?? DEFAULT_LIMITS.maxTotalSize,
  }
  const skipNodeModules = options.skipNodeModules ?? true
  const dir = await authorize(dirPath, allowedRoots)

  const results: ListDirectoryEntry[] = []
  // depth 触顶只停止「继续往下钻」,同层与上层的兄弟条目仍要列完(否则一个深层目录会把浅层结果清空);
  // entries / size 触顶是硬停止:再列下去只会撑爆结果集。
  const state: { reason?: TruncationReason; stopped: boolean; size: number } = { stopped: false, size: 0 }

  const walk = async (base: string, current: string, depth: number) => {
    if (state.stopped) return
    if (depth > limits.maxDepth) {
      state.reason ??= "depth"
      return
    }
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (state.stopped) return
      if (skipNodeModules && entry.name === "node_modules") continue
      // 符号链接策略:一律不跟随、不列出(见文件头 ③)。
      if (entry.isSymbolicLink()) continue
      const full = join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(base, full, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      const size = (await stat(full)).size
      if (results.length >= limits.maxEntries) {
        state.reason = "entries"
        state.stopped = true
        return
      }
      if (state.size + size > limits.maxTotalSize) {
        state.reason = "size"
        state.stopped = true
        return
      }
      state.size += size
      results.push({ path: relative(base, full), type: "file", size })
    }
  }

  if (dir !== null) {
    try {
      await walk(dir, dir, 1)
    } catch {
      // 目录不存在 / 无权限 / 中途读失败:返回已收集到的部分(与原实现一致,不以异常收场)。
    }
  }

  return {
    entries: results,
    truncated: state.reason !== undefined,
    ...(state.reason ? { truncatedBy: state.reason } : {}),
    limits,
  }
}

// ── 已授权工作区根的持久登记 ────────────────────────────────────────────────
// 主进程被要求在某个 baseDir 下落地产物(worktree / 项目目录 / git cwd)时登记它,
// list-directory 之后才允许遍历它。持久化到应用数据目录,重启后历史产物目录仍可列。

function normalizeRoot(dir: string): string {
  return resolve(dir)
}

export async function readAuthorizedWorkspaceRoots(storeFile: string): Promise<string[]> {
  const parsed = await readFile(storeFile, "utf-8")
    .then((text) => JSON.parse(text))
    .catch(() => null)
  if (!Array.isArray(parsed)) return []
  return parsed.filter((root): root is string => typeof root === "string" && isAbsolute(root))
}

export async function authorizeWorkspaceRoot(dir: string, storeFile: string): Promise<void> {
  if (typeof dir !== "string" || !isAbsolute(dir)) return
  const root = normalizeRoot(dir)
  const roots = await readAuthorizedWorkspaceRoots(storeFile)
  if (roots.includes(root)) return
  await mkdir(dirname(storeFile), { recursive: true })
  await writeFile(storeFile, JSON.stringify([...roots, root], null, 2), "utf-8")
}
