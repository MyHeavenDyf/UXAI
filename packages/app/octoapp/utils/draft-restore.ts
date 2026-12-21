/**
 * Restore draft content from the local snapshot (when it should win) or from
 * the server. Attachments are returned independently of text/doc so an
 * attachment-only draft restores its files.
 */
export type RestorableDraftPart<TDoc, TAttachment> = {
  doc?: TDoc
  text: string
  attachments: TAttachment[]
}

/**
 * A local snapshot without a revision has never been acknowledged by the
 * server. Loading it by id would always fail, so callers can restore it
 * directly from localStorage.
 */
export function isLocalOnlyDraft(local: { draftId?: string; revision?: number } | undefined, draftId: string) {
  return !!local && local.draftId === draftId && local.revision === undefined
}

export function restoreDraftParts<TDoc, TAttachment>(input: {
  useLocal: boolean
  local?: RestorableDraftPart<TDoc, TAttachment>
  serverDoc?: TDoc
  serverText: string
  serverAttachments: TAttachment[]
  fromText: (text: string) => TDoc | undefined
}): RestorableDraftPart<TDoc, TAttachment> {
  if (input.useLocal && input.local) {
    return {
      doc: input.local.doc ?? (input.local.text ? input.fromText(input.local.text) : undefined),
      text: input.local.text,
      attachments: input.local.attachments,
    }
  }
  return {
    doc: input.serverDoc ?? (input.serverText ? input.fromText(input.serverText) : undefined),
    text: input.serverText,
    attachments: input.serverAttachments,
  }
}

export type ResolvedDraftRestore<TDoc, TAttachment> = RestorableDraftPart<TDoc, TAttachment> & {
  useLocal: boolean
  conflict: boolean
  staleServer: boolean
  needsReload: boolean
}

function maxRevision(...values: Array<number | undefined>) {
  return values.reduce<number | undefined>((max, value) => {
    if (value === undefined) return max
    return max === undefined || value > max ? value : max
  }, undefined)
}

/**
 * Choose the latest valid draft source before applying content to the editor.
 *
 * A server response older than the confirmed queue/local revision is stale and
 * must not overwrite newer local content (including a confirmed empty draft).
 * A genuinely newer server revision is restored only when there is no unsaved
 * local work; otherwise the local content and conflict protection are kept.
 */
export function resolveDraftRestore<TDoc, TAttachment>(input: {
  serverRevision?: number
  queueRevision?: number
  localRevision?: number
  localPending: boolean
  localHasContent: boolean
  serverEmpty: boolean
  queueConflict: boolean
  queueBusy: boolean
  hasLocal: boolean
  local?: RestorableDraftPart<TDoc, TAttachment>
  serverDoc?: TDoc
  serverText: string
  serverAttachments: TAttachment[]
  fromText: (text: string) => TDoc | undefined
}): ResolvedDraftRestore<TDoc, TAttachment> {
  const confirmedRevision = maxRevision(input.queueRevision, input.localRevision)
  const staleServer =
    input.serverRevision !== undefined &&
    confirmedRevision !== undefined &&
    input.serverRevision < confirmedRevision
  const usableLocal =
    input.hasLocal &&
    (input.localRevision !== undefined
      ? confirmedRevision === undefined || input.localRevision >= confirmedRevision
      : input.localPending || input.localHasContent)
  const unsavedLocal = input.localPending || input.queueBusy
  const conflict =
    input.queueConflict ||
    (!staleServer &&
      unsavedLocal &&
      input.serverRevision !== undefined &&
      (input.localRevision === undefined || input.serverRevision > input.localRevision))

  let useLocal = false
  let needsReload = false
  if (staleServer) {
    if (usableLocal) {
      useLocal = true
    } else {
      // No local snapshot matching the confirmed revision: ask the caller for
      // one controlled re-read instead of applying stale server content.
      needsReload = true
      useLocal = input.hasLocal
    }
  } else if (input.queueConflict) {
    useLocal = input.hasLocal
  } else if (input.serverRevision !== undefined && input.localRevision !== undefined) {
    if (input.serverRevision > input.localRevision) {
      useLocal = unsavedLocal ? input.hasLocal : false
    } else {
      // Same revision (or local newer, which is stale-server above): the local
      // snapshot is confirmed content, including an intentionally empty draft.
      useLocal = input.hasLocal
    }
  } else if (input.serverRevision !== undefined) {
    if (unsavedLocal) useLocal = input.hasLocal
    else if (input.hasLocal && input.localHasContent && input.serverEmpty) useLocal = true
    else useLocal = false
  } else if (unsavedLocal) {
    useLocal = input.hasLocal
  } else if (input.hasLocal && input.localHasContent && input.serverEmpty) {
    useLocal = true
  }

  const parts = restoreDraftParts({
    useLocal,
    local: input.local,
    serverDoc: input.serverDoc,
    serverText: input.serverText,
    serverAttachments: input.serverAttachments,
    fromText: input.fromText,
  })
  return { ...parts, useLocal, conflict, staleServer, needsReload }
}
