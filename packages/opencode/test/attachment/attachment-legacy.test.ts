import { expect, test } from "bun:test"
import { Effect } from "effect"
import { eq } from "drizzle-orm"
import { tmpdir } from "../fixture/fixture"
import { WithInstance } from "../../src/project/with-instance"
import { Session } from "../../src/session/session"
import { MessageID, PartID } from "../../src/session/schema"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { Database } from "../../src/storage/db"
import { PartTable } from "../../src/session/session.sql"
import { AttachmentMigrationTable } from "../../src/attachment/attachment-migration.sql"
import { createAttachmentMigration } from "../../src/attachment/attachment-migration"
import { createAttachmentStore, attachmentStorageKey } from "../../src/attachment/attachment-store"
import { pathToFileURL } from "node:url"
import { Flock } from "@opencode-ai/core/util/flock"
import { testEffect } from "../lib/effect"
import { TestInstance } from "../fixture/fixture"
import { MessageV2 } from "../../src/session/message-v2"

const it = testEffect(Session.defaultLayer)

it.instance("interrupted pending migration resumes automatically without marking the attachment failed", () =>
  Effect.gen(function* () {
    const directory = (yield* TestInstance).directory
    const sessions = yield* Session.Service
    const session = yield* sessions.create({})
    const messageID = MessageID.ascending()
    yield* sessions.updateMessage({
      id: messageID,
      sessionID: session.id,
      role: "user",
      time: { created: 1 },
      agent: "test",
      model: { modelID: ModelID.make("test"), providerID: ProviderID.make("test") },
    })
    const partID = PartID.ascending()
    const original = { type: "file" as const, mime: "text/plain", url: "data:text/plain;base64,aGVsbG8=" }
    Database.use((db) =>
      db
        .insert(PartTable)
        .values({
          id: partID,
          session_id: session.id,
          message_id: messageID,
          data: original,
          time_created: 1,
          time_updated: 1,
        })
        .run(),
    )
    yield* Effect.promise(async () => {
      const migration = createAttachmentMigration({ root: directory + "/assets" })
      const cursor = migration.state().cursor
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      // Hold the real upload/GC lock to interrupt deterministically after original JSON is saved.
      const blocker = Flock.withLock(`attachment-gc:${Database.Path}`, async () => {
        entered.resolve()
        await release.promise
      })
      await entered.promise
      const abort = new AbortController()
      const running = migration.runBatch(session.id, abort.signal)
      const record = () =>
        Database.use((db) =>
          db.select().from(AttachmentMigrationTable).where(eq(AttachmentMigrationTable.part_id, partID)).get(),
        )
      try {
        for (let attempt = 0; attempt < 100 && !record(); attempt++) await Bun.sleep(10)
        expect(record()?.status).toBe("pending")
        abort.abort(new Error("test instance shutdown"))
      } finally {
        release.resolve()
        await blocker
      }
      await expect(running).rejects.toThrow("test instance shutdown")
      expect(record()?.status).toBe("pending")
      expect(record()?.error).toBeNull()
      expect(migration.state().cursor).toBe(cursor)
      expect(Database.use((db) => db.select().from(PartTable).where(eq(PartTable.id, partID)).get())?.data).toEqual(
        original,
      )
      const restarted = createAttachmentMigration({ root: directory + "/assets" })
      expect((await restarted.runBatch(session.id)).processed).toBe(1)
      expect(record()?.status).toBe("migrated")
    })
    yield* sessions.remove(session.id)
  }),
)

test("legacy batches persist progress, isolate failures, resume, and roll back exact original JSON", async () => {
  await using tmp = await tmpdir({ git: true })
  await WithInstance.provide({
    directory: tmp.path,
    fn: () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sessions = yield* Session.Service
          const session = yield* sessions.create({})
          const messageID = MessageID.ascending()
          yield* sessions.updateMessage({
            id: messageID,
            sessionID: session.id,
            role: "user",
            time: { created: 1 },
            agent: "test",
            model: { modelID: ModelID.make("test"), providerID: ProviderID.make("test") },
          })
          const originals = Array.from({ length: 22 }, (_, i) => ({
            id: PartID.ascending(),
            data: {
              type: "file" as const,
              mime: "text/plain",
              filename: `${i}.txt`,
              url: i === 1 ? "data:text/plain;base64,!!!!" : "data:text/plain;base64,aGVsbG8=",
            },
          }))
          Database.use((db) =>
            originals.forEach((part) =>
              db
                .insert(PartTable)
                .values({
                  id: part.id,
                  session_id: session.id,
                  message_id: messageID,
                  data: part.data,
                  time_created: 1,
                  time_updated: 1,
                })
                .run(),
            ),
          )
          const migration = createAttachmentMigration({ root: tmp.path + "/assets" })
          migration.pause()
          expect(yield* Effect.promise(() => migration.runBatch(session.id))).toEqual({
            processed: 0,
            bytes: 0,
            paused: true,
          })
          migration.resume()
          expect((yield* Effect.promise(() => migration.runBatch(session.id))).processed).toBe(20)
          const resumed = createAttachmentMigration({ root: tmp.path + "/assets" })
          expect((yield* Effect.promise(() => resumed.runBatch(session.id))).processed).toBe(2)
          expect((yield* Effect.promise(() => resumed.runBatch(session.id))).processed).toBe(0)
          const records = Database.use((db) => db.select().from(AttachmentMigrationTable).all()).filter((row) =>
            originals.some((part) => part.id === row.part_id),
          )
          expect(records.filter((row) => row.status === "migrated")).toHaveLength(21)
          expect(records.filter((row) => row.status === "failed")).toHaveLength(1)
          const first = originals[0]!
          const current = Database.use((db) => db.select().from(PartTable).where(eq(PartTable.id, first.id)).get())!
          if (!("assetID" in current.data) || typeof current.data.assetID !== "string")
            throw new Error("Missing migrated asset")
          const assetID = current.data.assetID
          const store = createAttachmentStore({ root: tmp.path + "/assets" })
          yield* Effect.promise(async () =>
            Bun.write(await store.locate(attachmentStorageKey(assetID.slice(4))), "damaged blob"),
          )
          yield* Effect.promise(() => resumed.rollback(first.id))
          expect(
            Database.use((db) => db.select().from(PartTable).where(eq(PartTable.id, first.id)).get())?.data,
          ).toEqual(first.data)
          expect((yield* Effect.promise(() => resumed.runBatch(session.id))).processed).toBe(0)
          resumed.retry()
          expect((yield* Effect.promise(() => resumed.runBatch(session.id))).processed).toBe(1)
          const local = PartID.ascending()
          const missing = PartID.ascending()
          const localPath = tmp.path + "/legacy.bin"
          yield* Effect.promise(async () => {
            await Bun.write(localPath, "legacy local")
          })
          const localURL = pathToFileURL(localPath).href
          const missingURL = pathToFileURL(tmp.path + "/missing.bin").href
          Database.use((db) => {
            for (const [id, url] of [
              [local, localURL],
              [missing, missingURL],
            ] as const)
              db.insert(PartTable)
                .values({
                  id,
                  session_id: session.id,
                  message_id: messageID,
                  time_created: 1,
                  time_updated: 1,
                  data: { type: "file", mime: "application/octet-stream", url } as typeof PartTable.$inferInsert.data,
                })
                .run()
          })
          expect((yield* Effect.promise(() => resumed.runBatch(session.id))).processed).toBe(2)
          expect(
            JSON.stringify(
              Database.use((db) => db.select().from(PartTable).where(eq(PartTable.id, local)).get())!.data,
            ),
          ).toContain("asset://")
          expect(
            JSON.stringify(
              Database.use((db) => db.select().from(PartTable).where(eq(PartTable.id, missing)).get())!.data,
            ),
          ).toContain(missingURL)
          expect(
            Database.use((db) =>
              db.select().from(AttachmentMigrationTable).where(eq(AttachmentMigrationTable.part_id, missing)).get(),
            )?.error,
          ).toContain("ENOENT")
          const large = [PartID.ascending(), PartID.ascending()]
          for (const id of large) {
            const filename = tmp.path + `/${id}.bin`
            yield* Effect.promise(() => Bun.write(filename, Buffer.alloc(17 * 1024 * 1024, 7)))
            Database.use((db) =>
              db
                .insert(PartTable)
                .values({
                  id,
                  session_id: session.id,
                  message_id: messageID,
                  time_created: 1,
                  time_updated: 1,
                  data: {
                    type: "file",
                    mime: "application/octet-stream",
                    url: pathToFileURL(filename).href,
                  } as typeof PartTable.$inferInsert.data,
                })
                .run(),
            )
          }
          const bounded = yield* Effect.promise(() => resumed.runBatch(session.id))
          expect(bounded.processed).toBe(1)
          expect(bounded.bytes).toBeGreaterThanOrEqual(17 * 1024 * 1024)
          expect(
            Database.use((db) => db.select().from(PartTable).where(eq(PartTable.id, large[1]!)).get())?.data,
          ).toMatchObject({ type: "file", url: pathToFileURL(tmp.path + `/${large[1]}.bin`).href })
          expect((yield* Effect.promise(() => resumed.runBatch(session.id))).processed).toBe(1)
          const toolID = PartID.ascending()
          Database.use((db) =>
            db
              .insert(PartTable)
              .values({
                id: toolID,
                session_id: session.id,
                message_id: messageID,
                time_created: 1,
                time_updated: 1,
                data: {
                  type: "tool",
                  tool: "fixture",
                  callID: "migration-tool",
                  state: {
                    status: "completed",
                    input: {},
                    output: "media",
                    title: "media",
                    metadata: {},
                    time: { start: 1, end: 2 },
                    attachments: large.map((id, index) => ({
                      type: "file",
                      id: PartID.ascending(),
                      sessionID: session.id,
                      messageID,
                      mime: "application/octet-stream",
                      filename: `${index}.bin`,
                      url: pathToFileURL(tmp.path + `/${id}.bin`).href,
                    })),
                  },
                } as typeof PartTable.$inferInsert.data,
              })
              .run(),
          )
          expect((yield* Effect.promise(() => resumed.runBatch(session.id))).processed).toBe(1)
          const migratedTool = Database.use((db) => db.select().from(PartTable).where(eq(PartTable.id, toolID)).get())!
          expect(JSON.stringify(migratedTool.data)).not.toContain("file:")
          expect(JSON.stringify(migratedTool.data)).toContain("asset://")
          const tool = MessageV2.Part.zod.parse({ ...migratedTool.data, id: toolID, sessionID: session.id, messageID })
          if (tool.type !== "tool" || tool.state.status !== "completed") throw new Error("Tool not migrated")
          expect(tool.state.attachments?.map((file) => file.filename)).toEqual(["0.bin", "1.bin"])
          yield* sessions.remove(session.id)
        }).pipe(Effect.provide(Session.defaultLayer)),
      ),
  })
})
