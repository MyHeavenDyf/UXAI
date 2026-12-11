import { and, eq } from "drizzle-orm"
import { Database } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import { SessionID } from "@/session/schema"
import { Instance } from "@/project/instance"
import { createAttachmentManager } from "@/attachment/attachment"
import { attachmentRoot } from "@/attachment/attachment-path"
import { validateAttachmentBytes } from "@/attachment/attachment-data"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "attachment.http" })

export class AttachmentBodyError extends Error {
  constructor(readonly status: 400 | 413) {
    super(status === 413 ? "Attachment exceeds size limit" : "Invalid attachment body")
  }
}

/** Count actual streamed bytes: Content-Length may be missing or dishonest. */
export async function readAttachmentBody(request: Request, maxBytes = 100 * 1024 * 1024) {
  const declared = request.headers.get("content-length")
  if (declared !== null && (!/^\d+$/.test(declared) || !Number.isSafeInteger(Number(declared)))) {
    await request.body?.cancel().catch(() => undefined)
    throw new AttachmentBodyError(400)
  }
  if (declared !== null && Number(declared) > maxBytes) {
    await request.body?.cancel().catch(() => undefined)
    throw new AttachmentBodyError(413)
  }
  if (!request.body) return new Uint8Array()
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  const abort = () => {
    void reader.cancel().catch(() => undefined)
  }
  request.signal.addEventListener("abort", abort, { once: true })
  try {
    while (true) {
      if (request.signal.aborted) throw new AttachmentBodyError(400)
      const chunk = await reader.read()
      if (request.signal.aborted) throw new AttachmentBodyError(400)
      if (chunk.done) break
      length += chunk.value.byteLength
      if (length > maxBytes) throw new AttachmentBodyError(413)
      chunks.push(chunk.value)
    }
    if (declared !== null && length !== Number(declared)) throw new AttachmentBodyError(400)
    return Buffer.concat(chunks, length)
  } finally {
    request.signal.removeEventListener("abort", abort)
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export async function attachmentUploadResponse(
  request: Request,
  sessionID: string,
  mime: string,
  instance = Instance.current,
) {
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
  const bytes = await readAttachmentBody(request).catch(
    (error: unknown) => new Response(null, { status: error instanceof AttachmentBodyError ? error.status : 400 }),
  )
  if (bytes instanceof Response) return bytes
  const valid = (() => {
    try {
      return validateAttachmentBytes(bytes, mime)
    } catch {
      return undefined
    }
  })()
  if (!valid) return Response.json({ message: "Invalid attachment content" }, { status: 400 })
  const manager = createAttachmentManager({ root: attachmentRoot() })
  const asset = await manager
    .ingestBytes(bytes, valid)
    .then((asset) => {
      manager.grant(asset.id, session.id)
      return asset
    })
    .catch((error: unknown) => {
      log.warn("attachment upload failed", { sessionID, error: error instanceof Error ? error.message : String(error) })
      return undefined
    })
  if (!asset) return Response.json({ message: "Attachment upload failed" }, { status: 500 })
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
