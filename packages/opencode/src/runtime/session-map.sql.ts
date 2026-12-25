import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core"

/**
 * Shadow-session mapping between a DeepSeek Harness session and its OctoAgent
 * counterpart (phase 4).
 *
 * The DSH event log is the source of truth for conversation history; this table
 * only records which OctoAgent session identity, directory and agent a DSH
 * session belongs to, so the tool bridge, read models and the product layer can
 * resolve a DSH session without guessing.
 */
export const RuntimeSessionMapTable = sqliteTable(
  "runtime_session_map",
  {
    dsh_session_id: text().notNull().primaryKey(),
    octo_session_id: text().notNull(),
    directory: text().notNull(),
    agent: text(),
    /**
     * Product-only Studio mode (M11-0-5 / R-165). DSH has no board concept,
     * so the product keeps the mode next to the session mapping.
     */
    studio_mode: text().$type<"conversation" | "board">(),
    /**
     * Product workspace selected when the session was created (M11-0-5 / R-165).
     * A DSH session has no in-tree Session row, so the mapping is its durable
     * home for the selected workspace.
     */
    workspace_id: text(),
    title: text(),
    /**
     * DSH parent session of a delegated child session. Plan authorization walks
     * this chain so a subagent may act on the steps its parent delegated
     * (eleventh review M1 / B03).
     */
    parent_dsh_session_id: text(),
    /**
     * DSH session origin (`subagent`, `fork`, ...). Kept next to the parent edge
     * so a cold instance still distinguishes delegation from a fork after the
     * runtime is stopped.
     */
    origin: text(),
    /**
     * DSH agent preset the session's agent was composed from (M9-15). A
     * delegated child runs under the preset it was delegated to, and the preset
     * id is the OctoAgent agent name, so approvals and the tool bridge resolve
     * the child's rules from it instead of the default agent's.
     */
    agent_preset: text(),
    /** Provider/model route the session's turns really run on (M8-07). */
    provider: text(),
    model: text(),
    /**
     * M13 execution engine bound to this root session. `native` uses DSH Goal,
     * Teams, Subagent and Jobs; `legacy` keeps the product TaskPlan adapter.
     * Absent rows from before M13 are treated as `legacy` (the migration
     * backfills them), so an old session never silently changes engine.
     */
    engine: text().$type<"native" | "legacy">(),
    created_at: integer().notNull(),
    updated_at: integer().notNull(),
    migrated: integer({ mode: "boolean" }).notNull().default(false),
    /**
     * The session has produced a durable event log at least once (B12). A
     * `session/not-found` on a materialized session means its history is gone,
     * which must surface as a diagnosable error instead of an empty page.
     */
    materialized: integer({ mode: "boolean" }).notNull().default(false),
  },
  (table) => [index("runtime_session_map_octo_idx").on(table.octo_session_id)],
)
