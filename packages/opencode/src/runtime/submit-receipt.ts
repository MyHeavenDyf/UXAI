import { and, eq, lt, ne } from "drizzle-orm"
import { Database } from "@/storage/db"
import { SubmitReceiptTable } from "./submit-receipt.sql"

export type StoredReceipt = { hash: string; receipt: unknown }

export const PENDING_RECEIPT = { pending: true } as const

/**
 * Decide how a pending placeholder can be reconciled with the DSH event log.
 *
 * - `queued`: the enqueue receipt's message id is present in the durable log,
 *   so the turn was accepted; the caller can commit the receipt.
 * - `retry`: no such user message and no live agent, so it is safe to enqueue
 *   again (the placeholder may be cleared).
 * - `unknown`: no message id was recorded, or the session is active; never
 *   guess — keep the placeholder and expose it to the caller.
 */
export function decideReceiptReconciliation(input: {
  receipt: unknown
  events: ReadonlyArray<{ type?: string; data?: { id?: string } }>
  sessionActive: boolean
}): "queued" | "retry" | "unknown" {
  const pending = (input.receipt ?? {}) as { pending?: boolean; messageId?: string }
  if (pending.pending !== true) return "queued"
  const messageId = pending.messageId
  if (typeof messageId !== "string" || messageId.length === 0) return "unknown"
  const found = input.events.some((event) => {
    if (event.type !== "user/message") return false
    const id = event.data?.id
    return id === messageId || id === `msg_${messageId}` || `msg_${id}` === messageId
  })
  if (found) return "queued"
  return input.sessionActive ? "unknown" : "retry"
}

/**
 * Search the full event log in pages for an enqueued user message. Reading only
 * the first page would misreport long sessions (a 50k-turn session has ~300k
 * events); an incomplete read must stay `unknown`, never `retry`.
 */
export async function findUserMessage(
  read: (from: number, limit: number) => Promise<ReadonlyArray<{ type?: string; seq?: number; data?: { id?: string } }>>,
  messageId: string,
  options: { pageSize?: number; maxEvents?: number } = {},
): Promise<"found" | "missing" | "incomplete"> {
  const pageSize = options.pageSize ?? 5000
  const maxEvents = options.maxEvents ?? 1_000_000
  const matches = (value: string | undefined) =>
    value === messageId || value === `msg_${messageId}` || `msg_${value ?? ""}` === messageId
  let from = 0
  let seen = 0
  for (;;) {
    let page: ReadonlyArray<{ type?: string; seq?: number; data?: { id?: string } }>
    try {
      page = await read(from, pageSize)
    } catch {
      return "incomplete"
    }
    if (!Array.isArray(page)) return "incomplete"
    for (const event of page) {
      if (event.type === "user/message" && matches(event.data?.id)) return "found"
    }
    seen += page.length
    if (page.length < pageSize) return "missing"
    const last = page.at(-1)
    const next = typeof last?.seq === "number" ? last.seq + 1 : from + pageSize
    if (next <= from || seen > maxEvents) return "incomplete"
    from = next
  }
}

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

  /**
   * Record the durable enqueue receipt's message id while the turn is still
   * pending. A crash after this point can be reconciled against the event log
   * instead of leaving an opaque placeholder.
   */
  markQueued(sessionID: string, key: string, hash: string, messageId: string) {
    SubmitReceiptStore.set(sessionID, key, hash, { pending: true, messageId })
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
    const cutoff = Date.now() - ttlMs
    // Never decide "pending" by comparing serialized JSON: markQueued writes
    // `{pending:true,messageId}` and a string comparison would treat it as
    // committed and delete a possibly-enqueued key. Parse the status instead and
    // fail closed (keep) on unreadable rows.
    const rows = Database.use((db) =>
      db
        .select({ session_id: SubmitReceiptTable.session_id, key: SubmitReceiptTable.key, receipt: SubmitReceiptTable.receipt })
        .from(SubmitReceiptTable)
        .where(lt(SubmitReceiptTable.created_at, cutoff))
        .all(),
    )
    for (const row of rows) {
      let pending = true
      try {
        pending = (JSON.parse(row.receipt) as { pending?: boolean } | null)?.pending === true
      } catch {
        pending = true
      }
      if (pending) continue
      Database.use((db) =>
        db
          .delete(SubmitReceiptTable)
          .where(and(eq(SubmitReceiptTable.session_id, row.session_id), eq(SubmitReceiptTable.key, row.key)))
          .run(),
      )
    }
  },
}

export * as SubmitReceipt from "./submit-receipt"
