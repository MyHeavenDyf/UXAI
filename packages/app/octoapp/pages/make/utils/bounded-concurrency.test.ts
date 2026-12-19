import { describe, expect, test } from "bun:test"
import { runWithConcurrency, type ConcurrencyToken } from "./bounded-concurrency"

describe("runWithConcurrency", () => {
  test("限制并发数并执行完全部任务", async () => {
    const items = Array.from({ length: 10 }, (_, i) => i)
    const token: ConcurrencyToken = { cancelled: false }
    let active = 0
    let maxActive = 0
    const seen: number[] = []

    await runWithConcurrency(
      items,
      3,
      async (item) => {
        active++
        maxActive = Math.max(maxActive, active)
        await new Promise((resolve) => setTimeout(resolve, 2))
        seen.push(item)
        active--
      },
      token,
    )

    expect(maxActive).toBeLessThanOrEqual(3)
    expect([...seen].sort((a, b) => a - b)).toEqual(items)
  })

  test("取消后不再领取新任务", async () => {
    const items = [1, 2, 3, 4, 5]
    const token: ConcurrencyToken = { cancelled: false }
    const seen: number[] = []
    let lifted = false

    await runWithConcurrency(
      items,
      1,
      async (item) => {
        seen.push(item)
        token.cancelled = true
        lifted = true
      },
      token,
    )

    expect(lifted).toBe(true)
    expect(seen).toEqual([1])
  })

  test("shouldContinue 返回 false 后停止领取任务", async () => {
    const items = [1, 2, 3, 4]
    const token: ConcurrencyToken = { cancelled: false }
    const seen: number[] = []
    let allowed = true

    await runWithConcurrency(
      items,
      1,
      async (item) => {
        seen.push(item)
        allowed = false
      },
      token,
      () => allowed,
    )

    expect(seen).toEqual([1])
  })
})
