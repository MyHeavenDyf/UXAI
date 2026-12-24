import { base64Encode } from "@opencode-ai/core/util/encode"
import { Binary } from "@opencode-ai/core/util/binary"

export function acceptKey(sessionID: string, directory?: string) {
  if (!directory) return sessionID
  return `${base64Encode(directory)}/${sessionID}`
}

export function directoryAcceptKey(directory: string) {
  return `${base64Encode(directory)}/*`
}

export function isDirectoryAutoAccepting(autoAccept: Record<string, boolean>, directory: string) {
  const key = directoryAcceptKey(directory)
  return autoAccept[key] ?? false
}

export function permissionDecision(
  autoAccept: Record<string, boolean>,
  session: { id: string; parentID?: string }[],
  permission: { sessionID: string },
  directory?: string,
  deleted?: Record<string, true | undefined>,
  fallback: boolean | "pending" = directory ? isDirectoryAutoAccepting(autoAccept, directory) : false,
) {
  const seen = new Set<string>()
  let id = permission.sessionID
  while (!seen.has(id)) {
    if (deleted?.[id]) return false
    seen.add(id)
    const value = autoAccept[acceptKey(id, directory)] ?? autoAccept[id]
    if (value !== undefined) return value
    // Global sync maintains ascending ID order for snapshots and incremental inserts.
    const match = Binary.search(session, id, (entry) => entry.id)
    if (!match.found) return { missing: id }
    const item = session[match.index]
    if (!item.parentID) return fallback
    id = item.parentID
  }
  return false
}

type SessionRef = { id: string; parentID?: string }

const lineageLimit = 64

/**
 * A session is part of a root session's subtree when walking parent links reaches
 * the root.  Missing metadata returns the first missing session so callers can
 * load only that chain on demand; a cycle or a detached root is not a relation.
 */
export function sessionInSubtree(
  session: SessionRef[],
  sessionID: string,
  rootID: string,
  deleted?: Record<string, true | undefined>,
): boolean | { missing: string } {
  const seen = new Set<string>()
  let id = sessionID
  for (let depth = 0; depth < lineageLimit; depth++) {
    if (seen.has(id) || deleted?.[id]) return false
    seen.add(id)
    if (id === rootID) return true
    const match = Binary.search(session, id, (entry) => entry.id)
    if (!match.found) return { missing: id }
    const parentID = session[match.index]?.parentID
    if (!parentID) return false
    id = parentID
  }
  return false
}

/**
 * Checks whether a session inherits the auto-approval setting of rootID without
 * crossing an explicit session preference.  Independent child preferences and
 * unrelated sessions are intentionally excluded from session-level toggles.
 */
export function inheritsSessionAutoAccept(
  autoAccept: Record<string, boolean>,
  session: SessionRef[],
  sessionID: string,
  rootID: string,
  directory?: string,
  deleted?: Record<string, true | undefined>,
): boolean | { missing: string } {
  const seen = new Set<string>()
  let id = sessionID
  for (let depth = 0; depth < lineageLimit; depth++) {
    if (seen.has(id) || deleted?.[id]) return false
    seen.add(id)
    const value = autoAccept[acceptKey(id, directory)] ?? autoAccept[id]
    if (id === rootID) return value === true
    if (value !== undefined) return false
    const match = Binary.search(session, id, (entry) => entry.id)
    if (!match.found) return { missing: id }
    const parentID = session[match.index]?.parentID
    if (!parentID) return false
    id = parentID
  }
  return false
}

export function sessionAutoAcceptScope(
  autoAccept: Record<string, boolean>,
  session: SessionRef[],
  sessionID: string,
  rootID: string,
  directory?: string,
  deleted?: Record<string, true | undefined>,
): boolean | { missing: string } {
  const relation = sessionInSubtree(session, sessionID, rootID, deleted)
  if (relation !== true) return relation
  return inheritsSessionAutoAccept(autoAccept, session, sessionID, rootID, directory, deleted)
}

/**
 * Loads only the missing session and ancestor metadata required to attach a
 * permission request to its parent's approval tree.  Decision preferences never
 * short-circuit this walk; loading stops when the request is no longer pending,
 * the store is disposed, or a session was deleted.
 */
export async function ensurePermissionLineage<T extends SessionRef>(input: {
  session: () => T[]
  sessionID: string
  load: (sessionID: string) => Promise<T | undefined>
  insert: (session: T) => void
  valid?: () => boolean
  deleted?: () => Record<string, true | undefined> | undefined
  limit?: number
}) {
  const valid = input.valid ?? (() => true)
  const limit = input.limit ?? lineageLimit
  const seen = new Set<string>()
  let id = input.sessionID

  for (let step = 0; step < limit; step++) {
    if (!valid()) return "cancelled"
    if (seen.has(id)) return "cycle"
    seen.add(id)
    if (input.deleted?.()?.[id]) return "deleted"
    const match = Binary.search(input.session(), id, (entry) => entry.id)
    if (!match.found) {
      const data = await input.load(id)
      if (!valid()) return "cancelled"
      if (!data || data.id !== id) return "missing"
      if (input.deleted?.()?.[id]) return "deleted"
      input.insert(data)
      const next = Binary.search(input.session(), id, (entry) => entry.id)
      if (!next.found) return "missing"
      const parentID = input.session()[next.index]?.parentID
      if (!parentID) return "complete"
      id = parentID
      continue
    }
    const parentID = input.session()[match.index]?.parentID
    if (!parentID) return "complete"
    id = parentID
  }

  return "limit"
}

export function autoRespondsPermission(...args: Parameters<typeof permissionDecision>) {
  return permissionDecision(...args) === true
}

export type ApprovalMode = "ask" | "auto" | "pending"

export function approvalMode(decision: ReturnType<typeof permissionDecision> | undefined): ApprovalMode {
  if (decision === true) return "auto"
  if (decision === false) return "ask"
  return "pending"
}

export function directoryDecision(
  preference: boolean | undefined,
  configStatus: "ready" | "failed" | undefined,
  allow: boolean,
) {
  if (preference !== undefined) return preference
  if (!configStatus) return "pending"
  return configStatus === "ready" && allow
}
