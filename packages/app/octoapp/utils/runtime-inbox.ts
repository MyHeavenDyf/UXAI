/**
 * DSH's session projection unit `inbox` is the browser-visible source of the
 * pending next-turn / next-step inputs. The queue dock reads the same unit the
 * DSH desktop queue uses; these helpers keep the untyped wire value honest and
 * make the user-visible text match the transcript (the product's injected
 * context sits before the last `\n---\n` separator).
 */
export type RuntimeInboxSource = {
  kind?: string
  rpcId?: string
  [key: string]: unknown
}

export type RuntimeInboxMessage = {
  id: string
  source?: RuntimeInboxSource
  content: unknown[]
}

export type RuntimeInboxState = {
  live: boolean
  nextTurn: RuntimeInboxMessage[]
  nextStep: RuntimeInboxMessage[]
}

export type RuntimeInboxAttachment = {
  kind: "image" | "file"
  name?: string
  bytes?: number
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

function parseQueue(value: unknown): RuntimeInboxMessage[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry): RuntimeInboxMessage[] => {
    const record = asRecord(entry)
    if (typeof record.id !== "string" || record.id.length === 0) return []
    const rawSource = asRecord(record.source)
    const source: RuntimeInboxSource = {
      ...rawSource,
      ...(typeof rawSource.kind === "string" ? { kind: rawSource.kind } : {}),
      ...(typeof rawSource.rpcId === "string" ? { rpcId: rawSource.rpcId } : {}),
    }
    return [
      {
        id: record.id,
        content: Array.isArray(record.content) ? record.content : [],
        ...(Object.keys(source).length > 0 ? { source } : {}),
      },
    ]
  })
}

/** Wire projection -> the two ordered inbox queues. */
export function parseRuntimeInbox(projection: {
  live: boolean
  values: Record<string, unknown>
}): RuntimeInboxState {
  if (!projection.live) return { live: false, nextTurn: [], nextStep: [] }
  const inbox = asRecord(projection.values.inbox)
  return {
    live: true,
    nextTurn: parseQueue(inbox["next-turn"]),
    nextStep: parseQueue(inbox["next-step"]),
  }
}

/** Queue rows the user can edit/remove/steer are human input, never goal-round prompts. */
export function isUserQueueMessage(item: RuntimeInboxMessage): boolean {
  return item.source?.kind === undefined || item.source.kind === "user"
}

/** The text the user sees in the transcript (injected context separator removed). */
export function inboxItemText(content: readonly unknown[]): string {
  const raw = content
    .map((block) => {
      const value = asRecord(block)
      return value.type === "text" && typeof value.text === "string" ? value.text : ""
    })
    .filter(Boolean)
    .join("\n")
  const separator = raw.lastIndexOf("\n---\n")
  const visible = separator === -1 ? raw : raw.slice(separator + 5)
  return visible.replace(/\u200B/g, "").replace(/\s+/g, " ").trim()
}

/** Attachment labels for a queued row; binary payloads are never exposed here. */
export function inboxItemAttachments(content: readonly unknown[]): RuntimeInboxAttachment[] {
  return content.flatMap((block): RuntimeInboxAttachment[] => {
    const value = asRecord(block)
    if (value.type !== "image" && value.type !== "file") return []
    const attachment = asRecord(value.attachment)
    return [
      {
        kind: value.type,
        ...(typeof attachment.name === "string" && attachment.name.length > 0 ? { name: attachment.name } : {}),
        ...(typeof attachment.bytes === "number" ? { bytes: attachment.bytes } : {}),
      },
    ]
  })
}

/** DSH queue edits accept text-only content. */
export function canEditInboxItem(content: readonly unknown[]): boolean {
  return content.every((block) => asRecord(block).type === "text")
}
