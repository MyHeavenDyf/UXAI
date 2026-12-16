import { describe, expect, test } from "bun:test"
import type { Session } from "@opencode-ai/sdk/v2/client"
import { createSessionMetaLoader } from "./session-meta"

const session = (id: string): Session =>
  ({
    id,
    slug: id,
    projectID: "project",
    directory: "/work",
    title: id,
    version: "1",
    time: { created: 1, updated: 1 },
  }) as Session

function loaderWith(load: (directory: string, sessionID: string) => Promise<Session | undefined>) {
  const store = new Map<string, Session>()
  return {
    store,
    loader: createSessionMetaLoader({
      read: (_directory, sessionID) => store.get(sessionID),
      load,
      apply: (_directory, sessionID, value, canApply) => {
        if (canApply && !canApply()) return
        store.set(sessionID, value)
      },
      key: (directory, sessionID) => `${directory}\n${sessionID}`,
    }),
  }
}

describe("session metadata loader", () => {
  test("ensure and sync share one in-flight Session Detail request", async () => {
    let requests = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { loader } = loaderWith(async (_directory, sessionID) => {
      requests++
      await gate
      return session(sessionID)
    })

    const ensured = loader.ensure("/work", "ses_1")
    const synced = loader.ensure("/work", "ses_1", { canApply: () => true })
    await Promise.resolve()
    expect(requests).toBe(1)

    release()
    const [fromEnsure, fromSync] = await Promise.all([ensured, synced])
    expect(fromEnsure?.id).toBe("ses_1")
    expect(fromSync?.id).toBe("ses_1")
    expect(requests).toBe(1)
    expect(loader.size).toBe(0)
  })

  test("serves the second call from the store after the request completes", async () => {
    let requests = 0
    const { loader } = loaderWith(async (_directory, sessionID) => {
      requests++
      return session(sessionID)
    })

    await loader.ensure("/work", "ses_1")
    await loader.ensure("/work", "ses_1", { canApply: () => true })
    expect(requests).toBe(1)
  })

  test("keeps different directories independent", async () => {
    let requests = 0
    const { loader } = loaderWith(async (_directory, sessionID) => {
      requests++
      return session(sessionID)
    })

    await Promise.all([loader.ensure("/a", "ses_1"), loader.ensure("/b", "ses_1")])
    expect(requests).toBe(2)
  })

  test("does not apply a result when canApply returns false", async () => {
    const { loader, store } = loaderWith(async (_directory, sessionID) => session(sessionID))

    const result = await loader.ensure("/work", "ses_1", { canApply: () => false })
    expect(result?.id).toBe("ses_1")
    expect(store.has("ses_1")).toBe(false)
  })
})
