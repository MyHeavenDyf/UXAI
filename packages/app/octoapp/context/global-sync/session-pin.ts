export type SessionPinMode = "view" | "evidence"

export const VIEW_PIN_LIMIT = 100
export const EVIDENCE_PIN_LIMIT = 512

export function createSessionPinRegistry(input?: {
  viewLimit?: number
  evidenceLimit?: number
  onRelease?: (directory: string, sessionID: string) => void
}) {
  const viewLimit = input?.viewLimit ?? VIEW_PIN_LIMIT
  const evidenceLimit = input?.evidenceLimit ?? EVIDENCE_PIN_LIMIT
  const buckets: Record<SessionPinMode, Map<string, Map<string, number>>> = {
    view: new Map(),
    evidence: new Map(),
  }

  function pin(sessionID: string, directory: string, mode: SessionPinMode = "view"): (() => void) | null {
    let counts = buckets[mode].get(directory)
    if (!counts) {
      counts = new Map()
      buckets[mode].set(directory, counts)
    }
    const existing = counts.get(sessionID)
    if (existing === undefined) {
      const limit = mode === "evidence" ? evidenceLimit : viewLimit
      if (counts.size >= limit) {
        if (mode === "evidence") {
          throw new Error(`回退证据 Pin 容量已满（${limit}），已中止破坏性操作`)
        }
        return null
      }
    }
    counts.set(sessionID, (existing ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      const currentCounts = buckets[mode].get(directory)
      if (!currentCounts) return
      const next = (currentCounts.get(sessionID) ?? 1) - 1
      if (next <= 0) currentCounts.delete(sessionID)
      else currentCounts.set(sessionID, next)
      if (currentCounts.size === 0) buckets[mode].delete(directory)
      input?.onRelease?.(directory, sessionID)
    }
  }

  function pinnedFor(directory: string): Set<string> {
    const ids = new Set<string>()
    for (const mode of ["view", "evidence"] as const) {
      for (const id of buckets[mode].get(directory)?.keys() ?? []) ids.add(id)
    }
    return ids
  }

  return { pin, pinnedFor }
}
