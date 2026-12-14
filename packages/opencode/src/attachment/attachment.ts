import { randomUUID } from "node:crypto"
import { and, eq, or, exists } from "drizzle-orm"
import { Database } from "../storage/db"
import { MessageTable, PartTable } from "../session/session.sql"
import type { MessageID, PartID, SessionID } from "../session/schema"
import { AttachmentAssetTable, AttachmentReferenceTable, AttachmentUploadTable } from "./attachment.sql"
import { createAttachmentStore, attachmentHash } from "./attachment-store"
import { decodeAttachmentDataURL, validateAttachmentBytes } from "./attachment-data"
import { Flock } from "@opencode-ai/core/util/flock"

/** Files are verified before metadata commits. A failed DB operation leaves a recoverable orphan, never a broken reference. */
export function createAttachmentManager(input: { root: string; maxBytes?: number }) {
  const store = createAttachmentStore(input)
  const grant = (assetID: string, sessionID: SessionID) =>
    Database.transaction(
      (db) => {
        attachmentHash(assetID)
        const asset = db
          .select()
          .from(AttachmentAssetTable)
          .where(and(eq(AttachmentAssetTable.id, assetID), eq(AttachmentAssetTable.status, "ready")))
          .get()
        if (!asset) throw new Error("Attachment asset not ready")
        db.insert(AttachmentUploadTable)
          .values({ id: randomUUID(), asset_id: assetID, session_id: sessionID, created_at: Date.now() })
          .onConflictDoNothing()
          .run()
      },
      { behavior: "immediate" },
    )
  const ingestBytes = async (bytes: Uint8Array, value: string) => {
    if (bytes.byteLength > store.maxBytes) throw new Error("Attachment exceeds size limit")
    const mime = validateAttachmentBytes(bytes, value)
    // Own caller memory before waiting for GC or another upload to release the lock.
    const owned = Buffer.from(bytes)
    return Flock.withLock(`attachment-gc:${Database.Path}`, async () => {
      const blob = await store.put(owned)
      const now = Date.now()
      return Database.use((db) => {
        db.insert(AttachmentAssetTable)
          .values({
            ...blob,
            mime,
            extension: mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpg" : "bin",
            status: "ready",
            created_at: now,
            updated_at: now,
          })
          .onConflictDoUpdate({
            target: AttachmentAssetTable.id,
            set: { status: "ready", updated_at: now },
          })
          .run()
        const asset = db.select().from(AttachmentAssetTable).where(eq(AttachmentAssetTable.id, blob.id)).get()
        if (!asset || asset.status !== "ready") throw new Error("Attachment metadata unavailable")
        return asset
      })
    })
  }
  const ingestStream = async (
    stream: ReadableStream<Uint8Array>,
    value: string,
    options?: { signal?: AbortSignal; expectedSize?: number },
  ) => {
    let mime = ""
    const staged = await store.stageStream(
      stream,
      (header) => {
        mime = validateAttachmentBytes(header, value)
      },
      options?.signal,
    )
    try {
      if (options?.expectedSize !== undefined && staged.size !== options.expectedSize)
        throw new Error("Attachment content length mismatch")
      return await Flock.withLock(`attachment-gc:${Database.Path}`, async () => {
        const blob = await staged.publish()
        const now = Date.now()
        return Database.use((db) => {
          db.insert(AttachmentAssetTable)
            .values({
              ...blob,
              mime,
              extension: mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpg" : "bin",
              status: "ready",
              created_at: now,
              updated_at: now,
            })
            .onConflictDoUpdate({
              target: AttachmentAssetTable.id,
              set: { status: "ready", updated_at: now },
            })
            .run()
          const asset = db.select().from(AttachmentAssetTable).where(eq(AttachmentAssetTable.id, blob.id)).get()
          if (!asset || asset.status !== "ready") throw new Error("Attachment metadata unavailable")
          return asset
        })
      })
    } finally {
      await staged.discard()
    }
  }
  const ingest = async (url: string) => {
    const content = decodeAttachmentDataURL(url, store.maxBytes)
    return ingestBytes(content.bytes, content.mime)
  }

  const reference = (context: { assetID: string; sessionID: SessionID; messageID: MessageID; partID: PartID }) => {
    attachmentHash(context.assetID)
    return Database.transaction(
      (db) => {
        const part = db
          .select()
          .from(PartTable)
          .innerJoin(MessageTable, eq(PartTable.message_id, MessageTable.id))
          .where(
            and(
              eq(PartTable.id, context.partID),
              eq(PartTable.session_id, context.sessionID),
              eq(MessageTable.session_id, context.sessionID),
              eq(MessageTable.id, context.messageID),
            ),
          )
          .get()
        if (!part) throw new Error("Attachment part not found in session")
        const asset = db.select().from(AttachmentAssetTable).where(eq(AttachmentAssetTable.id, context.assetID)).get()
        if (!asset || asset.status !== "ready") throw new Error("Attachment asset not ready")
        db.insert(AttachmentReferenceTable)
          .values({
            id: randomUUID(),
            asset_id: context.assetID,
            session_id: context.sessionID,
            message_id: context.messageID,
            part_id: context.partID,
            created_at: Date.now(),
          })
          .onConflictDoNothing()
          .run()
        return asset
      },
      { behavior: "immediate" },
    )
  }

  const resolve = (context: { assetID: string; sessionID: SessionID }) => {
    attachmentHash(context.assetID)
    const asset = Database.use((db) =>
      db
        .select({ asset: AttachmentAssetTable })
        .from(AttachmentAssetTable)
        .where(
          and(
            eq(AttachmentAssetTable.id, context.assetID),
            eq(AttachmentAssetTable.status, "ready"),
            or(
              exists(
                db
                  .select()
                  .from(AttachmentReferenceTable)
                  .where(
                    and(
                      eq(AttachmentReferenceTable.asset_id, AttachmentAssetTable.id),
                      eq(AttachmentReferenceTable.session_id, context.sessionID),
                    ),
                  ),
              ),
              exists(
                db
                  .select()
                  .from(AttachmentUploadTable)
                  .where(
                    and(
                      eq(AttachmentUploadTable.asset_id, AttachmentAssetTable.id),
                      eq(AttachmentUploadTable.session_id, context.sessionID),
                    ),
                  ),
              ),
            ),
          ),
        )
        .get(),
    )
    if (!asset) throw new Error("Attachment not found in session")
    return asset.asset
  }
  const read = async (context: { assetID: string; sessionID: SessionID }) => ({
    asset: resolve(context),
    bytes: await store.read(context.assetID),
  })
  const openRead = async (context: { assetID: string; sessionID: SessionID }) => ({
    asset: resolve(context),
    content: await store.openRead(context.assetID),
  })

  return { ingest, ingestBytes, ingestStream, reference, read, openRead, grant, maxBytes: store.maxBytes }
}

export * as Attachment from "./attachment"
