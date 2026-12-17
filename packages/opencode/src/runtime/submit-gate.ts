/**
 * Per-session submit gate (M9-01).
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
 * The gate is per host process. Cross-host safety stays with the persisted
 * dispatch record and the plan phase.
 */
type Entry = { inflight: number; stopping: boolean }

const sessions = new Map<string, Entry>()

const entryOf = (sessionID: string) => {
  const existing = sessions.get(sessionID)
  if (existing) return existing
  const created: Entry = { inflight: 0, stopping: false }
  sessions.set(sessionID, created)
  return created
}

/** Drop the bookkeeping of a session nobody submits to and nobody stops. */
const release = (sessionID: string) => {
  const entry = sessions.get(sessionID)
  if (entry && entry.inflight === 0 && !entry.stopping) sessions.delete(sessionID)
}

export type SubmitTicket = { sessionID: string }

/** Error code of a submit refused because its session is being stopped. */
export const SUBMIT_STOPPING = "session/stopping"

export const SubmitGate = {
  /** Admit one submit; `undefined` while the session is being stopped. */
  enter(sessionID: string): SubmitTicket | undefined {
    const entry = entryOf(sessionID)
    if (entry.stopping) return undefined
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

  /** Refuse new submits for these sessions until `endStop`. */
  beginStop(sessionIDs: readonly string[]) {
    for (const sessionID of sessionIDs) entryOf(sessionID).stopping = true
  },

  /** Reopen the sessions; entries nobody uses are dropped. */
  endStop(sessionIDs: readonly string[]) {
    for (const sessionID of sessionIDs) {
      const entry = sessions.get(sessionID)
      if (!entry) continue
      entry.stopping = false
      release(sessionID)
    }
  },

  /** True once no submit of these sessions is in flight; false at the deadline. */
  async drain(sessionIDs: readonly string[], timeoutMs: number) {
    const deadline = Date.now() + timeoutMs
    while (sessionIDs.some((sessionID) => (sessions.get(sessionID)?.inflight ?? 0) > 0)) {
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
    return sessions.get(sessionID)?.stopping === true
  },

  reset() {
    sessions.clear()
  },
}

export * as RuntimeSubmitGate from "./submit-gate"
