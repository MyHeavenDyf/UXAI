/**
 * Primary composer button for the Make page.
 *
 * DSH keeps the composer usable while a turn runs: a non-empty draft is sent as
 * a queued follow-up (DSH's default busy-Enter behavior), and Stop is the
 * primary action only when there is no draft or the composer is blocked. The
 * native engine must be used; legacy sessions keep their original behavior.
 */
export type ComposerPrimaryInput = {
  busy: boolean
  sending: boolean
  hasText: boolean
  /** No model or a blocking question/permission dock. */
  blocked: boolean
  native: boolean
}

export type ComposerPrimary = {
  action: "send" | "stop"
  disabled: boolean
  /** A send that will wait in the DSH follow-up queue until the running turn ends. */
  queueWhileBusy: boolean
}

export function composerPrimary(input: ComposerPrimaryInput): ComposerPrimary {
  const canQueue = input.native && input.hasText && !input.blocked
  const action = input.busy && !input.sending && !canQueue ? "stop" : "send"
  return {
    action,
    disabled: action === "stop" ? input.sending : !input.hasText || input.sending || input.blocked,
    queueWhileBusy: input.busy && canQueue,
  }
}
