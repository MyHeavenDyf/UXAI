/**
 * D-SEC-6①（R-163）：文件类 IPC 处理器的允许根边界。
 *
 * 渲染进程不是安全边界——它能传任意路径让主进程读/写/删/移。这里把边界收在主进程，
 * 复用 `list-directory.ts` 的 `authorize`（M9-27 已建立的同一套「字面根 + realpath 根、
 * 符号链接感知」归属判断），不另写一份：
 *
 *   · 绝对路径：字面上必须落在某个允许根内；
 *   · 相对路径（D-SEC-6-4①）：按**当前工作区根**解析后再判归属，不按主进程 cwd、也不直接拒绝；
 *   · realpath 后仍必须落在某个允许根的 realpath 内（拦「根内软链指向根外」的逃逸）。
 *
 * URL 侧：`download-resource` 的目标必须是 http(s)，拒绝 `file:`（本地读）与其它协议；
 * 同时拒绝回环、链路本地与内网字面地址（M11-0-2 / R-166），把 SSRF 面从「渲染进程可控的
 * 任意远端地址」收窄到公网地址。
 */
import { isAbsolute, resolve } from "node:path"
import { isIP } from "node:net"
import { authorize } from "./list-directory"

export class IpcPathDenied extends Error {
  constructor(message: string) {
    super(message)
    this.name = "IpcPathDenied"
  }
}

/**
 * 解析后的路径必须落在允许根内，否则抛 `IpcPathDenied`。
 * 返回解析后的绝对路径（调用方应对它做后续 I/O，不要再用原始入参）。
 *
 * D-SEC-6-4①：相对路径不再直接拒绝、也不再按主进程 cwd 解析，而是**按当前工作区根解析**
 * （`relativeBases`，由主进程自己向 sidecar 推导，见 `workspace-roots.ts`）。解析结果**仍必须**
 * 通过同一套 `authorize`（字面根 + realpath 根）—— 相对路径逃逸（`../../…`）照旧拒绝，
 * 白名单外的绝对路径照旧拒绝，没有因此放宽 6-1。
 */
export async function assertPathUnderRoot(
  path: string,
  roots: string[],
  relativeBases: string[] = [],
): Promise<string> {
  if (typeof path !== "string" || path.length === 0) {
    throw new IpcPathDenied(`拒绝访问(非法路径): ${String(path)}`)
  }
  if (isAbsolute(path)) {
    const resolved = resolve(path)
    try {
      await authorize(resolved, roots)
    } catch {
      // authorize 的拒绝原因（不在根内 / 经符号链接逃逸）对渲染进程不细说，统一口径。
      throw new IpcPathDenied(`拒绝访问白名单外路径: ${path}`)
    }
    return resolved
  }
  if (relativeBases.length === 0) {
    throw new IpcPathDenied(`拒绝访问(非绝对路径): ${path}`)
  }
  for (const base of relativeBases) {
    const resolved = resolve(base, path)
    try {
      await authorize(resolved, roots)
      return resolved
    } catch {
      // 换下一个工作区根继续试；全部失败才拒绝。
    }
  }
  throw new IpcPathDenied(`拒绝访问(相对路径不在当前工作区根内): ${path}`)
}

function isLocalOrPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase()
  if (host === "localhost" || host.endsWith(".localhost")) return true
  const mapped = host.startsWith("::ffff:") ? host.slice("::ffff:".length) : host
  const family = isIP(mapped)
  if (family === 4) {
    const [a, b] = mapped.split(".").map(Number)
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    return false
  }
  if (family === 6) {
    return mapped === "::1" || mapped === "::" || mapped.startsWith("fc") || mapped.startsWith("fd") || mapped.startsWith("fe80")
  }
  return false
}

/** 只允许公网 http(s)：拒绝 `file:`/其它协议与回环、链路本地、内网地址。 */
export function assertRemoteHttpUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new IpcPathDenied(`拒绝下载(非法 URL): ${raw}`)
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new IpcPathDenied(`拒绝下载(仅允许 http/https): ${raw}`)
  }
  if (isLocalOrPrivateHost(url.hostname)) {
    throw new IpcPathDenied(`拒绝下载(回环/内网地址): ${raw}`)
  }
  return url.toString()
}
