/**
 * Session capability matrix for the DSH backend (sixth review P1-06).
 *
 * native        — DSH provides the operation directly
 * overlay       — product-side state/log projection implements it
 * overlay-files — implemented by stopping the runtime and removing the log
 * overlay-empty — endpoint is served but has no DSH data
 * supported     — served from a DSH plugin's own data, with no product overlay
 *                 (M10-C-1: `session.diff` reads `dsh-workspace-changes`)
 * unsupported   — explicitly not provided; the route answers 501
 *
 * M8-F: this matrix is the single source of truth. The `supported` list a 501
 * answer hands to the client is derived from it, so the two cannot drift.
 */
export const RUNTIME_CAPABILITY_MATRIX = {
  "session.list": "native",
  "session.get": "native",
  "session.messages": "native",
  "session.message": "native",
  "session.prompt": "native",
  "session.prompt_async": "native",
  "session.abort": "native",
  /** DSH has no native continue; the host injects a recovery prompt (overlay). */
  "session.continue": "overlay",
  "session.fork": "native",
  "session.rename": "native",
  "session.update.title": "native",
  "session.update.pinned": "overlay",
  "session.update.archived": "overlay",
  "session.update.sort_order": "overlay",
  "session.update.permission": "unsupported",
  "session.create": "native",
  "session.delete": "overlay-files",
  "session.archive": "overlay",
  "session.reorder": "overlay",
  "session.todo": "overlay",
  "session.children": "native",
  /** M10-C-1: the files a turn really changed, from `workspace/changes`. */
  "session.diff": "supported",
  /** Portable export over the projected messages (not a DSH-native export). */
  "session.export": "overlay",
  /** DSH has no share service: `/share` answers 501 (the portable exporter is not a share). */
  "session.share": "unsupported",
  "session.unshare": "unsupported",
  "session.sharePreview": "unsupported",
  "session.init": "unsupported",
  "session.summarize": "unsupported",
  "session.shell": "unsupported",
  /** Known commands become a prompt; an unknown command is refused with 501. */
  "session.command": "overlay",
  "session.revert": "overlay",
  "session.unrevert": "overlay",
  "session.deleteMessage": "overlay",
  "session.updateMessagePart": "overlay",
} as const

export type SessionCapability = (typeof RUNTIME_CAPABILITY_MATRIX)[keyof typeof RUNTIME_CAPABILITY_MATRIX]

/** Operations a DSH session really serves; everything else answers 501. */
export const RUNTIME_SUPPORTED_OPERATIONS = Object.entries(RUNTIME_CAPABILITY_MATRIX)
  .filter(([, level]) => level !== "unsupported")
  .map(([operation]) => operation)

export * as RuntimeCapability from "./capability"
