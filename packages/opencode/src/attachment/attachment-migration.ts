import { and, eq, gt, sql, notExists } from "drizzle-orm"
import { Database } from "../storage/db"
import { PartTable } from "../session/session.sql"
import type { MessageV2 } from "../session/message-v2"
import type { PartID, SessionID } from "../session/schema"
import { AttachmentMigrationTable, AttachmentMigrationStateTable } from "./attachment-migration.sql"
import { AttachmentReferenceTable } from "./attachment.sql"
import { createAttachmentManager } from "./attachment"
import { ingestFilePart } from "./attachment-resolver"
import { Flock } from "@opencode-ai/core/util/flock"
import { legacyAttachmentSize } from "./attachment-legacy-file"

/** Durable bounded migration. Original JSON stays in SQLite until an explicit future retention policy. */
export function createAttachmentMigration(input: { root: string; maxBytes?: number }) {
  const manager = createAttachmentManager(input)
  const state = () =>
    Database.use((db) => {
      db.insert(AttachmentMigrationStateTable).values({ id: "v1", updated_at: Date.now() }).onConflictDoNothing().run()
      return db.select().from(AttachmentMigrationStateTable).where(eq(AttachmentMigrationStateTable.id, "v1")).get()!
    })
  const pause = () => {
    state()
    Database.use((db) =>
      db
        .update(AttachmentMigrationStateTable)
        .set({ paused: 1, updated_at: Date.now() })
        .where(eq(AttachmentMigrationStateTable.id, "v1"))
        .run(),
    )
  }
  const resume = () => {
    state()
    Database.use((db) =>
      db
        .update(AttachmentMigrationStateTable)
        .set({ paused: 0, updated_at: Date.now() })
        .where(eq(AttachmentMigrationStateTable.id, "v1"))
        .run(),
    )
  }
  const batch = async (sessionID?: SessionID, signal?: AbortSignal) => {
    const current = state()
    if (current.paused) return { processed: 0, bytes: 0, paused: true }
    const rows = Database.use((db) =>
      db
        .select()
        .from(PartTable)
        .where(
          and(
            sessionID ? eq(PartTable.session_id, sessionID) : gt(PartTable.id, current.cursor as PartID),
            sql`((json_extract(${PartTable.data}, '$.type') = 'file' AND (json_extract(${PartTable.data}, '$.url') LIKE 'data:%' OR (json_extract(${PartTable.data}, '$.url') LIKE 'file:%' AND json_extract(${PartTable.data}, '$.mime') != 'text/plain'))) OR (json_extract(${PartTable.data}, '$.type') = 'tool' AND json_extract(${PartTable.data}, '$.state.status') = 'completed' AND EXISTS (SELECT 1 FROM json_each(${PartTable.data}, '$.state.attachments') WHERE json_extract(value, '$.url') LIKE 'data:%' OR (json_extract(value, '$.url') LIKE 'file:%' AND json_extract(value, '$.mime') != 'text/plain'))))`,
            notExists(
              db
                .select()
                .from(AttachmentMigrationTable)
                .where(
                  and(
                    eq(AttachmentMigrationTable.part_id, PartTable.id),
                    sql`${AttachmentMigrationTable.status} IN ('failed', 'rolled_back')`,
                  ),
                ),
            ),
          ),
        )
        .orderBy(PartTable.id)
        .limit(20)
        .all(),
    )
    let bytes = 0
    let processed = 0
    for (const row of rows) {
      signal?.throwIfAborted()
      if (state().paused) break
      const part = { ...row.data, id: row.id, sessionID: row.session_id, messageID: row.message_id } as MessageV2.Part
      const files =
        part.type === "file"
          ? [part]
          : part.type === "tool" && part.state.status === "completed"
            ? (part.state.attachments ?? [])
            : []
      const localSizes = await Promise.all(
        files
          .filter((file) => file.url.startsWith("file:") && file.mime !== "text/plain")
          .map((file) => legacyAttachmentSize(file.url).catch(() => 0)),
      )
      // Failed stat is handled by ingest below, preserving per-Part failure reporting.
      const size = Buffer.byteLength(JSON.stringify(row.data)) + localSizes.reduce((sum, size) => sum + size, 0)
      if (bytes + size > 32 * 1024 * 1024 && processed > 0) break
      const existing = Database.use((db) =>
        db.select().from(AttachmentMigrationTable).where(eq(AttachmentMigrationTable.part_id, row.id)).get(),
      )
      if (existing?.status === "failed" || existing?.status === "rolled_back") continue
      Database.use((db) =>
        db
          .insert(AttachmentMigrationTable)
          .values({ part_id: row.id, original: row.data, status: "pending", updated_at: Date.now() })
          .onConflictDoNothing()
          .run(),
      )
      try {
        const migrated =
          part.type === "file"
            ? await ingestFilePart(manager, part, { localFiles: true })
            : part.type === "tool" && part.state.status === "completed"
              ? {
                  ...part,
                  state: {
                    ...part.state,
                    attachments: await Promise.all(
                      (part.state.attachments ?? []).map((file) =>
                        ingestFilePart(
                          manager,
                          { ...file, sessionID: row.session_id, messageID: row.message_id },
                          { localFiles: true },
                        ),
                      ),
                    ),
                  },
                }
              : part
        const { id, sessionID: sid, messageID, ...data } = migrated
        Database.transaction(
          (db) => {
            signal?.throwIfAborted()
            const latest = db.select().from(PartTable).where(eq(PartTable.id, row.id)).get()
            if (!latest || JSON.stringify(latest.data) !== JSON.stringify(row.data))
              throw new Error("Part changed during attachment migration")
            const files =
              migrated.type === "file"
                ? [migrated]
                : migrated.type === "tool" && migrated.state.status === "completed"
                  ? (migrated.state.attachments ?? [])
                  : []
            files
              .filter((file) => file.assetID)
              .forEach((file) =>
                manager.reference({
                  assetID: file.assetID!,
                  partID: row.id,
                  sessionID: row.session_id,
                  messageID: row.message_id,
                }),
              )
            db.update(PartTable).set({ data }).where(eq(PartTable.id, row.id)).run()
            db.update(AttachmentMigrationTable)
              .set({ migrated: data, status: "migrated", error: null, updated_at: Date.now() })
              .where(eq(AttachmentMigrationTable.part_id, row.id))
              .run()
          },
          { behavior: "immediate" },
        )
      } catch (error) {
        // Shutdown is resumable work, not a corrupt attachment. Keep pending and the old cursor.
        if (signal?.aborted) throw error
        Database.use((db) =>
          db
            .update(AttachmentMigrationTable)
            .set({
              status: "failed",
              error: error instanceof Error ? error.message : String(error),
              updated_at: Date.now(),
            })
            .where(eq(AttachmentMigrationTable.part_id, row.id))
            .run(),
        )
      }
      processed++
      bytes += size
      if (!sessionID)
        Database.use((db) =>
          db
            .update(AttachmentMigrationStateTable)
            .set({ cursor: row.id, updated_at: Date.now() })
            .where(eq(AttachmentMigrationStateTable.id, "v1"))
            .run(),
        )
    }
    return { processed, bytes, paused: false }
  }
  const retry = () =>
    Database.transaction((db) => {
      state()
      db.update(AttachmentMigrationTable)
        .set({ status: "pending", error: null })
        .where(eq(AttachmentMigrationTable.status, "failed"))
        .run()
      db.update(AttachmentMigrationStateTable)
        .set({ cursor: "", paused: 0, updated_at: Date.now() })
        .where(eq(AttachmentMigrationStateTable.id, "v1"))
        .run()
    })
  const rollback = async (partID: PartID) => {
    const row = Database.use((db) =>
      db.select().from(AttachmentMigrationTable).where(eq(AttachmentMigrationTable.part_id, partID)).get(),
    )
    if (!row || row.status === "rolled_back") return
    const part = Database.use((db) => db.select().from(PartTable).where(eq(PartTable.id, partID)).get())
    if (!part || JSON.stringify(part.data) !== JSON.stringify(row.migrated))
      throw new Error("Part changed after attachment migration")
    // Rollback restores the retained original, even if the new blob is unavailable.
    // Requiring the damaged asset here would prevent the recovery operation itself.
    Database.transaction(
      (db) => {
        const latest = db.select().from(PartTable).where(eq(PartTable.id, partID)).get()
        if (JSON.stringify(latest?.data) !== JSON.stringify(row.migrated))
          throw new Error("Part changed during rollback")
        db.update(PartTable).set({ data: row.original }).where(eq(PartTable.id, partID)).run()
        db.delete(AttachmentReferenceTable).where(eq(AttachmentReferenceTable.part_id, partID)).run()
        db.update(AttachmentMigrationTable)
          .set({ status: "rolled_back", updated_at: Date.now() })
          .where(eq(AttachmentMigrationTable.part_id, partID))
          .run()
      },
      { behavior: "immediate" },
    )
  }
  const runBatch = (sessionID?: SessionID, signal?: AbortSignal) =>
    Flock.withLock(`attachment-migration:${Database.Path}`, () => batch(sessionID, signal), { signal })
  return { runBatch, pause, resume, retry, rollback, state }
}
