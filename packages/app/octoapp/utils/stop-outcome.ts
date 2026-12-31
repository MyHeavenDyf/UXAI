/**
 * C05: what a confirmed stop means for the user.
 *
 * The host reports one of four outcomes; only `stopped` proves that nothing
 * runs any more. `unconfirmed` and `unavailable` mean a turn may still run, so
 * the UI must not present them as a finished stop and must keep a retry.
 */
export type StopOutcome = "stopped" | "unconfirmed" | "no-runtime" | "unavailable"

export type StopFeedback = {
  /** i18n key of the user-facing sentence. */
  key: string
  variant: "default" | "warn" | "error"
  /** True when the stop may not have happened and the user can try again. */
  retry: boolean
}

const FEEDBACK: Record<StopOutcome, StopFeedback> = {
  stopped: { key: "native.stop.stopped", variant: "default", retry: false },
  unconfirmed: { key: "native.stop.unconfirmed", variant: "warn", retry: true },
  "no-runtime": { key: "native.stop.noRuntime", variant: "default", retry: false },
  unavailable: { key: "native.stop.unavailable", variant: "error", retry: true },
}

export const stopFeedback = (outcome: StopOutcome): StopFeedback => FEEDBACK[outcome]
