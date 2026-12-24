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
