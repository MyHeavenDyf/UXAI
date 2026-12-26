import { describe, expect, test } from "bun:test"
import { clearForkBoundary, loadForkBoundary, saveForkBoundary } from "./fork-boundary"

const memoryStorage = () => {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  }
}

describe("M14 revert fork boundary", () => {
  test("persists and reloads a boundary for the source session", () => {
    const storage = memoryStorage()
    saveForkBoundary(storage, "ses_a", "msg_1")
    expect(loadForkBoundary(storage, "ses_a")).toEqual({ sessionID: "ses_a", messageID: "msg_1" })
    expect(loadForkBoundary(storage, "ses_b")).toBeNull()
  })

  test("clears the boundary without touching another session", () => {
    const storage = memoryStorage()
    saveForkBoundary(storage, "ses_a", "msg_1")
    saveForkBoundary(storage, "ses_b", "msg_2")
    clearForkBoundary(storage, "ses_a")
    expect(loadForkBoundary(storage, "ses_a")).toBeNull()
    expect(loadForkBoundary(storage, "ses_b")).toEqual({ sessionID: "ses_b", messageID: "msg_2" })
  })

  test("ignores corrupt or cross-session values", () => {
    const storage = memoryStorage()
    storage.setItem("octo:make:fork-boundary:ses_a", "{not-json")
    expect(loadForkBoundary(storage, "ses_a")).toBeNull()
    storage.setItem("octo:make:fork-boundary:ses_a", JSON.stringify({ sessionID: "ses_b", messageID: "msg" }))
    expect(loadForkBoundary(storage, "ses_a")).toBeNull()
  })
})
