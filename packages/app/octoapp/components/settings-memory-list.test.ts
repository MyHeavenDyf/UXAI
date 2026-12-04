import { describe, expect, test } from "bun:test"
import { createMemoryList, type MemoryEntry } from "./settings-memory-list"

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

function harness(seed: MemoryEntry[] = []) {
  const loadCalls: Array<Deferred<MemoryEntry[]>> = []
  const removeCalls: Array<{ topic: string; deferred: Deferred<void> }> = []
  const clearCalls: Array<Deferred<void>> = []
  const errors: string[] = []

  const list = createMemoryList({
    load: () => {
      const next = deferred<MemoryEntry[]>()
      loadCalls.push(next)
      return next.promise
    },
    remove: (topic) => {
      const next = deferred<void>()
      removeCalls.push({ topic, deferred: next })
      return next.promise
    },
    clearAll: () => {
      const next = deferred<void>()
      clearCalls.push(next)
      return next.promise
    },
    onError: (message) => errors.push(message),
  })

  list.store.entries = seed

  return { list, loadCalls, removeCalls, clearCalls, errors }
}

describe("createMemoryList", () => {
  test("refresh loads entries and marks loaded", async () => {
    const h = harness()
    const flow = h.list.refresh()
    expect(h.list.store.loading).toBe(true)
    h.loadCalls[0]!.resolve([entry("a"), entry("b")])
    await flow
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["a", "b"])
    expect(h.list.store.loaded).toBe(true)
    expect(h.list.store.loading).toBe(false)
    expect(h.errors).toEqual([])
  })

  test("refresh failure reports error and keeps previous entries", async () => {
    const h = harness([entry("a")])
    const flow = h.list.refresh()
    h.loadCalls[0]!.reject(new Error("load failed"))
    await flow
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["a"])
    expect(h.errors).toEqual(["load failed"])
  })

  test("remove drops the entry optimistically and restores it on failure", async () => {
    const h = harness([entry("a"), entry("b")])

    const ok = h.list.remove("a")
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["b"])
    expect(h.list.store.removing).toEqual(["a"])
    h.removeCalls[0]!.deferred.resolve()
    await ok
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["b"])
    expect(h.list.store.removing).toEqual([])
    expect(h.errors).toEqual([])

    const fail = h.list.remove("b")
    expect(h.list.store.entries).toEqual([])
    h.removeCalls[1]!.deferred.reject(new Error("delete failed"))
    await fail
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["b"])
    expect(h.errors).toEqual(["delete failed"])
  })

  test("clearAll empties the list optimistically and restores it on failure", async () => {
    const h = harness([entry("a")])

    const ok = h.list.clearAll()
    expect(h.list.store.entries).toEqual([])
    expect(h.list.store.clearing).toBe(true)
    h.clearCalls[0]!.resolve()
    await ok
    expect(h.list.store.entries).toEqual([])
    expect(h.list.store.clearing).toBe(false)

    h.list.store.entries = [entry("b")]
    const fail = h.list.clearAll()
    expect(h.list.store.entries).toEqual([])
    h.clearCalls[1]!.reject(new Error("clear failed"))
    await fail
    expect(h.list.store.entries.map((e) => e.topic)).toEqual(["b"])
    expect(h.errors).toEqual(["clear failed"])
  })

  test("ignores concurrent operations while one is in flight", async () => {
    const h = harness([entry("a"), entry("b")])

    const first = h.list.remove("a")
    h.list.remove("a")
    expect(h.removeCalls.length).toBe(1)
    h.removeCalls[0]!.deferred.resolve()
    await first

    const clear = h.list.clearAll()
    const second = h.list.clearAll()
    expect(h.clearCalls.length).toBe(1)
    h.clearCalls[0]!.resolve()
    await Promise.all([clear, second])
    expect(h.list.store.clearing).toBe(false)
  })
})
