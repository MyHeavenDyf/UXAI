import { SidebarError } from "./error"

type Payload = { offset: number }

export function encodeCursor(offset: number) {
  return Buffer.from(JSON.stringify({ offset } satisfies Payload)).toString("base64url")
}

export function decodeCursor(cursor: string | undefined) {
  if (!cursor) return 0
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf-8")) as Partial<Payload>
    if (!Number.isInteger(parsed.offset) || (parsed.offset ?? -1) < 0) throw new Error("invalid")
    return parsed.offset!
  } catch {
    throw new SidebarError("INVALID_CURSOR", "Invalid pagination cursor")
  }
}

export function readLimit(limit: number | undefined, fallback = 20, max = 100) {
  if (limit === undefined) return fallback
  if (!Number.isInteger(limit) || limit < 1 || limit > max) {
    throw new SidebarError("INVALID_LIMIT", `limit must be between 1 and ${max}`)
  }
  return limit
}

export function page<T>(items: T[], total: number, offset: number, limit: number) {
  const next = offset + items.length < total ? encodeCursor(offset + limit) : undefined
  return { items, nextCursor: next, total }
}

export function trimmedCursor(limit: number, offset: number, total: number) {
  return offset + limit < total ? encodeCursor(offset + limit) : undefined
}

export * as SidebarCursor from "./cursor"
