import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"

export type SubmissionState =
  | "session_created"
  | "message_accepted"
  | "running"
  | "completed"
  | "failed"
  | "interrupted"
  | "aborted"

export const SidebarSubmissionTable = sqliteTable(
  "sidebar_submission",
  {
    id: text().primaryKey(),
    draft_id: text(),
    draft_revision: integer(),
    scope: text().notNull(),
    sidebar_project_id: text().notNull(),
    target_group_id: text(),
    directory: text().notNull(),
    first_message_id: text(),
    session_id: text(),
    message_id: text(),
    state: text().$type<SubmissionState>().notNull(),
    request_hash: text().notNull(),
    error_code: text(),
    time_created: integer().notNull(),
    time_updated: integer().notNull(),
  },
  (table) => [
    uniqueIndex("sidebar_submission_draft_revision_idx").on(table.draft_id, table.draft_revision),
    index("sidebar_submission_session_idx").on(table.session_id),
    index("sidebar_submission_time_created_idx").on(table.time_created),
  ],
)

export const SidebarMigrationTable = sqliteTable("sidebar_migration", {
  name: text().primaryKey(),
  state: text().$type<"pending" | "running" | "done" | "failed">().notNull(),
  cursor: text(),
  stats_json: text(),
  last_error: text(),
  started_at: integer(),
  completed_at: integer(),
  updated_at: integer().notNull(),
})
