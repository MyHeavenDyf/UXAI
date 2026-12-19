import { describe, expect, test } from "bun:test"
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
})
