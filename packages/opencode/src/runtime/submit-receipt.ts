import { and, eq, lt, ne } from "drizzle-orm"
import { Database } from "@/storage/db"
import { SubmitReceiptTable } from "./submit-receipt.sql"

export type StoredReceipt = { hash: string; receipt: unknown }

export const PENDING_RECEIPT = { pending: true } as const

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

  /**
   * Reserve the key **before** the runtime enqueue. A crash between the enqueue
   * and the receipt write leaves this placeholder; a retry must not enqueue the
   * turn a second time (it reports `pending` instead).
   */
  /**
   * Reserve the key. Returns true only when this caller inserted the row, which
   * makes the enqueue exclusive across processes (sixth review P1-04/R-54).
   */
  begin(sessionID: string, key: string, hash: string) {
    // Placeholders can be left behind by a crash; expire them with the receipts.
    SubmitReceiptStore.prune(10 * 60_000)
    return Database.transaction(
      (tx) => {
        const existing = tx
          .select({ key: SubmitReceiptTable.key })
          .from(SubmitReceiptTable)
          .where(and(eq(SubmitReceiptTable.session_id, sessionID), eq(SubmitReceiptTable.key, key)))
          .get()
        if (existing) return false
        tx.insert(SubmitReceiptTable)
          .values({
            session_id: sessionID,
            key,
            payload_hash: hash,
            receipt: JSON.stringify(PENDING_RECEIPT),
            created_at: Date.now(),
          })
          .run()
        return true
      },
      { behavior: "immediate" },
    )
  },

  commit(sessionID: string, key: string, hash: string, receipt: unknown) {
    SubmitReceiptStore.set(sessionID, key, hash, receipt)
  },

  clear(sessionID: string, key: string) {
    Database.use((db) =>
      db
        .delete(SubmitReceiptTable)
        .where(and(eq(SubmitReceiptTable.session_id, sessionID), eq(SubmitReceiptTable.key, key)))
        .run(),
    )
  },

  /**
   * Drop **committed** receipts older than the TTL. A pending placeholder is
   * never expired automatically: it marks a submission that may already be
   * queued, and re-enabling the key would risk a duplicate turn.
   */
  prune(ttlMs: number) {
    Database.use((db) =>
      db
        .delete(SubmitReceiptTable)
        .where(
          and(
            lt(SubmitReceiptTable.created_at, Date.now() - ttlMs),
            ne(SubmitReceiptTable.receipt, JSON.stringify(PENDING_RECEIPT)),
          ),
        )
        .run(),
    )
  },
}

export * as SubmitReceipt from "./submit-receipt"
