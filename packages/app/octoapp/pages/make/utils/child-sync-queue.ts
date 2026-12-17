/**
 * 子会话消息同步队列：统一排队到「主会话首屏就绪」之后，并保证跨会话切换不丢任务。
 *
 * 背景：会话切换时 plan/pattern 的 scan / restore / ended 路径会直接同步子会话消息，
 * 与主会话首屏竞争；统一入队后由调用方提供「就绪探测」（主会话消息就绪 + 绘制帧 + 空闲）。
 *
 * 关键约束：
 * - drain 状态按 token（会话代次）隔离：旧会话的 drain 不会阻塞新会话的队列；
 * - 同一 token 只保留一个就绪探测 waiter，避免重复轮询；
 * - 未就绪不无条件继续：探测失败按退避重试，超过上限则本轮放弃——任务**保留在队列**，
 *   之后可通过 resume()（主会话真正就绪时）或同 id 再次 enqueue 重新调度；
 * - 单个子会话同步失败按有限次数退避重试，仍失败则记录并丢弃（可被后续 enqueue/resume 重新入队）；
 * - 会话切换 reset() 清空队列并作废所有在途 waiter / drain。
 */

export type ChildSyncTask = { id: string; source: string; priority: number }

export type ChildSyncQueueOptions = {
  /** 执行单个子会话同步；返回 true 表示成功，false 表示可重试的失败 */
  sync: (id: string, source: string) => Promise<boolean>
  /** 该子会话是否已成功加载（已加载则不再入队） */
  isLoaded: (id: string) => boolean
  /** 单次就绪探测：返回 false 表示主会话首屏尚未就绪 */
  probeReady: () => Promise<boolean>
  /** 未就绪时的最大重试次数（默认 5）与退避间隔（默认 1000ms） */
  maxAttempts?: number
  retryDelayMs?: number
  /** 单个任务同步失败的最大重试次数（默认 2）与退避间隔（默认 500ms） */
  maxSyncRetries?: number
  syncRetryDelayMs?: number
  onNotReady?: (attempt: number) => void
  onGiveUp?: () => void
  onSyncFailed?: (id: string, source: string, attempt: number, final: boolean) => void
  sleep?: (ms: number) => Promise<void>
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export function createChildSyncQueue(options: ChildSyncQueueOptions) {
  const maxAttempts = options.maxAttempts ?? 5
  const retryDelayMs = options.retryDelayMs ?? 1000
  const maxSyncRetries = options.maxSyncRetries ?? 2
  const syncRetryDelayMs = options.syncRetryDelayMs ?? 500
  const sleep = options.sleep ?? defaultSleep

  const queue: ChildSyncTask[] = []
  // 每个 token（会话代次）独立记录 drain 状态：旧会话的 drain 不会挡住新会话
  const draining = new Set<number>()
  // 同一 token 只保留一个就绪探测 waiter
  let waitingToken: number | undefined
  let token = 0

  /** 会话切换：清空队列并作废所有在途 waiter / drain。 */
  function reset() {
    token++
    queue.length = 0
    waitingToken = undefined
  }

  async function waitReady(current: number) {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (current !== token) return false
      if (await options.probeReady()) return current === token
      if (current !== token) return false
      options.onNotReady?.(attempt)
      if (attempt === maxAttempts - 1) break
      await sleep(retryDelayMs)
    }
    if (current !== token) return false
    options.onGiveUp?.()
    return false
  }

  /** 启动就绪探测 + drain；同一 token 已有 waiter 时不重复启动。 */
  function schedule(current: number) {
    if (waitingToken === current) return
    waitingToken = current
    void (async () => {
      const ready = await waitReady(current)
      if (waitingToken === current) waitingToken = undefined
      if (!ready || current !== token) return
      await drain(current)
    })()
  }

  async function syncWithRetry(task: ChildSyncTask, current: number) {
    for (let attempt = 0; attempt <= maxSyncRetries; attempt++) {
      if (current !== token) return
      let ok = false
      try {
        ok = await options.sync(task.id, task.source)
      } catch {
        ok = false
      }
      if (ok || current !== token) return
      const final = attempt === maxSyncRetries
      options.onSyncFailed?.(task.id, task.source, attempt, final)
      if (final) return
      await sleep(syncRetryDelayMs)
    }
  }

  async function drain(current: number) {
    if (draining.has(current)) return
    draining.add(current)
    try {
      while (current === token && queue.length > 0) {
        const task = queue.shift()
        if (!task) continue
        await syncWithRetry(task, current)
      }
    } finally {
      draining.delete(current)
      // 兜底：drain 期间又有任务入队且本轮未被处理时，重新调度
      if (current === token && queue.length > 0) schedule(current)
    }
  }

  function enqueue(id: string, source: string, priority = 1) {
    if (!id) return
    if (options.isLoaded(id)) return
    const existing = queue.find((task) => task.id === id)
    if (existing) {
      existing.priority = Math.max(existing.priority, priority)
      queue.sort((a, b) => b.priority - a.priority)
      // 已存在但没有有效 waiter（例如上一轮放弃）：必须重新调度，否则任务永远不执行
      schedule(token)
      return
    }
    queue.push({ id, source, priority })
    queue.sort((a, b) => b.priority - a.priority)
    schedule(token)
  }

  /** 主会话真正就绪后调用：重新调度仍在队列中的任务。 */
  function resume() {
    if (queue.length === 0) return
    schedule(token)
  }

  return { enqueue, reset, resume, pending: () => queue.length }
}
