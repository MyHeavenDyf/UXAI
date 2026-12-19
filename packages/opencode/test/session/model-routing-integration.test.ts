import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import path from "node:path"
import { Effect, Exit, Stream } from "effect"
import { tool } from "ai"
import z from "zod"
import { LLM } from "../../src/session/llm"
import { makeRuntime } from "../../src/effect/run-service"
import { AppRuntime } from "../../src/effect/app-runtime"
import { Provider } from "../../src/provider/provider"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { SessionID, MessageID } from "../../src/session/schema"
import { WithInstance } from "../../src/project/with-instance"
import { tmpdir } from "../fixture/fixture"
import { Config } from "../../src/config/config"
import { Auth } from "../../src/auth"
import { ModelRouting } from "../../src/session/model-routing"
import { ModelStatus } from "../../src/model-status/manager"

const runtime = makeRuntime(LLM.Service, LLM.defaultLayer)
const state = {
  server: undefined as ReturnType<typeof Bun.serve> | undefined,
  handler: (_model: string): Response => new Response("unconfigured", { status: 500 }),
  sends: [] as string[],
}
const chunk = (delta: Record<string, unknown>, finish?: string) =>
  `data: ${JSON.stringify({
    id: "test",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta, finish_reason: finish ?? null }],
  })}\n\n`
const sse = (text: string) => new Response(text, { headers: { "content-type": "text/event-stream" } })
const success = () => sse(chunk({ content: "ok" }) + chunk({}, "stop") + "data: [DONE]\n\n")
const failure = (status = 503) =>
  Response.json({ error: { message: "test failure", type: "server_error" } }, { status })

beforeAll(() => {
  state.server = Bun.serve({
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const body = (await request.json()) as { model: string }
      state.sends.push(body.model)
      return state.handler(body.model)
    },
  })
})
afterAll(() => state.server?.stop(true))

async function project(
  fn: (input: LLM.StreamInput) => Promise<void>,
  routing: Config.Info["modelRouting"] = {},
  count = 4,
) {
  state.sends = []
  const ids = Array.from({ length: count }, (_, index) => (index < 4 ? String.fromCharCode(97 + index) : `m-${index}`))
  await using tmp = await tmpdir({
    init: async (dir) => {
      await Bun.write(
        path.join(dir, "opencode.json"),
        JSON.stringify({
          formatter: false,
          lsp: false,
          modelRouting: { idleTimeoutMs: 15000, ...routing },
          provider: {
            routing: {
              npm: "@ai-sdk/openai-compatible",
              name: "Routing test",
              options: { apiKey: "local-test", baseURL: `${state.server!.url.origin}/v1` },
              models: Object.fromEntries(
                ids.map((id) => [
                  id,
                  {
                    name: id,
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 200000, output: 8192 },
                  },
                ]),
              ),
            },
          },
        }),
      )
    },
  })
  await WithInstance.provide({
    directory: tmp.path,
    fn: async () => {
      const model = await AppRuntime.runPromise(
        Effect.gen(function* () {
          return yield* (yield* Provider.Service).getModel(ProviderID.make("routing"), ModelID.make("a"))
        }),
      )
      ModelStatus.registerModels(ids.map((id) => ({ providerID: "routing", modelID: id })))
      ids.forEach((id) => {
        const requestID = `initial-health-${id}`
        ModelStatus.track.begin({ requestID, providerID: "routing", modelID: id, kind: "primary" })
        ModelStatus.track.firstToken(requestID, 100)
        ModelStatus.track.end(requestID, "success")
      })
      const sessionID = SessionID.make("ses_routing")
      await fn({
        model,
        sessionID,
        system: [],
        messages: [{ role: "user", content: "hello" }],
        tools: {},
        agent: { name: "test", mode: "primary", permission: [], options: {} },
        user: {
          id: MessageID.make("msg_routing"),
          sessionID,
          role: "user",
          time: { created: Date.now() },
          agent: "test",
          model: { providerID: ProviderID.make("auto"), modelID: ModelID.make("auto") },
        },
      })
    },
  })
}

const drain = (input: LLM.StreamInput) =>
  runtime.runPromise((svc) => svc.stream(input).pipe(Stream.runCollect, Effect.exit))

describe("Auto through the real Provider SDK and LLM stream", () => {
  test("503 selects another approved model, without SDK retries or auto on the wire", async () => {
    state.handler = (model) => (model === "a" ? failure() : success())
    await project(async (input) => {
      const exit = await drain(input)
      expect(Exit.isSuccess(exit)).toBe(true)
      expect(state.sends).toEqual(["a", "b"])
    })
  }, 30000)
  test("three failures consume the only retry budget", async () => {
    state.handler = () => failure()
    await project(async (input) => {
      expect(Exit.isFailure(await drain(input))).toBe(true)
      expect(state.sends).toEqual(["a", "b", "c"])
    })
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
      expect(state.sends).toEqual(["a", "b", "b"])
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
  })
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
  })
  test("visible healthy models work without candidate configuration and constrain failover", async () => {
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
  test("failover disabled still selects automatically and sends exactly once", async () => {
    state.handler = () => failure()
    await project(
      async (input) => {
        expect(Exit.isFailure(await drain(input))).toBe(true)
        expect(state.sends).toEqual(["a"])
      },
      { failoverEnabled: false },
    )
  })
  test("manual selection keeps the existing error-event contract and never switches", async () => {
    state.handler = () => failure()
    await project(async (input) => {
      const exit = await drain({
        ...input,
        user: { ...input.user, model: { providerID: input.model.providerID, modelID: input.model.id } },
      })
      expect(Exit.isSuccess(exit)).toBe(true)
      expect(state.sends).toEqual(["a"])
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
    })
  }, 25000)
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
              return values.sort((a, b) => a - b)
            }),
          )
          console.info(
            "AUTO_ROUTING_BENCH",
            JSON.stringify({
              candidates: 64,
              health: "available",
              samplesPerModel: 5,
              samples: samples.length,
              warmup: 100,
              p50Ms: samples[500],
              p95Ms: samples[950],
              maxMs: samples[999],
              concurrency: 1,
              sends: state.sends.length,
            }),
          )
          expect(samples[950]).toBeLessThanOrEqual(10)
          expect(state.sends).toHaveLength(0)
        },
        {},
        64,
      )
    },
  )
})
