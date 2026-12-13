import { and, eq, or } from "drizzle-orm"
import { Database } from "../storage/db"
import { Instance } from "../project/instance"
import { StudioHistoryTable } from "../studio/studio-history.sql"
import { AttachmentAssetTable } from "./attachment.sql"
import { attachmentRoot } from "./attachment-path"
import { attachmentHash, createAttachmentStore } from "./attachment-store"

/** History owns original/preview bytes independently of the deleted conversation. */
export async function openStudioHistoryAsset(
  input: { historyID: string; assetID: string },
  instance = Instance.current,
) {
  attachmentHash(input.assetID)
  const asset = Database.use((db) =>
    db
      .select({ asset: AttachmentAssetTable })
      .from(AttachmentAssetTable)
      .innerJoin(
        StudioHistoryTable,
        and(
          eq(StudioHistoryTable.directory, instance.directory),
          eq(StudioHistoryTable.id, input.historyID),
          or(
            eq(StudioHistoryTable.thumbnail_asset_id, AttachmentAssetTable.id),
            eq(StudioHistoryTable.url, `asset://${input.assetID}`),
            eq(StudioHistoryTable.thumbnail_url, `asset://${input.assetID}`),
          ),
        ),
      )
      .where(and(eq(AttachmentAssetTable.id, input.assetID), eq(AttachmentAssetTable.status, "ready")))
      .get(),
  )
  if (!asset) throw new Error("Attachment not found in Studio history")
  return {
    asset: asset.asset,
    content: await createAttachmentStore({ root: attachmentRoot() }).openRead(input.assetID),
  }
}
