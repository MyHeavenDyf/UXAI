/**
 * Per-session submit gate (M9-01, M10-0-2).
 *
 * A pause or a cancel used to race the prompt that was about to be enqueued:
 * the stop was confirmed while the submit had not reached DSH yet, so a turn
 * started on a plan the operator had just stopped. The gate closes that window
 * from both sides:
 *
 * - `beginStop` refuses every new submit for the whole abort-and-confirm window;
 * - `drain` waits for the submits that were admitted before it, so the abort
 *   that follows cancels the turn they enqueued instead of missing it;
 * - a caller re-checks its own precondition (the plan phase) after `enter`, so a
 *   stop that lands between its first check and the gate is still seen.
 *
 * M10-0-2: two stops can cover the same session (an operator stop and a delete,
 * a plan pause and a session abort). A single boolean let the first one to
 * finish reopen the gate while the second was still inside its confirm window,
 * and let `release` drop the entry the second one still had to read. A stop is
 * therefore a token: `beginStop` hands one out, `endStop` releases exactly that
 * one (idempotently), and only the last token reopens the session.
 *
 * The gate is per host process. Cross-host safety stays with the persisted
 * dispatch record and the plan phase.
 */
type Entry = { inflight: number; tokens: Set<number>; lastToken: number }

const sessions = new Map<string, Entry>()

/** Id of the last stop token handed out; a later token is a later stop. */
let issued = 0

const entryOf = (sessionID: string) => {
  const existing = sessions.get(sessionID)
  if (existing) return existing
  const created: Entry = { inflight: 0, tokens: new Set(), lastToken: 0 }
  sessions.set(sessionID, created)
  return created
}

/** Drop the bookkeeping of a session nobody submits to and nobody stops. */
const release = (sessionID: string) => {
  const entry = sessions.get(sessionID)
  if (entry && entry.inflight === 0 && entry.tokens.size === 0) sessions.delete(sessionID)
}

export type SubmitTicket = { sessionID: string }

/** One stop operation's claim on the sessions it covers (M10-0-2). */
export type StopToken = { readonly id: number; readonly sessionIDs: readonly string[] }

/** Error code of a submit refused because its session is being stopped. */
export const SUBMIT_STOPPING = "session/stopping"

export const SubmitGate = {
  /** Admit one submit; `undefined` while the session is being stopped. */
  enter(sessionID: string): SubmitTicket | undefined {
    const entry = entryOf(sessionID)
    if (entry.tokens.size > 0) return undefined
    entry.inflight += 1
    return { sessionID }
  },

  /** Release an admitted submit. */
  leave(ticket: SubmitTicket) {
    const entry = sessions.get(ticket.sessionID)
    if (!entry) return
    entry.inflight = Math.max(0, entry.inflight - 1)
    release(ticket.sessionID)
  },

  /**
   * Refuse new submits for these sessions until the returned token is released.
   *
   * Overlapping stops each hold their own token, so the one that finishes first
   * cannot reopen a session another stop is still confirming.
   */
  beginStop(sessionIDs: readonly string[]): StopToken {
    const id = ++issued
    for (const sessionID of sessionIDs) {
      const entry = entryOf(sessionID)
      entry.tokens.add(id)
      entry.lastToken = id
    }
    return { id, sessionIDs: [...sessionIDs] }
  },

  /**
   * Release one stop; a token released twice, or released after the session was
   * already reopened, changes nothing. Entries nobody uses are dropped.
   */
  endStop(token: StopToken) {
    for (const sessionID of token.sessionIDs) {
      const entry = sessions.get(sessionID)
      if (!entry) continue
      entry.tokens.delete(token.id)
      release(sessionID)
    }
  },

  /**
   * True once no submit of these sessions is in flight and no stop began after
   * this caller started; false at the deadline.
   *
   * A token issued after the drain started means the caller would report on a
   * picture another stop has already superseded, so it keeps waiting instead of
   * settling.
   */
  async drain(sessionIDs: readonly string[], timeoutMs: number) {
    const deadline = Date.now() + timeoutMs
    const baseline = new Map(sessionIDs.map((sessionID) => [sessionID, sessions.get(sessionID)?.lastToken ?? 0]))
    const unsettled = () =>
      sessionIDs.some((sessionID) => {
        const entry = sessions.get(sessionID)
        return (entry?.inflight ?? 0) > 0 || (entry?.lastToken ?? 0) > (baseline.get(sessionID) ?? 0)
      })
    while (unsettled()) {
      if (Date.now() >= deadline) return false
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    return true
  },

  /** Submits currently admitted for one session (diagnostics and tests). */
  inflight(sessionID: string) {
    return sessions.get(sessionID)?.inflight ?? 0
  },

  /** Whether a stop currently refuses submits for one session. */
  stopping(sessionID: string) {
    return (sessions.get(sessionID)?.tokens.size ?? 0) > 0
  },

  /** How many stops currently hold one session (diagnostics and tests). */
  stops(sessionID: string) {
    return sessions.get(sessionID)?.tokens.size ?? 0
  },

  reset() {
    sessions.clear()
  },
}

export * as RuntimeSubmitGate from "./submit-gate"
