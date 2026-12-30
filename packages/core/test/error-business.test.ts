import { describe, expect, test } from "bun:test"
import {
  classifyBusinessError,
  extractErrorSignal,
  isNetworkErrorCode,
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

  test("generic unauthorized code does not hide explicit model permission text", () => {
    const result = classifyBusinessError(
      {
        name: "APIError",
        data: {
          statusCode: 401,
          responseBody: JSON.stringify({
            error: { code: "unauthorized", message: "当前账号没有使用该模型的权限" },
          }),
        },
      },
      { receivedAt },
    )
    expect(result?.reason).toBe("permission")
    expect(result?.matchedText).toBe("当前账号没有使用该模型的权限")

    const english = classifyBusinessError(
      {
        name: "APIError",
        data: {
          statusCode: 401,
          message: "You do not have permission to access this model",
        },
      },
      { receivedAt },
    )
    expect(english?.reason).toBe("permission")

    const sessionExpired = classifyBusinessError(
      {
        name: "APIError",
        data: {
          statusCode: 401,
          responseBody: JSON.stringify({
            error: { code: "session_expired", message: "当前账号没有使用该模型的权限" },
          }),
        },
      },
      { receivedAt },
    )
    expect(sessionExpired?.reason).toBe("permission")
  })

  test("extracts metadata causeCode and failureCategory for converted provider errors", () => {
    const signal = extractErrorSignal({
      name: "APIError",
      data: {
        message: "连接中断",
        statusCode: 200,
        isRetryable: true,
        metadata: {
          causeCode: "ECONNRESET",
          causeMessage: "连接中断",
          errorMessage: "Failed to process successful response",
          failureCategory: "connection_reset",
        },
      },
    })
    expect(signal.codes).toContain("ECONNRESET")
    expect(signal.failureCategory).toBe("connection_reset")
    expect(isNetworkErrorCode("ECONNRESET")).toBe(true)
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

  test("metadata retryAt wins over a relative Retry-After header", () => {
    const signal = extractErrorSignal(
      {
        name: "APIError",
        data: {
          message: "超出分钟限制",
          statusCode: 429,
          responseHeaders: { "retry-after": "60" },
          metadata: { retryAt: "1700000060000" },
        },
      },
      { receivedAt: 1700000030000 },
    )
    expect(signal.retryAt).toBe(1700000060000)
    expect(signal.retryAfterMs).toBe(30000)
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

  test("drops complex multi-field authentication headers instead of leaking fields", () => {
    const digest = sanitizeErrorText(
      '请求失败 Authorization: Digest username="Mufasa", realm="test", nonce="abc", response="def"',
    )
    expect(digest).toBe("")
    expect(sanitizeErrorText("请求失败 access_token=SAMPLE_ONLY")).not.toContain("SAMPLE_ONLY")
    expect(sanitizeErrorText("请求失败 x-api-key: SAMPLE_ONLY")).not.toContain("SAMPLE_ONLY")
  })

  test("rejects raw HTML, raw JSON, stack traces and internal paths", () => {
    expect(sanitizeErrorText("<html><body>blocked</body></html>")).toBe("")
    expect(sanitizeErrorText('{"error":{"message":"quota"}}')).toBe("")
    expect(sanitizeErrorText("at handler (/Users/test/app.ts:12:3)")).toBe("")
    expect(sanitizeErrorText("failed at /Users/test/app.ts")).toBe("")
  })

  test("redacts natural-language credential echoes including non-standard key formats", () => {
    const provided = sanitizeErrorText("Incorrect API key provided: DEMO_CREDENTIAL_123456")
    expect(provided).not.toContain("DEMO_CREDENTIAL_123456")
    expect(provided).toContain("Incorrect API key provided")

    const assigned = sanitizeErrorText("Your API key is DEMO_CREDENTIAL_123456")
    expect(assigned).not.toContain("DEMO_CREDENTIAL_123456")

    expect(sanitizeErrorText("Token 已过期")).toBe("Token 已过期")
  })
})

describe("error-business auth, permission and HTTP classification", () => {
  const api = (data: Record<string, unknown>) => ({ name: "APIError", data })

  test("401 without evidence is a neutral authentication failure, not an OctoAgent login expiry", () => {
    const result = classifyBusinessError(api({ statusCode: 401, message: "Unauthorized" }), { receivedAt })
    expect(result?.reason).toBe("auth_failed")
    expect(result?.source).toBe("status")
  })

  test("401 surfaces model permission, paused service and invalid key evidence", () => {
    expect(
      classifyBusinessError(
        api({
          statusCode: 401,
          responseBody: JSON.stringify({ error: { message: "当前账号没有使用该模型的权限" } }),
        }),
        { receivedAt },
      ),
    ).toMatchObject({ reason: "permission", source: "text" })

    expect(
      classifyBusinessError(
        api({
          statusCode: 401,
          responseBody: JSON.stringify({ error: { message: "该模型今日暂停服务，请联系管理员" } }),
        }),
        { receivedAt },
      ),
    ).toMatchObject({ reason: "model_maintenance", source: "text" })

    expect(
      classifyBusinessError(api({ statusCode: 401, message: "Invalid API Key" }), { receivedAt }),
    ).toMatchObject({ reason: "auth_key" })
  })

  test("only explicit OctoAgent login-session evidence maps to auth_login", () => {
    expect(
      classifyBusinessError(
        { name: "APIError", data: { statusCode: 401, message: "OctoAgent 登录已失效，请重新登录" } },
        { receivedAt },
      ),
    ).toMatchObject({ reason: "auth_login", source: "text" })

    expect(
      classifyBusinessError({ statusCode: 401, error: { code: "octo_session_expired" } }, { receivedAt })?.reason,
    ).toBe("auth_login")

    expect(
      classifyBusinessError({ statusCode: 401, message: "OctoAgent 请重新登录" }, { receivedAt })?.reason,
    ).toBe("auth_login")

    expect(
      classifyBusinessError(
        api({ statusCode: 401, message: "Token expired", metadata: { code: "session_expired" } }),
        { receivedAt },
      )?.reason,
    ).toBe("auth_failed")
  })

  test("explicit OctoAgent login wording covers English and direct re-login prompts", () => {
    for (const message of [
      "OctoAgent 登录已过期，请重新登录",
      "请重新登录 OctoAgent",
      "OctoAgent login expired",
    ]) {
      expect(
        classifyBusinessError(api({ statusCode: 401, message }), { receivedAt })?.reason,
        message,
      ).toBe("auth_login")
    }
  })

  test("third-party login wording never triggers OctoAgent re-login", () => {
    for (const message of [
      "OctoAgent 调用第三方服务登录失败，请重新登录第三方服务",
      "OctoAgent 调用模型网关认证失败",
      "第三方服务登录已过期",
      "模型服务身份认证失败",
      "来源不明确的请重新登录",
      "Unauthorized",
    ]) {
      const result = classifyBusinessError(api({ statusCode: 401, message }), { receivedAt })
      expect(result?.reason, message).toBe("auth_failed")
      expect(result?.reason, message).not.toBe("auth_login")
    }
  })

  test("unattributed login wording never triggers OctoAgent re-login", () => {
    for (const message of [
      "登录已失效，请重新登录",
      "第三方服务登录已过期，请重新登录",
      "网关登录失效，请重新登录",
      "请重新登录",
    ]) {
      expect(
        classifyBusinessError(api({ statusCode: 401, message }), { receivedAt })?.reason,
        message,
      ).toBe("auth_failed")
    }
  })

  test("generic auth and permission codes defer to concrete business text", () => {
    expect(
      classifyBusinessError(
        { statusCode: 401, error: { type: "authentication_error", message: "当前账号没有使用该模型的权限" } },
        { receivedAt },
      ),
    ).toMatchObject({ reason: "permission", source: "text" })

    expect(
      classifyBusinessError(
        { statusCode: 401, error: { type: "authentication_error", message: "Authentication failed: You do not have permission to access this model" } },
        { receivedAt },
      ),
    ).toMatchObject({ reason: "permission", source: "text" })

    expect(
      classifyBusinessError(
        {
          statusCode: 403,
          error: { code: "permission_denied", message: "You do not have permission to access this model" },
        },
        { receivedAt },
      ),
    ).toMatchObject({ reason: "permission", source: "text" })

    expect(
      classifyBusinessError(
        { statusCode: 403, error: { code: "permission_denied", message: "Permission denied: cannot read attachment" } },
        { receivedAt },
      )?.reason,
    ).toBe("access_denied")

    expect(
      classifyBusinessError(
        { statusCode: 401, error: { type: "authentication_error", message: "Incorrect API key provided" } },
        { receivedAt },
      )?.reason,
    ).toBe("auth_key")
  })

  test("generic auth prefixes do not hide concrete model business reasons", () => {
    expect(
      classifyBusinessError(
        { statusCode: 401, error: { type: "authentication_error", message: "认证失败：该模型今日暂停服务" } },
        { receivedAt },
      ),
    ).toMatchObject({ reason: "model_maintenance", source: "text" })

    expect(
      classifyBusinessError(
        { statusCode: 401, error: { type: "authentication_error", message: "认证失败：已达到今日调用上限" } },
        { receivedAt },
      ),
    ).toMatchObject({ reason: "daily_limit", source: "text" })

    expect(
      classifyBusinessError(
        { statusCode: 401, error: { type: "authentication_error", message: "认证失败：当前模型未开通" } },
        { receivedAt },
      ),
    ).toMatchObject({ reason: "model_unavailable", source: "text" })

    expect(
      classifyBusinessError(
        { statusCode: 401, error: { type: "authentication_error", message: "Authentication failed: model access denied" } },
        { receivedAt },
      ),
    ).toMatchObject({ reason: "permission", source: "text" })
  })

  test("403 distinguishes generic access denial, file permission and model permission", () => {
    expect(classifyBusinessError(api({ statusCode: 403, message: "Forbidden" }), { receivedAt })?.reason).toBe(
      "access_denied",
    )
    expect(
      classifyBusinessError(api({ statusCode: 403, message: "Permission denied: cannot read attachment" }), {
        receivedAt,
      })?.reason,
    ).toBe("access_denied")
    expect(
      classifyBusinessError(api({ statusCode: 403, message: "Permission denied: cannot read model_config.json" }), {
        receivedAt,
      })?.reason,
    ).toBe("access_denied")
    expect(
      classifyBusinessError(api({ statusCode: 403, message: "无权读取当前目录" }), { receivedAt })?.reason,
    ).toBe("access_denied")
    expect(
      classifyBusinessError(api({ statusCode: 403, message: "当前账号没有该模型的使用权限" }), { receivedAt })
        ?.reason,
    ).toBe("permission")
    expect(
      classifyBusinessError(api({ statusCode: 403, message: "You do not have permission to access this model" }), {
        receivedAt,
      })?.reason,
    ).toBe("permission")
  })

  test("404, 429, 503 and 504 keep the concrete reason", () => {
    expect(classifyBusinessError(api({ statusCode: 404, message: "Model not found" }), { receivedAt })?.reason).toBe(
      "model_retired",
    )
    expect(classifyBusinessError(api({ statusCode: 429, message: "超出分钟限制" }), { receivedAt })?.reason).toBe(
      "minute_limit",
    )
    expect(classifyBusinessError(api({ statusCode: 429, message: "TPM 超限" }), { receivedAt })?.reason).toBe(
      "minute_limit",
    )
    expect(
      classifyBusinessError(api({ statusCode: 429, message: "已超出今日调用次数" }), { receivedAt })?.reason,
    ).toBe("daily_limit")
    expect(
      classifyBusinessError(
        api({ statusCode: 429, message: "Too Many Requests", responseBody: '{"error":{"code":"daily_limit_exceeded"}}' }),
        { receivedAt },
      )?.reason,
    ).toBe("daily_limit")
    expect(
      classifyBusinessError(api({ statusCode: 503, message: "system cpu overloaded" }), { receivedAt })?.reason,
    ).toBe("busy")
    expect(classifyBusinessError(api({ statusCode: 504, message: "Gateway Timeout" }), { receivedAt })?.reason).toBe(
      "timeout",
    )
  })

  test("HTTP 200 embedded business codes still classify", () => {
    expect(
      classifyBusinessError(
        api({ statusCode: 200, responseBody: '{"error":{"code":"daily_limit_exceeded","message":"Too Many Requests"}}' }),
        { receivedAt },
      ),
    ).toMatchObject({ reason: "daily_limit", source: "code" })
  })
})
