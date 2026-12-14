import { eq } from "drizzle-orm"
import { Database } from "@/storage/db"
import { RuntimeSessionMetaTable } from "./session-meta.sql"

export type SessionMeta = {
  dshSessionID: string
  pinned: boolean
  archivedAt?: number
  sortOrder: number
  updatedAt: number
}

const toMeta = (row: typeof RuntimeSessionMetaTable.$inferSelect): SessionMeta => ({
  dshSessionID: row.dsh_session_id,
  pinned: row.pinned === 1,
  ...(row.archived_at === null ? {} : { archivedAt: row.archived_at }),
  sortOrder: row.sort_order,
  updatedAt: row.updated_at,
})

/** Product-side archive/pin/sort metadata for DSH sessions. */
export const SessionMeta = {
  get(dshSessionID: string) {
    const row = Database.use((db) =>
      db.select().from(RuntimeSessionMetaTable).where(eq(RuntimeSessionMetaTable.dsh_session_id, dshSessionID)).get(),
    )
    return row ? toMeta(row) : undefined
  },

  list() {
    return Database.use((db) => db.select().from(RuntimeSessionMetaTable).all()).map(toMeta)
  },

  upsert(
    dshSessionID: string,
    patch: { pinned?: boolean; archivedAt?: number | null; sortOrder?: number },
  ) {
    const current = SessionMeta.get(dshSessionID)
    const next = {
      dsh_session_id: dshSessionID,
      pinned: patch.pinned === undefined ? (current?.pinned ? 1 : 0) : patch.pinned ? 1 : 0,
      archived_at:
        patch.archivedAt === undefined ? (current?.archivedAt ?? null) : patch.archivedAt === null ? null : patch.archivedAt,
      sort_order: patch.sortOrder === undefined ? (current?.sortOrder ?? 0) : patch.sortOrder,
      updated_at: Date.now(),
    }
    Database.use((db) =>
      db
        .insert(RuntimeSessionMetaTable)
        .values(next)
        .onConflictDoUpdate({
          target: RuntimeSessionMetaTable.dsh_session_id,
          set: { pinned: next.pinned, archived_at: next.archived_at, sort_order: next.sort_order, updated_at: next.updated_at },
        })
        .run(),
    )
    return SessionMeta.get(dshSessionID)!
  },

  remove(dshSessionID: string) {
    Database.use((db) =>
      db.delete(RuntimeSessionMetaTable).where(eq(RuntimeSessionMetaTable.dsh_session_id, dshSessionID)).run(),
    )
  },
}

export * as RuntimeSessionMeta from "./session-meta"
