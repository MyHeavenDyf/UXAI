import { and, eq, isNull } from "drizzle-orm"
import { Database } from "@/storage/db"
import { RuntimeSessionMapTable } from "./session-map.sql"

export type RuntimeSessionMapping = {
  dshSessionID: string
  octoSessionID: string
  directory: string
  agent?: string
  studioMode?: "conversation" | "board"
  workspaceID?: string
  title?: string
  /** DSH session that delegated to this one, when it is a child session. */
  parentDSHSessionID?: string
  /** DSH session origin (`subagent`, `fork`, ...), kept for cold identity reads. */
  origin?: string
  /**
   * DSH agent preset the session's agent was composed from (M9-15). The preset
   * id is the OctoAgent agent name the session was delegated to.
   */
  agentPreset?: string
  /** Provider/model route the session's turns really run on (M8-07). */
  provider?: string
  model?: string
  /** M13 execution engine bound to this root session. */
  engine?: "native" | "legacy"
  createdAt: number
  updatedAt: number
  migrated: boolean
  /** True once the session has produced a durable event log (B12). */
  materialized: boolean
}

const toMapping = (row: typeof RuntimeSessionMapTable.$inferSelect): RuntimeSessionMapping => ({
  dshSessionID: row.dsh_session_id,
  octoSessionID: row.octo_session_id,
  directory: row.directory,
  ...(row.agent === null ? {} : { agent: row.agent }),
  ...(row.studio_mode === null || row.studio_mode === undefined ? {} : { studioMode: row.studio_mode }),
  ...(row.workspace_id === null || row.workspace_id === undefined ? {} : { workspaceID: row.workspace_id }),
  ...(row.title === null ? {} : { title: row.title }),
  ...(row.parent_dsh_session_id === null || row.parent_dsh_session_id === undefined
    ? {}
    : { parentDSHSessionID: row.parent_dsh_session_id }),
  ...(row.origin === null || row.origin === undefined ? {} : { origin: row.origin }),
  ...(row.agent_preset === null || row.agent_preset === undefined ? {} : { agentPreset: row.agent_preset }),
  ...(row.provider === null || row.provider === undefined ? {} : { provider: row.provider }),
  ...(row.model === null || row.model === undefined ? {} : { model: row.model }),
  ...(row.engine === null || row.engine === undefined ? {} : { engine: row.engine }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  migrated: row.migrated,
  materialized: row.materialized,
})

/**
 * Shadow-session mapping between DeepSeek Harness sessions and OctoAgent
 * sessions (phase 4). The DSH event log stays the source of truth for history;
 * this store only resolves identities, directory and agent for the tool bridge,
 * read models and the product layer.
 */
export const RuntimeSessionMap = {
  upsert(input: Omit<RuntimeSessionMapping, "createdAt" | "updatedAt" | "materialized"> & { createdAt?: number; materialized?: boolean }) {
    const now = Date.now()
    Database.use((db) =>
      db
        .insert(RuntimeSessionMapTable)
        .values({
          dsh_session_id: input.dshSessionID,
          octo_session_id: input.octoSessionID,
          directory: input.directory,
          agent: input.agent ?? null,
          studio_mode: input.studioMode ?? null,
          workspace_id: input.workspaceID ?? null,
          title: input.title ?? null,
          parent_dsh_session_id: input.parentDSHSessionID ?? null,
          origin: input.origin ?? null,
          agent_preset: input.agentPreset ?? null,
          provider: input.provider ?? null,
          model: input.model ?? null,
          engine: input.engine ?? null,
          created_at: input.createdAt ?? now,
          updated_at: now,
          migrated: input.migrated,
          materialized: input.materialized ?? false,
        })
        .onConflictDoUpdate({
          target: RuntimeSessionMapTable.dsh_session_id,
          set: {
            octo_session_id: input.octoSessionID,
            directory: input.directory,
            // Optional fields are replaced only when the caller names them: a
            // rename that writes no parent must not cut the delegation chain
            // plan authorization walks (M8 B-02).
            ...(input.agent === undefined ? {} : { agent: input.agent }),
            ...(input.studioMode === undefined ? {} : { studio_mode: input.studioMode }),
            ...(input.workspaceID === undefined ? {} : { workspace_id: input.workspaceID }),
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.parentDSHSessionID === undefined ? {} : { parent_dsh_session_id: input.parentDSHSessionID }),
            ...(input.origin === undefined ? {} : { origin: input.origin }),
            ...(input.agentPreset === undefined ? {} : { agent_preset: input.agentPreset }),
            ...(input.provider === undefined ? {} : { provider: input.provider }),
            ...(input.model === undefined ? {} : { model: input.model }),
            ...(input.engine === undefined ? {} : { engine: input.engine }),
            updated_at: now,
            migrated: input.migrated,
          },
        })
        .run(),
    )
  },

  get(dshSessionID: string) {
    const row = Database.use((db) =>
      db.select().from(RuntimeSessionMapTable).where(eq(RuntimeSessionMapTable.dsh_session_id, dshSessionID)).get(),
    )
    return row ? toMapping(row) : undefined
  },

  byOctoSession(octoSessionID: string) {
    const row = Database.use((db) =>
      db.select().from(RuntimeSessionMapTable).where(eq(RuntimeSessionMapTable.octo_session_id, octoSessionID)).get(),
    )
    return row ? toMapping(row) : undefined
  },

  list() {
    return Database.use((db) => db.select().from(RuntimeSessionMapTable).all()).map(toMapping)
  },

  /**
   * Resolve a session id that may be either a DSH id or a product id. Returns
   * undefined when the id is unknown to either side, so callers can fail
   * closed instead of guessing.
   */
  resolve(sessionID: string | undefined) {
    if (!sessionID) return undefined
    return RuntimeSessionMap.get(sessionID) ?? RuntimeSessionMap.byOctoSession(sessionID)
  },

  /**
   * DSH session ids from `dshSessionID` up to the root, excluding itself.
   * Bounded so a corrupted parent chain can never loop.
   */
  ancestry(dshSessionID: string | undefined, maxDepth = 32) {
    const chain: string[] = []
    const seen = new Set<string>()
    let current = dshSessionID === undefined ? undefined : RuntimeSessionMap.resolve(dshSessionID)?.parentDSHSessionID
    while (current && chain.length < maxDepth && !seen.has(current)) {
      seen.add(current)
      chain.push(current)
      current = RuntimeSessionMap.resolve(current)?.parentDSHSessionID
    }
    return chain
  },

  /**
   * Bind the execution engine once. An existing binding is never replaced:
   * restart, reload, model switches and feature-flag changes must not move an
   * already-bound root to the other engine (M13 3.1). Returns the stored value.
   */
  bindEngine(dshSessionID: string, engine: "native" | "legacy") {
    Database.use((db) =>
      db
        .update(RuntimeSessionMapTable)
        .set({ engine, updated_at: Date.now() })
        .where(and(eq(RuntimeSessionMapTable.dsh_session_id, dshSessionID), isNull(RuntimeSessionMapTable.engine)))
        .run(),
    )
    return RuntimeSessionMap.get(dshSessionID)?.engine
  },

  /** Record that the session has a durable event log (B12). */
  markMaterialized(dshSessionID: string) {
    const current = RuntimeSessionMap.get(dshSessionID)
    if (!current || current.materialized) return
    Database.use((db) =>
      db
        .update(RuntimeSessionMapTable)
        .set({ materialized: true, updated_at: Date.now() })
        .where(eq(RuntimeSessionMapTable.dsh_session_id, dshSessionID))
        .run(),
    )
  },

  /**
   * Record the provider/model route a session's turns really run on (M8-07).
   * A recovered plan is continued on this route instead of a default one.
   *
   * M10-A-8: an update that matched no row used to be a silent no-op, so a
   * caller could believe a route was recorded while a later recovery found
   * none. An unknown session is now an error.
   */
  setRoute(dshSessionID: string, route: { provider: string; model: string }) {
    const updated = Database.use((db) =>
      db
        .update(RuntimeSessionMapTable)
        .set({ provider: route.provider, model: route.model, updated_at: Date.now() })
        .where(eq(RuntimeSessionMapTable.dsh_session_id, dshSessionID))
        .returning({ id: RuntimeSessionMapTable.dsh_session_id })
        .all(),
    )
    if (updated.length === 0) throw new Error(`cannot record the route of unknown session ${dshSessionID}`)
  },

  /**
   * Record the DSH agent preset a session's agent was composed from (M9-15).
   * Approvals, the tool bridge and the MCP list resolve a delegated child's
   * rules from it instead of falling back to the default agent.
   *
   * M10-A-8: an unknown session is an error instead of a silent no-op — a
   * preset that was never recorded would let a child run under the default
   * agent's rules.
   */
  setAgentPreset(dshSessionID: string, preset: string) {
    const updated = Database.use((db) =>
      db
        .update(RuntimeSessionMapTable)
        .set({ agent_preset: preset, updated_at: Date.now() })
        .where(eq(RuntimeSessionMapTable.dsh_session_id, dshSessionID))
        .returning({ id: RuntimeSessionMapTable.dsh_session_id })
        .all(),
    )
    if (updated.length === 0) throw new Error(`cannot record the agent preset of unknown session ${dshSessionID}`)
  },

  remove(dshSessionID: string) {
    Database.use((db) => db.delete(RuntimeSessionMapTable).where(eq(RuntimeSessionMapTable.dsh_session_id, dshSessionID)).run())
  },
}

/**
 * The OctoAgent agent whose rules govern a DSH session (M9-15).
 *
 * A delegated child runs under the DSH agent preset it was delegated to — the
 * preset id is the OctoAgent agent name — so that preset decides, even when
 * the product never listed the child. A product session keeps the agent the
 * product chose for it; the recorded preset is the fallback.
 *
 * `undefined` means "no name recorded": the caller then uses the default
 * agent. A name that is recorded but not configured must be **refused** by
 * the caller, never treated as "no rules".
 */
export function governedAgent(mapping: RuntimeSessionMapping): string | undefined {
  const delegated = mapping.parentDSHSessionID !== undefined
  return delegated ? (mapping.agentPreset ?? mapping.agent) : (mapping.agent ?? mapping.agentPreset)
}

export * as RuntimeSessionMapModule from "./session-map"
