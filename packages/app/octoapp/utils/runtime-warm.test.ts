import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { setServerAuth } from "./headers"
import { warmRuntime } from "./runtime-warm"

const originalFetch = globalThis.fetch
const calls: Array<{ url: URL; init?: RequestInit }> = []

beforeEach(() => {
  calls.length = 0
  setServerAuth({ url: "http://127.0.0.1:4321", username: "opencode", password: "pw" })
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: new URL(String(input)), init })
    return Promise.resolve(new Response(JSON.stringify({ started: true }), { status: 200 }))
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  setServerAuth(undefined)
})

const target = (model: string) => ({ directory: "/tmp/workspace", provider: "ai-gateway", model })

describe("warmRuntime", () => {
  test("posts the workspace directory, model route and auth to the warm endpoint", () => {
    const model = `auth-${crypto.randomUUID()}`
    warmRuntime("http://127.0.0.1:4321", target(model))

    expect(calls).toHaveLength(1)
    expect(calls[0]!.url.pathname).toBe("/experimental/runtime/warm")
    expect(calls[0]!.url.searchParams.get("directory")).toBe("/tmp/workspace")
    expect(calls[0]!.init?.method).toBe("POST")
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ provider: "ai-gateway", model })
    expect(new Headers(calls[0]!.init?.headers).get("authorization")).toBe(`Basic ${btoa("opencode:pw")}`)
  })

  test("dedupes the same route and warms again for another model", () => {
    const first = `dedupe-a-${crypto.randomUUID()}`
    const second = `dedupe-b-${crypto.randomUUID()}`
    warmRuntime("http://127.0.0.1:4321", target(first))
    warmRuntime("http://127.0.0.1:4321", target(first))
    expect(calls).toHaveLength(1)

    warmRuntime("http://127.0.0.1:4321", target(second))
    expect(calls).toHaveLength(2)
    expect(JSON.parse(String(calls[1]!.init?.body))).toEqual({ provider: "ai-gateway", model: second })
  })
})
