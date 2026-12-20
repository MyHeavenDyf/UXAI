import { sql } from "drizzle-orm"
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"
import { Timestamps } from "../storage/schema.sql"
import type { ProjectID } from "../project/schema"

export const SidebarProjectTable = sqliteTable(
  "sidebar_project",
  {
    id: text().primaryKey(),
    kind: text().$type<"default" | "linked">().notNull(),
    base_project_id: text().$type<ProjectID>().notNull(),
    display_name: text(),
    pinned: integer().notNull().default(0),
    position: integer().notNull().default(0),
    hidden_at: integer(),
    ...Timestamps,
  },
  (table) => [
    index("sidebar_project_kind_hidden_pinned_position_idx").on(
      table.kind,
      table.hidden_at,
      table.pinned,
      table.position,
    ),
    uniqueIndex("sidebar_project_default_idx")
      .on(table.kind)
      .where(sql`${table.kind} = 'default'`),
  ],
)

export const SidebarProjectPathTable = sqliteTable(
  "sidebar_project_path",
  {
    sidebar_project_id: text()
      .notNull()
      .references(() => SidebarProjectTable.id, { onDelete: "cascade" }),
    path: text().notNull(),
    path_key: text().notNull(),
    is_primary: integer().notNull().default(0),
    time_created: integer()
      .notNull()
      .$default(() => Date.now()),
  },
  (table) => [
    primaryKey({ columns: [table.sidebar_project_id, table.path_key] }),
    index("sidebar_project_path_path_key_idx").on(table.path_key),
    index("sidebar_project_path_project_primary_idx").on(table.sidebar_project_id, table.is_primary),
    uniqueIndex("sidebar_project_path_primary_idx")
      .on(table.sidebar_project_id)
      .where(sql`${table.is_primary} = 1`),
  ],
)
