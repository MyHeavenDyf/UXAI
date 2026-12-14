import { and, eq, lt } from "drizzle-orm"
import { Database } from "@/storage/db"
import { SubmitReceiptTable } from "./submit-receipt.sql"

export type StoredReceipt = { hash: string; receipt: unknown }

export const SubmitReceiptStore = {
  get(sessionID: string, key: string): StoredReceipt | undefined {
    const row = Database.use((db) =>
      db
        .select()
        .from(SubmitReceiptTable)
        .where(and(eq(SubmitReceiptTable.session_id, sessionID), eq(SubmitReceiptTable.key, key)))
        .get(),
    )
    if (!row) return undefined
    return { hash: row.payload_hash, receipt: JSON.parse(row.receipt) as unknown }
  },

  set(sessionID: string, key: string, hash: string, receipt: unknown) {
    Database.use((db) =>
      db
        .insert(SubmitReceiptTable)
        .values({
          session_id: sessionID,
          key,
          payload_hash: hash,
          receipt: JSON.stringify(receipt ?? null),
          created_at: Date.now(),
        })
        .onConflictDoUpdate({
          target: [SubmitReceiptTable.session_id, SubmitReceiptTable.key],
          set: { payload_hash: hash, receipt: JSON.stringify(receipt ?? null), created_at: Date.now() },
        })
        .run(),
    )
  },

  /** Drop receipts older than the TTL so the table stays bounded. */
  prune(ttlMs: number) {
    Database.use((db) => db.delete(SubmitReceiptTable).where(lt(SubmitReceiptTable.created_at, Date.now() - ttlMs)).run())
  },
}

export * as SubmitReceipt from "./submit-receipt"
