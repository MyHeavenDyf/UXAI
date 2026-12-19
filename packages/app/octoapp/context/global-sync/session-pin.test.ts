import { describe, expect, test } from "bun:test"
import { createSessionPinRegistry } from "./session-pin"

describe("createSessionPinRegistry", () => {
  test("普通视图保护达到容量上限时返回 null，不伪装成功", () => {
    const registry = createSessionPinRegistry({ viewLimit: 2, evidenceLimit: 4 })
    const a = registry.pin("a", "/dir", "view")
    const b = registry.pin("b", "/dir", "view")
    expect(a).not.toBeNull()
    expect(b).not.toBeNull()
    expect(registry.pin("c", "/dir", "view")).toBeNull()
    expect([...registry.pinnedFor("/dir")].sort()).toEqual(["a", "b"])
  })

  test("回退证据保护使用独立容量；超过 100 个子会话可成功固定", () => {
    const registry = createSessionPinRegistry({ viewLimit: 100, evidenceLimit: 512 })
    const releases: Array<() => void> = []
    for (let i = 0; i < 150; i++) {
      const release = registry.pin(`child-${i}`, "/dir", "evidence")
      expect(release).not.toBeNull()
      releases.push(release!)
    }
    expect(registry.pinnedFor("/dir").size).toBe(150)
    for (const release of releases) release()
    expect(registry.pinnedFor("/dir").size).toBe(0)
  })

  test("证据保护超过独立硬上限时显式失败", () => {
    const registry = createSessionPinRegistry({ evidenceLimit: 2 })
    registry.pin("a", "/dir", "evidence")
    registry.pin("b", "/dir", "evidence")
    expect(() => registry.pin("c", "/dir", "evidence")).toThrow("回退证据 Pin 容量已满")
  })

  test("增量释放只递减计数并触发收缩回调", () => {
    const released: string[] = []
    const registry = createSessionPinRegistry({ onRelease: (_dir, id) => released.push(id) })
    const first = registry.pin("a", "/dir", "view")
    const second = registry.pin("a", "/dir", "view")
    first?.()
    expect([...registry.pinnedFor("/dir")]).toEqual(["a"])
    second?.()
    expect(released).toEqual(["a", "a"])
    expect(registry.pinnedFor("/dir").size).toBe(0)
  })
})
