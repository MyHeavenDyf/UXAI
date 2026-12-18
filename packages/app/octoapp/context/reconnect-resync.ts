// M10-D-9: pure reconnect dedupe, kept out of `sync.tsx` so its test never loads
// the provider's `.tsx` graph (see `event-stream.ts` for why).
/**
 * M10-D-9: a reconnect burst (`server.connected` several times within a few
 * seconds while the desktop client flaps) used to force-resync every tracked
 * session once per event; `runInflight` queues forced runs serially, so N
 * reconnects meant N×sessions refetches. Repeated reconnects inside this window
 * resync nothing, while a session that became tracked after the first pass is
 * still picked up.
 */
export const RECONNECT_RESYNC_WINDOW_MS = 3_000

export function createReconnectResync(input?: { now?: () => number; windowMs?: number }) {
  const now = input?.now ?? (() => Date.now())
  const windowMs = input?.windowMs ?? RECONNECT_RESYNC_WINDOW_MS
  let lastAt = Number.NEGATIVE_INFINITY
  let covered = new Set<string>()
  return {
    /** Sessions this `server.connected` must force-resync; empty for a duplicate. */
    take(tracked: Iterable<string>) {
      const at = now()
      if (at - lastAt >= windowMs) {
        covered = new Set<string>()
        lastAt = at
      }
      const next = [...tracked].filter((sessionID) => !covered.has(sessionID))
      for (const sessionID of next) covered.add(sessionID)
      return next
    },
  }
}
