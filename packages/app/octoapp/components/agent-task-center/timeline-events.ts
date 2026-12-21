import type { RuntimeTraceEvent } from "@/utils/runtime-composition"

/**
 * M12-1-3: two agents may legitimately own the same `seq`. A merged family
 * timeline therefore dedupes by (source agent, seq), never by seq alone, and
 * keeps events without a seq in arrival order (they cannot be proven equal).
 */
export const traceEventKey = (event: RuntimeTraceEvent) =>
  event.seq === undefined ? undefined : `${event.agentID ?? ""}\u0000${event.seq}`

export function mergeTraceEvents(events: readonly RuntimeTraceEvent[]): RuntimeTraceEvent[] {
  const seen = new Set<string>()
  const result: RuntimeTraceEvent[] = []
  for (const event of events) {
    const key = traceEventKey(event)
    if (key !== undefined) {
      if (seen.has(key)) continue
      seen.add(key)
    }
    result.push(event)
  }
  return result
}

/** Stable ordering across sources: time, then source agent, then sequence. */
export function sortTraceEvents(events: readonly RuntimeTraceEvent[]): RuntimeTraceEvent[] {
  return [...events].sort(
    (left, right) =>
      (left.time ?? 0) - (right.time ?? 0) ||
      (left.agentID ?? "").localeCompare(right.agentID ?? "") ||
      (left.seq ?? 0) - (right.seq ?? 0),
  )
}
