import { describe, expect, test } from "bun:test"
import {
  classifyBusinessError,
  parseMetadataRetryAt,
  parseRetryAfterAt,
  parseRetryAfterMs,
  sanitizeErrorText,
} from "../src/error-business"

const receivedAt = 1700000000000

describe("error-business retry time parsing", () => {
  test("resolves relative seconds and milliseconds against the first receipt time", () => {
    expect(parseMetadataRetryAt({ retryAfter: 60 }, receivedAt)).toEqual({
      retryAt: 1700000060000,
      retryAfterMs: 60000,
    })
    expect(parseMetadataRetryAt({ retryAfterMs: 60000 }, receivedAt)).toEqual({
      retryAt: 1700000060000,
      retryAfterMs: 60000,
    })
    expect(parseMetadataRetryAt({ retryAfter: "60" }, receivedAt).retryAt).toBe(1700000060000)
    expect(parseMetadataRetryAt({ retryAfterMs: "60000" }, receivedAt).retryAt).toBe(1700000060000)
  })

  test("accepts absolute second/millisecond timestamps and ISO/HTTP dates", () => {
    expect(parseMetadataRetryAt({ retryAt: 1700000060 }, receivedAt).retryAt).toBe(1700000060000)
    expect(parseMetadataRetryAt({ retryAt: 1700000060000 }, receivedAt).retryAt).toBe(1700000060000)
    expect(parseMetadataRetryAt({ retryAt: "1700000060" }, receivedAt).retryAt).toBe(1700000060000)
    expect(parseMetadataRetryAt({ retryAt: "1700000060000" }, receivedAt).retryAt).toBe(1700000060000)
    const iso = "2026-12-23T09:00:00Z"
    expect(parseMetadataRetryAt({ retryAt: iso }, receivedAt).retryAt).toBe(Date.parse(iso))
    expect(parseMetadataRetryAt({ retryAfter: iso }, receivedAt).retryAt).toBe(Date.parse(iso))
    const http = new Date(receivedAt + 30_000).toUTCString()
    expect(parseMetadataRetryAt({ retryAt: http }, receivedAt).retryAt).toBe(Date.parse(http))
    expect(parseMetadataRetryAt({ retryAfter: http }, receivedAt).retryAt).toBe(Date.parse(http))
  })

  test("keeps expired absolute times and ignores invalid values", () => {
    expect(parseMetadataRetryAt({ retryAt: 1700000000 }, receivedAt).retryAt).toBe(1700000000000)
    expect(parseMetadataRetryAt({ retryAfter: "not-a-date" }, receivedAt)).toEqual({})
    expect(parseMetadataRetryAt({ retryAfterMs: "60000ms" }, receivedAt)).toEqual({})
    expect(parseMetadataRetryAt({ retryAt: "2026-12-23T09:00:00Z-bad" }, receivedAt)).toEqual({})
    expect(parseMetadataRetryAt({ retryAfter: -1 }, receivedAt)).toEqual({})
  })

  test("parses Retry-After headers with standard seconds, HTTP-date and retry-after-ms", () => {
    expect(parseRetryAfterAt({ "Retry-After": "60" }, receivedAt)).toBe(receivedAt + 60000)
    expect(parseRetryAfterAt({ "retry-after-ms": "1500" }, receivedAt)).toBe(receivedAt + 1500)
    const date = new Date(receivedAt + 30000).toUTCString()
    expect(parseRetryAfterAt({ "retry-after": date }, receivedAt)).toBe(Date.parse(date))
    expect(parseRetryAfterMs({ "retry-after": "60" }, receivedAt)).toBe(60000)
    expect(parseRetryAfterMs({ "retry-after-ms": "1500" }, receivedAt)).toBe(1500)
    expect(parseRetryAfterAt({ "retry-after": "not-a-date" }, receivedAt)).toBeUndefined()
    expect(parseRetryAfterAt({ "retry-after": "2026-12-23T09:00:00Z" }, receivedAt)).toBe(
      Date.parse("2026-12-23T09:00:00Z"),
    )
  })
})

describe("error-business structured extraction", () => {
  test("extracts nested responseBody data.error code, type, message and detail", () => {
    const quota = classifyBusinessError(
      {
        name: "APIError",
        data: {
          message: "Failed to process successful response",
          statusCode: 200,
          responseBody: JSON.stringify({
            data: { error: { code: "insufficient_quota", message: "余额不足" } },
          }),
        },
      },
      { receivedAt },
    )
    expect(quota?.reason).toBe("quota")
    expect(quota?.source).toBe("code")

    const permission = classifyBusinessError(
      {
        name: "APIError",
        data: {
          message: "wrapper",
          statusCode: 200,
          responseBody: JSON.stringify({
            data: { error: { type: "model_access_denied", message: "权限不足" } },
          }),
        },
      },
      { receivedAt },
    )
    expect(permission?.reason).toBe("permission")

    const detail = classifyBusinessError(
      {
        name: "APIError",
        data: {
          message: "wrapper",
          responseBody: JSON.stringify({
            data: { error: { detail: "已超出今日调用次数" } },
          }),
        },
      },
      { receivedAt },
    )
    expect(detail?.reason).toBe("daily_limit")
  })

  test("HTTP 429 with nested insufficient_quota stays quota, not minute limit", () => {
    const result = classifyBusinessError(
      {
        name: "APIError",
        data: {
          statusCode: 429,
          message: "rate limit",
          responseBody: JSON.stringify({ data: { error: { code: "insufficient_quota" } } }),
        },
      },
      { receivedAt },
    )
    expect(result?.reason).toBe("quota")
  })

  test("keeps unknown Chinese display fallback distinct from technical evidence", () => {
    const fallback = classifyBusinessError(
      { name: "ModelRoutingIdleTimeout", message: "模型无响应，生成已中断，请重试或手动选择模型", code: "ETIMEDOUT" },
      { receivedAt },
    )
    expect(fallback?.reason).toBe("business")
    expect(fallback?.source).toBe("fallback")
  })
})

describe("error-business text safety", () => {
  test("redacts sensitive JSON and request headers while keeping safe Chinese copy", () => {
    const json = sanitizeErrorText('调用失败 {"token":"SAMPLE_ONLY"}')
    expect(json).not.toContain("SAMPLE_ONLY")
    expect(json).toContain("调用失败")

    const basic = sanitizeErrorText("请求失败 Authorization: Basic SAMPLE_ONLY")
    expect(basic).not.toContain("SAMPLE_ONLY")
    expect(basic).toContain("请求失败")

    const cookie = sanitizeErrorText("请求失败 Cookie: a=one; b=SAMPLE_ONLY")
    expect(cookie).not.toContain("SAMPLE_ONLY")
    expect(cookie).toContain("请求失败")

    expect(sanitizeErrorText("已超出今日调用次数")).toBe("已超出今日调用次数")
  })

  test("rejects raw HTML, raw JSON, stack traces and internal paths", () => {
    expect(sanitizeErrorText("<html><body>blocked</body></html>")).toBe("")
    expect(sanitizeErrorText('{"error":{"message":"quota"}}')).toBe("")
    expect(sanitizeErrorText("at handler (/Users/test/app.ts:12:3)")).toBe("")
    expect(sanitizeErrorText("failed at /Users/test/app.ts")).toBe("")
  })
})
