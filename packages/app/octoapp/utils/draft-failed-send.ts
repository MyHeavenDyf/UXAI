import type { DraftSnapshot } from "./draft-queue"
import {
  draftHasNewerContent,
  draftVersionFromSnapshot,
  latestDraftVersion,
  recoverySnapshot,
} from "./draft-version"

export type FailedSendRestoreResult =
  | "restored-composer"
  | "restored-draft"
  | "recovered"
  | "none"

/**
 * Decide where a failed send's content goes.
 *
 * - Same draft and composer still empty: restore into the composer.
 * - Same draft with new input, or a switched draft with newer content: keep the
 *   newer content and store the failed content under an independent draft id.
 * - Switched draft without newer content: restore into the original draft.
 */
export function restoreFailedSend(input: {
  key: string
  sentSnapshot: DraftSnapshot
  sameDraft: boolean
  cleared: boolean
  userTypedSinceSubmit: boolean
  composerText: string
  composerAttachmentCount: number
  restoreComposer: () => void
  recover: (snapshot: DraftSnapshot) => void
  enqueueOriginal: (editVersion: number) => void
  createRecoveryDraftId: () => string
  recoveryKey: (draftId: string) => string
}): FailedSendRestoreResult {
  const recover = (): FailedSendRestoreResult => {
    if (!input.sentSnapshot.nonEmpty) return "none"
    const recoveryDraftId = input.createRecoveryDraftId()
    input.recover(
      recoverySnapshot(input.sentSnapshot, input.recoveryKey(recoveryDraftId), recoveryDraftId),
    )
    return "recovered"
  }

  if (input.sameDraft) {
    if (!input.cleared) {
      return input.userTypedSinceSubmit ? recover() : "none"
    }
    if (input.composerText.trim().length === 0 && input.composerAttachmentCount === 0) {
      input.restoreComposer()
      return "restored-composer"
    }
    return recover()
  }

  if (draftHasNewerContent(input.key, draftVersionFromSnapshot(input.sentSnapshot))) {
    return recover()
  }
  const latest = latestDraftVersion(input.key)
  input.enqueueOriginal(Math.max(input.sentSnapshot.editVersion ?? 0, latest?.editVersion ?? 0) + 1)
  return "restored-draft"
}
