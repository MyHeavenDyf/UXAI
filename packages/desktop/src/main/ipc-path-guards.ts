/**
 * R-163：渲染进程不是安全边界，主进程必须独立校验路径片段。
 *
 * `ipc.ts` 里已有同样的约定（`sanitizeSessionSegment` 用于 4 处会话目录、
 * `sanitizeUploadsSubPath` 拒绝 `..`/`~`/空），但 `save-upload-image` 的 `sessionId`
 * 与 `get-pattern-index` 的 `theme`/`category` 漏掉了——这里把两个守卫抽成可单测的纯函数。
 */

/** 会话目录片段：非 `[A-Za-z0-9_-]` 一律替换为 `_`（与 `ipc.ts` 既有语义一致）。 */
export function sanitizeSessionSegment(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, "_")
  return cleaned || "session"
}

/**
 * 单个路径片段是否可直接拼进路径：拒绝分隔符、`..`、`~` 与空串。
 * 用于**不能改写**的片段（改写会改变合法值的查找路径，例如主题名 `ICT3.1`）。
 */
export function isSafePathSegment(raw: string): boolean {
  if (!raw) return false
  if (raw.includes("/") || raw.includes("\\")) return false
  if (raw.includes("..") || raw.includes("~")) return false
  return true
}
