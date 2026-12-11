import { integer, sqliteTable, text, index } from "drizzle-orm/sqlite-core"
import { PartTable } from "../session/session.sql"

export const AttachmentMigrationTable = sqliteTable(
  "attachment_migration",
  {
    part_id: text().$type<typeof PartTable.$inferSelect.id>().primaryKey(),
    original: text({ mode: "json" }).$type<typeof PartTable.$inferSelect.data>().notNull(),
    migrated: text({ mode: "json" }).$type<typeof PartTable.$inferSelect.data>(),
    status: text({ enum: ["pending", "migrated", "failed", "rolled_back"] }).notNull(),
    error: text(),
    version: integer().notNull().default(1),
    updated_at: integer().notNull(),
  },
  (table) => [index("attachment_migration_status_idx").on(table.status)],
)

export const AttachmentMigrationStateTable = sqliteTable("attachment_migration_state", {
  id: text().primaryKey(),
  cursor: text().notNull().default(""),
  paused: integer().notNull().default(0),
  updated_at: integer().notNull(),
})
