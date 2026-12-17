import { and, eq, lt, ne } from "drizzle-orm"
import { createHash } from "node:crypto"
import { Database } from "@/storage/db"
import { SubmitReceiptTable } from "./submit-receipt.sql"

export type StoredReceipt = { hash: string; receipt: unknown; createdAt: number }

export type LogEvent = { type?: string; seq?: number; time?: number; data?: { id?: string; content?: unknown; source?: { kind?: string } } }

/**
 * A reservation written before the runtime enqueue. `messageId` is filled as
 * soon as the enqueue answers; until then `textHash` + `createdAt` let a retry
 * recognise its own message in the event log by content and time, so a crash
 * in the middle of the request never locks the key for good (ninth review
 * P0-06).
 */
export type PendingPlaceholder = { pending: true; messageId?: string; textHash?: string; createdAt?: number }

export const PENDING_RECEIPT: PendingPlaceholder = { pending: true }

/** Hash of the concatenated text blocks; the same function runs on submit payloads and on logged user messages. */
export function textHashOf(content: unknown): string | undefined {
  const text = (Array.isArray(content) ? content : [])
    .flatMap((block) => {
      const item = (block ?? {}) as { type?: string; text?: unknown }
      return item.type === "text" && typeof item.text === "string" ? [item.text] : []
    })
    .join("\n")
  return text.length === 0 ? undefined : createHash("sha256").update(text).digest("hex")
}

export function placeholderFor(contentBlocks: unknown[]): PendingPlaceholder {
  const textHash = textHashOf(contentBlocks)
  return { pending: true, ...(textHash === undefined ? {} : { textHash }), createdAt: Date.now() }
}

/** DSH synthetic user messages (runtime context, skill catalog, time), never a submitted prompt. */
const INJECTED_SOURCES = new Set(["runtime-context", "skill-catalog", "time-context"])

/** Both processes run on one host; only guards against sub-second ordering. */
const CLOCK_SKEW_MS = 1_000

/**
 * The logged user message that belongs to a pending placeholder, if any:
 * by message id when the enqueue id was recorded, otherwise by text content
 * logged after the reservation was made.
 */
export function findPlaceholderMessage(pending: Partial<PendingPlaceholder>, events: ReadonlyArray<LogEvent>): LogEvent | undefined {
  const { messageId, textHash, createdAt } = pending
  const idMatches = (value: string | undefined) =>
    messageId !== undefined && messageId.length > 0 && (value === messageId || value === `msg_${messageId}` || `msg_${value ?? ""}` === messageId)
  return events.find((event) => {
    if (event.type !== "user/message") return false
    if (idMatches(event.data?.id)) return true
    if (textHash === undefined || typeof createdAt !== "number") return false
    if (INJECTED_SOURCES.has(event.data?.source?.kind ?? "")) return false
    if (typeof event.time === "number" && event.time < createdAt - CLOCK_SKEW_MS) return false
    return textHashOf(event.data?.content) === textHash
  })
}

/** A user message logged at or after a reservation; synthetic context messages do not count. */
const isUserMessageSince = (event: LogEvent, createdAt: number | undefined) =>
  event.type === "user/message" &&
  !INJECTED_SOURCES.has(event.data?.source?.kind ?? "") &&
  (typeof createdAt !== "number" || typeof event.time !== "number" || event.time >= createdAt - CLOCK_SKEW_MS)

export type PlaceholderScan = { outcome: "found" | "missing" | "incomplete"; found?: LogEvent; sinceReservation: number }

/**
 * Decide how a pending placeholder can be reconciled with a complete scan of
 * the DSH event log.
 *
 * - `queued`: the enqueue is visible in the durable log, so the turn was
 *   accepted; the caller can commit the receipt.
 * - `retry`: the log was read to its end, the session is idle and no prompt was
 *   logged since the reservation, so it is safe to enqueue again.
 * - `unknown`: anything else — never guess; keep the placeholder and expose it
 *   to the caller.
 */
export function decideReceiptReconciliation(input: {
  receipt: unknown
  events: ReadonlyArray<LogEvent>
  sessionActive: boolean
}): "queued" | "retry" | "unknown" {
  const pending = (input.receipt ?? {}) as Partial<PendingPlaceholder>
  if (pending.pending !== true) return "queued"
  const found = findPlaceholderMessage(pending, input.events)
  return decidePlaceholderScan(
    pending,
    { outcome: "missing", ...(found ? { found } : {}), sinceReservation: input.events.filter((event) => isUserMessageSince(event, pending.createdAt)).length },
    input.sessionActive,
  )
}

export function decidePlaceholderScan(
  pending: Partial<PendingPlaceholder>,
  scan: PlaceholderScan,
  sessionActive: boolean,
): "queued" | "retry" | "unknown" {
  if (scan.found) return "queued"
  if (scan.outcome === "incomplete" || sessionActive) return "unknown"
  // With the enqueue id on record, a complete log without it proves absence.
  if (pending.messageId !== undefined) return "retry"
  // Otherwise absence is only provable when no prompt at all was logged since
  // the reservation: a later prompt may be ours, with no text hash to compare.
  return scan.sinceReservation === 0 ? "retry" : "unknown"
}

/**
 * Scan the full event log in pages for the user message of a pending
 * placeholder. Reading only the first page would misreport long sessions (a
 * 50k-turn session has ~300k events); an incomplete read must stay `unknown`,
 * never `retry`.
 */
export async function scanForPlaceholderMessage(
  read: (from: number, limit: number) => Promise<ReadonlyArray<LogEvent>>,
  pending: Partial<PendingPlaceholder>,
  options: { pageSize?: number; maxEvents?: number } = {},
): Promise<PlaceholderScan> {
  const pageSize = options.pageSize ?? 5000
  const maxEvents = options.maxEvents ?? 1_000_000
  const scan: PlaceholderScan = { outcome: "missing", sinceReservation: 0 }
  let from = 0
  let seen = 0
  for (;;) {
    let page: ReadonlyArray<LogEvent>
    try {
      page = await read(from, pageSize)
    } catch {
      return { ...scan, outcome: "incomplete" }
    }
    if (!Array.isArray(page)) return { ...scan, outcome: "incomplete" }
    for (const event of page) {
      if (isUserMessageSince(event, pending.createdAt)) scan.sinceReservation += 1
      if (findPlaceholderMessage(pending, [event])) return { ...scan, outcome: "found", found: event }
    }
    seen += page.length
    if (page.length < pageSize) return scan
    const last = page.at(-1)
    const next = typeof last?.seq === "number" ? last.seq + 1 : from + pageSize
    if (next <= from || seen > maxEvents) return { ...scan, outcome: "incomplete" }
    from = next
  }
}

/**
 * Reconcile one stored pending placeholder against a runtime's event log. This
 * is the single implementation shared by the submit path and the receipt
 * endpoint; a control-plane failure while checking the session counts as
 * active, so the answer fails closed (ninth review P1-15).
 */
export async function reconcilePendingReceipt(input: {
  read: (from: number, limit: number) => Promise<ReadonlyArray<LogEvent>>
  sessionActive: () => Promise<boolean>
  pending: Partial<PendingPlaceholder>
}): Promise<{ decision: "queued" | "retry" | "unknown"; messageId?: string }> {
  const scan = await scanForPlaceholderMessage(input.read, input.pending)
  const active = await input.sessionActive().catch(() => true)
  const decision = decidePlaceholderScan(input.pending, scan, active)
  if (decision !== "queued") return { decision }
  // A message recognised by content supplies the id the crash lost.
  const logged = scan.found?.data?.id
  const messageId = input.pending.messageId ?? (typeof logged === "string" && logged.length > 0 ? logged : undefined)
  return messageId === undefined ? { decision: "unknown" } : { decision, messageId }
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
    return { hash: row.payload_hash, receipt: JSON.parse(row.receipt) as unknown, createdAt: row.created_at }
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
   * Reserve the key. Returns true only when this caller inserted the row, which
   * makes the enqueue exclusive across processes (sixth review P1-04/R-54).
   * `placeholder` carries what a later retry needs to recognise the turn.
   */
  begin(sessionID: string, key: string, hash: string, placeholder: PendingPlaceholder = PENDING_RECEIPT) {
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
            receipt: JSON.stringify(placeholder),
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
  markQueued(sessionID: string, key: string, hash: string, messageId: string, previous: PendingPlaceholder = PENDING_RECEIPT) {
    SubmitReceiptStore.set(sessionID, key, hash, { ...previous, messageId })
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

  /** Drop every receipt of a deleted session (M8 B-04). */
  clearSession(sessionID: string) {
    Database.use((db) => db.delete(SubmitReceiptTable).where(eq(SubmitReceiptTable.session_id, sessionID)).run())
  },

  /**
   * Drop **committed** receipts older than the TTL. A pending placeholder is
   * never expired by age: it marks a submission that may already be queued.
   * Reconciliation (`scanForPlaceholderMessage`) is what releases a stale one.
   */
  prune(ttlMs: number) {
    const cutoff = Date.now() - ttlMs
    // Never decide "pending" by comparing serialized JSON: markQueued writes
    // `{pending:true,messageId,...}` and a string comparison would treat it as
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
