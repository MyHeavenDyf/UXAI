/**
 * Session capability matrix for the DSH backend (sixth review P1-06).
 *
 * native        — DSH provides the operation directly
 * overlay       — product-side state/log projection implements it
 * overlay-files — implemented by stopping the runtime and removing the log
 * overlay-empty — endpoint is served but has no DSH data (e.g. file diffs)
 * unsupported   — explicitly not provided; the route answers 501
 */
export const RUNTIME_CAPABILITY_MATRIX = {
  "session.list": "native",
  "session.get": "native",
  "session.messages": "native",
  "session.message": "native",
  "session.prompt": "native",
  "session.prompt_async": "native",
  "session.abort": "native",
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
  "session.diff": "overlay-empty",
  "session.export": "native",
  "session.share": "native",
  "session.unshare": "unsupported",
  "session.sharePreview": "unsupported",
  "session.init": "unsupported",
  "session.summarize": "unsupported",
  "session.shell": "unsupported",
  "session.revert": "overlay",
  "session.unrevert": "overlay",
  "session.deleteMessage": "overlay",
  "session.updateMessagePart": "overlay",
} as const

export type SessionCapability = (typeof RUNTIME_CAPABILITY_MATRIX)[keyof typeof RUNTIME_CAPABILITY_MATRIX]

export * as RuntimeCapability from "./capability"
