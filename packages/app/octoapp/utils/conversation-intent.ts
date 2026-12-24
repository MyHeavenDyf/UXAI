/**
 * Explicit conversation-entry intent.
 *
 * The V2 sidebar (and the V1 new-session buttons) resolve a target project,
 * directory, group and draft id before navigating. The main conversation area
 * consumes that intent exactly once when it mounts/switches, instead of
 * re-deriving the target from mutable global state after an async create.
 *
 * Intents are intentionally module-level: the sidebar and the page are
 * different route subtrees and the page is remounted when the project
 * directory changes.
 */
export type ConversationScope = "make" | "insight"
export type ConversationIntentMode = "new" | "draft" | "session"

export type ConversationIntent = {
  seq: number
  scope: ConversationScope
  mode: ConversationIntentMode
  projectId?: string
  directory?: string
  groupId?: string
  draftId?: string
  sessionId?: string
  at: number
}

const intents = new Map<ConversationScope, ConversationIntent>()
let sequence = 0

export function createDraftId(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID()
  return `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

export function beginConversationIntent(input: Omit<ConversationIntent, "seq" | "at">): ConversationIntent {
  const intent: ConversationIntent = { ...input, seq: ++sequence, at: Date.now() }
  intents.set(input.scope, intent)
  return intent
}

export function currentConversationIntent(scope: ConversationScope): ConversationIntent | undefined {
  return intents.get(scope)
}

export function clearConversationIntent(scope: ConversationScope, seq?: number) {
  const current = intents.get(scope)
  if (!current) return
  if (seq !== undefined && current.seq !== seq) return
  intents.delete(scope)
}

export function isConversationIntentCurrent(intent: ConversationIntent) {
  const current = intents.get(intent.scope)
  return !!current && current.seq === intent.seq
}

/** Test helper. */
export function resetConversationIntents() {
  intents.clear()
  sequence = 0
}
