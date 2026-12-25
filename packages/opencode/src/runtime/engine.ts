import { Flag } from "@opencode-ai/core/flag/flag"
import { RuntimeSessionMap, type RuntimeSessionMapping } from "./session-map"
import { TaskPlan } from "./task-plan"
import { TaskRegistry } from "./task-registry"

/**
 * M13 execution engines.
 *
 * A root session binds exactly one engine before its first write:
 *
 * - `native` — DSH owns Goal, Teams, Subagent and Jobs. The product only
 *   observes, interacts and collects deliverables.
 * - `legacy` — the product TaskPlan remains the step authority (including its
 *   DSH task-board adapter and recovery outbox).
 *
 * Children inherit the engine of their live root. An independent fork is a new
 * root and never inherits the parent's board write authority.
 */
export type SessionEngine = "native" | "legacy"

/** The unified rollback switch: unset/true keeps the native path available. */
export function nativeAgentEnabled() {
  const raw = Flag.OPENCODE_RUNTIME_NATIVE_AGENT
  if (raw === undefined) return true
  return !["0", "false", "off", "no"].includes(raw.trim().toLowerCase())
}

/**
 * Whether a session family still owns legacy work that must continue on the
 * old path. An acceptance-pending plan, a paused/running plan or an unresolved
 * board compensation record all keep the family on `legacy`.
 */
export function hasActiveLegacyPlan(sessionID: string) {
  const page = TaskPlan.list({ sessionIDs: [sessionID], limit: 200 })
  return page.items.some((plan) => {
    if (plan.phase === "cancelled") return false
    if (plan.acceptance === "pending") return true
    if (plan.steps.some((step) => step.status === "queued" || step.status === "running")) return true
    const payload = TaskRegistry.get(plan.planId)?.payload as { boardPending?: unknown } | undefined
    return Array.isArray(payload?.boardPending) && payload.boardPending.length > 0
  })
}

function engineOfMapping(mapping: RuntimeSessionMapping | undefined): SessionEngine | undefined {
  let current = mapping
  const seen = new Set<string>()
  while (current !== undefined) {
    if (current.engine === "native" || current.engine === "legacy") return current.engine
    if (current.parentDSHSessionID === undefined || seen.has(current.dshSessionID)) return undefined
    seen.add(current.dshSessionID)
    current = RuntimeSessionMap.get(current.parentDSHSessionID)
  }
  return undefined
}

/** The engine bound to a session (product id or DSH id). Unknown is legacy. */
export function engineForSession(sessionID: string): SessionEngine | undefined {
  const mapping = RuntimeSessionMap.resolve(sessionID)
  if (!mapping) return undefined
  return engineOfMapping(mapping) ?? "legacy"
}

/** The engine of one DSH session id; unknown ids fail closed as legacy. */
export function engineForDshSession(dshSessionID: string): SessionEngine {
  return engineOfMapping(RuntimeSessionMap.get(dshSessionID)) ?? "legacy"
}

/**
 * Whether old-path compensation may touch a session. A mapping that explicitly
 * bound `native` is never handed to TaskPlan recovery, even if a stale legacy
 * row references it. Unknown ids remain eligible so pre-M13 history can recover.
 */
export function legacyRecoveryEligible(sessionID: string | undefined) {
  if (sessionID === undefined) return true
  return engineForSession(sessionID) !== "native"
}

/** Engine for a brand-new root: rollback switch, then active legacy work. */
export function engineForNewRoot(sessionID: string): SessionEngine {
  if (!nativeAgentEnabled()) return "legacy"
  if (hasActiveLegacyPlan(sessionID)) return "legacy"
  return "native"
}

/**
 * Engine for a newly observed child. The live root's binding is inherited; an
 * unknown root falls back to legacy so an old tree never gains native write
 * tools by accident.
 */
export function engineForNewChild(parentDSHSessionID: string | undefined): SessionEngine {
  if (parentDSHSessionID === undefined) return "legacy"
  const parent = RuntimeSessionMap.get(parentDSHSessionID)
  return engineOfMapping(parent) ?? "legacy"
}

export * as RuntimeEngine from "./engine"
