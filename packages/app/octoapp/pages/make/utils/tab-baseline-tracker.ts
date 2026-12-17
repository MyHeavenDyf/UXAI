/**
 * Tab 历史基线去重器：同一 `sessionID + tabID` 的基线（historyController.onTabOpen）
 * 只成功执行一次；并发触发共享同一个在途任务；失败不记录，允许重试。
 *
 * 背景：onTabOpen 会写 init 版本，重复调用可能产生多余版本。
 * - 成功状态必须跨会话切换保留（A→B→A 不应重复建立），因此不能随会话清空；
 * - 在途任务不能靠清空 Map「假装取消」（清空不会取消已发出的调用），切回时必须复用；
 * - 状态有界：按最近使用淘汰，避免长期运行后无限增长。
 */

export type TabBaselineTracker = {
  isDone: (key: string) => boolean
  /** 执行基线任务；同 key 并发只跑一次，成功后记录，失败可重试 */
  run: (key: string, task: () => Promise<void>) => Promise<void>
  size: () => number
}

export function createTabBaselineTracker(options?: { maxEntries?: number }): TabBaselineTracker {
  const maxEntries = options?.maxEntries ?? 200
  const done = new Map<string, number>()
  const inflight = new Map<string, Promise<void>>()

  const touch = (key: string) => {
    done.delete(key)
    done.set(key, Date.now())
    while (done.size > maxEntries) {
      const oldest = done.keys().next().value
      if (!oldest) break
      done.delete(oldest)
    }
  }

  return {
    isDone: (key) => {
      if (!done.has(key)) return false
      // 命中即刷新最近使用顺序（真正的 LRU，而不是 FIFO）
      touch(key)
      return true
    },
    size: () => done.size,
    run: (key, task) => {
      if (done.has(key)) {
        touch(key)
        return Promise.resolve()
      }
      const pending = inflight.get(key)
      if (pending) return pending
      const promise = (async () => {
        await task()
        // 只有真正成功才记录：失败允许下次激活/恢复重试
        touch(key)
      })()
      inflight.set(key, promise)
      // 用 then(成功, 失败) 清理，避免在 async 体内自引用 promise（同步抛错时会踩 TDZ）
      const cleanup = () => {
        if (inflight.get(key) === promise) inflight.delete(key)
      }
      promise.then(cleanup, cleanup)
      return promise
    },
  }
}
