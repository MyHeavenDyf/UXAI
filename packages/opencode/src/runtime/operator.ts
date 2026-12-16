import os from "node:os"

/**
 * Identity recorded for a manual sign-off (eleventh review B15).
 *
 * The sign-off is a local operator action, so the audit record must come from
 * the host's own context. A name typed into the UI — or supplied by the model —
 * is a label, not an identity, and is never recorded as the approver.
 */
export function localOperatorIdentity() {
  let username = "unknown"
  try {
    username = os.userInfo().username || "unknown"
  } catch {
    // Some sandboxes deny `userInfo`; the record still says it was the host.
  }
  return `local-operator:${username}`
}

export * as RuntimeOperator from "./operator"
