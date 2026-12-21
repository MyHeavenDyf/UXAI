import { readStoredDraft, removeStoredDraft, writeStoredDraft } from "./draft-storage"

/**
 * Per-draft serialized save queue.
 *
 * - independent from any component lifecycle (a switch/unmount can enqueue the
 *   last snapshot and the queue keeps writing it);
 * - serializes writes for the same draft id and coalesces redundant ones;
 * - uses the server revision returned by the previous save, so an older write
 *   can never overwrite a newer one;
 * - keeps the local snapshot pending until the body and its attachments are
 *   saved, and stops on revision conflicts instead of silently discarding local
 *   content;
 * - releases the full entry (snapshot, attachments, saver closure) once a save
 *   has fully settled, while keeping a bounded revision cache so a later edit
 *   does not produce a false conflict.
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
  /**
   * Sync attachments after the body has been saved. The queue records the
   * returned revision before calling this, so an attachment failure retries
   * only this step instead of re-saving the body with a stale revision.
   */
  syncAttachments?: (snapshot: DraftSnapshot, state: { revision?: number; persisted: boolean }) => Promise<void>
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
  syncPending: boolean
  syncRetries: number
  released: boolean
}

const states = new Map<string, DraftQueueState>()
const entries = new Map<string, Entry>()
const MAX_RETRIES = 2
const MAX_STATES = 256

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

function touchState(key: string, state: DraftQueueState) {
  states.delete(key)
  states.set(key, state)
  if (states.size <= MAX_STATES) return
  for (const [candidate, value] of states) {
    if (states.size <= MAX_STATES) break
    if (entries.has(candidate)) continue
    if (value.conflict) continue
    states.delete(candidate)
  }
}

export function setDraftQueueState(key: string, state: Partial<DraftQueueState>) {
  const current = states.get(key) ?? { persisted: false, conflict: false }
  touchState(key, { ...current, ...state })
}

export function getDraftQueueState(key: string): DraftQueueState | undefined {
  const state = states.get(key)
  if (!state) return undefined
  touchState(key, state)
  return state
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

function hasPendingWork(entry: Entry) {
  return entry.dirty || (entry.syncPending && entry.syncRetries <= MAX_RETRIES)
}

function releaseEntry(key: string, entry: Entry) {
  if (entries.get(key) !== entry) return
  if (entry.dirty || entry.syncPending || entry.timer || entry.retries > 0) return
  if (states.get(key)?.conflict) return
  entries.delete(key)
}

export function enqueueDraftSave(snapshot: DraftSnapshot, saver: DraftSaver, delay = 400) {
  const state = states.get(snapshot.key) ?? {
    revision: snapshot.revision,
    persisted: snapshot.persisted ?? false,
    conflict: false,
  }
  if (state.revision === undefined && snapshot.revision !== undefined) state.revision = snapshot.revision
  if (!state.persisted && snapshot.persisted) state.persisted = true
  touchState(snapshot.key, state)
  const existing = entries.get(snapshot.key)
  const entry: Entry = existing ?? {
    snapshot,
    saver,
    dirty: false,
    retries: 0,
    syncPending: false,
    syncRetries: 0,
    released: false,
  }
  entry.snapshot = snapshot
  entry.saver = saver
  entry.dirty = true
  entry.syncRetries = 0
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

async function runEntry(key: string, entry: Entry, state: DraftQueueState) {
  if (entry.dirty) {
    const snapshot = entry.snapshot
    if (!state.persisted && !snapshot.nonEmpty && snapshot.attachments.length === 0) {
      entry.dirty = false
      writeStoredDraft(key, localPayload(snapshot, false, state.revision ?? snapshot.revision))
      return
    }
    entry.dirty = false
    try {
      const saved = await entry.saver.save(snapshot, {
        revision: state.revision,
        persisted: state.persisted,
      })
      if (entry.released) return
      state.revision = Number(saved.revision)
      state.persisted = true
      state.conflict = false
      entry.retries = 0
      entry.syncPending = !!entry.saver.syncAttachments
      entry.syncRetries = 0
      if (entry.snapshot === snapshot) {
        // Keep the local snapshot pending until the attachments have synced too.
        writeStoredDraft(key, localPayload(snapshot, entry.syncPending, state.revision))
      }
    } catch (error) {
      if (entry.released) return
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
      return
    }
  }

  if (entry.syncPending && entry.saver.syncAttachments) {
    if (entry.dirty) return
    const snapshot = entry.snapshot
    try {
      await entry.saver.syncAttachments(snapshot, {
        revision: state.revision,
        persisted: state.persisted,
      })
      if (entry.released) return
      entry.syncRetries = 0
      if (entry.snapshot === snapshot && !entry.dirty) {
        entry.syncPending = false
        writeStoredDraft(key, localPayload(snapshot, false, state.revision))
      }
    } catch (error) {
      if (entry.released) return
      entry.saver.onError?.(snapshot, error)
      if (entry.syncRetries < MAX_RETRIES) {
        entry.syncRetries += 1
        entry.timer = setTimeout(() => {
          entry.timer = undefined
          void flushDraft(key)
        }, 800 * entry.syncRetries)
      }
    }
  }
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
    if (entries.get(key) === entry && hasPendingWork(entry)) return flushDraft(key)
    return
  }
  const state = states.get(key) ?? { persisted: false, conflict: false }
  touchState(key, state)
  if (state.conflict) return
  if (!hasPendingWork(entry)) return
  const task = (async () => {
    try {
      await runEntry(key, entry, state)
    } finally {
      entry.inflight = undefined
    }
    if (entry.released) return
    releaseEntry(key, entry)
    if (entries.get(key) === entry && hasPendingWork(entry) && !state.conflict && !entry.timer) {
      void flushDraft(key)
    }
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
  touchState(key, { ...state, conflict: true })
}

/** Drop the in-memory entry while keeping the lightweight revision state. */
export function releaseDraft(key: string) {
  const entry = entries.get(key)
  if (entry?.timer) clearTimeout(entry.timer)
  if (entry) entry.released = true
  entries.delete(key)
}

/** Drop all cache for a draft that was sent, discarded or deleted. */
export function forgetDraft(key: string) {
  releaseDraft(key)
  states.delete(key)
  removeStoredDraft(key)
}

/** Release caches for every entry belonging to a draft id. */
export function forgetDraftByDraftId(draftId: string) {
  for (const [key, entry] of [...entries]) {
    if (entry.snapshot.draftId === draftId) forgetDraft(key)
  }
}

export function draftQueueStats() {
  return { entries: entries.size, states: states.size }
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
