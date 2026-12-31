import type { Session } from "@opencode-ai/sdk/v2/client"
import type { RootLoadArgs } from "./types"

export async function loadRootSessionsWithFallback(input: RootLoadArgs) {
  try {
    const result = await input.list({ directory: input.directory, roots: true, limit: input.limit })
    return {
      data: result.data,
      limit: input.limit,
      limited: true,
    } as const
  } catch {
    const result = await input.list({ directory: input.directory, roots: true })
    return {
      data: result.data,
      limit: input.limit,
      limited: false,
    } as const
  }
}

export function estimateRootSessionTotal(input: { count: number; limit: number; limited: boolean }) {
  if (!input.limited) return input.count
  if (input.count < input.limit) return input.count
  return input.count + 1
}

/** 刷新列表时参与裁剪的会话:服务端返回的主对话 + 本地已有的子会话 + 用户正在看的主对话。
 *  列表只取最新的一批,正在看的较早的对话可能不在里面,要从本地并进来,否则会被当成已移除、清掉消息缓存。
 *  列表完整却没有它,说明已被删除或归档,不并 */
export function mergeLoadedSessions(input: {
  /** 服务端返回的主对话(已去掉归档的) */
  loaded: Session[]
  /** 本地已有的会话 */
  current: Session[]
  /** 用户正在看的会话 */
  active: ReadonlySet<string>
  /** 服务端返回的条数(含归档的)、请求的上限、是否按上限请求 */
  count: number
  limit: number
  limited: boolean
}) {
  const children = input.current.filter((s) => !!s.parentID)
  if (!input.limited || input.count < input.limit) return [...input.loaded, ...children]
  const listed = new Set(input.loaded.map((s) => s.id))
  const viewing = input.current.filter((s) => !s.parentID && input.active.has(s.id) && !listed.has(s.id))
  return [...input.loaded, ...viewing, ...children]
}
