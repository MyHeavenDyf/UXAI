import { describe, expect, test } from "bun:test"
import { ModelStatusProbe, type ProviderSummary } from "../../src/model-status/probe"

function summary(overrides: Partial<ProviderSummary> = {}): ProviderSummary {
  return {
    id: "ascend",
    source: "config",
    key: "secret-key",
    options: { baseURL: "https://api.test/v1" },
    models: {
      "glm-5.3": { id: "glm-5.3", api: { id: "glm-5.3", url: "https://fallback.test/v1", npm: "@ai-sdk/openai-compatible" } },
    },
    ...overrides,
  }
}

describe("ModelStatusProbe.buildTarget", () => {
  test("uses configured baseURL and appends /models", () => {
    const target = ModelStatusProbe.buildTarget(summary(), {})!
    expect(target.url).toBe("https://api.test/v1/models")
    expect(target.headers["Authorization"]).toBe("Bearer secret-key")
    expect(target.capabilities.modelListApi).toBe(true)
  })

  test("falls back to the model api url", () => {
    const target = ModelStatusProbe.buildTarget(summary({ options: {} }), {})!
    expect(target.url).toBe("https://fallback.test/v1/models")
  })

  test("prefers the remote api url", () => {
    const target = ModelStatusProbe.buildTarget(summary(), {}, "https://remote.test/v1/")!
    expect(target.url).toBe("https://remote.test/v1/models")
  })

  test("substitutes environment variables", () => {
    const target = ModelStatusProbe.buildTarget(
      summary({ options: { baseURL: "https://${HOST}/v1" } }),
      { HOST: "env.test" },
    )!
    expect(target.url).toBe("https://env.test/v1/models")
  })

  test("keeps explicit authorization headers", () => {
    const target = ModelStatusProbe.buildTarget(summary({ options: { baseURL: "https://api.test/v1", headers: { authorization: "Token abc" } } }), {})!
    expect(target.headers["authorization"]).toBe("Token abc")
    expect(target.headers["Authorization"]).toBeUndefined()
  })

  test("skips providers we cannot probe safely", () => {
    expect(
      ModelStatusProbe.buildTarget(
        summary({
          models: { m: { id: "m", api: { id: "m", url: "https://api.test", npm: "@ai-sdk/anthropic" } } },
        }),
        {},
      ),
    ).toBeUndefined()
    expect(ModelStatusProbe.buildTarget(summary({ models: {} }), {})).toBeUndefined()
    expect(
      ModelStatusProbe.buildTarget(summary({ key: undefined, options: { baseURL: "https://api.test", requires_api_key: true } }), {}),
    ).toBeUndefined()
    expect(ModelStatusProbe.buildTarget(summary({ options: { baseURL: "not-a-url" } }), {})).toBeUndefined()
  })
})

const target = ModelStatusProbe.buildTarget(summary(), {})!

function response(status: number, body = "", headers: Record<string, string> = {}) {
  return new Response(body, { status, headers })
}

describe("ModelStatusProbe.probe", () => {
  test("healthy response", async () => {
    const outcome = await ModelStatusProbe.probe(target, {
      timeoutMs: 1000,
      fetchImpl: async () => response(200, '{"data":[]}'),
    })
    expect(outcome.kind).toBe("healthy")
  })

  test("401 is a definitive account failure", async () => {
    const outcome = await ModelStatusProbe.probe(target, {
      timeoutMs: 1000,
      fetchImpl: async () => response(401, "unauthorized"),
    })
    expect(outcome.kind).toBe("failure")
    if (outcome.kind !== "failure") return
    expect(outcome.classification).toEqual({ kind: "definitive", reasonCode: "AUTH_FAILED", scope: "account" })
  })

  test("404 / 405 / 403 mean the endpoint is unsupported, not a failure", async () => {
    for (const status of [403, 404, 405]) {
      const outcome = await ModelStatusProbe.probe(target, { timeoutMs: 1000, fetchImpl: async () => response(status) })
      expect(outcome.kind).toBe("unsupported")
    }
  })

  test("429 is a rate limit with retry-after", async () => {
    const outcome = await ModelStatusProbe.probe(target, {
      timeoutMs: 1000,
      fetchImpl: async () => response(429, "rate limited", { "retry-after": "12" }),
    })
    expect(outcome.kind).toBe("failure")
    if (outcome.kind !== "failure") return
    expect(outcome.classification.kind).toBe("rate_limited")
    if (outcome.classification.kind !== "rate_limited") return
    expect(outcome.classification.retryAfterMs).toBe(12_000)
  })

  test("5xx is a transient provider failure", async () => {
    const outcome = await ModelStatusProbe.probe(target, { timeoutMs: 1000, fetchImpl: async () => response(503, "oops") })
    expect(outcome.kind).toBe("failure")
    if (outcome.kind !== "failure") return
    expect(outcome.classification.kind).toBe("transient")
  })

  test("network errors are classified as network, not provider failures", async () => {
    const outcome = await ModelStatusProbe.probe(target, {
      timeoutMs: 1000,
      fetchImpl: async () => {
        throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } })
      },
    })
    expect(outcome.kind).toBe("failure")
    if (outcome.kind !== "failure") return
    expect(outcome.classification).toEqual({ kind: "network", reasonCode: "NETWORK_ERROR" })
  })

  test("timeouts are classified as timeouts", async () => {
    const outcome = await ModelStatusProbe.probe(target, {
      timeoutMs: 20,
      fetchImpl: (async (_input: any, init?: any) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("The operation timed out", "TimeoutError")))
        })) as unknown as typeof fetch,
    })
    expect(outcome.kind).toBe("failure")
    if (outcome.kind !== "failure") return
    expect(outcome.classification).toEqual({ kind: "timeout", reasonCode: "REQUEST_TIMEOUT" })
  })

  test("never sends an inference request", async () => {
    const calls: { url: string; method?: string }[] = []
    await ModelStatusProbe.probe(target, {
      timeoutMs: 1000,
      fetchImpl: async (input: any, init?: any) => {
        calls.push({ url: String(input), method: init?.method })
        return response(200, "{}")
      },
    })
    expect(calls).toEqual([{ url: "https://api.test/v1/models", method: "GET" }])
  })

  test("error messages are redacted", async () => {
    const outcome = await ModelStatusProbe.probe(target, {
      timeoutMs: 1000,
      fetchImpl: async () => response(500, "failed with Authorization: Bearer supersecrettoken"),
    })
    expect(outcome.kind).toBe("failure")
    if (outcome.kind !== "failure") return
    expect(outcome.errorMessage).not.toContain("supersecrettoken")
  })
})
