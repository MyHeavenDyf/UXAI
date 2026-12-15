import type { Message } from "@opencode-ai/sdk/v2/client"

/**
 * DSH message ids are UUIDs, so the store's `Binary.search`-friendly id order is
 * not chronological. Product code that walks a transcript must sort by
 * `time.created` (id only breaks ties) or a committed assistant row whose UUID
 * sorts before the user's UUID is scanned in the wrong direction and disappears.
 */
const createdAt = (message: { time?: { created?: number } }) => message.time?.created ?? 0

export function compareMessagesByTime<T extends { id: string; time?: { created?: number } }>(a: T, b: T) {
  const delta = createdAt(a) - createdAt(b)
  if (delta !== 0) return delta
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

export function sortMessagesByTime<T extends { id: string; time?: { created?: number } }>(messages: readonly T[]): T[] {
  return [...messages].sort(compareMessagesByTime)
}

/**
 * Assistant messages that belong to one user turn: the rows created after the
 * user message, up to (excluding) the next user message.
 */
export function assistantMessagesInTurn(messages: readonly Message[], messageID: string): Message[] {
  const ordered = sortMessagesByTime(messages)
  const start = ordered.findIndex((message) => message.id === messageID)
  if (start === -1) return []
  const result: Message[] = []
  for (let index = start + 1; index < ordered.length; index++) {
    const message = ordered[index]
    if (message.role === "assistant") result.push(message)
    if (message.role === "user") break
  }
  return result
}
