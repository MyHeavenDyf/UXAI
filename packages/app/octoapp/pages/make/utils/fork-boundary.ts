export type ForkBoundary = { sessionID: string; messageID: string }

export const FORK_BOUNDARY_KEY_PREFIX = "octo:make:fork-boundary:"

type BoundaryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">

export function loadForkBoundary(storage: BoundaryStorage, sessionId: string | undefined): ForkBoundary | null {
  if (!sessionId) return null
  const raw = storage.getItem(FORK_BOUNDARY_KEY_PREFIX + sessionId)
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as { sessionID?: unknown; messageID?: unknown }
    if (typeof value.sessionID !== "string" || typeof value.messageID !== "string") return null
    if (value.sessionID !== sessionId) return null
    return { sessionID: value.sessionID, messageID: value.messageID }
  } catch {
    return null
  }
}

export function saveForkBoundary(storage: BoundaryStorage, sessionId: string, messageID: string) {
  storage.setItem(FORK_BOUNDARY_KEY_PREFIX + sessionId, JSON.stringify({ sessionID: sessionId, messageID }))
}

export function clearForkBoundary(storage: BoundaryStorage, sessionId: string | undefined) {
  if (sessionId) storage.removeItem(FORK_BOUNDARY_KEY_PREFIX + sessionId)
}
