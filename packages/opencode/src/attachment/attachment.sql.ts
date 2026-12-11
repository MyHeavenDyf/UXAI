import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"
import { SessionTable, MessageTable, PartTable } from "../session/session.sql"

export const AttachmentAssetTable = sqliteTable(
  "attachment_asset",
  {
    id: text().primaryKey(),
    sha256: text().notNull(),
    mime: text().notNull(),
    size: integer().notNull(),
    storage_key: text().notNull(),
    extension: text().notNull(),
    status: text({ enum: ["pending", "ready", "failed"] }).notNull(),
    created_at: integer().notNull(),
    updated_at: integer().notNull(),
  },
  (table) => [uniqueIndex("attachment_asset_sha256_idx").on(table.sha256)],
)

export const AttachmentReferenceTable = sqliteTable(
  "attachment_reference",
  {
    id: text().primaryKey(),
    asset_id: text()
      .notNull()
      .references(() => AttachmentAssetTable.id, { onDelete: "restrict" }),
    session_id: text()
      .$type<typeof SessionTable.$inferSelect.id>()
      .notNull()
      .references(() => SessionTable.id, { onDelete: "cascade" }),
    message_id: text()
      .$type<typeof MessageTable.$inferSelect.id>()
      .notNull()
      .references(() => MessageTable.id, { onDelete: "cascade" }),
    part_id: text()
      .$type<typeof PartTable.$inferSelect.id>()
      .notNull()
      .references(() => PartTable.id, { onDelete: "cascade" }),
    created_at: integer().notNull(),
  },
  (table) => [
    index("attachment_reference_asset_idx").on(table.asset_id),
    index("attachment_reference_session_idx").on(table.session_id),
    uniqueIndex("attachment_reference_part_asset_idx").on(table.part_id, table.asset_id),
  ],
)

/** Upload grants bridge the interval between an authorized upload and its first message Part. */
export const AttachmentUploadTable = sqliteTable(
  "attachment_upload",
  {
    id: text().primaryKey(),
    asset_id: text()
      .notNull()
      .references(() => AttachmentAssetTable.id, { onDelete: "cascade" }),
    session_id: text()
      .$type<typeof SessionTable.$inferSelect.id>()
      .notNull()
      .references(() => SessionTable.id, { onDelete: "cascade" }),
    created_at: integer().notNull(),
  },
  (table) => [uniqueIndex("attachment_upload_asset_session_idx").on(table.asset_id, table.session_id)],
)
