import { expect, test } from "bun:test"
import { Effect } from "effect"
import { eq } from "drizzle-orm"
import { tmpdir } from "../fixture/fixture"
import { WithInstance } from "../../src/project/with-instance"
import { Session } from "../../src/session/session"
import { MessageID, PartID } from "../../src/session/schema"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { Database } from "../../src/storage/db"
import {
  AttachmentAssetTable,
  AttachmentReferenceTable,
  AttachmentUploadTable,
} from "../../src/attachment/attachment.sql"
import { MessageV2 } from "../../src/session/message-v2"
import { createAttachmentManager } from "../../src/attachment/attachment"
import { createAttachmentGC } from "../../src/attachment/attachment-gc"
import { createAttachmentStore } from "../../src/attachment/attachment-store"
import { attachmentRoot } from "../../src/attachment/attachment-path"
import { openStudioHistoryAsset } from "../../src/attachment/attachment-studio"
import { Instance } from "../../src/project/instance"
import { StudioHistoryTable } from "../../src/studio/studio-history.sql"
import { StudioGenerationTable } from "../../src/studio/studio-generation.sql"

test("GC checks actual Parts even with missing indexes and quarantines unreferenced bytes recoverably", async () => {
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
          yield* sessions.updatePart({
            id: PartID.ascending(),
            messageID,
            sessionID: session.id,
            type: "file",
            mime: "text/plain",
            url: "data:text/plain;base64,aGVsbG8=",
          })
          const active = MessageV2.parts(messageID).find((part) => part.type === "file")!
          if (active.type !== "file" || !active.assetID) throw new Error("Missing fixture asset")
          Database.use((db) => {
            db.delete(AttachmentReferenceTable).where(eq(AttachmentReferenceTable.session_id, session.id)).run()
            db.delete(AttachmentUploadTable).where(eq(AttachmentUploadTable.session_id, session.id)).run()
          })
          const manager = createAttachmentManager({ root: attachmentRoot() })
          const orphan = yield* Effect.promise(() =>
            manager.ingestBytes(Buffer.from("GC orphan " + session.id), "application/octet-stream"),
          )
          const gc = createAttachmentGC({ root: attachmentRoot(), graceMs: 1 })
          // More than a page of old, retained Studio assets must not hide later orphan candidates.
          const retained = Array.from({ length: 101 }, (_, index) => `ast_${index.toString(16).padStart(64, "0")}`)
          Database.use((db) =>
            retained.forEach((id) => {
              db.insert(AttachmentAssetTable)
                .values({
                  id,
                  sha256: id.slice(4),
                  mime: "application/octet-stream",
                  size: 0,
                  storage_key: `blobs/00/${id.slice(4)}`,
                  extension: "bin",
                  status: "ready",
                  created_at: 0,
                  updated_at: 0,
                })
                .run()
              db.insert(StudioHistoryTable)
                .values({
                  id,
                  session_id: session.id,
                  directory: tmp.path,
                  generation_id: session.id,
                  media_index: 0,
                  kind: "image",
                  url: `asset://${id}`,
                  created_at: 0,
                })
                .run()
            }),
          )
          const now = Date.now() + 100
          const candidates = yield* Effect.promise(() => gc.collect({ now }))
          expect(candidates).toContain(orphan.id)
          expect(candidates).not.toContain(active.assetID)
          expect(candidates.some((id) => retained.includes(id))).toBe(false)
          yield* Effect.promise(() => gc.collect({ now, dryRun: false }))
          const store = createAttachmentStore({ root: attachmentRoot() })
          yield* Effect.promise(async () => {
            await expect(store.read(orphan.id)).rejects.toThrow()
          })
          expect(
            Database.use((db) =>
              db.select().from(AttachmentAssetTable).where(eq(AttachmentAssetTable.id, orphan.id)).get(),
            )?.status,
          ).toBe("failed")
          yield* Effect.promise(() => gc.restore(orphan.id))
          expect((yield* Effect.promise(() => store.read(orphan.id))).toString()).toContain("GC orphan")
          expect((yield* Effect.promise(() => store.read(active.assetID!))).toString()).toBe("hello")
          Database.use((db) =>
            db
              .update(AttachmentAssetTable)
              .set({ status: "pending" })
              .where(eq(AttachmentAssetTable.id, orphan.id))
              .run(),
          )
          yield* Effect.promise(() => store.quarantine(orphan.id))
          const recovery = yield* Effect.promise(() => gc.recover())
          expect(recovery.recovered).toContain(orphan.id)
          expect(recovery.failed).toEqual([])
          expect((yield* Effect.promise(() => store.read(orphan.id))).toString()).toContain("GC orphan")
          for (const uploadFirst of [true, false]) {
            const bytes = Buffer.from(`GC racing upload ${session.id}:${uploadFirst}`)
            const asset = yield* Effect.promise(() => manager.ingestBytes(bytes, "application/octet-stream"))
            Database.use((db) =>
              db
                .update(AttachmentAssetTable)
                .set({
                  updated_at: Date.now() - 14 * 24 * 60 * 60 * 1000,
                })
                .where(eq(AttachmentAssetTable.id, asset.id))
                .run(),
            )
            const delayed = createAttachmentGC({ root: attachmentRoot() })
            yield* Effect.promise(() =>
              Promise.all(
                uploadFirst
                  ? [manager.ingestBytes(bytes, "application/octet-stream"), delayed.collect({ dryRun: false })]
                  : [delayed.collect({ dryRun: false }), manager.ingestBytes(bytes, "application/octet-stream")],
              ),
            )
            manager.grant(asset.id, session.id)
            expect(
              (yield* Effect.promise(() => manager.read({ assetID: asset.id, sessionID: session.id }))).bytes,
            ).toEqual(bytes)
          }
          Database.use((db) =>
            retained.forEach((id) => {
              db.delete(StudioHistoryTable).where(eq(StudioHistoryTable.id, id)).run()
              db.delete(AttachmentAssetTable).where(eq(AttachmentAssetTable.id, id)).run()
            }),
          )
          yield* sessions.remove(session.id)
        }).pipe(Effect.provide(Session.defaultLayer)),
      ),
  })
})

test("Studio generations protect inputs and results; history protects originals and previews after session deletion", async () => {
  await using tmp = await tmpdir({ git: true })
  await WithInstance.provide({
    directory: tmp.path,
    fn: () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sessions = yield* Session.Service
          const session = yield* sessions.create({})
          const manager = createAttachmentManager({ root: attachmentRoot() })
          const assets = yield* Effect.promise(() =>
            Promise.all(
              ["original", "preview", "input", "result"].map((name) =>
                manager.ingestBytes(Buffer.from(`${session.id}:${name}`), "application/octet-stream"),
              ),
            ),
          )
          const [original, preview, input, result] = assets
          Database.use((db) => {
            db.insert(StudioHistoryTable)
              .values({
                id: session.id,
                session_id: session.id,
                directory: tmp.path,
                generation_id: session.id,
                media_index: 0,
                kind: "image",
                url: `asset://${original!.id}`,
                thumbnail_url: ".octo/history/thumbnail.webp",
                thumbnail_asset_id: preview!.id,
                created_at: Date.now(),
              })
              .run()
            db.insert(StudioGenerationTable)
              .values({
                id: session.id,
                session_id: session.id,
                directory: tmp.path,
                assistant_message_id: MessageID.ascending(),
                tool_part_id: PartID.ascending(),
                provider: "internel",
                capability: "image.generate",
                status: "succeeded",
                request: { images: [{ url: `asset://${input!.id}` }] },
                result: { images: [{ assetID: result!.id }] },
                next_poll_at: 0,
              })
              .run()
          })
          const gc = createAttachmentGC({ root: attachmentRoot(), graceMs: 1 })
          const now = Date.now() + 100
          const before = yield* Effect.promise(() => gc.collect({ now, dryRun: false }))
          for (const asset of assets) expect(before).not.toContain(asset.id)
          yield* sessions.remove(session.id)
          const after = yield* Effect.promise(() => gc.collect({ now, dryRun: false }))
          expect(after).toContain(input!.id)
          expect(after).toContain(result!.id)
          expect(after).not.toContain(original!.id)
          expect(after).not.toContain(preview!.id)
          const uploaded = yield* Effect.promise(() =>
            manager.ingestBytes(Buffer.from(`${session.id}:input`), "application/octet-stream"),
          )
          expect(uploaded.id).toBe(input!.id)
          expect(uploaded.status).toBe("ready")
          yield* Effect.promise(async () => {
            for (const asset of [original!, preview!]) {
              const read = await openStudioHistoryAsset({ historyID: session.id, assetID: asset.id })
              expect(await new Response(read.content.stream()).text()).toContain(session.id)
            }
            await expect(openStudioHistoryAsset({ historyID: session.id, assetID: uploaded.id })).rejects.toThrow(
              "not found in Studio history",
            )
            await expect(openStudioHistoryAsset({ historyID: "unknown", assetID: original!.id })).rejects.toThrow(
              "not found in Studio history",
            )
            await expect(
              openStudioHistoryAsset(
                { historyID: session.id, assetID: original!.id },
                { ...Instance.current, directory: tmp.path + "/other" },
              ),
            ).rejects.toThrow("not found in Studio history")
          })
          const store = createAttachmentStore({ root: attachmentRoot() })
          expect((yield* Effect.promise(() => store.read(original!.id))).toString()).toContain(":original")
          expect((yield* Effect.promise(() => store.read(preview!.id))).toString()).toContain(":preview")
          Database.use((db) => db.delete(StudioHistoryTable).where(eq(StudioHistoryTable.id, session.id)).run())
          const released = yield* Effect.promise(() => gc.collect({ now, dryRun: false }))
          expect(released).toContain(original!.id)
          expect(released).toContain(preview!.id)
          yield* Effect.promise(async () => {
            await expect(store.read(original!.id)).rejects.toThrow()
            await gc.restore(original!.id)
            expect((await store.read(original!.id)).toString()).toContain(":original")
          })
        }).pipe(Effect.provide(Session.defaultLayer)),
      ),
  })
})
