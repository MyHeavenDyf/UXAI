import { expect, test } from "bun:test"
import { eq } from "drizzle-orm"
import { Database } from "../../src/storage/db"
import { AttachmentAssetTable, AttachmentReferenceTable } from "../../src/attachment/attachment.sql"
import { createAttachmentManager } from "../../src/attachment/attachment"
import { SessionID, MessageID, PartID } from "../../src/session/schema"
import { tmpdir } from "../fixture/fixture"
import { Effect } from "effect"
import { WithInstance } from "../../src/project/with-instance"
import { Session } from "../../src/session/session"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { MessageV2 } from "../../src/session/message-v2"
import { attachmentRoot } from "../../src/attachment/attachment-path"
import { ingestFilePart, resolveModelFilePart } from "../../src/attachment/attachment-resolver"

test("references authorize reads, stay idempotent and cascade without deleting shared bytes", async () => {
  await using tmp = await tmpdir({ git: true })
  await WithInstance.provide({
    directory: tmp.path,
    fn: () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sessions = yield* Session.Service
          const session = yield* sessions.create({})
          const messageID = MessageID.ascending()
          const partID = PartID.ascending()
          yield* sessions.updateMessage({
            id: messageID,
            sessionID: session.id,
            role: "user",
            time: { created: Date.now() },
            agent: "test",
            model: { modelID: ModelID.make("test"), providerID: ProviderID.make("test") },
          })
          yield* sessions.updatePart({
            id: partID,
            sessionID: session.id,
            messageID,
            type: "file",
            mime: "text/plain",
            url: "data:text/plain;base64,aGVsbG8=",
          })
          const persisted = MessageV2.parts(messageID).find((part) => part.id === partID)
          expect(persisted?.type).toBe("file")
          expect(persisted?.type === "file" && persisted.url.startsWith("asset://ast_")).toBe(true)
          expect(persisted?.type === "file" && persisted.assetID).toBeTruthy()
          const unrelated = yield* sessions.create({})
          if (persisted?.type !== "file") throw new Error("Expected persisted file")
          const foreign = { ...persisted, sessionID: unrelated.id }
          const globalManager = createAttachmentManager({ root: attachmentRoot() })
          yield* Effect.promise(async () => {
            await expect(ingestFilePart(globalManager, foreign)).rejects.toThrow("not found")
          })
          const forked = yield* sessions.fork({ sessionID: session.id })
          const forkedMessage = Array.from(MessageV2.stream(forked.id))[0]!
          const forkedFile = forkedMessage.parts.find((part) => part.type === "file")
          expect(forkedFile?.type === "file" && forkedFile.assetID).toBe(persisted.assetID)
          yield* sessions.remove(forked.id)
          yield* sessions.remove(unrelated.id)
          const manager = createAttachmentManager({ root: tmp.path + "/attachments" })
          const asset = yield* Effect.promise(() => manager.ingest("data:text/plain;base64,aGVsbG8="))
          const context = { assetID: asset.id, sessionID: session.id, messageID, partID }
          manager.reference(context)
          manager.reference(context)
          expect(
            Database.use((db) =>
              db.select().from(AttachmentReferenceTable).where(eq(AttachmentReferenceTable.asset_id, asset.id)).all(),
            ),
          ).toHaveLength(1)
          const result = yield* Effect.promise(() => manager.read(context))
          expect(result.bytes.toString()).toBe("hello")
          const original = {
            id: partID,
            sessionID: session.id,
            messageID,
            type: "file" as const,
            mime: "text/plain",
            url: "data:text/plain;base64,aGVsbG8=",
          }
          const ingested = yield* Effect.promise(() => ingestFilePart(manager, original))
          expect(ingested.assetID).toBe(asset.id)
          expect(ingested.url).toBe(`asset://${asset.id}`)
          const modelPart = yield* Effect.promise(() => resolveModelFilePart(manager, ingested))
          expect(modelPart.url).toBe(original.url)
          expect(ingested.url).toBe(`asset://${asset.id}`)
          expect(original.url).toBe("data:text/plain;base64,aGVsbG8=")
          yield* Effect.promise(async () => {
            await expect(ingestFilePart(manager, { ...ingested, mime: "image/png" })).rejects.toThrow("MIME mismatch")
            const normalized = await ingestFilePart(manager, { ...ingested, mime: "TEXT/PLAIN" })
            expect(normalized.mime).toBe("text/plain")
            const historical = { ...ingested, mime: "image/png" }
            const resolved = await resolveModelFilePart(manager, historical)
            expect(resolved.mime).toBe("text/plain")
            expect(resolved.url).toBe(original.url)
            expect(historical.mime).toBe("image/png")
          })
          yield* sessions.remove(session.id)
          yield* Effect.promise(async () => {
            await expect(manager.read(context)).rejects.toThrow("not found")
            expect(
              Database.use((db) =>
                db.select().from(AttachmentAssetTable).where(eq(AttachmentAssetTable.id, asset.id)).get(),
              ),
            ).toBeDefined()
          })
          Database.use((db) => db.delete(AttachmentAssetTable).where(eq(AttachmentAssetTable.id, asset.id)).run())
        }).pipe(Effect.provide(Session.defaultLayer)),
      ),
  })
})

test("metadata is deduplicated and reads require a matching session reference", async () => {
  await using tmp = await tmpdir()
  const manager = createAttachmentManager({ root: tmp.path })
  const url = `data:application/octet-stream;base64,${Buffer.from("manager fixture").toString("base64")}`
  const assets = await Promise.all(Array.from({ length: 10 }, () => manager.ingest(url)))
  expect(new Set(assets.map((asset) => asset.id)).size).toBe(1)
  const asset = assets[0]!
  expect(asset.storage_key).not.toContain("data:")
  expect(
    Database.use((db) => db.select().from(AttachmentAssetTable).where(eq(AttachmentAssetTable.id, asset.id)).all()),
  ).toHaveLength(1)
  await expect(manager.read({ assetID: asset.id, sessionID: SessionID.make("unrelated") })).rejects.toThrow("not found")
  expect(() =>
    manager.reference({
      assetID: asset.id,
      sessionID: SessionID.make("unrelated"),
      messageID: MessageID.make("missing"),
      partID: PartID.make("missing"),
    }),
  ).toThrow("part not found")
  expect(
    Database.use((db) =>
      db.select().from(AttachmentReferenceTable).where(eq(AttachmentReferenceTable.asset_id, asset.id)).all(),
    ),
  ).toHaveLength(0)
  Database.use((db) => db.delete(AttachmentAssetTable).where(eq(AttachmentAssetTable.id, asset.id)).run())
})

test("rejected input creates neither metadata nor a dangling reference", async () => {
  await using tmp = await tmpdir()
  const manager = createAttachmentManager({ root: tmp.path, maxBytes: 2 })
  await expect(manager.ingest("data:image/png;base64,AAAA")).rejects.toThrow()
  await expect(manager.read({ assetID: "../../secret", sessionID: SessionID.make("s") })).rejects.toThrow("asset ID")
})
