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
  /** Monotonic per-draft edit version used to decide whether a failed send may be restored. */
  editVersion?: number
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
  /** Draft id kept in the lightweight state so failed entries can still be cleaned up. */
  draftId?: string
  /** Stable failure after the automatic retry budget was exhausted. */
  failed?: "body" | "attachments"
  failedFingerprint?: string
  /** Last fully settled version, used to make same-content remounts idempotent. */
  saved?: { editVersion?: number; contentHash: string }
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
  /** Sent version that must be consumed once the current save work settles. */
  consume?: { snapshot: DraftSnapshot; saver: DraftSaver }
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
  const current = states.get(key)
  if (!current) {
    touchState(key, {
      ...state,
      persisted: state.persisted ?? false,
      conflict: state.conflict ?? false,
    })
    return
  }
  // Keep the state object identity stable: an in-flight save holds this exact
  // reference and will update it when the server responds.
  const entry = entries.get(key)
  const active =
    entry !== undefined &&
    (entry.dirty ||
      entry.inflight !== undefined ||
      entry.syncPending ||
      entry.retries > 0 ||
      entry.timer !== undefined ||
      entry.consume !== undefined)
  if (state.draftId !== undefined) current.draftId = state.draftId
  if (state.conflict === true) current.conflict = true
  if (!active) {
    if (current.conflict) {
      // A reload may only clear a conflict when the local pending snapshot is
      // already based on that exact, strictly newer server revision. Otherwise
      // keep the old revision and the conflict protection untouched.
      if (
        state.conflict === false &&
        state.revision !== undefined &&
        (current.revision === undefined || state.revision > current.revision)
      ) {
        const stored = readStoredDraft(key)
        if (stored?.pending === true && stored.revision === state.revision) {
          current.conflict = false
          current.revision = state.revision
          if (state.persisted !== undefined) current.persisted = state.persisted
        }
      }
    } else {
      const previousRevision = current.revision
      let revisionApplied = false
      if (state.revision !== undefined) {
        if (previousRevision === undefined || state.revision >= previousRevision) {
          current.revision = state.revision
          revisionApplied = true
        }
      } else if ("revision" in state && previousRevision === undefined) {
        current.revision = undefined
        revisionApplied = true
      }
      if (state.persisted !== undefined) {
        if (revisionApplied || previousRevision === undefined) current.persisted = state.persisted
        else if (state.persisted) current.persisted = true
      }
    }
  }
  touchState(key, current)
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
    editVersion: snapshot.editVersion,
    at: snapshot.at,
  }
}

function hashText(value: string) {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return `${value.length}:${(hash >>> 0).toString(36)}`
}

function normalizeDraftContent(content: unknown) {
  if (!content || typeof content !== "object") return content
  const item = content as { text?: unknown; files?: unknown; doc?: unknown }
  return { text: item.text, files: item.files, doc: item.doc }
}

/** Stable full-content identity (text, doc/mentions, files and attachment identity). */
export function draftContentFingerprint(content: unknown, attachments: readonly unknown[]) {
  const keys = attachments
    .map((attachment) => {
      if (!attachment || typeof attachment !== "object") return ""
      const item = attachment as { id?: unknown; path?: unknown; filename?: unknown; status?: unknown }
      return [item.id, item.path, item.filename, item.status]
        .filter((value): value is string => typeof value === "string")
        .join("|")
    })
    .join(",")
  return hashText(`${JSON.stringify(normalizeDraftContent(content))}|${keys}`)
}

function snapshotContentHash(snapshot: DraftSnapshot) {
  return draftContentFingerprint(snapshot.content, snapshot.attachments)
}

function failureFingerprint(snapshot: DraftSnapshot) {
  // Failure identity is the content itself, not the transient edit counter, so
  // remounting the same failed draft cannot reset the retry budget.
  return snapshotContentHash(snapshot)
}

function sameSnapshotVersion(left: DraftSnapshot, right: DraftSnapshot) {
  if (left.editVersion !== undefined && right.editVersion !== undefined && left.editVersion !== right.editVersion) {
    return false
  }
  return snapshotContentHash(left) === snapshotContentHash(right)
}

function savedVersionMatches(saved: NonNullable<DraftQueueState["saved"]>, snapshot: DraftSnapshot) {
  if (saved.editVersion !== undefined && snapshot.editVersion !== undefined && saved.editVersion !== snapshot.editVersion) {
    return false
  }
  return saved.contentHash === snapshotContentHash(snapshot)
}

function markSaved(state: DraftQueueState, snapshot: DraftSnapshot) {
  state.saved = { editVersion: snapshot.editVersion, contentHash: snapshotContentHash(snapshot) }
}

function emptyDraftSnapshot(
  sent: DraftSnapshot,
  revision: number | undefined,
  persisted: boolean,
): DraftSnapshot {
  return {
    ...sent,
    content: { text: "", files: [], doc: { type: "doc", content: [{ type: "paragraph" }] } },
    previewText: "",
    nonEmpty: false,
    attachments: [],
    revision,
    persisted,
    editVersion: (sent.editVersion ?? 0) + 1,
    at: Date.now(),
  }
}

function hasPendingWork(entry: Entry) {
  return entry.dirty || entry.syncPending
}

/** Drop an in-memory entry without deleting the local snapshot or revision state. */
function dropEntry(key: string, entry: Entry) {
  if (entry.timer) clearTimeout(entry.timer)
  entry.timer = undefined
  entry.released = true
  if (entries.get(key) === entry) entries.delete(key)
  const intent = entry.consume
  entry.consume = undefined
  if (!intent) return
  const state = states.get(key)
  if (!state || state.conflict) return
  // The sent version is still the latest content. Consume it with the normal
  // empty-snapshot path even though the draft save itself exhausted retries.
  enqueueDraftSave(emptyDraftSnapshot(intent.snapshot, state.revision, state.persisted), intent.saver, 0)
}

function maybeConsumeSent(key: string, entry: Entry) {
  const intent = entry.consume
  if (!intent) return
  if (!sameSnapshotVersion(entry.snapshot, intent.snapshot)) {
    // A newer edit/attachment arrived while the sent version was saving.
    entry.consume = undefined
    return
  }
  if (entry.dirty || entry.inflight || entry.syncPending || entry.retries > 0 || entry.timer) return
  entry.consume = undefined
  const state = states.get(key)
  if (!state || state.conflict) return
  enqueueDraftSave(emptyDraftSnapshot(intent.snapshot, state.revision, state.persisted), intent.saver, 0)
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
  state.draftId = snapshot.draftId
  if (state.failed) {
    if (state.failedFingerprint === failureFingerprint(snapshot)) {
      // Reopening/remounting the same failed content must not reset the retry
      // budget or start another request loop. Keep the local pending snapshot.
      touchState(snapshot.key, state)
      writeStoredDraft(snapshot.key, localPayload(snapshot, true, state.revision ?? snapshot.revision))
      return
    }
    delete state.failed
    delete state.failedFingerprint
  }
  touchState(snapshot.key, state)
  if (state.conflict) {
    writeStoredDraft(snapshot.key, localPayload(snapshot, true, state.revision ?? snapshot.revision))
    return
  }
  const existing = entries.get(snapshot.key)
  if (existing && sameSnapshotVersion(existing.snapshot, snapshot)) {
    // Same effective version/content is idempotent: keep the existing timer,
    // retry budget and in-flight work untouched.
    return
  }
  if (!existing && state.saved && savedVersionMatches(state.saved, snapshot)) {
    // The same settled content was re-enqueued (page remount/restore); it is
    // already persisted, so do not produce another body write.
    return
  }
  if (existing) existing.consume = undefined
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
  // A genuine new edit/attachment starts a fresh retry budget.
  entry.retries = 0
  entry.syncRetries = 0
  entries.set(snapshot.key, entry)
  writeStoredDraft(snapshot.key, localPayload(snapshot, true, state.revision ?? snapshot.revision))

  if (entry.timer) {
    clearTimeout(entry.timer)
    entry.timer = undefined
  }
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
        if (!entry.syncPending && !entry.dirty) markSaved(state, snapshot)
      }
    } catch (error) {
      if (entry.released) return
      const code = errorCode(error)
      if (code === "DRAFT_REVISION_CONFLICT" || code === "DRAFT_PENDING_SUBMISSION") {
        state.conflict = true
        entry.saver.onConflict?.(snapshot, error)
        dropEntry(key, entry)
      } else {
        entry.saver.onError?.(snapshot, error)
        if (entry.dirty) return
        if (entry.retries < MAX_RETRIES) {
          entry.retries += 1
          entry.dirty = true
          entry.timer = setTimeout(() => {
            entry.timer = undefined
            void flushDraft(key)
          }, 800 * entry.retries)
        } else {
          // The final automatic attempt failed. Stop retrying, keep the local
          // pending snapshot and revision, and release the large in-memory
          // entry (content/attachments/saver closure) until the user edits or
          // explicitly retries.
          state.failed = "body"
          state.failedFingerprint = failureFingerprint(snapshot)
          dropEntry(key, entry)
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
        markSaved(state, snapshot)
        writeStoredDraft(key, localPayload(snapshot, false, state.revision))
      }
    } catch (error) {
      if (entry.released) return
      entry.saver.onError?.(snapshot, error)
      if (entry.dirty) return
      if (entry.syncRetries < MAX_RETRIES) {
        entry.syncRetries += 1
        entry.timer = setTimeout(() => {
          entry.timer = undefined
          void flushDraft(key)
        }, 800 * entry.syncRetries)
      } else {
        state.failed = "attachments"
        state.failedFingerprint = failureFingerprint(snapshot)
        dropEntry(key, entry)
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
    maybeConsumeSent(key, entry)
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

/** True while the queue has unsaved, in-flight, syncing, retrying or consuming work. */
export function hasActiveDraftWork(key: string) {
  const entry = entries.get(key)
  if (!entry) return false
  return (
    entry.dirty ||
    entry.inflight !== undefined ||
    entry.syncPending ||
    entry.retries > 0 ||
    entry.timer !== undefined ||
    entry.consume !== undefined
  )
}

export function hasDraftConflict(key: string) {
  return states.get(key)?.conflict === true
}

export function markDraftConflict(key: string) {
  const state = states.get(key)
  if (!state) {
    touchState(key, { persisted: false, conflict: true })
    return
  }
  state.conflict = true
  touchState(key, state)
}

/** Drop the in-memory entry while keeping the lightweight revision state. */
export function releaseDraft(key: string) {
  const entry = entries.get(key)
  if (entry?.timer) clearTimeout(entry.timer)
  if (entry) entry.released = true
  entries.delete(key)
}

function storedMatchesSnapshot(
  stored: NonNullable<ReturnType<typeof readStoredDraft>>,
  snapshot: DraftSnapshot,
) {
  if (stored.editVersion !== undefined && snapshot.editVersion !== undefined) {
    if (stored.editVersion !== snapshot.editVersion) return false
  }
  return draftContentFingerprint(stored.content, stored.attachments) === snapshotContentHash(snapshot)
}

function snapshotContentMatches(left: DraftSnapshot, right: DraftSnapshot) {
  return snapshotContentHash(left) === snapshotContentHash(right)
}

/**
 * Consume a draft after its message was sent successfully.
 *
 * Newer edits/attachments and in-flight/pending work are never cancelled: the
 * normal save queue owns reclamation. Only when the queue (or local snapshot)
 * still holds exactly the submitted version do we replace it with an empty
 * snapshot, so the old sent content cannot reappear from the server draft.
 */
export function completeDraftSend(input: {
  key: string
  sentSnapshot: DraftSnapshot
  saver: DraftSaver
}): boolean {
  const { key, sentSnapshot, saver } = input
  const sentVersion = sentSnapshot.editVersion
  const state = states.get(key)
  if (state?.conflict) return false
  const entry = entries.get(key)
  if (entry) {
    if (sentVersion === undefined || entry.snapshot.editVersion !== sentVersion) return false
    if (!snapshotContentMatches(entry.snapshot, sentSnapshot)) return false
    const busy =
      entry.dirty ||
      entry.inflight !== undefined ||
      entry.syncPending ||
      entry.retries > 0 ||
      entry.timer !== undefined
    if (busy) {
      // The same sent version is still saving/syncing/backing off. Record the
      // intent and consume it from the existing completion callback; newer
      // edits will clear the intent instead.
      entry.consume = { snapshot: sentSnapshot, saver }
      return true
    }
  } else {
    const stored = readStoredDraft(key)
    if (!stored) return false
    if (stored.pending === false && stored.content.text.trim().length === 0 && stored.attachments.length === 0) return false
    if (!storedMatchesSnapshot(stored, sentSnapshot)) return false
  }
  const stored = entry ? undefined : readStoredDraft(key)
  enqueueDraftSave(
    emptyDraftSnapshot(
      sentSnapshot,
      stored?.revision ?? state?.revision ?? sentSnapshot.revision,
      stored?.revision !== undefined || state?.persisted || sentSnapshot.persisted === true,
    ),
    saver,
    0,
  )
  return true
}

/** Lightweight read of the latest in-memory snapshot for a draft key. */
export function peekDraftSnapshot(key: string) {
  return entries.get(key)?.snapshot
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
  for (const [key, state] of [...states]) {
    if (state.draftId === draftId) forgetDraft(key)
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
