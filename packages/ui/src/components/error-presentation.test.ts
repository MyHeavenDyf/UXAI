import { describe, expect, test } from "bun:test"
import { classifyErrorPresentation, friendlyErrorMessage, latestAssistantError } from "./error-presentation"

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

  test("turns raw provider errors into user-facing Chinese copy", () => {
    expect(
      friendlyErrorMessage({ name: "APIError", data: { message: "Failed to process successful response" } }),
    ).toBe("模型响应异常，请重试或切换模型")
    expect(
      friendlyErrorMessage({ name: "APIError", data: { message: "The response body was empty." } }),
    ).toBe("未收到有效回复，请重试")
    expect(
      friendlyErrorMessage({ name: "APIError", data: { message: "Response stream ended without a finish reason." } }, true),
    ).toBe("回复可能未完成，已保留生成内容。")
    expect(friendlyErrorMessage({ name: "APIError", data: { message: "ECONNRESET" } })).toBe("连接中断，请重试")
    expect(friendlyErrorMessage({ name: "APIError", data: { message: "system cpu overloaded" } })).toBe(
      "当前模型服务繁忙，请稍后重试",
    )
    expect(
      friendlyErrorMessage({ name: "APIError", data: { message: "insufficient_quota", statusCode: 429 } }),
    ).toBe("当前模型额度不足，请切换模型或检查账户")
    expect(friendlyErrorMessage({ name: "ProviderAuthError", data: {} })).toBe("登录已失效，请重新登录")
  })
})
