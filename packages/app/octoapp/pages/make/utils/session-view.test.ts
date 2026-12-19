import { describe, expect, test } from "bun:test"
import { createMutex } from "./async-mutex"
import { isSameSessionView, type SessionView } from "./session-view"

describe("isSameSessionView", () => {
  const a: SessionView = { sid: "A", directory: "/dir", generation: 1 }

  test("同会话同目录同 generation 才视为当前视图", () => {
    expect(isSameSessionView(a, { ...a })).toBe(true)
    expect(isSameSessionView(a, { ...a, sid: "B" })).toBe(false)
    expect(isSameSessionView(a, { ...a, directory: "/other" })).toBe(false)
    expect(isSameSessionView(a, { ...a, generation: 2 })).toBe(false)
  })

  test("A→B→A 返回旧会话后旧 generation 仍失效", () => {
    const backToA: SessionView = { sid: "A", directory: "/dir", generation: 3 }
    expect(isSameSessionView(a, backToA)).toBe(false)
  })

  test("回退后重新生成期间切换目录：旧书记上下文失效且互斥释放后新操作可继续", async () => {
    const mutex = createMutex()
    const oldView: SessionView = { sid: "A", directory: "/dir-a", generation: 1 }
    const lock = mutex.tryAcquire()
    const second = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      return mutex.tryAcquire()
    })()
    const switched: SessionView = { sid: "A", directory: "/dir-b", generation: 2 }
    expect(isSameSessionView(oldView, switched)).toBe(false)
    expect(mutex.tryAcquire()).toBeNull()
    lock?.()
    const secondLock = await second
    expect(secondLock).not.toBeNull()
    secondLock?.()
  })

  test("删除会话期间导航：旧会话回调不再被识别为当前视图", async () => {
    const mutex = createMutex()
    const oldView: SessionView = { sid: "A", directory: "/dir", generation: 4 }
    const lock = mutex.tryAcquire()
    // 模拟 removeSession await 期间导航到新会话
    const navigated: SessionView = { sid: "B", directory: "/dir", generation: 5 }
    expect(isSameSessionView(oldView, navigated)).toBe(false)
    expect(mutex.tryAcquire()).toBeNull()
    lock?.()
  })
})
