import { cp, mkdir, readdir, rm, stat } from "node:fs/promises"
import path from "node:path"
import type { ControlPlane } from "./control"
import { exportSessionHistory } from "./history-export"
import { migrateSessionToDsh } from "./migrate-session"
import { refreshSessionProjection, removeProjection } from "./read-model"
import { RuntimeSessionMap } from "./session-map"
import type { SessionID } from "@/session/schema"

export type BatchResult = {
  migrated: string[]
  skipped: string[]
  failed: Array<{ sessionID: string; error: string }>
}

/**
 * Migrate sessions one at a time (single writer per session, sequential to keep
 * the DSH write path simple) and refresh their read-model projections.
 */
export async function migrateSessions(
  control: ControlPlane,
  sessionIDs: readonly SessionID[],
  options?: { onProgress?: (done: number, total: number, sessionID: string) => void },
): Promise<BatchResult> {
  const result: BatchResult = { migrated: [], skipped: [], failed: [] }

  for (const [index, sessionID] of sessionIDs.entries()) {
    options?.onProgress?.(index, sessionIDs.length, sessionID)
    try {
      const existing = RuntimeSessionMap.byOctoSession(sessionID)
      if (existing?.migrated) {
        result.skipped.push(sessionID)
        continue
      }
      const migrated = await migrateSessionToDsh(control, sessionID)
      await refreshSessionProjection(control, {
        dshSessionID: migrated.dshSessionID,
        octoSessionID: migrated.octoSessionID,
        directory: RuntimeSessionMap.get(migrated.dshSessionID)?.directory ?? "",
        migrated: true,
      })
      result.migrated.push(sessionID)
    } catch (error) {
      result.failed.push({ sessionID, error: error instanceof Error ? error.message : String(error) })
    }
  }

  options?.onProgress?.(sessionIDs.length, sessionIDs.length, "")
  return result
}

async function findSessionDirectory(root: string, sessionID: string): Promise<string | undefined> {
  let entries: string[]
  try {
    entries = await readdir(root)
  } catch {
    return undefined
  }
  for (const entry of entries) {
    const candidate = path.join(root, entry, sessionID)
    try {
      const info = await stat(candidate)
      if (info.isDirectory()) return candidate
    } catch {
      // keep looking
    }
  }
  return undefined
}

/**
 * Roll one migrated session back.
 *
 * The OctoAgent source rows were never modified, so rollback only removes the
 * DSH-side artifacts this migration created: the stored event log, the derived
 * projection cache entry, the shadow mapping and the read-model row.
 */
export async function rollbackSession(input: { dshHome: string; dshSessionID: string }): Promise<{ removed: boolean }> {
  const sessionsRoot = path.join(input.dshHome, "sessions")
  const resolvedRoot = path.resolve(sessionsRoot)
  const directory = await findSessionDirectory(resolvedRoot, input.dshSessionID)
  let removed = false

  if (directory && path.resolve(directory).startsWith(resolvedRoot + path.sep)) {
    await rm(directory, { recursive: true, force: true })
    removed = true
  }

  const cache = path.join(input.dshHome, "storages", "session_projcache", "sessions", `${input.dshSessionID}.json`)
  if (path.resolve(cache).startsWith(path.resolve(input.dshHome) + path.sep)) {
    await rm(cache, { force: true })
  }

  RuntimeSessionMap.remove(input.dshSessionID)
  removeProjection(input.dshSessionID)
  return { removed }
}

/**
 * Event types DSH folds into surface nodes (`dsh-session-format-v3-to-v4`
 * `foldSurface`). The **first** surface event of a log must be a
 * `system/message`: DSH protects it as the "protected first surface head" and
 * refuses any later `system/message` in a log that has none, which makes the
 * stored log unreadable on the next read (runtime restart).
 */
const SURFACE_EVENT_TYPES = new Set([
  "system/message",
  "developer/message",
  "user/message",
  "assistant/message",
  "tool/result",
])

/** Events read per page while inspecting one stored log. */
const INSPECT_PAGE = 500
/** Safety bound on inspection pages, so a pathological log cannot spin forever. */
const INSPECT_MAX_PAGES = 5_000

export type MigratedLogState = {
  /** False when DSH cannot read the stored log at all (the corrupt-log symptom). */
  readable: boolean
  /** True when the log opens its surface with the protected `system/message` head. */
  protectedHead: boolean
  /** Message ids in the log that the in-tree history does not contain. */
  unknownMessageIDs: string[]
  /** Number of events read from the log (0 when it is unreadable). */
  events: number
  /** Why the log could not be read. */
  error?: string
}

/**
 * Classify an already-read event log: does it have the protected first surface
 * head, and does it carry messages the in-tree history does not know (turns
 * that ran in DSH after the migration)?
 */
export function classifyMigratedLog(events: readonly unknown[], knownMessageIDs: ReadonlySet<string>) {
  let firstSurface: string | undefined
  const unknown = new Set<string>()
  for (const raw of events) {
    const event = (raw ?? {}) as { type?: unknown; data?: Record<string, unknown> }
    const type = typeof event.type === "string" ? event.type : ""
    if (firstSurface === undefined && SURFACE_EVENT_TYPES.has(type)) firstSurface = type
    if (type !== "user/message" && type !== "assistant/message") continue
    // The migrator writes `user/message` with the message at the event root and
    // `assistant/message` with it under `data.message`.
    const message = type === "assistant/message" ? event.data?.message : event.data
    const id = typeof (message as { id?: unknown } | undefined)?.id === "string" ? (message as { id: string }).id : ""
    if (id.length > 0 && !knownMessageIDs.has(id)) unknown.add(id)
  }
  return { protectedHead: firstSurface === "system/message", unknownMessageIDs: [...unknown] }
}

/** Read a whole stored log through the control plane, one page at a time. */
export async function readSessionEvents(control: ControlPlane, dshSessionID: string): Promise<unknown[]> {
  const events: unknown[] = []
  let cursor = 0
  // Events at or below the highest sequence already collected are skipped: a
  // page read from `cursor` may repeat the event that carried that sequence.
  let seenUpTo: number | undefined
  for (let page = 0; page < INSPECT_MAX_PAGES; page++) {
    const chunk = await control.events(dshSessionID, cursor, INSPECT_PAGE)
    const batch = (chunk.events as Array<{ seq?: number }>).filter(
      (event) => seenUpTo === undefined || typeof event?.seq !== "number" || event.seq > seenUpTo,
    )
    if (batch.length === 0) break
    events.push(...batch)
    const highest = batch.reduce(
      (max, event) => (typeof event?.seq === "number" && event.seq > max ? event.seq : max),
      seenUpTo ?? 0,
    )
    if (chunk.events.length < INSPECT_PAGE || highest <= cursor) break
    cursor = highest
    seenUpTo = highest
  }
  return events
}

/**
 * Inspect the DSH log of a migrated session **read-only**.
 *
 * An unreadable log is the production symptom of a session an older migrator
 * imported (`stored log is corrupt: … system/message requires a protected
 * first surface head`); a readable log without the protected head is the same
 * defect before the next turn made it unreadable.
 */
export async function inspectMigratedSession(
  control: ControlPlane,
  dshSessionID: string,
  knownMessageIDs: ReadonlySet<string>,
): Promise<MigratedLogState> {
  try {
    const events = await readSessionEvents(control, dshSessionID)
    return { readable: true, ...classifyMigratedLog(events, knownMessageIDs), events: events.length }
  } catch (error) {
    return {
      readable: false,
      protectedHead: false,
      unknownMessageIDs: [],
      events: 0,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Copy the DSH artifacts of one session into `backupRoot` before a rollback
 * deletes them, so a re-migration can never destroy data. Returns the backup
 * directory, or undefined when the session has no stored log.
 */
export async function backupSessionArtifacts(input: {
  dshHome: string
  dshSessionID: string
  backupRoot: string
}): Promise<string | undefined> {
  const directory = await findSessionDirectory(path.resolve(path.join(input.dshHome, "sessions")), input.dshSessionID)
  const cache = path.join(input.dshHome, "storages", "session_projcache", "sessions", `${input.dshSessionID}.json`)
  const hasCache = await stat(cache).then(
    (info) => info.isFile(),
    () => false,
  )
  if (!directory && !hasCache) return undefined

  const target = path.join(input.backupRoot, input.dshSessionID)
  await mkdir(target, { recursive: true })
  if (directory) await cp(directory, path.join(target, "session"), { recursive: true, force: true })
  if (hasCache) await cp(cache, path.join(target, "session_projcache.json"), { force: true })
  return target
}

/**
 * Roll one migrated session back and migrate it again, so a session an older
 * migrator imported becomes usable after a runtime restart.
 *
 * Safety: the DSH artifacts are copied to `backupRoot` first, the OctoAgent
 * source rows are never written, and a failed re-migration is rolled back
 * again — the session is left in the clean "not migrated" state (source rows
 * intact, no DSH log, no mapping, no projection), never half migrated.
 *
 * The new log is read back once before the session is reported as migrated:
 * a re-migration that still has no protected first surface head would leave
 * the session exactly as broken as it was, so it is treated as a failure.
 */
export async function remigrateSession(input: {
  control: ControlPlane
  sessionID: SessionID
  dshHome: string
  backupRoot?: string
}): Promise<{ dshSessionID: string; octoSessionID: string; events: number; turns: number; backup?: string }> {
  const mapping = RuntimeSessionMap.byOctoSession(input.sessionID) ?? RuntimeSessionMap.get(input.sessionID)
  if (!mapping?.migrated) throw new Error(`session ${input.sessionID} was not created by a migration`)

  const backup =
    input.backupRoot === undefined
      ? undefined
      : await backupSessionArtifacts({
          dshHome: input.dshHome,
          dshSessionID: mapping.dshSessionID,
          backupRoot: input.backupRoot,
        })
  await rollbackSession({ dshHome: input.dshHome, dshSessionID: mapping.dshSessionID })

  try {
    const migrated = await migrateSessionToDsh(input.control, input.sessionID)
    await refreshSessionProjection(input.control, {
      dshSessionID: migrated.dshSessionID,
      octoSessionID: migrated.octoSessionID,
      directory: RuntimeSessionMap.get(migrated.dshSessionID)?.directory ?? "",
      migrated: true,
    })
    const known = new Set(exportSessionHistory(input.sessionID)?.messages.map((message) => message.info.id) ?? [])
    const verified = await inspectMigratedSession(input.control, migrated.dshSessionID, known)
    if (!verified.readable || !verified.protectedHead) {
      throw new Error(
        `the re-migrated log of ${input.sessionID} still has no protected first surface head` +
          (verified.error === undefined ? "" : ` (${verified.error})`),
      )
    }
    return { ...migrated, ...(backup === undefined ? {} : { backup }) }
  } catch (error) {
    // Never leave a half-migrated session behind: drop whatever the failed
    // attempt wrote (log, projection cache, mapping, read model) so the session
    // is back in the clean "not migrated" state and can simply be migrated again.
    const written = RuntimeSessionMap.byOctoSession(input.sessionID)?.dshSessionID ?? mapping.dshSessionID
    await rollbackSession({ dshHome: input.dshHome, dshSessionID: written }).catch(() => {})
    if (written !== mapping.dshSessionID) {
      await rollbackSession({ dshHome: input.dshHome, dshSessionID: mapping.dshSessionID }).catch(() => {})
    }
    throw error
  }
}
