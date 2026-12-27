import { describe, expect, test } from "bun:test"
import type { NamedError } from "@opencode-ai/core/util/error"
import { APICallError, EmptyResponseBodyError, InvalidResponseDataError } from "ai"
import { setTimeout as sleep } from "node:timers/promises"
import { Effect, Exit, Fiber, Layer, Schedule } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { SessionRetry } from "../../src/session/retry"
import { MessageV2 } from "../../src/session/message-v2"
import { ProviderID } from "../../src/provider/schema"
import { SessionID } from "../../src/session/schema"
import { SessionStatus } from "../../src/session/status"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const providerID = ProviderID.make("test")
const retryProvider = "test"
const it = testEffect(Layer.mergeAll(SessionStatus.defaultLayer, CrossSpawnSpawner.defaultLayer))

function apiError(headers?: Record<string, string>): MessageV2.APIError {
  return MessageV2.APIError.Schema.parse(
    new MessageV2.APIError({
      message: "boom",
      isRetryable: true,
      responseHeaders: headers,
    }).toObject(),
  )
}

function wrap(message: unknown): ReturnType<NamedError["toObject"]> {
  return { name: "", data: { message } }
}

describe("session.retry.delay", () => {
  test("uses bounded initial and second delays when headers are missing", () => {
    const error = apiError()
    const delays = Array.from({ length: 10 }, (_, index) => SessionRetry.delay(index + 1, error, 0))
    expect(delays).toStrictEqual([500, 1500, 1500, 1500, 1500, 1500, 1500, 1500, 1500, 1500])
  })

  test("prefers retry-after-ms when shorter than exponential", () => {
    const error = apiError({ "retry-after-ms": "1500" })
    expect(SessionRetry.delay(4, error)).toBe(1500)
  })

  test("uses retry-after seconds when reasonable", () => {
    const error = apiError({ "retry-after": "30" })
    expect(SessionRetry.delay(3, error)).toBe(30000)
  })

  test("accepts http-date retry-after values", () => {
    const date = new Date(Date.now() + 20000).toUTCString()
    const error = apiError({ "retry-after": date })
    const d = SessionRetry.delay(1, error)
    expect(d).toBeGreaterThanOrEqual(19000)
    expect(d).toBeLessThanOrEqual(20000)
  })

  test("prefers recorded metadata retryAt over a relative Retry-After header", () => {
    const now = Date.now()
    const error = MessageV2.APIError.Schema.parse(
      new MessageV2.APIError({
        message: "boom",
        isRetryable: true,
        responseHeaders: { "retry-after": "60" },
        metadata: { retryAt: String(now + 30_000) },
      }).toObject(),
    )
    const d = SessionRetry.delay(1, error)
    expect(d).toBeGreaterThanOrEqual(29_000)
    expect(d).toBeLessThanOrEqual(31_000)
  })

  test("ignores invalid retry hints", () => {
    const error = apiError({ "retry-after": "not-a-number" })
    expect(SessionRetry.delay(1, error, 0)).toBe(500)
  })

  test("ignores malformed date retry hints", () => {
    const error = apiError({ "retry-after": "Invalid Date String" })
    expect(SessionRetry.delay(1, error, 0)).toBe(500)
  })

  test("ignores past date retry hints", () => {
    const pastDate = new Date(Date.now() - 5000).toUTCString()
    const error = apiError({ "retry-after": pastDate })
    expect(SessionRetry.delay(1, error, 0)).toBe(500)
  })

  test("uses retry-after values even when exceeding 10 minutes with headers", () => {
    const error = apiError({ "retry-after": "50" })
    expect(SessionRetry.delay(1, error)).toBe(50000)

    const longError = apiError({ "retry-after-ms": "700000" })
    expect(SessionRetry.delay(1, longError)).toBe(700000)
  })

  test("caps oversized header delays to the runtime timer limit", () => {
    const error = apiError({ "retry-after-ms": "999999999999" })
    expect(SessionRetry.delay(1, error)).toBe(SessionRetry.RETRY_MAX_DELAY)
  })

  it.live("policy updates retry status and increments attempts", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const sessionID = SessionID.make("session-retry-test")
        const error = apiError({ "retry-after-ms": "0" })
        const status = yield* SessionStatus.Service

        const step = yield* Schedule.toStepWithMetadata(
          SessionRetry.policy({
            provider: "test",
            parse: (err) => MessageV2.APIError.Schema.parse(err),
            set: (info) =>
              status.set(sessionID, {
                type: "retry",
                attempt: info.attempt,
                message: info.message,
                next: info.next,
              }),
          }),
        )
        yield* step(error)
        yield* step(error)

        expect(yield* status.get(sessionID)).toMatchObject({
          type: "retry",
          attempt: 2,
          message: "boom",
        })
      }),
    ),
  )

  it.effect("stops stream-incomplete retries at the bounded limit", () =>
    Effect.gen(function* () {
      let attempts = 0
      const error = new MessageV2.StreamIncompleteError({
        message: "Response stream ended without a finish reason.",
      }).toObject()
      const fiber = yield* Effect.forkChild(
        Effect.retry(
          Effect.suspend(() => {
            attempts += 1
            return Effect.fail(error)
          }),
          SessionRetry.policy({
            provider: "test",
            parse: () => error,
            set: () => Effect.void,
          }),
        ).pipe(Effect.exit),
      )
      for (let i = 0; i < 10; i++) {
        yield* Effect.yieldNow
        yield* TestClock.adjust("1 minute")
      }
      const result = yield* Fiber.join(fiber)
      expect(attempts).toBe(SessionRetry.STREAM_INCOMPLETE_MAX_RETRIES + 1)
      expect(Exit.isFailure(result)).toBe(true)
    }),
  )

  it.effect("stops empty-success-response retries after one extra attempt", () =>
    Effect.gen(function* () {
      let attempts = 0
      const error = MessageV2.APIError.Schema.parse(
        new MessageV2.APIError({
          message: "Empty response body",
          isRetryable: true,
          metadata: { failureCategory: "empty_response" },
        }).toObject(),
      )
      const fiber = yield* Effect.forkChild(
        Effect.retry(
          Effect.suspend(() => {
            attempts += 1
            return Effect.fail(error)
          }),
          SessionRetry.policy({
            provider: "test",
            parse: (input) => MessageV2.APIError.Schema.parse(input),
            set: () => Effect.void,
          }),
        ).pipe(Effect.exit),
      )
      for (let i = 0; i < 10; i++) {
        yield* Effect.yieldNow
        yield* TestClock.adjust("1 minute")
      }
      const result = yield* Fiber.join(fiber)
      expect(attempts).toBe(SessionRetry.EMPTY_RESPONSE_MAX_RETRIES + 1)
      expect(Exit.isFailure(result)).toBe(true)
    }),
  )

  it.effect("does not enter a long Retry-After wait", () =>
    Effect.gen(function* () {
      let attempts = 0
      const error = MessageV2.APIError.Schema.parse(
        new MessageV2.APIError({
          message: "rate limit",
          isRetryable: true,
          statusCode: 429,
          responseHeaders: { "retry-after": "3600" },
        }).toObject(),
      )
      const fiber = yield* Effect.forkChild(
        Effect.retry(
          Effect.suspend(() => {
            attempts += 1
            return Effect.fail(error)
          }),
          SessionRetry.policy({
            provider: "test",
            parse: (input) => MessageV2.APIError.Schema.parse(input),
            set: () => Effect.void,
          }),
        ).pipe(Effect.exit),
      )
      for (let i = 0; i < 5; i++) {
        yield* Effect.yieldNow
        yield* TestClock.adjust("1 hour")
      }
      const result = yield* Fiber.join(fiber)
      expect(attempts).toBe(1)
      expect(Exit.isFailure(result)).toBe(true)
    }),
  )

  it.effect("stops when cumulative Retry-After exceeds the automatic wait budget", () =>
    Effect.gen(function* () {
      let attempts = 0
      const error = MessageV2.APIError.Schema.parse(
        new MessageV2.APIError({
          message: "rate limit",
          isRetryable: true,
          statusCode: 429,
          responseHeaders: { "retry-after": "6" },
        }).toObject(),
      )
      const fiber = yield* Effect.forkChild(
        Effect.retry(
          Effect.suspend(() => {
            attempts += 1
            return Effect.fail(error)
          }),
          SessionRetry.policy({
            provider: "test",
            parse: (input) => MessageV2.APIError.Schema.parse(input),
            set: () => Effect.void,
          }),
        ).pipe(Effect.exit),
      )
      for (let i = 0; i < 10; i++) {
        yield* Effect.yieldNow
        yield* TestClock.adjust("1 minute")
      }
      const result = yield* Fiber.join(fiber)
      expect(attempts).toBe(2)
      expect(Exit.isFailure(result)).toBe(true)
    }),
  )

  it.effect("allows two extra retries for 503 but none for quota exhaustion", () =>
    Effect.gen(function* () {
      const run = (error: MessageV2.APIError) =>
        Effect.gen(function* () {
          let attempts = 0
          const fiber = yield* Effect.forkChild(
            Effect.retry(
              Effect.suspend(() => {
                attempts += 1
                return Effect.fail(error)
              }),
              SessionRetry.policy({
                provider: "test",
                parse: (input) => MessageV2.APIError.Schema.parse(input),
                set: () => Effect.void,
              }),
            ).pipe(Effect.exit),
          )
          for (let i = 0; i < 10; i++) {
            yield* Effect.yieldNow
            yield* TestClock.adjust("1 minute")
          }
          yield* Fiber.join(fiber)
          return attempts
        })
      const unavailable = yield* run(
        new MessageV2.APIError({
          message: "service unavailable",
          isRetryable: false,
          statusCode: 503,
        }),
      )
      const quota = yield* run(
        new MessageV2.APIError({
          message: "insufficient_quota",
          isRetryable: true,
          statusCode: 429,
          responseBody: '{"error":{"code":"insufficient_quota"}}',
        }),
      )
      expect(unavailable).toBe(3)
      expect(quota).toBe(1)
    }),
  )

  it.effect("does not retry daily limits, model access or maintenance but bounds hourly limits", () =>
    Effect.gen(function* () {
      const run = (error: MessageV2.APIError) =>
        Effect.gen(function* () {
          let attempts = 0
          const fiber = yield* Effect.forkChild(
            Effect.retry(
              Effect.suspend(() => {
                attempts += 1
                return Effect.fail(error)
              }),
              SessionRetry.policy({
                provider: "test",
                parse: (input) => MessageV2.APIError.Schema.parse(input),
                set: () => Effect.void,
              }),
            ).pipe(Effect.exit),
          )
          for (let i = 0; i < 10; i++) {
            yield* Effect.yieldNow
            yield* TestClock.adjust("1 minute")
          }
          yield* Fiber.join(fiber)
          return attempts
        })
      const daily = yield* run(
        new MessageV2.APIError({ message: "已超出今日调用次数", isRetryable: true, statusCode: 429 }),
      )
      const model = yield* run(
        new MessageV2.APIError({ message: "当前模型未开通", isRetryable: true, statusCode: 429 }),
      )
      const maintenance = yield* run(
        new MessageV2.APIError({ message: "服务正在维护", isRetryable: true, statusCode: 503 }),
      )
      const hourly = yield* run(
        new MessageV2.APIError({ message: "已达到每小时请求上限", isRetryable: true, statusCode: 429 }),
      )
      expect(daily).toBe(1)
      expect(model).toBe(1)
      expect(maintenance).toBe(1)
      expect(hourly).toBe(3)
    }),
  )

  it.effect("recovers an empty success response after one retry", () =>
    Effect.gen(function* () {
      let attempts = 0
      const error = MessageV2.APIError.Schema.parse(
        new MessageV2.APIError({
          message: "Empty response body",
          isRetryable: true,
          metadata: { failureCategory: "empty_response" },
        }).toObject(),
      )
      const fiber = yield* Effect.forkChild(
        Effect.retry(
          Effect.suspend(() => {
            attempts += 1
            return attempts === 1 ? Effect.fail(error) : Effect.succeed("ok")
          }),
          SessionRetry.policy({
            provider: "test",
            parse: (input) => MessageV2.APIError.Schema.parse(input),
            set: () => Effect.void,
          }),
        ).pipe(Effect.exit),
      )
      for (let i = 0; i < 5; i++) {
        yield* Effect.yieldNow
        yield* TestClock.adjust("1 minute")
      }
      const result = yield* Fiber.join(fiber)
      expect(attempts).toBe(2)
      expect(Exit.isSuccess(result)).toBe(true)
    }),
  )

  it.effect("keeps the generic retry limit for ordinary provider errors", () =>
    Effect.gen(function* () {
      let attempts = 0
      const error = apiError({ "retry-after-ms": "0" })
      const fiber = yield* Effect.forkChild(
        Effect.retry(
          Effect.suspend(() => {
            attempts += 1
            return Effect.fail(error)
          }),
          SessionRetry.policy({
            provider: "test",
            parse: (input) => MessageV2.APIError.Schema.parse(input),
            set: () => Effect.void,
          }),
        ).pipe(Effect.exit),
      )
      for (let i = 0; i < 10; i++) {
        yield* Effect.yieldNow
        yield* TestClock.adjust("1 minute")
      }
      const result = yield* Fiber.join(fiber)
      expect(attempts).toBe(SessionRetry.RETRY_MAX_RETRIES + 1)
      expect(Exit.isFailure(result)).toBe(true)
    }),
  )
})

describe("session.retry.retryable", () => {
  test("retries an empty successful response but not client stream failures", () => {
    const empty = MessageV2.APIError.Schema.parse(
      new MessageV2.APIError({
        message: "Empty response body",
        isRetryable: true,
        metadata: { failureCategory: "empty_response" },
      }).toObject(),
    )
    expect(SessionRetry.retryable(empty, retryProvider)).toEqual({
      message: "Empty response body",
    })
    for (const failureCategory of ["client_stream", "sdk_error", "unknown"]) {
      const blocked = MessageV2.APIError.Schema.parse(
        new MessageV2.APIError({
          message: "response processing failed",
          isRetryable: true,
          metadata: { failureCategory },
        }).toObject(),
      )
      expect(SessionRetry.retryable(blocked, retryProvider)).toBeUndefined()
    }
  })

  test("maps too_many_requests json messages", () => {
    const error = wrap(JSON.stringify({ type: "error", error: { type: "too_many_requests" } }))
    expect(SessionRetry.retryable(error, retryProvider)).toEqual({ message: "Too Many Requests" })
  })

  test("maps overloaded provider codes", () => {
    const error = wrap(JSON.stringify({ code: "resource_exhausted" }))
    expect(SessionRetry.retryable(error, retryProvider)).toEqual({ message: "Provider is overloaded" })
  })

  test("does not retry unknown json messages", () => {
    const error = wrap(JSON.stringify({ error: { message: "no_kv_space" } }))
    expect(SessionRetry.retryable(error, retryProvider)).toBeUndefined()
  })

  test("does not throw on numeric error codes", () => {
    const error = wrap(JSON.stringify({ type: "error", error: { code: 123 } }))
    const result = SessionRetry.retryable(error, retryProvider)
    expect(result).toBeUndefined()
  })

  test("returns undefined for non-json message", () => {
    const error = wrap("not-json")
    expect(SessionRetry.retryable(error, retryProvider)).toBeUndefined()
  })

  test("retries plain text rate limit errors from Alibaba", () => {
    const msg =
      "Upstream error from Alibaba: Request rate increased too quickly. To ensure system stability, please adjust your client logic to scale requests more smoothly over time."
    const error = wrap(msg)
    expect(SessionRetry.retryable(error, retryProvider)).toEqual({ message: msg })
  })

  test("retries plain text rate limit errors", () => {
    const msg = "Rate limit exceeded, please try again later"
    const error = wrap(msg)
    expect(SessionRetry.retryable(error, retryProvider)).toEqual({ message: msg })
  })

  test("retries too many requests in plain text", () => {
    const msg = "Too many requests, please slow down"
    const error = wrap(msg)
    expect(SessionRetry.retryable(error, retryProvider)).toEqual({ message: msg })
  })

  test("retries incomplete response streams but not other SDK response-conversion errors", () => {
    const incomplete = new MessageV2.StreamIncompleteError({
      message: "Response stream ended without a finish reason.",
    }).toObject()
    expect(SessionRetry.retryable(incomplete, retryProvider)).toEqual({
      message: "Response stream ended without a finish reason.",
    })

    const converted = MessageV2.fromError(
      new InvalidResponseDataError({ data: undefined, message: "Expected 'id' to be a string." }),
      { providerID },
    )
    expect(MessageV2.StreamIncompleteError.isInstance(converted)).toBe(false)
    expect(SessionRetry.retryable(converted, retryProvider)).toBeUndefined()
  })

  test("maps the AI SDK missing finish-reason error to StreamIncompleteError", () => {
    const result = MessageV2.fromError(
      new InvalidResponseDataError({
        data: undefined,
        message: "Response stream ended without a finish reason.",
      }),
      { providerID },
    )
    expect(MessageV2.StreamIncompleteError.isInstance(result)).toBe(true)
    if (!MessageV2.StreamIncompleteError.isInstance(result)) throw new Error("expected StreamIncompleteError")
    expect(result.data.message).toBe("Response stream ended without a finish reason.")
  })

  test("maps wrapped APICallError stream-incomplete errors without overriding explicit auth or rate limits", () => {
    const message = "Response stream ended without a finish reason."
    const cause = new InvalidResponseDataError({ data: undefined, message })
    const wrapped = new APICallError({
      message: "provider wrapper",
      url: "https://example.test/v1/chat/completions",
      requestBodyValues: {},
      cause,
    })
    const result = MessageV2.fromError(wrapped, { providerID })
    expect(MessageV2.StreamIncompleteError.isInstance(result)).toBe(true)
    expect(SessionRetry.retryable(result, retryProvider)).toEqual({ message })

    const serverWrapped = new APICallError({
      message: "provider wrapper",
      url: "https://example.test/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 500,
      cause,
    })
    expect(MessageV2.StreamIncompleteError.isInstance(MessageV2.fromError(serverWrapped, { providerID }))).toBe(true)

    const auth = new APICallError({
      message: "unauthorized",
      url: "https://example.test/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 401,
      cause,
    })
    const authResult = MessageV2.fromError(auth, { providerID })
    expect(MessageV2.StreamIncompleteError.isInstance(authResult)).toBe(false)
    expect(MessageV2.APIError.isInstance(authResult)).toBe(true)
    expect(SessionRetry.retryable(authResult, retryProvider)).toBeUndefined()

    const rate = new APICallError({
      message: "too many requests",
      url: "https://example.test/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 429,
      cause,
    })
    const rateResult = MessageV2.fromError(rate, { providerID })
    expect(MessageV2.StreamIncompleteError.isInstance(rateResult)).toBe(false)
    expect(MessageV2.APIError.isInstance(rateResult)).toBe(true)
    expect(SessionRetry.retryable(rateResult, retryProvider)).toBeDefined()
  })

  test("maps an empty successful response body to retryable empty_response", () => {
    const wrapped = new APICallError({
      message: "Failed to process successful response",
      url: "https://example.test/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 200,
      cause: new EmptyResponseBodyError({}),
    })
    const result = MessageV2.fromError(wrapped, { providerID })
    expect(MessageV2.APIError.isInstance(result)).toBe(true)
    if (!MessageV2.APIError.isInstance(result)) throw new Error("expected APIError")
    expect(result.data.metadata?.failureCategory).toBe("empty_response")
    expect(SessionRetry.retryable(result, retryProvider)).toBeDefined()
  })

  test("does not retry unknown 2xx response-processing failures without proof of safe replay", () => {
    const error = MessageV2.APIError.Schema.parse(
      new MessageV2.APIError({
        message: "Failed to process successful response",
        isRetryable: false,
        statusCode: 200,
        metadata: { failureCategory: "unknown" },
      }).toObject(),
    )
    expect(SessionRetry.retryable(error, retryProvider)).toBeUndefined()
  })

  test("maps nested AbortError to non-retryable cancellation even with retryable outer status", () => {
    const error = new APICallError({
      message: "provider unavailable",
      url: "https://example.test/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 503,
      cause: new DOMException("Aborted", "AbortError"),
    })
    const result = MessageV2.fromError(error, { providerID })
    expect(MessageV2.AbortedError.isInstance(result)).toBe(true)
    expect(SessionRetry.retryable(result, retryProvider)).toBeUndefined()
  })

  test("does not retry context overflow errors", () => {
    const error = new MessageV2.ContextOverflowError({
      message: "Input exceeds context window of this model",
      responseBody: '{"error":{"code":"context_length_exceeded"}}',
    }).toObject()

    expect(SessionRetry.retryable(error, retryProvider)).toBeUndefined()
  })

  test("does not retry generic 500 errors without an explicit overload signal", () => {
    const error = MessageV2.APIError.Schema.parse(
      new MessageV2.APIError({
        message: "Internal server error",
        isRetryable: false,
        statusCode: 500,
        responseBody: '{"type":"api_error","message":"Internal server error"}',
      }).toObject(),
    )

    expect(SessionRetry.retryable(error, retryProvider)).toBeUndefined()
  })

  test("retries 502 bad gateway errors", () => {
    const error = MessageV2.APIError.Schema.parse(
      new MessageV2.APIError({
        message: "Bad gateway",
        isRetryable: false,
        statusCode: 502,
      }).toObject(),
    )

    expect(SessionRetry.retryable(error, retryProvider)).toEqual({ message: "Bad gateway" })
  })

  test("retries 503 service unavailable errors", () => {
    const error = MessageV2.APIError.Schema.parse(
      new MessageV2.APIError({
        message: "Service unavailable",
        isRetryable: false,
        statusCode: 503,
      }).toObject(),
    )

    expect(SessionRetry.retryable(error, retryProvider)).toEqual({ message: "Service unavailable" })
  })

  test("does not retry 4xx errors when isRetryable is false", () => {
    const error = MessageV2.APIError.Schema.parse(
      new MessageV2.APIError({
        message: "Bad request",
        isRetryable: false,
        statusCode: 400,
      }).toObject(),
    )

    expect(SessionRetry.retryable(error, retryProvider)).toBeUndefined()
  })

  test("retries ZlibError decompression failures", () => {
    const error = MessageV2.APIError.Schema.parse(
      new MessageV2.APIError({
        message: "Response decompression failed",
        isRetryable: true,
        metadata: { code: "ZlibError" },
      }).toObject(),
    )

    const retryable = SessionRetry.retryable(error, retryProvider)
    expect(retryable).toBeDefined()
    expect(retryable).toEqual({ message: "Response decompression failed" })
  })

  test("does not retry free tier quota errors", () => {
    const error = MessageV2.APIError.Schema.parse(
      new MessageV2.APIError({
        message: "Free usage exceeded",
        isRetryable: true,
        statusCode: 429,
        responseBody: JSON.stringify({
          type: "error",
          error: { type: "FreeUsageLimitError", message: "Free usage exceeded" },
        }),
      }).toObject(),
    )

    expect(SessionRetry.retryable(error, retryProvider)).toBeUndefined()
  })

  test("does not retry Go quota errors", () => {
    const error = MessageV2.APIError.Schema.parse(
      new MessageV2.APIError({
        message: "Subscription quota exceeded. You can continue using free models.",
        isRetryable: true,
        statusCode: 429,
        responseHeaders: {
          "retry-after": "19380",
        },
        responseBody: JSON.stringify({
          type: "error",
          error: {
            type: "GoUsageLimitError",
            message: "Subscription quota exceeded. You can continue using free models.",
          },
          metadata: {
            workspace: "wrk_01K6XGM22R6FM8JVABE9XDQXGH",
            limitName: "5 hour",
          },
        }),
      }).toObject(),
    )

    expect(SessionRetry.retryable(error, retryProvider)).toBeUndefined()
  })
})

describe("session.message-v2.fromError", () => {
  test.concurrent(
    "converts ECONNRESET socket errors to retryable APIError",
    async () => {
      using server = Bun.serve({
        port: 0,
        idleTimeout: 8,
        async fetch(_req) {
          return new Response(
            new ReadableStream({
              async pull(controller) {
                controller.enqueue("Hello,")
                await sleep(10000)
                controller.enqueue(" World!")
                controller.close()
              },
            }),
            { headers: { "Content-Type": "text/plain" } },
          )
        },
      })

      const error = await fetch(new URL("/", server.url.origin))
        .then((res) => res.text())
        .catch((e) => e)

      const result = MessageV2.fromError(error, { providerID })

      expect(MessageV2.APIError.isInstance(result)).toBe(true)
      if (!MessageV2.APIError.isInstance(result)) throw new Error("expected APIError")
      expect(result.data.isRetryable).toBe(true)
      expect(result.data.message).toBe("Connection reset by server")
      expect(result.data.metadata?.code).toBe("ECONNRESET")
      expect(result.data.metadata?.message).toInclude("socket connection")
    },
    15_000,
  )

  test("ECONNRESET socket error is retryable", () => {
    const error = MessageV2.APIError.Schema.parse(
      new MessageV2.APIError({
        message: "Connection reset by server",
        isRetryable: true,
        metadata: { code: "ECONNRESET", message: "The socket connection was closed unexpectedly" },
      }).toObject(),
    )

    const retryable = SessionRetry.retryable(error, retryProvider)
    expect(retryable).toBeDefined()
    expect(retryable).toEqual({ message: "Connection reset by server" })
  })

  test("marks OpenAI 404 status codes as retryable", () => {
    const error = new APICallError({
      message: "boom",
      url: "https://api.openai.com/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 404,
      responseHeaders: { "content-type": "application/json" },
      responseBody: '{"error":"boom"}',
      isRetryable: false,
    })
    const result = MessageV2.fromError(error, { providerID: ProviderID.make("openai") })
    if (!MessageV2.APIError.isInstance(result)) throw new Error("expected APIError")
    expect(result.data.isRetryable).toBe(true)
  })

  test("converts OpenAI server_error stream chunks to retryable APIError", () => {
    const result = MessageV2.fromError(
      {
        message: JSON.stringify({
          type: "error",
          sequence_number: 2,
          error: {
            type: "server_error",
            code: "server_error",
            message: "An error occurred while processing your request.",
            param: null,
          },
        }),
      },
      { providerID: ProviderID.make("openai") },
    )

    expect(MessageV2.APIError.isInstance(result)).toBe(true)
    if (!MessageV2.APIError.isInstance(result)) throw new Error("expected APIError")
    expect(result.data.isRetryable).toBe(true)
    expect(SessionRetry.retryable(result, retryProvider)).toEqual({ message: "An error occurred while processing your request." })
  })
})

describe("session.retry.policy manual peak", () => {
  const makeError = (input: { message: string; statusCode?: number; headers?: Record<string, string> }) =>
    MessageV2.APIError.Schema.parse(
      new MessageV2.APIError({
        message: input.message,
        isRetryable: true,
        statusCode: input.statusCode,
        responseHeaders: input.headers,
      }).toObject(),
    )

  const run = (errors: MessageV2.APIError[], opts: { manual: boolean; random?: () => number }) =>
    Effect.gen(function* () {
      let attempts = 0
      const fiber = yield* Effect.forkChild(
        Effect.retry(
          Effect.suspend(() => {
            const index = attempts
            attempts += 1
            return Effect.fail(errors[Math.min(index, errors.length - 1)])
          }),
          SessionRetry.policy({
            provider: "test",
            manualInteractive: opts.manual,
            random: opts.random,
            parse: (input) => MessageV2.APIError.Schema.parse(input),
            set: () => Effect.void,
          }),
        ).pipe(Effect.exit),
      )
      for (let i = 0; i < 10; i++) {
        yield* Effect.yieldNow
        yield* TestClock.adjust("1 minute")
      }
      const result = yield* Fiber.join(fiber)
      return { attempts, result }
    })

  const rateLimit = (seconds: number) =>
    makeError({ message: "rate limit", statusCode: 429, headers: { "retry-after": String(seconds) } })

  it.effect("uses the manual 60s budget for a 30s Retry-After and stops after one retry", () =>
    Effect.gen(function* () {
      const value = yield* run([rateLimit(30)], { manual: true, random: () => 0.5 })
      expect(value.attempts).toBe(2)
      expect(Exit.isFailure(value.result)).toBe(true)
    }),
  )

  it.effect("allows a 60s Retry-After but does not retry 61s", () =>
    Effect.gen(function* () {
      const sixty = yield* run([rateLimit(60)], { manual: true, random: () => 0.5 })
      expect(sixty.attempts).toBe(2)
      expect(Exit.isFailure(sixty.result)).toBe(true)

      const sixtyOne = yield* run([rateLimit(61)], { manual: true, random: () => 0.5 })
      expect(sixtyOne.attempts).toBe(1)
      expect(Exit.isFailure(sixtyOne.result)).toBe(true)
    }),
  )

  it.effect("keeps the shared 10s budget for non-manual requests", () =>
    Effect.gen(function* () {
      const value = yield* run([rateLimit(30)], { manual: false, random: () => 0.5 })
      expect(value.attempts).toBe(1)
      expect(Exit.isFailure(value.result)).toBe(true)
    }),
  )

  it.effect("waits 60s for server Retry-After and 8-12s for busy", () =>
    Effect.gen(function* () {
      const captures: number[] = []
      const step = (error: MessageV2.APIError) =>
        Effect.gen(function* () {
          const scheduleStep = yield* Schedule.toStep(
            SessionRetry.policy({
              provider: "test",
              manualInteractive: true,
              random: () => 0.5,
              parse: (input) => MessageV2.APIError.Schema.parse(input),
              set: (info) => {
                captures.push(info.next)
                return Effect.void
              },
            }),
          )
          yield* scheduleStep(0, error)
        })

      yield* step(rateLimit(60))
      expect(captures).toEqual([60_000])
      captures.length = 0
      yield* step(makeError({ message: "service unavailable", statusCode: 503 }))
      expect(captures).toEqual([10_000])
    }),
  )

  it.effect("retries a manual busy request once and stops if the next error changes", () =>
    Effect.gen(function* () {
      const busy = makeError({ message: "service unavailable", statusCode: 503 })
      const network = makeError({ message: "ECONNRESET" })
      const value = yield* run([busy, network], { manual: true, random: () => 0.5 })
      expect(value.attempts).toBe(2)
      expect(Exit.isFailure(value.result)).toBe(true)
    }),
  )

  it.effect("retries a manual timeout once", () =>
    Effect.gen(function* () {
      const value = yield* run([makeError({ message: "timeout" })], { manual: true, random: () => 0.5 })
      expect(value.attempts).toBe(2)
      expect(Exit.isFailure(value.result)).toBe(true)
    }),
  )
})
