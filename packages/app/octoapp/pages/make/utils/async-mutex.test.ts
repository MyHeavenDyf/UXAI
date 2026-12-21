import { describe, expect, test } from "bun:test"
import { createMutex } from "./async-mutex"

describe("createMutex", () => {
  test("并发抢占同一时刻只允许一个持有者，释放后可再次获取", () => {
    const mutex = createMutex()
    const first = mutex.tryAcquire()
    expect(first).not.toBeNull()
    expect(mutex.locked).toBe(true)

    // 模拟并发回退：第二个事务直接被互斥拒绝
    expect(mutex.tryAcquire()).toBeNull()

    first?.()
    expect(mutex.locked).toBe(false)

    const second = mutex.tryAcquire()
    expect(second).not.toBeNull()
    // 重复释放幂等，不会影响下一次持有者
    first?.()
    expect(mutex.locked).toBe(true)
    second?.()
    expect(mutex.locked).toBe(false)
  })


  test("回退事务与普通消息发送共用同一互斥：回退未完成时发送被拒绝，释放后才可发送", async () => {
    const mutex = createMutex()
    const revertLock = mutex.tryAcquire()
    const send = async () => {
      const lock = mutex.tryAcquire()
      if (!lock) return false
      try {
        return true
      } finally {
        lock()
      }
    }
    expect(await send()).toBe(false)
    revertLock?.()
    expect(await send()).toBe(true)
  })

  test("异步竞态：先完成任务前后续任务持续被拒绝", async () => {
    const mutex = createMutex()
    const release = mutex.tryAcquire()
    let secondAcquired = false
    const second = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      const lock = mutex.tryAcquire()
      secondAcquired = lock !== null
      lock?.()
    })()
    await new Promise((resolve) => setTimeout(resolve, 1))
    release?.()
    await second
    expect(secondAcquired).toBe(true)
  })
})
