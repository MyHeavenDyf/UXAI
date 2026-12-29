import type { SessionStatus } from "@opencode-ai/sdk/v2/client"

/** Which statuses mean the session still has an in-flight run? */
export function isActiveSessionStatus(status: SessionStatus | undefined) {
  return status?.type === "busy" || status?.type === "retry"
}

/**
 * `/session/status` only returns active sessions: an absent key means idle.
 * Return the local active entries the authoritative snapshot says are no
 * longer running. Used as a safety net after SSE delivery goes quiet; the
 * local entry can be an optimistic write whose idle event was never applied.
 */
export function staleBusySessionIDs(input: {
  local: Record<string, SessionStatus | undefined>
  server: Record<string, SessionStatus | undefined>
}): string[] {
  return Object.entries(input.local).flatMap(([sessionID, status]) => {
    if (!isActiveSessionStatus(status)) return []
    return isActiveSessionStatus(input.server[sessionID]) ? [] : [sessionID]
  })
}
