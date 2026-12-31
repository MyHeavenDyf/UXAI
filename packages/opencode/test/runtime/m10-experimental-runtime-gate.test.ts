import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { SessionID } from "../../src/session/schema"
import { WithInstance } from "../../src/project/with-instance"
import { tmpdir } from "../fixture/fixture"

/**
 * M10-0-4 / AT-15: the experimental runtime surface must not bypass the
 * product's submit gate — on either HTTP backend.
 *
 * `POST /experimental/runtime/session/:sessionID/prompt` used to call
 * `runtime.submit` directly (Hono `runtime.ts` and the Effect handler alike), so
 * a session whose stop was being confirmed still got a turn enqueued, an
 * unmapped DSH session could be driven behind the product's back, and no route /
 * busy marker / idempotency key was recorded.
 *
 * - a prompt is refused for the whole stop window and no turn starts;
 * - a prompt is refused for a session the product never mapped;
 * - an accepted prompt goes through the gate and records the route, the
 *   materialized marker and the idempotent receipt;
 * - with the runtime switch off nothing is started at all.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM10 = DSH_BIN ? describe : describe.skip
const BACKENDS = ["hono", "effect-httpapi"] as const

const json = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
})

/** The route surface of one backend, mounted the way the server mounts it. */
const appFor = async (backend: (typeof BACKENDS)[number]) => {
  if (backend === "hono") {
    const { Server: HttpServer } = await import("../../src/server/server")
    return HttpServer.Legacy().app
  }
  const { Flag } = await import("@opencode-ai/core/flag/flag")
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = true
  const { Server: HttpServer } = await import("../../src/server/server")
  return HttpServer.Default().app
}

describeM10("M10-0-4 experimental runtime routes", () => {
  let stub: Server
  let workspace = ""
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => {
        if (res.writableEnded || res.destroyed) return
        res.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ok" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const address = stub.address()
    const port = typeof address === "object" && address ? address.port : 0

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m10-runtime-"))
    const isolated = path.join(root, "isolated")
    for (const dir of ["data", "config", "state", "cache", "home"]) {
      await mkdir(path.join(isolated, dir), { recursive: true })
    }
    process.env.XDG_DATA_HOME = path.join(isolated, "data")
    process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
    process.env.XDG_STATE_HOME = path.join(isolated, "state")
    process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
    process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
    process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")

    workspace = path.join(root, "ws")
    await mkdir(workspace, { recursive: true })
    await writeFile(
      path.join(workspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        provider: {
          "octo-m10": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo M10",
            options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "m10-key" },
            models: { "m10-model": { name: "M10 Model" } },
          },
        },
      }),
    )
    process.chdir(workspace)

    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN!
    process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
    process.env.OPENCODE_RUNTIME_PROFILE = "octo"
    process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node"
    process.env.OPENCODE_RUNTIME_PROVIDER = "octo-m10"
    process.env.OPENCODE_RUNTIME_MODEL = "m10-model"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
  }, 180_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
  })

  /** Every `turn/start` the session's log holds; a session that was never materialized has none. */
  const turnStarts = async (dshSessionID: string) => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime(workspace)
    const page = await runtime.control.events(dshSessionID, 0, 5_000).catch((error: unknown) => {
      if ((error as { code?: string } | undefined)?.code === "session/not-found") return { events: [] as unknown[] }
      throw error
    })
    return (page.events as Array<{ type?: string }>).filter((event) => event.type === "turn/start").length
  }

  const waitFor = async (check: () => Promise<boolean>, timeoutMs = 30_000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (await check()) return true
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return false
  }

  const idle = async (dshSessionID: string) => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime(workspace)
    return (
      (await waitFor(async () => {
        const state = await runtime.control.state(dshSessionID).catch(() => undefined)
        return state !== undefined && state.running !== true && (state.queue?.length ?? 0) === 0
      })) === true
    )
  }

  for (const backend of BACKENDS) {
    test(`${backend}: AT-15 — a prompt is refused while the session is being stopped and no turn starts`, async () => {
      const { createRuntimeSession } = await import("../../src/runtime/session-view")
      const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
      const { SubmitGate } = await import("../../src/runtime/submit-gate")

      const app = await appFor(backend)
      const created = await createRuntimeSession({ directory: workspace, title: `m10 stop ${backend}` })
      const mapping = RuntimeSessionMap.byOctoSession(created.id)!

      const stop = SubmitGate.beginStop([mapping.dshSessionID])
      const response = await app.request(
        `/experimental/runtime/session/${mapping.dshSessionID}/prompt`,
        json({ parts: [{ type: "text", text: "must not run" }] }),
      )
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ error: { code: "session/stopping" } })
      // Nothing was enqueued behind the stop, so the abort cannot miss a turn.
      expect(await turnStarts(mapping.dshSessionID)).toBe(0)
      expect(SubmitGate.inflight(mapping.dshSessionID)).toBe(0)
      SubmitGate.endStop(stop)
      expect(SubmitGate.stopping(mapping.dshSessionID)).toBe(false)
    }, 180_000)

    test(`${backend}: a prompt is refused for a session the product never mapped`, async () => {
      const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

      const app = await appFor(backend)
      const dshSessionID = SessionID.descending()
      expect(RuntimeSessionMap.get(dshSessionID)).toBeUndefined()

      const response = await app.request(
        `/experimental/runtime/session/${dshSessionID}/prompt`,
        json({ parts: [{ type: "text", text: "unmapped" }] }),
      )
      expect(response.status).toBe(404)
      expect(await response.json()).toMatchObject({ error: { code: "session/not-mapped" } })
      expect(await turnStarts(dshSessionID)).toBe(0)
    }, 180_000)

    test(`${backend}: an accepted prompt records the route, the materialized marker and an idempotent receipt`, async () => {
      const { createRuntimeSession } = await import("../../src/runtime/session-view")
      const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
      const { SubmitGate } = await import("../../src/runtime/submit-gate")

      const app = await appFor(backend)
      const created = await createRuntimeSession({ directory: workspace, title: `m10 accepted ${backend}` })
      const mapping = RuntimeSessionMap.byOctoSession(created.id)!

      const key = `m10-idem-${backend}`
      const request = () =>
        app.request(`/experimental/runtime/session/${mapping.dshSessionID}/prompt`, {
          ...json({ parts: [{ type: "text", text: "accepted probe" }] }),
          headers: { "content-type": "application/json", "x-opencode-idempotency-key": key },
        })
      const first = await request()
      expect(first.status).toBe(200)
      const receipt = (await first.json()) as { messageId?: string; reused?: boolean }
      expect(typeof receipt.messageId).toBe("string")
      expect(receipt.reused).not.toBe(true)
      // The gate covered the enqueue only: nothing stays in flight afterwards.
      expect(SubmitGate.inflight(mapping.dshSessionID)).toBe(0)
      // The prompt path recorded what the product relies on afterwards.
      expect(RuntimeSessionMap.get(mapping.dshSessionID)?.provider).toBe("octo-m10")
      expect(RuntimeSessionMap.get(mapping.dshSessionID)?.model).toBe("m10-model")
      expect(RuntimeSessionMap.get(mapping.dshSessionID)?.materialized).toBe(true)

      expect(await idle(mapping.dshSessionID)).toBe(true)
      expect(await turnStarts(mapping.dshSessionID)).toBe(1)

      // The same key with the same payload reuses the first enqueue.
      const second = await request()
      expect(second.status).toBe(200)
      expect(await second.json()).toMatchObject({ messageId: receipt.messageId, reused: true })
      expect(await idle(mapping.dshSessionID)).toBe(true)
      expect(await turnStarts(mapping.dshSessionID)).toBe(1)
    }, 240_000)

    test(`${backend}: a stop that begins while the route is still resolving refuses the enqueue`, async () => {
      const { createRuntimeSession } = await import("../../src/runtime/session-view")
      const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
      const { SubmitGate } = await import("../../src/runtime/submit-gate")

      const app = await appFor(backend)
      const created = await createRuntimeSession({ directory: workspace, title: `m10 late stop ${backend}` })
      const mapping = RuntimeSessionMap.byOctoSession(created.id)!

      // The stop lands between the route's first check and the gate: the ticket
      // is refused, so nothing is enqueued behind the stop.
      const pending = app.request(
        `/experimental/runtime/session/${mapping.dshSessionID}/prompt`,
        json({ parts: [{ type: "text", text: "late stop" }] }),
      )
      const stop = SubmitGate.beginStop([mapping.dshSessionID])
      const response = await pending
      if (response.status === 200) {
        // The enqueue won the race before the stop: the stop must then see it.
        expect(SubmitGate.inflight(mapping.dshSessionID)).toBeGreaterThan(0)
      } else {
        expect(response.status).toBe(409)
        expect(await response.json()).toMatchObject({ error: { code: "session/stopping" } })
        expect(await turnStarts(mapping.dshSessionID)).toBe(0)
      }
      SubmitGate.endStop(stop)
    }, 180_000)

    test(`${backend}: a product session id reaches the same DSH session`, async () => {
      const { createRuntimeSession } = await import("../../src/runtime/session-view")
      const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

      const app = await appFor(backend)
      const created = await createRuntimeSession({ directory: workspace, title: `m10 product id ${backend}` })
      const mapping = RuntimeSessionMap.byOctoSession(created.id)!
      // A freshly created session is mapped with its own id on both sides, so
      // the two sides only differ once the product holds a shadow id for it —
      // which is what a session adopted from another host looks like.
      const shadow = `ses_m10_shadow_${backend}`
      RuntimeSessionMap.upsert({
        dshSessionID: mapping.dshSessionID,
        octoSessionID: shadow,
        directory: workspace,
        migrated: mapping.migrated,
      })
      expect(RuntimeSessionMap.byOctoSession(shadow)!.dshSessionID).toBe(mapping.dshSessionID)
      expect(RuntimeSessionMap.get(shadow)).toBeUndefined()

      // The shadow id is what the UI holds; the turn must land in the DSH
      // session the mapping names, never in a session named by the shadow id.
      const response = await app.request(
        `/experimental/runtime/session/${shadow}/prompt`,
        json({ parts: [{ type: "text", text: "product id probe" }] }),
      )
      expect(response.status).toBe(200)
      expect(await idle(mapping.dshSessionID)).toBe(true)
      expect(await turnStarts(mapping.dshSessionID)).toBe(1)
      expect(RuntimeSessionMap.get(mapping.dshSessionID)?.materialized).toBe(true)

      // The reads answer the shadow id too.
      const messages = await app.request(`/experimental/runtime/session/${shadow}/messages`)
      expect(messages.status).toBe(200)
      const usage = await app.request(`/experimental/runtime/session/${shadow}/usage`)
      expect(usage.status).toBe(200)
    }, 240_000)
  }

  test("M10-C-4 S1: both HTTP stacks answer the native read bridge identically", async () => {
    const { createRuntimeSession, promptRuntimeSession } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    // A mapped session the child never ran holds no Agent: both stacks must
    // answer `live: false` and nothing else (no empty board, no `goal: null`,
    // no zero capacity).
    const cold = await createRuntimeSession({ directory: workspace, title: "m10 c4 cold" })
    const coldID = RuntimeSessionMap.byOctoSession(cold.id)!.dshSessionID

    const live = await createRuntimeSession({ directory: workspace, title: "m10 c4 live" })
    const liveID = RuntimeSessionMap.byOctoSession(live.id)!.dshSessionID
    await promptRuntimeSession(live.id, [{ type: "text", text: "c4 parity probe" }])
    expect(await idle(liveID)).toBe(true)

    const unmapped = SessionID.descending()
    expect(RuntimeSessionMap.get(unmapped)).toBeUndefined()

    const legacy = await appFor("hono")
    const effect = await appFor("effect-httpapi")
    for (const route of ["team-tasks", "goal", "jobs", "subagent-tree", "queued-route"]) {
      for (const [label, id] of [
        ["cold", coldID],
        ["live", liveID],
        ["unmapped", unmapped],
      ] as const) {
        const path = `/experimental/runtime/session/${id}/${route}`
        const [legacyResponse, effectResponse] = await Promise.all([legacy.request(path), effect.request(path)])
        const legacyBody = (await legacyResponse.json()) as Record<string, unknown>
        expect(effectResponse.status).toBe(legacyResponse.status)
        expect(await effectResponse.json()).toEqual(legacyBody)
        if (label === "unmapped") {
          expect(legacyResponse.status).toBe(404)
          expect(legacyBody).toMatchObject({ error: { code: "session/not-mapped" } })
          continue
        }
        expect(legacyResponse.status).toBe(200)
        if (route === "queued-route") {
          // M11-0-13: nothing is queued for a fresh session; an unmapped id is
          // refused above like every other read route.
          expect(legacyBody).toEqual({ queued: null })
          continue
        }
        if (label === "cold") expect(legacyBody).toEqual({ live: false })
        else expect(legacyBody.live).toBe(true)
      }
    }
  }, 240_000)

  test("M11-0-11: both HTTP stacks expose the product-open capability dimension", async () => {
    const legacy = await appFor("hono")
    const effect = await appFor("effect-httpapi")
    const [legacyResponse, effectResponse] = await Promise.all([
      legacy.request("/experimental/runtime/capabilities"),
      effect.request("/experimental/runtime/capabilities"),
    ])
    expect(effectResponse.status).toBe(legacyResponse.status)
    const legacyBody = (await legacyResponse.json()) as Record<string, unknown>
    expect(await effectResponse.json()).toEqual(legacyBody)
    expect(legacyBody).toMatchObject({ exposedDeclared: true })
    expect(legacyBody.exposed).toMatchObject({
      subagents: true,
      agentPresets: true,
      mcpManager: true,
      compaction: true,
      tokenMeter: true,
      agentTeams: true,
      jobs: true,
      toolResultPruner: false,
    })
  }, 120_000)

  test("M11-B-5: both HTTP stacks expose the mapped session's agent instances", async () => {
    const { createRuntimeSession } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const legacy = await appFor("hono")
    const effect = await appFor("effect-httpapi")

    const created = await createRuntimeSession({ directory: workspace, title: "m11 b5 route" })
    const dshSessionID = RuntimeSessionMap.byOctoSession(created.id)!.dshSessionID
    const unmapped = SessionID.descending()
    const path = (id: string) => `/experimental/runtime/session/${id}/agent-instances`

    const [legacyResponse, effectResponse] = await Promise.all([
      legacy.request(path(dshSessionID)),
      effect.request(path(dshSessionID)),
    ])
    const legacyBody = (await legacyResponse.json()) as Record<string, unknown>
    expect(effectResponse.status).toBe(legacyResponse.status)
    expect(await effectResponse.json()).toEqual(legacyBody)
    expect(legacyResponse.status).toBe(200)
    expect(legacyBody).toMatchObject({
      requestedID: `dsh:${dshSessionID}`,
      rootID: `dsh:${dshSessionID}`,
    })
    const instances = legacyBody.instances as Array<Record<string, unknown>>
    // A mapped but never-materialized session keeps its durable identity and is
    // not shown as idle/live.
    expect(
      instances.some(
        (item) =>
          item.id === `dsh:${dshSessionID}` &&
          item.dshSessionID === dshSessionID &&
          item.productSessionID === created.id &&
          item.status === "unknown",
      ),
    ).toBe(true)

    const [legacyMissing, effectMissing] = await Promise.all([
      legacy.request(path(unmapped)),
      effect.request(path(unmapped)),
    ])
    expect(effectMissing.status).toBe(legacyMissing.status)
    expect(legacyMissing.status).toBe(404)
    expect(await effectMissing.json()).toEqual(await legacyMissing.json())
  }, 240_000)

  test("M11-C-2: both HTTP stacks expose a cursor-paged real DSH event trace", async () => {
    const { createRuntimeSession, promptRuntimeSession } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    const created = await createRuntimeSession({ directory: workspace, title: "m11 c2 trace" })
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!
    await promptRuntimeSession(created.id, [{ type: "text", text: "c2 trace probe" }])
    expect(await idle(mapping.dshSessionID)).toBe(true)

    const legacy = await appFor("hono")
    const effect = await appFor("effect-httpapi")
    const firstPages: Record<string, unknown> = {}
    for (const [label, app] of [
      ["hono", legacy],
      ["effect-httpapi", effect],
    ] as const) {
      const response = await app.request(
        `/experimental/runtime/session/${mapping.dshSessionID}/trace?fromSeq=0&limit=1`,
      )
      expect(response.status).toBe(200)
      const page = (await response.json()) as {
        sessionID?: string
        dshSessionID?: string
        events: Array<{ seq?: number }>
        messages?: unknown[]
        trace?: { turns?: unknown[]; toolCalls?: unknown[] }
        nextFromSeq?: number
      }
      expect(page.sessionID).toBe(mapping.dshSessionID)
      expect(page.dshSessionID).toBe(mapping.dshSessionID)
      expect(page.events.length).toBe(1)
      expect(typeof page.events[0]?.seq).toBe("number")
      expect(Array.isArray(page.messages)).toBe(true)
      expect(Array.isArray(page.trace?.turns)).toBe(true)
      expect(Array.isArray(page.trace?.toolCalls)).toBe(true)
      expect(typeof page.nextFromSeq).toBe("number")
      firstPages[label] = page

      const second = await app.request(
        `/experimental/runtime/session/${mapping.dshSessionID}/trace?fromSeq=${page.nextFromSeq}&limit=1000`,
      )
      expect(second.status).toBe(200)
      const nextPage = (await second.json()) as { events: Array<{ seq?: number }> }
      expect(nextPage.events.length).toBeGreaterThan(0)
      expect(nextPage.events[0]?.seq ?? -1).toBeGreaterThanOrEqual(page.nextFromSeq ?? 0)
    }
    expect(firstPages["effect-httpapi"]).toEqual(firstPages["hono"])

    const fullResponse = await legacy.request(
      `/experimental/runtime/session/${mapping.dshSessionID}/trace?fromSeq=0&limit=1000`,
    )
    expect(fullResponse.status).toBe(200)
    const full = (await fullResponse.json()) as {
      trace?: { turns?: Array<{ steps?: Array<{ attempts?: unknown[] }> }>; toolCalls?: unknown[] }
    }
    expect(full.trace?.turns?.length ?? 0).toBeGreaterThan(0)
    expect(full.trace?.turns?.[0]?.steps?.length ?? 0).toBeGreaterThan(0)
    expect(full.trace?.turns?.[0]?.steps?.[0]?.attempts?.length ?? 0).toBeGreaterThan(0)
    expect(Array.isArray(full.trace?.toolCalls)).toBe(true)
  }, 240_000)

  test("M11-C-6: both HTTP stacks expose real token usage for the DSH session id", async () => {
    const { createRuntimeSession, promptRuntimeSession } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    const created = await createRuntimeSession({ directory: workspace, title: "m11 c6 usage" })
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!
    await promptRuntimeSession(created.id, [{ type: "text", text: "c6 usage probe" }])
    expect(await idle(mapping.dshSessionID)).toBe(true)

    const legacy = await appFor("hono")
    const effect = await appFor("effect-httpapi")
    const bodies: Record<string, unknown> = {}
    for (const [label, app] of [
      ["hono", legacy],
      ["effect-httpapi", effect],
    ] as const) {
      const response = await app.request(`/experimental/runtime/session/${mapping.dshSessionID}/usage`)
      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        usage?: { uncachedInputTokens?: number; outputTokens?: number } | null
      }
      expect(body.usage).not.toBeNull()
      expect(typeof body.usage?.uncachedInputTokens).toBe("number")
      expect(typeof body.usage?.outputTokens).toBe("number")
      bodies[label] = body
    }
    expect(bodies["effect-httpapi"]).toEqual(bodies["hono"])
  }, 240_000)
})

describe("M10-0-4 experimental runtime routes with the switch off", () => {
  for (const backend of BACKENDS) {
    test(`${backend}: queue actions refuse without starting anything`, async () => {
      const previous = process.env.OPENCODE_RUNTIME
      process.env.OPENCODE_RUNTIME = "in-tree"
      try {
        await using tmp = await tmpdir({ git: true })
        await WithInstance.provide({
          directory: tmp.path,
          fn: async () => {
            const app = await appFor(backend)
            const sessionID = SessionID.descending()
            const response = await app.request(
              `/experimental/runtime/session/${sessionID}/queue`,
              json({ itemId: "msg-1", action: "steer" }),
            )
            expect(response.status).toBe(503)
            expect(await response.json()).toMatchObject({ error: { code: "runtime/disabled" } })
          },
        })
      } finally {
        if (previous === undefined) delete process.env.OPENCODE_RUNTIME
        else process.env.OPENCODE_RUNTIME = previous
      }
    })
  }

  for (const backend of BACKENDS) {
    test(`${backend}: prompt, cancel and events refuse without starting anything`, async () => {
      const previous = process.env.OPENCODE_RUNTIME
      process.env.OPENCODE_RUNTIME = "in-tree"
      try {
        await using tmp = await tmpdir({ git: true })
        await WithInstance.provide({
          directory: tmp.path,
          fn: async () => {
            const app = await appFor(backend)
            const sessionID = SessionID.descending()

            const prompt = await app.request(
              `/experimental/runtime/session/${sessionID}/prompt`,
              json({ parts: [{ type: "text", text: "must not run" }] }),
            )
            expect(prompt.status).toBe(503)
            expect(await prompt.json()).toMatchObject({ error: { code: "runtime/disabled" } })

            const cancel = await app.request(`/experimental/runtime/session/${sessionID}/cancel`, { method: "POST" })
            expect(cancel.status).toBe(503)
            expect(await cancel.json()).toMatchObject({ error: { code: "runtime/disabled" } })

            const events = await app.request(`/experimental/runtime/session/${sessionID}/events`)
            expect(events.status).toBe(503)
            expect(await events.json()).toMatchObject({ error: { code: "runtime/disabled" } })

            // M10-C-4 S1: the read-only bridge must not start a runtime either.
            for (const route of [
              "team-tasks",
              "goal",
              "jobs",
              "subagent-tree",
              "queued-route",
              "agent-instances",
              "trace",
            ]) {
              const bridged = await app.request(`/experimental/runtime/session/${sessionID}/${route}`)
              expect(bridged.status).toBe(503)
              expect(await bridged.json()).toMatchObject({ error: { code: "runtime/disabled" } })
            }
          },
        })
      } finally {
        if (previous === undefined) delete process.env.OPENCODE_RUNTIME
        else process.env.OPENCODE_RUNTIME = previous
      }
    })
  }
})
