import type { Session } from "@opencode-ai/sdk/v2/client"

/**
 * C04: a session that is waiting for the user must be findable from the session
 * list, not only from inside the session. A pending ask of a delegated child
 * counts for its parent, because the child is not a place the user navigates to
 * on their own.
 */
export type SessionAttention = "permission" | "question"

export function sessionAttention(
  sessions: readonly Session[],
  permission: Record<string, readonly unknown[] | undefined>,
  question: Record<string, readonly unknown[] | undefined>,
  sessionID: string,
): SessionAttention | undefined {
  const children = new Map<string, string[]>()
  for (const item of sessions) {
    if (!item.parentID) continue
    const list = children.get(item.parentID)
    if (list) list.push(item.id)
    else children.set(item.parentID, [item.id])
  }
  const ids = [sessionID]
  const seen = new Set(ids)
  for (const id of ids) {
    for (const child of children.get(id) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      ids.push(child)
    }
  }
  if (ids.some((id) => (permission[id]?.length ?? 0) > 0)) return "permission"
  if (ids.some((id) => (question[id]?.length ?? 0) > 0)) return "question"
  return undefined
}
