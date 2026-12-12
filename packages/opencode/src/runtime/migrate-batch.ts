import { readdir, rm, stat } from "node:fs/promises"
import path from "node:path"
import type { ControlPlane } from "./control"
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
