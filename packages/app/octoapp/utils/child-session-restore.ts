export const VISIBLE_CHILD_AGENTS = new Set([
  "octo_make_plan",
  "ict_pattern",
  "octo_design",
  "octo_code",
  "plan",
])

export type RestorableChildSession = {
  id: string
  parentID?: string
  agent?: string
  time?: { updated?: number; archived?: number }
}

export type RestorableChildren = {
  all: RestorableChildSession[]
  plan?: RestorableChildSession
  pattern?: RestorableChildSession
  /**
   * 服务端**存在**但本次同步失败的子会话。
   * 调用方必须把它与「子会话不存在」区分开：同步失败时保留已有 ID 与缓存并允许重试，
   * 否则一次瞬时失败会被当成会话已删除而清空缓存。
   */
  failed: Set<string>
}

export type ChildRestoreDecision =
  | { action: "keep" }
  | { action: "activate"; id: string }
  | { action: "ended"; id?: string }
  | { action: "clear" }

export function decideCachedChildRestore(input: {
  cachedID: string | null
  activeID: string | null
  latest?: { id: string }
  ended: boolean
  /** 服务端存在该子会话但本次同步失败：不是「不存在」，必须保留缓存等待重试。 */
  syncFailed?: boolean
}): ChildRestoreDecision {
  const { cachedID, activeID, latest, ended, syncFailed } = input
  // 当前活跃的是用户新建/已切换的另一条子会话，不要用缓存校验结果覆盖它。
  if (activeID && activeID !== cachedID) return { action: "keep" }
  // 同步失败 ≠ 子会话不存在：保留已有缓存与 ID，等下一次恢复重试。
  if (syncFailed) return { action: "keep" }
  if (latest) {
    if (cachedID === latest.id) return { action: "keep" }
    return ended ? { action: "ended", id: latest.id } : { action: "activate", id: latest.id }
  }
  return cachedID ? { action: "clear" } : { action: "keep" }
}

type ChildrenResponse = { data?: RestorableChildSession[] } | RestorableChildSession[]

export function selectRestorableChildren(
  sessionID: string,
  children: readonly RestorableChildSession[] | undefined,
): RestorableChildren {
  const all = (children ?? [])
    .filter(
      (child) =>
        !!child?.id &&
        child.parentID === sessionID &&
        !child.time?.archived &&
        !!child.agent &&
        VISIBLE_CHILD_AGENTS.has(child.agent),
    )
    // session.children 已按 time_updated desc 返回；这里再兜底排序，保证多种来源下
    // 都能恢复最近更新的 Plan/Pattern 子会话。
    .sort((a, b) => (b.time?.updated ?? 0) - (a.time?.updated ?? 0))
  return {
    all,
    plan: all.find((child) => child.agent === "octo_make_plan"),
    pattern: all.find((child) => child.agent === "ict_pattern"),
    // 纯选择阶段不做同步，不存在「存在但同步失败」。
    failed: new Set<string>(),
  }
}

export type RestoreChildSessionsOptions = {
  sessionID: string
  fetchChildren: (sessionID: string) => Promise<ChildrenResponse | undefined>
  syncSession: (sessionID: string) => Promise<unknown>
  isCurrent: () => boolean
  /** 已**成功**加载的子会话。必须加载成功后才标记，失败/取消不得留下标记。 */
  loaded: Set<string>
  /** 同一子会话并发加载共享的 in-flight 表；失败/取消后必须清理以允许重试。 */
  inflight?: Map<string, Promise<unknown>>
  onDiscovered?: (child: RestorableChildSession) => void
  concurrency?: number
  retries?: number
  retryDelayMs?: number
}

const wait = (ms: number) => (ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve())

/**
 * 加载单个子会话：成功后标记 loaded，并发复用同一 Promise，失败/取消清理 in-flight。
 * 之前是「先 add 后 await」，且 in-flight 期间调用方拿到伪成功 true。
 */
async function syncOne(id: string, options: RestoreChildSessionsOptions): Promise<boolean> {
  if (options.loaded.has(id)) return true
  const existing = options.inflight?.get(id)
  if (existing) {
    try {
      await existing
      return options.loaded.has(id)
    } catch {
      return false
    }
  }
  const task = options.syncSession(id)
  options.inflight?.set(id, task)
  try {
    await task
    if (!options.isCurrent()) {
      options.loaded.delete(id)
      return false
    }
    options.loaded.add(id)
    return true
  } catch {
    options.loaded.delete(id)
    return false
  } finally {
    if (options.inflight?.get(id) === task) options.inflight.delete(id)
  }
}

async function syncChildren(pending: RestorableChildSession[], options: RestoreChildSessionsOptions) {
  const failed = new Set<string>()
  if (pending.length === 0) return failed
  let cursor = 0
  const worker = async () => {
    while (cursor < pending.length) {
      // Session 已切换：停止领取新任务，未开始的子会话不会被标记 loaded。
      if (!options.isCurrent()) return
      const child = pending[cursor++]
      const ok = await syncOne(child.id, options)
      if (!ok) {
        failed.add(child.id)
        continue
      }
      options.onDiscovered?.(child)
    }
  }
  const count = Math.max(1, Math.min(options.concurrency ?? 3, pending.length))
  await Promise.all(Array.from({ length: count }, worker))
  return failed
}

async function fetchWithRetry(options: RestoreChildSessionsOptions) {
  const retries = options.retries ?? 2
  let attempt = 0
  while (true) {
    if (!options.isCurrent()) return null
    try {
      return await options.fetchChildren(options.sessionID)
    } catch (error) {
      if (attempt >= retries) throw error
      attempt++
      await wait((options.retryDelayMs ?? 300) * attempt)
    }
  }
}

export async function restoreChildSessions(
  options: RestoreChildSessionsOptions,
): Promise<RestorableChildren | null> {
  if (!options.isCurrent()) return null
  const response = await fetchWithRetry(options)
  if (!response || !options.isCurrent()) return null
  const children = Array.isArray(response) ? response : response.data
  const selected = selectRestorableChildren(options.sessionID, children)
  // 不再提前标记 loaded：只有真正加载成功才标记，避免失败后被永久跳过。
  const pending = selected.all.filter((child) => !options.loaded.has(child.id))
  const failed = await syncChildren(pending, options)
  if (!options.isCurrent()) return null
  return {
    all: selected.all,
    // 存在即返回：同步失败通过 failed 表达，不能用 undefined 冒充「不存在」。
    plan: selected.plan,
    pattern: selected.pattern,
    failed,
  }
}

export function createChildSessionRestorer() {
  const inflight = new Map<string, Promise<RestorableChildren | null>>()
  return (key: string, options: RestoreChildSessionsOptions) => {
    const pending = inflight.get(key)
    if (pending) return pending
    const promise = restoreChildSessions(options).finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key)
    })
    inflight.set(key, promise)
    return promise
  }
}

/**
 * session.children 响应的短 TTL 缓存：只缓存 HTTP 结果，不缓存同步结果。
 *
 * 背景：restorer 本身只有 in-flight 去重，A→B→A 会重新请求 children。
 * 这里缓存 children 列表（TTL 很短），命中时仍会走 selectRestorableChildren + 未加载子会话的同步，
 * 因此不会把「新建的子会话」永久漏掉；新建/复用子会话的路径应调用 invalidate() 立即失效。
 */
export function createChildrenResponseCache(ttlMs = 5_000, maxEntries = 20) {
  const cache = new Map<string, { data: RestorableChildSession[]; at: number }>()

  const purgeExpired = () => {
    const now = Date.now()
    for (const [key, hit] of [...cache.entries()]) {
      if (now - hit.at >= ttlMs) cache.delete(key)
    }
  }

  return {
    get(key: string) {
      const hit = cache.get(key)
      if (!hit) return undefined
      if (Date.now() - hit.at >= ttlMs) {
        cache.delete(key)
        return undefined
      }
      // Map 保持插入顺序：删除后重新 set 即为「最近使用」
      cache.delete(key)
      cache.set(key, hit)
      return hit.data
    },
    set(key: string, data: RestorableChildSession[]) {
      // 写入前清理过期项，避免长期运行后旧 key 永久驻留
      purgeExpired()
      cache.delete(key)
      cache.set(key, { data, at: Date.now() })
      while (cache.size > maxEntries) {
        const oldest = cache.keys().next().value
        if (!oldest) break
        cache.delete(oldest)
      }
    },
    invalidate(key?: string) {
      if (key) cache.delete(key)
      else cache.clear()
    },
    size() {
      return cache.size
    },
  }
}
