import { readStoredDraft, writeStoredDraft } from "./draft-storage"

/**
 * Per-draft serialized save queue.
 *
 * - independent from any component lifecycle (a switch/unmount can enqueue the
 *   last snapshot and the queue keeps writing it);
 * - serializes writes for the same draft id and coalesces redundant ones;
 * - uses the server revision returned by the previous save, so an older write
 *   can never overwrite a newer one;
 * - keeps the local snapshot pending until a save succeeds, and stops on
 *   revision conflicts instead of silently discarding local content.
 */
export type DraftSnapshot = {
  key: string
  scope: string
  draftId: string
  sessionId?: string
  projectId?: string
  groupId?: string
  directory?: string
  revision?: number
  persisted?: boolean
  content: unknown
  previewText: string
  nonEmpty: boolean
  attachments: unknown[]
  generation: number
  at: number
}

export type DraftSaveResult = {
  id: string
  revision: number
}

export type DraftSaver = {
  save: (snapshot: DraftSnapshot, state: { revision?: number; persisted: boolean }) => Promise<DraftSaveResult>
  onConflict?: (snapshot: DraftSnapshot, error: unknown) => void
  onError?: (snapshot: DraftSnapshot, error: unknown) => void
}

type DraftQueueState = {
  revision?: number
  persisted: boolean
  conflict: boolean
}

type Entry = {
  snapshot: DraftSnapshot
  saver: DraftSaver
  dirty: boolean
  timer?: ReturnType<typeof setTimeout>
  inflight?: Promise<void>
  retries: number
}

const states = new Map<string, DraftQueueState>()
const entries = new Map<string, Entry>()
const MAX_RETRIES = 2

function errorCode(error: unknown) {
  if (!error || typeof error !== "object") return undefined
  if ("code" in error && typeof (error as { code?: unknown }).code === "string") {
    return (error as { code: string }).code
  }
  if ("data" in error) {
    const data = (error as { data?: { code?: unknown } }).data
    if (typeof data?.code === "string") return data.code
  }
  return undefined
}

export function setDraftQueueState(key: string, state: Partial<DraftQueueState>) {
  const current = states.get(key) ?? { persisted: false, conflict: false }
  states.set(key, { ...current, ...state })
}

export function getDraftQueueState(key: string): DraftQueueState | undefined {
  return states.get(key)
}

function localPayload(snapshot: DraftSnapshot, pending: boolean, revision: number | undefined) {
  return {
    draftId: snapshot.draftId,
    sessionId: snapshot.sessionId,
    projectId: snapshot.projectId,
    groupId: snapshot.groupId,
    directory: snapshot.directory,
    revision,
    content: snapshot.content,
    attachments: snapshot.attachments,
    pending,
    at: snapshot.at,
  }
}

export function enqueueDraftSave(snapshot: DraftSnapshot, saver: DraftSaver, delay = 400) {
  const state = states.get(snapshot.key) ?? {
    revision: snapshot.revision,
    persisted: snapshot.persisted ?? false,
    conflict: false,
  }
  if (state.revision === undefined && snapshot.revision !== undefined) state.revision = snapshot.revision
  states.set(snapshot.key, state)
  const existing = entries.get(snapshot.key)
  const entry: Entry = existing ?? {
    snapshot,
    saver,
    dirty: false,
    retries: 0,
  }
  entry.snapshot = snapshot
  entry.saver = saver
  entry.dirty = true
  if (entry.retries > 0 && delay < 400) entry.retries = 0
  entries.set(snapshot.key, entry)
  writeStoredDraft(snapshot.key, localPayload(snapshot, true, state.revision ?? snapshot.revision))

  if (entry.timer) {
    clearTimeout(entry.timer)
    entry.timer = undefined
  }
  if (state.conflict) return
  if (!state.persisted && !snapshot.nonEmpty && snapshot.attachments.length === 0) return
  if (entry.inflight) return
  entry.timer = setTimeout(() => {
    entry.timer = undefined
    void flushDraft(snapshot.key)
  }, delay)
}

export async function flushDraft(key: string): Promise<void> {
  const entry = entries.get(key)
  if (!entry) return
  if (entry.timer) {
    clearTimeout(entry.timer)
    entry.timer = undefined
  }
  if (entry.inflight) {
    await entry.inflight
    if (entry.dirty) return flushDraft(key)
    return
  }
  const state = states.get(key) ?? { persisted: false, conflict: false }
  states.set(key, state)
  if (state.conflict) return
  if (!entry.dirty) return
  const snapshot = entry.snapshot
  if (!state.persisted && !snapshot.nonEmpty && snapshot.attachments.length === 0) {
    entry.dirty = false
    writeStoredDraft(key, localPayload(snapshot, false, state.revision ?? snapshot.revision))
    return
  }
  entry.dirty = false
  const task = (async () => {
    try {
      const saved = await entry.saver.save(snapshot, {
        revision: state.revision,
        persisted: state.persisted,
      })
      state.revision = Number(saved.revision)
      state.persisted = true
      state.conflict = false
      entry.retries = 0
      if (entry.snapshot === snapshot) {
        writeStoredDraft(key, localPayload(snapshot, false, state.revision ?? snapshot.revision))
      }
    } catch (error) {
      const code = errorCode(error)
      if (code === "DRAFT_REVISION_CONFLICT" || code === "DRAFT_PENDING_SUBMISSION") {
        state.conflict = true
        entry.saver.onConflict?.(snapshot, error)
      } else {
        entry.saver.onError?.(snapshot, error)
        if (entry.retries < MAX_RETRIES) {
          entry.retries += 1
          entry.dirty = true
          entry.timer = setTimeout(() => {
            entry.timer = undefined
            void flushDraft(key)
          }, 800 * entry.retries)
        }
      }
    } finally {
      entry.inflight = undefined
    }
    if (entry.dirty && !state.conflict && !entry.timer) void flushDraft(key)
  })()
  entry.inflight = task
  await task
}

export function flushAllDrafts() {
  for (const key of entries.keys()) void flushDraft(key)
}

export function hasDraftConflict(key: string) {
  return states.get(key)?.conflict === true
}

export function markDraftConflict(key: string) {
  const state = states.get(key) ?? { persisted: false, conflict: false }
  state.conflict = true
  states.set(key, state)
}

/** Test helper. */
export function resetDraftQueue() {
  for (const entry of entries.values()) {
    if (entry.timer) clearTimeout(entry.timer)
  }
  entries.clear()
  states.clear()
}

/** Test helper: read the last local snapshot. */
export function peekStoredDraft(key: string) {
  return readStoredDraft(key)
}

let exitHandlersInstalled = false
function installExitHandlers() {
  if (exitHandlersInstalled) return
  exitHandlersInstalled = true
  if (typeof window === "undefined") return
  window.addEventListener("pagehide", () => flushAllDrafts())
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) flushAllDrafts()
  })
}

installExitHandlers()
