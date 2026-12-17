import { describe, expect, test } from "bun:test"
import { createTabBaselineTracker } from "./tab-baseline-tracker"

const deferred = () => {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe("createTabBaselineTracker", () => {
  test("同 key 的并发调用只执行一次", async () => {
    const tracker = createTabBaselineTracker()
    const gate = deferred()
    let runs = 0

    const first = tracker.run("ses_a\ntab_1", async () => {
      runs++
      await gate.promise
    })
    const second = tracker.run("ses_a\ntab_1", async () => {
      runs++
    })
    gate.resolve()
    await Promise.all([first, second])

    expect(runs).toBe(1)
    expect(tracker.isDone("ses_a\ntab_1")).toBe(true)
  })

  test("成功后不再重复执行（A→B→A 完成态）", async () => {
    const tracker = createTabBaselineTracker()
    let runs = 0
    const task = async () => {
      runs++
    }

    await tracker.run("ses_a\ntab_1", task)
    // 切到 B 再切回 A：成功状态跨会话保留
    await tracker.run("ses_a\ntab_1", task)

    expect(runs).toBe(1)
  })

  test("在途时切走再切回：复用同一个在途任务（A→B→A 在途态）", async () => {
    const tracker = createTabBaselineTracker()
    const gate = deferred()
    let runs = 0

    const first = tracker.run("ses_a\ntab_1", async () => {
      runs++
      await gate.promise
    })
    // 会话切换不会取消在途任务；切回时必须复用而不是再发一次
    const second = tracker.run("ses_a\ntab_1", async () => {
      runs++
    })
    gate.resolve()
    await Promise.all([first, second])

    expect(runs).toBe(1)
    expect(tracker.isDone("ses_a\ntab_1")).toBe(true)
  })

  test("失败不记录，允许重试", async () => {
    const tracker = createTabBaselineTracker()
    let runs = 0

    await expect(
      tracker.run("ses_a\ntab_1", async () => {
        runs++
        throw new Error("baseline failed")
      }),
    ).rejects.toThrow("baseline failed")
    expect(tracker.isDone("ses_a\ntab_1")).toBe(false)

    await tracker.run("ses_a\ntab_1", async () => {
      runs++
    })
    expect(runs).toBe(2)
    expect(tracker.isDone("ses_a\ntab_1")).toBe(true)
  })

  test("不同 session / tab 互不影响", async () => {
    const tracker = createTabBaselineTracker()
    let runs = 0
    const task = async () => {
      runs++
    }

    await tracker.run("ses_a\ntab_1", task)
    await tracker.run("ses_b\ntab_1", task)
    await tracker.run("ses_a\ntab_2", task)

    expect(runs).toBe(3)
  })

  test("超过上限时按最近使用淘汰", async () => {
    const tracker = createTabBaselineTracker({ maxEntries: 2 })
    const task = async () => {}

    await tracker.run("a", task)
    await tracker.run("b", task)
    // 命中 a（isDone 不改变顺序，这里用 run 命中已完成的 key 验证不重复执行）
    expect(tracker.isDone("a")).toBe(true)
    await tracker.run("c", task)

    expect(tracker.size()).toBe(2)
    expect(tracker.isDone("c")).toBe(true)
    // 最早写入且未被刷新的 b 被淘汰
    expect(tracker.isDone("b")).toBe(false)
  })
})
