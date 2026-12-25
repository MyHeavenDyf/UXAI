import type { ControlPlane } from "./control"
import { exportSessionHistory } from "./history-export"
import { RuntimeSessionMap } from "./session-map"
import type { SessionID } from "@/session/schema"

export type MigrationResult = {
  dshSessionID: string
  octoSessionID: string
  events: number
  turns: number
}

/**
 * Migrate one OctoAgent session into the DSH event log and record the shadow
 * mapping (phase 4).
 *
 * The source database is only read; the durable write happens inside DSH
 * through `ctx.sessionPersistence`, and the identity mapping is stored in
 * `runtime_session_map` so read models, the tool bridge and the product layer
 * can resolve the session later.
 */
export async function migrateSessionToDsh(control: ControlPlane, sessionID: SessionID): Promise<MigrationResult> {
  const exported = exportSessionHistory(sessionID)
  if (!exported) throw new Error(`session ${sessionID} not found`)

  const result = await control.migrate(
    { id: exported.id, directory: exported.directory, createdAt: exported.createdAt },
    exported.messages,
  )

  RuntimeSessionMap.upsert({
    dshSessionID: result.sessionId,
    octoSessionID: exported.id,
    directory: exported.directory,
    ...(exported.title === undefined ? {} : { title: exported.title }),
    createdAt: exported.createdAt,
    engine: "legacy",
    migrated: true,
  })

  return { dshSessionID: result.sessionId, octoSessionID: exported.id, events: result.events, turns: result.turns }
}
