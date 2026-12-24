import { beforeEach, expect, test } from "bun:test"
import { mapSessionToGroupWithRetry, resetSessionGroupRetries } from "./session-group-retry"

beforeEach(() => resetSessionGroupRetries())

test("group mapping retries without creating a new session or resending", async () => {
  let calls = 0
  const client = {
    sessionGroup: {
      mapSession: async () => {
        calls += 1
        if (calls < 3) throw new Error("temporary failure")
        return { data: { sessionId: "ses-1", groupId: "g1" } }
      },
    },
  }
  const ok = await mapSessionToGroupWithRetry(
    client,
    { sessionId: "ses-1", groupId: "g1" },
    { attempts: 3 },
  )
  expect(ok).toBe(true)
  expect(calls).toBe(3)
})

test("a retry is deduplicated while the same mapping is in flight", async () => {
  let calls = 0
  const client = {
    sessionGroup: {
      mapSession: async () => {
        calls += 1
        await Bun.sleep(5)
        return { data: true }
      },
    },
  }
  const first = mapSessionToGroupWithRetry(client, { sessionId: "ses-1", groupId: "g1" })
  const second = mapSessionToGroupWithRetry(client, { sessionId: "ses-1", groupId: "g1" })
  expect(await Promise.all([first, second])).toEqual([true, true])
  expect(calls).toBe(1)
})

test("a final failure is reported once and can be retried separately", async () => {
  let failures = 0
  let calls = 0
  const client = {
    sessionGroup: {
      mapSession: async () => {
        calls += 1
        throw new Error("offline")
      },
    },
  }
  const ok = await mapSessionToGroupWithRetry(
    client,
    { sessionId: "ses-1", groupId: "g1" },
    { attempts: 2, onFailure: () => { failures += 1 } },
  )
  expect(ok).toBe(false)
  expect(failures).toBe(1)
  expect(calls).toBe(2)
  // A later independent retry is allowed (no permanent in-flight entry).
  const retried = await mapSessionToGroupWithRetry(client, { sessionId: "ses-1", groupId: "g1" }, { attempts: 1 })
  expect(retried).toBe(false)
  expect(calls).toBe(3)
})
