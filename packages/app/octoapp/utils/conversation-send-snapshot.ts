/**
 * Identity helpers for async conversation sends.
 *
 * A send captures the draft identity and composer content before its first
 * await. Later callbacks may only clear the composer, navigate, or restore
 * content when the same draft and the same composer content are still active.
 */
import { draftContentFingerprint } from "./draft-queue"

export type SendDraftIdentity = {
  draftId?: string
  generation?: number
  editVersion?: number
  sessionId?: string
}

export type SendComposerAttachment = {
  id?: string
  path?: string
  filename?: string
}

export function sameDraftIdentity(
  current: SendDraftIdentity | undefined,
  snapshot: SendDraftIdentity,
): boolean {
  if (!current) return false
  if (current.draftId !== snapshot.draftId) return false
  if (snapshot.generation !== undefined && current.generation !== snapshot.generation) return false
  return true
}

export function sameAttachmentSet(
  current: readonly SendComposerAttachment[],
  snapshot: readonly SendComposerAttachment[],
): boolean {
  if (current.length !== snapshot.length) return false
  for (let index = 0; index < current.length; index += 1) {
    const a = current[index]
    const b = snapshot[index]
    if (a.id !== b.id || a.path !== b.path || a.filename !== b.filename) return false
  }
  return true
}

/**
 * True when the composer still holds the content that was submitted. Used to
 * decide whether a failed send may restore its snapshot or whether the user
 * has already typed new content that must be kept.
 */
export function composerStillMatches(input: {
  text: string
  attachments: readonly SendComposerAttachment[]
  snapshotText: string
  snapshotAttachments: readonly SendComposerAttachment[]
  doc?: unknown
  snapshotDoc?: unknown
}): boolean {
  if (input.doc !== undefined && input.snapshotDoc !== undefined) {
    const currentHash = draftContentFingerprint(
      { text: input.text, files: [], doc: input.doc },
      input.attachments,
    )
    const snapshotHash = draftContentFingerprint(
      { text: input.snapshotText, files: [], doc: input.snapshotDoc },
      input.snapshotAttachments,
    )
    if (currentHash !== snapshotHash) return false
  }
  return input.text === input.snapshotText && sameAttachmentSet(input.attachments, input.snapshotAttachments)
}

export function composerIsEmpty(text: string, attachments: readonly unknown[]): boolean {
  return text.trim().length === 0 && attachments.length === 0
}

/**
 * Guard used by the Make/Insight send flows. It is created synchronously at
 * submit time and answers whether later async callbacks still own the draft
 * and the composer content they started with.
 */
export function createComposerSendGuard(input: {
  snapshot: SendDraftIdentity | undefined
  snapshotText: string
  snapshotAttachments: readonly SendComposerAttachment[]
  snapshotDoc?: unknown
  readDraft: () => SendDraftIdentity | undefined
  readComposer: () => { text: string; attachments: readonly SendComposerAttachment[]; doc?: unknown }
  disposed?: () => boolean
}) {
  let cleared = false
  const stillSameDraft = () =>
    !input.disposed?.() && (!input.snapshot || sameDraftIdentity(input.readDraft(), input.snapshot))
  const userTypedSinceSubmit = () => {
    const current = input.readComposer()
    if (cleared) {
      return current.text.trim().length > 0 || !sameAttachmentSet(current.attachments, input.snapshotAttachments)
    }
    return !composerStillMatches({
      text: current.text,
      attachments: current.attachments,
      doc: current.doc,
      snapshotText: input.snapshotText,
      snapshotAttachments: input.snapshotAttachments,
      snapshotDoc: input.snapshotDoc,
    })
  }
  return {
    stillSameDraft,
    userTypedSinceSubmit,
    canTakeOver: () => stillSameDraft() && !userTypedSinceSubmit(),
    ownsAttachments: () =>
      stillSameDraft() && sameAttachmentSet(input.readComposer().attachments, input.snapshotAttachments),
    wasCleared: () => cleared,
    markCleared: () => {
      cleared = true
    },
  }
}
