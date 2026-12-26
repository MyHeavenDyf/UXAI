import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test"
import path from "node:path"
import { createServer } from "node:http"
import { once } from "node:events"
import { Cause, Effect, Exit, Stream } from "effect"
import { tool } from "ai"
import z from "zod"
import { LLM } from "../../src/session/llm"
import { MessageV2 } from "../../src/session/message-v2"
import { makeRuntime } from "../../src/effect/run-service"
import { AppRuntime } from "../../src/effect/app-runtime"
import { configureModelsApi, modelsApiCatalogCached } from "../../src/plugin/model-headers"
import { Provider } from "../../src/provider/provider"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { SessionID, MessageID, PartID } from "../../src/session/schema"
import { WithInstance } from "../../src/project/with-instance"
import { Instance } from "../../src/project/instance"
import { tmpdir } from "../fixture/fixture"
import { Config } from "../../src/config/config"
import { Auth } from "../../src/auth"
import { Bus } from "../../src/bus"
import { ModelRouting } from "../../src/session/model-routing"
import { ModelStatus } from "../../src/model-status/manager"
import { Global } from "@opencode-ai/core/global"

const runtime = makeRuntime(LLM.Service, LLM.defaultLayer)
const state = {
  server: undefined as ReturnType<typeof Bun.serve> | undefined,
  handler: (_model: string): Response => new Response("unconfigured", { status: 500 }),
  sends: [] as string[],
  bodies: [] as Record<string, unknown>[],
  catalog: {} as Record<string, unknown>,
  catalogRequests: 0,
}
const chunk = (delta: Record<string, unknown>, finish?: string) =>
  `data: ${JSON.stringify({
    id: "test",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta, finish_reason: finish ?? null }],
  })}\n\n`
const sse = (text: string) => new Response(text, { headers: { "content-type": "text/event-stream" } })
const success = () => sse(chunk({ content: "ok" }) + chunk({}, "stop") + "data: [DONE]\n\n")
const successWithUsage = () =>
  sse(
    `data: ${JSON.stringify({
      id: "test",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 120, completion_tokens: 20, total_tokens: 140 },
    })}\n\ndata: [DONE]\n\n`,
  )
const failure = (status = 503) =>
  Response.json({ error: { message: "test failure", type: "server_error" } }, { status })

beforeAll(() => {
  state.server = Bun.serve({
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/catalog") {
        state.catalogRequests++
        return Response.json(state.catalog)
      }
      const body = (await request.json()) as { model: string }
      state.sends.push(body.model)
      state.bodies.push(body)
      return state.handler(body.model)
    },
  })
})
afterAll(() => state.server?.stop(true))

async function project(
  fn: (input: LLM.StreamInput) => Promise<void>,
  routing: Config.Info["modelRouting"] = {},
  count = 4,
  remote = false,
  baseURL = `${state.server!.url.origin}/v1`,
  options?: {
    seedHealth?: boolean
    model?: (id: string) => Record<string, unknown>
    compaction?: Record<string, unknown>
    providers?: Record<string, unknown>
  },
) {
  state.sends = []
  state.bodies = []
  const ids = Array.from({ length: count }, (_, index) => (index < 4 ? String.fromCharCode(97 + index) : `m-${index}`))
  await using tmp = await tmpdir({
    init: async (dir) => {
      await Bun.write(
        path.join(dir, "opencode.json"),
        JSON.stringify({
          formatter: false,
          lsp: false,
          modelRouting: { idleTimeoutMs: 15000, ...routing },
          ...(options?.compaction ? { compaction: options.compaction } : {}),
          provider: {
            routing: {
              npm: "@ai-sdk/openai-compatible",
              name: "Routing test",
              options: { apiKey: "local-test", baseURL },
              models: Object.fromEntries(
                ids.map((id) => [
                  id,
                  {
                    name: id,
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 200000, output: 8192 },
                    ...(options?.model?.(id) ?? {}),
                  },
                ]),
              ),
            },
            ...(options?.providers ?? {}),
          },
        }),
      )
    },
  })
  if (remote) {
    state.catalog = {
      routing: {
        id: "routing",
        name: "Remote routing",
        npm: "@ai-sdk/openai-compatible",
        api: `${state.server!.url.origin}/v1`,
        models: ids.map((id) => ({ id })),
      },
    }
    configureModelsApi({ url: `${state.server!.url.origin}/catalog` })
  }
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const model = await AppRuntime.runPromise(
        Effect.gen(function* () {
          const provider = yield* Provider.Service
          if (remote) yield* provider.list()
          return yield* provider.getModel(ProviderID.make("routing"), ModelID.make("a"))
        }),
      )
      ModelStatus.registerModels(ids.map((id) => ({ providerID: "routing", modelID: id })))
      if (options?.seedHealth !== false)
        ids.forEach((id) => {
          const requestID = `initial-health-${id}`
          ModelStatus.track.begin({ requestID, providerID: "routing", modelID: id, kind: "primary" })
          ModelStatus.track.firstToken(requestID, 100)
          ModelStatus.track.end(requestID, "success")
        })
      const sessionID = SessionID.make("ses_routing_0")
      await fn({
        model,
        sessionID,
        system: [],
        messages: [{ role: "user", content: "hello" }],
        tools: {},
        agent: { name: "test", mode: "primary", permission: [], options: {} },
        user: {
          id: MessageID.make("msg_routing_0"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: "test",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ids.map((id) => `routing/${id}`),
          },
        },
      })
    },
  }).finally(() => {
    if (remote) configureModelsApi({ source: "local" })
  })
}

const drain = (input: LLM.StreamInput) =>
  runtime.runPromise((svc) => svc.stream(input).pipe(Stream.runCollect, Effect.exit))

const manual = (input: LLM.StreamInput) => ({
  ...input,
  user: { ...input.user, model: { providerID: input.model.providerID, modelID: input.model.id } },
})

function seedSpeed(modelID: string, kind: "text" | "vision", ttftMs: number) {
  for (let index = 0; index < 5; index++) {
    const requestID = `seed-speed-${modelID}-${kind}-${index}`
    ModelStatus.track.begin({ requestID, providerID: "routing", modelID, kind: "primary" })
    ModelStatus.track.firstToken(requestID, ttftMs)
    ModelStatus.track.end(requestID, "success", undefined, {
      durationMs: ttftMs + 1000,
      outputTokens: 100,
      routingComparable: true,
      kind,
    })
  }
}

function spyAuthListeners() {
  const original = Auth.onChange
  let active = 0
  const spy = spyOn(Auth, "onChange").mockImplementation((listener) => {
    active += 1
    const off = original(listener)
    let released = false
    return () => {
      if (released) return
      released = true
      active -= 1
      off()
    }
  })
  return {
    active: () => active,
    restore: () => spy.mockRestore(),
  }
}

function seedInference(modelID: string, cooldownMs: number, requestID: string) {
  const key = `routing::${modelID}`
  const record = ModelStatus.recordInferenceTimeout(key, requestID)!
  record.cooldownUntilMono = performance.now() + cooldownMs
  record.cooldownUntilWall = Date.now() + cooldownMs
  return record
}

function expireRoutingCooldown(modelID: string) {
  ModelStatus.peek(Instance.directory)?.routingCooldown?.set(`routing::${modelID}`, performance.now() - 1)
}

describe("Auto through the real Provider SDK and LLM stream", () => {
  test("real socket resets respect failover budget, switch setting and committed output", async () => {
    const transport = { all: false, partial: false }
    const server = createServer(async (request, response) => {
      const body: Buffer[] = []
      for await (const chunk of request) body.push(Buffer.from(chunk))
      const model = (JSON.parse(Buffer.concat(body).toString()) as { model: string }).model
      state.sends.push(model)
      if (transport.partial) {
        response.writeHead(200, { "content-type": "text/event-stream", connection: "close" })
        response.write(chunk({ content: "partial" }))
        setTimeout(() => request.socket.destroy(), 100)
        return
      }
      if (model === "a" || transport.all) {
        request.socket.destroy()
        return
      }
      response.writeHead(200, { "content-type": "text/event-stream", connection: "close" })
      response.end(chunk({ content: "ok" }) + chunk({}, "stop") + "data: [DONE]\n\n")
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Missing test server port")
    const baseURL = `http://127.0.0.1:${address.port}/v1`
    await (async () => {
      await project(async (input) => {
        const exit = await drain(input)
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(state.sends).toEqual(["a", "b"])
        if (Exit.isSuccess(exit)) expect(Array.from(exit.value).some((event) => event.type === "text-delta" && event.text === "ok")).toBe(true)
      }, {}, 4, false, baseURL)
      transport.all = true
      await project(async (input) => {
        expect(Exit.isFailure(await drain(input))).toBe(true)
        expect(state.sends).toEqual(["a", "b", "c"])
      }, {}, 4, false, baseURL)
      await project(async (input) => {
        expect(Exit.isFailure(await drain(input))).toBe(true)
        expect(state.sends).toEqual(["a", "a", "a"])
      }, { failoverEnabled: false }, 4, false, baseURL)
      transport.partial = true
      await project(async (input) => {
        const text: string[] = []
        const exit = await runtime.runPromise((svc) => svc.stream(input).pipe(
          Stream.tap((event) => Effect.sync(() => {
            if (event.type === "text-delta") text.push(event.text)
          })),
          Stream.runDrain,
          Effect.exit,
        ))
        expect(Exit.isFailure(exit)).toBe(true)
        expect(text.join("")).toBe("partial")
        expect(state.sends).toEqual(["a"])
      }, {}, 4, false, baseURL)
    })().finally(() => {
      server.closeAllConnections()
      server.close()
    })
  }, 30_000)
  test("HTTP 204 and a null 200 body recover on the next approved model", async () => {
    for (const empty of [() => new Response(null, { status: 204 }), () => new Response(null, { status: 200 })]) {
      state.handler = (model) => (model === "a" ? empty() : success())
      await project(async (input) => {
        const exit = await drain(input)
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(state.sends).toEqual(["a", "b"])
      })
    }
    let line: string | undefined
    const deadline = Date.now() + 2000
    while (Date.now() < deadline) {
      for (const file of new Bun.Glob("*.log").scanSync(Global.Path.log)) {
        const log = await Bun.file(path.join(Global.Path.log, file)).text()
        line = log
          .split("\n")
          .find(
            (entry) =>
              entry.includes("provider.response_processing_failed") &&
              entry.includes("sessionID=ses_routing_0") &&
              entry.includes("modelID=a") &&
              entry.includes("failureCategory=empty_response"),
          )
        if (line) break
      }
      if (line) break
      await Bun.sleep(20)
    }
    expect(line).toBeDefined()
    expect(line).toContain("routingMode=auto")
    expect(line).toContain("failureCategory=empty_response")
    expect(line).toContain("recoveryDecision=failover")
    expect(line).toContain("causeName=AI_EmptyResponseBodyError")
  })

  test("empty successful responses only get one extra Auto attempt", async () => {
    state.handler = () => new Response(null, { status: 204 })
    await project(async (input) => {
      expect(Exit.isFailure(await drain(input))).toBe(true)
      expect(state.sends).toEqual(["a", "b"])
    })
  })

  test("client response-stream errors never switch models or lower health", async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      if (typeof init?.body === "string") {
        const body = JSON.parse(init.body) as { model?: string }
        if (typeof body.model === "string") state.sends.push(body.model)
      }
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(new TypeError("ReadableStream is locked"))
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      )
    }) as typeof fetch
    try {
      await project(async (input) => {
        expect(Exit.isFailure(await drain(input))).toBe(true)
        expect(state.sends).toEqual(["a"])
        const health = ModelStatus.health("routing::a")
        expect(health?.consecutiveFailures).toBe(0)
        expect(health?.status).toBe("healthy")
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("remote models with omitted modalities and unknown limits send successfully", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        expect(input.model.limit).toMatchObject({ context: 0, output: 0 })
        expect(input.model.capabilities.input.text).toBe(true)
        expect(input.model.capabilities.output.text).toBe(true)
        expect(Exit.isSuccess(await drain(input))).toBe(true)
        expect(state.sends).toEqual(["a"])
      },
      {},
      4,
      true,
    )
  })
  test("catalog refresh TTL does not revoke accepted models, but account changes do", async () => {
    await project(
      async (input) => {
        const clock = spyOn(Date, "now").mockReturnValue(Date.now() + 61_000)
        try {
          expect(modelsApiCatalogCached()).toBeUndefined()
          const requests = state.catalogRequests
          await AppRuntime.runPromise(
            Effect.gen(function* () {
              const provider = yield* Provider.Service
              const cfg = yield* (yield* Config.Service).get()
              expect((yield* ModelRouting.select(provider, cfg, ModelRouting.requirements(input))).model.id).toBe(
                ModelID.make("a"),
              )
              expect(state.catalogRequests).toBe(requests)
              configureModelsApi({ url: `${state.server!.url.origin}/catalog`, token: "different-account" })
              expect((yield* provider.routingModels!()).models).toEqual([])
              expect(
                Exit.isFailure(
                  yield* ModelRouting.select(provider, cfg, ModelRouting.requirements(input)).pipe(Effect.exit),
                ),
              ).toBe(true)
            }),
          )
          expect(state.sends).toEqual([])
        } finally {
          clock.mockRestore()
        }
      },
      {},
      4,
      true,
    )
  })
  test("503 selects another approved model, without SDK retries or auto on the wire", async () => {
    state.handler = (model) => (model === "a" ? failure() : success())
    await project(async (input) => {
      const exit = await drain(input)
      expect(Exit.isSuccess(exit)).toBe(true)
      expect(state.sends).toEqual(["a", "b"])
    })
  }, 30000)
  test("explicit temporary overload fails over, but ordinary 500 and disabled failover do not", async () => {
    const overloaded = () =>
      Response.json({ error: { message: "system cpu overloaded", type: "server_error" } }, { status: 500 })
    state.handler = (model) => (model === "a" ? overloaded() : success())
    await project(async (input) => {
      expect(Exit.isSuccess(await drain(input))).toBe(true)
      expect(state.sends).toEqual(["a", "b"])
    }, {}, 2)
    state.handler = (model) => (model === "a" ? overloaded() : success())
    await project(
      async (input) => {
        expect(Exit.isFailure(await drain(input))).toBe(true)
        expect(state.sends).toEqual(["a", "a", "a"])
      },
      { failoverEnabled: false },
      2,
    )
    state.handler = (model) => (model === "a" ? failure(500) : success())
    await project(async (input) => {
      expect(Exit.isFailure(await drain(input))).toBe(true)
      expect(state.sends).toEqual(["a"])
    }, {}, 2)
  }, 30000)
  test("missing finish reason before content fails over and records STREAM_INCOMPLETE", async () => {
    state.handler = (model) =>
      model === "a" ? sse(chunk({ role: "assistant" }) + "data: [DONE]\n\n") : success()
    await project(async (input) => {
      const exit = await drain(input)
      expect(Exit.isSuccess(exit)).toBe(true)
      expect(state.sends).toEqual(["a", "b"])
      expect(ModelStatus.health("routing::a")?.errorCode).toBe("STREAM_INCOMPLETE")
      expect(ModelStatus.health("routing::b")?.status).toBe("healthy")

      let line: string | undefined
      const deadline = Date.now() + 2000
      while (Date.now() < deadline) {
        for (const file of new Bun.Glob("*.log").scanSync(Global.Path.log)) {
          const log = await Bun.file(path.join(Global.Path.log, file)).text()
          line = log
            .split("\n")
            .find(
              (entry) =>
                entry.includes("[OCTO-DIAG][STREAM-INCOMPLETE]") &&
                entry.includes("sessionID=ses_routing_0") &&
                entry.includes("modelID=a"),
            )
          if (line) break
        }
        if (line) break
        await Bun.sleep(20)
      }
      expect(line).toBeDefined()
      expect(line).toContain("retrying=true")
      expect(line).toContain("recoveryResult=recovered")
      expect(line).toContain("firstContent=false")
      expect(line).toContain("finishStep=false")
      expect(line).toContain("finish=false")
      expect(line).toContain("committed=false")
    })
  })

  test("missing finish reason after content preserves output and does not fail over", async () => {
    state.handler = (model) =>
      model === "a"
        ? sse(chunk({ role: "assistant" }) + chunk({ content: "partial" }) + "data: [DONE]\n\n")
        : success()
    await project(async (input) => {
      const text: string[] = []
      const exit = await runtime.runPromise((svc) =>
        svc.stream(input).pipe(
          Stream.tap((event) =>
            Effect.sync(() => {
              if (event.type === "text-delta") text.push(event.text)
            }),
          ),
          Stream.runDrain,
          Effect.exit,
        ),
      )
      expect(Exit.isFailure(exit)).toBe(true)
      expect(text.join("")).toBe("partial")
      expect(state.sends).toEqual(["a"])
    })
  })
  test("three failures consume the only retry budget and record each candidate", async () => {
    state.handler = () => failure()
    await project(async (input) => {
      const exit = await drain(input)
      expect(Exit.isFailure(exit)).toBe(true)
      expect(state.sends).toEqual(["a", "b", "c"])
      if (Exit.isFailure(exit)) {
        const error = Cause.squash(exit.cause)
        expect(error instanceof Error ? error.message : String(error)).toContain("test failure")
      }
      for (const id of ["a", "b", "c"]) {
        expect(ModelStatus.health(`routing::${id}`)?.consecutiveFailures).toBe(1)
        expect(ModelStatus.health(`routing::${id}`)?.errorCode).toBe("PROVIDER_ERROR_TRANSIENT")
      }
    })
  })
  test("a single candidate retains its original 503 and sends once", async () => {
    state.handler = () => failure()
    await project(
      async (input) => {
        const exit = await drain(input)
        expect(Exit.isFailure(exit)).toBe(true)
        expect(state.sends).toEqual(["a"])
        if (Exit.isFailure(exit)) {
          const error = Cause.squash(exit.cause)
          expect(error instanceof Error ? error.message : String(error)).toContain("test failure")
        }
      },
      {},
      1,
    )
  })
  test("429 honors Retry-After and never resends to the cooling model", async () => {
    state.handler = (model) =>
      model === "a"
        ? Response.json({ error: { message: "rate limited" } }, { status: 429, headers: { "retry-after": "120" } })
        : success()
    await project(async (input) => {
      expect(Exit.isSuccess(await drain(input))).toBe(true)
      expect((ModelStatus.health("routing::a")?.retryAfterMono ?? 0) - performance.now()).toBeGreaterThan(110000)
      expect(Exit.isSuccess(await drain(input))).toBe(true)
      expect(state.sends).toHaveLength(3)
      expect(state.sends.slice(0, 2)).toEqual(["a", "b"])
      expect(state.sends[2]).not.toBe("a")
    })
  })
  test("recovery status appears after two seconds and clears on valid progress", async () => {
    state.handler = (model) =>
      model === "a"
        ? failure()
        : new Response(
            new ReadableStream({
              async start(controller) {
                await Bun.sleep(2200)
                controller.enqueue(
                  new TextEncoder().encode(chunk({ content: "ok" }) + chunk({}, "stop") + "data: [DONE]\n\n"),
                )
                controller.close()
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          )
    await project(async (input) => {
      const statuses: (number | undefined)[] = []
      expect(
        Exit.isSuccess(
          await drain({
            ...input,
            onRoutingStatus: (attempt) =>
              Effect.sync(() => {
                statuses.push(attempt)
              }),
          }),
        ),
      ).toBe(true)
      expect(statuses).toEqual([2, undefined])
    })
  }, 30000)
  test("403 and parameter errors cannot be bypassed", async () => {
    for (const code of [400, 403]) {
      state.handler = () => failure(code)
      await project(async (input) => {
        expect(Exit.isFailure(await drain(input))).toBe(true)
        expect(state.sends).toEqual(["a"])
      })
    }
  })
  test("feature flag and an empty visible list result in zero sends", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        expect(Exit.isFailure(await drain(input))).toBe(true)
        expect(state.sends).toHaveLength(0)
      },
      { enabled: false },
    )
    await project(async (input) => {
      expect(
        Exit.isFailure(
          await drain({ ...input, user: { ...input.user, model: { ...input.user.model, candidates: [] } } }),
        ),
      ).toBe(true)
      expect(state.sends).toHaveLength(0)
    })
    await project(async (input) => {
      const { candidates: _candidates, ...model } = input.user.model
      expect(Exit.isFailure(await drain({ ...input, user: { ...input.user, model } }))).toBe(true)
      expect(state.sends).toHaveLength(0)
    })
  })
  test("explicit candidate list constrains failover", async () => {
    state.handler = (model) => (model === "b" ? failure() : success())
    await project(async (input) => {
      expect(
        Exit.isSuccess(
          await drain({
            ...input,
            user: { ...input.user, model: { ...input.user.model, candidates: ["routing/b", "routing/c"] } },
          }),
        ),
      ).toBe(true)
      expect(state.sends).toEqual(["b", "c"])
    })
  })
  test("incompatible image inputs and nested screenshots result in zero sends", async () => {
    state.handler = () => success()
    await project(async (input) => {
      const exit = await drain({
        ...input,
        messages: [{ role: "user", content: [{ type: "image", image: new URL("https://example.test/image.png") }] }],
      })
      expect(Exit.isFailure(exit)).toBe(true)
      expect(state.sends).toHaveLength(0)
    })
  })
  test("unknown health never dispatches automatically", async () => {
    state.handler = () => success()
    await project(async (input) => {
      ModelStatus.invalidateHealth()
      expect(Exit.isFailure(await drain(input))).toBe(true)
      expect(state.sends).toEqual([])
    })
  })
  test("all-gray cold start yields zero sends without mutating status", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        expect(ModelStatus.list().map((item) => item.availability)).toEqual(["unknown", "unknown", "unknown", "unknown"])
        expect(Exit.isFailure(await drain(input))).toBe(true)
        expect(state.sends).toEqual([])
      },
      {},
      4,
      false,
      undefined,
      { seedHealth: false },
    )
  })
  test("switches to a small-output fallback model", async () => {
    state.handler = (model) => (model === "a" ? failure() : success())
    await project(
      async (input) => {
        expect(Exit.isSuccess(await drain(input))).toBe(true)
        expect(state.sends).toEqual(["a", "b"])
      },
      {},
      4,
      false,
      undefined,
      { model: (id) => (id === "b" ? { limit: { context: 200000, output: 1024 } } : {}) },
    )
  })
  test("image input selects only image-capable candidates", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        const exit = await drain({
          ...input,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: "what is in this image?" },
                { type: "file", mediaType: "image/png", data: "data:image/png;base64,AAAA" },
              ],
            },
          ],
        })
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(state.sends).toEqual(["b"])
      },
      {},
      4,
      false,
      undefined,
      { model: (id) => (id === "b" ? { modalities: { input: ["text", "image"], output: ["text"] } } : {}) },
    )
  })
  test("text then image then text switches to vision and keeps image context", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        seedSpeed("a", "text", 100)
        seedSpeed("b", "text", 300)
        const text = { role: "user" as const, content: "hello" }
        const image = {
          role: "user" as const,
          content: [
            { type: "text" as const, text: "describe the image" },
            { type: "file" as const, mediaType: "image/png", data: "data:image/png;base64,AAAA" },
          ],
        }
        expect(Exit.isSuccess(await drain({ ...input, user: { ...input.user, id: MessageID.make("msg_turn_text") }, messages: [text] }))).toBe(true)
        expect(
          Exit.isSuccess(
            await drain({
              ...input,
              user: { ...input.user, id: MessageID.make("msg_turn_image") },
              messages: [text, { role: "assistant", content: "hi" }, image],
            }),
          ),
        ).toBe(true)
        expect(
          Exit.isSuccess(
            await drain({
              ...input,
              user: { ...input.user, id: MessageID.make("msg_turn_after") },
              messages: [
                text,
                { role: "assistant", content: "hi" },
                image,
                { role: "assistant", content: "a cat" },
                { role: "user", content: "what color was it?" },
              ],
            }),
          ),
        ).toBe(true)
        expect(state.sends).toEqual(["a", "b", "b"])
      },
      {},
      2,
      false,
      undefined,
      { model: (id) => (id === "b" ? { modalities: { input: ["text", "image"], output: ["text"] } } : {}) },
    )
  })
  test("text and vision speed windows choose different faster models", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        seedSpeed("a", "text", 100)
        seedSpeed("b", "text", 500)
        seedSpeed("a", "vision", 500)
        seedSpeed("b", "vision", 100)
        const text = await drain({
          ...input,
          user: { ...input.user, id: MessageID.make("msg_speed_text") },
          messages: [{ role: "user", content: "hello" }],
        })
        const imageMessages = [
          {
            role: "user" as const,
            content: [
              { type: "text" as const, text: "describe" },
              { type: "file" as const, mediaType: "image/png", data: "data:image/png;base64,AAAA" },
            ],
          },
        ]
        const image = await drain({
          ...input,
          user: { ...input.user, id: MessageID.make("msg_speed_image") },
          messages: imageMessages,
        })
        expect(Exit.isSuccess(text)).toBe(true)
        expect(Exit.isSuccess(image)).toBe(true)
        expect(state.sends).toEqual(["a", "b"])
      },
      {},
      2,
      false,
      undefined,
      { model: () => ({ modalities: { input: ["text", "image"], output: ["text"] } }) },
    )
  })
  test("image calls record vision samples separately from text routing samples", async () => {
    const usage = `data: ${JSON.stringify({
      id: "test",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 120, completion_tokens: 20, total_tokens: 140 },
    })}\n\ndata: [DONE]\n\n`
    state.handler = () => sse(usage)
    await project(
      async (input) => {
        const exit = await drain({
          ...input,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: "describe" },
                { type: "file", mediaType: "image/png", data: "data:image/png;base64,AAAA" },
              ],
            },
          ],
        })
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(state.sends).toEqual(["b"])
        expect(ModelStatus.routingSnapshot("routing::b", undefined, "vision").sampleCount).toBe(1)
        expect(ModelStatus.routingSnapshot("routing::b", undefined, "text").sampleCount).toBe(0)
      },
      {},
      2,
      false,
      undefined,
      { model: (id) => (id === "b" ? { modalities: { input: ["text", "image"], output: ["text"] } } : {}) },
    )
  })
  test("speed samples require actual thinking off and short context", async () => {
    const variants = (available: Record<string, unknown>) => ({
      reasoning: true,
      variants: { low: { disabled: true }, medium: { disabled: true }, ...available },
    })
    state.handler = () => successWithUsage()
    await project(
      async (input) => {
        const off = await drain({
          ...input,
          user: { ...input.user, model: { ...input.user.model, variant: "none" } },
        })
        expect(Exit.isSuccess(off)).toBe(true)
        expect(ModelStatus.routingSnapshot("routing::a").sampleCount).toBe(1)

        const high = await drain({
          ...input,
          user: { ...input.user, model: { ...input.user.model, variant: "high" } },
        })
        expect(Exit.isSuccess(high)).toBe(true)
        expect(ModelStatus.routingSnapshot("routing::a").sampleCount).toBe(1)

        const long = await drain({
          ...input,
          messages: [{ role: "user", content: `long ${"x".repeat(80_000)}` }],
          user: { ...input.user, model: { ...input.user.model, variant: "none" } },
        })
        expect(Exit.isSuccess(long)).toBe(true)
        expect(ModelStatus.routingSnapshot("routing::a").sampleCount).toBe(1)
      },
      {},
      1,
      false,
      undefined,
      { model: () => variants({ none: { reasoningEffort: "none" }, high: { reasoningEffort: "high" } }) },
    )
  })
  test("unavailable Off does not record thinking speed", async () => {
    state.handler = () => successWithUsage()
    await project(
      async (input) => {
        const exit = await drain({
          ...input,
          user: { ...input.user, model: { ...input.user.model, variant: "none" } },
        })
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(ModelStatus.routingSnapshot("routing::a").sampleCount).toBe(0)
      },
      {},
      1,
      false,
      undefined,
      { model: () => ({ reasoning: true, variants: { high: { reasoningEffort: "high" } } }) },
    )
  })
  test("failed selection reports unique requested, snapshot and intersection counts", async () => {
    state.handler = () => success()
    await project(async (input) => {
      ModelStatus.invalidateHealth()
      const exit = await AppRuntime.runPromise(
        Effect.gen(function* () {
          const provider = yield* Provider.Service
          const cfg = yield* (yield* Config.Service).get()
          return yield* ModelRouting.select(provider, cfg, {
            ...ModelRouting.requirements(input),
            candidates: ["routing/a", "routing/a", "routing/b"],
            tools: false,
          }).pipe(Effect.exit)
        }),
      )
      expect(Exit.isFailure(exit)).toBe(true)
      const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined
      expect(error).toBeInstanceOf(ModelRouting.RoutingNoCandidates)
      if (error instanceof ModelRouting.RoutingNoCandidates) {
        expect(error.counts.requestedUnique).toBe(2)
        expect(error.counts.snapshotCount).toBe(4)
        expect(error.counts.intersectionCount).toBe(2)
      }
      expect(state.sends).toHaveLength(0)
    })
  })
  test("capacity-safe selection switches to a larger model and reselects after compaction", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        seedSpeed("a", "text", 100)
        seedSpeed("b", "text", 500)
        const select = (inputTokens: number) =>
          AppRuntime.runPromise(
            Effect.gen(function* () {
              const provider = yield* Provider.Service
              const cfg = yield* (yield* Config.Service).get()
              return yield* ModelRouting.select(provider, cfg, {
                ...ModelRouting.requirements(input),
                candidates: ["routing/a", "routing/b"],
                tools: false,
                inputTokens,
              }).pipe(Effect.exit)
            }),
          )
        const switched = await select(9_000)
        expect(switched._tag === "Success" ? switched.value.model.id : undefined).toBe(ModelID.make("b"))
        const insufficient = await select(40_000)
        expect(insufficient._tag === "Success" ? insufficient.value.model.id : undefined).toBe(ModelID.make("b"))
        const compacted = await select(5_000)
        expect(compacted._tag === "Success" ? compacted.value.model.id : undefined).toBe(ModelID.make("a"))
      },
      {},
      2,
      false,
      undefined,
      { model: (id) => ({ limit: { context: id === "a" ? 10_000 : 30_000, output: 8192 } }) },
    )
  })
  test("invalidated pinned model reselects within original candidates", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        const exit = await drain({
          ...input,
          routingPinned: "routing::a",
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: "describe" },
                { type: "file", mediaType: "image/png", data: "data:image/png;base64,AAAA" },
              ],
            },
          ],
        })
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(state.sends).toEqual(["b"])
      },
      {},
      2,
      false,
      undefined,
      { model: (id) => (id === "b" ? { modalities: { input: ["text", "image"], output: ["text"] } } : {}) },
    )
  })
  test("pre-send local invalidation does not consume the three SDK send attempts", async () => {
    state.handler = (model) => (model === "d" ? success() : failure())
    await project(
      async (input) => {
        seedSpeed("b", "text", 100)
        seedSpeed("c", "text", 200)
        seedSpeed("d", "text", 300)
        const exit = await drain({
          ...input,
          routingPinned: "routing::a",
          messages: [{ role: "user", content: "x".repeat(20_000) }],
        })
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(state.sends).toEqual(["b", "c", "d"])
      },
      {},
      4,
      false,
      undefined,
      {
        model: (id) => ({
          // A 的硬窗口比本轮固定输入更小:预检本地失效必须在发送前发生。
          limit: { context: id === "a" ? 3_000 : 30_000, output: 8192 },
        }),
      },
    )
  }, 30000)
  test("a pre-dispatch local exception releases the lease and auth listener without recording a timeout", async () => {
    const listeners = spyAuthListeners()
    try {
      state.handler = (model) => (model === "a" ? failure() : success())
      await project(
        async (input) => {
          const baseline = listeners.active()
          const exit = await drain({
            ...input,
            onModelSelected: (model) => {
              if (model.id === "b") throw new Error("local-prep")
            },
          })
          expect(Exit.isFailure(exit)).toBe(true)
          if (Exit.isFailure(exit)) {
            const error = Cause.squash(exit.cause)
            expect(error instanceof Error ? error.message : String(error)).toContain("local-prep")
          }
          expect(state.sends).toEqual(["a"])
          expect(listeners.active()).toBe(baseline)
          expect(ModelStatus.inferenceFailure("routing::a")).toBeUndefined()
          expect(ModelStatus.inferenceFailure("routing::b")).toBeUndefined()
          expect(ModelStatus.routingEligible("routing::b")).toBe(true)
        },
        {},
        2,
      )
    } finally {
      listeners.restore()
    }
  })

  test("a failed pre-dispatch status update releases resources and allows the next attempt", async () => {
    const listeners = spyAuthListeners()
    try {
      let first = true
      state.handler = () => {
        if (!first) return success()
        first = false
        return failure()
      }
      await project(
        async (input) => {
          const baseline = listeners.active()
          let statusCalls = 0
          const exit = await drain({
            ...input,
            onRoutingStatus: () => {
              statusCalls += 1
              return Effect.die(new Error("status-failed"))
            },
          })
          expect(Exit.isFailure(exit)).toBe(true)
          expect(statusCalls).toBe(1)
          expect(state.sends).toEqual(["a"])
          expect(listeners.active()).toBe(baseline)
          expect(Exit.isSuccess(await drain(input))).toBe(true)
          expect(state.sends).toHaveLength(2)
          expect(state.sends[0]).toBe("a")
          expect(listeners.active()).toBe(baseline)
        },
        {},
        2,
      )
    } finally {
      listeners.restore()
    }
  })

  test("normal failure and failover release resources while retaining failure cooldown", async () => {
    const listeners = spyAuthListeners()
    try {
      state.handler = (model) => (model === "a" ? failure() : success())
      await project(
        async (input) => {
          const baseline = listeners.active()
          expect(Exit.isSuccess(await drain(input))).toBe(true)
          expect(state.sends).toEqual(["a", "b"])
          expect(listeners.active()).toBe(baseline)
          expect(ModelStatus.routingEligible("routing::a")).toBe(false)
        },
        {},
        2,
      )
    } finally {
      listeners.restore()
    }
  })

  test("final invalidation shrinks candidate default output before switching to a larger model", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        seedSpeed("a", "text", 100)
        seedSpeed("b", "text", 200)
        ModelStatus.track.begin({ requestID: "busy-c", providerID: "routing", modelID: "c", kind: "primary" })
        try {
          const exit = await drain({
            ...input,
            messages: [{ role: "user", content: "x".repeat(20_000) }],
          })
          expect(Exit.isSuccess(exit)).toBe(true)
          // A 在最终系统提示词加入后仍可通过缩减默认输出满足窗口:保持当前模型,
          // 不换模、不触发压缩,实际发送参数同步缩减后的 max_tokens。
          expect(state.sends).toEqual(["a"])
          const maxTokens = state.bodies[0]?.max_tokens as number | undefined
          expect(maxTokens).toBeGreaterThanOrEqual(1_024)
          expect(maxTokens).toBeLessThan(8_192)
        } finally {
          ModelStatus.track.end("busy-c", "cancelled")
        }
      },
      {},
      3,
      false,
      undefined,
      {
        model: (id) => ({
          limit: { context: id === "c" ? 30_000 : 10_000, output: 8192 },
        }),
      },
    )
  })
  test("single 128K model recomputes final default output instead of switching or compacting", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        const exit = await drain({
          ...input,
          messages: [{ role: "user", content: "x".repeat(397_000) }],
        })
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(state.sends).toEqual(["a"])
        const maxTokens = state.bodies[0]?.max_tokens as number | undefined
        expect(maxTokens).toBeGreaterThanOrEqual(1_024)
        expect(maxTokens).toBeLessThan(32_000)
      },
      {},
      1,
      false,
      undefined,
      {
        model: () => ({ limit: { context: 128_000, output: 32_000 } }),
      },
    )
  })
  test("final capacity shortage keeps the context reason instead of reclassifying it as output", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        const exit = await drain({
          ...input,
          messages: [{ role: "user", content: "x".repeat(520_000) }],
        })
        expect(Exit.isSuccess(exit)).toBe(false)
        if (Exit.isSuccess(exit)) return
        const error = Cause.squash(exit.cause)
        expect(ModelRouting.isRoutingCapacityExhausted(error)).toBe(true)
        if (ModelRouting.isRoutingCapacityExhausted(error)) expect(error.reason).toBe("context")
        expect(state.sends).toEqual([])
      },
      {},
      1,
      false,
      undefined,
      {
        model: () => ({ limit: { context: 128_000, output: 32_000 } }),
      },
    )
  })
  test("disabled auto-compaction aligns rank and validate with a safe yellow backup", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        ModelStatus.track.begin({ requestID: "busy-b", providerID: "routing", modelID: "b", kind: "primary" })
        try {
          const long = { role: "user" as const, content: "x".repeat(36_000) }
          const selected = await AppRuntime.runPromise(
            Effect.gen(function* () {
              const provider = yield* Provider.Service
              const cfg = yield* (yield* Config.Service).get()
              return yield* ModelRouting.select(
                provider,
                cfg,
                { ...ModelRouting.requirements({ ...input, messages: [long] }), candidates: ["routing/a", "routing/b"] },
              )
            }),
          )
          expect(selected.model.id).toBe(ModelID.make("b"))
          const exit = await drain({
            ...input,
            routingPinned: "routing::a",
            messages: [long],
          })
          expect(Exit.isSuccess(exit)).toBe(true)
          expect(state.sends).toEqual(["b"])
        } finally {
          ModelStatus.track.end("busy-b", "cancelled")
        }
      },
      {},
      2,
      false,
      undefined,
      {
        compaction: { auto: false },
        model: (id) => ({ limit: { context: id === "a" ? 10_000 : 30_000, output: 2_048 } }),
      },
    )
  })
  test("final send rejects over-capacity candidates without dispatching", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        const exit = await drain({
          ...input,
          messages: [{ role: "user", content: "x".repeat(4_000) }],
        })
        expect(Exit.isFailure(exit)).toBe(true)
        expect(state.sends).toEqual([])
        for (const id of ["a", "b"]) {
          expect(ModelStatus.health(`routing::${id}`)?.consecutiveFailures ?? 0).toBe(0)
          expect(ModelStatus.routingSnapshot(`routing::${id}`).availability).toBe("available")
        }
      },
      {},
      2,
      false,
      undefined,
      { model: () => ({ limit: { context: 1_000, output: 2_048 } }) },
    )
  })
  test("final reselection enforces the original authorization scope", async () => {
    state.handler = () => success()
    await project(async (input) => {
      const exit = await drain({
        ...input,
        routingPinned: "routing::a",
        routingPinnedScope: "scope-before-account-change",
      })
      expect(Exit.isFailure(exit)).toBe(true)
      expect(state.sends).toEqual([])
    })
  })
  test("pinned route rejects scope changes without reselection", async () => {
    state.handler = () => success()
    await project(async (input) => {
      const exit = await drain({
        ...input,
        routingPinned: "routing::a",
        routingPinnedScope: "stale-scope",
      })
      expect(Exit.isFailure(exit)).toBe(true)
      expect(state.sends).toEqual([])
    })
  })
  test("long multimodal input keeps capability and capacity filtering without exploration", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        const exit = await drain({
          ...input,
          user: { ...input.user, id: MessageID.make("msg_long_image") },
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: "x".repeat(80_000) },
                { type: "file", mediaType: "image/png", data: "data:image/png;base64,AAAA" },
              ],
            },
          ],
        })
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(state.sends).toEqual(["a"])
      },
      {},
      2,
      false,
      undefined,
      { model: () => ({ modalities: { input: ["text", "image"], output: ["text"] } }) },
    )
  })
  test("pinned preselect is reused for formal selection and final validation", async () => {
    state.handler = () => success()
    await project(async (input) => {
      seedSpeed("a", "text", 100)
      const exit = await drain({ ...input, routingPinned: "routing::b" })
      expect(Exit.isSuccess(exit)).toBe(true)
      expect(state.sends).toEqual(["b"])
    }, {}, 2)
  })
  test("long context skips untrusted speed ordering and still dispatches", async () => {
    state.handler = () => success()
    await project(async (input) => {
      const exit = await drain({
        ...input,
        messages: [{ role: "user", content: `long ${"x".repeat(80_000)}` }],
      })
      expect(Exit.isSuccess(exit)).toBe(true)
      expect(state.sends).toEqual(["a"])
    })
  })
  test("same session keeps the same model across 20 ordinary text messages without speed samples", async () => {
    state.handler = () => success()
    await project(async (input) => {
      for (let index = 0; index < 20; index++) {
        const exit = await drain({
          ...input,
          user: { ...input.user, id: MessageID.make(`msg_same_session_${index}`) },
          messages: [{ role: "user", content: `turn ${index}` }],
        })
        expect(Exit.isSuccess(exit)).toBe(true)
      }
      expect(state.sends).toHaveLength(20)
      expect(new Set(state.sends).size).toBe(1)
      expect(state.sends[0]).toBe("a")
    })
  })
  test("different new sessions still distribute model selection", async () => {
    state.handler = () => success()
    await project(async (input) => {
      for (let index = 0; index < 16; index++) {
        const sessionID = SessionID.make(`ses_new_session_${index}`)
        const exit = await drain({
          ...input,
          sessionID,
          user: { ...input.user, id: MessageID.make(`msg_new_session_${index}`), sessionID },
          messages: [{ role: "user", content: "hello" }],
        })
        expect(Exit.isSuccess(exit)).toBe(true)
      }
      expect(new Set(state.sends).size).toBeGreaterThan(1)
    })
  })
  test("concurrent sessions keep candidate scopes isolated", async () => {
    state.handler = () => success()
    await project(async (input) => {
      const sessionA = SessionID.make("ses_routing_a")
      const sessionB = SessionID.make("ses_routing_b")
      const [a, b] = await Promise.all([
        drain({
          ...input,
          sessionID: sessionA,
          user: {
            ...input.user,
            id: MessageID.make("msg_routing_a"),
            sessionID: sessionA,
            model: { ...input.user.model, candidates: ["routing/a"] },
          },
        }),
        drain({
          ...input,
          sessionID: sessionB,
          user: {
            ...input.user,
            id: MessageID.make("msg_routing_b"),
            sessionID: sessionB,
            model: { ...input.user.model, candidates: ["routing/b"] },
          },
        }),
      ])
      expect(Exit.isSuccess(a)).toBe(true)
      expect(Exit.isSuccess(b)).toBe(true)
      expect(state.sends.sort()).toEqual(["a", "b"])
    })
  })
  test("credential revocation aborts the active stream and blocks stale cached credentials", async () => {
    let ready = () => {}
    const dispatched = new Promise<void>((resolve) => {
      ready = resolve
    })
    state.handler = () => {
      ready()
      return new Response(new ReadableStream({ start() {} }), { headers: { "content-type": "text/event-stream" } })
    }
    await project(async (input) => {
      const first = drain(input)
      await dispatched
      await AppRuntime.runPromise(
        Effect.gen(function* () {
          yield* (yield* Auth.Service).remove("routing")
        }),
      )
      expect(Exit.isFailure(await first)).toBe(true)
      expect(Exit.isFailure(await drain(input))).toBe(true)
      expect(state.sends).toEqual(["a"])
    })
  })
  test("provider update keeps active sessions on that provider alive", async () => {
    const releases = new Map<string, () => void>()
    const hit = new Set<string>()
    let both = () => {}
    const bothHit = new Promise<void>((resolve) => {
      both = resolve
    })
    state.handler = (model) => {
      const response = new Response(
        new ReadableStream({
          start(controller) {
            releases.set(model, () => {
              controller.enqueue(
                new TextEncoder().encode(chunk({ content: "ok" }) + chunk({}, "stop") + "data: [DONE]\n\n"),
              )
              controller.close()
            })
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      )
      hit.add(model)
      if (hit.size >= 2) both()
      return response
    }
    await project(
      async (input) => {
        ModelStatus.registerModels([
          { providerID: "routing", modelID: "a" },
          { providerID: "other", modelID: "x" },
        ])
        for (const [providerID, modelID] of [
          ["routing", "a"],
          ["other", "x"],
        ] as const) {
          const seed = `seed-provider-isolation-${providerID}`
          ModelStatus.track.begin({ requestID: seed, providerID, modelID, kind: "primary" })
          ModelStatus.track.firstToken(seed, 100)
          ModelStatus.track.end(seed, "success")
        }

        const otherSession = SessionID.make("ses_other_provider")
        const first = drain({
          ...input,
          user: { ...input.user, model: { ...input.user.model, candidates: ["routing/a"] } },
        })
        const second = drain({
          ...input,
          sessionID: otherSession,
          user: {
            ...input.user,
            id: MessageID.make("msg_other_provider"),
            sessionID: otherSession,
            model: { ...input.user.model, candidates: ["other/x"] },
          },
        })
        await bothHit
        await Bus.publish(Provider.Event.Updated, { providerIDs: ["routing"] })
        const race = await Promise.race([
          first.then(() => "settled" as const),
          Bun.sleep(50).then(() => "pending" as const),
        ])
        expect(race).toBe("pending")
        releases.get("a")?.()
        releases.get("x")?.()
        expect(Exit.isSuccess(await first)).toBe(true)
        expect(Exit.isSuccess(await second)).toBe(true)
        expect(state.sends.sort()).toEqual(["a", "x"])
      },
      {},
      1,
      false,
      undefined,
      {
        providers: {
          other: {
            npm: "@ai-sdk/openai-compatible",
            name: "Other",
            options: { apiKey: "local-test", baseURL: `${state.server!.url.origin}/v1` },
            models: {
              x: {
                name: "x",
                tool_call: true,
                modalities: { input: ["text"], output: ["text"] },
                limit: { context: 200_000, output: 8192 },
              },
            },
          },
        },
      },
    )
  })
  test("account logout aborts same-account streams across providers", async () => {
    const hit = new Set<string>()
    let both = () => {}
    const bothHit = new Promise<void>((resolve) => {
      both = resolve
    })
    state.handler = (model) => {
      hit.add(model)
      if (hit.size >= 2) both()
      return new Response(new ReadableStream({ start() {} }), {
        headers: { "content-type": "text/event-stream" },
      })
    }
    const credential = (accountId: string) => ({
      type: "oauth" as const,
      refresh: "refresh",
      access: "access",
      expires: Date.now() + 60_000,
      accountId,
    })
    try {
      await AppRuntime.runPromise(
        Effect.gen(function* () {
          const auth = yield* Auth.Service
          yield* auth.set("routing", credential("account-a"))
          yield* auth.set("other", credential("account-a"))
        }),
      )
      await project(
        async (input) => {
          ModelStatus.registerModels([
            { providerID: "routing", modelID: "a" },
            { providerID: "other", modelID: "x" },
          ])
          for (const [providerID, modelID] of [
            ["routing", "a"],
            ["other", "x"],
          ] as const) {
            const seed = `seed-account-logout-${providerID}`
            ModelStatus.track.begin({ requestID: seed, providerID, modelID, kind: "primary" })
            ModelStatus.track.firstToken(seed, 100)
            ModelStatus.track.end(seed, "success")
          }

          const otherSession = SessionID.make("ses_other_account")
          const first = drain({
            ...input,
            user: { ...input.user, model: { ...input.user.model, candidates: ["routing/a"] } },
          })
          const second = drain({
            ...input,
            sessionID: otherSession,
            user: {
              ...input.user,
              id: MessageID.make("msg_other_account"),
              sessionID: otherSession,
              model: { ...input.user.model, candidates: ["other/x"] },
            },
          })
          await bothHit
          expect(state.sends.sort()).toEqual(["a", "x"])
          await AppRuntime.runPromise(
            Effect.gen(function* () {
              yield* (yield* Auth.Service).remove("routing")
            }),
          )
          expect(Exit.isFailure(await first)).toBe(true)
          expect(Exit.isFailure(await second)).toBe(true)
        },
        {},
        4,
        false,
        undefined,
        {
          providers: {
            other: {
              npm: "@ai-sdk/openai-compatible",
              name: "Other",
              options: { apiKey: "local-test", baseURL: `${state.server!.url.origin}/v1` },
              models: {
                x: {
                  name: "x",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 200_000, output: 8192 },
                },
              },
            },
          },
        },
      )
    } finally {
      await AppRuntime.runPromise(
        Effect.gen(function* () {
          const auth = yield* Auth.Service
          yield* auth.remove("routing")
          yield* auth.remove("other")
        }),
      )
    }
  })
  test("failover disabled still selects automatically and retries the same model within budget", async () => {
    state.handler = () => failure()
    await project(
      async (input) => {
        expect(Exit.isFailure(await drain(input))).toBe(true)
        expect(state.sends).toEqual(["a", "a", "a"])
      },
      { failoverEnabled: false },
    )
  }, 30_000)
  test("internal concrete calls bypass Auto selection and candidate scope", async () => {
    state.handler = () => success()
    await project(async (input) => {
      const exit = await drain({
        ...input,
        user: {
          ...input.user,
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["routing/missing"],
          },
        },
        routingDisabled: true,
      })
      expect(Exit.isSuccess(exit)).toBe(true)
      expect(state.sends).toEqual(["a"])
    })
  })
  test("manual selection keeps the existing error-event contract and never switches", async () => {
    state.handler = () => failure()
    await project(async (input) => {
      const exit = await drain(manual(input))
      expect(Exit.isSuccess(exit)).toBe(true)
      expect(state.sends).toEqual(["a"])
    })
  })
  test("manual stream ignores provider updates for another provider", async () => {
    let release = () => {}
    let ready = () => {}
    const dispatched = new Promise<void>((resolve) => {
      ready = resolve
    })
    state.handler = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            release = () => {
              controller.enqueue(
                new TextEncoder().encode(chunk({ content: "ok" }) + chunk({}, "stop") + "data: [DONE]\n\n"),
              )
              controller.close()
            }
            ready()
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      )
    await project(async (input) => {
      const first = drain(manual(input))
      await dispatched
      await Bus.publish(Provider.Event.Updated, { providerIDs: ["other"] })
      const race = await Promise.race([
        first.then(() => "settled" as const),
        Bun.sleep(50).then(() => "pending" as const),
      ])
      expect(race).toBe("pending")
      release()
      expect(Exit.isSuccess(await first)).toBe(true)
    })
  })
  test("manual stream keeps running when its provider catalog changes", async () => {
    let ready = () => {}
    let release = () => {}
    const dispatched = new Promise<void>((resolve) => {
      ready = resolve
    })
    state.handler = () => {
      ready()
      return new Response(
        new ReadableStream({
          start(controller) {
            release = () => {
              controller.enqueue(
                new TextEncoder().encode(chunk({ content: "ok" }) + chunk({}, "stop") + "data: [DONE]\n\n"),
              )
              controller.close()
            }
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      )
    }
    await project(async (input) => {
      const first = drain(manual(input))
      await dispatched
      await Bus.publish(Provider.Event.Updated, { providerIDs: ["routing"] })
      const race = await Promise.race([
        first.then(() => "settled" as const),
        Bun.sleep(50).then(() => "pending" as const),
      ])
      expect(race).toBe("pending")
      release()
      expect(Exit.isSuccess(await first)).toBe(true)
    })
  })
  test("manual stream aborts when its credentials are revoked", async () => {
    let ready = () => {}
    const dispatched = new Promise<void>((resolve) => {
      ready = resolve
    })
    state.handler = () => {
      ready()
      return new Response(new ReadableStream({ start() {} }), {
        headers: { "content-type": "text/event-stream" },
      })
    }
    await project(async (input) => {
      const first = drain(manual(input))
      await dispatched
      await AppRuntime.runPromise(
        Effect.gen(function* () {
          yield* (yield* Auth.Service).remove("routing")
        }),
      )
      expect(Exit.isFailure(await first)).toBe(true)
    })
  })
  test("first-response idle timeout safely switches at the configured 15 seconds", async () => {
    state.handler = (model) =>
      model === "a"
        ? new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode(": heartbeat\n\n"))
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          )
        : success()
    await project(async (input) => {
      const started = performance.now()
      expect(Exit.isSuccess(await drain(input))).toBe(true)
      expect(performance.now() - started).toBeGreaterThanOrEqual(14900)
      expect(state.sends).toEqual(["a", "b"])
      expect(ModelStatus.health("routing::a")?.consecutiveFailures).toBe(1)
      expect(ModelStatus.health("routing::a")?.errorCode).toBe("REQUEST_TIMEOUT")
      expect(ModelStatus.routingSnapshot("routing::a")).toMatchObject({
        availability: "busy",
        reasonCode: "REQUEST_TIMEOUT",
      })
      expect(ModelStatus.get("routing::a")?.source).toBe("inference")
      expect(ModelStatus.inferenceFailure("routing::a")?.failureCount).toBe(1)

      // A later successful list probe may refresh base health, but the real
      // inference timeout record must still keep A out of the next new session.
      ModelStatus.applyProbeResult("routing::a", {
        status: "healthy",
        checkedAt: Date.now(),
        consecutiveFailures: 0,
        source: "provider_api",
        generation: ModelStatus.nextGeneration(),
      })
      expect(ModelStatus.routingSnapshot("routing::a").availability).toBe("busy")
      expect(Exit.isSuccess(await drain(input))).toBe(true)
      expect(state.sends).toEqual(["a", "b", "b"])
    }, {}, 2)
  }, 25000)
  test("timeout keeps the existing two-dispatch retry cap", async () => {
    state.handler = (model) =>
      model === "a"
        ? new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode(": heartbeat\n\n"))
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          )
        : failure()
    await project(
      async (input) => {
        const started = performance.now()
        const exit = await drain(input)
        expect(Exit.isFailure(exit)).toBe(true)
        expect(performance.now() - started).toBeGreaterThanOrEqual(14900)
        // A real timeout allows only one extra dispatch (maxExtraRetries = 1),
        // even though the generic recovery budget would allow three.
        expect([...state.sends].sort()).toEqual(["a", "b"])
        expect(state.sends).toHaveLength(2)
        expect(ModelStatus.inferenceFailure("routing::a")?.failureCount).toBe(1)
        expect(ModelStatus.health("routing::b")?.consecutiveFailures).toBe(1)
      },
      {},
      3,
    )
  }, 25000)
  test("recovery trial passes final validation and all-cooling messages stay accurate", async () => {
    let first = true
    state.handler = (model) => {
      if (model !== "a") return success()
      if (!first) return success()
      first = false
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(": heartbeat\n\n"))
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      )
    }
    await project(
      async (input) => {
        const started = performance.now()
        const timedOut = await drain(input)
        expect(Exit.isFailure(timedOut)).toBe(true)
        if (Exit.isFailure(timedOut)) {
          const error = Cause.squash(timedOut.cause)
          expect(error instanceof ModelRouting.IdleTimeout).toBe(true)
        }
        expect(performance.now() - started).toBeGreaterThanOrEqual(14900)
        expect(state.sends).toEqual(["a"])
        const record = ModelStatus.inferenceFailure("routing::a")!
        expect(record.failureCount).toBe(1)

        record.cooldownUntilMono = performance.now() + 5_000
        record.cooldownUntilWall = Date.now() + 5_000
        const five = await drain(input)
        expect(Exit.isFailure(five)).toBe(true)
        if (Exit.isFailure(five)) {
          const error = Cause.squash(five.cause)
          expect(error instanceof Error ? error.message : String(error)).toContain("约 5 秒")
        }
        expect(state.sends).toEqual(["a"])

        record.cooldownUntilMono = performance.now() + 16_000
        record.cooldownUntilWall = Date.now() + 16_000
        const sixteen = await drain(input)
        expect(Exit.isFailure(sixteen)).toBe(true)
        if (Exit.isFailure(sixteen)) {
          const error = Cause.squash(sixteen.cause)
          expect(error instanceof Error ? error.message : String(error)).toContain("约 16 秒")
        }
        expect(state.sends).toEqual(["a"])

        record.cooldownUntilMono = performance.now() - 1
        record.cooldownUntilWall = Date.now() - 1
        const recovered = await drain(input)
        if (Exit.isFailure(recovered)) {
          const error = Cause.squash(recovered.cause)
          throw new Error(`recovery failed: ${error instanceof Error ? error.message : String(error)}`)
        }
        expect(Exit.isSuccess(recovered)).toBe(true)
        expect(state.sends).toEqual(["a", "a"])
        expect(ModelStatus.inferenceFailure("routing::a")).toBeUndefined()
      },
      {},
      1,
    )
  }, 25000)

  test("concurrent recovery attempts share one trial, dispatch once and release listeners", async () => {
    const listeners = spyAuthListeners()
    try {
      state.handler = () =>
        new Response(
          new ReadableStream({
            start(controller) {
              setTimeout(() => {
                controller.enqueue(
                  new TextEncoder().encode(chunk({ content: "ok" }) + chunk({}, "stop") + "data: [DONE]\n\n"),
                )
                controller.close()
              }, 300)
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        )
      await project(
        async (input) => {
          const baseline = listeners.active()
          ModelStatus.recordInferenceTimeout("routing::a", "seed")
          const record = ModelStatus.inferenceFailure("routing::a")!
          record.cooldownUntilMono = performance.now() - 1
          record.cooldownUntilWall = Date.now() - 1
          const [one, two] = await Promise.all([
            drain(input),
            drain({ ...input, sessionID: SessionID.make("ses_routing_trial_2") }),
          ])
          expect([Exit.isSuccess(one), Exit.isSuccess(two)].filter(Boolean)).toHaveLength(1)
          expect(state.sends).toEqual(["a"])
          expect(ModelStatus.inferenceFailure("routing::a")).toBeUndefined()
          expect(listeners.active()).toBe(baseline)
        },
        {},
        1,
      )
    } finally {
      listeners.restore()
    }
  })

  test("trusted recovery ignores whitespace text and accepts a complete tool call", async () => {
    state.handler = () => sse(chunk({ content: "   " }) + chunk({}, "stop") + "data: [DONE]\n\n")
    await project(
      async (input) => {
        const seed = () => {
          ModelStatus.recordInferenceTimeout("routing::a", `seed-${state.sends.length}`)
          const record = ModelStatus.inferenceFailure("routing::a")!
          record.cooldownUntilMono = performance.now() - 1
          record.cooldownUntilWall = Date.now() - 1
        }
        seed()
        expect(Exit.isSuccess(await drain(input))).toBe(true)
        expect(ModelStatus.inferenceFailure("routing::a")).toBeDefined()

        state.handler = () =>
          sse(
            chunk({
              tool_calls: [
                { index: 0, id: "call_1", type: "function", function: { name: "write", arguments: "{}" } },
              ],
            }) +
              chunk({}, "tool_calls") +
              "data: [DONE]\n\n",
          )
        expect(
          Exit.isSuccess(
            await drain({
              ...input,
              tools: {
                write: tool({
                  inputSchema: z.object({}),
                  execute: async () => "done",
                }),
              },
            }),
          ),
        ).toBe(true)
        expect(ModelStatus.inferenceFailure("routing::a")).toBeUndefined()
      },
      {},
      1,
    )
  })

  test("many valid deltas record trusted recovery progress once per attempt", async () => {
    state.handler = () =>
      sse(
        Array.from({ length: 50 }, () => chunk({ content: "x" })).join("") +
          chunk({}, "stop") +
          "data: [DONE]\n\n",
      )
    const progress = spyOn(ModelStatus.track, "progress")
    try {
      await project(
        async (input) => {
          ModelStatus.recordInferenceTimeout("routing::a", "seed-many")
          const record = ModelStatus.inferenceFailure("routing::a")!
          record.cooldownUntilMono = performance.now() - 1
          record.cooldownUntilWall = Date.now() - 1
          expect(Exit.isSuccess(await drain(input))).toBe(true)
          expect(progress).toHaveBeenCalledTimes(1)
          expect(ModelStatus.inferenceFailure("routing::a")).toBeUndefined()
        },
        {},
        1,
      )
    } finally {
      progress.mockRestore()
    }
  })

  test("image cooling error reports the compatible candidate wait time", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        seedInference("a", 30_000, "seed-image-30")
        const exit = await drain({
          ...input,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: "describe" },
                { type: "file", mediaType: "image/png", data: "data:image/png;base64,AAAA" },
              ],
            },
          ],
        })
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          const error = Cause.squash(exit.cause)
          expect(error instanceof ModelRouting.RoutingInferenceCooling).toBe(true)
          expect(error instanceof Error ? error.message : String(error)).toContain("约 30 秒")
          expect(error instanceof Error ? error.message : String(error)).toContain("支持当前请求的模型近期响应超时")
        }
        expect(state.sends).toEqual([])
      },
      {},
      2,
      false,
      undefined,
      { model: (id) => (id === "a" ? { modalities: { input: ["text", "image"], output: ["text"] } } : {}) },
    )
  })

  test("image cooling ignores a shorter wait from an unsupported candidate", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        seedInference("a", 30_000, "seed-image-30-short")
        seedInference("b", 5_000, "seed-image-5-short")
        const exit = await drain({
          ...input,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: "describe" },
                { type: "file", mediaType: "image/png", data: "data:image/png;base64,AAAA" },
              ],
            },
          ],
        })
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          const error = Cause.squash(exit.cause)
          expect(error instanceof ModelRouting.RoutingInferenceCooling).toBe(true)
          expect(error instanceof Error ? error.message : String(error)).toContain("约 30 秒")
        }
      },
      {},
      2,
      false,
      undefined,
      { model: (id) => (id === "a" ? { modalities: { input: ["text", "image"], output: ["text"] } } : {}) },
    )
  })

  test("tool cooling error reports only tool-capable candidates", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        seedInference("a", 20_000, "seed-tool-20")
        const exit = await drain({
          ...input,
          tools: {
            write: tool({
              inputSchema: z.object({}),
              execute: async () => "done",
            }),
          },
        })
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          const error = Cause.squash(exit.cause)
          expect(error instanceof ModelRouting.RoutingInferenceCooling).toBe(true)
          expect(error instanceof Error ? error.message : String(error)).toContain("约 20 秒")
        }
      },
      {},
      2,
      false,
      undefined,
      { model: (id) => (id === "b" ? { tool_call: false } : {}) },
    )
  })

  test("all image-incompatible candidates still report capability mismatch", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        const exit = await drain({
          ...input,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: "describe" },
                { type: "file", mediaType: "image/png", data: "data:image/png;base64,AAAA" },
              ],
            },
          ],
        })
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          const error = Cause.squash(exit.cause)
          expect(error instanceof ModelRouting.RoutingNoCandidates).toBe(true)
          expect(error instanceof Error ? error.message : String(error)).toContain("能力")
          expect(error instanceof Error ? error.message : String(error)).not.toContain("近期响应超时")
        }
        expect(state.sends).toEqual([])
      },
      {},
      2,
    )
  })

  test("explicit quota failure is not hidden by a cooling candidate", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        seedInference("a", 30_000, "seed-quota")
        ModelStatus.applyProbeResult("routing::b", {
          status: "unavailable",
          checkedAt: Date.now(),
          consecutiveFailures: 3,
          source: "provider_api",
          errorCode: "QUOTA_EXHAUSTED",
          generation: ModelStatus.nextGeneration(),
        })
        const exit = await drain(input)
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          const error = Cause.squash(exit.cause)
          expect(error instanceof ModelRouting.RoutingNoCandidates).toBe(true)
          expect(error instanceof Error ? error.message : String(error)).toContain("健康或授权")
          expect(error instanceof Error ? error.message : String(error)).not.toContain("支持当前请求的模型近期响应超时")
        }
      },
      {},
      2,
    )
  })

  test("a normal compatible candidate is selected without a cooling error", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        seedInference("a", 30_000, "seed-normal-b")
        expect(Exit.isSuccess(await drain(input))).toBe(true)
        expect(state.sends).toEqual(["b"])
      },
      {},
      2,
    )
  })

  test("a Retry-After candidate is not treated as an all-cooling pool", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        seedInference("a", 30_000, "seed-retry-after")
        ModelStatus.applyProbeResult("routing::b", {
          status: "degraded",
          checkedAt: Date.now(),
          consecutiveFailures: 1,
          source: "provider_api",
          errorCode: "PROVIDER_RATE_LIMITED",
          retryAfter: Date.now() + 60_000,
          retryAfterMono: performance.now() + 60_000,
          generation: ModelStatus.nextGeneration(),
        })
        const exit = await drain(input)
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          const error = Cause.squash(exit.cause)
          expect(error instanceof ModelRouting.RoutingNoCandidates).toBe(true)
          expect(error instanceof Error ? error.message : String(error)).toContain("超时冷却")
          expect(error instanceof Error ? error.message : String(error)).toContain("健康或授权")
        }
      },
      {},
      2,
    )
  })

  test("recovery verification ordinary failure applies 15s cooldown and allows later recovery", async () => {
    let first = true
    state.handler = (model) => {
      if (model !== "a") return success()
      if (first) {
        first = false
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(": heartbeat\n\n"))
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        )
      }
      return failure()
    }
    await project(
      async (input) => {
        const timedOut = await drain(input)
        expect(Exit.isFailure(timedOut)).toBe(true)
        expect(state.sends).toEqual(["a"])
        const record = ModelStatus.inferenceFailure("routing::a")!
        expect(record.failureCount).toBe(1)
        record.cooldownUntilMono = performance.now() - 1
        record.cooldownUntilWall = Date.now() - 1

        const busy = await drain(input)
        expect(Exit.isFailure(busy)).toBe(true)
        expect(state.sends).toEqual(["a", "a"])
        expect(ModelStatus.inferenceFailure("routing::a")?.failureCount).toBe(1)
        expect(ModelStatus.routingEligible("routing::a")).toBe(false)

        const immediate = await drain(input)
        expect(Exit.isFailure(immediate)).toBe(true)
        if (Exit.isFailure(immediate)) {
          const error = Cause.squash(immediate.cause)
          expect(error instanceof Error ? error.message : String(error)).toContain("冷却")
        }
        expect(state.sends).toEqual(["a", "a"])

        expireRoutingCooldown("a")
        state.handler = () => success()
        expect(Exit.isSuccess(await drain(input))).toBe(true)
        expect(state.sends).toEqual(["a", "a", "a"])
        expect(ModelStatus.inferenceFailure("routing::a")).toBeUndefined()
      },
      {},
      1,
    )
  }, 25000)

  test("recovery verification honors Retry-After after ordinary cooldown expires", async () => {
    state.handler = () =>
      Response.json({ error: { message: "rate limited" } }, { status: 429, headers: { "retry-after": "120" } })
    await project(
      async (input) => {
        seedInference("a", -1, "seed-429")
        const limited = await drain(input)
        expect(Exit.isFailure(limited)).toBe(true)
        expect(state.sends).toEqual(["a"])
        expect((ModelStatus.health("routing::a")?.retryAfterMono ?? 0) - performance.now()).toBeGreaterThan(110000)

        expireRoutingCooldown("a")
        expect(Exit.isFailure(await drain(input))).toBe(true)
        expect(state.sends).toEqual(["a"])
      },
      {},
      1,
    )
  })

  test("timeout with failover disabled retries the same model even if the setting changes in flight", async () => {
    let first = true
    state.handler = (model) => {
      if (model === "a" && first) {
        first = false
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(": heartbeat\n\n"))
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        )
      }
      return success()
    }
    await project(
      async (input) => {
        const stream = drain(input)
        for (let i = 0; i < 200 && state.sends.length === 0; i++) await Bun.sleep(10)
        await AppRuntime.runPromise(
          Effect.gen(function* () {
            const config = yield* Config.Service
            yield* config.update({ modelRouting: { enabled: true, failoverEnabled: true } })
          }),
        )
        expect(Exit.isSuccess(await stream)).toBe(true)
        expect(state.sends).toEqual(["a", "a"])
      },
      { failoverEnabled: false },
    )
  }, 25000)
  test("slow downstream consumer does not trigger the model idle timeout", async () => {
    state.handler = () => success()
    await project(async (input) => {
      const text: string[] = []
      const exit = await runtime.runPromise((svc) =>
        svc.stream(input).pipe(
          Stream.tap((event) =>
            Effect.gen(function* () {
              if (event.type !== "text-delta") return
              text.push(event.text)
              yield* Effect.sleep(16_000)
            }),
          ),
          Stream.runDrain,
          Effect.exit,
        ),
      )
      expect(Exit.isSuccess(exit)).toBe(true)
      expect(text).toContain("ok")
      expect(state.sends).toEqual(["a"])
    })
  }, 40000)
  test("visible partial output is preserved and cannot cause a second send", async () => {
    state.handler = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(chunk({ content: "partial" })))
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      )
    await project(async (input) => {
      const text: string[] = []
      const exit = await runtime.runPromise((svc) =>
        svc.stream(input).pipe(
          Stream.tap((event) =>
            Effect.sync(() => {
              if (event.type === "text-delta") text.push(event.text)
            }),
          ),
          Stream.runDrain,
          Effect.exit,
        ),
      )
      expect(Exit.isFailure(exit)).toBe(true)
      expect(text.join("")).toBe("partial")
      expect(state.sends).toEqual(["a"])
    })
  }, 25000)
  test("cancellation after dispatch prevents failover and permits a new call", async () => {
    let ready = () => {}
    const dispatched = new Promise<void>((resolve) => {
      ready = resolve
    })
    state.handler = () => {
      ready()
      return new Response(new ReadableStream({ start() {} }), { headers: { "content-type": "text/event-stream" } })
    }
    await project(async (input) => {
      const ctrl = new AbortController()
      const first = runtime.runPromiseExit((svc) => svc.stream(input).pipe(Stream.runDrain), { signal: ctrl.signal })
      await dispatched
      ctrl.abort()
      expect(Exit.isFailure(await first)).toBe(true)
      expect(state.sends).toEqual(["a"])
      expect(ModelStatus.health("routing::a")?.consecutiveFailures ?? 0).toBe(0)
      state.handler = () => success()
      expect(Exit.isSuccess(await drain(input))).toBe(true)
      expect(state.sends).toHaveLength(2)
      expect(["a", "b", "c", "d"]).toContain(state.sends[1])
    })
  })
  test("SDK tool side effects run once; no transparent replay after execution", async () => {
    let executions = 0
    state.handler = () =>
      sse(
        chunk({
          tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "write", arguments: "{}" } }],
        }) +
          chunk({}, "tool_calls") +
          "data: [DONE]\n\n",
      )
    await project(async (input) => {
      const exit = await drain({
        ...input,
        tools: {
          write: tool({
            inputSchema: z.object({}),
            execute: async () => {
              executions++
              return "done"
            },
          }),
        },
      })
      expect(Exit.isSuccess(exit)).toBe(true)
      expect(executions).toBe(1)
      expect(state.sends).toEqual(["a"])
      expect(ModelStatus.routingSnapshot("routing::a").sampleCount).toBe(0)
    })
  })
  test.skipIf(process.env.OCTO_ROUTING_BENCH !== "1")(
    "warm cached routing stays below 10ms P95 with 64 models and produces no HTTP or status events",
    async () => {
      await project(
        async (input) => {
          const samples = await AppRuntime.runPromise(
            Effect.gen(function* () {
              const provider = yield* Provider.Service
              const cfg = yield* (yield* Config.Service).get()
              const snapshot = yield* provider.routingModels!()
              ModelStatus.registerModels(
                snapshot.models.map((model) => ({ providerID: model.providerID, modelID: model.id })),
              )
              const values: number[] = []
              const req = {
                ...ModelRouting.requirements(input),
                candidates: snapshot.models.map((model) => `${model.providerID}/${model.id}`),
              }
              ModelStatus.checkRoutingScope(snapshot.scope)
              ModelStatus.invalidateHealth()
              snapshot.models.forEach((model, index) => {
                for (let sample = 0; sample < 5; sample++) {
                  const requestID = `benchmark-${index}-${sample}`
                  ModelStatus.track.begin({
                    requestID,
                    providerID: model.providerID,
                    modelID: model.id,
                    kind: "primary",
                  })
                  ModelStatus.track.firstToken(requestID, 100 + index)
                  ModelStatus.track.end(requestID, "success", undefined, {
                    durationMs: 1100 + index,
                    outputTokens: 100,
                    routingComparable: true,
                  })
                }
              })
              expect(
                snapshot.models.every(
                  (model) =>
                    ModelStatus.routingSnapshot(`${model.providerID}::${encodeURIComponent(model.id)}`)
                      .performanceFresh,
                ),
              ).toBe(true)
              for (let i = 0; i < 100; i++) yield* ModelRouting.select(provider, cfg, req)
              const sequence = ModelStatus.sequence()
              for (let i = 0; i < 1000; i++) {
                const started = performance.now()
                yield* ModelRouting.select(provider, cfg, req)
                values.push(performance.now() - started)
              }
              expect(ModelStatus.sequence()).toBe(sequence)
              const sequential = values.sort((a, b) => a - b)
              const concurrent = yield* Effect.forEach(
                Array.from({ length: 1000 }),
                () =>
                  Effect.gen(function* () {
                    const started = performance.now()
                    yield* ModelRouting.select(provider, cfg, req)
                    return performance.now() - started
                  }),
                { concurrency: 4 },
              ).pipe(Effect.map((items) => items.sort((a, b) => a - b)))
              expect(ModelStatus.sequence()).toBe(sequence)
              return { sequential, concurrent }
            }),
          )
          const p99Index = (length: number) => Math.min(length - 1, Math.max(0, Math.ceil(length * 0.99) - 1))
          console.info(
            "AUTO_ROUTING_BENCH",
            JSON.stringify({
              candidates: 64,
              health: "available",
              samplesPerModel: 5,
              samples: samples.sequential.length,
              warmup: 100,
              p50Ms: samples.sequential[500],
              p95Ms: samples.sequential[950],
              p99Ms: samples.sequential[p99Index(samples.sequential.length)],
              maxMs: samples.sequential[samples.sequential.length - 1],
              concurrency: 1,
              sends: state.sends.length,
              concurrent: {
                concurrency: 4,
                samples: samples.concurrent.length,
                p50Ms: samples.concurrent[500],
                p95Ms: samples.concurrent[950],
                p99Ms: samples.concurrent[p99Index(samples.concurrent.length)],
                maxMs: samples.concurrent[samples.concurrent.length - 1],
              },
            }),
          )
          expect(samples.sequential[950]).toBeLessThanOrEqual(10)
          expect(state.sends).toHaveLength(0)
        },
        {},
        64,
      )
    },
  )
  test("Auto applies Off, Max and nearest variants to the routed model", async () => {
    const variants = (available: Record<string, unknown>) => ({
      reasoning: true,
      variants: { low: { disabled: true }, medium: { disabled: true }, ...available },
    })
    state.handler = () => success()
    await project(
      async (input) => {
        const selected: Array<{ model: string; variant?: string }> = []
        const exit = await drain({
          ...input,
          user: { ...input.user, model: { ...input.user.model, variant: "none" } },
          onModelSelected: (model, variant) => selected.push({ model: model.id, variant }),
        })
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(selected).toEqual([{ model: "a", variant: "none" }])
        expect(state.bodies[0].reasoning_effort).toBe("none")
      },
      {},
      1,
      false,
      undefined,
      { model: () => variants({ none: { reasoningEffort: "none" }, max: { reasoningEffort: "max" } }) },
    )
    await project(
      async (input) => {
        const selected: Array<{ model: string; variant?: string }> = []
        const exit = await drain({
          ...input,
          user: { ...input.user, model: { ...input.user.model, variant: "max" } },
          onModelSelected: (model, variant) => selected.push({ model: model.id, variant }),
        })
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(selected).toEqual([{ model: "a", variant: "max" }])
        expect(state.bodies[0].reasoning_effort).toBe("max")
      },
      {},
      1,
      false,
      undefined,
      { model: () => variants({ none: { reasoningEffort: "none" }, max: { reasoningEffort: "max" } }) },
    )
    await project(
      async (input) => {
        const selected: Array<{ model: string; variant?: string }> = []
        const exit = await drain({
          ...input,
          user: { ...input.user, model: { ...input.user.model, variant: "max" } },
          onModelSelected: (model, variant) => selected.push({ model: model.id, variant }),
        })
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(selected).toEqual([{ model: "a", variant: "high" }])
        expect(state.bodies[0].reasoning_effort).toBe("high")
      },
      {},
      1,
      false,
      undefined,
      { model: () => variants({ max: { disabled: true }, none: { disabled: true } }) },
    )
    await project(
      async (input) => {
        const selected: Array<{ model: string; variant?: string }> = []
        const exit = await drain({
          ...input,
          user: { ...input.user, model: { ...input.user.model, variant: "none" } },
          onModelSelected: (model, variant) => selected.push({ model: model.id, variant }),
        })
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(selected).toEqual([{ model: "a", variant: undefined }])
        expect(state.bodies[0].reasoning_effort).toBeUndefined()
      },
      {},
      1,
      false,
      undefined,
      { model: () => variants({ max: { reasoningEffort: "max" }, none: { disabled: true } }) },
    )
    await project(
      async (input) => {
        const selected: Array<{ model: string; variant?: string }> = []
        const exit = await drain({
          ...input,
          user: { ...input.user, model: { ...input.user.model, variant: "none" } },
          onModelSelected: (model, variant) => selected.push({ model: model.id, variant }),
        })
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(selected).toEqual([{ model: "a", variant: "none" }])
        expect(state.bodies[0].reasoning_effort).toBeUndefined()
      },
      {},
      1,
      false,
      undefined,
      { model: () => ({ reasoning: false }) },
    )
  })
  test("Auto recalculates the effective variant after failover", async () => {
    const variants = (available: Record<string, unknown>) => ({
      reasoning: true,
      variants: { low: { disabled: true }, medium: { disabled: true }, ...available },
    })
    state.handler = (model) => (model === "a" ? failure() : success())
    await project(
      async (input) => {
        const selected: Array<{ model: string; variant?: string }> = []
        const exit = await drain({
          ...input,
          user: { ...input.user, model: { ...input.user.model, variant: "max" } },
          onModelSelected: (model, variant) => selected.push({ model: model.id, variant }),
        })
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(state.sends).toEqual(["a", "b"])
        expect(selected).toEqual([
          { model: "a", variant: "max" },
          { model: "b", variant: "high" },
        ])
        expect(state.bodies.map((body) => body.reasoning_effort)).toEqual(["max", "high"])
      },
      {},
      2,
      false,
      undefined,
      {
        model: (id) =>
          id === "a"
            ? variants({ none: { reasoningEffort: "none" }, max: { reasoningEffort: "max" } })
            : variants({ max: { disabled: true }, none: { disabled: true } }),
      },
    )
  })
  test("manual models keep exact variant behavior", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        const exit = await drain({
          ...input,
          user: {
            ...input.user,
            model: { providerID: ProviderID.make("routing"), modelID: ModelID.make("a"), variant: "max" },
          },
        })
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(state.bodies[0].reasoning_effort).toBeUndefined()
      },
      {},
      1,
      false,
      undefined,
      {
        model: () => ({
          reasoning: true,
          variants: {
            low: { disabled: true },
            medium: { disabled: true },
            max: { disabled: true },
            none: { disabled: true },
          },
        }),
      },
    )
  })
  test("Auto thinking requests never apply Off when a positive variant exists", async () => {
    state.handler = () => success()
    await project(
      async (input) => {
        const selected: Array<{ model: string; variant?: string }> = []
        const exit = await drain({
          ...input,
          user: { ...input.user, model: { ...input.user.model, variant: "low" } },
          onModelSelected: (model, variant) => selected.push({ model: model.id, variant }),
        })
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(selected).toEqual([{ model: "a", variant: "high" }])
        expect(state.bodies[0].reasoning_effort).toBe("high")
      },
      {},
      1,
      false,
      undefined,
      {
        model: () => ({
          reasoning: true,
          variants: {
            low: { disabled: true },
            medium: { disabled: true },
            none: { reasoningEffort: "none" },
          },
        }),
      },
    )
  })
  test("Auto failover falls back to a non-reasoning model in ordinary mode", async () => {
    state.handler = (model) => (model === "a" ? failure() : success())
    await project(
      async (input) => {
        const selected: Array<{ model: string; variant?: string }> = []
        const exit = await drain({
          ...input,
          user: { ...input.user, model: { ...input.user.model, variant: "max" } },
          onModelSelected: (model, variant) => selected.push({ model: model.id, variant }),
        })
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(state.sends).toEqual(["a", "b"])
        expect(selected).toEqual([
          { model: "a", variant: "max" },
          { model: "b", variant: "none" },
        ])
        expect(state.bodies.map((body) => body.reasoning_effort)).toEqual(["max", undefined])
      },
      {},
      2,
      false,
      undefined,
      {
        model: (id) =>
          id === "a"
            ? {
                reasoning: true,
                variants: {
                  low: { disabled: true },
                  medium: { disabled: true },
                  max: { reasoningEffort: "max" },
                },
              }
            : { reasoning: false },
      },
    )
  })
  test("auto failover rebuilds model-specific messages for the selected model", async () => {
    state.handler = (model) => (model === "a" ? failure() : success())
    await project(
      async (input) => {
        const modelB = await AppRuntime.runPromise(
          Effect.gen(function* () {
            const provider = yield* Provider.Service
            return yield* provider.getModel(ProviderID.make("routing"), ModelID.make("b"))
          }),
        )
        const historyUser = {
          id: MessageID.make("msg_history_user"),
          sessionID: input.sessionID,
          role: "user",
          time: { created: 0 },
          agent: "test",
          model: { providerID: ProviderID.make("routing"), modelID: ModelID.make("a") },
          tools: {},
          mode: "",
        } as unknown as MessageV2.User
        const assistant = {
          id: MessageID.make("msg_history_assistant"),
          sessionID: input.sessionID,
          role: "assistant",
          time: { created: 0, completed: 1 },
          parentID: historyUser.id,
          modelID: ModelID.make("a"),
          providerID: ProviderID.make("routing"),
          mode: "test",
          agent: "test",
          path: { cwd: "/", root: "/" },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "stop",
        } as unknown as MessageV2.Assistant
        const raw: MessageV2.WithParts[] = [
          {
            info: historyUser,
            parts: [
              {
                id: PartID.make("part_history_user"),
                sessionID: input.sessionID,
                messageID: historyUser.id,
                type: "text",
                text: "hello",
              },
            ] as MessageV2.Part[],
          },
          {
            info: assistant,
            parts: [
              {
                id: PartID.make("part_reasoning"),
                sessionID: input.sessionID,
                messageID: assistant.id,
                type: "reasoning",
                text: "thinking from a",
                metadata: { openai: { reasoningId: "reasoning-1" } },
                time: { start: 0, end: 1 },
              },
              {
                id: PartID.make("part_text"),
                sessionID: input.sessionID,
                messageID: assistant.id,
                type: "text",
                text: "answer from a",
                metadata: { openai: { itemId: "item-1" } },
              },
              {
                id: PartID.make("part_tool"),
                sessionID: input.sessionID,
                messageID: assistant.id,
                type: "tool",
                tool: "read",
                callID: "call-1",
                state: {
                  status: "completed",
                  input: {},
                  output: "tool result",
                  title: "Read",
                  metadata: {},
                  time: { start: 0, end: 1 },
                },
              },
            ] as MessageV2.Part[],
          },
          {
            info: input.user,
            parts: [
              {
                id: PartID.make("part_current_user"),
                sessionID: input.sessionID,
                messageID: input.user.id,
                type: "text",
                text: "continue",
              },
            ] as MessageV2.Part[],
          },
        ]
        const messagesA = await MessageV2.toModelMessages(raw, input.model)
        const messagesB = await MessageV2.toModelMessages(raw, modelB)

        seedSpeed("a", "text", 100)
        seedSpeed("b", "text", 200)
        const autoExit = await drain({
          ...input,
          messages: messagesA,
          routingSourceMessages: raw,
          routingMessageSourceModel: { providerID: "routing", modelID: "a" },
        })
        expect(Exit.isSuccess(autoExit)).toBe(true)
        expect(state.sends).toEqual(["a", "b"])
        const failoverBody = state.bodies[1]

        state.handler = () => success()
        state.bodies = []
        state.sends = []
        const directExit = await drain({
          ...input,
          model: modelB,
          user: { ...input.user, model: { providerID: ProviderID.make("routing"), modelID: ModelID.make("b") } },
          messages: messagesB,
          routingDisabled: true,
        })
        expect(Exit.isSuccess(directExit)).toBe(true)
        expect(state.sends).toEqual(["b"])
        expect(state.bodies[0]).toEqual(failoverBody)
      },
      {},
      2,
    )
  })
})
