import { fetchArtifactList, type ArtifactFiles, type ArtifactScope } from "./artifact-file-api"

/**
 * 设计文件全量索引（@ 提及 / 资产面板 / 结果区文件选择器共用）的按需加载缓存。
 *
 * 背景：这是全仓库唯一 recursive=true 的调用方（需要跨子目录搜索文件），
 * 服务端递归扫描有深度/目录数/耗时上限（见 server/routes/instance/artifact-shared.ts）。
 * 过去它由 make 页的 createResource 驱动、key 含 sessionId —— 每次切换会话都会发两次全量扫描，
 * 而这些数据只服务于「用户主动打开的文件选择器」，切换时根本不可见。
 *
 * 现在改为：消费方打开时调用 ensureArtifactFiles()，同 key 命中短 TTL 缓存或复用 in-flight 请求。
 */

export type ArtifactFilesQuery = {
  url: string
  directory: string
  /** 普通工作区按 session 拉取；代码工作区（scope=project）不需要 */
  sessionId?: string
  scope?: ArtifactScope
}

// 文件索引只在用户打开选择器时使用，短 TTL 足够覆盖「打开 → 选中」的窗口，
// 又能避免长时间持有大列表；文件变更时调用方会 invalidateArtifactFiles() 主动失效。
const TTL_MS = 10_000

const cache = new Map<string, { value: ArtifactFiles; at: number }>()
const inflight = new Map<string, Promise<ArtifactFiles | null>>()

function keyOf(query: ArtifactFilesQuery) {
  return JSON.stringify([query.url, query.directory, query.scope ?? "session", query.sessionId ?? ""])
}

/** 文件新增/编辑/删除后调用：丢弃所有缓存，下次 ensure 重新拉取。 */
export function invalidateArtifactFiles() {
  cache.clear()
}

export async function ensureArtifactFiles(
  query: ArtifactFilesQuery,
  options?: { force?: boolean },
): Promise<ArtifactFiles | null> {
  if (!query.sessionId && !query.scope) return null
  const key = keyOf(query)

  if (!options?.force) {
    const hit = cache.get(key)
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value
    const pending = inflight.get(key)
    if (pending) return pending
  }

  const request = (async (): Promise<ArtifactFiles | null> => {
    try {
      if (query.scope) {
        // 代码工作区：单一项目文件树，只拉 generated（uploaded 恒为空，附件/资产也落项目根）
        const gen = await fetchArtifactList(query.url, query.directory, "", "generated", undefined, true, query.scope)
        return { generated: gen.files.filter((f) => !f.isFolder), uploaded: [], truncated: gen.truncated === true }
      }
      const [gen, upl] = await Promise.all([
        fetchArtifactList(query.url, query.directory, query.sessionId ?? "", "generated", undefined, true),
        fetchArtifactList(query.url, query.directory, query.sessionId ?? "", "uploaded", undefined, true),
      ])
      return {
        generated: gen.files.filter((f) => !f.isFolder),
        uploaded: upl.files.filter((f) => !f.isFolder),
        truncated: gen.truncated === true || upl.truncated === true,
      }
    } catch {
      // 失败不缓存：下次 ensure 会重试
      return null
    }
  })()

  inflight.set(key, request)
  const value = await request
  // 只清理自己登记的 Promise；并发的 joiner 直接复用同一个 request。
  if (inflight.get(key) === request) inflight.delete(key)
  if (value) cache.set(key, { value, at: Date.now() })
  return value
}
