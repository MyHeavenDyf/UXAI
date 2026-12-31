import { describe, expect, test } from "bun:test"
import { getResultFromMessages } from "./json-parser"

const sync = {
  data: {
    message: {} as Record<string, Array<Record<string, unknown>>>,
    part: {} as Record<string, Array<Record<string, unknown>>>,
  },
}

describe("getResultFromMessages cancellation", () => {
  test("rejects immediately when the workflow signal is aborted", async () => {
    const controller = new AbortController()
    const promise = getResultFromMessages(sync, "ses_child", new Set(), controller.signal)
    controller.abort()
    await expect(promise).rejects.toThrow("aborted")
  })

  test("does not wait for messages when the signal is already aborted", async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(getResultFromMessages(sync, "ses_child", new Set(), controller.signal)).rejects.toThrow("aborted")
  })
})
