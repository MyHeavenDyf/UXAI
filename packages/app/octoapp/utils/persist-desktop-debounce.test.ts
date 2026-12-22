import { beforeAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { createRoot } from "solid-js"
import { createStore } from "solid-js/store"

// 桌面平台替身:persisted() 只读 platform.platform / platform.storage(name),
// 这里给一个 in-memory AsyncStorage 并统计底层写/读/删次数,验证去抖合并、
// 读穿透与取消语义(真实实现,不复制逻辑,只替换运行环境)。
class MemoryAsyncStorage {
  values = new Map<string, string>()
  calls = { get: 0, set: 0, remove: 0 }

  async getItem(key: string) {
    this.calls.get += 1
    return this.values.get(key) ?? null
  }

  async setItem(key: string, value: string) {
    this.calls.set += 1
    this.values.set(key, value)
  }

  async removeItem(key: string) {
    this.calls.remove += 1
    this.values.delete(key)
  }
}

const desktopStorage = new MemoryAsyncStorage()
const desktopPlatform = {
  platform: "desktop" as const,
  storage: () => desktopStorage,
}

type PersistedType = typeof import("./persist").persisted
type RemovePersistedType = typeof import("./persist").removePersisted

let persistTesting: typeof import("./persist").PersistTesting
let Persist: typeof import("./persist").Persist
let removePersisted: RemovePersistedType

let persistedFn: PersistedType

beforeAll(async () => {
  mock.module("@/context/platform", () => ({
    usePlatform: () => desktopPlatform,
  }))

  const mod = await import("./persist")
  persistTesting = mod.PersistTesting
  Persist = mod.Persist
  removePersisted = mod.removePersisted
  persistedFn = mod.persisted
})

beforeEach(() => {
  // 清掉上一个用例可能遗留的挂起写(用例中途失败时 timer 仍活着),避免跨用例污染。
  for (const [id, pending] of persistTesting.pendingWrites) {
    clearTimeout(pending.timer)
    persistTesting.pendingWrites.delete(id)
  }
  desktopStorage.values.clear()
  desktopStorage.calls.get = 0
  desktopStorage.calls.set = 0
  desktopStorage.calls.remove = 0
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// persisted() 内部 createResource 需要 reactive owner,包一层 createRoot 拿 dispose。
function makePersistedStore<T extends object>(target: string | Parameters<PersistedType>[0], initial: T) {
  return createRoot((dispose) => {
    const [store, setStore] = createStore(initial)
    const [state, setState, init] = persistedFn(target, [store, setStore])
    return { state, setState, init, dispose }
  })
}

describe("desktop persisted write debounce", () => {
  test("连续 setState 合并为一次底层写;去抖窗口内重建 store 读穿透挂起值;pagehide 立即冲刷", async () => {
    const first = makePersistedStore("debounce.merge", { value: 0 })

    first.setState({ value: 1 })
    first.setState({ value: 2 })
    first.setState({ value: 3 })
    expect(desktopStorage.calls.set).toBe(0)

    // 去抖窗口内重读同一 key:getItem 穿透挂起值。底层 get 恰好 1 次 = 第一个 store 创建时
    // 的初始读(当时队列还是空);第二个 store 的读必须命中队列,不再触底层。
    const second = makePersistedStore("debounce.merge", { value: 0 })
    await second.init
    await sleep(10)
    expect(desktopStorage.calls.get).toBe(1)
    expect(second.state.value).toBe(3)

    // pagehide 冲刷:不等 300ms timer,底层立即写一次、内容为最后值
    window.dispatchEvent(new Event("pagehide"))
    expect(desktopStorage.calls.set).toBe(1)
    expect(desktopStorage.values.get("debounce.merge")).toBe(JSON.stringify({ value: 3 }))

    first.dispose()
    second.dispose()
  })

  test("去抖到期后底层只写一次且为最后值", async () => {
    const entry = makePersistedStore("debounce.expiry", { value: 0 })

    entry.setState({ value: 7 })
    await sleep(380)

    expect(desktopStorage.calls.set).toBe(1)
    expect(desktopStorage.values.get("debounce.expiry")).toBe(JSON.stringify({ value: 7 }))
    entry.dispose()
  })

  test("removePersisted 先取消挂起写,删除后值不复活", async () => {
    const target = Persist.global("debounce.remove")
    const entry = makePersistedStore(target, { value: 0 })

    entry.setState({ value: 9 })
    expect(desktopStorage.calls.set).toBe(0)

    removePersisted(target, desktopPlatform as unknown as NonNullable<Parameters<RemovePersistedType>[1]>)
    expect(desktopStorage.calls.remove).toBe(1)

    await sleep(380)
    expect(desktopStorage.calls.set).toBe(0)
    expect(desktopStorage.values.get("debounce.remove")).toBeUndefined()
    entry.dispose()
  })

  test("schedule/cancel/flush 原语:取消后不再写,冲刷只写一次", async () => {
    const writes: string[] = []

    persistTesting.schedulePendingWrite("scope", "key", "first", (value) => writes.push(value))
    persistTesting.schedulePendingWrite("scope", "key", "second", (value) => writes.push(value))
    persistTesting.cancelPendingWrite("scope", "key")
    await sleep(380)
    expect(writes).toEqual([])

    persistTesting.schedulePendingWrite("scope", "key", "third", (value) => writes.push(value))
    persistTesting.schedulePendingWrite("scope", "key", "fourth", (value) => writes.push(value))
    persistTesting.flushPendingWrites()
    await sleep(380)
    expect(writes).toEqual(["fourth"])
    expect(persistTesting.pendingWrites.size).toBe(0)
  })
})
