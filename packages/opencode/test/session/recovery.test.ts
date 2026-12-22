import { describe, expect, test } from "bun:test"
import { SessionRecovery } from "../../src/session/recovery"

const base = {
  aborted: false,
  committed: false,
  streamIncomplete: true,
  streamIncompleteRetries: 0,
  maxStreamIncompleteRetries: 1,
}

describe("session.recovery.continue safety", () => {
  const text = [{ type: "text", text: "partial" }]
  const api = (data: Record<string, unknown>) => ({ name: "APIError", data })

  test("blocks deterministic auth, permission, quota and policy errors even with partial text", () => {
    expect(SessionRecovery.canContinueAssistant(api({ message: "unauthorized", statusCode: 401 }), text)).toBe(false)
    expect(SessionRecovery.canContinueAssistant(api({ message: "payment required", statusCode: 402 }), text)).toBe(false)
    expect(SessionRecovery.canContinueAssistant(api({ message: "forbidden", statusCode: 403 }), text)).toBe(false)
    expect(
      SessionRecovery.canContinueAssistant(
        api({ message: "insufficient_quota", statusCode: 429, responseBody: '{"error":{"code":"insufficient_quota"}}' }),
        text,
      ),
    ).toBe(false)
    expect(
      SessionRecovery.canContinueAssistant(api({ message: "content policy violation", statusCode: 400 }), text),
    ).toBe(false)
    expect(SessionRecovery.canContinueAssistant({ name: "ProviderAuthError", data: {} }, text)).toBe(false)
    expect(SessionRecovery.canContinueAssistant({ name: "ContentFilterError", data: {} }, text)).toBe(false)
    for (const message of ["超出每日限制", "当前模型无权限", "API Key 无效", "内容安全限制", "上下文超限"]) {
      expect(SessionRecovery.canContinueAssistant(api({ message, statusCode: 429 }), text)).toBe(false)
    }
  })

  test("allows safe partial continue for ordinary rate limits and 5xx", () => {
    expect(
      SessionRecovery.canContinueAssistant(api({ message: "rate limit", statusCode: 429 }), text),
    ).toBe(true)
    expect(
      SessionRecovery.canContinueAssistant(api({ message: "service unavailable", statusCode: 503 }), text),
    ).toBe(true)
    expect(
      SessionRecovery.canContinueAssistant(api({ message: "模型凭证已变更，请重试" }), text),
    ).toBe(true)
    for (const message of ["超出分钟限制", "超出并发限制", "服务繁忙"]) {
      expect(SessionRecovery.canContinueAssistant(api({ message, statusCode: 429 }), text)).toBe(true)
    }
  })

  test("uses one category budget across retries and blocks generic 500", () => {
    expect(SessionRecovery.maxExtraRetries(api({ message: "rate limit", statusCode: 429 }))).toBe(2)
    expect(SessionRecovery.maxExtraRetries(api({ message: "service unavailable", statusCode: 503 }))).toBe(2)
    expect(SessionRecovery.maxExtraRetries(api({ message: "Internal server error", statusCode: 500 }))).toBe(0)
    expect(
      SessionRecovery.maxExtraRetries(api({ message: "system cpu overloaded", statusCode: 500 })),
    ).toBe(2)
    expect(SessionRecovery.maxExtraRetries(api({ message: "unauthorized", statusCode: 401 }))).toBe(0)
    expect(SessionRecovery.maxExtraRetries({ name: "StreamIncompleteError", data: {} })).toBe(1)
  })
})

describe("session.recovery.manualRecoveryDecision", () => {
  test("allows an uncommitted stream-incomplete retry within its category budget", () => {
    expect(SessionRecovery.manualRecoveryDecision(base)).toEqual({ retry: true, observation: "retry" })
  })

  test("does not replay after any committed progress, including generic errors", () => {
    expect(SessionRecovery.manualRecoveryDecision({ ...base, committed: true, streamIncomplete: false })).toEqual({
      retry: false,
      observation: "blocked_progress",
    })
  })

  test("stops stream-incomplete retries when the category budget is exhausted", () => {
    expect(
      SessionRecovery.manualRecoveryDecision({ ...base, streamIncompleteRetries: 1 }),
    ).toEqual({ retry: false, observation: "exhausted" })
  })

  test("keeps a shared budget after switching to a generic error", () => {
    expect(
      SessionRecovery.manualRecoveryDecision({ ...base, streamIncomplete: false, streamIncompleteRetries: 1 }),
    ).toEqual({ retry: false, observation: "exhausted" })
    expect(SessionRecovery.manualRecoveryDecision({ ...base, streamIncomplete: false })).toEqual({ retry: true })
  })

  test("never retries after user cancellation", () => {
    expect(SessionRecovery.manualRecoveryDecision({ ...base, aborted: true })).toEqual({
      retry: false,
      observation: "cancelled",
    })
    expect(
      SessionRecovery.manualRecoveryDecision({ ...base, aborted: true, streamIncomplete: false }),
    ).toEqual({ retry: false })
  })
})
