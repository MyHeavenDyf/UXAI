import { MessageV2 } from "@/session/message-v2"
import * as Log from "@opencode-ai/core/util/log"
import { Schema } from "effect"

const log = Log.create({ service: "message-inspect" })

/**
 * Response header listing the message ids that failed schema validation and
 * were isolated from a history page.
 */
export const INVALID_MESSAGES_HEADER = "X-Opencode-Invalid-Messages"

const encode = Schema.encodeUnknownResult(MessageV2.WithParts)

/**
 * Historical rows are written without schema validation (`Session.updateMessage`
 * → `sync` → projectors store raw JSON), so a stored message can violate the
 * current `MessageV2` schema. Validating each row on its own keeps one bad row
 * from failing a whole page, and the ids are reported instead of silently
 * turning the page into an empty history.
 *
 * Both HTTP stacks (legacy Hono and Effect HttpApi) use this helper so their
 * public behavior stays aligned.
 */
export function inspectMessages(items: readonly MessageV2.WithParts[]) {
  const valid: MessageV2.WithParts[] = []
  const invalid: string[] = []
  for (const item of items) {
    const result = encode(item)
    if (result._tag === "Success") {
      valid.push(item)
      continue
    }
    invalid.push(item.info.id)
    log.error("message does not match the response schema; isolated from the page", {
      messageID: item.info.id,
      sessionID: item.info.sessionID,
      role: item.info.role,
      partIDs: item.parts.map((part) => part.id),
      partTypes: item.parts.map((part) => part.type),
      error: String(result.failure),
    })
  }
  return { valid, invalid }
}

export function invalidMessagesHeaders(invalid: readonly string[]) {
  return invalid.length === 0 ? {} : { [INVALID_MESSAGES_HEADER]: invalid.join(",") }
}
