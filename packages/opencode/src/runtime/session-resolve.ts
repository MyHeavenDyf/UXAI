import { SessionID } from "@/session/schema"
import { RuntimeSessionMap, type RuntimeSessionMapping } from "./session-map"
import type { AgentRuntime } from "./adapter"
import { engineForNewChild } from "./engine"

/** Sessions already probed for a preset that the control plane does not expose. */
const presetProbed = new Set<string>()
/** Bound on the probe memo: a long-lived host must not accumulate session ids. */
const PRESET_PROBE_MEMO = 10_000

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

function presetOf(value: unknown) {
  const preset = asRecord(value).agentPreset
  return typeof preset === "string" && preset.length > 0 ? preset : undefined
}

/**
 * The session header of a persistence list entry.
 *
 * DSH 0.2.2/0.3 list `SessionPersistenceSnapshot` (`{ header, revision, … }`),
 * so the header fields sit one level down. The flat shape is still accepted for
 * older stubs/providers that list the header itself.
 */
function headerOf(value: unknown) {
  const record = asRecord(value)
  const header = asRecord(record.header)
  return Object.keys(header).length > 0 ? header : record
}

/**
 * The DSH agent preset a session's agent was composed from (M9-15).
 *
 * The pinned DSH list item exposes only `parentSessionId` and `origin`, so the
 * preset comes from the session's persistence header (`GET /session/persistence`
 * → `SessionHeader.agentPreset`). A list item that does carry it wins, so a
 * newer DSH needs no header round trip.
 */
async function resolveAgentPreset(runtime: AgentRuntime, dshSessionID: string, item: Record<string, unknown> | undefined) {
  const fromItem = presetOf(item)
  if (fromItem !== undefined) return fromItem
  if (presetProbed.has(dshSessionID)) return undefined
  try {
    const headers = await runtime.control.persistence()
    const snapshot = (headers.sessions ?? []).map(asRecord).find((entry) => {
      const header = headerOf(entry)
      return header.id === dshSessionID || entry.id === dshSessionID || entry.sessionId === dshSessionID
    })
    const preset = presetOf(headerOf(snapshot))
    if (preset === undefined) {
      if (presetProbed.size >= PRESET_PROBE_MEMO) presetProbed.clear()
      presetProbed.add(dshSessionID)
    }
    return preset
  } catch {
    // The control plane may be shutting down; the preset stays unknown.
    return undefined
  }
}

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
  if (existing) {
    // A child that was mapped before its preset was known must not keep
    // running under the default agent's rules (M9-15).
    if (existing.agentPreset === undefined && runtime && !presetProbed.has(dshSessionID)) {
      const preset = await resolveAgentPreset(runtime, dshSessionID, undefined)
      if (preset !== undefined) RuntimeSessionMap.setAgentPreset(dshSessionID, preset)
      return RuntimeSessionMap.get(dshSessionID)
    }
    return existing
  }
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
  const preset = await resolveAgentPreset(runtime, dshSessionID, item)
  RuntimeSessionMap.upsert({
    dshSessionID,
    octoSessionID: SessionID.descending(),
    directory,
    migrated: false,
    engine: engineForNewChild(parent),
    ...(parent === undefined ? {} : { parentDSHSessionID: parent }),
    ...(preset === undefined ? {} : { agentPreset: preset }),
  })
  // A delegated child runs on the route of the runtime that serves it (M8-07).
  if (route) RuntimeSessionMap.setRoute(dshSessionID, route)
  return RuntimeSessionMap.get(dshSessionID)
}

/**
 * The mapping one approval needs, resolved without writing it.
 *
 * An approval must not create the product mapping: a mapping written here
 * competes with the one the session-list path writes later, and the two
 * `upsert`s overwrite each other's identity fields (`octo_session_id`,
 * `engine`, `materialized`), which leaves the product resolving the session
 * differently from DSH's own registry.
 */
export async function resolveSessionMappingForApproval(
  runtime: AgentRuntime | undefined,
  dshSessionID: string,
  fallbackDirectory: string,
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
  const preset = await resolveAgentPreset(runtime, dshSessionID, item)
  const now = Date.now()
  return {
    dshSessionID,
    octoSessionID: SessionID.descending(),
    directory,
    migrated: false,
    engine: engineForNewChild(parent),
    ...(parent === undefined ? {} : { parentDSHSessionID: parent }),
    ...(preset === undefined ? {} : { agentPreset: preset }),
    createdAt: now,
    updatedAt: now,
    materialized: false,
  }
}

export * as RuntimeSessionResolve from "./session-resolve"
