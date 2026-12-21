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
