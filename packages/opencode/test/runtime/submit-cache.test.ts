import { describe, expect, test } from "bun:test"
import { createSubmitCache } from "../../src/runtime/submit-cache"

describe("idempotent submit cache (P0-05)", () => {
  test("a repeated key returns the first receipt without running again", async () => {
    const cache = createSubmitCache<{ messageId: string }>({ ttlMs: 60_000 })
    let calls = 0
    const task = async () => {
      calls += 1
      return { messageId: `msg_${calls}` }
    }
    const first = await cache.run("ses_1:req_1", task)
    const second = await cache.run("ses_1:req_1", task)
    expect(calls).toBe(1)
    expect(second).toEqual(first)
  })

  test("concurrent retries share one in-flight submission", async () => {
    const cache = createSubmitCache<{ messageId: string }>({ ttlMs: 60_000 })
    let calls = 0
    const task = () => {
      calls += 1
      return new Promise<{ messageId: string }>((resolve) => setTimeout(() => resolve({ messageId: "msg_1" }), 20))
    }
    const results = await Promise.all([
      cache.run("ses_1:req_2", task),
      cache.run("ses_1:req_2", task),
      cache.run("ses_1:req_2", task),
    ])
    expect(calls).toBe(1)
    expect(results.every((result) => result.messageId === "msg_1")).toBe(true)
  })

  test("distinct keys run independently and a failure is not cached", async () => {
    const cache = createSubmitCache<number>({ ttlMs: 60_000 })
    let calls = 0
    const ok = async () => {
      calls += 1
      return calls
    }
    expect(await cache.run("a", ok)).toBe(1)
    expect(await cache.run("b", ok)).toBe(2)

    let failing = 0
    const fail = async () => {
      failing += 1
      throw new Error("submit failed")
    }
    await expect(cache.run("c", fail)).rejects.toThrow("submit failed")
    await expect(cache.run("c", fail)).rejects.toThrow("submit failed")
    expect(failing).toBe(2)
  })

  test("an expired receipt is submitted again", async () => {
    let clock = 1_000
    const cache = createSubmitCache<number>({ ttlMs: 100, now: () => clock })
    let calls = 0
    const task = async () => {
      calls += 1
      return calls
    }
    expect(await cache.run("k", task)).toBe(1)
    clock += 101
    expect(await cache.run("k", task)).toBe(2)
    expect(calls).toBe(2)
  })
})
