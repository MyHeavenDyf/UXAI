import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Session } from "@/session/session"
import { SessionInterrupted } from "@/session/interrupted"
import { SessionStatus } from "@/session/status"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { testEffect } from "../lib/effect"
import * as Log from "@opencode-ai/core/util/log"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"

void Log.init({ print: false })

const it = testEffect(Layer.mergeAll(Session.defaultLayer, SessionStatus.defaultLayer, CrossSpawnSpawner.defaultLayer))

const user = (sessionID: SessionID, created: number) => ({
  id: MessageID.ascending(),
  role: "user" as const,
  sessionID,
  agent: "test",
  model: { providerID: ProviderID.make("openai"), modelID: ModelID.make("gpt-4") },
  time: { created },
})

const assistant = (sessionID: SessionID, parentID: MessageID, created: number, completed?: number) => ({
  id: MessageID.ascending(),
  role: "assistant" as const,
  sessionID,
  parentID,
  mode: "default",
  agent: "octo_make",
  path: { cwd: "/tmp", root: "/tmp" },
  cost: 0,
  tokens: { output: 0, input: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  modelID: ModelID.make("gpt-4"),
  providerID: ProviderID.make("openai"),
  time: { created, ...(completed === undefined ? {} : { completed }) },
})

const runningTask = (sessionID: SessionID, messageID: MessageID) => ({
  id: PartID.ascending(),
  sessionID,
  messageID,
  type: "tool" as const,
  callID: "call-task",
  tool: "task",
  state: {
    status: "running" as const,
    input: { description: "Three.js版数据中心界面优化" },
    time: { start: 1 },
    metadata: { sessionId: "ses_child" },
  },
})

describe("SessionInterrupted.recoverSession", () => {
  it.instance(
    "repairs a running tool part left behind by an idle session",
    () =>
      Effect.gen(function* () {
        const session = yield* Session.Service
        const info = yield* session.create({ title: "stale" })
        const userMessage = yield* session.updateMessage(user(info.id, 1))
        const assistantMessage = yield* session.updateMessage(assistant(info.id, userMessage.id, 2))
        const part = yield* session.updatePart(runningTask(info.id, assistantMessage.id))

        expect(yield* SessionInterrupted.recoverSession(info.id)).toBe(1)

        const stored = yield* session.messages({ sessionID: info.id })
        const tool = stored.flatMap((item) => item.parts).find((item) => item.id === part.id)
        expect(tool?.type).toBe("tool")
        if (tool?.type !== "tool") return
        expect(tool.state.status).toBe("error")
        if (tool.state.status !== "error") return
        expect(tool.state.error).toBe("Tool execution aborted")
        expect(tool.state.metadata?.interrupted).toBe(true)
        expect(tool.state.metadata?.resultUnknown).toBe(true)
        expect(tool.state.metadata?.interruptedStage).toBe("execution")

        const message = stored.find((item) => item.info.id === assistantMessage.id)
        expect(message?.info.role).toBe("assistant")
        if (message?.info.role !== "assistant") return
        expect(message.info.time.completed).toBeNumber()
        expect(message.info.error).toBeUndefined()
      }),
  )

  it.instance(
    "keeps the running tool of the latest assistant message while the session is busy",
    () =>
      Effect.gen(function* () {
        const session = yield* Session.Service
        const status = yield* SessionStatus.Service
        const info = yield* session.create({ title: "active" })
        const userMessage = yield* session.updateMessage(user(info.id, 1))
        const assistantMessage = yield* session.updateMessage(assistant(info.id, userMessage.id, 2))
        const part = yield* session.updatePart(runningTask(info.id, assistantMessage.id))

        yield* status.set(info.id, { type: "busy" })
        expect(yield* SessionInterrupted.recoverSession(info.id)).toBe(0)

        const stored = yield* session.messages({ sessionID: info.id })
        const tool = stored.flatMap((item) => item.parts).find((item) => item.id === part.id)
        expect(tool?.type).toBe("tool")
        if (tool?.type !== "tool") return
        expect(tool.state.status).toBe("running")
      }),
  )

  it.instance(
    "repairs an older assistant turn even while a newer turn is running",
    () =>
      Effect.gen(function* () {
        const session = yield* Session.Service
        const status = yield* SessionStatus.Service
        const info = yield* session.create({ title: "superseded" })
        const firstUser = yield* session.updateMessage(user(info.id, 1))
        const oldAssistant = yield* session.updateMessage(assistant(info.id, firstUser.id, 2))
        const oldPart = yield* session.updatePart(runningTask(info.id, oldAssistant.id))

        const secondUser = yield* session.updateMessage(user(info.id, 3))
        yield* session.updateMessage(assistant(info.id, secondUser.id, 4))

        yield* status.set(info.id, { type: "busy" })
        expect(yield* SessionInterrupted.recoverSession(info.id)).toBe(1)

        const stored = yield* session.messages({ sessionID: info.id })
        const tool = stored.flatMap((item) => item.parts).find((item) => item.id === oldPart.id)
        expect(tool?.type).toBe("tool")
        if (tool?.type !== "tool") return
        expect(tool.state.status).toBe("error")
        if (tool.state.status !== "error") return
        expect(tool.state.metadata?.interrupted).toBe(true)

        const message = stored.find((item) => item.info.id === oldAssistant.id)
        expect(message?.info.role).toBe("assistant")
        if (message?.info.role !== "assistant") return
        expect(message.info.time.completed).toBeNumber()
      }),
  )

  it.instance(
    "repairs a running tool whose assistant message already completed",
    () =>
      Effect.gen(function* () {
        const session = yield* Session.Service
        const status = yield* SessionStatus.Service
        const info = yield* session.create({ title: "completed-message" })
        const userMessage = yield* session.updateMessage(user(info.id, 1))
        const assistantMessage = yield* session.updateMessage(assistant(info.id, userMessage.id, 2, 3))
        const part = yield* session.updatePart(runningTask(info.id, assistantMessage.id))

        yield* status.set(info.id, { type: "busy" })
        expect(yield* SessionInterrupted.recoverSession(info.id)).toBe(1)

        const stored = yield* session.messages({ sessionID: info.id })
        const tool = stored.flatMap((item) => item.parts).find((item) => item.id === part.id)
        expect(tool?.type).toBe("tool")
        if (tool?.type !== "tool") return
        expect(tool.state.status).toBe("error")
      }),
  )
})
