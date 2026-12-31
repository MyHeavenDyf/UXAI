import { createHmac, randomBytes, randomUUID } from "node:crypto"
import { ServerAuth } from "@/server/auth"

// A sandboxed iframe and its relative assets cannot set the SDK's Basic header.
// An opaque ticket maps to one verified directory, never to a general API request.
const secret = randomBytes(32)
const identity = (header: string) => createHmac("sha256", secret).update(header).digest("hex")
const tickets = new Map<string, { root: string; expires: number; owner: string }>()

export function maskPreviewTicket(path: string) {
  return path.replace(/^\/artifact\/d2c\/t\/[^/]+/, "/artifact/d2c/t/***")
}

export function issuePreviewTicket(pathname: string, authorization: string) {
  const ticket = randomUUID()
  const root = pathname.slice(0, pathname.lastIndexOf("/") + 1)
  if (tickets.size >= 512) tickets.delete(tickets.keys().next().value!)
  tickets.set(ticket, { root, expires: Date.now() + 10 * 60_000, owner: identity(authorization) })
  return ticket
}

export function previewTicketPath(url: URL, credentials?: ServerAuth.Credentials, now = Date.now()) {
  const match = /^\/artifact\/d2c\/t\/([a-f0-9-]{36})\/(.+)$/.exec(url.pathname)
  if (!match || ["check", "desktop", "workspace", "directory", "auth_token"].some((key) => url.searchParams.has(key))) return
  const item = tickets.get(match[1])
  if (!item || item.expires <= now) return
  if (credentials && item.owner !== identity(ServerAuth.header(credentials) ?? "")) return
  return item.root + match[2]
}
