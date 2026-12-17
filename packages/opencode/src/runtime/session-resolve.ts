import { SessionID } from "@/session/schema"
import { RuntimeSessionMap, type RuntimeSessionMapping } from "./session-map"
import type { AgentRuntime } from "./adapter"

/**
 * Make sure a DSH session has a product mapping, resolving it from the runtime
 * when the product has not listed it yet (M2).
 *
 * Delegated child sessions are created inside a turn and are only mapped when
 * the product lists sessions. Without this, a subagent's very first host tool
 * call — and the evidence of the step it executes — would be refused as an
 * "unknown session", so the mapping is filled in on demand.
 *
 * The identity still comes from DSH's own session registry; nothing here trusts
 * a caller-supplied id.
 */
export async function ensureSessionMapping(
  runtime: AgentRuntime | undefined,
  dshSessionID: string,
  fallbackDirectory: string,
  route?: { provider: string; model: string },
): Promise<RuntimeSessionMapping | undefined> {
  const existing = RuntimeSessionMap.get(dshSessionID)
  if (existing) return existing
  if (!runtime) return undefined

  let item: Record<string, unknown> | undefined
  try {
    const items = await runtime.control.listAllSessions()
    item = items.map((entry) => entry as Record<string, unknown>).find((entry) => entry.sessionId === dshSessionID)
  } catch {
    // The control plane may be shutting down; an unknown session stays unknown.
    return undefined
  }
  if (!item) return undefined

  const directory = typeof item.cwd === "string" && item.cwd.length > 0 ? item.cwd : fallbackDirectory
  const parent = typeof item.parentSessionId === "string" && item.parentSessionId.length > 0 ? item.parentSessionId : undefined
  RuntimeSessionMap.upsert({
    dshSessionID,
    octoSessionID: SessionID.descending(),
    directory,
    migrated: false,
    ...(parent === undefined ? {} : { parentDSHSessionID: parent }),
  })
  // A delegated child runs on the route of the runtime that serves it (M8-07).
  if (route) RuntimeSessionMap.setRoute(dshSessionID, route)
  return RuntimeSessionMap.get(dshSessionID)
}

export * as RuntimeSessionResolve from "./session-resolve"
