import { createSignal } from "solid-js"

/**
 * M12-2-8: sessions imported from a shared/portable package are untrusted
 * content. The renderer only knows the session id, so the import flow marks the
 * id here and preview frames ask whether theirs was marked.
 */
const [sharedSessions, setSharedSessions] = createSignal<ReadonlySet<string>>(new Set())

export function markSharedSession(sessionID: string) {
  setSharedSessions((current) => {
    if (current.has(sessionID)) return current
    const next = new Set(current)
    next.add(sessionID)
    return next
  })
}

export function isSharedSession(sessionID: string | undefined) {
  return sessionID !== undefined && sharedSessions().has(sessionID)
}

export function resetSharedSessions() {
  setSharedSessions(new Set<string>())
}
