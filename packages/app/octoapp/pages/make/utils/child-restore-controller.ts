/**
 * 子会话恢复（children 查询 + Plan/Pattern 状态恢复）的状态机。
 *
 * 背景：恢复必须让路主会话首屏（主会话消息未就绪时不抢占），但「让路」不能变成「永久遗漏」：
 * - 早期实现用「放弃标记 + 只监听 false→true 跳变」，主会话若在最后一次等待期间就绪，
 *   会错过唯一一次恢复事件；
 * - children API 失败与「主会话未就绪」是两种不同失败，需要区分并保留可恢复状态。
 *
 * 这里改为**状态驱动**：
 * - `request(sid)` 记录待恢复会话并启动 pump；
 * - pump 每次尝试都重新读取 `isMainReady()`（不依赖一次性跳变），未就绪/失败按退避重试；
 * - 尝试耗尽后保留 pending 并回调 `onGiveUp(reason)`，之后 `notifyReady()`（主会话就绪）
 *   或新的 `request()` 会开启新一轮；`maxCycles` 防止无限循环；
 * - 单飞：`running` 锁保证同一时间只有一个 pump；运行中收到的 request / notifyReady 会置 `rerun`，
 *   pump 结束后自动补跑，因此「最后一次等待期间就绪」不会丢事件；
 * - `reset()` 用于会话切换：丢弃旧会话的 pending。
 */

export type ChildRestoreGiveUpReason = "main-not-ready" | "restore-failed"

export type ChildRestoreControllerOptions = {
  /** 主会话是否已就绪（响应式读取；每次尝试都会重新读取） */
  isMainReady: () => boolean
  /** 执行一次 children 恢复；返回 true 表示成功 */
  restore: (sid: string) => Promise<boolean>
  /** 可选的就绪附加探测（如等待绘制帧 + 空闲）；返回 false 视为本轮未就绪 */
  probeReady?: () => Promise<boolean>
  /** 单轮最大尝试次数（默认 5）与退避间隔（默认 1000ms） */
  maxAttempts?: number
  retryDelayMs?: number
  /** pending 保留期间最多自动重跑多少轮（默认 3），防止无限循环 */
  maxCycles?: number
  onGiveUp?: (reason: ChildRestoreGiveUpReason, sid: string, cycle: number) => void
  onRestored?: (sid: string) => void
  sleep?: (ms: number) => Promise<void>
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export function createChildRestoreController(options: ChildRestoreControllerOptions) {
  const maxAttempts = options.maxAttempts ?? 5
  const retryDelayMs = options.retryDelayMs ?? 1000
  const maxCycles = options.maxCycles ?? 3
  const sleep = options.sleep ?? defaultSleep

  let pendingSid: string | undefined
  let cycles = 0
  let running = false
  let rerun = false

  function reset() {
    pendingSid = undefined
    cycles = 0
    rerun = false
  }

  async function pump() {
    if (running) {
      // 运行中又有新请求/就绪通知：结束后补跑一次，避免丢事件
      rerun = true
      return
    }
    running = true
    try {
      while (pendingSid) {
        const sid = pendingSid
        let ok = false
        let reason: ChildRestoreGiveUpReason = "main-not-ready"
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          if (pendingSid !== sid) break
          // 每次尝试都重新读取就绪状态（状态驱动，而不是依赖一次性跳变）
          if (!options.isMainReady()) {
            reason = "main-not-ready"
            await sleep(retryDelayMs)
            continue
          }
          if (options.probeReady && !(await options.probeReady())) {
            reason = "main-not-ready"
            await sleep(retryDelayMs)
            continue
          }
          reason = "restore-failed"
          try {
            ok = await options.restore(sid)
          } catch {
            ok = false
          }
          if (ok || pendingSid !== sid) break
          await sleep(retryDelayMs)
        }

        if (pendingSid !== sid) continue // 会话已切换/被新请求取代：进入下一轮
        if (ok) {
          pendingSid = undefined
          cycles = 0
          options.onRestored?.(sid)
          continue
        }

        cycles++
        options.onGiveUp?.(reason, sid, cycles)
        // 主会话此刻已就绪但恢复仍失败：允许有限轮自动重跑；否则等待 notifyReady / 新 request
        if (cycles >= maxCycles || !options.isMainReady()) return
      }
    } finally {
      running = false
      if (rerun) {
        rerun = false
        void pump()
      }
    }
  }

  function request(sid: string) {
    if (!sid) return
    // 显式请求代表新一轮意图：重置轮次计数
    cycles = 0
    pendingSid = sid
    void pump()
  }

  /** 主会话就绪时调用：pending 仍在则（重新）启动 pump。 */
  function notifyReady() {
    if (!pendingSid) return
    void pump()
  }

  return { request, notifyReady, reset, isPending: () => pendingSid !== undefined }
}
