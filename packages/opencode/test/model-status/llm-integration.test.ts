import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import path from "path"
import { Effect, Stream } from "effect"
import { makeRuntime } from "../../src/effect/run-service"
import { LLM } from "../../src/session/llm"
import { WithInstance } from "../../src/project/with-instance"
import { Provider } from "@/provider/provider"
import { ProviderID, ModelID } from "../../src/provider/schema"
import { AppRuntime } from "../../src/effect/app-runtime"
import { ModelStatus } from "../../src/model-status/manager"
import { ModelKey } from "../../src/model-status/key"
import { SessionID, MessageID } from "../../src/session/schema"
import type { Agent } from "../../src/agent/agent"
import type { MessageV2 } from "../../src/session/message-v2"
import { tmpdir } from "../fixture/fixture"

const PROVIDER = "mock"
const MODEL = "m1"
const KEY = ModelKey.make(PROVIDER, MODEL)

const state = {
  server: null as ReturnType<typeof Bun.serve> | null,
  handler: null as ((request: Request) => Response) | null,
}

const llm = makeRuntime(LLM.Service, LLM.defaultLayer)

function chunk(delta: Record<string, unknown>, finish?: string) {
  return `data: ${JSON.stringify({
    id: "chatcmpl-test",
    object: "chat.completion.chunk",
    choices: [{ delta, ...(finish ? { finish_reason: finish } : {}) }],
  })}\n\n`
}

function sseResponse(body: ReadableStream<Uint8Array>) {
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } })
}

function completedStream() {
  const encoder = new TextEncoder()
  return sseResponse(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(chunk({ role: "assistant" }) + chunk({ content: "Hi" }) + chunk({}, "stop") + "data: [DONE]\n\n"))
        controller.close()
      },
    }),
  )
}

function gatedStream(gate: Promise<void>) {
  const encoder = new TextEncoder()
  return sseResponse(
    new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode(chunk({ role: "assistant" })))
        await gate
        controller.enqueue(encoder.encode(chunk({ content: "Hi" }) + chunk({}, "stop") + "data: [DONE]\n\n"))
        controller.close()
      },
    }),
  )
}

beforeAll(() => {
  state.server = Bun.serve({
    port: 0,
    fetch(request) {
      if (!state.handler) return new Response("no handler", { status: 500 })
      return state.handler(request)
    },
  })
})

afterAll(() => {
  void state.server?.stop()
})

async function withProject(fn: () => Promise<void>) {
  const server = state.server
  if (!server) throw new Error("server not started")
  await using tmp = await tmpdir({
    init: async (dir) => {
      await Bun.write(
        path.join(dir, "opencode.json"),
        JSON.stringify({
          $schema: "https://opencode.ai/config.json",
          formatter: false,
          lsp: false,
          provider: {
            [PROVIDER]: {
              npm: "@ai-sdk/openai-compatible",
              name: "Mock",
              options: { apiKey: "test-key", baseURL: `${server.url.origin}/v1` },
              models: { [MODEL]: { name: "M1" } },
            },
          },
        }),
      )
    },
  })
  await WithInstance.provide({ directory: tmp.path, fn })
}

function input(overrides: Partial<LLM.StreamInput> = {}): LLM.StreamInput {
  const sessionID = SessionID.make("ses_test")
  const agent = {
    name: "test",
    mode: "primary",
    options: {},
    permission: [{ permission: "*", pattern: "*", action: "allow" }],
  } satisfies Agent.Info
  const user = {
    id: MessageID.make("msg_test"),
    sessionID,
    role: "user",
    time: { created: Date.now() },
    agent: agent.name,
    model: { providerID: ProviderID.make(PROVIDER), modelID: ModelID.make(MODEL) },
  } satisfies MessageV2.User
  return {
    user,
    sessionID,
    model: overrides.model as never,
    agent,
    system: ["You are helpful."],
    messages: [{ role: "user", content: "Hello" }],
    tools: {},
    ...overrides,
  }
}

async function resolveModel() {
  return AppRuntime.runPromise(
    Effect.gen(function* () {
      const provider = yield* Provider.Service
      return yield* provider.getModel(ProviderID.make(PROVIDER), ModelID.make(MODEL))
    }),
  )
}

describe("model status integration with the LLM entry point", () => {
  test("an in-flight request never turns the model yellow and a completed request recovers", async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    state.handler = () => gatedStream(gate)

    await withProject(async () => {
      const model = await resolveModel()
      ModelStatus.registerModels([{ providerID: PROVIDER, modelID: MODEL }])
      expect(ModelStatus.get(KEY)?.availability).toBe("unknown")

      const running = llm.runPromise((svc) => svc.stream(input({ model })).pipe(Stream.runDrain))
      await Bun.sleep(150)
      const inflight = ModelStatus.get(KEY)
      expect(inflight?.availability).toBe("unknown")
      expect(inflight?.reasonCode).toBe("STATUS_UNKNOWN")
      expect(inflight?.activeRequests).toBe(1)

      release?.()
      await running
      const done = ModelStatus.get(KEY)
      expect(done?.activeRequests).toBe(0)
      expect(done?.availability).toBe("available")
      expect(done?.reasonCode).toBe("IDLE")
    })
  })

  test("two concurrent requests are counted separately", async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    state.handler = () => gatedStream(gate)

    await withProject(async () => {
      const model = await resolveModel()
      ModelStatus.registerModels([{ providerID: PROVIDER, modelID: MODEL }])
      const first = llm.runPromise((svc) => svc.stream(input({ model })).pipe(Stream.runDrain))
      const second = llm.runPromise((svc) => svc.stream(input({ model })).pipe(Stream.runDrain))
      await Bun.sleep(150)
      expect(ModelStatus.get(KEY)?.activeRequests).toBe(2)
      release?.()
      await Promise.all([first, second])
      expect(ModelStatus.get(KEY)?.activeRequests).toBe(0)
    })
  })

  test("auxiliary requests do not make the model look busy", async () => {
    state.handler = () => completedStream()
    await withProject(async () => {
      const model = await resolveModel()
      ModelStatus.registerModels([{ providerID: PROVIDER, modelID: MODEL }])
      await llm.runPromise((svc) =>
        svc.stream(input({ model, small: true, modelRequestKind: "auxiliary" })).pipe(Stream.runDrain),
      )
      expect(ModelStatus.get(KEY)?.activeRequests).toBe(0)
      expect(ModelStatus.get(KEY)?.availability).not.toBe("busy")
    })
  })

  test("a cancelled request releases the counter without marking the model unavailable", async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    state.handler = () => gatedStream(gate)

    await withProject(async () => {
      const model = await resolveModel()
      ModelStatus.registerModels([{ providerID: PROVIDER, modelID: MODEL }])
      await llm.runPromise((svc) => svc.stream(input({ model })).pipe(Stream.take(1), Stream.runDrain))
      const status = ModelStatus.get(KEY)
      expect(status?.activeRequests).toBe(0)
      expect(status?.availability).not.toBe("unavailable")
      release?.()
    })
  })

  test("an authentication failure marks the model unavailable", async () => {
    state.handler = () => new Response(JSON.stringify({ error: { message: "invalid api key" } }), { status: 401 })

    await withProject(async () => {
      const model = await resolveModel()
      ModelStatus.registerModels([{ providerID: PROVIDER, modelID: MODEL }])
      // the AI SDK surfaces HTTP errors as an `error` event, not a stream failure
      await llm.runPromiseExit((svc) => svc.stream(input({ model })).pipe(Stream.runDrain))
      const status = ModelStatus.get(KEY)
      expect(status?.availability).toBe("unavailable")
      expect(status?.reasonCode).toBe("AUTH_FAILED")
      expect(status?.activeRequests).toBe(0)
    })
  })

  test("a processor-owned request stays queued after an attempt failure", async () => {
    state.handler = () => new Response(JSON.stringify({ error: { message: "invalid api key" } }), { status: 401 })

    await withProject(async () => {
      const model = await resolveModel()
      ModelStatus.registerModels([{ providerID: PROVIDER, modelID: MODEL }])
      await llm.runPromiseExit((svc) =>
        svc
          .stream(input({ model, modelRequest: { requestID: "req_processor", kind: "primary" } }))
          .pipe(Stream.runDrain),
      )
      expect(ModelStatus.tracker().has("req_processor")).toBe(true)
      expect(ModelStatus.tracker().get("req_processor")?.state).toBe("queued")
      ModelStatus.track.end("req_processor", "failed")
    })
  })

  test("an empty 204 response is a failure, not a fast success", async () => {
    state.handler = () => new Response(null, { status: 204 })
    await withProject(async () => {
      const model = await resolveModel()
      ModelStatus.registerModels([{ providerID: PROVIDER, modelID: MODEL }])
      await llm.runPromiseExit((svc) => svc.stream(input({ model })).pipe(Stream.runDrain))
      const status = ModelStatus.get(KEY)
      expect(ModelStatus.health(KEY)?.consecutiveFailures).toBe(1)
      expect(status?.availability).not.toBe("available")
      expect(status?.speed).toBe("unknown")
    })
  })

  test("a temporary rate limit is busy, not unavailable", async () => {
    state.handler = () =>
      new Response(JSON.stringify({ error: { message: "rate limit" } }), {
        status: 429,
        headers: { "retry-after": "30" },
      })

    await withProject(async () => {
      const model = await resolveModel()
      ModelStatus.registerModels([{ providerID: PROVIDER, modelID: MODEL }])
      await llm.runPromiseExit((svc) => svc.stream(input({ model })).pipe(Stream.runDrain))
      const status = ModelStatus.get(KEY)
      expect(status?.availability).toBe("busy")
      expect(status?.reasonCode).toBe("PROVIDER_RATE_LIMITED")
    })
  })
})
