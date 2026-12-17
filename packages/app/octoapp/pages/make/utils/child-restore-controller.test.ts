import { describe, expect, test } from "bun:test"
import { createChildRestoreController } from "./child-restore-controller"

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** 可手动放行的 sleep，用于模拟「等待期间状态变化」 */
function createGate() {
  let release!: () => void
  let wait!: Promise<void>
  const arm = () => {
    wait = new Promise<void>((resolve) => {
      release = resolve
    })
  }
  arm()
  return {
    sleep: () => wait,
    release: () => {
      release()
      arm()
    },
  }
}

describe("createChildRestoreController", () => {
  test("主会话已就绪时立即恢复并清除 pending", async () => {
    const restored: string[] = []
    const controller = createChildRestoreController({
      isMainReady: () => true,
      restore: async (sid) => {
        restored.push(sid)
        return true
      },
      sleep: async () => {},
    })

    controller.request("ses_a")
    await tick()

    expect(restored).toEqual(["ses_a"])
    expect(controller.isPending()).toBe(false)
  })

  test("主会话未就绪：退避重试，放弃后 pending 保留", async () => {
    let ready = false
    const giveUps: Array<{ reason: string; cycle: number }> = []
    const controller = createChildRestoreController({
      isMainReady: () => ready,
      restore: async () => true,
      maxAttempts: 2,
      retryDelayMs: 1,
      sleep: async () => {},
      onGiveUp: (reason, _sid, cycle) => giveUps.push({ reason, cycle }),
    })

    controller.request("ses_a")
    await tick()
    await tick()

    expect(giveUps).toEqual([{ reason: "main-not-ready", cycle: 1 }])
    expect(controller.isPending()).toBe(true)
  })

  test("最后一次等待期间主会话就绪：notifyReady 后仍会恢复（不丢事件）", async () => {
    let ready = false
    const gate = createGate()
    const restored: string[] = []
    const controller = createChildRestoreController({
      isMainReady: () => ready,
      restore: async (sid) => {
        restored.push(sid)
        return true
      },
      maxAttempts: 1,
      retryDelayMs: 1,
      sleep: gate.sleep,
    })

    controller.request("ses_a")
    await tick()
    // 此时 pump 正卡在最后一次退避等待里
    expect(restored).toEqual([])

    // 主会话在等待期间就绪，并触发 notifyReady（运行中 → 记 rerun）
    ready = true
    controller.notifyReady()
    gate.release()
    await tick()
    await tick()

    expect(restored).toEqual(["ses_a"])
    expect(controller.isPending()).toBe(false)
  })

  test("children 恢复失败：有限轮重跑，超过 maxCycles 后停止并保留 pending", async () => {
    let attempts = 0
    const giveUps: Array<{ reason: string; cycle: number }> = []
    const controller = createChildRestoreController({
      isMainReady: () => true,
      restore: async () => {
        attempts++
        return false
      },
      maxAttempts: 1,
      retryDelayMs: 1,
      maxCycles: 2,
      sleep: async () => {},
      onGiveUp: (reason, _sid, cycle) => giveUps.push({ reason, cycle }),
    })

    controller.request("ses_a")
    await tick()
    await tick()
    await tick()

    expect(attempts).toBe(2)
    expect(giveUps.map((g) => g.reason)).toEqual(["restore-failed", "restore-failed"])
    expect(controller.isPending()).toBe(true)

    // 放弃后仍可通过 notifyReady / 新 request 再次尝试
    controller.notifyReady()
    await tick()
    await tick()
    expect(attempts).toBe(3)
  })

  test("会话切换：reset 丢弃旧 pending，新 request 只恢复新会话", async () => {
    const restored: string[] = []
    const controller = createChildRestoreController({
      isMainReady: () => true,
      restore: async (sid) => {
        restored.push(sid)
        return true
      },
      sleep: async () => {},
    })

    controller.request("ses_a")
    await tick()
    controller.reset()
    expect(controller.isPending()).toBe(false)

    controller.request("ses_b")
    await tick()
    expect(restored).toEqual(["ses_a", "ses_b"])
  })

  test("单飞：恢复进行中再次 request 不会并发执行两次", async () => {
    let running = 0
    let maxConcurrent = 0
    const gate = createGate()
    const controller = createChildRestoreController({
      isMainReady: () => true,
      restore: async () => {
        running++
        maxConcurrent = Math.max(maxConcurrent, running)
        await gate.sleep()
        running--
        return true
      },
      sleep: async () => {},
    })

    controller.request("ses_a")
    await tick()
    controller.notifyReady()
    controller.request("ses_a")
    await tick()

    expect(maxConcurrent).toBe(1)
    gate.release()
    await tick()
    await tick()
  })
})
