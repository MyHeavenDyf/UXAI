import { describe, expect, test } from "bun:test"
import {
  classifyErrorPresentation,
  friendlyErrorMessage,
  isDeterministicError,
  isRecoveryContinuing,
  latestAssistantError,
  recoveryStatusMessage,
  resolveErrorPresentation,
} from "./error-presentation"

const text = [{ type: "text", text: "partial" }]
const completedTool = [{ type: "tool", state: { status: "completed" } }]
const failedTool = [{ type: "tool", state: { status: "error", metadata: { resultUnknown: false } } }]
const unknownTool = [{ type: "tool", state: { status: "error", metadata: { resultUnknown: true } } }]
const interruptedTool = [
  {
    type: "tool",
    state: {
      status: "error",
      input: {},
      raw: "",
      error: "Tool execution aborted",
      metadata: { interrupted: true },
    },
  },
]

function api(data: Record<string, unknown>, name = "APIError") {
  return { name, data }
}

describe("error-presentation", () => {
  test("only the latest assistant error is considered", () => {
    expect(latestAssistantError([{ error: { name: "APIError" } }, { error: undefined }])).toBeNull()
    expect(latestAssistantError([{ error: { name: "UnknownError" } }, { error: { name: "APIError" } }])?.name).toBe(
      "APIError",
    )
  })

  test("classifies partial, fatal, recovering and hidden states", () => {
    expect(
      classifyErrorPresentation({
        error: api({ message: "failed" }),
        parts: text,
        canContinue: true,
      }),
    ).toBe("partial")
    expect(
      classifyErrorPresentation({
        error: api({ message: "failed" }),
        parts: [{ type: "text", text: "partial" }, { type: "tool", state: { status: "running" } }],
        canContinue: true,
      }),
    ).toBe("fatal")
    expect(
      classifyErrorPresentation({
        error: { name: "APIError" },
        parts: text,
        active: true,
        canContinue: true,
      }),
    ).toBe("recovering")
    expect(classifyErrorPresentation({ error: { name: "MessageAbortedError" }, parts: text })).toBe("hidden")
  })

  test("does not downgrade deterministic auth, quota and permission failures to partial", () => {
    const cases = [
      api({ message: "unauthorized", statusCode: 401 }),
      api({ message: "payment required", statusCode: 402 }),
      api({ message: "forbidden", statusCode: 403 }),
      api({ message: "insufficient_quota", statusCode: 429 }),
      { name: "ProviderAuthError", data: {} },
      { name: "ContentFilterError", data: {} },
    ]
    for (const error of cases) {
      expect(classifyErrorPresentation({ error, parts: text, canContinue: true })).toBe("fatal")
    }
    expect(
      classifyErrorPresentation({
        error: api({ message: "rate limit", statusCode: 429 }),
        parts: text,
        canContinue: true,
      }),
    ).toBe("partial")
    expect(
      classifyErrorPresentation({
        error: api({ message: "service unavailable", statusCode: 503 }),
        parts: text,
        canContinue: true,
      }),
    ).toBe("partial")
  })

  test("preserves concrete business reasons instead of generic partial copy", () => {
    expect(
      resolveErrorPresentation({
        error: api({ message: "超出分钟限制", statusCode: 429 }),
      }),
    ).toMatchObject({
      level: "partial",
      reason: "minute_limit",
      message: "超出分钟限制，请稍后重试。",
      action: "retry",
    })
    expect(
      resolveErrorPresentation({
        error: api({ message: "超出分钟限制", statusCode: 429 }),
        parts: text,
      }),
    ).toMatchObject({
      level: "partial",
      message: "超出分钟限制，请稍后继续。",
      action: "continue",
    })
    expect(
      resolveErrorPresentation({
        error: api({ message: "超出分钟限制", statusCode: 429 }),
        parts: completedTool,
      }),
    ).toMatchObject({ message: "超出分钟限制，请稍后继续。", action: "continue" })
    expect(
      resolveErrorPresentation({
        error: api({ message: "超出分钟限制" }, "UnknownError"),
        parts: text,
      }),
    ).toMatchObject({ message: "超出分钟限制，请稍后继续。" })
  })

  test("supports daily, concurrency, RPM, TPM, quota, auth and permission messages", () => {
    const cases = [
      ["超出每日限制", "超出每日限制，请切换模型或稍后再试。"],
      ["超出并发限制", "超出并发限制，请稍后重试。"],
      ["RPM 超限", "RPM 超限，请稍后重试。"],
      ["TPM 超限", "TPM 超限，请稍后重试。"],
      ["每分钟 Token 消耗超限", "每分钟 Token 消耗超限，请稍后重试。"],
      ["账户余额不足", "账户余额不足，请切换模型或检查账户。"],
      ["当前模型无权限", "当前模型无权限，请切换模型。"],
      ["API Key 无效", "API Key 无效，请检查配置。"],
      ["登录失效", "登录失效"],
      ["服务繁忙", "服务繁忙，请稍后重试。"],
      ["内容安全限制", "内容安全限制，请调整请求内容。"],
      ["上下文超限", "上下文超限，请压缩上下文或切换模型。"],
    ] as const
    for (const [input, output] of cases) {
      expect(resolveErrorPresentation({ error: api({ message: input }) }).message).toBe(output)
    }
    expect(
      resolveErrorPresentation({
        error: api({ message: "insufficient_quota", statusCode: 429 }),
      }).message,
    ).toBe("当前模型额度不足，请切换模型或检查账户。")
    expect(
      resolveErrorPresentation({ error: api({ message: "unauthorized", statusCode: 401 }) }),
    ).toMatchObject({
      reason: "auth_failed",
      action: "check-settings",
      message: "unauthorized\n模型服务认证失败，请检查模型配置或联系管理员。",
    })
    expect(resolveErrorPresentation({ error: api({ message: "forbidden", statusCode: 403 }) })).toMatchObject({
      reason: "access_denied",
      action: "none",
      message: "forbidden\n访问被拒绝，请检查权限或联系管理员。",
    })
    expect(resolveErrorPresentation({ error: api({ message: "服务繁忙", statusCode: 429 }) }).reason).toBe("busy")
    expect(resolveErrorPresentation({ error: api({ message: "内容安全限制", statusCode: 429 }) }).reason).toBe("content")
  })

  test("uses the model permission message instead of reporting an expired login", () => {
    const permission = resolveErrorPresentation({
      error: api({
        message: "Unauthorized",
        statusCode: 401,
        responseBody: JSON.stringify({
          error: { code: "unauthorized", message: "当前账号没有使用该模型的权限" },
        }),
      }),
    })
    expect(permission).toMatchObject({
      reason: "permission",
      message: "当前账号没有使用该模型的权限，请切换模型。",
      action: "switch-model",
      level: "fatal",
    })

    const unknownProviderMessage = resolveErrorPresentation({
      error: api({
        message: "Unauthorized",
        statusCode: 401,
        responseBody: JSON.stringify({ error: { message: "该模型今日暂停服务，请联系管理员" } }),
      }),
    })
    expect(unknownProviderMessage).toMatchObject({
      reason: "model_maintenance",
      message: "该模型今日暂停服务，请联系管理员，请稍后重试或切换模型。",
      action: "switch-model",
      level: "partial",
    })

    const englishProviderMessage = resolveErrorPresentation({
      error: api({
        message: "Bad Request",
        statusCode: 400,
        responseBody: JSON.stringify({ error: { message: "Model is temporarily unavailable" } }),
      }),
    })
    expect(englishProviderMessage).toMatchObject({
      reason: "busy",
      message: "Model is temporarily unavailable\n当前模型服务繁忙，请稍后重试。",
    })

    const englishPermission = resolveErrorPresentation({
      error: api({
        message: "You do not have permission to access this model",
        statusCode: 401,
      }),
    })
    expect(englishPermission).toMatchObject({
      reason: "permission",
      message: "You do not have permission to access this model\n当前账号暂无该模型的使用权限，请切换模型。",
      action: "switch-model",
    })

    const providerAuth = resolveErrorPresentation({
      error: { name: "ProviderAuthError", data: { message: "当前账号没有使用该模型的权限" } },
    })
    expect(providerAuth).toMatchObject({
      reason: "permission",
      message: "当前账号没有使用该模型的权限，请切换模型。",
      action: "switch-model",
    })
  })

  test("required business failures keep their reason over HTTP status", () => {
    const cases: Array<{
      name: string
      error: ReturnType<typeof api>
      reason: string
      message: string
      action: string
      level: string
    }> = [
      {
        name: "429 daily",
        error: api({ message: "已超出今日调用次数", statusCode: 429 }),
        reason: "daily_limit",
        message: "已超出今日调用次数，请切换模型或稍后再试。",
        action: "switch-model",
        level: "fatal",
      },
      {
        name: "429 hourly",
        error: api({ message: "已达到每小时请求上限", statusCode: 429 }),
        reason: "hourly_limit",
        message: "已达到每小时请求上限，请稍后重试。",
        action: "retry",
        level: "partial",
      },
      {
        name: "429 per-second",
        error: api({ message: "每秒请求数超限", statusCode: 429 }),
        reason: "rate_limit",
        message: "每秒请求数超限，请稍后重试。",
        action: "retry",
        level: "partial",
      },
      {
        name: "429 model not opened",
        error: api({ message: "当前模型未开通", statusCode: 429 }),
        reason: "model_unavailable",
        message: "当前模型未开通，请切换模型或检查权限。",
        action: "switch-model",
        level: "fatal",
      },
      {
        name: "429 TPM",
        error: api({ message: "TPM 超限", statusCode: 429 }),
        reason: "minute_limit",
        message: "TPM 超限，请稍后重试。",
        action: "retry",
        level: "partial",
      },
      {
        name: "429 unknown rate limit",
        error: api({ message: "rate limited", statusCode: 429 }),
        reason: "rate_limit",
        message: "rate limited\n当前请求受到频率限制，请稍后重试。",
        action: "retry",
        level: "partial",
      },
      {
        name: "400 context",
        error: api({ message: "上下文长度超出限制", statusCode: 400 }),
        reason: "context",
        message: "上下文长度超出限制，请压缩上下文或切换模型。",
        action: "none",
        level: "fatal",
      },
      {
        name: "400 minute",
        error: api({ message: "超出分钟限制", statusCode: 400 }),
        reason: "minute_limit",
        message: "超出分钟限制，请稍后重试。",
        action: "retry",
        level: "partial",
      },
      {
        name: "503 maintenance",
        error: api({ message: "服务正在维护", statusCode: 503 }),
        reason: "model_maintenance",
        message: "服务正在维护，请稍后重试或切换模型。",
        action: "switch-model",
        level: "partial",
      },
      {
        name: "404 model not found",
        error: api({ message: "Model not found", statusCode: 404 }),
        reason: "model_retired",
        message: "Model not found\n当前模型已下架，请切换模型。",
        action: "switch-model",
        level: "fatal",
      },
      {
        name: "200 tenant not subscribed",
        error: api({ message: "当前租户未开通此服务", statusCode: 200 }),
        reason: "model_unavailable",
        message: "当前租户未开通此服务，请切换模型或检查权限。",
        action: "switch-model",
        level: "fatal",
      },
      {
        name: "200 top-level code insufficient_quota",
        error: api({ message: "调用失败", statusCode: 200, responseBody: '{"code":"insufficient_quota"}' }),
        reason: "quota",
        message: "调用失败\n当前模型额度不足，请切换模型或检查账户。",
        action: "switch-model",
        level: "fatal",
      },
    ]
    for (const item of cases) {
      expect(resolveErrorPresentation({ error: item.error }), item.name).toMatchObject({
        reason: item.reason,
        message: item.message,
        action: item.action,
        level: item.level,
      })
    }
  })

  test("structured codes, embedded bodies and inner reasons win over generic outer messages", () => {
    expect(
      resolveErrorPresentation({
        error: api({
          message: "APIError",
          statusCode: 200,
          responseBody: '{"error":{"message":"超出分钟限制"}}',
        }),
      }),
    ).toMatchObject({ reason: "minute_limit", message: "超出分钟限制，请稍后重试。" })

    expect(
      resolveErrorPresentation({
        error: api({
          message: "调用失败",
          statusCode: 429,
          responseBody: '{"error":{"code":"daily_limit_exceeded"}}',
        }),
      }),
    ).toMatchObject({ reason: "daily_limit" })

    expect(
      resolveErrorPresentation({
        error: api({ message: "APIError", statusCode: 429, responseBody: '{"error":{"message":"当前模型未开通"}}' }),
      }),
    ).toMatchObject({ reason: "model_unavailable" })

    expect(
      resolveErrorPresentation({
        error: api({
          message: "外层通用提示",
          statusCode: 429,
          responseBody: '{"data":{"code":"insufficient_quota","message":"余额不足"}}',
        }),
      }),
    ).toMatchObject({ reason: "quota" })

    expect(
      resolveErrorPresentation({
        error: { name: "APIError", data: { message: "内部原因", error: { code: "model_maintenance" } } },
      }),
    ).toMatchObject({ reason: "model_maintenance" })
  })

  test("HTTP 200 nested data.error and SDK wrappers keep the real business reason", () => {
    expect(
      resolveErrorPresentation({
        error: api({
          message: "Failed to process successful response",
          statusCode: 200,
          responseBody: '{"data":{"error":{"code":"insufficient_quota","message":"余额不足"}}}',
        }),
      }),
    ).toMatchObject({ reason: "quota", message: "余额不足，请切换模型或检查账户。" })

    expect(
      resolveErrorPresentation({
        error: api({
          message: "wrapper",
          statusCode: 200,
          responseBody: '{"data":{"error":{"code":"model_access_denied","message":"权限不足"}}}',
        }),
      }),
    ).toMatchObject({
      reason: "permission",
      message: "权限不足\n当前账号暂无该模型的使用权限，请切换模型。",
    })

    expect(
      resolveErrorPresentation({
        error: api({
          message: "Failed to process successful response",
          statusCode: 200,
          responseBody: '{"data":{"error":{"message":"余额不足"}}}',
        }),
      }),
    ).toMatchObject({ reason: "quota" })

    expect(
      resolveErrorPresentation({
        error: api({
          message: "APIError",
          statusCode: 429,
          responseBody: '{"data":{"error":{"code":"insufficient_quota"}}}',
        }),
      }),
    ).toMatchObject({ reason: "quota", level: "fatal", action: "switch-model" })
  })

  test("SDK unknown wrapper preserves readable business copy over generic partial fallback", () => {
    const converted = (message: string, statusCode = 200) =>
      api({
        message,
        statusCode,
        isRetryable: true,
        metadata: {
          failureCategory: "unknown",
          errorMessage: "Failed to process successful response",
        },
        responseBody: JSON.stringify({ data: { error: { message } } }),
      })

    for (const message of ["调用受限", "该租户暂无可用资源", "本服务仅限白名单用户使用"]) {
      const error = converted(message)
      for (const parts of [[], text, completedTool]) {
        const result = resolveErrorPresentation({ error, parts })
        expect(result, message).toMatchObject({
          reason: "business",
          message,
          action: "none",
        })
        expect(result.level, message).toBe("fatal")
        expect(result.message, message).not.toContain("回复可能未完成")
      }
    }

    const server500 = resolveErrorPresentation({
      error: converted("该请求暂未完成，请联系管理员处理", 500),
      parts: text,
    })
    expect(server500).toMatchObject({
      reason: "business",
      message: "该请求暂未完成，请联系管理员处理",
      action: "none",
      level: "fatal",
    })

    const safe = resolveErrorPresentation({
      error: converted("调用受限 token=SAMPLE_ONLY"),
      parts: text,
    })
    expect(safe.message).not.toContain("SAMPLE_ONLY")
    expect(safe.action).toBe("none")

    const generic = resolveErrorPresentation({
      error: api({
        message: "Failed to process successful response",
        statusCode: 200,
        metadata: { failureCategory: "unknown", errorMessage: "Failed to process successful response" },
      }),
      parts: text,
    })
    expect(generic).toMatchObject({ reason: "unknown_response", level: "partial", action: "continue" })
    expect(generic.message).toContain("已保留生成内容")
  })

  test("raw and converted connection resets are not preempted by Chinese fallback", () => {
    const raw = api({ message: "连接中断", code: "ECONNRESET" })
    expect(resolveErrorPresentation({ error: raw, parts: text })).toMatchObject({
      reason: "connection_reset",
      level: "partial",
      message: "连接中断，已保留生成内容。",
      action: "continue",
    })
    expect(resolveErrorPresentation({ error: raw })).toMatchObject({
      reason: "connection_reset",
      level: "fatal",
      message: "连接中断，请重试。",
      action: "retry",
    })
    expect(isDeterministicError(raw)).toBe(false)

    const converted = api({
      message: "连接中断",
      statusCode: 200,
      isRetryable: true,
      metadata: {
        causeCode: "ECONNRESET",
        causeMessage: "连接中断",
        errorMessage: "Failed to process successful response",
        failureCategory: "connection_reset",
      },
    })
    expect(resolveErrorPresentation({ error: converted, parts: text })).toMatchObject({
      reason: "connection_reset",
      level: "partial",
      message: "连接中断，已保留生成内容。",
      action: "continue",
    })
    expect(isDeterministicError(converted)).toBe(false)

    const empty = api({
      message: "响应内容为空",
      statusCode: 200,
      metadata: { failureCategory: "empty_response" },
    })
    expect(resolveErrorPresentation({ error: empty, parts: text })).toMatchObject({
      reason: "empty_response",
      level: "partial",
    })
    expect(isDeterministicError(empty)).toBe(false)
  })

  test("explicit business codes still win over ordinary network evidence", () => {
    expect(
      resolveErrorPresentation({
        error: api({
          message: "连接中断",
          code: "ECONNRESET",
          statusCode: 429,
          responseBody: '{"data":{"error":{"code":"insufficient_quota"}}}',
        }),
        parts: text,
      }),
    ).toMatchObject({ reason: "quota", level: "fatal", action: "switch-model" })
    expect(isDeterministicError(api({ message: "调用受限" }, "UnknownError"))).toBe(true)
  })

  test("extracts safe business fields from responseBody without exposing JSON or debug data", () => {
    expect(
      resolveErrorPresentation({
        error: api({ message: "超出分钟限制", responseBody: '{"internal":"debug-only"}' }),
      }).message,
    ).toBe("超出分钟限制，请稍后重试。")

    expect(
      resolveErrorPresentation({
        error: api({
          message: "调用受限",
          responseBody: '{"internal":"debug-only","authorization":"Bearer secret"}',
        }),
        parts: text,
      }).message,
    ).toBe("调用受限")

    expect(
      resolveErrorPresentation({
        error: api({ message: "APIError", statusCode: 200, responseBody: '{"error":{"message":"超出分钟限制"}}' }),
      }).message,
    ).toBe("超出分钟限制，请稍后重试。")

    expect(
      resolveErrorPresentation({
        error: api({ message: "调用受限" }, "UnknownError"),
        parts: text,
      }).message,
    ).toBe("调用受限")

    expect(
      resolveErrorPresentation({
        error: api({ message: "", responseBody: "超出分钟限制" }),
      }).message,
    ).toBe("超出分钟限制，请稍后重试。")

    expect(
      resolveErrorPresentation({
        error: api({ message: "APIError", responseBody: '{"internal":"debug-only"}' }),
      }).message,
    ).toBe("生成失败，请重试或切换模型。")
  })

  test("sensitive embedded JSON and headers are removed from the final copy", () => {
    for (const input of [
      '调用失败 {"token":"SAMPLE_ONLY"}',
      "请求失败 Authorization: Basic SAMPLE_ONLY",
      "请求失败 Cookie: a=one; b=SAMPLE_ONLY",
    ]) {
      const result = resolveErrorPresentation({ error: api({ message: input }) })
      expect(result.message, input).not.toContain("SAMPLE_ONLY")
      expect(result.message, input).toMatch(/调用失败|请求失败|请求未能完成/)
    }
  })

  test("raw HTML and sensitive Chinese errors are never shown verbatim", () => {
    const html = resolveErrorPresentation({
      error: api({ message: "<html><body>Bad Gateway</body></html>", statusCode: 502 }),
    })
    expect(html.message).not.toContain("<html>")
    expect(html.message).toBe("当前模型服务繁忙，请稍后重试。")

    const secret = resolveErrorPresentation({
      error: api({ message: "请求失败 token=sk-secret123456 password=abc Authorization: Bearer xyz12345678" }),
    })
    expect(secret.message).not.toContain("sk-secret")
    expect(secret.message).not.toContain("password=abc")
    expect(secret.message).not.toContain("xyz12345678")
    expect(secret.message).toContain("请求失败")
    expect(secret.level).toBe("fatal")
    expect(secret.action).toBe("none")
  })

  test("does not treat interrupted pre-execution tool placeholders as generated content", () => {
    const error = api({
      message: "terminated",
      statusCode: 200,
      metadata: { failureCategory: "connection_reset" },
    })
    expect(resolveErrorPresentation({ error, parts: interruptedTool })).toMatchObject({
      reason: "connection_reset",
      level: "fatal",
      message: "连接中断，请重试。",
      action: "retry",
    })
    expect(
      resolveErrorPresentation({
        error: api({
          message: "terminated",
          statusCode: 200,
          metadata: { failureCategory: "timeout" },
        }),
        parts: interruptedTool,
      }),
    ).toMatchObject({
      reason: "unknown_response",
      level: "fatal",
      message: "模型响应超时，请重试。",
      action: "retry",
    })
    expect(
      resolveErrorPresentation({
        error: { name: "StreamIncompleteError", data: { message: "Response stream ended without a finish reason." } },
        parts: interruptedTool,
      }),
    ).toMatchObject({
      reason: "stream_incomplete",
      message: "模型响应中断，请重试。",
      action: "retry",
    })
    expect(
      resolveErrorPresentation({
        error,
        parts: [...text, ...interruptedTool],
      }),
    ).toMatchObject({
      reason: "connection_reset",
      level: "partial",
      message: "连接中断，已保留生成内容。",
      action: "continue",
    })
  })

  test("pending and provider-executed interrupted tools still require confirmation", () => {
    const pending = [{ type: "tool", state: { status: "pending", input: {}, raw: "" } }]
    expect(
      resolveErrorPresentation({
        error: api({ message: "upstream failed", statusCode: 200 }),
        parts: [...text, ...pending],
      }),
    ).toMatchObject({
      reason: "tool_unknown",
      level: "fatal",
      message: "无法确认操作是否完成，请先检查执行结果。",
      action: "check-result",
    })

    const providerExecuted = [
      {
        type: "tool",
        metadata: { providerExecuted: true },
        state: { status: "error", input: {}, metadata: { interrupted: true } },
      },
    ]
    expect(
      resolveErrorPresentation({
        error: api({ message: "upstream failed", statusCode: 200 }),
        parts: [...text, ...providerExecuted],
      }),
    ).toMatchObject({
      reason: "tool_unknown",
      action: "check-result",
    })
  })

  test("uses tool-step wording when only a completed tool exists", () => {
    expect(
      resolveErrorPresentation({
        error: { name: "StreamIncompleteError", data: { message: "Response stream ended without a finish reason." } },
        parts: completedTool,
      }).message,
    ).toBe("回复可能未完成，已保留完成的任务步骤。")
    expect(
      resolveErrorPresentation({
        error: { name: "StreamIncompleteError", data: { message: "Response stream ended without a finish reason." } },
        parts: failedTool,
      }).message,
    ).toBe("本次请求未完成，可继续生成。")
    expect(
      resolveErrorPresentation({
        error: api({ message: "超出分钟限制", statusCode: 429 }),
        parts: failedTool,
      }).message,
    ).toBe("超出分钟限制，请稍后继续。")
  })

  test("each content dimension keeps a business reason independent of generated content", () => {
    const cases: Array<{ name: string; parts: unknown[]; action: string; message: string }> = [
      { name: "no content", parts: [], action: "retry", message: "超出分钟限制，请稍后重试。" },
      { name: "partial text", parts: text, action: "continue", message: "超出分钟限制，请稍后继续。" },
      { name: "completed tool", parts: completedTool, action: "continue", message: "超出分钟限制，请稍后继续。" },
      { name: "failed tool", parts: failedTool, action: "continue", message: "超出分钟限制，请稍后继续。" },
    ]
    for (const item of cases) {
      expect(
        resolveErrorPresentation({
          error: api({ message: "超出分钟限制", statusCode: 429 }),
          parts: item.parts,
        }),
        item.name,
      ).toMatchObject({ reason: "minute_limit", action: item.action, message: item.message })
    }
    expect(
      resolveErrorPresentation({
        error: api({ message: "超出分钟限制", statusCode: 429 }),
        parts: unknownTool,
      }),
    ).toMatchObject({ reason: "tool_unknown", action: "check-result" })
  })

  test("unknown readable business errors never become generic partial continue", () => {
    for (const name of ["APIError", "UnknownError"]) {
      expect(
        resolveErrorPresentation({
          error: api({ message: "调用受限" }, name),
          parts: text,
        }),
      ).toMatchObject({
        reason: "business",
        level: "fatal",
        message: "调用受限",
        action: "none",
      })
    }
  })

  test("fixes Retry-After to the first receipt time instead of restarting", () => {
    const receivedAt = 1_000_000
    const error = api({
      message: "超出分钟限制",
      statusCode: 429,
      responseHeaders: { "Retry-After": "60" },
    })
    const first = resolveErrorPresentation({ error, errorTime: receivedAt })
    expect(first.retryAt).toBe(receivedAt + 60_000)
    const later = resolveErrorPresentation({ error, errorTime: receivedAt })
    expect(later.retryAt).toBe(first.retryAt)

    const absolute = 1_000_000 + 60_000
    const recorded = resolveErrorPresentation({
      error: api({
        message: "超出分钟限制",
        statusCode: 429,
        metadata: { retryAt: String(absolute) },
      }),
    })
    expect(recorded.retryAt).toBe(absolute)

    const expired = resolveErrorPresentation({
      error,
      errorTime: 1_000_000 - 120_000,
    })
    expect(expired.retryAt).toBe(1_000_000 - 60_000)

    const relative = resolveErrorPresentation({
      error: api({ message: "超出分钟限制", statusCode: 429, metadata: { retryAfter: 60 } }),
      errorTime: 1_700_000_000_000,
    })
    expect(relative.retryAt).toBe(1_700_000_060_000)

    const relativeMs = resolveErrorPresentation({
      error: api({ message: "超出分钟限制", statusCode: 429, metadata: { retryAfterMs: 60000 } }),
      errorTime: 1_700_000_000_000,
    })
    expect(relativeMs.retryAt).toBe(1_700_000_060_000)

    const iso = "2026-12-23T09:00:00Z"
    const absoluteIso = resolveErrorPresentation({
      error: api({ message: "超出分钟限制", statusCode: 429, metadata: { retryAt: iso } }),
      errorTime: 1_700_000_000_000,
    })
    expect(absoluteIso.retryAt).toBe(Date.parse(iso))

    const metadataPriority = resolveErrorPresentation({
      error: api({
        message: "超出分钟限制",
        statusCode: 429,
        responseHeaders: { "retry-after": "60" },
        metadata: { retryAt: "1700000060000" },
      }),
      errorTime: 1_700_000_030_000,
    })
    expect(metadataPriority.retryAt).toBe(1_700_000_060_000)
  })

  test("maps recovery status text for same-model retry, Auto switch and rate limits", () => {
    expect(recoveryStatusMessage("rate limit")).toBe("当前请求受到频率限制，正在等待恢复…")
    expect(recoveryStatusMessage("RPM 超限")).toBe("已达到每分钟请求限制，正在等待恢复…")
    expect(recoveryStatusMessage("hourly limit")).toBe("已达到每小时请求限制，正在等待恢复…")
    expect(recoveryStatusMessage("正在尝试其他可用模型…")).toBe("当前模型繁忙，正在尝试其他可用模型…")
    expect(recoveryStatusMessage("连接中断，正在恢复生成…")).toBe("连接中断，正在恢复生成…")
    expect(recoveryStatusMessage("service unavailable")).toBe("模型响应较慢，正在重试…")
  })

  test("recognizes only busy + continuing as the in-progress recovery state", () => {
    expect(isRecoveryContinuing({ type: "busy", recovery: "continuing" })).toBe(true)
    expect(isRecoveryContinuing({ type: "busy" })).toBe(false)
    expect(isRecoveryContinuing({ type: "retry", recovery: "backoff" })).toBe(false)
    expect(isRecoveryContinuing(undefined)).toBe(false)
  })

  test("turns raw provider errors into user-facing Chinese copy", () => {
    expect(
      friendlyErrorMessage(api({ message: "Failed to process successful response" })),
    ).toBe("模型响应异常，请重试或切换模型。")
    expect(friendlyErrorMessage(api({ message: "The response body was empty." }))).toBe("未收到有效回复，请重试。")
    expect(
      friendlyErrorMessage(api({ message: "Response stream ended without a finish reason." }), true),
    ).toBe("回复可能未完成，已保留生成内容。")
    expect(friendlyErrorMessage(api({ message: "ECONNRESET" }))).toBe("连接中断，请重试。")
    expect(friendlyErrorMessage(api({ message: "system cpu overloaded" }))).toBe(
      "system cpu overloaded\n当前模型服务繁忙，请稍后重试。",
    )
    expect(friendlyErrorMessage(api({ message: "insufficient_quota", statusCode: 429 }))).toBe(
      "当前模型额度不足，请切换模型或检查账户。",
    )
    expect(friendlyErrorMessage({ name: "ProviderAuthError", data: {} })).toBe(
      "模型服务认证失败，请检查模型配置或联系管理员。",
    )
  })

  test("shows pending and unknown recovery status with specific copy", () => {
    const error = { name: "StreamIncompleteError", message: "connection reset" }
    expect(
      resolveErrorPresentation({
        error,
        parts: [{ type: "text", text: "partial", metadata: { recovery: { status: "pending" } } }],
      }),
    ).toMatchObject({
      level: "partial",
      reason: "recovery_pending",
      action: "continue",
      message: "connection reset\n已保留已完成的步骤，仍有操作尚未执行，请确认后继续。",
    })
    expect(
      resolveErrorPresentation({
        error,
        parts: [{ type: "text", text: "partial", metadata: { recovery: { status: "unknown" } } }],
      }),
    ).toMatchObject({
      level: "partial",
      reason: "recovery_unknown",
      action: "continue",
      message: "connection reset\n已保留生成内容，可继续生成。",
    })
  })

  test("business failures stay ahead of recovery status but tool risk still wins", () => {
    const pending = [{ type: "text", text: "partial", metadata: { recovery: { status: "pending" } } }]
    const unknown = [{ type: "text", text: "partial", metadata: { recovery: { status: "unknown" } } }]
    expect(
      resolveErrorPresentation({
        error: api({ message: "unauthorized", statusCode: 401 }),
        parts: pending,
      }),
    ).toMatchObject({ reason: "auth_failed", action: "check-settings" })
    expect(
      resolveErrorPresentation({
        error: api({ message: "超出分钟限制", statusCode: 429 }),
        parts: unknown,
      }),
    ).toMatchObject({ reason: "minute_limit", action: "continue" })
    expect(
      resolveErrorPresentation({
        error: api({ message: "unauthorized", statusCode: 401 }),
        parts: [...unknown, ...unknownTool],
      }),
    ).toMatchObject({ reason: "tool_unknown", action: "check-result" })
  })

  test("keeps upstream wording and the concrete business reason for coded limits", () => {
    expect(
      resolveErrorPresentation({
        error: api({
          statusCode: 429,
          message: "Too Many Requests",
          responseBody: '{"error":{"code":"daily_limit_exceeded"}}',
        }),
      }),
    ).toMatchObject({
      reason: "daily_limit",
      level: "fatal",
      action: "switch-model",
      message: "Too Many Requests\n已达到今日使用上限，请切换模型或稍后再试。",
    })
  })

  test("stream recovery keeps upstream wording without losing recovery advice", () => {
    expect(
      resolveErrorPresentation({
        error: { name: "StreamIncompleteError", message: "upstream disconnected" },
        parts: [{ type: "text", text: "partial", metadata: { recovery: { status: "pending" } } }],
      }),
    ).toMatchObject({
      reason: "recovery_pending",
      level: "partial",
      action: "continue",
      message: "upstream disconnected\n已保留已完成的步骤，仍有操作尚未执行，请确认后继续。",
    })
    expect(
      resolveErrorPresentation({
        error: { name: "StreamIncompleteError", message: "upstream disconnected" },
        parts: [{ type: "text", text: "partial", metadata: { recovery: { status: "unknown" } } }],
      }),
    ).toMatchObject({
      reason: "recovery_unknown",
      action: "continue",
      message: "upstream disconnected\n已保留生成内容，可继续生成。",
    })
    expect(
      resolveErrorPresentation({
        error: { name: "StreamIncompleteError", message: "upstream disconnected" },
        parts: [...text, ...unknownTool],
      }),
    ).toMatchObject({
      reason: "tool_unknown",
      action: "check-result",
      message: "无法确认操作是否完成，请先检查执行结果。",
    })
  })

  test("keeps the server permission wording without repeating the action hint", () => {
    const result = resolveErrorPresentation({
      error: api({
        statusCode: 403,
        responseBody: JSON.stringify({
          error: { message: "当前账号没有使用该模型的权限，请联系管理员。" },
        }),
      }),
    })
    expect(result).toMatchObject({
      reason: "permission",
      action: "switch-model",
      level: "fatal",
    })
    expect(result.message).toContain("当前账号没有使用该模型的权限，请联系管理员")
    expect(result.message.split("请切换模型").length - 1).toBe(1)
  })

  test("file permission failures are not reported as model permission problems", () => {
    const result = resolveErrorPresentation({
      error: api({ statusCode: 403, message: "Permission denied: cannot read attachment" }),
    })
    expect(result).toMatchObject({
      reason: "access_denied",
      action: "none",
      level: "fatal",
    })
    expect(result.message).toContain("Permission denied: cannot read attachment")
  })

  test("explicit OctoAgent login expiry still offers the login action", () => {
    expect(
      resolveErrorPresentation({
        error: api({ statusCode: 401, message: "OctoAgent 登录已失效，请重新登录" }),
      }),
    ).toMatchObject({
      reason: "auth_login",
      action: "login",
      level: "fatal",
    })
  })

  test("unattributed login wording never offers OctoAgent re-login", () => {
    for (const message of ["登录已失效，请重新登录", "第三方服务登录已过期", "请重新登录"]) {
      expect(
        resolveErrorPresentation({ error: api({ statusCode: 401, message }) }),
        message,
      ).toMatchObject({
        reason: "auth_failed",
        action: "check-settings",
      })
    }
  })

  test("generic auth and permission codes keep concrete actions", () => {
    expect(
      resolveErrorPresentation({
        error: api({
          statusCode: 401,
          message: "Unauthorized",
          responseBody: JSON.stringify({
            error: { type: "authentication_error", message: "当前账号没有使用该模型的权限" },
          }),
        }),
      }),
    ).toMatchObject({
      reason: "permission",
      message: "当前账号没有使用该模型的权限，请切换模型。",
      action: "switch-model",
      level: "fatal",
    })
    expect(
      resolveErrorPresentation({
        error: api({
          statusCode: 401,
          message: "Unauthorized",
          responseBody: JSON.stringify({
            error: { type: "authentication_error", message: "Incorrect API key provided" },
          }),
        }),
      }),
    ).toMatchObject({
      reason: "auth_key",
      action: "check-settings",
      level: "fatal",
    })
    expect(
      resolveErrorPresentation({
        error: api({
          statusCode: 403,
          message: "Forbidden",
          responseBody: JSON.stringify({
            error: { code: "permission_denied", message: "Permission denied: cannot read attachment" },
          }),
        }),
      }),
    ).toMatchObject({
      reason: "access_denied",
      action: "none",
      level: "fatal",
    })
  })
})
