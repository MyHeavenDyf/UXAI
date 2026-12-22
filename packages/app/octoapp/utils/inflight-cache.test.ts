import { describe, expect, test } from "bun:test"
import { createInflightCache } from "./inflight-cache"

type Context = { value: string; writes?: string[] }

describe("createInflightCache", () => {
  test("returns a cached value without loading", async () => {
    let loads = 0
    const cache = createInflightCache<string, string, Context>({
      read: () => "cached",
      load: async () => {
        loads++
        return "network"
      },
    })

    expect(await cache.get("key", { value: "x" })).toBe("cached")
    expect(loads).toBe(0)
  })

  test("merges concurrent loads for the same key", async () => {
    let loads = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const cache = createInflightCache<string, string, Context>({
      load: async () => {
        loads++
        await gate
        return "value"
      },
    })

    const first = cache.get("key", { value: "x" })
    const second = cache.get("key", { value: "x" })
    await Promise.resolve()
    expect(loads).toBe(1)
    release()
    expect(await first).toBe("value")
    expect(await second).toBe("value")
    expect(cache.size).toBe(0)
  })

  test("keeps different keys independent", async () => {
    let loads = 0
    const cache = createInflightCache<string, string, Context>({
      load: async (key) => {
        loads++
        return key
      },
    })

    expect(await Promise.all([cache.get("a", { value: "x" }), cache.get("b", { value: "x" })])).toEqual([
      "a",
      "b",
    ])
    expect(loads).toBe(2)
  })

  test("force bypasses the cached value and reloads", async () => {
    let loads = 0
    const writes: string[] = []
    const cache = createInflightCache<string, string, Context>({
      read: () => "cached",
      write: (_key, value) => writes.push(value),
      load: async () => {
        loads++
        return `network-${loads}`
      },
    })

    expect(await cache.get("key", { value: "x" })).toBe("cached")
    expect(await cache.get("key", { value: "x" }, { force: true })).toBe("network-1")
    expect(await cache.get("key", { value: "x" }, { force: true })).toBe("network-2")
    expect(writes).toEqual(["network-1", "network-2"])
  })

  test("force chains after an in-flight load instead of reusing it", async () => {
    const releases: Array<() => void> = []
    const values = ["first", "second"]
    const writes: string[] = []
    let loads = 0
    const cache = createInflightCache<string, string, Context>({
      write: (_key, value) => writes.push(value),
      load: async () => {
        const index = loads++
        await new Promise<void>((resolve) => releases.push(resolve))
        return values[index]
      },
    })

    const normal = cache.get("key", { value: "x" })
    const forced = cache.get("key", { value: "x" }, { force: true })
    await Promise.resolve()
    expect(loads).toBe(1)

    releases[0]()
    expect(await normal).toBe("first")

    for (let i = 0; i < 50 && releases.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 1))
    expect(loads).toBe(2)
    releases[1]()
    expect(await forced).toBe("second")
    expect(writes).toEqual(["first", "second"])
  })

  test("does not write an undefined result", async () => {
    let writes = 0
    const cache = createInflightCache<string, string, Context>({
      write: () => writes++,
      load: async () => undefined,
    })

    expect(await cache.get("key", { value: "x" })).toBeUndefined()
    expect(writes).toBe(0)
    expect(cache.size).toBe(0)
  })

  test("clears the in-flight entry after failure so it can retry", async () => {
    let attempts = 0
    const cache = createInflightCache<string, string, Context>({
      load: async () => {
        attempts++
        if (attempts === 1) throw new Error("boom")
        return "ok"
      },
    })

    let failure: unknown
    try {
      await cache.get("key", { value: "x" })
    } catch (error) {
      failure = error
    }
    expect(String(failure)).toContain("boom")
    expect(cache.size).toBe(0)
    expect(await cache.get("key", { value: "x" })).toBe("ok")
  })
})
