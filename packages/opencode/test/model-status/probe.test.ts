import { describe, expect, test } from "bun:test"
import { ModelStatusProbe, type FetchLike, type ProbeRequest } from "../../src/model-status/probe"

const base: ProbeRequest = { url: "https://api.test/v1/models", headers: { Authorization: "Bearer test-key" } }

function response(status: number, body = "", headers: Record<string, string> = {}) {
  return new Response(body, { status, headers })
}

function run(fetchImpl: FetchLike, options: { timeoutMs?: number; signal?: AbortSignal } = {}) {
  return ModelStatusProbe.probe({ ...base, fetchImpl }, { timeoutMs: options.timeoutMs ?? 1000, signal: options.signal })
}

describe("ModelStatusProbe.probe", () => {
  test("healthy response", async () => {
    const outcome = await run(async () => response(200, '{"data":[]}'))
    expect(outcome.kind).toBe("healthy")
  })

  test("401 is a definitive account failure", async () => {
    const outcome = await run(async () => response(401, "unauthorized"))
    expect(outcome.kind).toBe("failure")
    if (outcome.kind !== "failure") return
    expect(outcome.classification).toEqual({ kind: "definitive", reasonCode: "AUTH_FAILED", scope: "account" })
  })

  test("404 / 405 / 403 mean the endpoint is unsupported, not a failure", async () => {
    for (const status of [403, 404, 405]) {
      const outcome = await run(async () => response(status))
      expect(outcome.kind).toBe("unsupported")
    }
  })

  test("429 is a rate limit with retry-after", async () => {
    const outcome = await run(async () => response(429, "rate limited", { "retry-after": "12" }))
    expect(outcome.kind).toBe("failure")
    if (outcome.kind !== "failure") return
    expect(outcome.classification.kind).toBe("rate_limited")
    if (outcome.classification.kind !== "rate_limited") return
    expect(outcome.classification.retryAfterMs).toBe(12_000)
  })

  test("5xx is a transient provider failure", async () => {
    const outcome = await run(async () => response(503, "oops"))
    expect(outcome.kind).toBe("failure")
    if (outcome.kind !== "failure") return
    expect(outcome.classification.kind).toBe("transient")
  })

  test("network errors are classified as network, not provider failures", async () => {
    const outcome = await run(async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } })
    })
    expect(outcome.kind).toBe("failure")
    if (outcome.kind !== "failure") return
    expect(outcome.classification).toEqual({ kind: "network", reasonCode: "NETWORK_ERROR" })
  })

  test("timeouts are classified as timeouts", async () => {
    const outcome = await run(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("The operation timed out", "TimeoutError")))
        }),
      { timeoutMs: 20 },
    )
    expect(outcome.kind).toBe("failure")
    if (outcome.kind !== "failure") return
    expect(outcome.classification).toEqual({ kind: "timeout", reasonCode: "REQUEST_TIMEOUT" })
  })

  test("caller cancellation aborts the probe without recording a failure", async () => {
    const controller = new AbortController()
    const outcome = await run(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))
          controller.abort()
        }),
      { timeoutMs: 5_000, signal: controller.signal },
    )
    expect(outcome.kind).toBe("unsupported")
  })

  test("uses the provider supplied fetch and dispatcher", async () => {
    const calls: { url: string; method?: string; dispatcher?: unknown }[] = []
    await ModelStatusProbe.probe(
      {
        ...base,
        dispatcher: { marker: true },
        fetchImpl: async (url, init) => {
          calls.push({
            url,
            method: init?.method,
            dispatcher: (init as { dispatcher?: unknown } | undefined)?.dispatcher,
          })
          return response(200, "{}")
        },
      },
      { timeoutMs: 1000 },
    )
    expect(calls).toEqual([{ url: "https://api.test/v1/models", method: "GET", dispatcher: { marker: true } }])
  })

  test("never sends an inference request", async () => {
    const calls: { url: string; method?: string }[] = []
    await run(async (url, init) => {
      calls.push({ url, method: init?.method })
      return response(200, "{}")
    })
    expect(calls).toEqual([{ url: "https://api.test/v1/models", method: "GET" }])
  })

  test("error messages are redacted", async () => {
    const outcome = await run(async () => response(500, "failed with Authorization: Bearer supersecrettoken"))
    expect(outcome.kind).toBe("failure")
    if (outcome.kind !== "failure") return
    expect(outcome.errorMessage).not.toContain("supersecrettoken")
  })

  test("only whitelisted SDKs are probeable", () => {
    expect(ModelStatusProbe.PROBEABLE_NPM.has("@ai-sdk/openai-compatible")).toBe(true)
    expect(ModelStatusProbe.PROBEABLE_NPM.has("@ai-sdk/anthropic")).toBe(false)
  })

  test("reports the ids advertised by the model list", async () => {
    const outcome = await run(async () =>
      response(200, JSON.stringify({ data: [{ id: "glm-5.3" }, { id: "vendor/other" }] })),
    )
    expect(outcome.kind).toBe("healthy")
    if (outcome.kind !== "healthy") return
    expect([...(outcome.modelIds ?? [])].sort()).toEqual(["glm-5.3", "vendor/other"])
  })

  test("an unreadable model list is not treated as an empty list", async () => {
    for (const body of ["not json", '{"object":"list"}', '{"models":[{"name":"m1"}]}', "[]"]) {
      const outcome = await run(async () => response(200, body))
      expect(outcome.kind).toBe("healthy")
      if (outcome.kind !== "healthy") continue
      if (body === "[]") expect(outcome.modelIds?.size).toBe(0)
      else expect(outcome.modelIds).toBeUndefined()
    }
  })

  test("extractModelIds understands the common payload shapes", () => {
    expect([...(ModelStatusProbe.extractModelIds({ data: [{ id: "a" }, "b"] }) ?? [])].sort()).toEqual(["a", "b"])
    expect([...(ModelStatusProbe.extractModelIds([{ id: "a" }]) ?? [])]).toEqual(["a"])
    expect([...(ModelStatusProbe.extractModelIds({ models: ["a"] }) ?? [])]).toEqual(["a"])
    expect(ModelStatusProbe.extractModelIds("nope")).toBeUndefined()
    expect(ModelStatusProbe.extractModelIds(null)).toBeUndefined()
  })

  test("isModelListed matches exact ids, case differences and vendor prefixes", () => {
    const ids = new Set(["glm-5.3", "vendor/deepseek-v4"])
    expect(ModelStatusProbe.isModelListed(ids, "glm-5.3")).toBe(true)
    expect(ModelStatusProbe.isModelListed(ids, "GLM-5.3")).toBe(true)
    expect(ModelStatusProbe.isModelListed(ids, "deepseek-v4")).toBe(true)
    expect(ModelStatusProbe.isModelListed(ids, "vendor/deepseek-v4")).toBe(true)
    expect(ModelStatusProbe.isModelListed(ids, "vendor/glm-5.3")).toBe(true)
    expect(ModelStatusProbe.isModelListed(ids, "glm-5.2")).toBe(false)
    expect(ModelStatusProbe.isModelListed(ids, undefined)).toBe(false)
  })
})
