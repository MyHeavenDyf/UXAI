import type { Session } from "@opencode-ai/sdk/v2/client"
import { extractErrorMessage } from "./server-errors"

/** Pick the sibling session to navigate to after deleting `sessionID` from `sessions`. */
export function pickNextSession(sessions: Session[], sessionID: string): Session | undefined {
  const index = sessions.findIndex((s) => s.id === sessionID)
  return index === -1 ? undefined : (sessions[index + 1] ?? sessions[index - 1])
}

/** Extract a human-readable message from an SDK error (prefers `err.data.message`, then `Error.message`). */
export function sessionErrorMessage(err: unknown, fallback: string): string {
  return extractErrorMessage(err) ?? fallback
}

/** Filter out archived (and optionally agent-mismatched) sessions and sort newest-first by `time.updated`. */
export function sortedActiveSessions(sessions: Session[], agent?: string): Session[] {
  return sessions
    .filter((s) => !s.time?.archived && (!agent || s.agent === agent))
    .sort((a, b) => (b.time.updated ?? 0) - (a.time.updated ?? 0))
}
