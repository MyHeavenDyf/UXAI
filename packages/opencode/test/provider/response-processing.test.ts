import { describe, expect, test } from "bun:test"
import vm from "node:vm"
import { APICallError, EmptyResponseBodyError } from "ai"
import { ProviderError } from "../../src/provider/error"
import { ProviderID } from "../../src/provider/schema"
import { resolveChunkIdleTimeout, wrapBodyForDebug, wrapSSE } from "../../src/provider/provider"
import { MessageV2 } from "../../src/session/message-v2"
import { SessionRetry } from "../../src/session/retry"
import { ModelStatusClassify } from "../../src/model-status/classify"
import { SessionRecovery } from "../../src/session/recovery"

const providerID = ProviderID.make("test")
const failureMessage = ProviderError.RESPONSE_PROCESSING_FAILURE_MESSAGE

function apiWrapper(cause?: unknown, statusCode = 200) {
  return new APICallError({
    message: failureMessage,
    url: "https://example.test/v1/chat/completions?api_key=url-secret",
    requestBodyValues: {},
    statusCode,
    responseHeaders: { "content-type": "text/event-stream" },
    cause,
  })
}

function converted(cause?: unknown, statusCode = 200) {
  return MessageV2.fromError(apiWrapper(cause, statusCode), { providerID })
}

function codedError(message: string, code: string) {
  return Object.assign(new Error(message), { code })
}

describe("ProviderError response-processing diagnostics", () => {
  test("extracts nested, plain, string, cross-realm and cyclic causes with bounded depth", () => {
    const inner = codedError("socket reset", "ECONNRESET")
    const cross = vm.runInNewContext('const e = new Error("cross-runtime"); e.code = "ECONNRESET"; e')
    expect(ProviderError.causeSummary({ message: "root", cause: { message: "plain", cause: inner } })).toEqual({
      message: "plain",
      code: "ECONNRESET",
    })
    expect(ProviderError.causeSummary({ message: "root", cause: "Empty response body" })).toEqual({
      message: "Empty response body",
    })
    expect(ProviderError.causeSummary({ message: "root", cause: cross })).toEqual({
      name: "Error",
      message: "cross-runtime",
      code: "ECONNRESET",
    })

    const cycle = new Error("cycle")
    cycle.cause = cycle
    expect(() => ProviderError.causeSummary(cycle)).not.toThrow()
    expect(() => ModelStatusClassify.extract(cycle)).not.toThrow()

    let deep: any = { message: "level4", code: "TOO_DEEP" }
    for (const message of ["level3", "level2", "level1"]) deep = { message, cause: deep }
    expect(ProviderError.causeSummary({ message: "root", cause: deep })).toEqual({ message: "level1" })
  })

  test("separates empty responses, resets, client streams, SDK pipe errors, timeouts and unknown errors", () => {
    const classify = (cause: unknown, statusCode = 200) =>
      ModelStatusClassify.classify(ModelStatusClassify.extract(apiWrapper(cause, statusCode)))
    expect(classify(new EmptyResponseBodyError())).toEqual({
      kind: "empty_response",
      reasonCode: "PROVIDER_ERROR_TRANSIENT",
    })
    expect(classify(undefined, 204)).toEqual({
      kind: "empty_response",
      reasonCode: "PROVIDER_ERROR_TRANSIENT",
    })
    expect(classify(codedError("socket closed", "ECONNRESET"))).toEqual({
      kind: "network",
      reasonCode: "NETWORK_ERROR",
    })
    expect(classify(new TypeError("ReadableStream is locked"))).toEqual({
      kind: "client_stream",
      reasonCode: "STATUS_UNKNOWN",
    })
    expect(classify(new TypeError("Body is unusable: Body has already been read"))).toEqual({
      kind: "client_stream",
      reasonCode: "STATUS_UNKNOWN",
    })
    expect(classify(new TypeError("Cannot read properties of undefined (reading 'pipeThrough')"))).toEqual({
      kind: "sdk_error",
      reasonCode: "STATUS_UNKNOWN",
    })
    expect(classify(codedError("request timed out", "ETIMEDOUT"))).toEqual({
      kind: "timeout",
      reasonCode: "REQUEST_TIMEOUT",
    })
    expect(classify(new Error("unclassified"))).toEqual({
      kind: "unknown",
      reasonCode: "STATUS_UNKNOWN",
    })
    expect(classify(new TypeError("ReadableStream is locked")).kind).not.toBe(
      ModelStatusClassify.classify(ModelStatusClassify.extract(new Error("fetch failed"))).kind,
    )
  })

  test("keeps the original status and surfaces the raw upstream or cause message", () => {
    const empty = converted(new EmptyResponseBodyError())
    if (!MessageV2.APIError.isInstance(empty)) throw new Error("expected APIError")
    expect(empty.data).toMatchObject({
      message: "Empty response body",
      statusCode: 200,
      isRetryable: true,
      metadata: {
        failureCategory: "empty_response",
        causeName: "AI_EmptyResponseBodyError",
        causeMessage: "Empty response body",
      },
    })
    expect(empty.data.metadata?.url).not.toContain("url-secret")

    const noContent = converted(undefined, 204)
    if (!MessageV2.APIError.isInstance(noContent)) throw new Error("expected APIError")
    expect(noContent.data.statusCode).toBe(204)
    expect(noContent.data.message).toBe("Failed to process successful response")
    expect(noContent.data.isRetryable).toBe(true)
    expect(noContent.data.metadata?.failureCategory).toBe("empty_response")

    const reset = converted(codedError("socket closed", "ECONNRESET"))
    if (!MessageV2.APIError.isInstance(reset)) throw new Error("expected APIError")
    expect(reset.data.message).toBe("socket closed")
    expect(reset.data.isRetryable).toBe(true)
    expect(reset.data.metadata).toMatchObject({
      failureCategory: "connection_reset",
      causeCode: "ECONNRESET",
    })

    const locked = converted(new TypeError("ReadableStream is locked"))
    if (!MessageV2.APIError.isInstance(locked)) throw new Error("expected APIError")
    expect(locked.data).toMatchObject({
      message: "ReadableStream is locked",
      isRetryable: false,
      metadata: { failureCategory: "client_stream" },
    })
    expect(SessionRetry.retryable(locked, "test")).toBeUndefined()

    const pipe = converted(new TypeError("Cannot read properties of undefined (reading 'pipeThrough')"))
    if (!MessageV2.APIError.isInstance(pipe)) throw new Error("expected APIError")
    expect(pipe.data.message).toBe("Cannot read properties of undefined (reading 'pipeThrough')")
    expect(pipe.data.isRetryable).toBe(false)
    expect(pipe.data.metadata?.failureCategory).toBe("sdk_error")
    expect(SessionRetry.retryable(pipe, "test")).toBeUndefined()

    const unknown = converted(new Error("unclassified"))
    if (!MessageV2.APIError.isInstance(unknown)) throw new Error("expected APIError")
    expect(unknown.data.message).toBe("unclassified")
    expect(unknown.data.isRetryable).toBe(false)
    expect(unknown.data.metadata?.failureCategory).toBe("unknown")
    expect(SessionRetry.retryable(unknown, "test")).toBeUndefined()
  })

  test("unknown SDK wrapper keeps readable upstream business copy and blocks continue", () => {
    const raw = new APICallError({
      message: failureMessage,
      url: "https://example.test/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 200,
      isRetryable: true,
      responseBody: JSON.stringify({ data: { error: { message: "调用受限" } } }),
    })

    const parsed = ProviderError.parseAPICallError({ providerID, error: raw })
    expect(parsed.type).toBe("api_error")
    if (parsed.type === "api_error") {
      expect(parsed.message).toBe("调用受限")
      expect(parsed.metadata?.failureCategory).toBe("unknown")
      expect(parsed.metadata?.errorMessage).toBe(failureMessage)
      expect(parsed.responseBody).toContain("调用受限")
    }

    const result = MessageV2.fromError(raw, { providerID })
    expect(result.name).toBe("APIError")
    if (MessageV2.APIError.isInstance(result)) {
      expect(result.data.message).toBe("调用受限")
      expect(result.data.metadata?.failureCategory).toBe("unknown")
      expect(result.data.metadata?.errorMessage).toBe(failureMessage)
      expect(result.data.responseBody).toContain("调用受限")
    }
    expect(SessionRecovery.canContinueAssistant(result, [{ type: "text", text: "partial" }])).toBe(false)
    expect(SessionRecovery.isDeterministicAssistantError(result)).toBe(true)
  })

  test("keeps provider gateway error messages verbatim", () => {
    const jsonError = new APICallError({
      message: "Bad Request",
      url: "https://example.test/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 400,
      responseHeaders: { "content-type": "application/json" },
      responseBody: JSON.stringify({ error: { message: "gateway detail message" } }),
      isRetryable: false,
    })
    expect(ProviderError.parseAPICallError({ providerID, error: jsonError })).toMatchObject({
      type: "api_error",
      message: "gateway detail message",
    })

    const htmlError = new APICallError({
      message: "Unauthorized",
      url: "https://example.test/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 401,
      responseHeaders: { "content-type": "text/html" },
      responseBody: "<html><body>blocked by gateway</body></html>",
      isRetryable: false,
    })
    expect(ProviderError.parseAPICallError({ providerID, error: htmlError })).toMatchObject({
      type: "api_error",
      message: "<html><body>blocked by gateway</body></html>",
    })
  })

  test("keeps gateway messages for known stream error codes", () => {
    const quota = MessageV2.fromError(
      {
        type: "error",
        error: { code: "insufficient_quota", message: "gateway quota message" },
      },
      { providerID },
    )
    if (!MessageV2.APIError.isInstance(quota)) throw new Error("expected APIError")
    expect(quota.data.message).toBe("gateway quota message")

    const context = MessageV2.fromError(
      {
        type: "error",
        error: { code: "context_length_exceeded", message: "gateway context message" },
      },
      { providerID },
    )
    if (!MessageV2.ContextOverflowError.isInstance(context)) throw new Error("expected ContextOverflowError")
    expect(context.data.message).toBe("gateway context message")
  })

  test("converts direct empty-body and client-stream errors without an API wrapper", () => {
    const empty = MessageV2.fromError(new EmptyResponseBodyError(), { providerID })
    if (!MessageV2.APIError.isInstance(empty)) throw new Error("expected APIError")
    expect(empty.data.message).toBe("Empty response body")
    expect(empty.data.isRetryable).toBe(true)
    expect(empty.data.metadata?.failureCategory).toBe("empty_response")

    const locked = MessageV2.fromError(new TypeError("ReadableStream is locked"), { providerID })
    if (!MessageV2.APIError.isInstance(locked)) throw new Error("expected APIError")
    expect(locked.data.message).toBe("ReadableStream is locked")
    expect(locked.data.isRetryable).toBe(false)
    expect(locked.data.metadata?.failureCategory).toBe("client_stream")
  })

  test("retains nested causes and never throws on a cyclic cause chain", () => {
    const reset = converted(new Error("wrapper", { cause: codedError("socket closed", "UND_ERR_SOCKET") }))
    if (!MessageV2.APIError.isInstance(reset)) throw new Error("expected APIError")
    expect(reset.data.metadata).toMatchObject({
      failureCategory: "connection_reset",
      causeCode: "UND_ERR_SOCKET",
      causeMessage: "wrapper",
      causeName: "Error",
    })
    expect(SessionRetry.retryable(reset, "test")).toEqual({ message: "wrapper" })

    const cycle = new Error("cycle")
    cycle.cause = cycle
    expect(() => converted(cycle)).not.toThrow()
    const result = converted(cycle)
    if (!MessageV2.APIError.isInstance(result)) throw new Error("expected APIError")
    expect(result.data.metadata?.failureCategory).toBe("unknown")
  })

  test("diagnostic payload is bounded, redacted and contains no prompt or response body", () => {
    const secret = "Bearer abcdefghijklmnop"
    const cause = Object.assign(new Error(`socket closed Authorization: ${secret} api_key=topsecret`), {
      code: "ECONNRESET",
    })
    const payload = ProviderError.responseProcessingDiagnostic(apiWrapper(cause), {
      sessionID: "session-1",
      messageID: "message-1",
      requestID: "request-1",
      providerID: "provider-1",
      modelID: "model-1",
      routingMode: "auto",
      attempt: 2,
      elapsedMs: 12,
      bodyUsed: false,
      bodyLocked: true,
      firstChunkReceived: false,
      receivedBytes: 0,
      recoveryDecision: "failover",
    })
    expect(payload).toMatchObject({
      sessionID: "session-1",
      messageID: "message-1",
      requestID: "request-1",
      providerID: "provider-1",
      modelID: "model-1",
      routingMode: "auto",
      attempt: 2,
      statusCode: 200,
      contentType: "text/event-stream",
      elapsedMs: 12,
      bodyUsed: false,
      bodyLocked: true,
      firstChunkReceived: false,
      receivedBytes: 0,
      causeCode: "ECONNRESET",
      failureCategory: "connection_reset",
      recoveryDecision: "failover",
    })
    expect(JSON.stringify(payload)).not.toContain(secret)
    expect(JSON.stringify(payload)).not.toContain("topsecret")
    expect(JSON.stringify(payload)).not.toContain("url-secret")
    expect(payload).not.toHaveProperty("prompt")
    expect(payload).not.toHaveProperty("responseBody")
    expect(payload).not.toHaveProperty("authorization")

    const long = ProviderError.responseProcessingDiagnostic(
      apiWrapper(codedError("x".repeat(2000), "ECONNRESET")),
    )
    expect(String(long?.causeMessage).length).toBeLessThanOrEqual(501)
    expect(ProviderError.responseProcessingDiagnostic(new Error("not a response failure"))).toBeUndefined()
  })
})

describe("response body wrapper safety", () => {
  test("debug body wrapping is disabled by default and does not tee or clone", () => {
    const previous = process.env.OPENCODE_FETCH_BODY_DEBUG
    delete process.env.OPENCODE_FETCH_BODY_DEBUG
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1]))
        controller.close()
      },
    })
    const response = new Response(source)
    let tees = 0
    let clones = 0
    const originalTee = ReadableStream.prototype.tee
    const originalClone = Response.prototype.clone
    ;(ReadableStream.prototype as any).tee = function (...args: unknown[]) {
      tees++
      return (originalTee as any).apply(this, args)
    }
    ;(Response.prototype as any).clone = function (...args: unknown[]) {
      clones++
      return (originalClone as any).apply(this, args)
    }
    try {
      expect(wrapBodyForDebug(response, 1, 0)).toBe(response)
      expect(tees).toBe(0)
      expect(clones).toBe(0)
    } finally {
      ;(ReadableStream.prototype as any).tee = originalTee
      ;(Response.prototype as any).clone = originalClone
      if (previous === undefined) delete process.env.OPENCODE_FETCH_BODY_DEBUG
      else process.env.OPENCODE_FETCH_BODY_DEBUG = previous
    }
  })

  test("debug wrapper cancels both branches and throws when Response construction fails after tee", async () => {
    let cancelled = 0
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1]))
      },
      cancel() {
        cancelled++
      },
    })
    const response = {
      body: source,
      headers: 123,
      status: 200,
      statusText: "OK",
    } as unknown as Response
    expect(() => wrapBodyForDebug(response, 2, 0, true)).toThrow()
    await Bun.sleep(0)
    expect(cancelled).toBe(1)
    expect(source.locked).toBe(true)
  })

  test("debug wrapper keeps the real error when the incoming body is already locked", () => {
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1]))
        controller.close()
      },
    })
    const reader = source.getReader()
    const response = {
      body: source,
      headers: new Headers(),
      status: 200,
      statusText: "OK",
    } as unknown as Response
    try {
      expect(() => wrapBodyForDebug(response, 3, 0, true)).toThrow("locked")
    } finally {
      reader.releaseLock()
    }
  })

  test("debug wrapper preserves bytes when explicitly enabled", async () => {
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("first"))
        controller.enqueue(new TextEncoder().encode("second"))
        controller.close()
      },
    })
    const response = new Response(source, { headers: { "content-type": "text/event-stream" } })
    const wrapped = wrapBodyForDebug(response, 4, 0, true)
    expect(wrapped).not.toBe(response)
    expect(await new Response(wrapped.body).text()).toBe("firstsecond")
  })
})

describe("SSE wrapper resource handling", () => {
  function sse(body: ReadableStream<Uint8Array>) {
    return new Response(body, { headers: { "content-type": "text/event-stream" } })
  }
  function source(chunks: string[], close = true, onCancel?: () => void) {
    const encoder = new TextEncoder()
    let index = 0
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (index < chunks.length) {
          controller.enqueue(encoder.encode(chunks[index++]))
          return
        }
        if (close) controller.close()
      },
      cancel() {
        onCancel?.()
      },
    })
  }

  test("normal SSE output keeps order and releases reader and cleanup", async () => {
    let cleaned = 0
    const ctl = new AbortController()
    const body = source(["a", "b", "c"])
    const response = wrapSSE(sse(body), 1_000, ctl, undefined, () => cleaned++)
    expect(await response.text()).toBe("abc")
    expect(cleaned).toBe(1)
    expect(body.locked).toBe(false)
    await Bun.sleep(5)
    expect(cleaned).toBe(1)
  })

  test("idle timeout rejects and cleans up exactly once", async () => {
    let cleaned = 0
    const ctl = new AbortController()
    const response = wrapSSE(sse(source([], false)), 20, ctl, undefined, () => cleaned++)
    const reader = response.body!.getReader()
    await expect(reader.read()).rejects.toThrow("SSE read timed out")
    expect(cleaned).toBe(1)
    expect(ctl.signal.aborted).toBe(true)
    await Bun.sleep(40)
    expect(cleaned).toBe(1)
  })

  test("valid slow chunks keep the stream alive past the idle window", async () => {
    const encoder = new TextEncoder()
    const chunks = ["a", "b", "c", "d"]
    let index = 0
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (index >= chunks.length) {
          controller.close()
          return
        }
        await Bun.sleep(15)
        controller.enqueue(encoder.encode(chunks[index++]))
      },
    })
    let cleaned = 0
    const ctl = new AbortController()
    const response = wrapSSE(sse(body), 40, ctl, undefined, () => cleaned++)
    expect(await response.text()).toBe("abcd")
    expect(cleaned).toBe(1)
    expect(ctl.signal.aborted).toBe(false)
  })

  test("downstream cancellation cancels upstream, clears the timer and cleans up", async () => {
    let cleaned = 0
    let upstreamCancelled = 0
    const ctl = new AbortController()
    const response = wrapSSE(
      sse(source([], false, () => upstreamCancelled++)),
      20,
      ctl,
      undefined,
      () => cleaned++,
    )
    await response.body!.cancel("stop")
    expect(cleaned).toBe(1)
    expect(upstreamCancelled).toBe(1)
    expect(ctl.signal.aborted).toBe(true)
    await Bun.sleep(40)
    expect(cleaned).toBe(1)
  })

  test("upstream read errors propagate and release the reader", async () => {
    let cleaned = 0
    const ctl = new AbortController()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(codedError("socket reset", "ECONNRESET"))
      },
    })
    const response = wrapSSE(sse(body), 1_000, ctl, undefined, () => cleaned++)
    await expect(response.text()).rejects.toThrow("socket reset")
    expect(cleaned).toBe(1)
    expect(body.locked).toBe(false)
  })

  test("an already locked SSE body keeps its error and releases cleanup", () => {
    let cleaned = 0
    const ctl = new AbortController()
    const body = source(["a"])
    const reader = body.getReader()
    try {
      expect(() => wrapSSE(sse(body), 20, ctl, undefined, () => cleaned++)).toThrow("locked")
      expect(cleaned).toBe(1)
      expect(body.locked).toBe(true)
    } finally {
      reader.releaseLock()
    }
  })

  test("non-SSE responses are untouched and cleanup is released", () => {
    let cleaned = 0
    const ctl = new AbortController()
    const body = new Response("plain", { headers: { "content-type": "application/json" } })
    const response = wrapSSE(body, 20, ctl, undefined, () => cleaned++)
    expect(response).toBe(body)
    expect(cleaned).toBe(1)
  })
})

describe("SSE idle timeout setup", () => {
  const localURL = "https://octoai-llm.ucd.huawei.com/v1/chat/completions"

  test("local providers get the default chunk idle timeout without chunkTimeout", () => {
    const byId = resolveChunkIdleTimeout({ providerID: "bpit-beta", url: "https://example.test/v1" })
    expect(byId.timeoutMs).toBe(300_000)
    expect(byId.controller).toBeDefined()

    const byUrl = resolveChunkIdleTimeout({ providerID: "ascend", url: localURL })
    expect(byUrl.timeoutMs).toBe(300_000)
    expect(byUrl.controller).toBeDefined()
  })

  test("explicit request timeout or timeout false does not layer the local fallback", () => {
    for (const timeout of [60_000, false]) {
      const result = resolveChunkIdleTimeout({ timeout, providerID: "bpit-beta", url: localURL })
      expect(result.timeoutMs).toBeUndefined()
      expect(result.controller).toBeUndefined()
    }
  })

  test("explicit chunkTimeout wins and remote providers keep no default", () => {
    const configured = resolveChunkIdleTimeout({
      chunkTimeout: 15_000,
      timeout: 60_000,
      providerID: "bpit-beta",
      url: localURL,
    })
    expect(configured.timeoutMs).toBe(15_000)
    expect(configured.controller).toBeDefined()

    const remote = resolveChunkIdleTimeout({ providerID: "test", url: "https://example.test/v1" })
    expect(remote.timeoutMs).toBeUndefined()
    expect(remote.controller).toBeUndefined()
  })
})
