import { describe, expect, test } from "bun:test"
import { APICallError } from "ai"
import { SessionRecovery } from "../../src/session/recovery"
import { createThinkingSplitter, type ThinkingSplitterEvent } from "../../src/session/thinking-splitter"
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
      { message: "Unauthorized", statusCode: 401, continue: false, retries: 0 },
      { message: "OctoAgent 登录已失效，请重新登录", statusCode: 401, continue: false, retries: 0 },
      { message: "该模型今日暂停服务，请联系管理员", statusCode: 401, continue: false, retries: 0 },
      { message: "当前账号没有使用该模型的权限", statusCode: 401, continue: false, retries: 0 },
      { message: "Permission denied: cannot read attachment", statusCode: 403, continue: false, retries: 0 },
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
    for (const prefix of ["<", "<!", "<!-", "<!--", "<!-- ", "<!-- o", "<!-- octo-", "<!-- octo-recovery-"]) {
      expect(SessionRecovery.partialRecoveryMarkerStart(`text${prefix}`)).toBe(4)
    }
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

describe("continuation overlap streaming", () => {
  const lengths = [0, 1, 10, 12, 32, 64, 128, 255, 256, 257, 300, 511, 512, 513, 1024]
  const newText = "★新结论abcd"
  const original = (() => {
    let seed = 42
    const alphabet = "天地玄黄宇宙洪荒日月盈昃辰宿列张寒来暑往秋收冬藏闰余成岁律吕调阳云腾致雨露结为霜金生丽水玉出昆冈剑号巨阙珠称夜光"
    let text = ""
    for (let i = 0; i < 3000; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      text += alphabet[seed % alphabet.length]
    }
    return text
  })()

  const continuation = (duplicate: number) => (duplicate === 0 ? "" : original.slice(-duplicate)) + newText

  const bySize = (text: string, size: number) => {
    const chunks: string[] = []
    for (let index = 0; index < text.length; index += size) chunks.push(text.slice(index, index + size))
    return chunks
  }

  const randomChunks = (text: string, initial: number) => {
    let seed = initial
    const chunks: string[] = []
    let index = 0
    while (index < text.length) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      const size = 1 + (seed % 7)
      chunks.push(text.slice(index, index + size))
      index += size
    }
    return chunks
  }

  const run = (input: string, chunks: string[]) => {
    const matcher = SessionRecovery.createContinuationOverlapMatcher(input)
    let added = ""
    for (const chunk of chunks) {
      const result = matcher.push(chunk)
      if (result.status === "reject") return { added, rejected: result.reason as string | undefined }
      added += result.added
    }
    const end = matcher.end()
    if (end.status === "reject") return { added, rejected: end.reason as string | undefined }
    return { added: added + end.added, rejected: undefined }
  }

  test("deduplicates every boundary length across every chunking method", () => {
    for (const duplicate of lengths) {
      const next = continuation(duplicate)
      const methods: Record<string, string[]> = {
        once: [next],
        char: bySize(next, 1),
        eight: bySize(next, 8),
        thirtyTwo: bySize(next, 32),
        random: randomChunks(next, 1000 + duplicate),
        duplicateEnd: [next.slice(0, duplicate), next.slice(duplicate)],
        newStart: [next.slice(0, duplicate + 1), next.slice(duplicate + 1)],
      }
      for (const chunks of Object.values(methods)) {
        const result = run(original, chunks)
        expect(result.rejected).toBeUndefined()
        expect(result.added).toBe(newText)
      }
    }
  })

  test("mergeContinuationText agrees for every boundary length", () => {
    for (const duplicate of lengths) {
      const next = continuation(duplicate)
      const merged = SessionRecovery.mergeContinuationText(original, next)
      expect(merged).toMatchObject({ ok: true, added: newText })
    }
  })

  test("keeps only the received new text when the stream is cut mid-conclusion", () => {
    const partial = newText.slice(0, 4)
    for (const duplicate of lengths) {
      const next = (duplicate === 0 ? "" : original.slice(-duplicate)) + partial
      const result = run(original, bySize(next, 1))
      expect(result.added).toBe(partial)
    }
  })

  test("keeps the original body when only duplicated content arrives", () => {
    for (const duplicate of lengths) {
      const next = duplicate === 0 ? "" : original.slice(-duplicate)
      expect(run(original, bySize(next, 1)).added).toBe("")
      expect(run(original, [next]).added).toBe("")
    }
  })
})

describe("long continuation overlap matrix", () => {
  const lengths = [0, 1, 256, 1024, 8191, 8192, 8193, 12000, 30000, 100000]
  const baseOverlaps = [0, 1, 10, 128, 256, 1024, 8192]

  const makeOriginal = (length: number) => {
    if (length === 0) return ""
    const title = `UNIQUE-REPORT-TITLE-${length}-`
    let seed = 1000 + length
    const alphabet = "天地玄黄宇宙洪荒日月盈昃辰宿列张寒来暑往秋收冬藏闰余成岁律吕调阳云腾致雨露结为霜金生丽水玉出昆冈剑号巨阙珠称夜光"
    let body = ""
    while (title.length + body.length < length) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      body += alphabet[seed % alphabet.length]
    }
    return (title + body).slice(0, length)
  }

  const overlapsFor = (length: number) => {
    const values = new Set<number>()
    for (const overlap of baseOverlaps) {
      if (overlap <= length) values.add(overlap)
    }
    if (length > 8192) values.add(Math.min(length, 9000))
    values.add(length)
    return [...values].sort((a, b) => a - b)
  }

  const chunkFixed = (text: string, size: number) => {
    const chunks: string[] = []
    for (let index = 0; index < text.length; index += size) chunks.push(text.slice(index, index + size))
    return chunks
  }

  const chunkRandom = (text: string, seed: number) => {
    const chunks: string[] = []
    let state = seed
    let index = 0
    while (index < text.length) {
      state = (state * 1103515245 + 12345) & 0x7fffffff
      const size = 1 + (state % 7)
      chunks.push(text.slice(index, index + size))
      index += size
    }
    return chunks
  }

  const run = (original: string, next: string, chunks: () => Iterable<string>) => {
    const matcher = SessionRecovery.createContinuationOverlapMatcher(original)
    let added = ""
    for (const chunk of chunks()) {
      const result = matcher.push(chunk)
      if (result.status === "reject") return { added, rejected: result.reason as string | undefined }
      added += result.added
    }
    const end = matcher.end()
    if (end.status === "reject") return { added, rejected: end.reason as string | undefined }
    return { added: added + end.added, rejected: undefined }
  }

  test("deduplicates full rewrites and suffix overlaps beyond 8192 for every length", () => {
    for (const length of lengths) {
      const original = makeOriginal(length)
      for (const overlap of overlapsFor(length)) {
        const newText = `★新增结论-${length}-${overlap}-END`
        const next = original.slice(length - overlap) + newText
        const methods: Array<[string, () => Iterable<string>]> = [
          ["once", () => [next]],
          ["fixed60", () => chunkFixed(next, 60)],
          ["random", () => chunkRandom(next, 9000 + length + overlap)],
          ["boundary", () => [next.slice(0, overlap), next.slice(overlap)]],
        ]
        for (const [name, chunks] of methods) {
          const result = run(original, next, chunks)
          expect(result.rejected, `${length}/${overlap}/${name}`).toBeUndefined()
          expect(result.added, `${length}/${overlap}/${name}`).toBe(newText)
        }
      }
    }
  })

  test("produces the same result when streamed one character at a time", () => {
    for (const length of lengths) {
      const original = makeOriginal(length)
      const overlaps = overlapsFor(length)
      const selected = [
        overlaps[0]!,
        overlaps[Math.floor(overlaps.length / 2)]!,
        overlaps[overlaps.length - 1]!,
      ]
      for (const overlap of new Set(selected)) {
        const newText = `★逐字结论-${length}-${overlap}-END`
        const next = original.slice(length - overlap) + newText
        const result = run(original, next, function* () {
          for (const ch of next) yield ch
        })
        expect(result.rejected, `${length}/${overlap}`).toBeUndefined()
        expect(result.added, `${length}/${overlap}`).toBe(newText)
      }
    }
  })

  test("keeps the original body when duplicate-prefix detection is interrupted mid-stream", () => {
    const original = makeOriginal(20000)
    const partialPrefix = original.slice(0, 12000)
    const interrupted = run(original, partialPrefix, function* () {
      for (const ch of partialPrefix) yield ch
    })
    expect(interrupted.rejected).toBeUndefined()
    expect(interrupted.added).toBe("")

    const fullPlusPartial = original + "新增"
    const cut = run(original, fullPlusPartial, function* () {
      for (const ch of fullPlusPartial) yield ch
    })
    expect(cut.rejected).toBeUndefined()
    expect(cut.added).toBe("新增")
  })

  test("rejects a long partial rewrite from the beginning but keeps short shared titles", () => {
    const original = makeOriginal(20000)
    const rewrite = original.slice(0, 12000) + "改写后的新内容"
    const rejected = run(original, rewrite, () => [rewrite])
    expect(rejected.rejected).toBe("rewrite")
    expect(rejected.added).toBe("")

    const shortShared = original.slice(0, 24) + "正常新增内容"
    const accepted = run(original, shortShared, () => [shortShared])
    expect(accepted.rejected).toBeUndefined()
    expect(accepted.added).toBe(shortShared)
  })
})

describe("recovery marker streaming", () => {
  const runFilter = (chunks: string[]) => {
    const filter = SessionRecovery.createRecoveryMarkerFilter()
    let visible = ""
    for (const chunk of chunks) visible += filter.push(chunk)
    return { visible, ...filter.end() }
  }

  const runWithSplitter = (chunks: string[]) => {
    const splitter = createThinkingSplitter()
    const filter = SessionRecovery.createRecoveryMarkerFilter()
    let visible = ""
    const apply = (events: ThinkingSplitterEvent[]) => {
      for (const event of events) {
        if (event.type === "text") visible += filter.push(event.delta)
        else if (event.type === "text-rewrite") {
          visible = ""
          filter.reset()
        }
      }
    }
    for (const chunk of chunks) apply(splitter.push(chunk))
    apply(splitter.endTextPart())
    return { visible, ...filter.end() }
  }

  const statuses = ["complete", "pending", "unknown"] as const
  const marker = (status: (typeof statuses)[number]) => `<!-- octo-recovery-status: ${status} -->`

  test("recognizes every legal marker at every split position, per char, and with mixed content", () => {
    for (const status of statuses) {
      const full = `正文\n${marker(status)}`
      for (let index = 0; index <= full.length; index++) {
        for (const run of [runFilter, runWithSplitter]) {
          const result = run([full.slice(0, index), full.slice(index)])
          expect(result.visible.trim()).toBe("正文")
          expect(result.status).toBe(status)
          expect(result.validMarker).toBe(true)
        }
      }
      for (const run of [runFilter, runWithSplitter]) {
        const result = run([...full])
        expect(result.visible.trim()).toBe("正文")
        expect(result.status).toBe(status)
        expect(result.validMarker).toBe(true)
      }
      for (const run of [runFilter, runWithSplitter]) {
        const result = run(["正文", "\n<!-- octo-", "recovery-", "status: ", status, " -->"])
        expect(result.visible.trim()).toBe("正文")
        expect(result.status).toBe(status)
        expect(result.validMarker).toBe(true)
      }
      for (const run of [runFilter, runWithSplitter]) {
        const result = run(["正文\n<!-- ordinary comment -->\n更多\n", marker(status)])
        expect(result.visible).toContain("<!-- ordinary comment -->")
        expect(result.visible).toContain("更多")
        expect(result.visible).not.toContain("octo-recovery-status")
        expect(result.status).toBe(status)
        expect(result.validMarker).toBe(true)
      }
    }
  })

  test("supports CRLF and allowed whitespace inside the marker", () => {
    const result = runFilter(["正文\r\n<!--\tocto-recovery-status:\tcomplete\t-->\r\n"])
    expect(result.visible.trim()).toBe("正文")
    expect(result.status).toBe("complete")
    expect(result.validMarker).toBe(true)
    const split = runWithSplitter(["正文\r\n<!--", "\tocto-recovery-status:", "\tcomplete", "\t-->", "\r\n"])
    expect(split.visible.trim()).toBe("正文")
    expect(split.status).toBe("complete")
    expect(split.validMarker).toBe(true)
  })

  test("handles deterministic pseudo-random multi-chunk splits", () => {
    const split = (text: string, initial: number) => {
      let seed = initial
      const random = () => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff
        return seed / 0x7fffffff
      }
      const chunks: string[] = []
      let index = 0
      while (index < text.length) {
        const size = 1 + Math.floor(random() * 7)
        chunks.push(text.slice(index, index + size))
        index += size
      }
      return chunks
    }
    for (const status of statuses) {
      const full = `正文\n<!-- ordinary comment -->\n更多\n${marker(status)}`
      for (const run of [runFilter, runWithSplitter]) {
        const result = run(split(full, 123456789 + status.length))
        expect(result.visible).toContain("<!-- ordinary comment -->")
        expect(result.visible).not.toContain("octo-recovery-status")
        expect(result.status).toBe(status)
        expect(result.validMarker).toBe(true)
      }
    }
  })

  test("drops every unclosed marker prefix at every cut position without leaking fragments", () => {
    const body = "正文\n"
    const full = `${body}${marker("complete")}`
    for (let index = body.length; index < full.length; index++) {
      for (const run of [runFilter, runWithSplitter]) {
        const result = run([full.slice(0, index)])
        expect(result.visible.trim()).toBe("正文")
        expect(result.visible).not.toContain("octo-recovery-status")
        expect(result.visible).not.toContain("<!--")
        expect(result.validMarker).toBe(false)
      }
    }
  })

  test("handles missing, invalid, duplicate, trailing and ordinary comments", () => {
    expect(runFilter(["正文没有标记"])).toMatchObject({
      visible: "正文没有标记",
      status: "unknown",
      markerSeen: false,
      validMarker: false,
    })
    const invalid = runFilter(["正文\n<!-- octo-recovery-status: maybe -->"])
    expect(invalid.visible.trim()).toBe("正文")
    expect(invalid).toMatchObject({ status: "unknown", markerSeen: true, validMarker: false })

    const duplicate = runFilter(["正文\n", marker("complete"), "\n", marker("pending")])
    expect(duplicate.visible.trim()).toBe("正文")
    expect(duplicate).toMatchObject({ status: "unknown", markerSeen: true, validMarker: false })

    const trailing = runFilter(["正文\n", marker("complete"), "\n额外正文"])
    expect(trailing.visible).toContain("额外正文")
    expect(trailing.visible).not.toContain("octo-recovery-status")
    expect(trailing).toMatchObject({ status: "unknown", markerSeen: true, validMarker: false })

    const ordinary = runFilter(["<div>正文</div>\n<!-- ordinary html comment -->\n```html\n<!-- code comment -->\n```"])
    expect(ordinary.visible).toContain("<!-- ordinary html comment -->")
    expect(ordinary.visible).toContain("<!-- code comment -->")
    expect(ordinary).toMatchObject({ status: "unknown", markerSeen: false, validMarker: false })
  })

  test("parseContinuationStatus also strips an unclosed marker suffix", () => {
    expect(
      SessionRecovery.parseContinuationStatus("正文\n<!-- octo-recovery-status: complete"),
    ).toMatchObject({
      text: "正文",
      status: "unknown",
      marker: true,
      validMarker: false,
    })
  })
})

describe("recovery task status", () => {
  const taskPart = (recoveryStatus?: "complete" | "pending" | "unknown") => ({
    type: "tool",
    tool: "task",
    state: {
      status: "completed",
      output: "partial report",
      time: {},
      metadata: recoveryStatus ? { recoveryStatus } : {},
    },
  })

  test("does not treat a completed task tool with partial business status as confirmed", () => {
    for (const status of ["pending", "unknown"] as const) {
      const parts = [taskPart(status)]
      expect(SessionRecovery.hasConfirmedToolResult(parts)).toBe(false)
      expect(SessionRecovery.hasReusableToolResult(parts)).toBe(true)
      expect(SessionRecovery.hasUnfinishedTaskResult(parts)).toBe(true)
      expect(SessionRecovery.taskRecoveryStatus(parts[0])).toBe(status)
    }
    expect(SessionRecovery.hasConfirmedToolResult([taskPart("complete")])).toBe(true)
    expect(SessionRecovery.hasConfirmedToolResult([taskPart()])).toBe(true)
  })

  test("model complete marker cannot override a pending or unknown subtask", () => {
    for (const status of ["pending", "unknown"] as const) {
      const parts = [
        { type: "text", text: "summary", metadata: { recovery: { autoContinue: true, status: "complete" } } },
        taskPart(status),
      ]
      expect(SessionRecovery.effectiveRecoveryStatusFromParts(parts)).toBe(status)
    }
    expect(
      SessionRecovery.effectiveRecoveryStatusFromParts([
        { type: "text", text: "summary", metadata: { recovery: { autoContinue: true, status: "complete" } } },
        { type: "tool", state: { status: "running", input: {} } },
      ]),
    ).toBe("unknown")
  })

  test("uses the latest result for the same child session instead of an older partial", () => {
    const task = (callID: string, recoveryStatus: "complete" | "pending") => ({
      type: "tool",
      tool: "task",
      callID,
      state: {
        status: "completed",
        output: "report",
        time: {},
        metadata: { sessionId: "ses_child", recoveryStatus },
      },
    })
    const older = task("call_old", "pending")
    const latest = task("call_new", "complete")
    const text = {
      type: "text",
      text: "summary",
      metadata: { recovery: { autoContinue: true, status: "complete" } },
    }
    expect(SessionRecovery.latestTaskStatus([older, latest])).toBe("complete")
    expect(SessionRecovery.hasUnfinishedTaskResult([older, latest])).toBe(false)
    expect(SessionRecovery.effectiveRecoveryStatusFromParts([text, older, latest])).toBe("complete")
    expect(SessionRecovery.latestTaskStatus([latest, older])).toBe("pending")
  })

  test("recognizes explicit failures and only strict legacy error output headers", () => {
    const completed = (output: string, metadata?: Record<string, unknown>) => ({
      type: "tool",
      tool: "task",
      state: { status: "completed", output, time: {}, ...(metadata ? { metadata } : {}) },
    })
    const legacy = completed(
      `task_id: ses_child\n\n<task_result status="error">\n子代理执行失败:SSE read timed out\n</task_result>`,
    )
    expect(SessionRecovery.taskRecoveryStatus(legacy)).toBe("unknown")
    expect(SessionRecovery.hasConfirmedToolResult([legacy])).toBe(false)

    const legacyComplete = completed(
      `task_id: ses_child\n\n<task_result status="error">\n子代理执行失败:SSE read timed out\n</task_result>`,
      { recoveryStatus: "complete" },
    )
    expect(SessionRecovery.taskRecoveryStatus(legacyComplete)).toBe("unknown")

    const explicit = completed("ignored", { recoveryStatus: "unknown", taskStatus: "failed" })
    expect(SessionRecovery.taskRecoveryStatus(explicit)).toBe("unknown")

    const normal = completed("normal report mentions error and 失败 in prose")
    expect(SessionRecovery.taskRecoveryStatus(normal)).toBe("complete")

    const quoted = completed(
      `task_id: ses_child\n\n<task_result>\n示例:\n<task_result status="error">\n</task_result>`,
    )
    expect(SessionRecovery.taskRecoveryStatus(quoted)).toBe("complete")
  })
})

describe("thinking splitter interrupted end", () => {
  const textOf = (events: ThinkingSplitterEvent[]) =>
    events
      .filter((event): event is Extract<ThinkingSplitterEvent, { type: "text" }> => event.type === "text")
      .map((event) => event.delta)
      .join("")

  test("drops a partial thinking tag suffix when the stream is interrupted", () => {
    const splitter = createThinkingSplitter()
    const events = [...splitter.push("答案<thi"), ...splitter.endTextPart({ interrupted: true })]
    expect(textOf(events)).toBe("答案")
    expect(splitter.endTextPart({ interrupted: true })).toEqual([])
  })

  test("drops a partial close tag from unclosed thinking instead of polluting text", () => {
    const splitter = createThinkingSplitter()
    const events = [...splitter.push("<think>思考</thi"), ...splitter.endTextPart({ interrupted: true })]
    expect(textOf(events)).toBe("")
    expect(events.some((event) => event.type === "thinking" && event.text === "思考")).toBe(true)
  })

  test("normal end still releases literal trailing text", () => {
    const splitter = createThinkingSplitter()
    expect(textOf([...splitter.push("答案<"), ...splitter.endTextPart()])).toBe("答案<")
  })
})
