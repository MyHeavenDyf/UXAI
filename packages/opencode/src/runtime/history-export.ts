import { asc, eq } from "drizzle-orm"
import { Schema } from "effect"
import * as Log from "@opencode-ai/core/util/log"
import { Database } from "@/storage/db"
import { MessageTable, PartTable, SessionTable } from "@/session/session.sql"
import { MessageV2 } from "@/session/message-v2"
import type { SessionID } from "@/session/schema"

/** Neutral, read-only export of one OctoAgent session for DSH migration. */
export type ExportedSession = {
  id: string
  directory: string
  createdAt: number
  title?: string
  messages: Array<{ info: MessageV2.Info; parts: MessageV2.Part[] }>
  /** Message ids that no longer match the current `MessageV2` schema. */
  invalid: string[]
}

const log = Log.create({ service: "runtime-history-export" })
const encodeWithParts = Schema.encodeUnknownResult(MessageV2.WithParts)

/**
 * Read one session's `message` / `part` rows **without writing anything**.
 *
 * The migration path (phase 4) treats these rows as the source of truth — not
 * the v2 `session_message` projection, which drops deltas (risk R-24) — and
 * hands the export to the DSH side, which writes the durable event log through
 * `ctx.sessionPersistence` (decision D-008).
 */
export function exportSessionHistory(sessionID: SessionID): ExportedSession | undefined {
  const session = Database.use((db) => db.select().from(SessionTable).where(eq(SessionTable.id, sessionID)).get())
  if (!session) return undefined

  const messageRows = Database.use((db) =>
    db
      .select()
      .from(MessageTable)
      .where(eq(MessageTable.session_id, sessionID))
      .orderBy(asc(MessageTable.time_created), asc(MessageTable.id))
      .all(),
  )
  const partRows = Database.use((db) =>
    db
      .select()
      .from(PartTable)
      .where(eq(PartTable.session_id, sessionID))
      .orderBy(asc(PartTable.message_id), asc(PartTable.id))
      .all(),
  )

  const partsByMessage = new Map<string, MessageV2.Part[]>()
  for (const row of partRows) {
    const part = { ...row.data, id: row.id, sessionID: row.session_id, messageID: row.message_id } as MessageV2.Part
    const list = partsByMessage.get(row.message_id)
    if (list) list.push(part)
    else partsByMessage.set(row.message_id, [part])
  }

  const messages = messageRows.map((row) => ({
    info: { ...row.data, id: row.id, sessionID: row.session_id } as MessageV2.Info,
    parts: partsByMessage.get(row.id) ?? [],
  }))

  // The read path itself stores raw JSON, so rows can violate the current
  // schema. Report them instead of failing the export (D-005 ⑤).
  const invalid: string[] = []
  for (const message of messages) {
    if (encodeWithParts(message)._tag === "Success") continue
    invalid.push(message.info.id)
    log.warn("exported message does not match the current schema", {
      sessionID: session.id,
      messageID: message.info.id,
      partTypes: message.parts.map((part) => part.type),
    })
  }

  return {
    id: session.id,
    directory: session.directory,
    createdAt: session.time_created,
    ...(session.title ? { title: session.title } : {}),
    messages,
    invalid,
  }
}
