/**
 * 子会话消息同步队列：统一排队到「主会话首屏就绪」之后，并保证跨会话切换不丢任务。
 *
 * 背景：会话切换时 plan/pattern 的 scan / restore / ended 路径会直接同步子会话消息，
 * 与主会话首屏竞争；统一入队后由调用方提供「就绪探测」（主会话消息就绪 + 绘制帧 + 空闲）。
 *
 * 任务三态：
 * - pending：仍在队列中等待 drain；
 * - in-flight：drain 已取出、正在同步（含有限次退避重试）；
 * - failed：重试耗尽但未达总上限，保留在 failed 表中，**resume() 会重新入队**；
 *   累计尝试次数达到 maxTotalAttempts 后彻底丢弃并记录 onSyncDropped。
 *
 * 关键约束：
 * - drain 状态按 token（会话代次）隔离：旧会话的 drain 不会阻塞新会话的队列；
 * - 同一 token 只保留一个就绪探测 waiter；
 * - 未就绪不无条件继续：探测失败按退避重试，超过上限则本轮放弃——任务**保留在队列**，
 *   之后可通过 resume()（主会话真正就绪时）或同 id 再次 enqueue 重新调度；
 * - 会话切换 reset() 清空队列 / failed 并作废所有在途 waiter / drain。
 */

export type ChildSyncTask = { id: string; source: string; priority: number; attempts: number }

export type ChildSyncQueueOptions = {
  /** 执行单个子会话同步；返回 true 表示成功，false 表示可重试的失败 */
  sync: (id: string, source: string) => Promise<boolean>
  /** 该子会话是否已成功加载（已加载则不再入队 / 不再重试） */
  isLoaded: (id: string) => boolean
  /** 单次就绪探测：返回 false 表示主会话首屏尚未就绪 */
  probeReady: () => Promise<boolean>
  /** 未就绪时的最大重试次数（默认 5）与退避间隔（默认 1000ms） */
  maxAttempts?: number
  retryDelayMs?: number
  /** 单轮同步失败的最大重试次数（默认 2）与退避间隔（默认 500ms） */
  maxSyncRetries?: number
  syncRetryDelayMs?: number
  /** 跨 resume 的累计尝试上限（默认 6），达到后彻底丢弃，避免无限重试 */
  maxTotalAttempts?: number
  onNotReady?: (attempt: number) => void
  onGiveUp?: () => void
  onSyncFailed?: (id: string, source: string, attempt: number, final: boolean) => void
  onSyncDropped?: (id: string, source: string, attempts: number) => void
  sleep?: (ms: number) => Promise<void>
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export function createChildSyncQueue(options: ChildSyncQueueOptions) {
  const maxAttempts = options.maxAttempts ?? 5
  const retryDelayMs = options.retryDelayMs ?? 1000
  const maxSyncRetries = options.maxSyncRetries ?? 2
  const syncRetryDelayMs = options.syncRetryDelayMs ?? 500
  const maxTotalAttempts = options.maxTotalAttempts ?? 6
  const sleep = options.sleep ?? defaultSleep

  const queue: ChildSyncTask[] = []
  const failed = new Map<string, ChildSyncTask>()
  // 每个 token（会话代次）独立记录 drain 状态：旧会话的 drain 不会挡住新会话
  const draining = new Set<number>()
  // 同一 token 只保留一个就绪探测 waiter
  let waitingToken: number | undefined
  let token = 0

  /** 会话切换：清空队列 / failed 并作废所有在途 waiter / drain。 */
  function reset() {
    token++
    queue.length = 0
    failed.clear()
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
      task.attempts++
      if (ok || current !== token) {
        failed.delete(task.id)
        return
      }
      const final = attempt === maxSyncRetries
      options.onSyncFailed?.(task.id, task.source, attempt, final)
      if (!final) {
        await sleep(syncRetryDelayMs)
        continue
      }
      // 本轮重试耗尽：累计未达上限则保留在 failed，等待 resume() / 再次 enqueue
      if (task.attempts >= maxTotalAttempts) {
        failed.delete(task.id)
        options.onSyncDropped?.(task.id, task.source, task.attempts)
        return
      }
      failed.set(task.id, task)
      return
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

  function pushTask(task: ChildSyncTask) {
    queue.push(task)
    queue.sort((a, b) => b.priority - a.priority)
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
    // 之前失败保留的任务：沿用累计 attempts，避免无限重试
    const previous = failed.get(id)
    failed.delete(id)
    pushTask({ id, source, priority, attempts: previous?.attempts ?? 0 })
    schedule(token)
  }

  /**
   * 主会话真正就绪后调用：重新调度仍在队列中的任务，**并把 failed 表中的任务重新入队**
   * （已加载的跳过；累计尝试达上限的已在 syncWithRetry 中丢弃）。
   */
  function resume() {
    for (const task of [...failed.values()]) {
      failed.delete(task.id)
      if (options.isLoaded(task.id)) continue
      if (queue.some((queued) => queued.id === task.id)) continue
      pushTask(task)
    }
    if (queue.length === 0) return
    schedule(token)
  }

  return { enqueue, reset, resume, pending: () => queue.length, failedCount: () => failed.size }
}
