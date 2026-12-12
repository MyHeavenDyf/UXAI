import { and, eq, gt, lt, or, sql } from "drizzle-orm"
import { Flock } from "@opencode-ai/core/util/flock"
import { Database } from "../storage/db"
import { PartTable } from "../session/session.sql"
import { StudioHistoryTable } from "../studio/studio-history.sql"
import { StudioGenerationTable } from "../studio/studio-generation.sql"
import { AttachmentAssetTable, AttachmentReferenceTable, AttachmentUploadTable } from "./attachment.sql"
import { createAttachmentStore } from "./attachment-store"

/** Recoverable GC: managed blobs move to quarantine, never permanently unlink user bytes. */
export function createAttachmentGC(input: { root: string; graceMs?: number }) {
  const store = createAttachmentStore(input)
  const protectedAsset = (assetID: string, cutoff: number) =>
    Database.use((db) => {
      if (db.select().from(AttachmentReferenceTable).where(eq(AttachmentReferenceTable.asset_id, assetID)).get())
        return true
      // Studio history intentionally outlives its session. Its original and preview remain owners
      // even after message references and upload grants have been removed by FK cascades.
      if (
        db
          .select({ id: StudioHistoryTable.id })
          .from(StudioHistoryTable)
          .where(
            or(
              eq(StudioHistoryTable.url, `asset://${assetID}`),
              eq(StudioHistoryTable.thumbnail_url, `asset://${assetID}`),
              eq(StudioHistoryTable.thumbnail_asset_id, assetID),
            ),
          )
          .get()
      )
        return true
      // A generation can own inputs/results before a completed result is materialized in history.
      if (
        db
          .select({ id: StudioGenerationTable.id })
          .from(StudioGenerationTable)
          .where(
            sql`
          EXISTS (SELECT 1 FROM json_tree(${StudioGenerationTable.request}) WHERE key IN ('assetID', 'url', 'thumbnailUrl') AND (value = ${assetID} OR value = ${`asset://${assetID}`}))
          OR EXISTS (SELECT 1 FROM json_tree(${StudioGenerationTable.result}) WHERE key IN ('assetID', 'thumbnailAssetID', 'url', 'thumbnailUrl') AND (value = ${assetID} OR value = ${`asset://${assetID}`}))
        `,
          )
          .get()
      )
        return true
      if (
        db
          .select()
          .from(AttachmentUploadTable)
          .where(
            and(eq(AttachmentUploadTable.asset_id, assetID), sql`${AttachmentUploadTable.created_at} >= ${cutoff}`),
          )
          .get()
      )
        return true
      // Re-check the actual document, even if its derived reference index is missing.
      return !!db
        .select({ id: PartTable.id })
        .from(PartTable)
        .where(
          sql`EXISTS (SELECT 1 FROM json_tree(${PartTable.data}) WHERE key IN ('assetID', 'url') AND (value = ${assetID} OR value = ${`asset://${assetID}`}))`,
        )
        .get()
    })
  const collect = (options: { dryRun?: boolean; now?: number } = {}) =>
    Flock.withLock(`attachment-gc:${Database.Path}`, async () => {
      const cutoff = (options.now ?? Date.now()) - (input.graceMs ?? 7 * 24 * 60 * 60 * 1000)
      function* rows() {
        let cursor = ""
        while (true) {
          const page = Database.use((db) =>
            db
              .select()
              .from(AttachmentAssetTable)
              .where(
                and(
                  eq(AttachmentAssetTable.status, "ready"),
                  lt(AttachmentAssetTable.updated_at, cutoff),
                  gt(AttachmentAssetTable.id, cursor),
                ),
              )
              .orderBy(AttachmentAssetTable.id)
              .limit(100)
              .all(),
          )
          if (!page.length) return
          cursor = page[page.length - 1]!.id
          yield* page
          if (page.length < 100) return
        }
      }
      const candidates: string[] = []
      for (const asset of rows()) {
        if (candidates.length >= 100) break
        const reserved = Database.transaction(
          (db) => {
            if (protectedAsset(asset.id, cutoff)) return false
            if (options.dryRun !== false) return true
            return (
              db
                .update(AttachmentAssetTable)
                .set({ status: "pending" })
                .where(and(eq(AttachmentAssetTable.id, asset.id), eq(AttachmentAssetTable.status, "ready")))
                .returning({ id: AttachmentAssetTable.id })
                .get() !== undefined
            )
          },
          { behavior: "immediate" },
        )
        if (!reserved) continue
        candidates.push(asset.id)
        if (options.dryRun !== false) continue
        await store.quarantine(asset.id)
        if (protectedAsset(asset.id, cutoff)) {
          await store.restore(asset.id)
          Database.use((db) =>
            db.update(AttachmentAssetTable).set({ status: "ready" }).where(eq(AttachmentAssetTable.id, asset.id)).run(),
          )
          continue
        }
        Database.use((db) =>
          db
            .update(AttachmentAssetTable)
            .set({ status: "failed", updated_at: Date.now() })
            .where(eq(AttachmentAssetTable.id, asset.id))
            .run(),
        )
      }
      return candidates
    })
  const restore = async (assetID: string) => {
    await store.restore(assetID)
    Database.use((db) =>
      db
        .update(AttachmentAssetTable)
        .set({ status: "ready", updated_at: Date.now() })
        .where(eq(AttachmentAssetTable.id, assetID))
        .run(),
    )
  }
  const recover = () =>
    Flock.withLock(`attachment-gc:${Database.Path}`, async () => {
      const pending = Database.use((db) =>
        db.select().from(AttachmentAssetTable).where(eq(AttachmentAssetTable.status, "pending")).limit(100).all(),
      )
      const recovered: string[] = []
      const failed: { id: string; error: string }[] = []
      for (const asset of pending) {
        try {
          await store.read(asset.id).catch(() => store.restore(asset.id))
          Database.use((db) =>
            db
              .update(AttachmentAssetTable)
              .set({ status: "ready", updated_at: Date.now() })
              .where(eq(AttachmentAssetTable.id, asset.id))
              .run(),
          )
          recovered.push(asset.id)
        } catch (error) {
          failed.push({ id: asset.id, error: error instanceof Error ? error.message : String(error) })
        }
      }
      return { recovered, failed }
    })
  return { collect, restore, recover }
}
