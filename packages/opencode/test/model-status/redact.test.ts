import { describe, expect, test } from "bun:test"
import { Redact } from "../../src/model-status/redact"

describe("Redact", () => {
  test("masks authorization headers in text", () => {
    const out = Redact.text("request failed with Authorization: Bearer abcdefghijklmnop")!
    expect(out).not.toContain("abcdefghijklmnop")
    expect(out).toContain("Authorization")
  })

  test("masks bearer and basic tokens", () => {
    expect(Redact.text("Bearer sk-1234567890abcdef")).toBe("Bearer ***")
    expect(Redact.text("Basic dXNlcjpwYXNzd29yZA==")).toBe("Basic ***")
  })

  test("masks prefixed api keys", () => {
    expect(Redact.text("key sk-proj-ABCDEFGHIJKLMNOP failed")).toBe("key *** failed")
  })

  test("masks sensitive query parameters", () => {
    const out = Redact.text("GET https://api.test/v1/models?api_key=supersecret&limit=1")!
    expect(out).not.toContain("supersecret")
    expect(out).toContain("limit=1")
  })

  test("truncates long text", () => {
    const out = Redact.text("x".repeat(2000))!
    expect(out.length).toBeLessThanOrEqual(501)
  })

  test("passes through undefined", () => {
    expect(Redact.text(undefined)).toBeUndefined()
  })

  test("masks sensitive header values only", () => {
    const out = Redact.headers({ Authorization: "Bearer secret-token-value", "content-type": "application/json" })!
    expect(out["content-type"]).toBe("application/json")
    expect(out["Authorization"]).not.toContain("secret-token-value")
  })

  test("redacts urls", () => {
    expect(Redact.url("https://x.test/a?token=abc&b=1")).toBe("https://x.test/a?token=***&b=1")
  })
  test("masks cookie and Ascend authorization headers in logs", () => {
    const out = Redact.text("Cookie: session=secretvalue\nascend-authorization: token-secret-value")!
    expect(out).not.toContain("secretvalue")
    expect(out).not.toContain("token-secret-value")
    expect(out).toContain("Cookie")
  })

  test("masks Ascend authorization header values", () => {
    const out = Redact.headers({ "ascend-authorization": "secret-token-value", "x-custom": "ok" })!
    expect(out["ascend-authorization"]).not.toContain("secret-token-value")
    expect(out["x-custom"]).toBe("ok")
  })

})