import { describe, expect, test } from "bun:test"
import { abortActiveSessionRequests, type SessionStatusMap } from "./abort-active-sessions"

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
    expect(await pending).toBe(3)
    expect(aborted.sort()).toEqual(["s-local-busy", "s-local-retry", "s-remote-busy"])
  })

  test("keeps local aborts when the remote status query fails", async () => {
    const aborted: string[] = []
    const count = await abortActiveSessionRequests({
      directories: ["d1"],
      storeFor: () => ({ path: { directory: "d1" }, session_status: { "s-local-busy": { type: "busy" } } }),
      sdkFor: () => ({
        session: {
          abort: async ({ sessionID }) => {
            aborted.push(sessionID)
          },
          status: async () => {
            throw new Error("offline")
          },
        },
      }),
    })

    expect(count).toBe(1)
    expect(aborted).toEqual(["s-local-busy"])
  })
})
