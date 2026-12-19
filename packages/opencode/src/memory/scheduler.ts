import { Effect } from "effect"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "memory.scheduler" })

// 进程级后台提取调度(M03)。
// 旧实现:每个目录实例各自 new Limit(3)(worker.ts start() 闭包内),
// 多目录并发线性叠加;等待队列无上限;且 acquire 走 Effect.promise,
// fiber 在排队期间被中断(目录销毁/实例销毁)时槽位泄漏。
// 本模块提供进程级、队列有界、可取消的信号量:
// - 全局并发上限(默认 2),跨目录共享,避免与主对话争用事件循环/磁盘/SQLite/模型容量
// - 等待队列有界(默认 128):满时返回 undefined,由调用方推迟(不静默丢弃,下次 idle 重试)
// - 排队可取消:中断时从队列移除;若已授予则归还槽位,杜绝 waiter 与槽位泄漏

const DEFAULT_MAX_CONCURRENT = 2
const DEFAULT_MAX_WAITERS = 128

type Release = () => void

type Waiter = {
  granted: boolean
  settled: boolean
  resume: (value: Release | undefined) => void
}

class Semaphore {
  #active = 0
  #waiters: Waiter[] = []

  constructor(
    private max: number,
    private maxWaiters: number,
  ) {}

  stats() {
    return { active: this.#active, pending: this.#waiters.length }
  }

  configure(input: { max?: number; maxWaiters?: number }) {
    if (input.max !== undefined) this.max = Math.max(1, input.max)
    if (input.maxWaiters !== undefined) this.maxWaiters = Math.max(0, input.maxWaiters)
  }

  #release() {
    const next = this.#waiters.shift()
    if (!next) {
      this.#active--
      return
    }
    // 槽位直接移交给下一个等待者(不经过 active--/active++,避免中途取消造成计数漂移)
    next.granted = true
    next.settled = true
    next.resume(this.#releaseOnce())
  }

  #releaseOnce(): Release {
    let released = false
    return () => {
      if (released) return
      released = true
      this.#release()
    }
  }

  // 立即可用的槽位;无则 undefined
  #tryAcquire(): Release | undefined {
    if (this.#active >= this.max) return undefined
    this.#active++
    return this.#releaseOnce()
  }

  // 队列已满:本次推迟(不排队、不丢弃任务,调用方保留待处理标记)
  #defer(): boolean {
    return this.#waiters.length >= this.maxWaiters
  }

  acquire(): Effect.Effect<Release | undefined> {
    return Effect.callback<Release | undefined>((resume) => {
      const immediate = this.#tryAcquire()
      if (immediate) {
        resume(Effect.succeed(immediate))
        return
      }
      if (this.#defer()) {
        resume(Effect.succeed(undefined))
        return
      }
      const waiter: Waiter = {
        granted: false,
        settled: false,
        resume: (value) => resume(Effect.succeed(value)),
      }
      this.#waiters.push(waiter)
      // 中断清理:仍在队列中则移除;已授予但未恢复则归还槽位
      return Effect.sync(() => {
        if (waiter.settled) return
        const index = this.#waiters.indexOf(waiter)
        if (index === -1) return
        this.#waiters.splice(index, 1)
      })
    })
  }
}

const semaphore = new Semaphore(DEFAULT_MAX_CONCURRENT, DEFAULT_MAX_WAITERS)

/** 获取一个提取槽位;返回 undefined 表示队列已满,本次应推迟(保留待处理标记,下次 idle 重试) */
export function acquire(): Effect.Effect<Release | undefined> {
  return semaphore.acquire()
}

export function stats() {
  return semaphore.stats()
}

/** 测试/配置钩子:调整并发与队列上限 */
export function configure(input: { max?: number; maxWaiters?: number }) {
  semaphore.configure(input)
}

export function deferLog(input: { sessionID: string; reason: string }) {
  log.warn("memory extraction deferred", { ...input, ...semaphore.stats() })
}

export * as MemoryScheduler from "./scheduler"
