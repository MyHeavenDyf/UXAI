import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Session } from "@/session/session"
import { MessageV2 } from "../../src/session/message-v2"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"

const it = testEffect(Layer.mergeAll(Session.defaultLayer, CrossSpawnSpawner.defaultLayer))

const model = { providerID: ProviderID.make("test"), modelID: ModelID.make("test-model") }

const user = Effect.fn("root-test.user")(function* (sessionID: SessionID) {
  const sessions = yield* Session.Service
  return yield* sessions.updateMessage({
    id: MessageID.ascending(),
    role: "user" as const,
    sessionID,
    agent: "build",
    model,
    time: { created: Date.now() },
  })
})

const assistant = Effect.fn("root-test.assistant")(function* (
  sessionID: SessionID,
  parentID: MessageID,
  options?: { summary?: boolean; text?: string },
) {
  const sessions = yield* Session.Service
  const message = yield* sessions.updateMessage({
    id: MessageID.ascending(),
    role: "assistant" as const,
    parentID,
    sessionID,
    mode: "build",
    agent: "build",
    path: { cwd: "/tmp", root: "/tmp" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: model.modelID,
    providerID: model.providerID,
    time: { created: Date.now() },
    finish: "stop",
    ...(options?.summary ? { summary: true } : {}),
  })
  if (options?.text !== undefined) {
    yield* sessions.updatePart({
      id: PartID.ascending(),
      messageID: message.id,
      sessionID,
      type: "text",
      text: options.text,
      time: { start: Date.now(), end: Date.now() },
    })
  }
  return message
})

const textPart = Effect.fn("root-test.textPart")(function* (
  sessionID: SessionID,
  messageID: MessageID,
  metadata?: Record<string, unknown>,
) {
  const sessions = yield* Session.Service
  yield* sessions.updatePart({
    id: PartID.ascending(),
    messageID,
    sessionID,
    type: "text",
    text: "text",
    synthetic: metadata?.synthetic === true,
    ...(metadata ? { metadata } : {}),
    time: { start: Date.now(), end: Date.now() },
  })
})

const compactionPart = Effect.fn("root-test.compactionPart")(function* (
  sessionID: SessionID,
  messageID: MessageID,
  auto: boolean,
) {
  const sessions = yield* Session.Service
  yield* sessions.updatePart({
    id: PartID.ascending(),
    messageID,
    sessionID,
    type: "compaction",
    auto,
  })
})

describe("logical user root resolution", () => {
  it.live(
    "auto compaction and its continuation messages stay attached to the original user turn",
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const session = yield* sessions.create({ title: "compaction root" })
        const u1 = yield* user(session.id)
        yield* textPart(session.id, u1.id)
        const a1 = yield* assistant(session.id, u1.id, { text: "before compaction" })

        const autoCompaction = yield* user(session.id)
        yield* compactionPart(session.id, autoCompaction.id, true)
        const summary = yield* assistant(session.id, autoCompaction.id, { summary: true, text: "internal summary" })
        const continued = yield* user(session.id)
        yield* textPart(session.id, continued.id, { compaction_continue: true, synthetic: true })
        const a2 = yield* assistant(session.id, continued.id, { text: "after compaction" })

        const replay = yield* user(session.id)
        yield* textPart(session.id, replay.id, { compaction_replay: true })
        const a3 = yield* assistant(session.id, replay.id, { text: "after replay" })

        const u2 = yield* user(session.id)
        yield* textPart(session.id, u2.id)
        const a4 = yield* assistant(session.id, u2.id, { text: "next user turn" })

        expect(MessageV2.recoveryRootUserMessageID({ sessionID: session.id, userMessageID: autoCompaction.id })).toBe(u1.id)
        expect(MessageV2.recoveryRootUserMessageID({ sessionID: session.id, userMessageID: continued.id })).toBe(u1.id)
        expect(MessageV2.recoveryRootUserMessageID({ sessionID: session.id, userMessageID: replay.id })).toBe(u1.id)
        expect(MessageV2.recoveryRootUserMessageID({ sessionID: session.id, userMessageID: u2.id })).toBe(u2.id)

        const logical = MessageV2.logicalTaskMessages({ sessionID: session.id, userMessageID: continued.id })
        expect(logical.map((message) => message.info.id)).toEqual([a1.id, a2.id, a3.id])
        expect(logical.some((message) => message.info.id === summary.id)).toBe(false)
        expect(logical.some((message) => message.info.id === a4.id)).toBe(false)
      }),
    ),
  )

  it.live(
    "manual /compact stays an independent turn and continue_recovery honors its explicit root",
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const session = yield* sessions.create({ title: "manual compact root" })
        const u1 = yield* user(session.id)
        yield* textPart(session.id, u1.id)
        const a1 = yield* assistant(session.id, u1.id, { text: "before manual compact" })

        const manualCompaction = yield* user(session.id)
        yield* compactionPart(session.id, manualCompaction.id, false)
        yield* textPart(session.id, manualCompaction.id, { synthetic: true })
        const a2 = yield* assistant(session.id, manualCompaction.id, { summary: true, text: "manual summary" })

        const recovery = yield* user(session.id)
        yield* textPart(session.id, recovery.id, {
          synthetic: true,
          continue_recovery: true,
          recovery_root_user_message_id: u1.id,
        })
        const a3 = yield* assistant(session.id, recovery.id, { text: "recovered from u1" })

        expect(MessageV2.recoveryRootUserMessageID({ sessionID: session.id, userMessageID: manualCompaction.id })).toBe(
          manualCompaction.id,
        )
        expect(MessageV2.recoveryRootUserMessageID({ sessionID: session.id, userMessageID: recovery.id })).toBe(u1.id)

        const manualLogical = MessageV2.logicalTaskMessages({
          sessionID: session.id,
          userMessageID: manualCompaction.id,
        })
        // 手动压缩的 summary assistant 是内部摘要，不作为任务正文收集。
        expect(manualLogical.map((message) => message.info.id)).toEqual([])
        expect(a2.summary).toBe(true)

        const recoveryLogical = MessageV2.logicalTaskMessages({
          sessionID: session.id,
          userMessageID: recovery.id,
        })
        expect(recoveryLogical.map((message) => message.info.id)).toEqual([a1.id, a3.id])
      }),
    ),
  )
})
