import { and, eq } from "drizzle-orm"
import { Database } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import { SessionID } from "@/session/schema"
import { Instance } from "@/project/instance"
import { createAttachmentManager } from "@/attachment/attachment"
import { attachmentRoot } from "@/attachment/attachment-path"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "attachment.http" })

export async function attachmentUploadResponse(
  bytes: Uint8Array,
  sessionID: string,
  mime: string,
  instance = Instance.current,
) {
  if (bytes.length > 100 * 1024 * 1024) return new Response(null, { status: 413 })
  const session = Database.use((db) =>
    db
      .select({ id: SessionTable.id })
      .from(SessionTable)
      .where(
        and(
          eq(SessionTable.id, SessionID.make(sessionID)),
          eq(SessionTable.project_id, instance.project.id),
          eq(SessionTable.directory, instance.directory),
        ),
      )
      .get(),
  )
  if (!session) return new Response(null, { status: 404 })
  const manager = createAttachmentManager({ root: attachmentRoot() })
  const asset = await manager.ingestBytes(bytes, mime).catch((error: unknown) => {
    log.warn("attachment upload failed", { sessionID, error: error instanceof Error ? error.message : String(error) })
    return undefined
  })
  if (!asset) return Response.json({ message: "Attachment upload failed" }, { status: 400 })
  manager.grant(asset.id, session.id)
  return Response.json({ assetID: asset.id, url: `asset://${asset.id}`, mime: asset.mime, size: asset.size })
}

/** Shared transport behavior for Hono and Effect; authorization always precedes content reads. */
export async function attachmentResponse(
  request: Request,
  assetID: string,
  sessionID: string,
  instance = Instance.current,
) {
  if (!/^ast_[a-f0-9]{64}$/.test(assetID) || !sessionID) return new Response(null, { status: 400 })
  const session = Database.use((db) =>
    db
      .select({ id: SessionTable.id })
      .from(SessionTable)
      .where(
        and(
          eq(SessionTable.id, SessionID.make(sessionID)),
          eq(SessionTable.project_id, instance.project.id),
          eq(SessionTable.directory, instance.directory),
        ),
      )
      .get(),
  )
  if (!session) return new Response(null, { status: 404 })
  const content = await createAttachmentManager({ root: attachmentRoot() })
    .read({ assetID, sessionID: session.id })
    .catch((error: unknown) => {
      log.warn("attachment content unavailable", {
        assetID,
        sessionID,
        error: error instanceof Error ? error.message : String(error),
      })
      return undefined
    })
  if (!content) return new Response(null, { status: 404 })
  return attachmentContentResponse(request, content.asset, content.bytes)
}

export function attachmentContentResponse(
  request: Request,
  asset: { sha256: string; mime: string },
  bytes: Uint8Array,
) {
  const etag = `"${asset.sha256}"`
  const headers = new Headers({
    "Content-Type": asset.mime,
    ETag: etag,
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-cache",
  })
  if (
    request.headers
      .get("if-none-match")
      ?.split(",")
      .map((value) => value.trim())
      .some((value) => value === etag || value === "*")
  ) {
    return new Response(null, { status: 304, headers })
  }
  const range = request.headers.get("range")
  const ifRange = request.headers.get("if-range")
  if (range && (!ifRange || ifRange === etag)) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range)
    const start = match?.[1] ? Number(match[1]) : Math.max(0, bytes.length - Number(match?.[2]))
    const end = match?.[1] && match[2] ? Math.min(Number(match[2]), bytes.length - 1) : bytes.length - 1
    if (
      !match ||
      (!match[1] && !match[2]) ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      start > end ||
      start >= bytes.length
    ) {
      headers.set("Content-Range", `bytes */${bytes.length}`)
      return new Response(null, { status: 416, headers })
    }
    headers.set("Content-Range", `bytes ${start}-${end}/${bytes.length}`)
    headers.set("Content-Length", String(end - start + 1))
    return new Response(request.method === "HEAD" ? null : bytes.slice(start, end + 1), { status: 206, headers })
  }
  headers.set("Content-Length", String(bytes.length))
  return new Response(request.method === "HEAD" ? null : bytes.slice(), { headers })
}
