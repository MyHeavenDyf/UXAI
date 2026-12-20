import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"
import { SessionTable } from "../session/session.sql"
import { SessionGroupTable } from "../session/session-group.sql"
import { SidebarProjectTable } from "./project.sql"
import { Timestamps } from "../storage/schema.sql"
import type { SidebarScope } from "./scope"

export const SidebarDraftTable = sqliteTable(
  "sidebar_draft",
  {
    id: text().primaryKey(),
    scope: text().$type<SidebarScope>().notNull(),
    sidebar_project_id: text().references(() => SidebarProjectTable.id, { onDelete: "set null" }),
    group_id: text().references(() => SessionGroupTable.id, { onDelete: "set null" }),
    session_id: text().references(() => SessionTable.id, { onDelete: "cascade" }),
    content_json: text().notNull(),
    preview_text: text().notNull(),
    content_version: integer().notNull().default(1),
    revision: integer().notNull().default(1),
    non_empty: integer().notNull().default(1),
    legacy_key: text(),
    pending_submission_id: text(),
    ...Timestamps,
  },
  (table) => [
    index("sidebar_draft_scope_project_group_non_empty_idx").on(
      table.scope,
      table.sidebar_project_id,
      table.group_id,
      table.non_empty,
    ),
    uniqueIndex("sidebar_draft_session_idx").on(table.session_id),
    uniqueIndex("sidebar_draft_legacy_key_idx").on(table.legacy_key),
    index("sidebar_draft_pending_submission_idx").on(table.pending_submission_id),
  ],
)

export const SidebarDraftAttachmentTable = sqliteTable(
  "sidebar_draft_attachment",
  {
    id: text().primaryKey(),
    draft_id: text()
      .notNull()
      .references(() => SidebarDraftTable.id, { onDelete: "cascade" }),
    position: integer().notNull().default(0),
    filename: text().notNull(),
    mime: text(),
    size: integer().notNull(),
    kind: text(),
    source: text().notNull(),
    storage_key: text().notNull(),
    original_path: text(),
    created_at: integer().notNull(),
  },
  (table) => [index("sidebar_draft_attachment_draft_position_idx").on(table.draft_id, table.position)],
)
