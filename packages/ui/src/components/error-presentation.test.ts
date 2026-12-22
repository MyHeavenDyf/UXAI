import { describe, expect, test } from "bun:test"
import {
  classifyErrorPresentation,
  friendlyErrorMessage,
  latestAssistantError,
  recoveryStatusMessage,
  resolveErrorPresentation,
} from "./error-presentation"

describe("error-presentation", () => {
  test("only the latest assistant error is considered", () => {
    expect(latestAssistantError([{ error: { name: "APIError" } }, { error: undefined }])).toBeNull()
    expect(latestAssistantError([{ error: { name: "UnknownError" } }, { error: { name: "APIError" } }])?.name).toBe(
      "APIError",
    )
  })

  test("classifies partial, fatal, recovering and hidden states", () => {
    const partialParts = [{ type: "text", text: "partial" }]
    expect(
      classifyErrorPresentation({
        error: { name: "APIError", data: { message: "failed" } },
        parts: partialParts,
        canContinue: true,
      }),
    ).toBe("partial")
    expect(
      classifyErrorPresentation({
        error: { name: "APIError", data: { message: "failed" } },
        parts: [{ type: "text", text: "partial" }, { type: "tool", state: { status: "running" } }],
        canContinue: true,
      }),
    ).toBe("fatal")
    expect(
      classifyErrorPresentation({
        error: { name: "APIError" },
        parts: partialParts,
        active: true,
        canContinue: true,
      }),
    ).toBe("recovering")
    expect(classifyErrorPresentation({ error: { name: "MessageAbortedError" }, parts: partialParts })).toBe("hidden")
  })

  test("does not downgrade deterministic auth, quota and permission failures to partial", () => {
    const parts = [{ type: "text", text: "partial" }]
    const cases = [
      { name: "APIError", data: { message: "unauthorized", statusCode: 401 } },
      { name: "APIError", data: { message: "payment required", statusCode: 402 } },
      { name: "APIError", data: { message: "forbidden", statusCode: 403 } },
      { name: "APIError", data: { message: "insufficient_quota", statusCode: 429 } },
      { name: "ProviderAuthError", data: {} },
      { name: "ContentFilterError", data: {} },
    ]
    for (const error of cases) {
      expect(classifyErrorPresentation({ error, parts, canContinue: true })).toBe("fatal")
    }
    expect(
      classifyErrorPresentation({
        error: { name: "APIError", data: { message: "rate limit", statusCode: 429 } },
        parts,
        canContinue: true,
      }),
    ).toBe("partial")
    expect(
      classifyErrorPresentation({
        error: { name: "APIError", data: { message: "service unavailable", statusCode: 503 } },
        parts,
        canContinue: true,
      }),
    ).toBe("partial")
  })

  test("preserves concrete business reasons instead of generic partial copy", () => {
    const text = [{ type: "text", text: "partial" }]
    const tool = [{ type: "tool", state: { status: "completed" } }]

    expect(
      resolveErrorPresentation({
        error: { name: "APIError", data: { message: "超出分钟限制", statusCode: 429 } },
      }),
    ).toMatchObject({
      level: "partial",
      reason: "minute_limit",
      message: "已超出每分钟请求限制，请稍后重试。",
      action: "retry",
    })
    expect(
      resolveErrorPresentation({
        error: { name: "APIError", data: { message: "超出分钟限制", statusCode: 429 } },
        parts: text,
      }),
    ).toMatchObject({
      level: "partial",
      message: "已超出每分钟请求限制，请稍后继续。",
      action: "continue",
    })
    expect(
      resolveErrorPresentation({
        error: { name: "APIError", data: { message: "超出分钟限制", statusCode: 429 } },
        parts: tool,
      }),
    ).toMatchObject({ message: "已超出每分钟请求限制，请稍后继续。", action: "continue" })
    expect(
      resolveErrorPresentation({
        error: { name: "UnknownError", data: { message: "超出分钟限制" } },
        parts: text,
      }),
    ).toMatchObject({ message: "已超出每分钟请求限制，请稍后继续。" })
  })

  test("supports daily, concurrency, RPM, TPM, quota, auth and permission messages", () => {
    const cases = [
      ["超出每日限制", "已达到今日使用上限，请切换模型或稍后再试。"],
      ["超出并发限制", "当前并发请求已达上限，请稍后重试。"],
      ["RPM 超限", "已超出每分钟请求限制，请稍后重试。"],
      ["TPM 超限", "已超出每分钟请求限制，请稍后重试。"],
      ["账户余额不足", "当前模型额度不足，请切换模型或检查账户。"],
      ["当前模型无权限", "当前账号暂无该模型的使用权限，请切换模型。"],
      ["API Key 无效", "模型密钥无效，请检查配置。"],
      ["登录失效", "登录已失效，请重新登录。"],
      ["服务繁忙", "当前模型服务繁忙，请稍后重试。"],
      ["内容安全限制", "内容被模型安全策略拒绝，请调整请求内容。"],
      ["上下文超限", "上下文已超出当前模型限制，请压缩上下文或切换模型。"],
    ] as const
    for (const [input, output] of cases) {
      expect(resolveErrorPresentation({ error: { name: "APIError", data: { message: input } } }).message).toBe(output)
    }
    expect(
      resolveErrorPresentation({
        error: { name: "APIError", data: { message: "insufficient_quota", statusCode: 429 } },
      }).message,
    ).toBe("当前模型额度不足，请切换模型或检查账户。")
    expect(
      resolveErrorPresentation({ error: { name: "APIError", data: { message: "unauthorized", statusCode: 401 } } })
        .message,
    ).toBe("登录已失效，请重新登录。")
    expect(
      resolveErrorPresentation({ error: { name: "APIError", data: { message: "forbidden", statusCode: 403 } } }).message,
    ).toBe("当前账号暂无该模型的使用权限，请切换模型。")
    expect(
      resolveErrorPresentation({ error: { name: "APIError", data: { message: "服务繁忙", statusCode: 429 } } }).reason,
    ).toBe("busy")
    expect(
      resolveErrorPresentation({ error: { name: "APIError", data: { message: "内容安全限制", statusCode: 429 } } }).reason,
    ).toBe("content")
  })

  test("extracts safe business fields from responseBody without exposing JSON or debug data", () => {
    expect(
      resolveErrorPresentation({
        error: {
          name: "APIError",
          data: {
            message: "超出分钟限制",
            responseBody: '{"internal":"debug-only"}',
          },
        },
      }).message,
    ).toBe("已超出每分钟请求限制，请稍后重试。")

    expect(
      resolveErrorPresentation({
        error: {
          name: "APIError",
          data: {
            message: "调用受限",
            responseBody: '{"internal":"debug-only","authorization":"Bearer secret"}',
          },
        },
        parts: [{ type: "text", text: "partial" }],
      }).message,
    ).toBe("调用受限")

    expect(
      resolveErrorPresentation({
        error: {
          name: "APIError",
          data: {
            message: "APIError",
            statusCode: 200,
            responseBody: '{"error":{"message":"超出分钟限制"}}',
          },
        },
      }).message,
    ).toBe("已超出每分钟请求限制，请稍后重试。")

    expect(
      resolveErrorPresentation({
        error: { name: "UnknownError", data: { message: "调用受限" } },
        parts: [{ type: "text", text: "partial" }],
      }).message,
    ).toBe("调用受限")

    expect(
      resolveErrorPresentation({
        error: { name: "APIError", data: { message: "", responseBody: "超出分钟限制" } },
      }).message,
    ).toBe("已超出每分钟请求限制，请稍后重试。")

    expect(
      resolveErrorPresentation({
        error: { name: "APIError", data: { message: "APIError", responseBody: '{"internal":"debug-only"}' } },
      }).message,
    ).toBe("生成失败，请重试或切换模型。")
  })

  test("uses tool-step wording when only a completed tool exists", () => {
    expect(
      resolveErrorPresentation({
        error: { name: "StreamIncompleteError", data: { message: "Response stream ended without a finish reason." } },
        parts: [{ type: "tool", state: { status: "completed" } }],
      }).message,
    ).toBe("回复可能未完成，已保留完成的任务步骤。")
  })

  test("maps recovery status text for same-model retry, Auto switch and minute limits", () => {
    expect(recoveryStatusMessage("rate limit")).toBe("已达到每分钟请求限制，正在等待恢复…")
    expect(recoveryStatusMessage("正在尝试其他可用模型…")).toBe("当前模型繁忙，正在尝试其他可用模型…")
    expect(recoveryStatusMessage("service unavailable")).toBe("模型响应较慢，正在重试…")
  })

  test("turns raw provider errors into user-facing Chinese copy", () => {
    expect(
      friendlyErrorMessage({ name: "APIError", data: { message: "Failed to process successful response" } }),
    ).toBe("模型响应异常，请重试或切换模型。")
    expect(
      friendlyErrorMessage({ name: "APIError", data: { message: "The response body was empty." } }),
    ).toBe("未收到有效回复，请重试。")
    expect(
      friendlyErrorMessage({ name: "APIError", data: { message: "Response stream ended without a finish reason." } }, true),
    ).toBe("回复可能未完成，已保留生成内容。")
    expect(friendlyErrorMessage({ name: "APIError", data: { message: "ECONNRESET" } })).toBe("连接中断，请重试。")
    expect(friendlyErrorMessage({ name: "APIError", data: { message: "system cpu overloaded" } })).toBe(
      "当前模型服务繁忙，请稍后重试。",
    )
    expect(
      friendlyErrorMessage({ name: "APIError", data: { message: "insufficient_quota", statusCode: 429 } }),
    ).toBe("当前模型额度不足，请切换模型或检查账户。")
    expect(friendlyErrorMessage({ name: "ProviderAuthError", data: {} })).toBe("登录已失效，请重新登录。")
  })
})
