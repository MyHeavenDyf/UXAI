import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import type { Permission } from "@/permission"
import type { ModelID, ProviderID } from "@/provider/schema"
import type { SessionID } from "@/session/schema"
import { Timestamps } from "@/storage/schema.sql"
import type { ScheduleID, ScheduleRunID } from "./schema"
import type { ScheduleSpec } from "./cron"

export type ScheduleKind = "once" | "daily" | "weekly" | "monthly" | "interval" | "cron"
export type ScheduleSource = "agent" | "user"
export type ScheduleStatus = "enabled" | "paused"
export type ScheduleRunStatus = "running" | "success" | "error" | "skipped"

export const ScheduleTaskTable = sqliteTable(
  "schedule_task",
  {
    id: text().$type<ScheduleID>().primaryKey(),
    directory: text().notNull(),
    name: text(),
    prompt: text().notNull(),
    schedule_kind: text().$type<ScheduleKind>().notNull(),
    // Structured spec JSON: once {run_at} | daily {time} | weekly {days,time} | monthly {day,time}
    schedule: text({ mode: "json" }).$type<ScheduleSpec>().notNull(),
    timezone: text(),
    session_target: text().$type<"isolated">().notNull().default("isolated"),
    source: text().$type<ScheduleSource>().notNull(),
    source_session_id: text().$type<SessionID>(),
    // Frozen permission snapshot captured at creation time. Scheduled runs are
    // headless, so this must never allow interactive permissions.
    permission: text({ mode: "json" }).$type<Permission.Ruleset>(),
    agent: text(),
    model: text({ mode: "json" }).$type<{ providerID: ProviderID; modelID: ModelID; variant?: string }>(),
    status: text().$type<ScheduleStatus>().notNull().default("enabled"),
    next_run_at: integer().notNull(),
    last_run_at: integer(),
    expires_at: integer(),
    timeout_ms: integer().notNull().default(900_000),
    ...Timestamps,
  },
  (table) => [
    index("schedule_task_directory_status_next_idx").on(table.directory, table.status, table.next_run_at),
  ],
)

// session_id is intentionally NOT a foreign key: sessions can be deleted by
// the user while run history should stay for auditing.
// task_id likewise carries no FK: deleting a task keeps its run rows (and the
// sessions they reference) as the execution audit trail.
export const ScheduleRunTable = sqliteTable(
  "schedule_run",
  {
    id: text().$type<ScheduleRunID>().primaryKey(),
    task_id: text().$type<ScheduleID>().notNull(),
    session_id: text().$type<SessionID>(),
    status: text().$type<ScheduleRunStatus>().notNull(),
    error: text(),
    started_at: integer().notNull(),
    finished_at: integer(),
    // Pid of the worker process that claimed the run. A "running" row whose
    // owner pid no longer exists belongs to a crashed/killed process and can
    // be reaped immediately instead of waiting out timeout_ms + grace; rows
    // from older builds carry null and keep the time-based rule.
    owner_pid: integer(),
    ...Timestamps,
  },
  (table) => [
    index("schedule_run_task_id_idx").on(table.task_id),
    index("schedule_run_task_status_idx").on(table.task_id, table.status),
  ],
)
