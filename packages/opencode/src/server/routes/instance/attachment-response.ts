import { and, eq } from "drizzle-orm"
import { Database } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import { SessionID } from "@/session/schema"
import { Instance } from "@/project/instance"
import { createAttachmentManager } from "@/attachment/attachment"
import { AttachmentStreamReadError } from "@/attachment/attachment-store"
import { attachmentRoot } from "@/attachment/attachment-path"
import { openStudioHistoryAsset } from "@/attachment/attachment-studio"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "attachment.http" })

export async function attachmentHistoryResponse(
  request: Request,
  assetID: string,
  historyID: string,
  instance = Instance.current,
) {
  if (!/^ast_[a-f0-9]{64}$/.test(assetID) || !historyID) return new Response(null, { status: 400 })
  const opened = await openStudioHistoryAsset({ assetID, historyID }, instance).catch(() => undefined)
  if (!opened) return new Response(null, { status: 404 })
  const plan = attachmentContentPlan(request, opened.asset, opened.content.size)
  if (!plan.body) {
    await opened.content.close()
    return new Response(null, plan)
  }
  return new Response(opened.content.stream(plan.start, plan.end), plan)
}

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
  const manager = createAttachmentManager({ root: attachmentRoot() })
  const declared = request.headers.get("content-length")
  if (declared !== null && (!/^\d+$/.test(declared) || !Number.isSafeInteger(Number(declared)))) {
    await request.body?.cancel().catch(() => undefined)
    return new Response(null, { status: 400 })
  }
  if (declared !== null && Number(declared) > manager.maxBytes) {
    await request.body?.cancel().catch(() => undefined)
    return new Response(null, { status: 413 })
  }
  const asset = await manager
    .ingestStream(
      request.body ?? new ReadableStream<Uint8Array>({ start: (controller) => controller.close() }),
      mime,
      { signal: request.signal, expectedSize: declared === null ? undefined : Number(declared) },
    )
    .then((asset) => {
      manager.grant(asset.id, session.id)
      return asset
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      if (message.includes("exceeds size limit")) return new Response(null, { status: 413 })
      if (
        error instanceof AttachmentStreamReadError ||
        message.includes("content length mismatch") ||
        message.includes("upload aborted") ||
        message.includes("Invalid attachment") ||
        message.includes("Attachment MIME mismatch")
      ) {
        return new Response(null, { status: 400 })
      }
      log.warn("attachment upload failed", { sessionID, error: message })
      return undefined
    })
  if (asset instanceof Response) return asset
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
    .openRead({ assetID, sessionID: session.id })
    .catch((error: unknown) => {
      log.warn("attachment content unavailable", {
        assetID,
        sessionID,
        error: error instanceof Error ? error.message : String(error),
      })
      return undefined
    })
  if (!content) return new Response(null, { status: 404 })
  const plan = attachmentContentPlan(request, content.asset, content.content.size)
  if (!plan.body) {
    await content.content.close()
    return new Response(null, plan)
  }
  return new Response(content.content.stream(plan.start, plan.end), plan)
}

export function attachmentContentResponse(
  request: Request,
  asset: { sha256: string; mime: string },
  bytes: Uint8Array,
) {
  const plan = attachmentContentPlan(request, asset, bytes.length)
  return new Response(plan.body ? bytes.slice(plan.start, plan.end) : null, plan)
}

function attachmentContentPlan(request: Request, asset: { sha256: string; mime: string }, size: number) {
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
    return { status: 304, headers, body: false, start: 0, end: 0 }
  }
  const range = request.headers.get("range")
  const ifRange = request.headers.get("if-range")
  if (range && (!ifRange || ifRange === etag)) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range)
    const start = match?.[1] ? Number(match[1]) : Math.max(0, size - Number(match?.[2]))
    const end = match?.[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
    if (
      !match ||
      (!match[1] && !match[2]) ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      start > end ||
      start >= size
    ) {
      headers.set("Content-Range", `bytes */${size}`)
      return { status: 416, headers, body: false, start: 0, end: 0 }
    }
    headers.set("Content-Range", `bytes ${start}-${end}/${size}`)
    headers.set("Content-Length", String(end - start + 1))
    return { status: 206, headers, body: request.method !== "HEAD", start, end: end + 1 }
  }
  headers.set("Content-Length", String(size))
  return { status: 200, headers, body: request.method !== "HEAD", start: 0, end: size }
}
