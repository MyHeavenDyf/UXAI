import { directoryHeader } from "@/utils/headers"

/**
 * Tab 恢复用的文件内容读取：in-flight 合并 + 短 TTL 缓存 + 失效代次保护。
 *
 * 背景：make 页恢复 Tab 时对每个 tab 直接 `fetch /file/content`，多个 tab / 多个会话
 * 引用同一文件时会重复下载（曾观察到两个会话引用同一个 index.html 各拉一次）。
 *
 * 竞态保护：invalidateTabContent() 会递增代次（generation）。请求返回时若代次已变，
 * 说明读取期间文件可能被改写 —— 旧结果既不回写缓存，也不应由调用方写入 tabStore
 * （调用方用 tabContentGeneration() 自行比对）。
 */

// 内容可能很大（数百 KB 的 HTML），只做短时复用，不做长驻缓存
const TTL_MS = 5_000
const MAX_ENTRIES = 20
const MAX_BYTES = 20 * 1024 * 1024

const cache = new Map<string, { content: string; at: number; bytes: number }>()
// in-flight 项绑定发起时的代次：新代次的调用方不得复用旧代次的在途请求，
// 否则失效前发出的旧请求会把旧内容交给新调用方（调用方自己的代次校验拦不住）。
const inflight = new Map<string, { generation: number; promise: Promise<string | null> }>()
let totalBytes = 0
let generation = 0

/** 当前失效代次：调用方在发起请求前后比对，避免把失效前的旧内容写进 store。 */
export function tabContentGeneration() {
  return generation
}

function normalize(path: string) {
  return path.replace(/\\/g, "/")
}

function keyOf(url: string, directory: string, path: string) {
  return `${url}\n${normalize(directory)}\n${normalize(path)}`
}

function touch(key: string) {
  const hit = cache.get(key)
  if (!hit) return
  // Map 保持插入顺序：删除后重新 set 即为「最近使用」
  cache.delete(key)
  cache.set(key, hit)
}

function evictIfNeeded() {
  while (cache.size > MAX_ENTRIES || totalBytes > MAX_BYTES) {
    const oldest = cache.keys().next().value
    if (!oldest) break
    const hit = cache.get(oldest)
    if (hit) totalBytes -= hit.bytes
    cache.delete(oldest)
  }
}

/** 文件保存 / agent 写入 / 外部变更后调用；不传 path 则清空全部。每次调用都会递增代次。 */
export function invalidateTabContent(path?: string) {
  generation++
  if (!path) {
    cache.clear()
    totalBytes = 0
    return
  }
  const suffix = `\n${normalize(path)}`
  for (const key of [...cache.keys()]) {
    if (!key.endsWith(suffix)) continue
    const hit = cache.get(key)
    if (hit) totalBytes -= hit.bytes
    cache.delete(key)
  }
}

export async function fetchTabContent(input: {
  url: string
  directory: string
  path: string
}): Promise<string | null> {
  const key = keyOf(input.url, input.directory, input.path)
  const startedGeneration = generation

  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL_MS) {
    touch(key)
    return hit.content
  }
  if (hit) {
    // 过期条目不占容量
    totalBytes -= hit.bytes
    cache.delete(key)
  }

  const pending = inflight.get(key)
  if (pending && pending.generation === startedGeneration) return pending.promise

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

  inflight.set(key, { generation: startedGeneration, promise: request })
  const content = await request
  // 只清理自己登记的 Promise；并发调用方复用同一个 request
  if (inflight.get(key)?.promise === request) inflight.delete(key)

  // 读取期间发生了失效：旧内容不回写缓存（调用方也应据此放弃写 store）
  if (content !== null && startedGeneration === generation) {
    const bytes = content.length * 2
    cache.set(key, { content, at: Date.now(), bytes })
    totalBytes += bytes
    evictIfNeeded()
  }
  return content
}
