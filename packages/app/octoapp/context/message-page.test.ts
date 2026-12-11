import { describe, expect, test } from "bun:test"
import { requireMessagePage } from "./message-page"

describe("message page response boundary", () => {
  test("rejects unsuccessful pages instead of replacing existing history with an empty list", () => {
    for (const status of [400, 401, 404, 500, 503]) {
      expect(() => requireMessagePage({ response: new Response(null, { status }) }, "ses_test")).toThrow(
        `HTTP ${status}`,
      )
    }
  })

  test("rejects malformed success payload and SDK error payload", () => {
    expect(() => requireMessagePage({ response: new Response() }, "ses_test")).toThrow("Invalid message page")
    expect(() =>
      requireMessagePage({ data: [], error: { message: "decode failure" }, response: new Response() }, "ses_test"),
    ).toThrow("Failed to load messages")
  })

  test("accepts a real empty session and preserves successful page identity", () => {
    const data = [{ info: { id: "msg_test" }, parts: [] }]
    expect(requireMessagePage({ data, response: new Response() }, "ses_test")).toBe(data)
    expect(requireMessagePage({ data: [], response: new Response() }, "ses_empty")).toEqual([])
  })

  test("a failed page does not prevent a later successful retry", () => {
    expect(() => requireMessagePage({ response: new Response(null, { status: 503 }) }, "ses_test")).toThrow()
    const data = [{ id: "recovered" }]
    expect(requireMessagePage({ data, response: new Response() }, "ses_test")).toEqual(data)
  })
})
