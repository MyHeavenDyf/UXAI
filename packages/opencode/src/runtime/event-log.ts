import { ControlPlaneError } from "./control"
import { RuntimeSessionMap } from "./session-map"

/**
 * Reading a DSH session's event log (M8 B-09).
 *
 * Both the product history and the memory extraction read the log; they used to
 * ask for 100,000 events in one call, which silently truncated a longer
 * session. The paged reader lives here so every caller gets the same ceiling
 * free implementation.
 */
export type EventPageControl = {
  events: (sessionId: string, from?: number, limit?: number) => Promise<{ events: unknown[]; eventState?: unknown }>
}

export const HISTORY_PAGE = 5_000

/**
 * One event-log page of a DSH session.
 *
 * A session created through the product is mapped before its first prompt, and
 * the SDK materializes the DSH session lazily on that prompt. Until then (or
 * once its log is gone) the control plane answers `session/not-found`, and the
 * session list deliberately keeps showing such a row. Its history is therefore
 * an empty page, not a server error: the product has no other source for it.
 */
export async function readSessionEvents(
  control: EventPageControl,
  dshSessionID: string,
  from?: number,
  limit?: number,
) {
  try {
    const page = await control.events(dshSessionID, from, limit)
    // A page that came back proves the session has a durable log from now on.
    if (page.events.length > 0) RuntimeSessionMap.markMaterialized(dshSessionID)
    return page
  } catch (error) {
    const missing =
      error instanceof ControlPlaneError && (error.code === "session/not-found" || error.status === 404)
    if (!missing) throw error
    // B12: an empty page is only correct for a session that was never
    // materialized (the SDK creates the log on the first prompt). Once a
    // session has produced history, a missing log means the history is gone —
    // returning an empty page would hide data loss behind a normal-looking
    // conversation.
    if (RuntimeSessionMap.get(dshSessionID)?.materialized === true) {
      throw new Error(
        `session ${dshSessionID} was materialized but its event log is gone: the conversation history is unavailable`,
      )
    }
    return { events: [] as unknown[], eventState: undefined }
  }
}

/**
 * Read a session's whole event log in bounded pages (sixth review P1-02).
 * Exported for the pagination test; the fake control never returns more than
 * `pageSize` events per call, proving the loop terminates without a 100k cap.
 */
export async function collectRuntimeEvents(
  control: EventPageControl,
  dshSessionID: string,
  pageSize = HISTORY_PAGE,
  fromSeq = 0,
) {
  const events: unknown[] = []
  let from = fromSeq
  for (;;) {
    const page = await readSessionEvents(control, dshSessionID, from, pageSize)
    events.push(...page.events)
    if (page.events.length < pageSize) break
    const last = page.events.at(-1) as { seq?: number } | undefined
    const next = typeof last?.seq === "number" ? last.seq + 1 : from + pageSize
    if (next <= from) break
    from = next
  }
  return events
}
