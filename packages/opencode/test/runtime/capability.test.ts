import { describe, expect, test } from "bun:test"
import { RUNTIME_CAPABILITY_MATRIX, RUNTIME_SUPPORTED_OPERATIONS } from "../../src/runtime/capability"
import { unsupportedRuntimeOperationFor } from "../../src/server/routes/instance/runtime-session-policy"

/**
 * M8-F compatibility matrix: what a DSH session really serves must match what
 * the capability matrix and the `supported` list of a 501 answer claim.
 *
 * The old hand-written `supported` list advertised `session.share` while the
 * route answers 501, and a second "unsupported" list contradicted it.
 */

/** Routes the policy middleware refuses for a DSH session, and the operation it names. */
const POLICY_REFUSALS: Array<{ method: string; path: string; operation: string }> = [
  { method: "POST", path: "/session/ses_1/share", operation: "session.share" },
  { method: "DELETE", path: "/session/ses_1/share", operation: "session.unshare" },
  { method: "POST", path: "/session/ses_1/unshare", operation: "session.unshare" },
  { method: "GET", path: "/session/ses_1/share-preview", operation: "session.sharePreview" },
  { method: "POST", path: "/session/ses_1/init", operation: "session.init" },
  { method: "POST", path: "/session/ses_1/summarize", operation: "session.summarize" },
  { method: "POST", path: "/session/ses_1/shell", operation: "session.shell" },
]

/** Refusals that live in the handlers instead of the policy middleware. */
const HANDLER_REFUSALS: Array<{ operation: string; level: (typeof RUNTIME_CAPABILITY_MATRIX)[keyof typeof RUNTIME_CAPABILITY_MATRIX] }> = [
  // A permission ruleset has no equivalent at all.
  { operation: "session.update.permission", level: "unsupported" },
  // Known commands become a prompt; only an unknown command is refused.
  { operation: "session.command", level: "overlay" },
  // Text and reasoning parts are editable; every other part type is refused.
  { operation: "session.updateMessagePart", level: "overlay" },
]

describe("runtime capability matrix (M8-F)", () => {
  test("every route the policy refuses is unsupported in the matrix and absent from the supported list", () => {
    for (const refusal of POLICY_REFUSALS) {
      expect(unsupportedRuntimeOperationFor(refusal.method, refusal.path)).toBe(refusal.operation)
      expect(RUNTIME_CAPABILITY_MATRIX[refusal.operation as keyof typeof RUNTIME_CAPABILITY_MATRIX]).toBe("unsupported")
      expect(RUNTIME_SUPPORTED_OPERATIONS).not.toContain(refusal.operation)
    }
  })

  test("the matrix claims nothing unsupported that is actually served", () => {
    const refused = new Set(POLICY_REFUSALS.map((refusal) => refusal.operation))
    const unsupported = Object.entries(RUNTIME_CAPABILITY_MATRIX)
      .filter(([, level]) => level === "unsupported")
      .map(([operation]) => operation)

    expect(unsupported.sort()).toEqual([...refused, "session.update.permission"].sort())
  })

  test("the supported list is exactly the matrix minus the unsupported operations", () => {
    const expected = Object.entries(RUNTIME_CAPABILITY_MATRIX)
      .filter(([, level]) => level !== "unsupported")
      .map(([operation]) => operation)

    expect([...RUNTIME_SUPPORTED_OPERATIONS].sort()).toEqual(expected.sort())
    // The operation that used to be advertised while its route answers 501.
    expect(RUNTIME_SUPPORTED_OPERATIONS).not.toContain("session.share")
    expect(RUNTIME_SUPPORTED_OPERATIONS).toContain("session.export")
  })

  test("handler-level refusals match the matrix", () => {
    for (const refusal of HANDLER_REFUSALS) {
      expect(RUNTIME_CAPABILITY_MATRIX[refusal.operation as keyof typeof RUNTIME_CAPABILITY_MATRIX]).toBe(refusal.level)
    }
    expect(RUNTIME_SUPPORTED_OPERATIONS).not.toContain("session.update.permission")
  })

  test("a served session route is not refused by the policy", () => {
    for (const path of ["/session/ses_1", "/session/ses_1/message", "/session/ses_1/revert", "/session/ses_1/children"]) {
      expect(unsupportedRuntimeOperationFor("POST", path)).toBeUndefined()
    }
  })
})
