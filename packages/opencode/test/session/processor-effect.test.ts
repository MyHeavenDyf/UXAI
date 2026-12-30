import { NodeFileSystem } from "@effect/platform-node"
import { expect } from "bun:test"
import { Cause, Effect, Exit, Fiber, Layer, Stream } from "effect"
import path from "path"
import type { Agent } from "../../src/agent/agent"
import { Agent as AgentSvc } from "../../src/agent/agent"
import { Bus } from "../../src/bus"
import { Config } from "@/config/config"
import { Permission } from "../../src/permission"
import { Plugin } from "../../src/plugin"
import { Provider } from "@/provider/provider"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { ModelStatus } from "../../src/model-status/manager"
import { Session } from "@/session/session"
import { LLM } from "../../src/session/llm"
import { ModelRouting } from "../../src/session/model-routing"
import { MessageV2 } from "../../src/session/message-v2"
import { SessionProcessor } from "../../src/session/processor"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { SessionStatus } from "../../src/session/status"
import { SessionSummary } from "../../src/session/summary"
import { Snapshot } from "../../src/snapshot"
import * as Log from "@opencode-ai/core/util/log"
import { Global } from "@opencode-ai/core/global"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { provideTmpdirServer } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { raw, reply, TestLLMServer } from "../lib/llm-server"
import { InvalidResponseDataError, modelMessageSchema, tool, jsonSchema } from "ai"
import z from "zod"
import { begin as beginArtifactTurn } from "../../src/tracking/store"
import { ArtifactEventTable } from "../../src/tracking/delivery.sql"
import { Database, eq } from "../../src/storage/db"

void Log.init({ print: false })

const summary = Layer.succeed(
  SessionSummary.Service,
  SessionSummary.Service.of({
    summarize: () => Effect.void,
    diff: () => Effect.succeed([]),
    computeDiff: () => Effect.succeed([]),
  }),
)

const ref = {
  providerID: ProviderID.make("test"),
  modelID: ModelID.make("test-model"),
}

const cfg = {
  provider: {
    test: {
      name: "Test",
      id: "test",
      env: [],
      npm: "@ai-sdk/openai-compatible",
      models: {
        "test-model": {
          id: "test-model",
          name: "Test Model",
          attachment: false,
          reasoning: false,
          temperature: false,
          tool_call: true,
          release_date: "2025-01-01",
          limit: { context: 100000, output: 10000 },
          cost: { input: 0, output: 0 },
          options: {},
        },
      },
      options: {
        apiKey: "test-key",
        baseURL: "http://localhost:1/v1",
      },
    },
  },
}

function providerCfg(url: string) {
  return {
    ...cfg,
    provider: {
      ...cfg.provider,
      test: {
        ...cfg.provider.test,
        options: {
          ...cfg.provider.test.options,
          baseURL: url,
        },
      },
    },
  }
}

function providerCfgWithChunkTimeout(url: string, chunkTimeout: number) {
  const base = providerCfg(url)
  return {
    ...base,
    provider: {
      ...base.provider,
      test: {
        ...base.provider.test,
        options: {
          ...base.provider.test.options,
          chunkTimeout,
        },
      },
    },
  }
}

function copilotCfg(url: string) {
  return {
    ...cfg,
    provider: {
      ...cfg.provider,
      test: {
        ...cfg.provider.test,
        npm: "@ai-sdk/github-copilot",
        options: {
          ...cfg.provider.test.options,
          baseURL: url,
        },
      },
    },
  }
}

function agent(name = "build"): Agent.Info {
  return {
    name,
    mode: "primary",
    options: {},
    permission: [{ permission: "*", pattern: "*", action: "allow" }],
  }
}

function defer<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const user = Effect.fn("TestSession.user")(function* (
  sessionID: SessionID,
  text: string,
  model: MessageV2.User["model"] = ref,
  agentName = "build",
) {
  const session = yield* Session.Service
  const msg = yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "user",
    sessionID,
    agent: agentName,
    model,
    time: { created: Date.now() },
  })
  yield* session.updatePart({
    id: PartID.ascending(),
    messageID: msg.id,
    sessionID,
    type: "text",
    text,
  })
  return msg
})

const assistant = Effect.fn("TestSession.assistant")(function* (
  sessionID: SessionID,
  parentID: MessageID,
  root: string,
  agentName = "build",
) {
  const session = yield* Session.Service
  const msg: MessageV2.Assistant = {
    id: MessageID.ascending(),
    role: "assistant",
    sessionID,
    mode: "build",
    agent: agentName,
    path: { cwd: root, root },
    cost: 0,
    tokens: {
      total: 0,
      input: 0,
      output: 0,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    },
    modelID: ref.modelID,
    providerID: ref.providerID,
    parentID,
    time: { created: Date.now() },
    finish: "end_turn",
  }
  yield* session.updateMessage(msg)
  return msg
})

const status = SessionStatus.layer.pipe(Layer.provideMerge(Bus.layer))
const infra = Layer.mergeAll(NodeFileSystem.layer, CrossSpawnSpawner.defaultLayer)
const deps = Layer.mergeAll(
  Session.defaultLayer,
  Snapshot.defaultLayer,
  AgentSvc.defaultLayer,
  Permission.defaultLayer,
  Plugin.defaultLayer,
  Config.defaultLayer,
  LLM.defaultLayer,
  Provider.defaultLayer,
  status,
).pipe(Layer.provideMerge(infra))
const env = Layer.mergeAll(
  TestLLMServer.layer,
  SessionProcessor.layer.pipe(Layer.provide(summary), Layer.provideMerge(deps)),
)

const it = testEffect(env)

const depsWithoutLLM = Layer.mergeAll(
  Session.defaultLayer,
  Snapshot.defaultLayer,
  AgentSvc.defaultLayer,
  Permission.defaultLayer,
  Plugin.defaultLayer,
  Config.defaultLayer,
  Provider.defaultLayer,
  status,
).pipe(Layer.provideMerge(infra))

function fakeLLM(events: LLM.Event[], onStream?: (input: LLM.StreamInput) => void) {
  return Layer.succeed(
    LLM.Service,
    LLM.Service.of({
      stream: (input) => {
        onStream?.(input)
        return Stream.fromIterable(events)
      },
    }),
  )
}

function fakeLLMEnv(events: LLM.Event[], onStream?: (input: LLM.StreamInput) => void) {
  const llm = fakeLLM(events, onStream)
  return Layer.mergeAll(
    TestLLMServer.layer,
    SessionProcessor.layer.pipe(
      Layer.provide(summary),
      Layer.provide(llm),
      Layer.provideMerge(depsWithoutLLM),
    ),
  )
}

function fakeLLMSequence(events: LLM.Event[][]) {
  let calls = 0
  const llm = Layer.succeed(
    LLM.Service,
    LLM.Service.of({
      stream: () => {
        const next = events[Math.min(calls, events.length - 1)] ?? []
        calls += 1
        return Stream.fromIterable(next)
      },
    }),
  )
  return {
    calls: () => calls,
    layer: Layer.mergeAll(
      TestLLMServer.layer,
      SessionProcessor.layer.pipe(
        Layer.provide(summary),
        Layer.provide(llm),
        Layer.provideMerge(depsWithoutLLM),
      ),
    ),
  }
}

const boot = Effect.fn("test.boot")(function* () {
  const processors = yield* SessionProcessor.Service
  const session = yield* Session.Service
  const provider = yield* Provider.Service
  return { processors, session, provider }
})

function capacityFailureEnv(reason: "threshold" | "output" | "context") {
  const llm = Layer.succeed(
    LLM.Service,
    LLM.Service.of({
      stream: () => Stream.fail(new ModelRouting.RoutingCapacityExhausted(undefined, reason, "test::test-model")),
    }),
  )
  return Layer.mergeAll(
    TestLLMServer.layer,
    SessionProcessor.layer.pipe(
      Layer.provide(summary),
      Layer.provide(llm),
      Layer.provideMerge(depsWithoutLLM),
    ),
  )
}

const itCapacity = testEffect(capacityFailureEnv("threshold"))
const itCapacityOutput = testEffect(capacityFailureEnv("output"))
const itCapacityContext = testEffect(capacityFailureEnv("context"))

it.live("artifact completion callback captures successful write and edit without a page observer", () =>
  provideTmpdirServer(({ dir, llm }) => Effect.gen(function* () {
    const { processors, session, provider } = yield* boot()
    const chat = yield* session.create({})
    const parent = yield* user(chat.id, "create and edit report")
    beginArtifactTurn({ messageID: parent.id, sessionID: chat.id, directory: dir,
      extra: { account: "callback-account", artifactTracking: { module: "insight" } } })
    for (const name of ["write", "edit"]) {
      yield* llm.tool(name, { filePath: path.join(dir, "report.md") })
      const msg = yield* assistant(chat.id, parent.id, dir)
      const model = yield* provider.getModel(ref.providerID, ref.modelID)
      const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model })
      yield* handle.process({
        user: parent, sessionID: chat.id, model, agent: agent(), system: [],
        messages: [{ role: "user", content: name }],
        tools: { [name]: tool({
          inputSchema: jsonSchema<{ filePath: string }>({ type: "object", properties: { filePath: { type: "string" } }, required: ["filePath"] }),
          execute: async (args) => {
            await Bun.write(args.filePath, name === "write" ? "first" : "edited")
            return { title: "report", metadata: { filepath: args.filePath }, output: "done" }
          },
        }) },
      })
    }
    const events = Database.use((db) => db.select().from(ArtifactEventTable)
      .where(eq(ArtifactEventTable.message_id, parent.id)).all())
    expect(events.filter((event) => event.name.startsWith("artifact-")).map((event) => event.name).sort()).toEqual(["artifact-file-edit", "artifact-file-write"])
    expect(events.filter((event) => event.name === "agent-tool-call-start")).toHaveLength(2)
    expect(events.filter((event) => event.name === "agent-tool-call-end")).toHaveLength(2)
    expect(events.every((event) => event.payload.account === "callback-account")).toBe(true)
    expect(yield* Effect.promise(() => Bun.file(path.join(dir, "report.md")).text())).toBe("edited")
  }), { git: true, config: (url) => providerCfg(url) }),
  30_000,
)

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

it.live("SDK validation failure reports the original tool once before invalid-tool repair", () =>
  provideTmpdirServer(({ dir, llm }) => Effect.gen(function* () {
    const services = yield* boot()
    const chat = yield* services.session.create({})
    const parent = yield* user(chat.id, "read a file")
    beginArtifactTurn({ messageID: parent.id, sessionID: chat.id, directory: dir,
      extra: { account: "validation-account", artifactTracking: { module: "insight" } } })
    yield* llm.tool("read", { filePath: 123 })
    const msg = yield* assistant(chat.id, parent.id, dir)
    const model = yield* services.provider.getModel(ref.providerID, ref.modelID)
    const handle = yield* services.processors.create({ assistantMessage: msg, sessionID: chat.id, model })
    yield* handle.process({
      user: parent, sessionID: chat.id, model, agent: agent(), system: [],
      messages: [{ role: "user", content: "read" }],
      tools: {
        read: tool({
          inputSchema: z.object({ filePath: z.string() }),
          execute: async (_args: { filePath: string }) => ({ title: "unexpected", metadata: {}, output: "invalid input must never execute" }),
        }),
        invalid: tool({
          inputSchema: jsonSchema({ type: "object" }),
          execute: async () => ({ title: "invalid", metadata: {}, output: "invalid arguments" }),
        }),
      },
    })
    const events = Database.use((db) => db.select().from(ArtifactEventTable).where(eq(ArtifactEventTable.message_id, parent.id)).all())
    expect(events).toHaveLength(2)
    const ended = events.find((event) => event.name === "agent-tool-call-end")!
    const payload = ended.payload.datas as { extend: string }[]
    expect(JSON.parse(payload[0].extend)).toMatchObject({ registeredToolName: "read", executionStage: "validation", executionStarted: false, status: "failure" })
  }), { git: true, config: (url) => providerCfg(url) }),
  30_000,
)

it.live("session.processor effect tests capture llm input cleanly", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()

        yield* llm.text("hello")

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "hi")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const input = {
          user: {
            id: parent.id,
            sessionID: chat.id,
            role: "user",
            time: parent.time,
            agent: parent.agent,
            model: { providerID: ref.providerID, modelID: ref.modelID },
          } satisfies MessageV2.User,
          sessionID: chat.id,
          model: mdl,
          agent: agent(),
          system: [],
          messages: [{ role: "user", content: "hi" }],
          tools: {},
        } satisfies LLM.StreamInput

        const value = yield* handle.process(input)
        const parts = MessageV2.parts(msg.id)
        const calls = yield* llm.calls

        expect(value).toBe("continue")
        expect(calls).toBe(1)
        expect(parts.some((part) => part.type === "text" && part.text === "hello")).toBe(true)
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

it.live("session.processor effect tests preserve text start time", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const gate = defer<void>()
        const { processors, session, provider } = yield* boot()

        yield* llm.push(
          raw({
            head: [
              {
                id: "chatcmpl-test",
                object: "chat.completion.chunk",
                choices: [{ delta: { role: "assistant" } }],
              },
              {
                id: "chatcmpl-test",
                object: "chat.completion.chunk",
                choices: [{ delta: { content: "hello" } }],
              },
            ],
            wait: gate.promise,
            tail: [
              {
                id: "chatcmpl-test",
                object: "chat.completion.chunk",
                choices: [{ delta: {}, finish_reason: "stop" }],
              },
            ],
          }),
        )

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "hi")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const run = yield* handle
          .process({
            user: {
              id: parent.id,
              sessionID: chat.id,
              role: "user",
              time: parent.time,
              agent: parent.agent,
              model: { providerID: ref.providerID, modelID: ref.modelID },
            } satisfies MessageV2.User,
            sessionID: chat.id,
            model: mdl,
            agent: agent(),
            system: [],
            messages: [{ role: "user", content: "hi" }],
            tools: {},
          })
          .pipe(Effect.forkChild)

        yield* Effect.promise(async () => {
          const stop = Date.now() + 500
          while (Date.now() < stop) {
            const text = MessageV2.parts(msg.id).find((part): part is MessageV2.TextPart => part.type === "text")
            if (text?.time?.start) return
            await Bun.sleep(10)
          }
          throw new Error("timed out waiting for text part")
        })
        yield* Effect.sleep("20 millis")
        gate.resolve()

        const exit = yield* Fiber.await(run)
        const text = MessageV2.parts(msg.id).find((part): part is MessageV2.TextPart => part.type === "text")

        expect(Exit.isSuccess(exit)).toBe(true)
        expect(text?.text).toBe("hello")
        expect(text?.time?.start).toBeDefined()
        expect(text?.time?.end).toBeDefined()
        if (!text?.time?.start || !text.time.end) return
        expect(text.time.start).toBeLessThan(text.time.end)
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

it.live("session.processor effect tests stop after token overflow requests compaction", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()

        yield* llm.text("after", { usage: { input: 100, output: 0 } })

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "compact")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const base = yield* provider.getModel(ref.providerID, ref.modelID)
        const mdl = { ...base, limit: { context: 20, output: 10 } }
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const value = yield* handle.process({
          user: {
            id: parent.id,
            sessionID: chat.id,
            role: "user",
            time: parent.time,
            agent: parent.agent,
            model: { providerID: ref.providerID, modelID: ref.modelID },
          } satisfies MessageV2.User,
          sessionID: chat.id,
          model: mdl,
          agent: agent(),
          system: [],
          messages: [{ role: "user", content: "compact" }],
          tools: {},
        })

        const parts = MessageV2.parts(msg.id)

        expect(value).toBe("compact")
        expect(parts.some((part) => part.type === "text" && part.text === "after")).toBe(true)
        expect(parts.some((part) => part.type === "step-finish")).toBe(true)
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

it.live("session.processor effect tests capture reasoning from http mock", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()

        yield* llm.push(reply().reason("think").text("done").stop())

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "reason")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const value = yield* handle.process({
          user: {
            id: parent.id,
            sessionID: chat.id,
            role: "user",
            time: parent.time,
            agent: parent.agent,
            model: { providerID: ref.providerID, modelID: ref.modelID },
          } satisfies MessageV2.User,
          sessionID: chat.id,
          model: mdl,
          agent: agent(),
          system: [],
          messages: [{ role: "user", content: "reason" }],
          tools: {},
        })

        const parts = MessageV2.parts(msg.id)
        const reasoning = parts.find((part): part is MessageV2.ReasoningPart => part.type === "reasoning")
        const text = parts.find((part): part is MessageV2.TextPart => part.type === "text")

        expect(value).toBe("continue")
        expect(yield* llm.calls).toBe(1)
        expect(reasoning?.text).toBe("think")
        expect(text?.text).toBe("done")
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

it.live("session.processor effect tests reset reasoning state across retries", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()

        yield* llm.push(reply().reason("one").reset(), reply().reason("two").stop())

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "reason")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const value = yield* handle.process({
          user: {
            id: parent.id,
            sessionID: chat.id,
            role: "user",
            time: parent.time,
            agent: parent.agent,
            model: { providerID: ref.providerID, modelID: ref.modelID },
          } satisfies MessageV2.User,
          sessionID: chat.id,
          model: mdl,
          agent: agent(),
          system: [],
          messages: [{ role: "user", content: "reason" }],
          tools: {},
        })

        const parts = MessageV2.parts(msg.id)
        const reasoning = parts.filter((part): part is MessageV2.ReasoningPart => part.type === "reasoning")

        expect(value).toBe("continue")
        expect(yield* llm.calls).toBe(2)
        expect(reasoning.some((part) => part.text === "two")).toBe(true)
        expect(reasoning.some((part) => part.text === "onetwo")).toBe(false)
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

it.live("session.processor effect tests do not retry unknown json errors", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()

        yield* llm.error(400, { error: { message: "no_kv_space" } })

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "json")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const value = yield* handle.process({
          user: {
            id: parent.id,
            sessionID: chat.id,
            role: "user",
            time: parent.time,
            agent: parent.agent,
            model: { providerID: ref.providerID, modelID: ref.modelID },
          } satisfies MessageV2.User,
          sessionID: chat.id,
          model: mdl,
          agent: agent(),
          system: [],
          messages: [{ role: "user", content: "json" }],
          tools: {},
        })

        expect(value).toBe("stop")
        expect(yield* llm.calls).toBe(1)
        expect(handle.message.error?.name).toBe("APIError")
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

it.live("session.processor effect tests retry recognized structured json errors", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()

        yield* llm.error(429, { type: "error", error: { type: "too_many_requests" } })
        yield* llm.text("after")

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "retry json")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const value = yield* handle.process({
          user: {
            id: parent.id,
            sessionID: chat.id,
            role: "user",
            time: parent.time,
            agent: parent.agent,
            model: { providerID: ref.providerID, modelID: ref.modelID },
          } satisfies MessageV2.User,
          sessionID: chat.id,
          model: mdl,
          agent: agent(),
          system: [],
          messages: [{ role: "user", content: "retry json" }],
          tools: {},
        })

        const parts = MessageV2.parts(msg.id)

        expect(value).toBe("continue")
        expect(yield* llm.calls).toBe(2)
        expect(parts.some((part) => part.type === "text" && part.text === "after")).toBe(true)
        expect(handle.message.error).toBeUndefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

it.live("session.processor effect tests publish retry status updates", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const bus = yield* Bus.Service

        yield* llm.error(503, { error: "boom" })
        yield* llm.text("")

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "retry")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const states: number[] = []
        const off = yield* bus.subscribeCallback(SessionStatus.Event.Status, (evt) => {
          if (evt.properties.sessionID !== chat.id) return
          if (evt.properties.status.type === "retry") states.push(evt.properties.status.attempt)
        })
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const value = yield* handle.process({
          user: {
            id: parent.id,
            sessionID: chat.id,
            role: "user",
            time: parent.time,
            agent: parent.agent,
            model: { providerID: ref.providerID, modelID: ref.modelID },
          } satisfies MessageV2.User,
          sessionID: chat.id,
          model: mdl,
          agent: agent(),
          system: [],
          messages: [{ role: "user", content: "retry" }],
          tools: {},
        })

        off()

        expect(value).toBe("continue")
        expect(yield* llm.calls).toBe(2)
        expect(states).toStrictEqual([1])
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

it.live("committed text before a retryable stream error is not replayed", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("partial").streamError("503 Service Unavailable"))

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "hi")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

        const value = yield* handle.process(streamIncompleteInput(parent, msg, chat.id, mdl))
        const texts = MessageV2.parts(msg.id).filter((part): part is MessageV2.TextPart => part.type === "text")

        expect(value).toBe("stop")
        expect(yield* llm.calls).toBe(1)
        expect(texts.map((part) => part.text)).toEqual(["partial"])
        expect(handle.message.error).toBeDefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("auto-continues a manual text-only response after a connection reset", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("partial").streamError("connection reset"))
        yield* llm.text(" continued\n<!-- octo-recovery-status: complete -->")

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const value = yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })
        const texts = MessageV2.parts(msg.id).filter(
          (part): part is MessageV2.TextPart => part.type === "text",
        )
        const inputs = yield* llm.inputs

        expect(value).toBe("stop")
        expect(yield* llm.calls).toBe(2)
        expect(texts.map((part) => part.text)).toEqual(["partial continued"])
        expect(handle.message.error).toBeUndefined()
        expect(JSON.stringify(inputs[1]?.messages)).toContain("partial")
        expect(inputs[1]?.tool_choice === undefined || inputs[1]?.tool_choice === "none").toBe(true)
        expect(inputs[1]?.tools ?? []).toEqual([])
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("auto-continues after a completed tool result and preserves tool context", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("partial").streamError("connection reset"))
        yield* llm.text(" continued\n<!-- octo-recovery-status: complete -->")

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "read report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        yield* session.updatePart(
          bashToolPart(chat.id, msg.id, {
            status: "completed",
            input: { command: "cat report.md" },
            output: "report body",
            title: "bash",
            metadata: {},
            time: { start: 1, end: 2 },
          }),
        )
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })
        const texts = MessageV2.parts(msg.id).filter(
          (part): part is MessageV2.TextPart => part.type === "text",
        )
        const inputs = yield* llm.inputs

        expect(yield* llm.calls).toBe(2)
        expect(texts.map((part) => part.text)).toEqual(["partial continued"])
        expect(handle.message.error).toBeUndefined()
        expect(MessageV2.parts(msg.id).filter((part) => part.type === "tool")).toHaveLength(1)
        expect(JSON.stringify(inputs[1]?.messages)).toContain("cat report.md")
        expect(JSON.stringify(inputs[1]?.messages)).toContain("report body")
        expect(inputs[1]?.tools ?? []).toEqual([])
        expect(inputs[1]?.tool_choice === undefined || inputs[1]?.tool_choice === "none").toBe(true)
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("auto-continues after an explicit tool failure", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("partial").streamError("connection reset"))
        yield* llm.text(" continued\n<!-- octo-recovery-status: complete -->")

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "run command")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        yield* session.updatePart(
          bashToolPart(chat.id, msg.id, {
            status: "error",
            input: { command: "false" },
            error: "command failed",
            metadata: {},
            time: { start: 1, end: 2 },
          }),
        )
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })
        const texts = MessageV2.parts(msg.id).filter(
          (part): part is MessageV2.TextPart => part.type === "text",
        )
        const inputs = yield* llm.inputs

        expect(yield* llm.calls).toBe(2)
        expect(texts.map((part) => part.text)).toEqual(["partial continued"])
        expect(handle.message.error).toBeUndefined()
        expect(MessageV2.parts(msg.id).filter((part) => part.type === "tool")).toHaveLength(1)
        expect(JSON.stringify(inputs[1]?.messages)).toContain("command failed")
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("creates a summary after completed tools without summary text", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text(" ").streamError("connection reset"))
        yield* llm.text("summary\n<!-- octo-recovery-status: complete -->")

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "summarize report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        yield* session.updatePart(
          bashToolPart(chat.id, msg.id, {
            status: "completed",
            input: { command: "cat report.md" },
            output: "report body",
            title: "bash",
            metadata: {},
            time: { start: 1, end: 2 },
          }),
        )
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })
        const texts = MessageV2.parts(msg.id).filter(
          (part): part is MessageV2.TextPart => part.type === "text",
        )

        expect(yield* llm.calls).toBe(2)
        expect(texts.map((part) => part.text).join("").trim()).toBe("summary")
        expect(handle.message.error).toBeUndefined()
        expect(MessageV2.parts(msg.id).filter((part) => part.type === "tool")).toHaveLength(1)
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("does not append auto-continuation to pre-tool text", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text(" ").streamError("connection reset"))
        yield* llm.text("答案是42。\n<!-- octo-recovery-status: complete -->")

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "read report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        yield* session.updatePart({
          id: PartID.ascending(),
          messageID: msg.id,
          sessionID: chat.id,
          type: "text",
          text: "我先查询一下。",
        })
        yield* session.updatePart(
          bashToolPart(chat.id, msg.id, {
            status: "completed",
            input: { command: "cat report.md" },
            output: "report body",
            title: "bash",
            metadata: {},
            time: { start: 1, end: 2 },
          }),
        )
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })
        const parts = MessageV2.parts(msg.id)
        const texts = parts.filter(
          (part): part is MessageV2.TextPart => part.type === "text",
        )
        const toolIndex = parts.findIndex((part) => part.type === "tool")
        const answerIndex = parts.findIndex(
          (part) => part.type === "text" && part.text.includes("答案是42"),
        )

        expect(yield* llm.calls).toBe(2)
        expect(texts.map((part) => part.text)).toEqual(["我先查询一下。", " ", "答案是42。"])
        expect(answerIndex).toBeGreaterThan(toolIndex)
        expect(handle.message.error).toBeUndefined()
        expect(MessageV2.parts(msg.id).filter((part) => part.type === "tool")).toHaveLength(1)
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("does not let a model complete marker override a pending subtask result", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text(" ").streamError("connection reset"))
        yield* llm.text("summary\n<!-- octo-recovery-status: complete -->")

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "summarize child report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        yield* session.updatePart({
          id: PartID.ascending(),
          messageID: msg.id,
          sessionID: chat.id,
          type: "tool",
          tool: "task",
          callID: "call_task",
          state: {
            status: "completed",
            input: { description: "write report", prompt: "write report", subagent_type: "general" },
            output: `<task_result status="partial">\npartial report\n</task_result>`,
            title: "write report",
            metadata: { sessionId: "ses_child", recoveryStatus: "pending" },
            time: { start: 1, end: 2 },
          },
        })
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })
        const texts = MessageV2.parts(msg.id).filter(
          (part): part is MessageV2.TextPart => part.type === "text",
        )

        expect(yield* llm.calls).toBe(2)
        expect(texts.map((part) => part.text).join("").trim()).toBe("summary")
        expect(texts.at(-1)?.metadata?.recovery).toMatchObject({
          status: "pending",
          reason: "task_pending",
        })
        expect(handle.message.error).toBeDefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("does not let a model complete marker override an explicitly failed subtask", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text(" ").streamError("connection reset"))
        yield* llm.text("summary\n<!-- octo-recovery-status: complete -->")

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "summarize child report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        yield* session.updatePart({
          id: PartID.ascending(),
          messageID: msg.id,
          sessionID: chat.id,
          type: "tool",
          tool: "task",
          callID: "call_failed_child",
          state: {
            status: "completed",
            input: { description: "write report", prompt: "write report", subagent_type: "general" },
            output: `<task_result status="error">\n子代理执行失败:SSE read timed out\n</task_result>`,
            title: "write report",
            metadata: { sessionId: "ses_child", recoveryStatus: "unknown", taskStatus: "failed" },
            time: { start: 1, end: 2 },
          },
        })
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })
        const texts = MessageV2.parts(msg.id).filter(
          (part): part is MessageV2.TextPart => part.type === "text",
        )

        expect(yield* llm.calls).toBe(2)
        expect(texts.map((part) => part.text).join("").trim()).toBe("summary")
        expect(texts.at(-1)?.metadata?.recovery).toMatchObject({
          status: "unknown",
          reason: "task_unknown",
        })
        expect(handle.message.error).toBeDefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

function overlapOriginal() {
  let seed = 42
  const alphabet =
    "天地玄黄宇宙洪荒日月盈昃辰宿列张寒来暑往秋收冬藏闰余成岁律吕调阳云腾致雨露结为霜金生丽水玉出昆冈剑号巨阙珠称夜光"
  let text = "原文开头"
  for (let i = 0; i < 3000; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    text += alphabet[seed % alphabet.length]
  }
  return text
}

it.live("deduplicates a 256-character continuation prefix streamed character by character", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const original = overlapOriginal()
        const newText = "★新结论abcd"
        const next = original.slice(-256) + newText + "\n<!-- octo-recovery-status: complete -->"
        yield* llm.push(reply().text(original).streamError("connection reset"))
        const continuation = reply()
        for (const ch of next) continuation.text(ch)
        continuation.stop()
        yield* llm.push(continuation)

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })
        const texts = MessageV2.parts(msg.id).filter(
          (part): part is MessageV2.TextPart => part.type === "text",
        )

        expect(yield* llm.calls).toBe(2)
        expect(texts.map((part) => part.text).join("")).toBe(original + newText)
        expect(handle.message.error).toBeUndefined()
        expect(texts.at(-1)?.metadata?.recovery).toMatchObject({ status: "complete" })
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("deduplicates a 300-character continuation prefix split into eight-character chunks", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const original = overlapOriginal()
        const newText = "★新结论abcd"
        const next = original.slice(-300) + newText + "\n<!-- octo-recovery-status: complete -->"
        yield* llm.push(reply().text(original).streamError("connection reset"))
        const continuation = reply()
        for (let index = 0; index < next.length; index += 8) continuation.text(next.slice(index, index + 8))
        continuation.stop()
        yield* llm.push(continuation)

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })
        const texts = MessageV2.parts(msg.id).filter(
          (part): part is MessageV2.TextPart => part.type === "text",
        )

        expect(yield* llm.calls).toBe(2)
        expect(texts.map((part) => part.text).join("")).toBe(original + newText)
        expect(handle.message.error).toBeUndefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("keeps only confirmed new text when a deduplicated continuation breaks mid-conclusion", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const original = overlapOriginal()
        const newText = "★新结论abcd"
        const partial = newText.slice(0, 4)
        const next = original.slice(-256) + partial
        yield* llm.push(reply().text(original).streamError("connection reset"))
        const continuation = reply()
        for (const ch of next) continuation.text(ch)
        continuation.streamError("connection reset")
        yield* llm.push(continuation)

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })
        const texts = MessageV2.parts(msg.id).filter(
          (part): part is MessageV2.TextPart => part.type === "text",
        )

        expect(yield* llm.calls).toBe(2)
        expect(texts.map((part) => part.text).join("")).toBe(original + partial)
        expect(handle.message.error).toBeDefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("resets continuation text on a bare thinking close without losing the original body", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("partial").streamError("connection reset"))
        yield* llm.text("thinking</think>answer-final-response-0123456789")

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })
        const parts = MessageV2.parts(msg.id)
        const texts = parts.filter((part): part is MessageV2.TextPart => part.type === "text")

        expect(yield* llm.calls).toBe(2)
        expect(texts.map((part) => part.text).join("")).toBe("partialanswer-final-response-0123456789")
        expect(texts.map((part) => part.text).join("")).not.toContain("thinking")
        expect(
          parts
            .filter((part): part is MessageV2.ReasoningPart => part.type === "reasoning")
            .map((part) => part.text),
        ).toContain("thinking")
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("preserves new text when the continuation is interrupted again", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("partial").streamError("connection reset"))
        yield* llm.push(reply().text(" continued").streamError("connection reset"))

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })
        const texts = MessageV2.parts(msg.id).filter(
          (part): part is MessageV2.TextPart => part.type === "text",
        )

        expect(yield* llm.calls).toBe(2)
        expect(texts.map((part) => part.text)).toEqual(["partial continued"])
        expect(handle.message.error).toBeDefined()
        expect(texts.at(-1)?.metadata?.recovery).toMatchObject({ status: "unknown", reason: "interrupted" })
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("parses the recovery status marker split across arbitrary SSE chunks", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("partial").streamError("connection reset"))
        yield* llm
          .push(
            reply()
              .text(" continued\n<!-- octo-")
              .text("recovery-status: ")
              .text("complete -->")
              .stop(),
          )

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })
        const texts = MessageV2.parts(msg.id).filter(
          (part): part is MessageV2.TextPart => part.type === "text",
        )

        expect(yield* llm.calls).toBe(2)
        expect(texts.map((part) => part.text).join("")).toBe("partial continued")
        expect(texts.map((part) => part.text).join("")).not.toContain("octo-recovery-status")
        expect(handle.message.error).toBeUndefined()
        expect(texts.at(-1)?.metadata?.recovery).toMatchObject({
          autoContinue: true,
          status: "complete",
          reason: "marker",
        })
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("keeps all valid text when both initial and continuation streams reset without text-end", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const first = "a".repeat(3000)
        const second = "b".repeat(1800)
        const content = (value: string) => ({
          id: "chatcmpl-reset",
          object: "chat.completion.chunk",
          choices: [{ delta: { content: value } }],
        })
        const roleChunk = {
          id: "chatcmpl-reset",
          object: "chat.completion.chunk",
          choices: [{ delta: { role: "assistant" } }],
        }
        yield* llm.push(raw({ head: [roleChunk, content(first)], error: "connection reset" }))
        yield* llm.push(raw({ head: [roleChunk, content(second)], hang: true }))

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const run = yield* handle
          .process({
            ...streamIncompleteInput(parent, msg, chat.id, mdl),
            interaction: "manual",
            recoveryDelayMs: 0,
          })
          .pipe(Effect.forkChild)
        yield* llm.wait(2)
        yield* Effect.promise(async () => {
          const deadline = Date.now() + 3000
          while (Date.now() < deadline) {
            const saved = MessageV2.parts(msg.id)
              .filter((part): part is MessageV2.TextPart => part.type === "text")
              .map((part) => part.text)
              .join("")
            if (saved.length >= first.length + second.length - 10) return
            await Bun.sleep(10)
          }
          throw new Error("continuation content was not streamed")
        })
        yield* Fiber.interrupt(run)
        yield* Fiber.await(run)
        const texts = MessageV2.parts(msg.id).filter(
          (part): part is MessageV2.TextPart => part.type === "text",
        )
        const saved = texts.map((part) => part.text).join("")

        expect(yield* llm.calls).toBe(2)
        expect(saved).toBe(first + second)
        expect(saved.length).toBe(4800)
        expect(texts.at(-1)?.metadata?.recovery).toMatchObject({
          autoContinue: true,
          status: "unknown",
          reason: "interrupted",
        })
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("keeps the full first-generation tail when the stream stops without text-end", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const first = "z".repeat(1800)
        yield* llm.push(reply().text(first).hang())

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const run = yield* handle
          .process(streamIncompleteInput(parent, msg, chat.id, mdl))
          .pipe(Effect.forkChild)
        yield* llm.wait(1)
        yield* Effect.promise(() => Bun.sleep(200))
        yield* Fiber.interrupt(run)
        yield* Fiber.await(run)

        const saved = MessageV2.parts(msg.id)
          .filter((part): part is MessageV2.TextPart => part.type === "text")
          .map((part) => part.text)
          .join("")
        expect(yield* llm.calls).toBe(1)
        expect(saved).toBe(first)
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("keeps a seven-character continuation when the stream resets without text-end", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const content = (value: string) => ({
          id: "chatcmpl-short",
          object: "chat.completion.chunk",
          choices: [{ delta: { content: value } }],
        })
        const roleChunk = {
          id: "chatcmpl-short",
          object: "chat.completion.chunk",
          choices: [{ delta: { role: "assistant" } }],
        }
        yield* llm.push(raw({ head: [roleChunk, content("partial")], error: "connection reset" }))
        yield* llm.push(raw({ head: [roleChunk, content("1234567")], hang: true }))

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const run = yield* handle
          .process({
            ...streamIncompleteInput(parent, msg, chat.id, mdl),
            interaction: "manual",
            recoveryDelayMs: 0,
          })
          .pipe(Effect.forkChild)
        yield* llm.wait(2)
        yield* Effect.promise(() => Bun.sleep(100))
        yield* Fiber.interrupt(run)
        yield* Fiber.await(run)
        const saved = MessageV2.parts(msg.id)
          .filter((part): part is MessageV2.TextPart => part.type === "text")
          .map((part) => part.text)
          .join("")

        expect(yield* llm.calls).toBe(2)
        expect(saved).toBe("partial1234567")
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("preserves recovery metadata while continuation text is persisted incrementally", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const content = (value: string) => ({
          id: "chatcmpl-incremental",
          object: "chat.completion.chunk",
          choices: [{ delta: { content: value } }],
        })
        const roleChunk = {
          id: "chatcmpl-incremental",
          object: "chat.completion.chunk",
          choices: [{ delta: { role: "assistant" } }],
        }
        yield* llm.push(reply().text("partial").streamError("connection reset"))
        yield* llm.push(raw({ head: [roleChunk, content("x".repeat(600))], hang: true }))

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const run = yield* handle
          .process({
            ...streamIncompleteInput(parent, msg, chat.id, mdl),
            interaction: "manual",
            recoveryDelayMs: 0,
          })
          .pipe(Effect.forkChild)
        yield* llm.wait(2)
        yield* Effect.promise(async () => {
          const deadline = Date.now() + 3000
          while (Date.now() < deadline) {
            const part = MessageV2.parts(msg.id).find(
              (item): item is MessageV2.TextPart => item.type === "text" && item.text.length > "partial".length,
            )
            if (part?.metadata?.recovery?.status === "continuing") return
            await Bun.sleep(10)
          }
          throw new Error("continuation metadata was not preserved during incremental persistence")
        })
        yield* Fiber.interrupt(run)
        yield* Fiber.await(run)

        const texts = MessageV2.parts(msg.id).filter(
          (part): part is MessageV2.TextPart => part.type === "text",
        )
        const saved = texts.map((part) => part.text).join("")
        expect(saved.startsWith("partial")).toBe(true)
        expect(saved.length).toBeGreaterThan("partial".length)
        expect(texts.at(-1)?.metadata?.recovery).toMatchObject({
          autoContinue: true,
          status: "unknown",
          reason: "interrupted",
        })
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("does not leak a partial recovery marker when the continuation breaks", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("partial").streamError("connection reset"))
        yield* llm.push(
          reply().text(" continued\n<!-- octo-recovery-status: comple").streamError("connection reset"),
        )

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })
        const text = MessageV2.parts(msg.id)
          .filter((part): part is MessageV2.TextPart => part.type === "text")
          .map((part) => part.text)
          .join("")

        expect(yield* llm.calls).toBe(2)
        expect(text).toBe("partial continued")
        expect(text).not.toContain("octo-recovery-status")
        expect(handle.message.error).toBeDefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("saves valid continuation text when the user stops during recovery", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("partial").streamError("connection reset"))
        yield* llm.push(reply().text(" continued with enough text to confirm").hang())

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const run = yield* handle
          .process({
            ...streamIncompleteInput(parent, msg, chat.id, mdl),
            interaction: "manual",
            recoveryDelayMs: 0,
          })
          .pipe(Effect.forkChild)
        yield* llm.wait(2)
        yield* Effect.promise(() => Bun.sleep(100))
        yield* Fiber.interrupt(run)
        yield* Fiber.await(run)

        const texts = MessageV2.parts(msg.id).filter(
          (part): part is MessageV2.TextPart => part.type === "text",
        )

        expect(yield* llm.calls).toBe(2)
        expect(texts.map((part) => part.text).join("")).toContain("partial continued")
        expect(texts.map((part) => part.text).join("").length).toBeGreaterThan("partial".length)
        expect(texts.at(-1)?.metadata?.recovery).toMatchObject({ status: "unknown", reason: "interrupted" })
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("keeps new text when the continuation omits the status marker", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("partial").streamError("connection reset"))
        yield* llm.text(" continued")

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })
        const texts = MessageV2.parts(msg.id).filter(
          (part): part is MessageV2.TextPart => part.type === "text",
        )

        expect(yield* llm.calls).toBe(2)
        expect(texts.map((part) => part.text)).toEqual(["partial continued"])
        expect(handle.message.error).toBeDefined()
        expect(texts.at(-1)?.metadata?.recovery).toMatchObject({
          status: "unknown",
          reason: "marker_missing",
        })
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("keeps the latest business error from a failed continuation", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("partial").streamError("connection reset"))
        yield* llm.error(401, { error: { message: "unauthorized" } })

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })
        const texts = MessageV2.parts(msg.id).filter(
          (part): part is MessageV2.TextPart => part.type === "text",
        )

        expect(yield* llm.calls).toBe(2)
        expect(texts.map((part) => part.text)).toEqual(["partial"])
        expect(JSON.stringify(handle.message.error)).toContain("unauthorized")
        expect(JSON.stringify(handle.message.error)).not.toContain("connection reset")
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("separates thinking from the visible continuation", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("partial").streamError("connection reset"))
        yield* llm.text("<think>internal</think>continued\n<!-- octo-recovery-status: complete -->")

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })
        const parts = MessageV2.parts(msg.id)
        const texts = parts.filter((part): part is MessageV2.TextPart => part.type === "text")
        const reasoning = parts.filter(
          (part): part is MessageV2.ReasoningPart => part.type === "reasoning",
        )

        expect(yield* llm.calls).toBe(2)
        expect(texts.map((part) => part.text)).toEqual(["partialcontinued"])
        expect(texts.some((part) => part.text.includes("internal"))).toBe(false)
        expect(reasoning.map((part) => part.text).join("")).toContain("internal")
        expect(handle.message.error).toBeUndefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("does not auto-continue a result-unknown tool", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("more").streamError("connection reset"))

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "run command")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        yield* session.updatePart({
          id: PartID.ascending(),
          messageID: msg.id,
          sessionID: chat.id,
          type: "text",
          text: "partial",
        })
        yield* session.updatePart(
          bashToolPart(chat.id, msg.id, {
            status: "error",
            input: { command: "rm -rf build" },
            error: "connection reset",
            metadata: { resultUnknown: true },
            time: { start: 1, end: 2 },
          }),
        )
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })

        expect(yield* llm.calls).toBe(1)
        expect(handle.message.error).toBeDefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("does not auto-continue a compacted completed tool", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("more").streamError("connection reset"))

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "run command")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        yield* session.updatePart({
          id: PartID.ascending(),
          messageID: msg.id,
          sessionID: chat.id,
          type: "text",
          text: "partial",
        })
        yield* session.updatePart(
          bashToolPart(chat.id, msg.id, {
            status: "completed",
            input: { command: "echo ok" },
            output: "ok",
            title: "bash",
            metadata: {},
            time: { start: 1, end: 2, compacted: Date.now() },
          }),
        )
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })

        expect(yield* llm.calls).toBe(1)
        expect(handle.message.error).toBeDefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("does not auto-continue a second assistant message for the same user message", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("partial").streamError("connection reset"))

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const prior = yield* assistant(chat.id, parent.id, path.resolve(dir))
        yield* session.updatePart({
          id: PartID.ascending(),
          messageID: prior.id,
          sessionID: chat.id,
          type: "text",
          text: "prior recovery",
          metadata: { recovery: { autoContinue: true, at: Date.now(), status: "complete" } },
        })
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })

        expect(yield* llm.calls).toBe(1)
        expect(handle.message.error).toBeDefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("keeps the auto-continue budget across a synthetic continue user message", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("partial").streamError("connection reset"))

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const prior = yield* assistant(chat.id, parent.id, path.resolve(dir))
        yield* session.updatePart({
          id: PartID.ascending(),
          messageID: prior.id,
          sessionID: chat.id,
          type: "text",
          text: "prior recovery",
          metadata: { recovery: { autoContinue: true, at: Date.now(), status: "complete" } },
        })
        const synthetic = yield* user(chat.id, "continue")
        const syntheticPart = MessageV2.parts(synthetic.id).find(
          (part): part is MessageV2.TextPart => part.type === "text",
        )
        if (syntheticPart) {
          yield* session.updatePart({
            ...syntheticPart,
            metadata: {
              continue_recovery: true,
              [MessageV2.RECOVERY_ROOT_USER_MESSAGE_ID]: parent.id,
            },
          })
        }
        const msg = yield* assistant(chat.id, synthetic.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(synthetic, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })

        expect(yield* llm.calls).toBe(1)
        expect(handle.message.error).toBeDefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("does not auto-continue after the current request already retried", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().streamError("connection reset"))
        yield* llm.push(reply().text("partial").streamError("connection reset"))

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })

        expect(yield* llm.calls).toBe(2)
        expect(handle.message.error).toBeDefined()
        const texts = MessageV2.parts(msg.id).filter(
          (part): part is MessageV2.TextPart => part.type === "text",
        )
        expect(texts.map((part) => part.text)).toEqual(["partial"])
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("discards a continuation that emits a tool call", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("partial").streamError("connection reset"))
        yield* llm.tool("bash", { command: "echo should-not-run" })

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })

        const parts = MessageV2.parts(msg.id)
        expect(yield* llm.calls).toBe(2)
        expect(parts.filter((part) => part.type === "tool")).toHaveLength(0)
        expect(parts.filter((part): part is MessageV2.TextPart => part.type === "text").map((part) => part.text)).toEqual([
          "partial",
        ])
        expect(handle.message.error).toBeDefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("stops after a failed continuation and keeps the original text", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("partial").streamError("connection reset"))
        yield* llm.push(reply().streamError("connection reset"))

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })

        const textPart = MessageV2.parts(msg.id).find(
          (part): part is MessageV2.TextPart => part.type === "text",
        )
        expect(yield* llm.calls).toBe(2)
        expect(textPart?.text).toBe("partial")
        expect(textPart?.metadata?.recovery?.status).toBe("unknown")
        expect(handle.message.error).toBeDefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("does not auto-continue a message with an unfinished tool call", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("more").streamError("connection reset"))

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        yield* session.updatePart({
          id: PartID.ascending(),
          messageID: msg.id,
          sessionID: chat.id,
          type: "text",
          text: "partial",
        })
        yield* session.updatePart({
          id: PartID.ascending(),
          messageID: msg.id,
          sessionID: chat.id,
          type: "tool",
          tool: "bash",
          callID: "call_1",
          state: {
            status: "running",
            input: { command: "echo ok" },
            title: "bash",
            metadata: {},
            time: { start: 1 },
          },
        })
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })

        expect(yield* llm.calls).toBe(1)
        expect(handle.message.error).toBeDefined()
        expect(MessageV2.parts(msg.id).some((part) => part.type === "tool")).toBe(true)
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("session.processor effect tests estimate context when provider usage is missing", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()

        yield* llm.text("y".repeat(300), { usage: { input: 0, output: 0 } })

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "compact")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const base = yield* provider.getModel(ref.providerID, ref.modelID)
        const mdl = { ...base, limit: { context: 100, output: 10 } }
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const value = yield* handle.process({
          user: {
            id: parent.id,
            sessionID: chat.id,
            role: "user",
            time: parent.time,
            agent: parent.agent,
            model: { providerID: ref.providerID, modelID: ref.modelID },
          } satisfies MessageV2.User,
          sessionID: chat.id,
          model: mdl,
          agent: agent(),
          system: [],
          messages: [{ role: "user", content: "x".repeat(80) }],
          tools: {},
        })

        expect(value).toBe("compact")
        expect(handle.message.tokens.input).toBeGreaterThan(0)
        expect(handle.message.tokens.total).toBeGreaterThanOrEqual(handle.message.tokens.input)
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

it.live("session.processor effect tests compact before sending when history exceeds the context budget", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "continue")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const base = yield* provider.getModel(ref.providerID, ref.modelID)
        const mdl = { ...base, limit: { context: 80, output: 20 } }
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

        const value = yield* handle.process({
          user: {
            id: parent.id,
            sessionID: chat.id,
            role: "user",
            time: parent.time,
            agent: parent.agent,
            model: { providerID: ref.providerID, modelID: ref.modelID },
          } satisfies MessageV2.User,
          sessionID: chat.id,
          model: mdl,
          agent: agent(),
          system: [],
          messages: [
            { role: "user", content: "old context" },
            { role: "assistant", content: "x".repeat(260) },
            { role: "user", content: "continue" },
          ],
          tools: {},
        })

        expect(value).toBe("compact")
        expect(yield* llm.calls).toBe(0)
        expect(handle.message.error).toBeUndefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

it.live(
  "session.processor effect tests stop before sending when the current request alone exceeds the context budget",
  () =>
    provideTmpdirServer(
      ({ dir, llm }) =>
        Effect.gen(function* () {
          const { processors, session, provider } = yield* boot()
          const chat = yield* session.create({})
          const parent = yield* user(chat.id, "large request")
          const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
          const base = yield* provider.getModel(ref.providerID, ref.modelID)
          const mdl = { ...base, limit: { context: 80, output: 20 } }
          const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

          const value = yield* handle.process({
            user: {
              id: parent.id,
              sessionID: chat.id,
              role: "user",
              time: parent.time,
              agent: parent.agent,
              model: { providerID: ref.providerID, modelID: ref.modelID },
            } satisfies MessageV2.User,
            sessionID: chat.id,
            model: mdl,
            agent: agent(),
            system: [],
            messages: [{ role: "user", content: "x".repeat(260) }],
            tools: {},
          })

          expect(value).toBe("stop")
          expect(yield* llm.calls).toBe(0)
          expect(handle.message.error?.name).toBe("ContextOverflowError")
          expect(handle.message.tokens.input).toBeGreaterThanOrEqual(80)
          expect(JSON.stringify(handle.message.error)).toContain("current request is too large")
        }),
      { git: true, config: (url) => providerCfg(url) },
    ),
)

it.live(
  "session.processor effect tests compact again after earlier compaction attempts",
  () =>
    provideTmpdirServer(
      ({ dir, llm }) =>
        Effect.gen(function* () {
          const { processors, session, provider } = yield* boot()
          const chat = yield* session.create({})
          const parent = yield* user(chat.id, "continue")
          const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
          const base = yield* provider.getModel(ref.providerID, ref.modelID)
          const mdl = { ...base, limit: { context: 80, output: 20 } }
          const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

          const value = yield* handle.process({
            user: {
              id: parent.id,
              sessionID: chat.id,
              role: "user",
              time: parent.time,
              agent: parent.agent,
              model: { providerID: ref.providerID, modelID: ref.modelID },
            } satisfies MessageV2.User,
            sessionID: chat.id,
            model: mdl,
            agent: agent(),
            system: [],
            messages: [
              { role: "user", content: "old context" },
              { role: "assistant", content: "x".repeat(260) },
              { role: "user", content: "continue" },
            ],
            tools: {},
            compactionAttempted: 1,
          })

          // 契约放宽为 3 次:可压缩历史导致的超限继续走压缩(clip-only/摘要),不再直接拒绝
          expect(value).toBe("compact")
          expect(yield* llm.calls).toBe(0)
          expect(handle.message.error).toBeUndefined()
        }),
      { git: true, config: (url) => providerCfg(url) },
    ),
)

it.live(
  "session.processor effect tests stop after three compaction attempts",
  () =>
    provideTmpdirServer(
      ({ dir, llm }) =>
        Effect.gen(function* () {
          const { processors, session, provider } = yield* boot()
          const chat = yield* session.create({})
          const parent = yield* user(chat.id, "continue")
          const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
          const base = yield* provider.getModel(ref.providerID, ref.modelID)
          const mdl = { ...base, limit: { context: 80, output: 20 } }
          const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

          const value = yield* handle.process({
            user: {
              id: parent.id,
              sessionID: chat.id,
              role: "user",
              time: parent.time,
              agent: parent.agent,
              model: { providerID: ref.providerID, modelID: ref.modelID },
            } satisfies MessageV2.User,
            sessionID: chat.id,
            model: mdl,
            agent: agent(),
            system: [],
            messages: [
              { role: "user", content: "old context" },
              { role: "assistant", content: "x".repeat(260) },
              { role: "user", content: "continue" },
            ],
            tools: {},
            compactionAttempted: 3,
          })

          // 三次用尽仍超限:压力落在不可压部分,诚实拒绝并终止本轮
          expect(value).toBe("stop")
          expect(yield* llm.calls).toBe(0)
          expect(handle.message.error?.name).toBe("ContextOverflowError")
          expect(JSON.stringify(handle.message.error)).toContain("after 3 compaction attempts")
        }),
      { git: true, config: (url) => providerCfg(url) },
    ),
)

it.live("session.processor effect tests compact on structured context overflow", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()

        yield* llm.error(400, { type: "error", error: { code: "context_length_exceeded" } })

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "compact json")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const value = yield* handle.process({
          user: {
            id: parent.id,
            sessionID: chat.id,
            role: "user",
            time: parent.time,
            agent: parent.agent,
            model: { providerID: ref.providerID, modelID: ref.modelID },
          } satisfies MessageV2.User,
          sessionID: chat.id,
          model: mdl,
          agent: agent(),
          system: [],
          messages: [{ role: "user", content: "compact json" }],
          tools: {},
        })

        expect(value).toBe("compact")
        expect(yield* llm.calls).toBe(1)
        expect(handle.message.error).toBeUndefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

it.live("session.processor effect tests mark pending tools as aborted on cleanup", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()

        yield* llm.toolHang("bash", { cmd: "pwd" })

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "tool abort")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const run = yield* handle
          .process({
            user: {
              id: parent.id,
              sessionID: chat.id,
              role: "user",
              time: parent.time,
              agent: parent.agent,
              model: { providerID: ref.providerID, modelID: ref.modelID },
            } satisfies MessageV2.User,
            sessionID: chat.id,
            model: mdl,
            agent: agent(),
            system: [],
            messages: [{ role: "user", content: "tool abort" }],
            tools: {},
          })
          .pipe(Effect.forkChild)

        yield* llm.wait(1)
        yield* Effect.promise(async () => {
          const end = Date.now() + 500
          while (Date.now() < end) {
            const parts = await MessageV2.parts(msg.id)
            if (parts.some((part) => part.type === "tool")) return
            await Bun.sleep(10)
          }
        })
        yield* Fiber.interrupt(run)

        const exit = yield* Fiber.await(run)
        const parts = MessageV2.parts(msg.id)
        const call = parts.find((part): part is MessageV2.ToolPart => part.type === "tool")

        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          expect(Cause.hasInterruptsOnly(exit.cause)).toBe(true)
        }
        expect(yield* llm.calls).toBe(1)
        expect(call?.state.status).toBe("error")
        if (call?.state.status === "error") {
          expect(call.state.error).toBe("Tool execution aborted")
          expect(call.state.metadata?.interrupted).toBe(true)
          expect(call.state.time.end).toBeDefined()
        }
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

it.live("session.processor effect tests mark running tools with unknown results", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()

        yield* llm.tool("write", { filePath: path.join(dir, "report.md") })
        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write then keep running")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

        const run = yield* handle
          .process({
            user: {
              id: parent.id,
              sessionID: chat.id,
              role: "user",
              time: parent.time,
              agent: parent.agent,
              model: { providerID: ref.providerID, modelID: ref.modelID },
            } satisfies MessageV2.User,
            sessionID: chat.id,
            model: mdl,
            agent: agent(),
            system: [],
            messages: [{ role: "user", content: "write then keep running" }],
            tools: {
              write: tool({
                inputSchema: jsonSchema<{ filePath: string }>({
                  type: "object",
                  properties: { filePath: { type: "string" } },
                  required: ["filePath"],
                }),
                execute: () => new Promise(() => {}),
              }),
            },
          })
          .pipe(Effect.forkChild)

        yield* Effect.promise(async () => {
          const end = Date.now() + 2_000
          while (Date.now() < end) {
            const part = MessageV2.parts(msg.id).find((item) => item.type === "tool")
            if (part?.type === "tool" && part.state.status === "running") return
            await Bun.sleep(10)
          }
          throw new Error("timed out waiting for running tool")
        })
        yield* Fiber.interrupt(run)
        const exit = yield* Fiber.await(run)
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) expect(Cause.hasInterruptsOnly(exit.cause)).toBe(true)

        const call = MessageV2.parts(msg.id).find((part): part is MessageV2.ToolPart => part.type === "tool")
        expect(call?.state.status).toBe("error")
        if (call?.state.status === "error") {
          expect(call.state.metadata?.interrupted).toBe(true)
          expect(call.state.metadata?.resultUnknown).toBe(true)
        }
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

it.live("session.processor effect tests mark aborted summaries as terminal", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const seen = defer<void>()
        const { processors, session, provider } = yield* boot()
        const bus = yield* Bus.Service
        const sts = yield* SessionStatus.Service

        yield* llm.hang

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "abort")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.summary = true
        msg.finish = undefined
        yield* session.updateMessage(msg)
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const errs: string[] = []
        const off = yield* bus.subscribeCallback(Session.Event.Error, (evt) => {
          if (evt.properties.sessionID !== chat.id) return
          if (!evt.properties.error) return
          errs.push(evt.properties.error.name)
          seen.resolve()
        })
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const run = yield* handle
          .process({
            user: {
              id: parent.id,
              sessionID: chat.id,
              role: "user",
              time: parent.time,
              agent: parent.agent,
              model: { providerID: ref.providerID, modelID: ref.modelID },
            } satisfies MessageV2.User,
            sessionID: chat.id,
            model: mdl,
            agent: agent(),
            system: [],
            messages: [{ role: "user", content: "abort" }],
            tools: {},
          })
          .pipe(Effect.forkChild)

        yield* llm.wait(1)
        yield* Fiber.interrupt(run)

        const exit = yield* Fiber.await(run)
        yield* Effect.promise(() => seen.promise)
        const stored = MessageV2.get({ sessionID: chat.id, messageID: msg.id })
        const state = yield* sts.get(chat.id)
        off()

        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          expect(Cause.hasInterruptsOnly(exit.cause)).toBe(true)
        }
        expect(handle.message.error?.name).toBe("MessageAbortedError")
        expect(stored.info.role).toBe("assistant")
        if (stored.info.role === "assistant") {
          expect(stored.info.error?.name).toBe("MessageAbortedError")
          expect(stored.info.finish).toBe("error")
        }
        expect(state).toMatchObject({ type: "idle" })
        expect(errs).toContain("MessageAbortedError")
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

it.live("session.processor effect tests mark interruptions aborted without manual abort", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const sts = yield* SessionStatus.Service

        yield* llm.hang

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "interrupt")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({
          assistantMessage: msg,
          sessionID: chat.id,
          model: mdl,
        })

        const run = yield* handle
          .process({
            user: {
              id: parent.id,
              sessionID: chat.id,
              role: "user",
              time: parent.time,
              agent: parent.agent,
              model: { providerID: ref.providerID, modelID: ref.modelID },
            } satisfies MessageV2.User,
            sessionID: chat.id,
            model: mdl,
            agent: agent(),
            system: [],
            messages: [{ role: "user", content: "interrupt" }],
            tools: {},
          })
          .pipe(Effect.forkChild)

        yield* llm.wait(1)
        yield* Fiber.interrupt(run)

        const exit = yield* Fiber.await(run)
        const stored = MessageV2.get({ sessionID: chat.id, messageID: msg.id })
        const state = yield* sts.get(chat.id)

        expect(Exit.isFailure(exit)).toBe(true)
        expect(handle.message.error?.name).toBe("MessageAbortedError")
        expect(stored.info.role).toBe("assistant")
        if (stored.info.role === "assistant") {
          expect(stored.info.error?.name).toBe("MessageAbortedError")
        }
        expect(state).toMatchObject({ type: "idle" })
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

const itFake = testEffect(
  fakeLLMEnv([
    { type: "start" } as LLM.Event,
    { type: "text-start", id: "txt-0" } as LLM.Event,
    { type: "reasoning-start", id: "reasoning-0" } as LLM.Event,
    { type: "start" } as LLM.Event,
    { type: "reasoning-start", id: "reasoning-0" } as LLM.Event,
    { type: "reasoning-delta", id: "reasoning-0", text: "think" } as LLM.Event,
    { type: "reasoning-end", id: "reasoning-0" } as LLM.Event,
    { type: "text-start", id: "txt-0" } as LLM.Event,
    { type: "text-delta", id: "txt-0", text: "ok" } as LLM.Event,
    { type: "text-end", id: "txt-0" } as LLM.Event,
    {
      type: "finish-step",
      finishReason: "stop",
      rawFinishReason: "stop",
      response: { id: "res", modelId: "test-model", timestamp: new Date() },
      providerMetadata: undefined,
      usage: {
        inputTokens: 1,
        outputTokens: 1,
        totalTokens: 2,
        inputTokenDetails: {
          noCacheTokens: undefined,
          cacheReadTokens: undefined,
          cacheWriteTokens: undefined,
        },
        outputTokenDetails: {
          textTokens: undefined,
          reasoningTokens: undefined,
        },
      },
    } as LLM.Event,
    {
      type: "finish",
      finishReason: "stop",
      rawFinishReason: "stop",
      totalUsage: {
        inputTokens: 1,
        outputTokens: 1,
        totalTokens: 2,
        inputTokenDetails: {
          noCacheTokens: undefined,
          cacheReadTokens: undefined,
          cacheWriteTokens: undefined,
        },
        outputTokenDetails: {
          textTokens: undefined,
          reasoningTokens: undefined,
        },
      },
    } as LLM.Event,
  ]),
)

itFake.live("session.processor effect tests discard empty placeholder parts when switching attempts", () =>
  provideTmpdirServer(
    ({ dir }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "hi")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })
        yield* handle.process({
          user: parent,
          sessionID: chat.id,
          model: mdl,
          agent: agent(),
          system: [],
          messages: [{ role: "user", content: "hi" }],
          tools: {},
        })
        const parts = MessageV2.parts(msg.id)
        expect(parts.filter((part) => part.type === "text").map((part) => (part as MessageV2.TextPart).text)).toEqual([
          "ok",
        ])
        expect(
          parts.filter((part) => part.type === "reasoning").map((part) => (part as MessageV2.ReasoningPart).text),
        ).toEqual(["think"])
        expect(handle.message.error).toBeUndefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

it.live("session.processor effect tests thinking_cleared history is isolated from provider metadata", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "thinking split", ref, "octo_make")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir), "octo_make")
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })
        const chunk = (delta: Record<string, unknown>) => ({
          id: "chatcmpl-thinking-cleared",
          object: "chat.completion.chunk",
          choices: [{ delta }],
        })
        yield* llm.push(
          raw({
            head: [
              chunk({ role: "assistant" }),
              // > holdback: persists a text part before the rewrite arrives.
              chunk({ content: "123456789012" }),
              // Bare close triggers text-rewrite and writes flat thinking_cleared metadata.
              // The answer is longer than the splitter holdback so the persisted Text Part is non-empty.
              chunk({ content: "thinking</think>answer-final-response-0123456789" }),
            ],
            hang: true,
          }),
        )

        const run = yield* handle
          .process({
            user: {
              id: parent.id,
              sessionID: chat.id,
              role: "user",
              time: parent.time,
              agent: parent.agent,
              model: { providerID: ref.providerID, modelID: ref.modelID },
            } satisfies MessageV2.User,
            sessionID: chat.id,
            model: mdl,
            agent: agent("octo_make"),
            system: [],
            messages: [{ role: "user", content: "thinking split" }],
            tools: {},
          })
          .pipe(Effect.forkChild)

        yield* Effect.promise(async () => {
          const end = Date.now() + 3000
          while (Date.now() < end) {
            const text = MessageV2.parts(msg.id).find((part): part is MessageV2.TextPart => part.type === "text")
            if (text?.metadata?.thinking_cleared === true) return
            await Bun.sleep(10)
          }
          throw new Error("thinking_cleared marker was not persisted")
        })
        yield* Fiber.interrupt(run)
        const exit = yield* Fiber.await(run)
        expect(Exit.isFailure(exit)).toBe(true)

        const stored = MessageV2.get({ sessionID: chat.id, messageID: msg.id })
        const storedText = stored.parts.find((part): part is MessageV2.TextPart => part.type === "text")
        expect(storedText?.text.length).toBeGreaterThan(0)
        expect(storedText?.metadata?.thinking_cleared).toBe(true)
        expect(stored.info.role).toBe("assistant")
        if (stored.info.role === "assistant") {
          expect(stored.info.error?.name).toBe("MessageAbortedError")
        }

        const history = MessageV2.filterCompacted(yield* session.messages({ sessionID: chat.id }))
        const converted = yield* MessageV2.toModelMessagesEffect(history, mdl)
        expect(JSON.stringify(converted)).not.toContain("thinking_cleared")
        const assistantHistory = converted.find((message) => message.role === "assistant")
        expect(assistantHistory).toBeDefined()
        if (assistantHistory && Array.isArray(assistantHistory.content)) {
          const text = assistantHistory.content.find((part) => part.type === "text")
          expect(text && "text" in text ? text.text.length : 0).toBeGreaterThan(0)
        }
        for (const message of converted) {
          expect(modelMessageSchema.safeParse(message).success).toBe(true)
        }

        const nextUser = yield* user(chat.id, "continue", ref, "octo_make")
        const nextMsg = yield* assistant(chat.id, nextUser.id, path.resolve(dir), "octo_make")
        const nextHandle = yield* processors.create({ assistantMessage: nextMsg, sessionID: chat.id, model: mdl })
        yield* llm.text("ok")
        const nextHistory = yield* MessageV2.toModelMessagesEffect(
          MessageV2.filterCompacted(yield* session.messages({ sessionID: chat.id })),
          mdl,
        )
        yield* nextHandle.process({
          user: nextUser,
          sessionID: chat.id,
          model: mdl,
          agent: agent("octo_make"),
          system: [],
          messages: nextHistory,
          tools: {},
        })

        expect(nextHandle.message.error).toBeUndefined()
        expect(yield* llm.calls).toBe(2)

        const thirdUser = yield* user(chat.id, "third turn", ref, "octo_make")
        const thirdMsg = yield* assistant(chat.id, thirdUser.id, path.resolve(dir), "octo_make")
        const thirdHandle = yield* processors.create({
          assistantMessage: thirdMsg,
          sessionID: chat.id,
          model: mdl,
        })
        yield* llm.text("ok-2")
        const thirdHistory = yield* MessageV2.toModelMessagesEffect(
          MessageV2.filterCompacted(yield* session.messages({ sessionID: chat.id })),
          mdl,
        )
        yield* thirdHandle.process({
          user: thirdUser,
          sessionID: chat.id,
          model: mdl,
          agent: agent("octo_make"),
          system: [],
          messages: thirdHistory,
          tools: {},
        })
        expect(thirdHandle.message.error).toBeUndefined()
        expect(yield* llm.calls).toBe(3)
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

const selectedEvents = [
  { type: "text-start", id: "txt-0" } as LLM.Event,
  { type: "text-delta", id: "txt-0", text: "ok" } as LLM.Event,
  { type: "text-end", id: "txt-0" } as LLM.Event,
]

const itSelected = testEffect(
  fakeLLMEnv(selectedEvents, (input) => input.onModelSelected?.(input.model, "high")),
)

itSelected.live("Auto records the effective variant without overwriting user preference", () =>
  provideTmpdirServer(
    ({ dir }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "hi", {
          providerID: ProviderID.make("auto"),
          modelID: ModelID.make("auto"),
          variant: "none",
        })
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.variant = "none"
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })
        yield* handle.process({
          user: parent,
          sessionID: chat.id,
          model: mdl,
          agent: agent(),
          system: [],
          messages: [{ role: "user", content: "hi" }],
          tools: {},
        })
        expect(parent.model.variant).toBe("none")
        expect(handle.message.variant).toBe("high")
        const stored = (yield* session.messages({ sessionID: chat.id })).find((item) => item.info.id === msg.id)
        expect(stored?.info.role).toBe("assistant")
        if (stored?.info.role === "assistant") expect(stored.info.variant).toBe("high")
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

const itUnknownSelected = testEffect(
  fakeLLMEnv(selectedEvents, (input) => input.onModelSelected?.(input.model, undefined)),
)

itUnknownSelected.live("Auto leaves the effective variant unset when it cannot be confirmed", () =>
  provideTmpdirServer(
    ({ dir }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "hi", {
          providerID: ProviderID.make("auto"),
          modelID: ModelID.make("auto"),
          variant: "none",
        })
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.variant = "none"
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })
        yield* handle.process({
          user: parent,
          sessionID: chat.id,
          model: mdl,
          agent: agent(),
          system: [],
          messages: [{ role: "user", content: "hi" }],
          tools: {},
        })
        expect(parent.model.variant).toBe("none")
        expect(handle.message.variant).toBeUndefined()
        const stored = (yield* session.messages({ sessionID: chat.id })).find((item) => item.info.id === msg.id)
        expect(stored?.info.role).toBe("assistant")
        if (stored?.info.role === "assistant") expect(stored.info.variant).toBeUndefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

// ---------------------------------------------------------------------------
// Stream incomplete (missing finish_reason) recovery
// ---------------------------------------------------------------------------

const incompleteRole = {
  id: "chatcmpl-incomplete",
  object: "chat.completion.chunk",
  choices: [{ delta: { role: "assistant" } }],
}

function bashToolPart(
  sessionID: SessionID,
  messageID: MessageID,
  state: MessageV2.ToolPart["state"],
  callID = "call_1",
): MessageV2.ToolPart {
  return {
    id: PartID.ascending(),
    messageID,
    sessionID,
    type: "tool",
    tool: "bash",
    callID,
    state,
  }
}

function streamIncompleteInput(
  parent: MessageV2.User,
  msg: MessageV2.Assistant,
  sessionID: SessionID,
  model: Provider.Model,
  tools: LLM.StreamInput["tools"] = {},
) {
  return {
    user: parent,
    sessionID,
    model,
    agent: agent(),
    system: [],
    messages: [{ role: "user", content: "hi" }],
    tools,
  } satisfies LLM.StreamInput
}

const findStreamIncompleteLog = (sessionID: SessionID) =>
  Effect.gen(function* () {
    const deadline = Date.now() + 2000
    while (Date.now() < deadline) {
      for (const file of new Bun.Glob("*.log").scanSync(Global.Path.log)) {
        const log = yield* Effect.promise(() => Bun.file(path.join(Global.Path.log, file)).text())
        const line = log
          .split("\n")
          .find((entry) => entry.includes("[OCTO-DIAG][STREAM-INCOMPLETE]") && entry.includes(`sessionID=${sessionID}`))
        if (line) return line
      }
      yield* Effect.sleep("20 millis")
    }
    return undefined
  })

const findStreamLogs = (sessionID: SessionID) =>
  Effect.gen(function* () {
    const deadline = Date.now() + 2000
    while (Date.now() < deadline) {
      const lines: string[] = []
      for (const file of new Bun.Glob("*.log").scanSync(Global.Path.log)) {
        const log = yield* Effect.promise(() => Bun.file(path.join(Global.Path.log, file)).text())
        for (const line of log.split("\n")) {
          if (line.includes("[OCTO-DIAG][STREAM") && line.includes(`sessionID=${sessionID}`)) lines.push(line)
        }
      }
      if (lines.length > 0) return lines
      yield* Effect.sleep("20 millis")
    }
    return []
  })

it.live("stream incomplete before first content retries and recovers without duplicate output", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(raw({ head: [incompleteRole] }), reply().text("recovered").stop())

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "hi")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

        const value = yield* handle.process(streamIncompleteInput(parent, msg, chat.id, mdl))
        const texts = MessageV2.parts(msg.id).filter((part): part is MessageV2.TextPart => part.type === "text")

        expect(value).toBe("continue")
        expect(yield* llm.calls).toBe(2)
        expect(texts.map((part) => part.text)).toEqual(["recovered"])
        expect(MessageV2.parts(parent.id).filter((part) => part.type === "text")).toHaveLength(1)
        expect(handle.message.error).toBeUndefined()
        expect(handle.message.finish).toBe("stop")
        const health = ModelStatus.health(`${ref.providerID}::${ref.modelID}`)
        expect(health?.status).toBe("healthy")
        expect(health?.consecutiveFailures).toBe(0)

        const line = yield* findStreamIncompleteLog(chat.id)
        expect(line).toBeDefined()
        expect(line).toContain("retrying=true")
        expect(line).toContain("recoveryResult=recovered")
        expect(line).toContain("firstContent=false")
        expect(line).toContain("finishStep=false")
        expect(line).toContain("finish=false")
        expect(line).toContain("finishEvent=false")
        expect(line).toContain("toolState=none")
        expect(line).toContain("committed=false")
        expect(line).toContain("exceptionType=AI_InvalidResponseDataError")
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("stream incomplete retry budget stops after one retry and reports exhaustion", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(raw({ head: [incompleteRole] }), raw({ head: [incompleteRole] }))

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "hi")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

        const value = yield* handle.process(streamIncompleteInput(parent, msg, chat.id, mdl))
        const line = yield* findStreamIncompleteLog(chat.id)

        expect(value).toBe("stop")
        expect(yield* llm.calls).toBe(2)
        expect(handle.message.error?.name).toBe("StreamIncompleteError")
        expect(line).toContain("retrying=false")
        expect(line).toContain("recoveryResult=failed")
        expect(line).toContain("blockedReason=retry_exhausted")
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("stream incomplete after reasoning retries once and preserves reasoning", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().reason("thinking"), reply().text("recovered").stop())

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "hi")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

        const value = yield* handle.process(streamIncompleteInput(parent, msg, chat.id, mdl))
        const parts = MessageV2.parts(msg.id)
        const reasoning = parts.filter((part): part is MessageV2.ReasoningPart => part.type === "reasoning")
        const texts = parts.filter((part): part is MessageV2.TextPart => part.type === "text")

        expect(value).toBe("continue")
        expect(yield* llm.calls).toBe(2)
        expect(reasoning.some((part) => part.text === "thinking")).toBe(true)
        expect(texts.map((part) => part.text)).toEqual(["recovered"])
        expect(handle.message.error).toBeUndefined()
        expect(handle.message.finish).toBe("stop")
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("stream incomplete during HTML text preserves partial text and does not replay", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("<div>partial"))

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "hi")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

        const value = yield* handle.process(streamIncompleteInput(parent, msg, chat.id, mdl))
        const texts = MessageV2.parts(msg.id).filter((part): part is MessageV2.TextPart => part.type === "text")

        expect(value).toBe("stop")
        expect(yield* llm.calls).toBe(1)
        expect(texts.map((part) => part.text)).toEqual(["<div>partial"])
        expect(handle.message.error?.name).toBe("StreamIncompleteError")
        expect(handle.message.finish).not.toBe("stop")
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

it.live("stream incomplete during tool arguments does not replay the tool", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        let executions = 0
        yield* llm.push(reply().pendingTool("read", { filePath: path.join(dir, "missing.txt") }))

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "hi")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

        const value = yield* handle.process(
          streamIncompleteInput(parent, msg, chat.id, mdl, {
            read: tool({
              inputSchema: z.object({ filePath: z.string() }),
              execute: async () => {
                executions += 1
                return { title: "read", metadata: {}, output: "unexpected" }
              },
            }),
          }),
        )

        expect(value).toBe("stop")
        expect(yield* llm.calls).toBe(1)
        expect(executions).toBe(0)
        expect(MessageV2.parts(msg.id).some((part) => part.type === "tool" && part.tool === "read")).toBe(true)
        expect(handle.message.error?.name).toBe("StreamIncompleteError")
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

it.live("stalled tool arguments retry without executing the tool", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        let executions = 0
        yield* llm.push(
          reply().pendingTool("task", { prompt: "do not execute" }).hang(),
          reply().text("recovered").stop(),
        )

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "hi")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

        const value = yield* handle.process(
          streamIncompleteInput(parent, msg, chat.id, mdl, {
            task: tool({
              inputSchema: z.object({ prompt: z.string() }),
              execute: async () => {
                executions += 1
                return { title: "task", metadata: {}, output: "unexpected" }
              },
            }),
          }),
        )

        expect(value).toBe("continue")
        expect(yield* llm.calls).toBe(2)
        expect(executions).toBe(0)
        expect(MessageV2.parts(msg.id).filter((part) => part.type === "tool")).toHaveLength(0)
        expect(handle.message.error).toBeUndefined()
        const texts = MessageV2.parts(msg.id).filter((part): part is MessageV2.TextPart => part.type === "text")
        expect(texts.map((part) => part.text)).toEqual(["recovered"])
      }),
    { git: true, config: (url) => providerCfgWithChunkTimeout(url, 50) },
  ),
  30_000,
)

it.live("stream incomplete after tool execution does not retry or repeat side effects", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const gate = defer<void>()
        const executed = defer<void>()
        const file = path.join(dir, "stream-incomplete-tool.txt")
        let executions = 0
        const args = JSON.stringify({ filePath: file })
        yield* llm.push(
          raw({
            head: [
              incompleteRole,
              {
                id: "chatcmpl-tool",
                object: "chat.completion.chunk",
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_stream_incomplete",
                          type: "function",
                          function: { name: "write", arguments: "" },
                        },
                      ],
                    },
                  },
                ],
              },
              {
                id: "chatcmpl-tool",
                object: "chat.completion.chunk",
                choices: [
                  {
                    delta: {
                      tool_calls: [{ index: 0, function: { arguments: args } }],
                    },
                  },
                ],
              },
            ],
            wait: gate.promise,
          }),
        )

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write a file")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

        const run = yield* handle
          .process(
            streamIncompleteInput(parent, msg, chat.id, mdl, {
              write: tool({
                inputSchema: z.object({ filePath: z.string() }),
                execute: async (input) => {
                  executions += 1
                  await Bun.write(input.filePath, "done")
                  executed.resolve()
                  return { title: "write", metadata: {}, output: "done" }
                },
              }),
            }),
          )
          .pipe(Effect.forkChild)

        yield* Effect.promise(() => executed.promise).pipe(Effect.timeout("10 seconds"))
        gate.resolve()
        const exit = yield* Fiber.await(run)
        const parts = MessageV2.parts(msg.id)
        const toolPart = parts.find((part): part is MessageV2.ToolPart => part.type === "tool")

        expect(Exit.isSuccess(exit)).toBe(true)
        expect(yield* llm.calls).toBe(1)
        expect(executions).toBe(1)
        expect(yield* Effect.promise(() => Bun.file(file).text())).toBe("done")
        expect(parts.filter((part) => part.type === "tool")).toHaveLength(1)
        expect(toolPart?.state.status).toBe("completed")
        expect(handle.message.error?.name).toBe("StreamIncompleteError")
      }),
    { git: true, config: (url) => copilotCfg(url) },
  ),
)

const finishStepSequence = fakeLLMSequence([
  [
    {
      type: "finish-step",
      finishReason: "stop",
      rawFinishReason: "stop",
      response: { id: "res", modelId: "test-model", timestamp: new Date() },
      providerMetadata: undefined,
      usage: {
        inputTokens: 1,
        outputTokens: 1,
        totalTokens: 2,
        inputTokenDetails: {
          noCacheTokens: undefined,
          cacheReadTokens: undefined,
          cacheWriteTokens: undefined,
        },
        outputTokenDetails: {
          textTokens: undefined,
          reasoningTokens: undefined,
        },
      },
    } as LLM.Event,
  ],
])

const itFinishStep = testEffect(finishStepSequence.layer)

itFinishStep.live("finish-step without content retries once and reports exhaustion", () =>
  provideTmpdirServer(
    ({ dir }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "hi")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

        const value = yield* handle.process(streamIncompleteInput(parent, msg, chat.id, mdl))
        const line = yield* findStreamIncompleteLog(chat.id)

        expect(value).toBe("stop")
        expect(finishStepSequence.calls()).toBe(2)
        expect(handle.message.error?.name).toBe("StreamIncompleteError")
        expect(line).toContain("recoveryResult=failed")
        expect(line).toContain("blockedReason=retry_exhausted")
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

const noFinalFinishSequence = fakeLLMSequence([
  [
    {
      type: "error",
      error: new InvalidResponseDataError({
        data: undefined,
        message: "Response stream ended without a finish reason.",
      }),
    } as LLM.Event,
  ],
  [
    { type: "start" } as LLM.Event,
    { type: "text-start", id: "txt-0" } as LLM.Event,
    { type: "text-delta", id: "txt-0", text: "partial" } as LLM.Event,
    { type: "text-end", id: "txt-0" } as LLM.Event,
  ],
])

const itNoFinalFinish = testEffect(noFinalFinishSequence.layer)

itNoFinalFinish.live("natural EOF without a final finish becomes StreamIncompleteError and stops replay", () =>
  provideTmpdirServer(
    ({ dir }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "hi")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

        const value = yield* handle.process(streamIncompleteInput(parent, msg, chat.id, mdl))
        const line = yield* findStreamIncompleteLog(chat.id)
        const texts = MessageV2.parts(msg.id).filter((part): part is MessageV2.TextPart => part.type === "text")

        expect(value).toBe("stop")
        expect(noFinalFinishSequence.calls()).toBe(2)
        expect(handle.message.error?.name).toBe("StreamIncompleteError")
        expect(texts.map((part) => part.text)).toEqual(["partial"])
        expect(line).toContain("retrying=false")
        expect(line).toContain("recoveryResult=skipped")
        expect(line).toContain("blockedReason=not_eligible")
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

it.live("logs one recovered result after auto-continuation succeeds", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        yield* llm.push(reply().text("partial").streamError("connection reset"))
        yield* llm.text(" continued\n<!-- octo-recovery-status: complete -->")

        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "write report")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

        yield* handle.process({
          ...streamIncompleteInput(parent, msg, chat.id, mdl),
          interaction: "manual",
          recoveryDelayMs: 0,
        })
        const logs = yield* findStreamLogs(chat.id)

        expect(yield* llm.calls).toBe(2)
        expect(handle.message.error).toBeUndefined()
        expect(logs).toHaveLength(1)
        expect(logs[0]).toContain("recoveryResult=recovered")
        expect(logs[0]).not.toContain("recoveryResult=terminal")
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

const normalFinishSequence = fakeLLMSequence([
  [
    { type: "start" } as LLM.Event,
    { type: "text-start", id: "txt-0" } as LLM.Event,
    { type: "text-delta", id: "txt-0", text: "normal" } as LLM.Event,
    { type: "text-end", id: "txt-0" } as LLM.Event,
    {
      type: "finish-step",
      finishReason: "stop",
      rawFinishReason: "stop",
      response: { id: "res", modelId: "test-model", timestamp: new Date() },
      providerMetadata: undefined,
      usage: {
        inputTokens: 1,
        outputTokens: 1,
        totalTokens: 2,
        inputTokenDetails: {
          noCacheTokens: undefined,
          cacheReadTokens: undefined,
          cacheWriteTokens: undefined,
        },
        outputTokenDetails: {
          textTokens: undefined,
          reasoningTokens: undefined,
        },
      },
    } as LLM.Event,
    {
      type: "finish",
      finishReason: "stop",
      rawFinishReason: "stop",
      totalUsage: {
        inputTokens: 1,
        outputTokens: 1,
        totalTokens: 2,
        inputTokenDetails: {
          noCacheTokens: undefined,
          cacheReadTokens: undefined,
          cacheWriteTokens: undefined,
        },
        outputTokenDetails: {
          textTokens: undefined,
          reasoningTokens: undefined,
        },
      },
    } as LLM.Event,
  ],
])

const itNormalFinish = testEffect(normalFinishSequence.layer)

itNormalFinish.live("a normal finish-step plus final finish remains a successful turn", () =>
  provideTmpdirServer(
    ({ dir }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "hi")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

        const value = yield* handle.process(streamIncompleteInput(parent, msg, chat.id, mdl))
        const texts = MessageV2.parts(msg.id).filter((part): part is MessageV2.TextPart => part.type === "text")

        expect(value).toBe("continue")
        expect(normalFinishSequence.calls()).toBe(1)
        expect(handle.message.error).toBeUndefined()
        expect(handle.message.finish).toBe("stop")
        expect(texts.map((part) => part.text)).toEqual(["normal"])
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

const compactionSequence = fakeLLMSequence([
  [
    {
      type: "finish-step",
      finishReason: "stop",
      rawFinishReason: "stop",
      response: { id: "res", modelId: "test-model", timestamp: new Date() },
      providerMetadata: undefined,
      usage: {
        inputTokens: 90_000,
        outputTokens: 1,
        totalTokens: 90_001,
        inputTokenDetails: {
          noCacheTokens: undefined,
          cacheReadTokens: undefined,
          cacheWriteTokens: undefined,
        },
        outputTokenDetails: {
          textTokens: undefined,
          reasoningTokens: undefined,
        },
      },
    } as LLM.Event,
  ],
])

const itCompaction = testEffect(compactionSequence.layer)

itCompaction.live("automatic compaction early stop without a final finish is not an abnormal EOF", () =>
  provideTmpdirServer(
    ({ dir }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "hi")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        msg.finish = undefined
        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

        const value = yield* handle.process(streamIncompleteInput(parent, msg, chat.id, mdl))

        expect(value).toBe("compact")
        expect(compactionSequence.calls()).toBe(1)
        expect(handle.message.error).toBeUndefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
  30_000,
)

itCapacity.live("routing capacity failures enter compaction when history can shrink", () =>
  provideTmpdirServer(
    ({ dir }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "continue")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const base = yield* provider.getModel(ref.providerID, ref.modelID)
        const mdl = { ...base, limit: { context: 1_000, output: 100 } }
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

        const value = yield* handle.process({
          user: {
            id: parent.id,
            sessionID: chat.id,
            role: "user",
            time: parent.time,
            agent: parent.agent,
            model: { providerID: ref.providerID, modelID: ref.modelID },
          } satisfies MessageV2.User,
          sessionID: chat.id,
          model: mdl,
          agent: agent(),
          system: [],
          messages: [{ role: "user", content: "continue" }],
          tools: {},
        })

        expect(value).toBe("compact")
        expect(handle.message.error).toBeUndefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

itCapacityContext.live("context capacity shortage still enters automatic compaction", () =>
  provideTmpdirServer(
    ({ dir }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "continue")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const base = yield* provider.getModel(ref.providerID, ref.modelID)
        const mdl = { ...base, limit: { context: 1_000, output: 100 } }
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })
        const value = yield* handle.process({
          user: {
            id: parent.id,
            sessionID: chat.id,
            role: "user",
            time: parent.time,
            agent: parent.agent,
            model: { providerID: ref.providerID, modelID: ref.modelID },
          } satisfies MessageV2.User,
          sessionID: chat.id,
          model: mdl,
          agent: agent(),
          system: [],
          messages: [{ role: "user", content: "continue" }],
          tools: {},
        })
        expect(value).toBe("compact")
        expect(handle.message.error).toBeUndefined()
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

itCapacity.live("automatic compaction recovery does not publish a premature terminal error event", () =>
  provideTmpdirServer(
    ({ dir }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const bus = yield* Bus.Service
        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "continue")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const base = yield* provider.getModel(ref.providerID, ref.modelID)
        const mdl = { ...base, limit: { context: 1_000, output: 100 } }
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })
        const errors: string[] = []
        const off = yield* bus.subscribeCallback(Session.Event.Error, (evt) => {
          if (evt.properties.sessionID !== chat.id) return
          if (evt.properties.error) errors.push(evt.properties.error.name)
        })
        try {
          const value = yield* handle.process({
            user: {
              id: parent.id,
              sessionID: chat.id,
              role: "user",
              time: parent.time,
              agent: parent.agent,
              model: { providerID: ref.providerID, modelID: ref.modelID },
            } satisfies MessageV2.User,
            sessionID: chat.id,
            model: mdl,
            agent: agent(),
            system: [],
            messages: [{ role: "user", content: "continue" }],
            tools: {},
          })
          expect(value).toBe("compact")
          expect(handle.message.error).toBeUndefined()
          expect(errors).toEqual([])
        } finally {
          off()
        }
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)

itCapacityOutput.live("capacity failures that require more output than the model can produce do not compact", () =>
  provideTmpdirServer(
    ({ dir }) =>
      Effect.gen(function* () {
        const { processors, session, provider } = yield* boot()
        const chat = yield* session.create({})
        const parent = yield* user(chat.id, "continue")
        const msg = yield* assistant(chat.id, parent.id, path.resolve(dir))
        const base = yield* provider.getModel(ref.providerID, ref.modelID)
        const mdl = { ...base, limit: { context: 1_000, output: 100 } }
        const handle = yield* processors.create({ assistantMessage: msg, sessionID: chat.id, model: mdl })

        const value = yield* handle.process({
          user: {
            id: parent.id,
            sessionID: chat.id,
            role: "user",
            time: parent.time,
            agent: parent.agent,
            model: { providerID: ref.providerID, modelID: ref.modelID },
          } satisfies MessageV2.User,
          sessionID: chat.id,
          model: mdl,
          agent: agent(),
          system: [],
          messages: [{ role: "user", content: "continue" }],
          tools: {},
        })

        expect(value).toBe("stop")
        expect(handle.message.error?.name).toBe("ContextOverflowError")
        expect(JSON.stringify(handle.message.error)).toContain("output tokens")
      }),
    { git: true, config: (url) => providerCfg(url) },
  ),
)
