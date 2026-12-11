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
          yield* sessions.remove(session.id)
        }).pipe(Effect.provide(Session.defaultLayer)),
      ),
  })
})
