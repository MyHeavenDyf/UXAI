import { afterEach, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Instance } from "../../src/project/instance"
import { WithInstance } from "../../src/project/with-instance"
import { Server } from "../../src/server/server"
import { Session as SessionNs } from "@/session/session"
import { MessageV2 } from "../../src/session/message-v2"
import { MessageID, PartID, type SessionID } from "../../src/session/schema"
import { Database, eq } from "../../src/storage/db"
import { MessageTable, PartTable } from "../../src/session/session.sql"
import * as Log from "@opencode-ai/core/util/log"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"

void Log.init({ print: false })

function run<A, E>(fx: Effect.Effect<A, E, SessionNs.Service>) {
  return Effect.runPromise(fx.pipe(Effect.provide(SessionNs.defaultLayer)))
}

const svc = {
  ...SessionNs,
  create(input?: SessionNs.CreateInput) {
    return run(SessionNs.Service.use((svc) => svc.create(input)))
  },
  remove(id: SessionID) {
    return run(SessionNs.Service.use((svc) => svc.remove(id)))
  },
  updateMessage<T extends MessageV2.Info>(msg: T) {
    return run(SessionNs.Service.use((svc) => svc.updateMessage(msg)))
  },
  updatePart<T extends MessageV2.Part>(part: T) {
    return run(SessionNs.Service.use((svc) => svc.updatePart(part)))
  },
}

afterEach(async () => {
  await disposeAllInstances()
})

async function withoutWatcher<T>(fn: () => Promise<T>) {
  if (process.platform !== "win32") return fn()
  const prev = process.env.OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER
  process.env.OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER = "true"
  try {
    return await fn()
  } finally {
    if (prev === undefined) delete process.env.OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER
    else process.env.OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER = prev
  }
}

async function fill(sessionID: SessionID, count: number, time = (i: number) => Date.now() + i) {
  const ids = [] as MessageID[]
  for (let i = 0; i < count; i++) {
    const id = MessageID.ascending()
    ids.push(id)
    await svc.updateMessage({
      id,
      sessionID,
      role: "user",
      time: { created: time(i) },
      agent: "test",
      model: { providerID: "test", modelID: "test" },
      tools: {},
      mode: "",
    } as unknown as MessageV2.Info)
    await svc.updatePart({
      id: PartID.ascending(),
      sessionID,
      messageID: id,
      type: "text",
      text: `m${i}`,
    })
  }
  return ids
}

function insertLegacyMessage(input: {
  id: MessageID
  sessionID: SessionID
  created: number
  parentID: MessageID
  tokens: Record<string, unknown>
}) {
  const data = {
    role: "assistant",
    time: { created: input.created },
    parentID: input.parentID,
    modelID: "test",
    providerID: "test",
    mode: "",
    agent: "test",
    path: { cwd: "/tmp", root: "/tmp" },
    cost: 0,
    tokens: input.tokens,
  }
  Database.use((db) =>
    db
      .insert(MessageTable)
      .values({
        id: input.id,
        session_id: input.sessionID,
        time_created: input.created,
        time_updated: input.created,
        data: data as unknown as (typeof MessageTable.$inferInsert)["data"],
      })
      .run(),
  )
}

function insertLegacyPart(input: {
  id: PartID
  sessionID: SessionID
  messageID: MessageID
  created: number
  data: Record<string, unknown>
}) {
  Database.use((db) =>
    db
      .insert(PartTable)
      .values({
        id: input.id,
        session_id: input.sessionID,
        message_id: input.messageID,
        time_created: input.created,
        time_updated: input.created,
        data: input.data as unknown as (typeof PartTable.$inferInsert)["data"],
      })
      .run(),
  )
}

describe("session messages endpoint", () => {
  test("returns cursor headers for older pages", async () => {
    await using tmp = await tmpdir({ git: true })
    await withoutWatcher(() =>
      WithInstance.provide({
        directory: tmp.path,
        fn: async () => {
          const session = await svc.create({})
          const ids = await fill(session.id, 5)
          const app = Server.Default().app

          const a = await app.request(`/session/${session.id}/message?limit=2`)
          expect(a.status).toBe(200)
          const aBody = (await a.json()) as MessageV2.WithParts[]
          expect(aBody.map((item) => item.info.id)).toEqual(ids.slice(-2))
          const cursor = a.headers.get("x-next-cursor")
          expect(cursor).toBeTruthy()
          expect(a.headers.get("link")).toContain('rel="next"')

          const b = await app.request(`/session/${session.id}/message?limit=2&before=${encodeURIComponent(cursor!)}`)
          expect(b.status).toBe(200)
          const bBody = (await b.json()) as MessageV2.WithParts[]
          expect(bBody.map((item) => item.info.id)).toEqual(ids.slice(-4, -2))

          await svc.remove(session.id)
        },
      }),
    )
  })

  test("keeps full-history responses when limit is omitted", async () => {
    await using tmp = await tmpdir({ git: true })
    await withoutWatcher(() =>
      WithInstance.provide({
        directory: tmp.path,
        fn: async () => {
          const session = await svc.create({})
          const ids = await fill(session.id, 3)
          const app = Server.Default().app

          const res = await app.request(`/session/${session.id}/message`)
          expect(res.status).toBe(200)
          const body = (await res.json()) as MessageV2.WithParts[]
          expect(body.map((item) => item.info.id)).toEqual(ids)

          await svc.remove(session.id)
        },
      }),
    )
  })

  test("keeps pending/running tool parts untouched across concurrent message reads", async () => {
    await using tmp = await tmpdir({ git: true })
    await withoutWatcher(() =>
      WithInstance.provide({
        directory: tmp.path,
        fn: async () => {
          const session = await svc.create({})
          const [userId] = await fill(session.id, 1)
          const created = Date.now() + 1_000
          const assistantID = MessageID.ascending()
          insertLegacyMessage({
            id: assistantID,
            sessionID: session.id,
            created,
            parentID: userId,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          })
          const partID = PartID.ascending()
          insertLegacyPart({
            id: partID,
            sessionID: session.id,
            messageID: assistantID,
            created,
            data: {
              type: "tool",
              tool: "bash",
              callID: "call_running",
              state: { status: "running", input: { command: "sleep 10" }, time: { start: 1 } },
            },
          })

          const app = Server.Default().app
          const responses = await Promise.all([
            app.request(`/session/${session.id}/message`),
            app.request(`/session/${session.id}/message?limit=1`),
            app.request(`/session/${session.id}/message?limit=2`),
            app.request(`/session/${session.id}/message?limit=1`),
          ])
          for (const response of responses) expect(response.status).toBe(200)

          const storedPart = Database.use((db) =>
            db.select().from(PartTable).where(eq(PartTable.id, partID)).get(),
          )
          expect(storedPart?.time_updated).toBe(created)
          const partData = storedPart?.data as unknown as {
            state: { status: string; error?: string; metadata?: Record<string, unknown> }
          }
          expect(partData.state.status).toBe("running")
          expect(partData.state.error).toBeUndefined()
          expect(partData.state.metadata).toBeUndefined()

          const storedMessage = Database.use((db) =>
            db.select().from(MessageTable).where(eq(MessageTable.id, assistantID)).get(),
          )
          expect(storedMessage?.time_updated).toBe(created)
          const messageData = storedMessage?.data as unknown as { time: { completed?: number } }
          expect(messageData.time.completed).toBeUndefined()

          await svc.remove(session.id)
        },
      }),
    )
  })

  test("rejects invalid cursors and missing sessions", async () => {
    await using tmp = await tmpdir({ git: true })
    await withoutWatcher(() =>
      WithInstance.provide({
        directory: tmp.path,
        fn: async () => {
          const session = await svc.create({})
          const app = Server.Default().app

          const bad = await app.request(`/session/${session.id}/message?limit=2&before=bad`)
          expect(bad.status).toBe(400)

          const miss = await app.request(`/session/ses_missing/message?limit=2`)
          expect(miss.status).toBe(404)

          await svc.remove(session.id)
        },
      }),
    )
  })

  test("does not truncate large legacy limit requests", async () => {
    await using tmp = await tmpdir({ git: true })
    await withoutWatcher(() =>
      WithInstance.provide({
        directory: tmp.path,
        fn: async () => {
          const session = await svc.create({})
          await fill(session.id, 520)
          const app = Server.Default().app

          const res = await app.request(`/session/${session.id}/message?limit=510`)
          expect(res.status).toBe(200)
          const body = (await res.json()) as MessageV2.WithParts[]
          expect(body).toHaveLength(510)

          await svc.remove(session.id)
        },
      }),
    )
  })

  test("normalizes legacy negative tokens at every pagination boundary", async () => {
    await using tmp = await tmpdir({ git: true })
    await withoutWatcher(() =>
      WithInstance.provide({
        directory: tmp.path,
        fn: async () => {
          const session = await svc.create({})
          const userIds = await fill(session.id, 16)
          const base = Date.now() + 1_000

          const invalidID = MessageID.ascending()
          insertLegacyMessage({
            id: invalidID,
            sessionID: session.id,
            created: base + 2,
            parentID: userIds[0],
            tokens: {
              total: -5,
              input: -1828,
              output: -3,
              reasoning: -4,
              cache: { read: -10, write: -20 },
            },
          })
          insertLegacyPart({
            id: PartID.ascending(),
            sessionID: session.id,
            messageID: invalidID,
            created: base + 2,
            data: { type: "text", text: "legacy assistant" },
          })
          insertLegacyPart({
            id: PartID.ascending(),
            sessionID: session.id,
            messageID: invalidID,
            created: base + 2,
            data: {
              type: "step-finish",
              reason: "stop",
              cost: 0,
              tokens: {
                total: -1,
                input: -2,
                output: -3,
                reasoning: -4,
                cache: { read: -5, write: -6 },
              },
            },
          })

          const validID = MessageID.ascending()
          insertLegacyMessage({
            id: validID,
            sessionID: session.id,
            created: base + 3,
            parentID: userIds[0],
            tokens: {
              total: 120,
              input: 100,
              output: 10,
              reasoning: 5,
              cache: { read: 3, write: 2 },
            },
          })

          const app = Server.Default().app
          for (const limit of [1, 16, 17, 50, 800, 0]) {
            const res = await app.request(`/session/${session.id}/message?limit=${limit}`)
            expect(res.status).toBe(200)
          }

          const res = await app.request(`/session/${session.id}/message?limit=800`)
          const body = (await res.json()) as MessageV2.WithParts[]
          const invalid = body.find((item) => item.info.id === invalidID)!
          expect(invalid.info.role).toBe("assistant")
          if (invalid.info.role !== "assistant") return
          expect(invalid.info.tokens).toEqual({
            total: 0,
            input: 0,
            output: 0,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          })
          expect(invalid.parts).toHaveLength(2)
          const stepFinish = invalid.parts.find((part) => part.type === "step-finish")
          expect(stepFinish && stepFinish.type === "step-finish" ? stepFinish.tokens : undefined).toEqual({
            total: 0,
            input: 0,
            output: 0,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          })

          const valid = body.find((item) => item.info.id === validID)!
          expect(valid.info.role).toBe("assistant")
          if (valid.info.role !== "assistant") return
          expect(valid.info.tokens).toEqual({
            total: 120,
            input: 100,
            output: 10,
            reasoning: 5,
            cache: { read: 3, write: 2 },
          })

          const raw = Database.use((db) => db.select().from(MessageTable).where(eq(MessageTable.id, invalidID)).get())
          expect((raw!.data as unknown as { tokens: { input: number } }).tokens.input).toBe(-1828)

          await svc.remove(session.id)
        },
      }),
    )
  })

  test("keeps large base64 attachments intact across pagination", async () => {
    await using tmp = await tmpdir({ git: true })
    await withoutWatcher(() =>
      WithInstance.provide({
        directory: tmp.path,
        fn: async () => {
          const session = await svc.create({})
          const ids = await fill(session.id, 18)
          const url = "data:image/png;base64," + "A".repeat(400 * 1024)
          const partID = PartID.ascending()
          insertLegacyPart({
            id: partID,
            sessionID: session.id,
            messageID: ids[ids.length - 1],
            created: Date.now() + 1_000,
            data: { type: "file", mime: "image/png", filename: "large.png", url },
          })

          const app = Server.Default().app
          for (const limit of [16, 17, 800]) {
            const res = await app.request(`/session/${session.id}/message?limit=${limit}`)
            expect(res.status).toBe(200)
            const body = (await res.json()) as MessageV2.WithParts[]
            const file = body.flatMap((item) => item.parts).find((part) => part.id === partID)
            expect(file && file.type === "file" ? file.url : undefined).toBe(url)
          }

          await svc.remove(session.id)
        },
      }),
    )
  })
})

describe("normalizeTokenValue", () => {
  test("normalizes legacy token values", () => {
    expect(MessageV2.normalizeTokenValue(0)).toBe(0)
    expect(MessageV2.normalizeTokenValue(12)).toBe(12)
    expect(MessageV2.normalizeTokenValue(-1)).toBe(0)
    expect(MessageV2.normalizeTokenValue(-1828)).toBe(0)
    expect(MessageV2.normalizeTokenValue(1.5)).toBe(0)
    expect(MessageV2.normalizeTokenValue(Number.NaN)).toBe(0)
    expect(MessageV2.normalizeTokenValue(Number.POSITIVE_INFINITY)).toBe(0)
    expect(MessageV2.normalizeTokenValue(Number.MAX_SAFE_INTEGER + 1)).toBe(0)
    expect(MessageV2.normalizeTokenValue("12")).toBe(0)
    expect(MessageV2.normalizeTokenValue(undefined)).toBe(0)
  })
})
