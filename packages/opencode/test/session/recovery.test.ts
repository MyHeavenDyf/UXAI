import { describe, expect, test } from "bun:test"
import { APICallError } from "ai"
import { SessionRecovery } from "../../src/session/recovery"
import { ModelRouting } from "../../src/session/model-routing"
import { ProviderError } from "../../src/provider/error"
import { MessageV2 } from "../../src/session/message-v2"
import { ProviderID } from "../../src/provider/schema"
import { ModelStatusClassify } from "../../src/model-status/classify"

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

  test("interrupted pre-execution tool placeholders are neither content nor replayable result", () => {
    const placeholder = {
      type: "tool",
      state: {
        status: "error",
        input: {},
        raw: "",
        error: "Tool execution aborted",
        metadata: { interrupted: true },
      },
    }
    const error = api({
      message: "terminated",
      statusCode: 200,
      metadata: { failureCategory: "connection_reset" },
    })

    expect(SessionRecovery.hasReusableContent([placeholder])).toBe(false)
    expect(SessionRecovery.hasReplayableContent([placeholder])).toBe(false)
    expect(SessionRecovery.hasReplayableContent([{ type: "reasoning", text: "thinking" }, placeholder])).toBe(true)
    expect(SessionRecovery.canContinueAssistant(error, [placeholder])).toBe(false)
    expect(
      SessionRecovery.canContinueAssistant(error, [{ type: "text", text: "partial" }, placeholder]),
    ).toBe(true)

    const partialOutput = {
      type: "tool",
      state: {
        status: "error",
        input: { command: "print" },
        error: "Tool execution aborted",
        metadata: { interrupted: true, output: "partial output" },
      },
    }
    expect(SessionRecovery.hasReusableContent([partialOutput])).toBe(true)
  })

  test("placeholder stage and provider-executed tools stay conservative", () => {
    const inputPlaceholder = {
      type: "tool",
      state: {
        status: "error",
        input: {},
        metadata: { interrupted: true, interruptedStage: "input" },
      },
    }
    expect(SessionRecovery.isInterruptedPlaceholder(inputPlaceholder)).toBe(true)
    expect(
      SessionRecovery.isInterruptedPlaceholder({
        ...inputPlaceholder,
        state: { ...inputPlaceholder.state, metadata: { interrupted: true, interruptedStage: "execution" } },
      }),
    ).toBe(false)
    expect(
      SessionRecovery.isInterruptedPlaceholder({
        ...inputPlaceholder,
        metadata: { providerExecuted: true },
      }),
    ).toBe(false)

    const pending = { type: "tool", state: { status: "pending", input: {}, raw: "" } }
    expect(SessionRecovery.hasUnconfirmedTool([pending])).toBe(true)
    expect(SessionRecovery.isIncompletePendingTool(pending)).toBe(true)
    expect(
      SessionRecovery.isIncompletePendingTool({
        ...pending,
        metadata: { providerExecuted: true },
      }),
    ).toBe(false)

    const interruptedProviderExecuted = {
      type: "tool",
      metadata: { providerExecuted: true },
      state: {
        status: "error",
        input: {},
        metadata: { interrupted: true },
      },
    }
    expect(SessionRecovery.hasUnconfirmedTool([interruptedProviderExecuted])).toBe(true)
    expect(SessionRecovery.hasReusableContent([interruptedProviderExecuted])).toBe(false)
  })

  test("response-processing timeout keeps one bounded recovery attempt", () => {
    const raw = new APICallError({
      message: "Failed to process successful response",
      url: "https://example.test/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 200,
      cause: Object.assign(new Error("terminated"), { code: "UND_ERR_BODY_TIMEOUT" }),
    })
    const converted = MessageV2.fromError(raw, { providerID: ProviderID.make("test") })
    expect(SessionRecovery.isDeterministicAssistantError(converted)).toBe(false)
    expect(SessionRecovery.maxExtraRetries(converted)).toBe(1)
  })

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

  test("real provider conversion preserves ECONNRESET recovery budget", () => {
    const cause = Object.assign(new Error("连接中断"), { code: "ECONNRESET" })
    const raw = new APICallError({
      message: "Failed to process successful response",
      url: "https://example.test/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 200,
      isRetryable: true,
      cause,
    })
    expect(ModelStatusClassify.classify(ModelStatusClassify.extract(raw)).kind).toBe("network")
    expect(SessionRecovery.isDeterministicAssistantError(raw)).toBe(false)
    expect(SessionRecovery.maxExtraRetries(raw)).toBe(2)

    const parsed = ProviderError.parseAPICallError({ providerID: ProviderID.make("test"), error: raw })
    expect(parsed.type).toBe("api_error")
    if (parsed.type === "api_error") {
      expect(parsed.metadata?.failureCategory).toBe("connection_reset")
      expect(parsed.metadata?.causeCode).toBe("ECONNRESET")
    }

    const converted = MessageV2.fromError(raw, { providerID: ProviderID.make("test") })
    expect(converted.name).toBe("APIError")
    expect(SessionRecovery.isDeterministicAssistantError(converted)).toBe(false)
    expect(SessionRecovery.maxExtraRetries(converted)).toBe(2)
    expect(SessionRecovery.canContinueAssistant(converted, text)).toBe(true)
    expect(
      SessionRecovery.canContinueAssistant(converted, [
        { type: "tool", state: { status: "error", metadata: { resultUnknown: true } } },
      ]),
    ).toBe(false)
  })

  test("metadata causeCode and empty_response category keep technical recovery", () => {
    const withCause = api({
      message: "连接中断",
      statusCode: 200,
      metadata: { causeCode: "ECONNRESET", causeMessage: "连接中断" },
    })
    expect(ModelStatusClassify.classify(ModelStatusClassify.extract(withCause)).kind).toBe("network")
    expect(SessionRecovery.isDeterministicAssistantError(withCause)).toBe(false)
    expect(SessionRecovery.maxExtraRetries(withCause)).toBe(2)

    const empty = api({
      message: "响应内容为空",
      statusCode: 200,
      metadata: { failureCategory: "empty_response" },
    })
    expect(SessionRecovery.isDeterministicAssistantError(empty)).toBe(false)
    expect(SessionRecovery.maxExtraRetries(empty)).toBe(1)
  })

  test("real IdleTimeout and Chinese technical errors keep their recovery budget", () => {
    const idle = new ModelRouting.IdleTimeout()
    expect(SessionRecovery.isDeterministicAssistantError(idle)).toBe(false)
    expect(SessionRecovery.maxExtraRetries(idle)).toBe(1)
    expect(SessionRecovery.maxExtraRetries(api({ message: "模型连接超时，请重试", code: "ETIMEDOUT" }))).toBe(1)
    expect(SessionRecovery.maxExtraRetries(api({ message: "连接被重置，请重试", code: "ECONNRESET" }))).toBe(2)
    expect(SessionRecovery.maxExtraRetries(api({ message: "调用受限" }))).toBe(0)
    expect(SessionRecovery.isDeterministicAssistantError(api({ message: "调用受限" }))).toBe(true)
  })

  test("nested business errors and quota codes block automatic retry", () => {
    const nested = api({
      message: "Failed to process successful response",
      statusCode: 200,
      responseBody: '{"data":{"error":{"code":"insufficient_quota","message":"余额不足"}}}',
    })
    expect(SessionRecovery.maxExtraRetries(nested)).toBe(0)
    expect(SessionRecovery.canContinueAssistant(nested, text)).toBe(false)

    const rate = api({
      message: "rate limit",
      statusCode: 429,
      responseBody: '{"data":{"error":{"code":"insufficient_quota"}}}',
    })
    expect(SessionRecovery.maxExtraRetries(rate)).toBe(0)
    expect(SessionRecovery.canContinueAssistant(rate, text)).toBe(false)

    const permission = api({
      message: "wrapper",
      statusCode: 200,
      responseBody: '{"data":{"error":{"code":"model_access_denied","message":"权限不足"}}}',
    })
    expect(SessionRecovery.maxExtraRetries(permission)).toBe(0)
  })

  test("keeps every business category consistent between continue and retry budgets", () => {
    const cases = [
      { message: "已超出今日调用次数", statusCode: 429, continue: false, retries: 0 },
      { message: "已达到每月调用上限", statusCode: 429, continue: false, retries: 0 },
      { message: "已达到每小时请求上限", statusCode: 429, continue: true, retries: 2 },
      { message: "每秒请求数超限", statusCode: 429, continue: true, retries: 2 },
      { message: "TPM 超限", statusCode: 429, continue: true, retries: 2 },
      { message: "当前模型未开通", statusCode: 429, continue: false, retries: 0 },
      { message: "当前模型正在维护", statusCode: 503, continue: false, retries: 0 },
      { message: "当前模型已下架", statusCode: 404, continue: false, retries: 0 },
      { message: "当前账号已被冻结", statusCode: 403, continue: false, retries: 0 },
      { message: "当前模型不支持图片输入", statusCode: 400, continue: false, retries: 0 },
      { message: "附件大小超过限制", statusCode: 400, continue: false, retries: 0 },
      { message: "上下文长度超出限制", statusCode: 400, continue: false, retries: 0 },
      { message: "内容安全拒绝", statusCode: 400, continue: false, retries: 0 },
      { message: "调用受限", statusCode: 200, continue: false, retries: 0 },
      { message: "Model not found", statusCode: 404, continue: false, retries: 0 },
    ] as const
    for (const item of cases) {
      const error = api({ message: item.message, statusCode: item.statusCode })
      expect(SessionRecovery.canContinueAssistant(error, text), item.message).toBe(item.continue)
      expect(SessionRecovery.maxExtraRetries(error), item.message).toBe(item.retries)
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

describe("continuation helpers", () => {
  test("parses and removes the hidden status marker", () => {
    expect(SessionRecovery.parseContinuationStatus("more text\n<!-- octo-recovery-status: complete -->")).toMatchObject({
      text: "more text",
      status: "complete",
      marker: true,
      validMarker: true,
    })
    expect(SessionRecovery.parseContinuationStatus("more text\n<!-- octo-recovery-status: pending -->")).toMatchObject({
      text: "more text",
      status: "pending",
      validMarker: true,
    })
  })

  test("missing or malformed status is unknown", () => {
    expect(SessionRecovery.parseContinuationStatus("more text")).toMatchObject({
      text: "more text",
      status: "unknown",
      marker: false,
      validMarker: false,
    })
    expect(
      SessionRecovery.parseContinuationStatus("more text\n<!-- octo-recovery-status: maybe -->"),
    ).toMatchObject({
      text: "more text",
      status: "unknown",
      marker: true,
      validMarker: false,
    })
    expect(
      SessionRecovery.parseContinuationStatus("more text\n<!-- octo-recovery-status: complete -->\ntrailing"),
    ).toMatchObject({
      text: "more text\ntrailing",
      status: "unknown",
      marker: true,
      validMarker: false,
    })
  })

  test("removes a long suffix overlap and rejects repeats/rewrites", () => {
    const original = "one two three four five six seven eight nine ten"
    const merged = SessionRecovery.mergeContinuationText(original, "three four five six seven eight nine ten eleven")
    expect(merged).toEqual({
      ok: true,
      text: `${original} eleven`,
      added: " eleven",
    })
    expect(SessionRecovery.mergeContinuationText(original, original)).toEqual({ ok: false, reason: "repeat" })
    expect(SessionRecovery.mergeContinuationText(original, `${original} eleven`)).toEqual({
      ok: false,
      reason: "rewrite",
    })
    expect(
      SessionRecovery.mergeContinuationText(original, "one two three four five six seven eight nine eleven"),
    ).toMatchObject({ ok: false, reason: "rewrite" })
  })

  test("detects open code fences and recovery metadata", () => {
    expect(SessionRecovery.hasOpenCodeFence("before\n```ts\nconst x = 1")).toBe(true)
    expect(SessionRecovery.hasOpenCodeFence("before\n```ts\nconst x = 1\n```\nafter")).toBe(false)
    expect(
      SessionRecovery.hasProviderPrivateReasoning([{ type: "reasoning", metadata: { signature: "private" } }]),
    ).toBe(true)
    expect(
      SessionRecovery.hasProviderPrivateReasoning([{ type: "reasoning", metadata: { leadingTextPartID: "p" } }]),
    ).toBe(false)
    const part = {
      type: "text",
      text: "done",
      metadata: { recovery: { autoContinue: true, status: "pending" } },
    }
    expect(SessionRecovery.hasAutoContinueMarker([part])).toBe(true)
    expect(SessionRecovery.recoveryStatusFromParts([part])).toBe("pending")
  })

  test("recognizes continuation failures", () => {
    const error = new MessageV2.StreamIncompleteError({ message: "connection reset" }).toObject()
    expect(SessionRecovery.isContinuationFailure(error)).toBe(true)
  })

  test("treats a numeric compacted timestamp as a cleared tool result", () => {
    expect(
      SessionRecovery.hasCompactedTool([
        { type: "tool", state: { status: "completed", time: { compacted: 1730000000000 } } },
      ]),
    ).toBe(true)
    expect(
      SessionRecovery.hasCompactedTool([{ type: "tool", state: { status: "completed", time: {} } }]),
    ).toBe(false)
  })

  test("buffers partial recovery markers without hiding ordinary comments", () => {
    expect(SessionRecovery.recoveryMarkerStart("text\n<!-- octo-recovery-status: complete -->")).toBeGreaterThan(0)
    expect(SessionRecovery.recoveryMarkerStart("text\n<!-- ordinary comment -->")).toBe(-1)
    expect(SessionRecovery.partialRecoveryMarkerStart("text\n<!-- octo-recovery-statu")).toBeGreaterThan(0)
    expect(SessionRecovery.partialRecoveryMarkerStart("text\n<!-- ordinary")).toBe(-1)
    expect(SessionRecovery.stripPartialRecoveryMarkerSuffix("text\n<!-- octo-recovery-statu")).toBe("text\n")
    expect(
      SessionRecovery.stripPartialRecoveryMarkerSuffix("text\n<!-- octo-recovery-status: complete -->"),
    ).toBe("text\n<!-- octo-recovery-status: complete -->")
  })

  test("classifies safe and unsafe continuation tools", () => {
    const completed = { type: "tool", state: { status: "completed", output: "ok", time: {} } }
    const failed = { type: "tool", state: { status: "error", error: "failed", metadata: {} } }
    const pending = { type: "tool", state: { status: "pending", input: {} } }
    const running = { type: "tool", state: { status: "running", input: {} } }
    const unknown = {
      type: "tool",
      state: { status: "error", error: "failed", metadata: { resultUnknown: true } },
    }
    const interrupted = {
      type: "tool",
      state: { status: "error", error: "aborted", metadata: { interrupted: true } },
    }
    const compacted = {
      type: "tool",
      state: { status: "completed", output: "ok", time: { compacted: 1730000000000 } },
    }
    const providerExecuted = {
      type: "tool",
      metadata: { providerExecuted: true },
      state: { status: "completed", output: "ok", time: {} },
    }

    expect(SessionRecovery.hasUnsafeToolForContinuation([completed])).toBe(false)
    expect(SessionRecovery.hasUnsafeToolForContinuation([failed])).toBe(false)
    for (const part of [pending, running, unknown, interrupted, compacted, providerExecuted]) {
      expect(SessionRecovery.hasUnsafeToolForContinuation([part])).toBe(true)
    }
    expect(SessionRecovery.hasConfirmedToolResult([completed])).toBe(true)
    expect(SessionRecovery.hasConfirmedToolResult([failed])).toBe(true)
    expect(SessionRecovery.hasConfirmedToolResult([pending])).toBe(false)
    expect(SessionRecovery.hasConfirmedToolResult([unknown])).toBe(false)
  })

  test("classifies continuation part types", () => {
    expect(SessionRecovery.isContinuationPartSafe({ type: "text", text: "ok" })).toBe(true)
    expect(SessionRecovery.isContinuationPartSafe({ type: "text", text: "x", synthetic: true })).toBe(false)
    expect(SessionRecovery.isContinuationPartSafe({ type: "reasoning", text: "ok" })).toBe(true)
    expect(
      SessionRecovery.isContinuationPartSafe({
        type: "reasoning",
        text: "private",
        metadata: { signature: "sig" },
      }),
    ).toBe(false)
    expect(SessionRecovery.isContinuationPartSafe({ type: "step-start" })).toBe(true)
    expect(SessionRecovery.isContinuationPartSafe({ type: "patch", hash: "x" })).toBe(true)
    expect(SessionRecovery.isContinuationPartSafe({ type: "file" })).toBe(false)
    expect(SessionRecovery.isContinuationPartSafe({ type: "snapshot" })).toBe(false)
    expect(
      SessionRecovery.isContinuationPartSafe({
        type: "tool",
        state: { status: "completed", output: "ok", time: {} },
      }),
    ).toBe(true)
    expect(
      SessionRecovery.isContinuationPartSafe({
        type: "tool",
        state: { status: "running", input: {} },
      }),
    ).toBe(false)
  })
})
