import { eq } from "drizzle-orm"
import { Database } from "@/storage/db"
import { RuntimeSessionMapTable } from "./session-map.sql"

export type RuntimeSessionMapping = {
  dshSessionID: string
  octoSessionID: string
  directory: string
  agent?: string
  title?: string
  createdAt: number
  updatedAt: number
  migrated: boolean
}

const toMapping = (row: typeof RuntimeSessionMapTable.$inferSelect): RuntimeSessionMapping => ({
  dshSessionID: row.dsh_session_id,
  octoSessionID: row.octo_session_id,
  directory: row.directory,
  ...(row.agent === null ? {} : { agent: row.agent }),
  ...(row.title === null ? {} : { title: row.title }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  migrated: row.migrated,
})

/**
 * Shadow-session mapping between DeepSeek Harness sessions and OctoAgent
 * sessions (phase 4). The DSH event log stays the source of truth for history;
 * this store only resolves identities, directory and agent for the tool bridge,
 * read models and the product layer.
 */
export const RuntimeSessionMap = {
  upsert(input: Omit<RuntimeSessionMapping, "createdAt" | "updatedAt"> & { createdAt?: number }) {
    const now = Date.now()
    Database.use((db) =>
      db
        .insert(RuntimeSessionMapTable)
        .values({
          dsh_session_id: input.dshSessionID,
          octo_session_id: input.octoSessionID,
          directory: input.directory,
          agent: input.agent ?? null,
          title: input.title ?? null,
          created_at: input.createdAt ?? now,
          updated_at: now,
          migrated: input.migrated,
        })
        .onConflictDoUpdate({
          target: RuntimeSessionMapTable.dsh_session_id,
          set: {
            octo_session_id: input.octoSessionID,
            directory: input.directory,
            agent: input.agent ?? null,
            title: input.title ?? null,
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

  remove(dshSessionID: string) {
    Database.use((db) => db.delete(RuntimeSessionMapTable).where(eq(RuntimeSessionMapTable.dsh_session_id, dshSessionID)).run())
  },
}

export * as RuntimeSessionMapModule from "./session-map"
