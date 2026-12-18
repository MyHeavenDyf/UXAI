import { afterEach, describe, expect, test } from "bun:test"
import { apply } from "../../../octo-runtime/index.js"

/**
 * M10-C-6 / P2: `/capabilities` answered "the composition mounted the service"
 * and nothing else, so a probe was read as a capability. The product-open
 * dimension is appended (`exposed` / `exposedDeclared`); the eight legacy
 * fields keep their exact meaning, so a consumer that was not upgraded sees
 * no change.
 *
 * M10-C-3 / P1: `GET /session/search` called `ctx.sessionController.search`
 * with one argument. DSH's controller signature is `search(request, signal)`
 * and its first statement is `signal.throwIfAborted()`, so the route could
 * only ever answer 500.
 */

const TOKEN = "m10-c6-capabilities-token"

type Disposer = () => void

const open: Array<{ close: () => Promise<void> | void }> = []

const savedExposed = process.env.OCTO_RUNTIME_EXPOSED

afterEach(async () => {
  for (const entry of open.splice(0)) await entry.close()
  if (savedExposed === undefined) delete process.env.OCTO_RUNTIME_EXPOSED
  else process.env.OCTO_RUNTIME_EXPOSED = savedExposed
})

/** Every service `/capabilities` probes, mounted. */
const MOUNTED = [
  "subagents",
  "agentTeams",
  "jobs",
  "agentPresets",
  "mcpManager",
  "compaction",
  "toolResultPruner",
  "tokenMeter",
]

type SearchCall = { request: unknown; signal: unknown }

function stubContext(searchCalls: SearchCall[] = []) {
  const disposers: Disposer[] = []
  const ctx = {
    on() {},
    effect(fn: () => Disposer) {
      disposers.push(fn())
    },
    get(name: string) {
      return MOUNTED.includes(name) ? {} : undefined
    },
    sessionController: {
      search: (request: unknown, signal: unknown) => {
        searchCalls.push({ request, signal })
        return { items: [], hasMore: false }
      },
    },
    sessions: {},
    sessionPersistence: {},
  }
  return { ctx, dispose: () => disposers.forEach((fn) => fn()) }
}

async function start(options: { exposed?: string[] | Record<string, boolean>; searchCalls?: SearchCall[] } = {}) {
  const { ctx, dispose } = stubContext(options.searchCalls ?? [])
  const written: string[] = []
  const original = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((chunk: unknown) => {
    written.push(String(chunk))
    return true
  }) as typeof process.stderr.write
  try {
    apply(ctx as never, {
      token: TOKEN,
      port: 0,
      ...(options.exposed === undefined ? {} : { exposed: options.exposed }),
    })
    open.push({ close: dispose })
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const line = written.find((entry) => entry.startsWith("[octo-runtime] control-plane "))
      if (line) return (JSON.parse(line.slice("[octo-runtime] control-plane ".length)) as { url: string }).url
      await Bun.sleep(20)
    }
  } finally {
    process.stderr.write = original
  }
  throw new Error("the control plane never started listening")
}

type Capabilities = Record<string, unknown> & {
  exposed?: Record<string, boolean>
  exposedDeclared?: boolean
}

async function capabilities(url: string) {
  const response = await fetch(url + "/capabilities", { headers: { authorization: `Bearer ${TOKEN}` } })
  expect(response.status).toBe(200)
  return (await response.json()) as Capabilities
}

describe("M10-C-6: a service probe is not a product capability", () => {
  test("the eight legacy fields keep their probe semantics", async () => {
    const body = await capabilities(await start())
    for (const key of MOUNTED) expect(body[key]).toBe(true)
  }, 30_000)

  test("a mounted service the product never opened is not exposed", async () => {
    const body = await capabilities(await start())
    // The service exists …
    expect(body.subagents).toBe(true)
    expect(body.agentTeams).toBe(true)
    // … and the product has opened neither, because it declared nothing.
    expect(body.exposed).toBeDefined()
    expect(body.exposedDeclared).toBe(false)
    for (const key of MOUNTED) expect(body.exposed?.[key]).toBe(false)
  }, 30_000)

  test("a declared capability is exposed and an undeclared one is not", async () => {
    process.env.OCTO_RUNTIME_EXPOSED = "subagents, mcpManager"
    const body = await capabilities(await start())
    expect(body.exposedDeclared).toBe(true)
    expect(body.exposed?.subagents).toBe(true)
    expect(body.exposed?.mcpManager).toBe(true)
    expect(body.exposed?.agentTeams).toBe(false)
    expect(body.exposed?.jobs).toBe(false)
    // The probe dimension is untouched by the declaration.
    for (const key of MOUNTED) expect(body[key]).toBe(true)
  }, 30_000)

  test("the plugin config declares the same dimension as the environment", async () => {
    delete process.env.OCTO_RUNTIME_EXPOSED
    const body = await capabilities(await start({ exposed: ["agentPresets"] }))
    expect(body.exposedDeclared).toBe(true)
    expect(body.exposed?.agentPresets).toBe(true)
    expect(body.exposed?.subagents).toBe(false)
  }, 30_000)

  test("a capability the product opened but the composition never mounted is not exposed", async () => {
    process.env.OCTO_RUNTIME_EXPOSED = "subagents,agentTeams"
    const { ctx, dispose } = stubContext()
    // Only `subagents` is mounted in this composition.
    ctx.get = (name: string) => (name === "subagents" ? {} : undefined)
    const written: string[] = []
    const original = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: unknown) => {
      written.push(String(chunk))
      return true
    }) as typeof process.stderr.write
    let url: string | undefined
    try {
      apply(ctx as never, { token: TOKEN, port: 0 })
      open.push({ close: dispose })
      for (let attempt = 0; attempt < 100 && url === undefined; attempt += 1) {
        const line = written.find((entry) => entry.startsWith("[octo-runtime] control-plane "))
        if (line) url = (JSON.parse(line.slice("[octo-runtime] control-plane ".length)) as { url: string }).url
        else await Bun.sleep(20)
      }
    } finally {
      process.stderr.write = original
    }
    if (url === undefined) throw new Error("the control plane never started listening")
    const body = await capabilities(url)
    expect(body.subagents).toBe(true)
    expect(body.agentTeams).toBe(false)
    expect(body.exposed?.subagents).toBe(true)
    // Declared open, but nothing to open: exposure needs the service too.
    expect(body.exposed?.agentTeams).toBe(false)
  }, 30_000)
})

describe("M10-C-3: the session-search route calls DSH's controller correctly", () => {
  test("GET /session/search passes the request and a cancellation signal", async () => {
    const searchCalls: SearchCall[] = []
    const url = await start({ searchCalls })
    const response = await fetch(url + "/session/search?q=hello", { headers: { authorization: `Bearer ${TOKEN}` } })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ items: [], hasMore: false })
    expect(searchCalls).toHaveLength(1)
    expect(searchCalls[0]!.request).toEqual({ query: "hello" })
    // DSH's `search(request, signal)` starts with `signal.throwIfAborted()`.
    expect(searchCalls[0]!.signal).toBeInstanceOf(AbortSignal)
  }, 30_000)

  test("a missing query is forwarded as the empty query DSH refuses", async () => {
    const searchCalls: SearchCall[] = []
    const url = await start({ searchCalls })
    const response = await fetch(url + "/session/search", { headers: { authorization: `Bearer ${TOKEN}` } })
    expect(response.status).toBe(200)
    expect(searchCalls[0]!.request).toEqual({ query: "" })
    expect(searchCalls[0]!.signal).toBeInstanceOf(AbortSignal)
  }, 30_000)
})
