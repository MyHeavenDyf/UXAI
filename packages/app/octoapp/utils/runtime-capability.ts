/**
 * M10-C-2: what the product UI may offer a session running on the DeepSeek
 * Harness backend.
 *
 * `packages/opencode/src/runtime/capability.ts` is the server-side source of
 * truth: an operation marked `unsupported` answers 501 for a DSH session. The
 * UI needs the same answer *before* it calls, so that an entry is hidden or its
 * limit is explained instead of failing with a raw 501. The app cannot import
 * the server module, so the list is mirrored here and the mirror is asserted by
 * the test next to this file.
 *
 * Detection: every session the DSH backend projects carries the slug
 * `dsh-<dsh session id>` (`session-view.ts` `buildSessionInfo`). Sessions of the
 * in-tree backend never do, so they keep every entry point.
 */

/** Slug prefix of a session projected from the DSH backend. */
export const RUNTIME_SESSION_SLUG_PREFIX = "dsh-"

/** Mirror of the `unsupported` rows of the server capability matrix. */
export const RUNTIME_UNSUPPORTED_OPERATIONS = [
  "session.share",
  "session.unshare",
  "session.sharePreview",
  "session.init",
  "session.summarize",
  "session.shell",
  "session.update.permission",
] as const

export type RuntimeUnsupportedOperation = (typeof RUNTIME_UNSUPPORTED_OPERATIONS)[number]

const RUNTIME_UNSUPPORTED_CODE = "runtime/unsupported"

/** How deep a 501 payload may be buried in what the SDK client throws. */
const MAX_PAYLOAD_DEPTH = 4

export function isRuntimeUnsupportedOperation(value: unknown): value is RuntimeUnsupportedOperation {
  return RUNTIME_UNSUPPORTED_OPERATIONS.includes(value as RuntimeUnsupportedOperation)
}

/** True when the session is served by the DSH backend. */
export function isRuntimeSession(session: unknown) {
  const slug = (session as { slug?: unknown } | null | undefined)?.slug
  return typeof slug === "string" && slug.startsWith(RUNTIME_SESSION_SLUG_PREFIX)
}

function findUnsupportedOperation(value: unknown, depth: number, seen: Set<object>): RuntimeUnsupportedOperation | undefined {
  if (depth > MAX_PAYLOAD_DEPTH || typeof value !== "object" || value === null || seen.has(value)) return undefined
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findUnsupportedOperation(item, depth + 1, seen)
      if (hit !== undefined) return hit
    }
    return undefined
  }
  const record = value as Record<string, unknown>
  if (record.code === RUNTIME_UNSUPPORTED_CODE && isRuntimeUnsupportedOperation(record.operation)) return record.operation
  for (const nested of Object.values(record)) {
    const hit = findUnsupportedOperation(nested, depth + 1, seen)
    if (hit !== undefined) return hit
  }
  return undefined
}

/**
 * The operation a failure reports as unsupported by the runtime, wherever the
 * SDK client put the 501 payload (thrown error, `data.error`, …), or undefined
 * for any other failure.
 */
export function unsupportedOperationOf(error: unknown): RuntimeUnsupportedOperation | undefined {
  return findUnsupportedOperation(error, 0, new Set())
}

export type ReasoningEffortRefusal = {
  code: "session/reasoning-effort-unavailable"
  message?: string
  reasoningEffort?: string
  supported?: string[]
}

function findReasoningRefusal(
  value: unknown,
  depth: number,
  seen: Set<object>,
): Record<string, unknown> | undefined {
  if (depth > MAX_PAYLOAD_DEPTH || typeof value !== "object" || value === null || seen.has(value)) return undefined
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findReasoningRefusal(item, depth + 1, seen)
      if (hit !== undefined) return hit
    }
    return undefined
  }
  const record = value as Record<string, unknown>
  if (record.code === "session/reasoning-effort-unavailable") return record
  for (const nested of Object.values(record)) {
    const hit = findReasoningRefusal(nested, depth + 1, seen)
    if (hit !== undefined) return hit
  }
  return undefined
}

/** M11-0-13: the dedicated UI mapping for an unsupported reasoning effort. */
export function reasoningEffortRefusalOf(error: unknown): ReasoningEffortRefusal | undefined {
  const record = findReasoningRefusal(error, 0, new Set())
  if (!record) return undefined
  return {
    code: "session/reasoning-effort-unavailable",
    ...(typeof record.message === "string" ? { message: record.message } : {}),
    ...(typeof record.reasoningEffort === "string" ? { reasoningEffort: record.reasoningEffort } : {}),
    ...(Array.isArray(record.supported)
      ? { supported: record.supported.filter((value): value is string => typeof value === "string") }
      : {}),
  }
}

/** Live share preview: not served for a DSH session, the export link still is. */
export function sharePreviewPlan(session: unknown) {
  if (isRuntimeSession(session)) {
    return { request: false as const, reasonKey: "session.runtime.sharePreviewUnavailable" as const }
  }
  return { request: true as const }
}

/** Shell mode: refused with an explanation for a DSH session. */
export function shellSubmitPlan(session: unknown) {
  if (isRuntimeSession(session)) {
    return {
      send: false as const,
      titleKey: "prompt.toast.shellUnsupported.title" as const,
      descriptionKey: "prompt.toast.shellUnsupported.description" as const,
    }
  }
  return { send: true as const }
}

/** Commands that only exist on the in-tree backend. */
export function sessionCommandVisibility(session: unknown) {
  if (isRuntimeSession(session)) return { share: false, unshare: false, summarize: false }
  return { share: true, unshare: true, summarize: true }
}

/**
 * Delete / edit / retract / revert of a DSH session only change the product's
 * display layer; the DSH context keeps every message.
 */
export function displayOnlyNoticeKey(session: unknown) {
  if (isRuntimeSession(session)) return "session.runtime.displayOnlyNotice" as const
  return undefined
}

/**
 * A DSH session answers `session.diff` with an empty list because the backend
 * exposes no file snapshots: an empty diff means "cannot get the changes", not
 * "no file was modified".
 */
export function diffEmptyTextKey(session: unknown, diffs: readonly unknown[]) {
  if (diffs.length > 0 || !isRuntimeSession(session)) return undefined
  return "session.review.diffUnavailable" as const
}
