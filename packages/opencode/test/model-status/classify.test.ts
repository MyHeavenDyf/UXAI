import { describe, expect, test } from "bun:test"
import { ModelStatusClassify } from "../../src/model-status/classify"

const classify = ModelStatusClassify.classify

describe("ModelStatusClassify", () => {
  test("ignores aborted requests", () => {
    expect(classify({ name: "AbortError", aborted: true })).toEqual({ kind: "ignore" })
    expect(classify({ name: "MessageAbortedError" })).toEqual({ kind: "ignore" })
  })

  test("treats local network failures as network, not provider failures", () => {
    expect(classify({ code: "ECONNREFUSED" })).toEqual({ kind: "network", reasonCode: "NETWORK_ERROR" })
    expect(classify({ code: "ENOTFOUND" })).toEqual({ kind: "network", reasonCode: "NETWORK_ERROR" })
    expect(classify({ message: "fetch failed" })).toEqual({ kind: "network", reasonCode: "NETWORK_ERROR" })
    expect(classify({ message: "Cannot connect to API: Client network socket disconnected before secure TLS connection was established" })).toEqual({ kind: "network", reasonCode: "NETWORK_ERROR" })
  })

  test("classifies an incomplete response stream without treating it as a network failure", () => {
    expect(
      classify({ name: "AI_InvalidResponseDataError", message: "Response stream ended without a finish reason." }),
    ).toEqual({ kind: "stream_incomplete", reasonCode: "STREAM_INCOMPLETE" })
    expect(
      classify(
        ModelStatusClassify.extract({
          name: "StreamIncompleteError",
          data: { message: "Response stream ended without a finish reason." },
        }),
      ),
    ).toEqual({ kind: "stream_incomplete", reasonCode: "STREAM_INCOMPLETE" })
    // SDK conversion errors are not stream-incomplete; cancellation and timeouts stay separate.
    expect(
      classify({ name: "AI_InvalidResponseDataError", message: "Expected 'id' to be a string." }),
    ).toEqual({ kind: "unknown", reasonCode: "STATUS_UNKNOWN" })
    expect(classify({ name: "AbortError", aborted: true })).toEqual({ kind: "ignore" })
    expect(classify({ statusCode: 504 })).toEqual({ kind: "timeout", reasonCode: "REQUEST_TIMEOUT" })
  })

  test("explicit cancellation, auth and rate limits win over stream-incomplete text", () => {
    const message = "Response stream ended without a finish reason."
    expect(classify({ name: "AbortError", aborted: true, message })).toEqual({ kind: "ignore" })
    expect(classify({ statusCode: 503, message: "provider unavailable", cause: { name: "AbortError" } })).toEqual({
      kind: "ignore",
    })
    expect(classify({ statusCode: 401, message })).toEqual({
      kind: "definitive",
      reasonCode: "AUTH_FAILED",
      scope: "account",
    })
    expect(classify({ statusCode: 403, message: `invalid api key: ${message}` })).toEqual({
      kind: "definitive",
      reasonCode: "AUTH_FAILED",
      scope: "account",
    })
    expect(classify({ statusCode: 429, message })).toEqual({
      kind: "rate_limited",
      reasonCode: "PROVIDER_RATE_LIMITED",
      retryAfterMs: undefined,
    })
    expect(classify({ statusCode: 504, message })).toEqual({ kind: "timeout", reasonCode: "REQUEST_TIMEOUT" })
    expect(classify({ statusCode: 400, message: "invalid api key" })).toEqual({
      kind: "definitive",
      reasonCode: "AUTH_FAILED",
      scope: "account",
    })
  })

  test("nested causes use explicit precedence and recover wrapped stream-incomplete errors", () => {
    const message = "Response stream ended without a finish reason."
    expect(
      classify({ message: "wrapper", cause: { name: "AI_InvalidResponseDataError", message } }),
    ).toEqual({ kind: "stream_incomplete", reasonCode: "STREAM_INCOMPLETE" })
    expect(classify({ statusCode: 500, message })).toEqual({
      kind: "stream_incomplete",
      reasonCode: "STREAM_INCOMPLETE",
    })
    expect(classify({ statusCode: 500, message, cause: { statusCode: 401, message: "unauthorized" } })).toEqual({
      kind: "definitive",
      reasonCode: "AUTH_FAILED",
      scope: "account",
    })
    expect(
      classify({ statusCode: 500, message: "server error", cause: { message } }),
    ).toEqual({ kind: "stream_incomplete", reasonCode: "STREAM_INCOMPLETE" })
    expect(
      classify({ statusCode: 500, message: "server is overloaded", cause: { message } }),
    ).toEqual({ kind: "busy", reasonCode: "PROVIDER_BUSY" })
    expect(
      classify({ message: "wrapper", cause: { name: "AbortError", message } }),
    ).toEqual({ kind: "ignore" })
  })

  test("classifies timeouts", () => {
    expect(classify({ code: "ETIMEDOUT" })).toEqual({ kind: "timeout", reasonCode: "REQUEST_TIMEOUT" })
    expect(classify({ statusCode: 408 })).toEqual({ kind: "timeout", reasonCode: "REQUEST_TIMEOUT" })
    expect(classify({ message: "request timed out" })).toEqual({ kind: "timeout", reasonCode: "REQUEST_TIMEOUT" })
  })

  test("classifies definitive errors with scope", () => {
    expect(classify({ statusCode: 401 })).toEqual({ kind: "definitive", reasonCode: "AUTH_FAILED", scope: "account" })
    expect(classify({ statusCode: 402 })).toEqual({
      kind: "definitive",
      reasonCode: "QUOTA_EXHAUSTED",
      scope: "account",
    })
  })

  test("403 / 404 are only definitive when the provider says the model is the problem", () => {
    expect(classify({ statusCode: 403, responseBody: '{"error":{"message":"no access to model gpt-4"}}' })).toEqual({
      kind: "definitive",
      reasonCode: "MODEL_ACCESS_DENIED",
      scope: "model",
    })
    expect(classify({ statusCode: 404, message: "The model `glm-5.2` does not exist" })).toEqual({
      kind: "definitive",
      reasonCode: "MODEL_NOT_FOUND",
      scope: "model",
    })
    // WAF / 区域封禁 / baseURL 配错：没有模型级证据，不能钉死成红色。
    expect(classify({ statusCode: 403, message: "Forbidden" })).toEqual({
      kind: "transient",
      reasonCode: "PROVIDER_ERROR_TRANSIENT",
    })
    expect(classify({ statusCode: 404, message: "Not Found" })).toEqual({
      kind: "transient",
      reasonCode: "PROVIDER_ERROR_TRANSIENT",
    })
  })

  test("403 becomes an auth failure only with explicit credential evidence", () => {
    expect(classify({ statusCode: 403, responseBody: '{"error":{"message":"invalid api key provided"}}' })).toEqual({
      kind: "definitive",
      reasonCode: "AUTH_FAILED",
      scope: "account",
    })
    // 裸 Unauthorized / Forbidden 常见于 WAF、区域限制、key 缺少列表权限：不能标红。
    expect(classify({ statusCode: 403, message: "Unauthorized" })).toEqual({
      kind: "transient",
      reasonCode: "PROVIDER_ERROR_TRANSIENT",
    })
  })

  test("gateway timeouts are timeouts, not transient provider errors", () => {
    expect(classify({ statusCode: 504 })).toEqual({ kind: "timeout", reasonCode: "REQUEST_TIMEOUT" })
  })

  test("separates concurrent rate limiting from exhausted quota", () => {
    expect(classify({ statusCode: 429, responseHeaders: { "retry-after": "30" } })).toEqual({
      kind: "rate_limited",
      reasonCode: "PROVIDER_RATE_LIMITED",
      retryAfterMs: 30_000,
    })
    expect(
      classify({ statusCode: 429, responseBody: '{"error":{"code":"insufficient_quota"}}' }),
    ).toEqual({ kind: "definitive", reasonCode: "QUOTA_EXHAUSTED", scope: "account" })
    expect(classify({ statusCode: 429, message: "billing hard limit reached" })).toEqual({
      kind: "definitive",
      reasonCode: "QUOTA_EXHAUSTED",
      scope: "account",
    })
  })

  test("business codes and trusted business text take priority over generic HTTP status", () => {
    expect(classify({ statusCode: 429, message: "已超出今日调用次数" })).toEqual({
      kind: "definitive",
      reasonCode: "QUOTA_EXHAUSTED",
      scope: "account",
    })
    expect(classify({ statusCode: 429, message: "已达到每小时请求上限" })).toEqual({
      kind: "rate_limited",
      reasonCode: "PROVIDER_RATE_LIMITED",
      retryAfterMs: undefined,
    })
    expect(classify({ statusCode: 429, message: "当前模型未开通" })).toEqual({
      kind: "definitive",
      reasonCode: "MODEL_ACCESS_DENIED",
      scope: "model",
    })
    expect(classify({ statusCode: 429, responseBody: '{"code":"daily_limit_exceeded"}' })).toEqual({
      kind: "definitive",
      reasonCode: "QUOTA_EXHAUSTED",
      scope: "account",
    })
    expect(classify({ statusCode: 400, message: "上下文长度超出限制" })).toEqual({
      kind: "unknown",
      reasonCode: "STATUS_UNKNOWN",
    })
    expect(classify({ statusCode: 503, message: "服务正在维护" })).toEqual({
      kind: "busy",
      reasonCode: "PROVIDER_BUSY",
    })
    expect(classify({ statusCode: 404, message: "Model not found" })).toEqual({
      kind: "definitive",
      reasonCode: "MODEL_NOT_FOUND",
      scope: "model",
    })
    expect(classify({ statusCode: 200, message: "当前租户未开通此服务" })).toEqual({
      kind: "definitive",
      reasonCode: "MODEL_ACCESS_DENIED",
      scope: "model",
    })
    expect(classify({ statusCode: 200, responseBody: '{"code":"insufficient_quota"}' })).toEqual({
      kind: "definitive",
      reasonCode: "QUOTA_EXHAUSTED",
      scope: "account",
    })
  })

  test("classifies provider 5xx as transient unless explicitly busy", () => {
    expect(classify({ statusCode: 500 })).toEqual({ kind: "transient", reasonCode: "PROVIDER_ERROR_TRANSIENT" })
    expect(classify({ statusCode: 503, message: "server is overloaded" })).toEqual({
      kind: "busy",
      reasonCode: "PROVIDER_BUSY",
    })
  })

  test("falls back to unknown", () => {
    expect(classify({ message: "something odd happened" })).toEqual({ kind: "unknown", reasonCode: "STATUS_UNKNOWN" })
  })

  test("parses retry-after in both formats", () => {
    const now = Date.UTC(2026, 0, 1, 0, 0, 0)
    expect(ModelStatusClassify.retryAfterMs({ "retry-after-ms": "1500" }, now)).toBe(1500)
    expect(ModelStatusClassify.retryAfterMs({ "Retry-After": "2" }, now)).toBe(2000)
    expect(ModelStatusClassify.retryAfterMs({ "retry-after": "Fri, 01 Jan 2026 00:00:10 GMT" }, now)).toBe(10_000)
    expect(ModelStatusClassify.retryAfterMs({ "retry-after": "nonsense" }, now)).toBeUndefined()
    expect(ModelStatusClassify.retryAfterMs(undefined, now)).toBeUndefined()
  })

  test("extracts fields from AI SDK and internal named errors", () => {
    const apiCallError = {
      name: "AI_APICallError",
      statusCode: 429,
      responseHeaders: { "retry-after": "5" },
      responseBody: "{}",
      message: "Too Many Requests",
    }
    expect(ModelStatusClassify.extract(apiCallError)).toMatchObject({ statusCode: 429, code: undefined })

    const named = { name: "APIError", data: { statusCode: 401, message: "unauthorized", responseBody: "nope" } }
    expect(ModelStatusClassify.extract(named)).toMatchObject({ statusCode: 401, message: "unauthorized" })

    const fetchError = { name: "TypeError", message: "fetch failed", cause: { code: "ECONNREFUSED" } }
    expect(ModelStatusClassify.extract(fetchError).code).toBe("ECONNREFUSED")
  })

  test("Chinese technical messages keep their code-based classification", () => {
    expect(classify({ message: "模型连接超时，请重试", code: "ETIMEDOUT" })).toEqual({
      kind: "timeout",
      reasonCode: "REQUEST_TIMEOUT",
    })
    expect(classify({ message: "连接被重置，请重试", code: "ECONNRESET" })).toEqual({
      kind: "network",
      reasonCode: "NETWORK_ERROR",
    })
    expect(
      classify({
        statusCode: 429,
        responseBody: '{"data":{"error":{"code":"insufficient_quota"}}}',
      }),
    ).toEqual({
      kind: "definitive",
      reasonCode: "QUOTA_EXHAUSTED",
      scope: "account",
    })
  })

  test("extracts structured codes from nested data and metadata", () => {
    expect(
      ModelStatusClassify.extract({
        name: "APIError",
        data: { message: "调用失败", code: "insufficient_quota", statusCode: 200 },
      }),
    ).toMatchObject({ code: "insufficient_quota", statusCode: 200 })
    expect(
      ModelStatusClassify.extract({
        name: "UnknownError",
        data: { metadata: { reasonCode: "model_maintenance" } },
      }).code,
    ).toBe("model_maintenance")
  })

  test("local failures are not provider failures", () => {
    expect(ModelStatusClassify.isLocalFailure(classify({ code: "ENOTFOUND" }))).toBe(true)
    expect(ModelStatusClassify.isLocalFailure(classify({ statusCode: 500 }))).toBe(false)
  })

  test("401 stays conservative and follows explicit model evidence", () => {
    expect(classify({ statusCode: 401, message: "Unauthorized" })).toEqual({
      kind: "definitive",
      reasonCode: "AUTH_FAILED",
      scope: "account",
    })
    expect(
      classify({
        statusCode: 401,
        responseBody: '{"error":{"message":"该模型今日暂停服务，请联系管理员"}}',
      }),
    ).toEqual({ kind: "busy", reasonCode: "PROVIDER_BUSY" })
    expect(
      classify({
        statusCode: 401,
        responseBody: '{"error":{"message":"当前账号没有使用该模型的权限"}}',
      }),
    ).toEqual({ kind: "definitive", reasonCode: "MODEL_ACCESS_DENIED", scope: "model" })
    expect(classify({ statusCode: 401, message: "Invalid API Key" })).toEqual({
      kind: "definitive",
      reasonCode: "AUTH_FAILED",
      scope: "account",
    })
  })

  test("provider session expiry is not treated as an OctoAgent login expiry", () => {
    expect(
      classify({
        statusCode: 401,
        responseBody: '{"error":{"code":"session_expired","message":"token expired"}}',
      }),
    ).toEqual({ kind: "definitive", reasonCode: "AUTH_FAILED", scope: "account" })
    expect(
      classify({
        statusCode: 401,
        responseBody: '{"error":{"code":"session_expired","message":"当前账号没有使用该模型的权限"}}',
      }),
    ).toEqual({ kind: "definitive", reasonCode: "MODEL_ACCESS_DENIED", scope: "model" })
  })

  test("dedicated auth codes are not hidden by a generic busy text", () => {
    expect(
      classify({
        statusCode: 401,
        responseBody: '{"error":{"code":"invalid_api_key","message":"service busy"}}',
      }),
    ).toEqual({ kind: "definitive", reasonCode: "AUTH_FAILED", scope: "account" })
  })

  test("generic auth and permission codes defer to concrete model evidence", () => {
    expect(
      classify({
        statusCode: 401,
        responseBody: '{"error":{"type":"authentication_error","message":"当前账号没有使用该模型的权限"}}',
      }),
    ).toEqual({ kind: "definitive", reasonCode: "MODEL_ACCESS_DENIED", scope: "model" })
    expect(
      classify({
        statusCode: 403,
        responseBody:
          '{"error":{"code":"permission_denied","message":"You do not have permission to access this model"}}',
      }),
    ).toEqual({ kind: "definitive", reasonCode: "MODEL_ACCESS_DENIED", scope: "model" })
    expect(
      classify({
        statusCode: 403,
        responseBody:
          '{"error":{"code":"permission_denied","message":"Permission denied: cannot read attachment"}}',
      }),
    ).toEqual({ kind: "transient", reasonCode: "PROVIDER_ERROR_TRANSIENT" })
    expect(
      classify({
        statusCode: 401,
        responseBody: '{"error":{"type":"authentication_error","message":"Incorrect API key provided"}}',
      }),
    ).toEqual({ kind: "definitive", reasonCode: "AUTH_FAILED", scope: "account" })
  })

  test("octo session expiry keeps dedicated auth evidence", () => {
    expect(
      classify({
        statusCode: 401,
        responseBody: '{"error":{"code":"octo_session_expired","message":"OctoAgent 登录已失效"}}',
      }),
    ).toEqual({ kind: "definitive", reasonCode: "AUTH_FAILED", scope: "account" })
  })

  test("file and tool permission failures do not mark the model unavailable", () => {
    for (const message of [
      "Permission denied: cannot read attachment",
      "Permission denied: cannot read model_config.json",
      "无权读取当前目录",
    ]) {
      expect(classify({ statusCode: 403, message })).toEqual({
        kind: "transient",
        reasonCode: "PROVIDER_ERROR_TRANSIENT",
      })
    }
    expect(classify({ statusCode: 403, message: "当前账号没有该模型的使用权限" })).toEqual({
      kind: "definitive",
      reasonCode: "MODEL_ACCESS_DENIED",
      scope: "model",
    })
    expect(classify({ statusCode: 403, message: "You do not have permission to access this model" })).toEqual({
      kind: "definitive",
      reasonCode: "MODEL_ACCESS_DENIED",
      scope: "model",
    })
  })
})
