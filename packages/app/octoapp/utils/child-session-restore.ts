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
  /**
   * 「已标记 loaded 且缓存仍有效」的校验
   */
  validate?: (id: string) => boolean
}

const wait = (ms: number) => (ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve())

/** loaded 标记 + validate(若提供)都通过才算「无需再加载」。 */
const isSettled = (options: RestoreChildSessionsOptions, id: string) =>
  options.loaded.has(id) && (!options.validate || options.validate(id))

/**
 * 加载单个子会话：成功后标记 loaded，并发复用同一 Promise，失败/取消清理 in-flight。
 * 之前是「先 add 后 await」，且 in-flight 期间调用方拿到伪成功 true。
 */
async function syncOne(id: string, options: RestoreChildSessionsOptions): Promise<boolean> {
  if (isSettled(options, id)) return true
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
  // loaded 标记须通过 validate(缓存仍有效)才跳过。
  const pending = selected.all.filter((child) => !isSettled(options, child.id))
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
 * What one restore could not deliver (M10-D-5).
 *
 * `ids` are the children the server has but this restore failed to sync — they
 * exist, so they must never be reported as deleted. `restoreFailed` is the
 * whole query throwing: nothing is known about any child, which is also not
 * "there are none".
 */
export type ChildRestoreStatus = { ids: string[]; restoreFailed: boolean }

/**
 * The operator-facing half of a restore: what failed, and a manual retry.
 *
 * `failed` used to be consumed only to keep the cached ids, so a child session
 * that existed but never loaded was invisible and could only be recovered by
 * reloading the page. Repeated clicks on the retry entry share one restore.
 */
export function createChildRestoreFailures(options: {
  restore: (sessionID: string) => Promise<RestorableChildren | null>
  onChange: (sessionID: string, status: ChildRestoreStatus) => void
}) {
  const inflight = new Map<string, Promise<ChildRestoreStatus>>()

  /** Record the answer of a restore the caller already ran. */
  const record = (sessionID: string, restored: RestorableChildren | null): ChildRestoreStatus => {
    // `null` means the session is no longer current: there is nothing to say.
    const status: ChildRestoreStatus = { ids: restored ? [...restored.failed].sort() : [], restoreFailed: false }
    options.onChange(sessionID, status)
    return status
  }

  /** Record a restore the caller ran that threw: nothing is known about any child. */
  const failed = (sessionID: string): ChildRestoreStatus => {
    const status: ChildRestoreStatus = { ids: [], restoreFailed: true }
    options.onChange(sessionID, status)
    return status
  }

  const single = (sessionID: string) => {
    const pending = inflight.get(sessionID)
    if (pending) return pending
    const promise = (async (): Promise<ChildRestoreStatus> => {
      try {
        return record(sessionID, await options.restore(sessionID))
      } catch {
        return failed(sessionID)
      }
    })().finally(() => {
      if (inflight.get(sessionID) === promise) inflight.delete(sessionID)
    })
    inflight.set(sessionID, promise)
    return promise
  }

  return { record, failed, report: single, retry: single }
}
