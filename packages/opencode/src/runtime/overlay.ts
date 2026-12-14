import { and, eq } from "drizzle-orm"
import { Database } from "@/storage/db"
import type { MessageV2 } from "@/session/message-v2"
import { RuntimeMessageOverlayTable } from "./overlay.sql"

export type OverlayEntry = { messageID: string; partID: string; hidden: boolean; text?: string; reason: string }

const row = (input: { sessionID: string; messageID: string; partID?: string; hidden?: boolean; text?: string | null; reason: string }) => ({
  session_id: input.sessionID,
  message_id: input.messageID,
  part_id: input.partID ?? "",
  hidden: input.hidden === true ? 1 : 0,
  text: input.text ?? null,
  reason: input.reason,
  updated_at: Date.now(),
})

function upsert(entry: ReturnType<typeof row>) {
  Database.use((db) =>
    db
      .insert(RuntimeMessageOverlayTable)
      .values(entry)
      .onConflictDoUpdate({
        target: [
          RuntimeMessageOverlayTable.session_id,
          RuntimeMessageOverlayTable.message_id,
          RuntimeMessageOverlayTable.part_id,
        ],
        set: { hidden: entry.hidden, text: entry.text, reason: entry.reason, updated_at: entry.updated_at },
      })
      .run(),
  )
}

/**
 * Product-side edits/deletes/reverts for DSH sessions (P0-03).
 *
 * The DSH event log is append-only, so these operations are recorded here and
 * applied by the read model (and therefore by export). They change what the
 * product shows; they do **not** rewrite the model's context.
 */
export const MessageOverlay = {
  entries(sessionID: string): OverlayEntry[] {
    return Database.use((db) =>
      db.select().from(RuntimeMessageOverlayTable).where(eq(RuntimeMessageOverlayTable.session_id, sessionID)).all(),
    ).map((item) => ({
      messageID: item.message_id,
      partID: item.part_id,
      hidden: item.hidden === 1,
      ...(item.text === null ? {} : { text: item.text }),
      reason: item.reason,
    }))
  },

  deleteMessage(sessionID: string, messageID: string) {
    upsert(row({ sessionID, messageID, hidden: true, reason: "delete" }))
  },

  editPart(sessionID: string, messageID: string, partID: string, text: string) {
    upsert(row({ sessionID, messageID, partID, hidden: false, text, reason: "edit" }))
  },

  deletePart(sessionID: string, messageID: string, partID: string) {
    upsert(row({ sessionID, messageID, partID, hidden: true, reason: "delete" }))
  },

  /** Revert: hide every message after `messageID` (message ids are supplied in order). */
  revert(sessionID: string, hiddenMessageIDs: readonly string[]) {
    for (const messageID of hiddenMessageIDs) upsert(row({ sessionID, messageID, hidden: true, reason: "revert" }))
  },

  /** Unrevert: drop the revert tombstones, leaving explicit deletes/edits intact. */
  unrevert(sessionID: string) {
    Database.use((db) =>
      db
        .delete(RuntimeMessageOverlayTable)
        .where(and(eq(RuntimeMessageOverlayTable.session_id, sessionID), eq(RuntimeMessageOverlayTable.reason, "revert")))
        .run(),
    )
  },

  /** Drop every overlay row of a deleted session. */
  removeSession(sessionID: string) {
    Database.use((db) =>
      db.delete(RuntimeMessageOverlayTable).where(eq(RuntimeMessageOverlayTable.session_id, sessionID)).run(),
    )
  },

  /** Apply the overlay to projected rows (hidden rows/parts dropped, edits replaced). */
  apply(sessionID: string, rows: MessageV2.WithParts[]): MessageV2.WithParts[] {
    const entries = MessageOverlay.entries(sessionID)
    if (entries.length === 0) return rows
    const hiddenMessages = new Set(entries.filter((entry) => entry.partID === "" && entry.hidden).map((entry) => entry.messageID))
    const hiddenParts = new Set(entries.filter((entry) => entry.partID !== "" && entry.hidden).map((entry) => entry.partID))
    const textByPart = new Map(
      entries.filter((entry) => entry.partID !== "" && entry.text !== undefined).map((entry) => [entry.partID, entry.text!]),
    )

    return rows
      .filter((item) => !hiddenMessages.has(item.info.id))
      .map((item) => ({
        info: item.info,
        parts: item.parts
          .filter((part) => !hiddenParts.has(part.id))
          .map((part) => {
            const text = textByPart.get(part.id)
            if (text === undefined) return part
            return { ...part, text } as MessageV2.Part
          }),
      }))
  },
}

export * as RuntimeMessageOverlay from "./overlay"
