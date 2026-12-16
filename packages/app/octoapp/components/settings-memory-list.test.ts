import { describe, expect, test } from "bun:test"
import { createMemoryList, ensureSuccess, type MemoryEntry, type MemoryScope } from "./settings-memory-list"

const entry = (topic: string, overrides?: Partial<MemoryEntry>): MemoryEntry => ({
  topic,
  type: "project",
  content: `content of ${topic}`,
  summary: `summary of ${topic}`,
  time_updated: 1,
  ...overrides,
})

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void }

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

// settle 掉当次操作的 promise 后,后续阶段(乐观写入/finally/resync)要等微任务;用宏任务兜底冲刷
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

function harness(seed: MemoryEntry[] = [], initialDirectory = "A", initialScope: MemoryScope = "project") {
  let directory = initialDirectory
  let scope = initialScope
  const loadCalls: Array<{ directory: string; scope: MemoryScope; deferred: Deferred<MemoryEntry[]> }> = []
  const removeCalls: Array<{ directory: string; scope: MemoryScope; topic: string; deferred: Deferred<void> }> = []
  const errors: string[] = []

  const list = createMemoryList({
    directory: () => directory,
    scope: () => scope,
    load: (dir, loadScope) => {
      const next = deferred<MemoryEntry[]>()
      loadCalls.push({ directory: dir, scope: loadScope, deferred: next })
      return next.promise
    },
    remove: (dir, removeScope, topic) => {
      const next = deferred<void>()
      removeCalls.push({ directory: dir, scope: removeScope, topic, deferred: next })
      return next.promise
    },
    onError: (message) => errors.push(message),
  })

  list.store.entries = seed
  list.store.directory = initialDirectory
  list.store.scope = initialScope

  return {
    list,
    loadCalls,
    removeCalls,
    errors,
    switchTo(next: string) {
      directory = next
    },
    switchScope(next: MemoryScope) {
      scope = next
    },
  }
}

describe("createMemoryList", () => {
  test("refresh loads entries for the current directory and clears loading", async () => {
    const h = harness([], "A")
    const flow = h.list.refresh()
    expect(h.list.store.loading).toBe(true)
    expect(h.loadCalls[0]!.directory).toBe("A")
    h.loadCalls[0]!.deferred.resolve([entry("a")])
    await flow
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["a"])
    expect(h.list.store.loading).toBe(false)
    expect(h.list.store.directory).toBe("A")
    expect(h.errors).toEqual([])
  })

  test("refresh failure reports error and keeps previous entries", async () => {
    const h = harness([entry("a")], "A")
    const flow = h.list.refresh()
    h.loadCalls[0]!.deferred.reject(new Error("load failed"))
    await flow
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["a"])
    expect(h.list.store.loading).toBe(false)
    expect(h.errors).toEqual(["load failed"])
  })

  test("same-scope refresh while loading is deduplicated", async () => {
    const h = harness([], "A")
    const first = h.list.refresh()
    void h.list.refresh()
    expect(h.loadCalls.length).toBe(1)
    h.loadCalls[0]!.deferred.resolve([entry("a")])
    await first
  })

  test("scope switch during load: new scope loads immediately, stale response is ignored", async () => {
    const h = harness([], "A")
    const first = h.list.refresh()

    h.switchTo("B")
    const second = h.list.refresh()
    // 旧 scope 的 loading 不得阻塞新 scope 加载
    expect(h.loadCalls.length).toBe(2)
    expect(h.loadCalls[1]!.directory).toBe("B")
    expect(h.list.store.directory).toBe("B")
    expect(h.list.store.entries).toEqual([])

    h.loadCalls[1]!.deferred.resolve([entry("b")])
    await second
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["b"])
    expect(h.list.store.loading).toBe(false)

    // 旧项目 A 的响应晚于新项目返回:不得覆盖当前列表
    h.loadCalls[0]!.deferred.resolve([entry("a"), entry("stale")])
    await first
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["b"])
    expect(h.errors).toEqual([])
  })

  test("scope tab switch (project→personal) reloads immediately; stale project response is ignored", async () => {
    const h = harness([], "A")
    const projectFlow = h.list.refresh()

    h.switchScope("personal")
    const personalFlow = h.list.refresh()
    expect(h.loadCalls.length).toBe(2)
    expect(h.loadCalls[1]!.scope).toBe("personal")
    expect(h.list.store.scope).toBe("personal")
    expect(h.list.store.entries).toEqual([])

    h.loadCalls[1]!.deferred.resolve([entry("identity_role")])
    await personalFlow
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["identity_role"])

    // 旧 project scope 的响应晚到:不得覆盖 personal 列表
    h.loadCalls[0]!.deferred.resolve([entry("stale_project")])
    await projectFlow
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["identity_role"])
    expect(h.errors).toEqual([])
  })

  test("remove on personal scope carries the scope credential; completion after tab switch is inert", async () => {
    const h = harness([entry("identity_role")], "A", "personal")
    const flow = h.list.remove("identity_role")
    expect(h.removeCalls[0]).toMatchObject({ directory: "A", scope: "personal", topic: "identity_role" })

    h.switchScope("project")
    const load = h.list.refresh()
    h.loadCalls[0]!.deferred.resolve([entry("pkg_manager")])
    await load
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["pkg_manager"])

    // personal 的删除晚于切回 project 完成:不得改动 project 列表、不触发 resync
    h.removeCalls[0]!.deferred.resolve()
    await flow
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["pkg_manager"])
    expect(h.loadCalls.length).toBe(1)
    expect(h.errors).toEqual([])
  })

  test("remove passes the displayed scope; completion after scope switch is inert", async () => {
    const h = harness([entry("a"), entry("b")], "A")
    const flow = h.list.remove("a")
    expect(h.removeCalls[0]).toMatchObject({ directory: "A", topic: "a" })
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["b"])
    expect(h.list.store.removing).toEqual(["a"])

    // 切到 B 并完成 B 的加载
    h.switchTo("B")
    const load = h.list.refresh()
    h.loadCalls[0]!.deferred.resolve([entry("bb")])
    await load
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["bb"])

    // 旧项目 A 的删除完成:不得改动 B 的状态,不得触发 B 的 resync,不提示成功
    h.removeCalls[0]!.deferred.resolve()
    await flow
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["bb"])
    expect(h.list.store.removing).toEqual([])
    expect(h.loadCalls.length).toBe(1)
    expect(h.errors).toEqual([])
  })

  test("remove failure rolls back only the removed entry and releases the lock", async () => {
    const h = harness(
      [entry("a", { time_updated: 20 }), entry("b", { time_updated: 10 })],
      "A",
    )
    const flow = h.list.remove("a")
    h.removeCalls[0]!.deferred.reject(new Error("delete failed"))
    await flow
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["a", "b"])
    expect(h.list.store.removing).toEqual([])
    expect(h.errors).toEqual(["delete failed"])

    // 锁已释放:后续操作可正常进行
    const next = h.list.remove("b")
    expect(h.removeCalls.length).toBe(2)
    h.removeCalls[1]!.deferred.resolve()
    await next
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["a"])
  })

  test("remove success resyncs from the server", async () => {
    const h = harness([entry("a"), entry("b")], "A")
    const flow = h.list.remove("a")
    h.removeCalls[0]!.deferred.resolve()
    await flow
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["b"])
    // 自动向服务端重新对齐
    await flush()
    expect(h.loadCalls.length).toBe(1)
    expect(h.loadCalls[0]!.directory).toBe("A")
    h.loadCalls[0]!.deferred.resolve([entry("b")])
    await flush()
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["b"])
    expect(h.list.store.loading).toBe(false)
  })

  test("removes are mutually exclusive; next remove proceeds after the previous settles", async () => {
    const h = harness([entry("a"), entry("b")], "A")
    const first = h.list.remove("a")
    // 在途删除期间再次删除:被状态机拒绝(不依赖按钮 disabled)
    expect(await h.list.remove("b")).toBe(false)
    expect(h.removeCalls.length).toBe(1)

    h.removeCalls[0]!.deferred.resolve()
    await first
    await flush()
    h.loadCalls[0]!.deferred.resolve([entry("b")])
    await flush()

    const second = h.list.remove("b")
    expect(h.removeCalls.length).toBe(2)
    h.removeCalls[1]!.deferred.resolve()
    await second
    expect(h.list.store.entries).toEqual([])
  })

  test("refresh during an in-flight remove is skipped; resync happens after the remove", async () => {
    const h = harness([entry("a")], "A")
    const flow = h.list.remove("a")
    void h.list.refresh()
    expect(h.loadCalls.length).toBe(0)

    h.removeCalls[0]!.deferred.resolve()
    await flow
    await flush()
    expect(h.loadCalls.length).toBe(1)
    h.loadCalls[0]!.deferred.resolve([])
    await flush()
    expect(h.list.store.entries).toEqual([])
  })

  test("remove during an in-flight same-scope refresh is rejected", async () => {
    const h = harness([entry("a")], "A")
    const flow = h.list.refresh()
    expect(h.list.store.loading).toBe(true)
    expect(await h.list.remove("a")).toBe(false)
    expect(h.removeCalls.length).toBe(0)
    h.loadCalls[0]!.deferred.resolve([entry("a")])
    await flow
  })

  test("scope switch A→B→A during remove: stale operation does not duplicate or corrupt", async () => {
    const h = harness([entry("a")], "A")
    const flow = h.list.remove("a")

    h.switchTo("B")
    const loadB = h.list.refresh()
    h.loadCalls[0]!.deferred.resolve([entry("b")])
    await loadB

    h.switchTo("A")
    const loadA = h.list.refresh()
    // 服务端删除尚未完成,重新拉到的 A 仍含该条目
    h.loadCalls[1]!.deferred.resolve([entry("a")])
    await loadA
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["a"])

    h.removeCalls[0]!.deferred.resolve()
    await flow
    // 过期操作:不重复插入、不触发 resync、不提示成功
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["a"])
    expect(h.loadCalls.length).toBe(2)
    expect(h.list.store.removing).toEqual([])
  })

  test("empty directory blocks refresh and remove", async () => {
    const h = harness([entry("a")], "A")
    h.switchTo("")
    void h.list.refresh()
    await flush()
    expect(h.loadCalls.length).toBe(0)
    expect(await h.list.remove("a")).toBe(false)
    expect(h.removeCalls.length).toBe(0)
  })

  test("operation lock is released even when the entry vanished meanwhile", async () => {
    const h = harness([entry("a")], "A")
    const flow = h.list.remove("a")
    h.removeCalls[0]!.deferred.resolve()
    await flow
    expect(h.list.store.removing).toEqual([])
  })
})

describe("ensureSuccess", () => {
  test("treats only true as success; false/undefined becomes an exception", () => {
    expect(() => ensureSuccess(true, "boom")).not.toThrow()
    expect(() => ensureSuccess(false, "boom")).toThrow("boom")
    expect(() => ensureSuccess(undefined, "boom")).toThrow("boom")
  })
})
