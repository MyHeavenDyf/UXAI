import { directoryKey } from "./utils"

/** 用户正在看的会话(页面登记,见 sync.session.setActive)。缓存淘汰和会话列表裁剪都不能清掉它们,
 *  否则正在看的内容会突然消失、整页重新加载 */
const active = new Map<string, Set<string>>()

export function activeSessions(directory: string) {
  const key = directoryKey(directory)
  const existing = active.get(key)
  if (existing) return existing
  const created = new Set<string>()
  active.set(key, created)
  return created
}
