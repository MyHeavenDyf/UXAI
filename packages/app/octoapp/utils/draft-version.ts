import type { DraftSnapshot } from "./draft-queue"
import { peekDraftSnapshot } from "./draft-queue"
import { readStoredDraft } from "./draft-storage"

/**
 * Lightweight content identity for deciding whether a failed send may be
 * restored into its original draft. It is intentionally serializable and does
 * not retain the full document/attachments.
 */
export type DraftContentVersion = {
  editVersion?: number
  text: string
  nonEmpty: boolean
  attachmentKeys: string[]
}

function attachmentKey(attachment: unknown) {
  if (!attachment || typeof attachment !== "object") return ""
  const item = attachment as { id?: unknown; path?: unknown; filename?: unknown; status?: unknown }
  return [item.id, item.path, item.filename, item.status]
    .filter((value): value is string => typeof value === "string")
    .join("|")
}

function contentText(content: unknown, previewText: string) {
  if (content && typeof content === "object" && "text" in content) {
    const text = (content as { text?: unknown }).text
    if (typeof text === "string") return text
  }
  return previewText
}

export function draftVersionFromSnapshot(snapshot: DraftSnapshot): DraftContentVersion {
  return {
    editVersion: snapshot.editVersion,
    text: contentText(snapshot.content, snapshot.previewText),
    nonEmpty: snapshot.nonEmpty,
    attachmentKeys: snapshot.attachments.map(attachmentKey),
  }
}

export function draftVersionFromStored(stored: NonNullable<ReturnType<typeof readStoredDraft>>): DraftContentVersion {
  const text = stored.content.text
  return {
    editVersion: stored.editVersion,
    text,
    nonEmpty: text.trim().length > 0 || stored.attachments.length > 0,
    attachmentKeys: stored.attachments.map(attachmentKey),
  }
}

export function latestDraftVersion(key: string): DraftContentVersion | undefined {
  const snapshot = peekDraftSnapshot(key)
  if (snapshot) return draftVersionFromSnapshot(snapshot)
  const stored = readStoredDraft(key)
  return stored ? draftVersionFromStored(stored) : undefined
}

function sameAttachmentKeys(left: readonly string[], right: readonly string[]) {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

/**
 * True when the original draft already has content newer than the failed send.
 * An empty newer snapshot (the composer was cleared for sending) is not newer
 * content and may be safely replaced by the restored failure.
 */
export function draftHasNewerContent(key: string, sent: DraftContentVersion): boolean {
  const latest = latestDraftVersion(key)
  if (!latest) return false
  if (!latest.nonEmpty) return false
  const version =
    latest.editVersion !== undefined && sent.editVersion !== undefined
      ? latest.editVersion - sent.editVersion
      : undefined
  if (version !== undefined && version < 0) return false
  if (latest.text === sent.text && sameAttachmentKeys(latest.attachmentKeys, sent.attachmentKeys)) {
    return false
  }
  return true
}

/** Build an independent recovery draft snapshot for a failed send. */
export function recoverySnapshot(
  sent: DraftSnapshot,
  key: string,
  draftId: string,
): DraftSnapshot {
  return {
    ...sent,
    key,
    draftId,
    sessionId: undefined,
    revision: undefined,
    persisted: false,
    generation: 0,
    editVersion: 0,
    at: Date.now(),
  }
}
