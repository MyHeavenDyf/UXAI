import { describe, expect, test } from "bun:test"
import { formatElapsed, redactSensitive } from "./native-agent-text"

describe("M13 native agent UI helpers", () => {
  test("formats elapsed time", () => {
    expect(formatElapsed(undefined, 1_000)).toBe("")
    expect(formatElapsed(1_000, 1_500)).toBe("500ms")
    expect(formatElapsed(0, 2_000)).toBe("2s")
    expect(formatElapsed(0, 120_000)).toBe("2m")
  })

  test("redacts credentials from job output", () => {
    const text = redactSensitive(
      "token=sk-1234567890abcdef Bearer abc.def password: hunter2 api_key=xyz",
    )
    expect(text).not.toContain("sk-1234567890abcdef")
    expect(text).not.toContain("abc.def")
    expect(text).not.toContain("hunter2")
    expect(text).not.toContain("xyz")
    expect(text).toContain("[redacted]")
  })
})
