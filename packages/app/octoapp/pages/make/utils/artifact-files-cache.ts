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
 *
 * 竞态保护：invalidateArtifactFiles() 会递增代次（generation）。请求返回时若代次已变，
 * 旧结果不回写缓存；调用方用 artifactFilesGeneration() 自行比对后再写入 UI 状态。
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
const MAX_ENTRIES = 10

const cache = new Map<string, { value: ArtifactFiles; at: number }>()
// in-flight 项绑定发起时的代次：新代次的调用方不得复用旧代次的在途请求。
const inflight = new Map<string, { generation: number; promise: Promise<ArtifactFiles | null> }>()
let generation = 0

/** 当前失效代次：调用方在发起请求前后比对，避免把失效前的旧列表写进 UI 状态。 */
export function artifactFilesGeneration() {
  return generation
}

function keyOf(query: ArtifactFilesQuery) {
  return JSON.stringify([query.url, query.directory, query.scope ?? "session", query.sessionId ?? ""])
}

/** 文件新增/编辑/删除后调用：丢弃所有缓存并递增代次，下次 ensure 重新拉取。 */
export function invalidateArtifactFiles() {
  generation++
  cache.clear()
}

export async function ensureArtifactFiles(
  query: ArtifactFilesQuery,
  options?: { force?: boolean },
): Promise<ArtifactFiles | null> {
  if (!query.sessionId && !query.scope) return null
  const key = keyOf(query)
  const startedGeneration = generation

  if (!options?.force) {
    const hit = cache.get(key)
    if (hit && Date.now() - hit.at < TTL_MS) {
      // Map 保持插入顺序：删除后重新 set 即为「最近使用」
      cache.delete(key)
      cache.set(key, hit)
      return hit.value
    }
    if (hit) cache.delete(key)
    const pending = inflight.get(key)
    if (pending && pending.generation === startedGeneration) return pending.promise
  }

  const request = (async (): Promise<ArtifactFiles | null> => {
    try {
      // 并发去重由本模块按代次负责；这里必须跳过 fetchArtifactList 自身的 in-flight 去重，
      // 否则失效后重拉会 join 到失效前发出的旧请求，拿到旧列表。
      const listOptions = { bypassInflight: true }
      if (query.scope) {
        // 代码工作区：单一项目文件树，只拉 generated（uploaded 恒为空，附件/资产也落项目根）
        const gen = await fetchArtifactList(
          query.url,
          query.directory,
          "",
          "generated",
          undefined,
          true,
          query.scope,
          listOptions,
        )
        return { generated: gen.files.filter((f) => !f.isFolder), uploaded: [], truncated: gen.truncated === true }
      }
      const [gen, upl] = await Promise.all([
        fetchArtifactList(
          query.url,
          query.directory,
          query.sessionId ?? "",
          "generated",
          undefined,
          true,
          undefined,
          listOptions,
        ),
        fetchArtifactList(
          query.url,
          query.directory,
          query.sessionId ?? "",
          "uploaded",
          undefined,
          true,
          undefined,
          listOptions,
        ),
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

  inflight.set(key, { generation: startedGeneration, promise: request })
  const value = await request
  // 只清理自己登记的 Promise；并发的 joiner 直接复用同一个 request。
  if (inflight.get(key)?.promise === request) inflight.delete(key)

  // 拉取期间发生了失效：旧列表不回写缓存（调用方也应据此放弃写 UI 状态）
  if (value && startedGeneration === generation) {
    cache.set(key, { value, at: Date.now() })
    while (cache.size > MAX_ENTRIES) {
      const oldest = cache.keys().next().value
      if (!oldest) break
      cache.delete(oldest)
    }
  }
  return value
}
