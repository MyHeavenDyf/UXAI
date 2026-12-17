import { directoryHeader } from "@/utils/headers"

/**
 * Tab 恢复用的文件内容读取：in-flight 合并 + 短 TTL 缓存。
 *
 * 背景：make 页恢复 Tab 时对每个 tab 直接 `fetch /file/content`，多个 tab / 多个会话
 * 引用同一文件时会重复下载（曾观察到两个会话引用同一个 index.html 各拉一次）。
 * 这里按 `directory + path` 合并并发请求并做短 TTL 缓存，文件变更时由调用方
 * invalidateTabContent() 主动失效。
 *
 * 说明：与 `context/file.tsx` 用的是同一端点（`sdk.client.file.read` → `GET /file/content`），
 * 但 FileProvider 在 octoapp 内并未挂载，useFile() 不可用，因此这里单独实现，
 * 不复用其 store，避免把 tab 恢复内容塞进文件树 store。
 */

// 内容可能很大（数百 KB 的 HTML），只做短时复用，不做长驻缓存
const TTL_MS = 5_000
const MAX_ENTRIES = 20

const cache = new Map<string, { content: string; at: number }>()
const inflight = new Map<string, Promise<string | null>>()

function keyOf(directory: string, path: string) {
  return `${directory}\n${path}`
}

/** 文件保存 / agent 写入 / 外部变更后调用；不传 path 则清空全部。 */
export function invalidateTabContent(path?: string) {
  if (!path) {
    cache.clear()
    return
  }
  for (const key of [...cache.keys()]) {
    if (key.endsWith(`\n${path}`)) cache.delete(key)
  }
}

export async function fetchTabContent(input: {
  url: string
  directory: string
  path: string
}): Promise<string | null> {
  const key = keyOf(input.directory, input.path)

  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.content

  const pending = inflight.get(key)
  if (pending) return pending

  const request = (async (): Promise<string | null> => {
    try {
      const response = await fetch(`${input.url}/file/content?path=${encodeURIComponent(input.path)}`, {
        headers: { ...directoryHeader(input.directory) },
      })
      if (!response.ok) return null
      const data = (await response.json()) as { content?: string }
      return typeof data.content === "string" ? data.content : null
    } catch {
      // 读盘失败不缓存：下次（切换会话 / 激活该 tab）可重试
      return null
    }
  })()

  inflight.set(key, request)
  const content = await request
  // 只清理自己登记的 Promise；并发调用方复用同一个 request
  if (inflight.get(key) === request) inflight.delete(key)

  if (content !== null) {
    cache.set(key, { content, at: Date.now() })
    // 简单 LRU：Map 保持插入顺序，超限时淘汰最早写入的条目
    while (cache.size > MAX_ENTRIES) {
      const oldest = cache.keys().next().value
      if (!oldest) break
      cache.delete(oldest)
    }
  }
  return content
}
