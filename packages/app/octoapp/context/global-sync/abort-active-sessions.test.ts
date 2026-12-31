import { describe, expect, test } from "bun:test"
import { abortActiveSessionRequests, abortSessionRequest, type SessionStatusMap } from "./abort-active-sessions"

const local: SessionStatusMap = {
  "s-local-busy": { type: "busy" },
  "s-local-retry": { type: "retry" },
  "s-local-idle": { type: "idle" },
}

describe("abortActiveSessionRequests", () => {
  test("aborts local busy/retry immediately, merges remote status and deduplicates", async () => {
    const aborted: string[] = []
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const pending = abortActiveSessionRequests({
      directories: ["d1"],
      storeFor: (directory) =>
        directory === "d1" ? { path: { directory: "d1" }, session_status: local } : undefined,
      sdkFor: () => ({
        session: {
          abort: async ({ sessionID }) => {
            aborted.push(sessionID)
            return true
          },
          status: async () => {
            await gate
            return {
              data: {
                "s-local-busy": { type: "busy" },
                "s-remote-busy": { type: "busy" },
                "s-remote-idle": { type: "idle" },
              },
            }
          },
        },
      }),
    })

    expect(aborted.sort()).toEqual(["s-local-busy", "s-local-retry"])
    release()
    const result = await pending
    expect(result.attempted).toBe(3)
    expect(result.succeeded).toBe(3)
    expect(aborted.sort()).toEqual(["s-local-busy", "s-local-retry", "s-remote-busy"])
  })

  test("keeps local aborts when the remote status query fails", async () => {
    const aborted: string[] = []
    const result = await abortActiveSessionRequests({
      directories: ["d1"],
      storeFor: () => ({ path: { directory: "d1" }, session_status: { "s-local-busy": { type: "busy" } } }),
      sdkFor: () => ({
        session: {
          abort: async ({ sessionID }) => {
            aborted.push(sessionID)
            return true
          },
          status: async () => {
            throw new Error("offline")
          },
        },
      }),
    })

    expect(result.attempted).toBe(1)
    expect(result.succeeded).toBe(1)
    expect(aborted).toEqual(["s-local-busy"])
  })

  test("handles twenty directories when the first status request hangs", async () => {
    const aborted: string[] = []
    const directories = Array.from({ length: 20 }, (_, index) => `d${index}`)
    const startedAt = Date.now()
    const result = await abortActiveSessionRequests({
      directories,
      timeoutMs: 25,
      concurrency: 4,
      storeFor: (directory) => ({
        path: { directory },
        session_status: { [`session-${directory}`]: { type: "busy" } },
      }),
      sdkFor: (directory) => ({
        session: {
          abort: async ({ sessionID }) => {
            aborted.push(sessionID)
            return true
          },
          status: async () => {
            if (directory === "d0") await new Promise(() => {})
            return { data: {} }
          },
        },
      }),
    })

    expect(result.attempted).toBe(20)
    expect(result.succeeded).toBe(20)
    expect(aborted).toHaveLength(20)
    expect(Date.now() - startedAt).toBeLessThan(1_000)
  })

  test("distinguishes thrown and resolved SDK errors from successful aborts", async () => {
    const result = await abortActiveSessionRequests({
      directories: ["d1", "d2", "d3"],
      storeFor: (directory) => ({
        path: { directory },
        session_status: { [`s-${directory}`]: { type: "busy" } },
      }),
      sdkFor: (directory) => ({
        session: {
          abort: async () => {
            if (directory === "d1") throw new Error("network")
            if (directory === "d2") return { error: { message: "not found" } }
            return true
          },
          status: async () => ({ data: {} }),
        },
      }),
    })

    expect(result.attempted).toBe(3)
    expect(result.succeeded).toBe(1)
    expect(result.failed).toBe(2)
    expect(result.unknown).toBe(0)
  })

  test("reports timeout as unknown instead of success", async () => {
    const result = await abortActiveSessionRequests({
      directories: ["d1"],
      timeoutMs: 20,
      storeFor: () => ({ path: { directory: "d1" }, session_status: { "s-local-busy": { type: "busy" } } }),
      sdkFor: () => ({
        session: {
          abort: () => new Promise(() => {}),
          status: async () => ({ data: {} }),
        },
      }),
    })

    expect(result.attempted).toBe(1)
    expect(result.succeeded).toBe(0)
    expect(result.failed).toBe(0)
    expect(result.unknown).toBe(1)
  })

  test("stale cleanup does not cancel a task created after re-login", async () => {
    const aborted: string[] = []
    const generations: Array<Record<string, string> | undefined> = []
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let current = true
    const pending = abortActiveSessionRequests({
      directories: ["d1"],
      authGeneration: 7,
      isCurrent: () => current,
      storeFor: () => ({ path: { directory: "d1" }, session_status: { "s-old": { type: "busy" } } }),
      sdkFor: () => ({
        session: {
          abort: async ({ sessionID }, options) => {
            aborted.push(sessionID)
            generations.push(options?.headers)
            return true
          },
          status: async () => {
            await gate
            return { data: { "s-new": { type: "busy" } } }
          },
        },
      }),
    })

    await Promise.resolve()
    expect(aborted).toEqual(["s-old"])
    expect(generations[0]).toEqual({ "x-opencode-abort-generation": "7" })
    current = false
    release()
    const result = await pending
    expect(aborted).toEqual(["s-old"])
    expect(result.succeeded).toBe(0)
  })

  test("requires data=true and treats data=false as skipped", async () => {
    const result = await abortActiveSessionRequests({
      directories: ["d1", "d2", "d3"],
      storeFor: (directory) => ({
        path: { directory },
        session_status: { [`s-${directory}`]: { type: "busy" } },
      }),
      sdkFor: (directory) => ({
        session: {
          abort: async () => {
            if (directory === "d1") return { data: true }
            if (directory === "d2") return { data: false }
            return {}
          },
          status: async () => ({ data: {} }),
        },
      }),
    })

    expect(result.attempted).toBe(3)
    expect(result.succeeded).toBe(1)
    expect(result.skipped).toBe(1)
    expect(result.unknown).toBe(1)
    expect(result.failed).toBe(0)
  })

  test("classifies resolved SDK errors, rejected promises and missing results separately", async () => {
    const result = await abortActiveSessionRequests({
      directories: ["d1", "d2", "d3", "d4"],
      storeFor: (directory) => ({
        path: { directory },
        session_status: { [`s-${directory}`]: { type: "busy" } },
      }),
      sdkFor: (directory) => ({
        session: {
          abort: async () => {
            if (directory === "d1") return { error: { message: "not found" } }
            if (directory === "d2") throw new Error("network")
            if (directory === "d3") return { data: false }
            return { data: true }
          },
          status: async () => ({ data: {} }),
        },
      }),
    })

    expect(result.attempted).toBe(4)
    expect(result.failed).toBe(2)
    expect(result.skipped).toBe(1)
    expect(result.succeeded).toBe(1)
    expect(result.unknown).toBe(0)
  })

  test("does not report success when every abort fails", async () => {
    const result = await abortActiveSessionRequests({
      directories: ["d1", "d2"],
      storeFor: (directory) => ({
        path: { directory },
        session_status: { [`s-${directory}`]: { type: "busy" } },
      }),
      sdkFor: () => ({
        session: {
          abort: async () => {
            throw new Error("offline")
          },
          status: async () => ({ data: {} }),
        },
      }),
    })

    expect(result.attempted).toBe(2)
    expect(result.failed).toBe(2)
    expect(result.succeeded).toBe(0)
  })

  test("includes activeDirectory even when other directories are known", async () => {
    const aborted: string[] = []
    await abortActiveSessionRequests({
      directories: ["d1"],
      activeDirectory: "active",
      storeFor: (directory) => ({
        path: { directory },
        session_status: { [`s-${directory}`]: { type: "busy" } },
      }),
      sdkFor: () => ({
        session: {
          abort: async ({ sessionID }) => {
            aborted.push(sessionID)
            return true
          },
          status: async () => ({ data: {} }),
        },
      }),
    })

    expect(aborted.sort()).toEqual(["s-active", "s-d1"])
  })
})

describe("abortSessionRequest", () => {
  const sdk = (abort: () => Promise<unknown>) => ({
    session: {
      abort: async () => abort(),
      status: async () => ({ data: {} }),
    },
  })

  test("only reports success when the server explicitly confirms true", async () => {
    expect(await abortSessionRequest(sdk(async () => true), "s")).toBe(true)
    expect(await abortSessionRequest(sdk(async () => ({ data: true })), "s")).toBe(true)
    expect(await abortSessionRequest(sdk(async () => ({ data: false })), "s")).toBe(false)
    expect(await abortSessionRequest(sdk(async () => false), "s")).toBe(false)
    expect(await abortSessionRequest(sdk(async () => ({ data: undefined })), "s")).toBe(false)
    expect(await abortSessionRequest(sdk(async () => ({ error: "boom" })), "s")).toBe(false)
    expect(
      await abortSessionRequest(
        sdk(async () => {
          throw new Error("offline")
        }),
        "s",
      ),
    ).toBe(false)
  })
})
