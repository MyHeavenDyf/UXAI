import { randomUUID } from "node:crypto"
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { and, eq, like, or } from "@/storage/db"
import * as Database from "@/storage/db"
import { MessageV2 } from "@/session/message-v2"
import { PartTable, SessionTable } from "@/session/session.sql"
import { PartID, SessionID } from "@/session/schema"
import { SyncEvent } from "@/sync"
import { Instance } from "@/project/instance"
import { Identifier } from "@/id/id"
import { sniffAttachmentMime } from "@/util/media"
import { decodeAttachmentDataURL } from "@/attachment/attachment-data"
import { createAttachmentManager } from "@/attachment/attachment"
import { attachmentRoot } from "@/attachment/attachment-path"
import { createAttachmentStore } from "@/attachment/attachment-store"
import { AttachmentAssetTable } from "@/attachment/attachment.sql"
import { StudioHistoryTable } from "./studio-history.sql"
import { StudioGenerationTable } from "./studio-generation.sql"
import { StudioMediaThumbnailTable } from "./studio-media-thumbnail.sql"
import { markStudioHistoryThumbnailFailed, updateStudioHistoryThumbnail } from "./studio-history-service"

const MAX_IMAGE_BYTES = 50 * 1024 * 1024
const MAX_THUMBNAIL_BYTES = 10 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 30_000
const MAX_REDIRECTS = 5

// 确定性失败（非 HTTPS、参数非法、体积/类型不符等）重试不会成功，
// 记为终态失败，避免服务端反复回炉。
class StudioThumbnailTerminalError extends Error {}

export function isStudioThumbnailTerminalError(error: unknown) {
  return error instanceof StudioThumbnailTerminalError
}

function terminal(message: string) {
  return new StudioThumbnailTerminalError(message)
}

function retryableStatus(status: number) {
  return status === 408 || status === 429 || status >= 500
}

type StudioThumbnailMedia = {
  id: string
  kind?: "image" | "video"
  url: string
  remoteUrl?: string
  thumbnailUrl?: string
  thumbnailStatus?: "pending" | "ready" | "failed"
  width?: number
  height?: number
  duration?: number
}

type StudioThumbnailResult = Record<string, unknown> & { images: StudioThumbnailMedia[] }
type StudioMediaThumbnailRecord = typeof StudioMediaThumbnailTable.$inferSelect

function isVideo(media: StudioThumbnailMedia) {
  return (
    media.kind === "video" ||
    /^data:video\//i.test(media.remoteUrl ?? media.url) ||
    /\.(mp4|mov|webm)(?:[?#]|$)/i.test(media.remoteUrl ?? media.url)
  )
}

function usableLocalThumbnail(media: StudioThumbnailMedia) {
  return (
    media.thumbnailStatus === "ready" &&
    Boolean(media.thumbnailUrl?.replaceAll("\\", "/").match(/(^|\/)\.octo\/[^/]+\/thumbnails\//))
  )
}

export function prepareStudioThumbnailMedia(media: StudioThumbnailMedia[]) {
  return media.map((item) => ({
    ...item,
    ...(usableLocalThumbnail(item)
      ? { thumbnailStatus: "ready" as const }
      : { thumbnailUrl: undefined, thumbnailStatus: "pending" as const }),
  }))
}

function mediaResult(value: unknown): StudioThumbnailResult | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (!Array.isArray(record.images)) return undefined
  const images = record.images.filter((item): item is StudioThumbnailMedia => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false
    const media = item as Record<string, unknown>
    return typeof media.id === "string" && typeof media.url === "string"
  })
  return { ...record, images }
}

function thumbnailPath(record: Pick<StudioMediaThumbnailRecord, "session_id" | "generation_id" | "media_index">) {
  return path.posix.join(".octo", record.session_id, "thumbnails", `${record.generation_id}-${record.media_index}.webp`)
}

function absoluteThumbnailPath(
  record: Pick<StudioMediaThumbnailRecord, "directory" | "session_id" | "generation_id" | "media_index">,
) {
  return path.join(
    record.directory,
    ".octo",
    record.session_id,
    "thumbnails",
    `${record.generation_id}-${record.media_index}.webp`,
  )
}

function syncCompletedMessage(record: StudioMediaThumbnailRecord, result: StudioThumbnailResult) {
  const generation = Database.use((db) =>
    db
      .select({ tool_part_id: StudioGenerationTable.tool_part_id })
      .from(StudioGenerationTable)
      .where(eq(StudioGenerationTable.id, record.generation_id))
      .get(),
  )
  if (!generation) return
  const row = Database.use((db) => db.select().from(PartTable).where(eq(PartTable.id, generation.tool_part_id)).get())
  if (!row) return
  const part = { ...row.data, id: row.id, messageID: row.message_id, sessionID: row.session_id } as MessageV2.Part
  if (part.type !== "tool" || part.state.status !== "completed") return
  const output = (() => {
    try {
      const parsed = JSON.parse(part.state.output) as unknown
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
      return parsed as Record<string, unknown>
    } catch {
      return undefined
    }
  })()
  if (!output) {
    console.warn("[studio.thumbnail] skipped invalid completed tool output", {
      generationID: record.generation_id,
      partID: generation.tool_part_id,
    })
    return
  }
  SyncEvent.run(MessageV2.Event.PartUpdated, {
    sessionID: record.session_id,
    part: { ...part, state: { ...part.state, output: JSON.stringify({ ...output, media: result.images }, null, 2) } },
    time: Date.now(),
  })
}

function commitMediaThumbnail(record: StudioMediaThumbnailRecord, relativePath: string, assetID: string) {
  const result = Database.transaction(
    (db) => {
      const generation = db
        .select()
        .from(StudioGenerationTable)
        .where(eq(StudioGenerationTable.id, record.generation_id))
        .get()
      const current = mediaResult(generation?.result)
      if (!generation || !current || !current.images[record.media_index]) return
      const next = {
        ...current,
        images: current.images.map((item, index) =>
          index === record.media_index
            ? { ...item, thumbnailUrl: relativePath, thumbnailAssetID: assetID, thumbnailStatus: "ready" as const }
            : item,
        ),
      }
      const now = Date.now()
      db.update(StudioGenerationTable)
        .set({ result: next, time_updated: now })
        .where(eq(StudioGenerationTable.id, record.generation_id))
        .run()
      db.update(StudioMediaThumbnailTable)
        .set({
          status: "succeeded",
          thumbnail_path: relativePath,
          error: null,
          lease_owner: null,
          lease_expires_at: null,
          time_updated: now,
        })
        .where(
          and(
            eq(StudioMediaThumbnailTable.generation_id, record.generation_id),
            eq(StudioMediaThumbnailTable.media_index, record.media_index),
          ),
        )
        .run()
      return next
    },
    { behavior: "immediate" },
  )
  if (!result) return false
  syncCompletedMessage(record, result)
  updateStudioHistoryThumbnail(record.directory, record.generation_id, record.media_index, {
    thumbnailUrl: relativePath,
    thumbnailAssetID: assetID,
    thumbnailStatus: "ready",
  })
  return true
}

function enqueueResult(record: typeof StudioGenerationTable.$inferSelect, result: StudioThumbnailResult) {
  const now = Date.now()
  const jobs = result.images.flatMap((media, mediaIndex) => {
    if (usableLocalThumbnail(media)) return []
    const source = media.remoteUrl ?? media.url
    if (!source) return []
    return [
      {
        id: Identifier.create("studio_thumb", "ascending"),
        generation_id: record.id,
        session_id: record.session_id,
        directory: record.directory,
        media_index: mediaIndex,
        kind: isVideo(media) ? ("video" as const) : ("image" as const),
        source_url: source,
        status: "queued" as const,
        attempts: 0,
        next_retry_at: now,
        time_created: now,
        time_updated: now,
      },
    ]
  })
  if (jobs.length === 0) return 0
  return Database.use(
    (db) =>
      db
        .insert(StudioMediaThumbnailTable)
        .values(jobs)
        .onConflictDoNothing()
        .returning({ id: StudioMediaThumbnailTable.id })
        .all().length,
  )
}

export function enqueueStudioMediaThumbnails(generationID: string) {
  const record = Database.use((db) =>
    db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.id, generationID)).get(),
  )
  const result = mediaResult(record?.result)
  if (!record || !result) {
    console.warn("[studio.thumbnail] enqueue skipped", {
      generationID,
      directory: Instance.directory,
      reason: !record ? "generation_not_found" : "generation_has_no_media",
    })
    return 0
  }
  const queued = enqueueResult(record, result)
  console.info("[studio.thumbnail] enqueue checked", {
    generationID,
    sessionID: record.session_id,
    mediaCount: result.images.length,
    queued,
    directory: record.directory,
  })
  return queued
}

export async function ensureStudioSessionThumbnails(sessionID: string) {
  const parsed = SessionID.zod.parse(sessionID)
  const session = Database.use((db) => db.select().from(SessionTable).where(eq(SessionTable.id, parsed)).get())
  if (!session || session.directory !== Instance.directory || session.agent !== "octo_studio")
    throw new Error(`Studio session not found: ${parsed}`)
  const recovered = Database.use(
    (db) =>
      db
        .update(StudioMediaThumbnailTable)
        .set({
          status: "queued",
          attempts: 0,
          next_retry_at: Date.now(),
          error: null,
          lease_owner: null,
          lease_expires_at: null,
          time_updated: Date.now(),
        })
        .where(
          and(
            eq(StudioMediaThumbnailTable.session_id, parsed),
            or(
              eq(StudioMediaThumbnailTable.status, "running"),
              and(
                eq(StudioMediaThumbnailTable.status, "failed"),
                or(
                  eq(StudioMediaThumbnailTable.error, "Thumbnail source resolves to a private or reserved address."),
                  eq(StudioMediaThumbnailTable.error, "sharp is not a function"),
                  like(StudioMediaThumbnailTable.error, "Sharp module did not expose a callable factory%"),
                  like(StudioMediaThumbnailTable.error, 'Could not load the "sharp" module using the % runtime%'),
                ),
              ),
            ),
          ),
        )
        .returning({ id: StudioMediaThumbnailTable.id })
        .all().length,
  )
  const records = Database.use((db) =>
    db
      .select()
      .from(StudioGenerationTable)
      .where(and(eq(StudioGenerationTable.session_id, parsed), eq(StudioGenerationTable.status, "succeeded")))
      .all(),
  )
  const checked = await Promise.all(
    records.map(async (record) => {
      const result = mediaResult(record.result)
      if (!result) return { queued: 0, recoveredMissing: 0 }
      const checkedMedia = await Promise.all(
        result.images.map(async (item, mediaIndex) => {
          if (!usableLocalThumbnail(item)) {
            return {
              media: { ...item, thumbnailUrl: undefined, thumbnailStatus: "pending" as const },
              missing: false,
              requeued: 0,
            }
          }
          if (
            await validStoredThumbnail(
              absoluteThumbnailPath({
                directory: record.directory,
                session_id: record.session_id,
                generation_id: record.id,
                media_index: mediaIndex,
              }),
            )
          )
            return { media: { ...item, thumbnailStatus: "ready" as const }, missing: false, requeued: 0 }
          const requeued = Database.use(
            (db) =>
              db
                .update(StudioMediaThumbnailTable)
                .set({
                  status: "queued",
                  attempts: 0,
                  next_retry_at: Date.now(),
                  thumbnail_path: null,
                  error: null,
                  lease_owner: null,
                  lease_expires_at: null,
                  time_updated: Date.now(),
                })
                .where(
                  and(
                    eq(StudioMediaThumbnailTable.generation_id, record.id),
                    eq(StudioMediaThumbnailTable.media_index, mediaIndex),
                  ),
                )
                .returning({ id: StudioMediaThumbnailTable.id })
                .all().length,
          )
          return {
            media: { ...item, thumbnailUrl: undefined, thumbnailStatus: "pending" as const },
            missing: true,
            requeued,
          }
        }),
      )
      const next = checkedMedia.map((item) => item.media)
      const changed = next.some(
        (item, index) =>
          item.thumbnailUrl !== result.images[index]?.thumbnailUrl ||
          item.thumbnailStatus !== result.images[index]?.thumbnailStatus,
      )
      const nextResult = changed ? { ...result, images: next } : result
      if (changed) {
        Database.use((db) =>
          db
            .update(StudioGenerationTable)
            .set({ result: nextResult, time_updated: Date.now() })
            .where(eq(StudioGenerationTable.id, record.id))
            .run(),
        )
        syncCompletedMessage(
          {
            id: "",
            generation_id: record.id,
            session_id: record.session_id,
            directory: record.directory,
            media_index: 0,
            kind: "image",
            source_url: "",
            status: "queued",
            attempts: 0,
            next_retry_at: 0,
            lease_owner: null,
            lease_expires_at: null,
            thumbnail_path: null,
            error: null,
            time_created: 0,
            time_updated: 0,
          },
          nextResult,
        )
      }
      return {
        queued: checkedMedia.reduce((total, item) => total + item.requeued, 0) + enqueueResult(record, nextResult),
        recoveredMissing: checkedMedia.filter((item) => item.missing).length,
      }
    }),
  )
  const queued = recovered + checked.reduce((total, item) => total + item.queued, 0)
  console.info("[studio.thumbnail] session backfill checked", {
    sessionID: parsed,
    generationCount: records.length,
    queued,
    recoveredLegacyFailures: recovered,
    recoveredMissingFiles: checked.reduce((total, item) => total + item.recoveredMissing, 0),
    directory: session.directory,
  })
  return { queued }
}

function generationRecord(generationID: string) {
  const direct = Database.use((db) =>
    db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.id, generationID)).get(),
  )
  if (direct) return direct
  if (!generationID.startsWith("studio_prt_")) return
  return Database.use((db) =>
    db
      .select()
      .from(StudioGenerationTable)
      .where(eq(StudioGenerationTable.tool_part_id, PartID.zod.parse(generationID.slice("studio_".length))))
      .get(),
  )
}

function generationMedia(generationID: string, mediaIndex: number) {
  if (!Number.isInteger(mediaIndex) || mediaIndex < 0) throw terminal("Studio thumbnail media index is invalid.")
  const generation = generationRecord(generationID)
  const result = mediaResult(generation?.result)
  const media = result?.images[mediaIndex]
  if (
    !generation ||
    generation.directory !== Instance.directory ||
    generation.status !== "succeeded" ||
    !result ||
    !media
  )
    throw terminal(`Studio generation media not found: ${generationID}/${mediaIndex}`)
  return { generation, result, media }
}

function thumbnailRecord(input: ReturnType<typeof generationMedia>, mediaIndex: number): StudioMediaThumbnailRecord {
  return {
    id: "",
    generation_id: input.generation.id,
    session_id: input.generation.session_id,
    directory: input.generation.directory,
    media_index: mediaIndex,
    kind: isVideo(input.media) ? "video" : "image",
    source_url: input.media.remoteUrl ?? input.media.url,
    status: "queued",
    attempts: 0,
    next_retry_at: 0,
    lease_owner: null,
    lease_expires_at: null,
    thumbnail_path: null,
    error: null,
    time_created: 0,
    time_updated: 0,
  }
}

function validateRemoteUrl(value: string) {
  const url = new URL(value)
  if (url.protocol !== "https:") throw terminal("Thumbnail source must use HTTPS.")
  if (url.username || url.password) throw terminal("Thumbnail source credentials are not allowed.")
  return url
}

export function studioThumbnailContentTypeAllowed(value: string | null) {
  const contentType = value?.split(";")[0]?.trim().toLowerCase()
  return Boolean(contentType && (contentType.startsWith("image/") || contentType === "application/octet-stream"))
}

export async function studioThumbnailResponseBytes(response: Response, maximumBytes = MAX_IMAGE_BYTES) {
  const length = Number(response.headers.get("content-length") ?? 0)
  if (length > maximumBytes) throw terminal("Thumbnail source exceeds the maximum download size.")
  if (!response.body) throw new Error("Thumbnail source has no response body.")
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const item = await reader.read()
    if (item.done) break
    size += item.value.byteLength
    if (size > maximumBytes) {
      await reader.cancel()
      throw terminal("Thumbnail source exceeds the maximum download size.")
    }
    chunks.push(item.value)
  }
  const output = new Uint8Array(size)
  let offset = 0
  chunks.forEach((chunk) => {
    output.set(chunk, offset)
    offset += chunk.byteLength
  })
  return Buffer.from(output)
}

async function downloadImage(source: string, signal: AbortSignal) {
  if (source.startsWith("data:image/")) {
    try {
      const content = decodeAttachmentDataURL(source, MAX_IMAGE_BYTES)
      if (!content.bytes.length) throw terminal("Thumbnail data URL is empty.")
      return { bytes: content.bytes, contentType: sniffAttachmentMime(content.bytes, content.mime) }
    } catch {
      throw terminal("Thumbnail data URL is invalid or exceeds the maximum download size.")
    }
  }
  let url = validateRemoteUrl(source)
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
    const response = await fetch(url, { redirect: "manual", signal })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location")
      if (!location || redirect === MAX_REDIRECTS) throw terminal("Thumbnail source redirect is invalid.")
      url = validateRemoteUrl(new URL(location, url).toString())
      continue
    }
    if (!response.ok) {
      const message = `Thumbnail source request failed with status ${response.status}.`
      if (retryableStatus(response.status)) throw new Error(message)
      throw terminal(message)
    }
    if (!studioThumbnailContentTypeAllowed(response.headers.get("content-type")))
      throw terminal(`Thumbnail source content type is not an image: ${response.headers.get("content-type")}`)
    const bytes = await studioThumbnailResponseBytes(response)
    return {
      bytes,
      contentType: sniffAttachmentMime(bytes, response.headers.get("content-type") ?? "application/octet-stream"),
    }
  }
  throw terminal("Thumbnail source has too many redirects.")
}

function recordTaskError(generationID: string, mediaIndex: number, error: unknown) {
  const generation = generationRecord(generationID)
  const resolvedID = generation?.id ?? generationID
  const terminalFailure = error instanceof StudioThumbnailTerminalError
  Database.use((db) =>
    db
      .update(StudioMediaThumbnailTable)
      .set({
        status: terminalFailure ? "failed" : "queued",
        error: error instanceof Error ? error.message : String(error),
        lease_owner: null,
        lease_expires_at: null,
        time_updated: Date.now(),
      })
      .where(
        and(
          eq(StudioMediaThumbnailTable.generation_id, resolvedID),
          eq(StudioMediaThumbnailTable.media_index, mediaIndex),
        ),
      )
      .run(),
  )
  if (terminalFailure && generation?.directory) {
    markStudioHistoryThumbnailFailed(generation.directory, resolvedID, mediaIndex)
  }
}

export async function loadStudioThumbnailSource(input: {
  generationID: string
  mediaIndex: number
  signal?: AbortSignal
}) {
  if (!generationRecord(input.generationID)) {
    if (!Number.isInteger(input.mediaIndex) || input.mediaIndex < 0)
      throw terminal("Studio thumbnail media index is invalid.")
    const history = Database.use((db) =>
      db
        .select()
        .from(StudioHistoryTable)
        .where(
          and(
            eq(StudioHistoryTable.directory, Instance.directory),
            eq(StudioHistoryTable.generation_id, input.generationID),
            eq(StudioHistoryTable.media_index, input.mediaIndex),
          ),
        )
        .get(),
    )
    if (!history || history.kind !== "image" || !history.url.startsWith("asset://"))
      throw terminal("Studio history asset source not found.")
    input.signal?.throwIfAborted()
    const id = history.url.slice("asset://".length)
    const asset = Database.use((db) =>
      db
        .select()
        .from(AttachmentAssetTable)
        .where(and(eq(AttachmentAssetTable.id, id), eq(AttachmentAssetTable.status, "ready")))
        .get(),
    )
    if (!asset || !asset.mime.startsWith("image/")) throw terminal("Studio history image asset is unavailable.")
    const bytes = await createAttachmentStore({ root: attachmentRoot(), maxBytes: MAX_IMAGE_BYTES }).read(id)
    input.signal?.throwIfAborted()
    if (!bytes.length) throw terminal("Studio history image asset is empty.")
    return { bytes, contentType: sniffAttachmentMime(bytes, asset.mime) }
  }
  const found = generationMedia(input.generationID, input.mediaIndex)
  if (isVideo(found.media)) throw terminal("Studio thumbnail source target is not an image.")
  const controller = new AbortController()
  const abort = () => controller.abort(input.signal?.reason)
  input.signal?.addEventListener("abort", abort, { once: true })
  const timeout = setTimeout(
    () => controller.abort(new Error("Thumbnail source download timed out.")),
    DOWNLOAD_TIMEOUT_MS,
  )
  const source = found.media.remoteUrl ?? found.media.url
  const loading = source.startsWith("asset://")
    ? (async () => {
        controller.signal.throwIfAborted()
        const content = await createAttachmentManager({ root: attachmentRoot(), maxBytes: MAX_IMAGE_BYTES })
          .read({ assetID: source.slice("asset://".length), sessionID: found.generation.session_id })
          .catch(() => {
            throw terminal("Studio attachment source is unavailable in this session.")
          })
        controller.signal.throwIfAborted()
        if (!content.asset.mime.startsWith("image/") || !content.bytes.length)
          throw terminal("Studio attachment source is not an image.")
        return { bytes: content.bytes, contentType: sniffAttachmentMime(content.bytes, content.asset.mime) }
      })()
    : downloadImage(source, controller.signal)
  return loading
    .then((result) => {
      console.info("[studio.thumbnail] image source loaded", {
        generationID: input.generationID,
        mediaIndex: input.mediaIndex,
        bytes: result.bytes.byteLength,
      })
      return result
    })
    .catch((error) => {
      recordTaskError(found.generation.id, input.mediaIndex, error)
      throw error
    })
    .finally(() => {
      clearTimeout(timeout)
      input.signal?.removeEventListener("abort", abort)
    })
}

export function studioThumbnailWebpAllowed(bytes: Uint8Array) {
  if (bytes.byteLength < 12 || bytes.byteLength > MAX_THUMBNAIL_BYTES) return false
  if (Buffer.from(bytes.subarray(0, 4)).toString("ascii") !== "RIFF") return false
  if (Buffer.from(bytes.subarray(8, 12)).toString("ascii") !== "WEBP") return false
  const declared = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true) + 8
  return declared >= 12 && declared <= bytes.byteLength
}

async function validStoredThumbnail(file: string) {
  const info = await stat(file).catch(() => undefined)
  if (!info?.isFile() || info.size < 12 || info.size > MAX_THUMBNAIL_BYTES) return false
  return readFile(file)
    .then(studioThumbnailWebpAllowed)
    .catch(() => false)
}

const thumbnailWrites = new Map<string, Promise<{ thumbnailUrl: string }>>()

export function saveStudioMediaThumbnail(input: { generationID: string; mediaIndex: number; content: string }) {
  const directory = Instance.directory
  const key = `${directory}:${input.generationID}:${input.mediaIndex}`
  const active = thumbnailWrites.get(key)
  if (active) {
    console.info("[studio.thumbnail] reused active write", {
      generationID: input.generationID,
      mediaIndex: input.mediaIndex,
      directory,
    })
    return active
  }
  console.info("[studio.thumbnail] thumbnail write started", {
    generationID: input.generationID,
    mediaIndex: input.mediaIndex,
    directory,
  })
  const task = materializeStudioMediaThumbnail(input)
    .then((result) => {
      console.info("[studio.thumbnail] thumbnail write succeeded", {
        generationID: input.generationID,
        mediaIndex: input.mediaIndex,
        thumbnailPath: path.join(directory, result.thumbnailUrl),
      })
      return result
    })
    .catch((error) => {
      recordTaskError(input.generationID, input.mediaIndex, error)
      console.error("[studio.thumbnail] thumbnail write failed", {
        generationID: input.generationID,
        mediaIndex: input.mediaIndex,
        directory,
        error: error instanceof Error ? error.message : String(error),
      })
      throw error
    })
    .finally(() => thumbnailWrites.delete(key))
  thumbnailWrites.set(key, task)
  return task
}

export async function invalidateStudioMediaThumbnail(input: { generationID: string; mediaIndex: number }) {
  const found = generationMedia(input.generationID, input.mediaIndex)
  const record = thumbnailRecord(found, input.mediaIndex)
  await unlink(absoluteThumbnailPath(record)).catch(() => undefined)
  const result = Database.transaction(
    (db) => {
      const generation = db
        .select()
        .from(StudioGenerationTable)
        .where(eq(StudioGenerationTable.id, found.generation.id))
        .get()
      const current = mediaResult(generation?.result)
      if (!generation || !current || !current.images[input.mediaIndex]) return
      const next = {
        ...current,
        images: current.images.map((item, index) =>
          index === input.mediaIndex ? { ...item, thumbnailUrl: undefined, thumbnailStatus: "pending" as const } : item,
        ),
      }
      const now = Date.now()
      db.update(StudioGenerationTable)
        .set({ result: next, time_updated: now })
        .where(eq(StudioGenerationTable.id, generation.id))
        .run()
      db.update(StudioMediaThumbnailTable)
        .set({
          status: "queued",
          attempts: 0,
          next_retry_at: now,
          thumbnail_path: null,
          error: "Browser failed to decode the stored thumbnail.",
          lease_owner: null,
          lease_expires_at: null,
          time_updated: now,
        })
        .where(
          and(
            eq(StudioMediaThumbnailTable.generation_id, generation.id),
            eq(StudioMediaThumbnailTable.media_index, input.mediaIndex),
          ),
        )
        .run()
      return next
    },
    { behavior: "immediate" },
  )
  if (!result) throw new Error("Studio generation was removed before its thumbnail could be invalidated.")
  enqueueResult(found.generation, result)
  syncCompletedMessage(record, result)
  return { invalidated: true }
}

async function materializeStudioMediaThumbnail(input: { generationID: string; mediaIndex: number; content: string }) {
  const found = generationMedia(input.generationID, input.mediaIndex)
  enqueueResult(found.generation, found.result)
  const record = thumbnailRecord(found, input.mediaIndex)
  const target = absoluteThumbnailPath(record)
  const relativePath = thumbnailPath(record)
  if (!(await validStoredThumbnail(target))) {
    if (input.content.length > Math.ceil((MAX_THUMBNAIL_BYTES * 4) / 3) + 8)
      throw terminal("Studio thumbnail exceeds the maximum size.")
    const bytes = (() => {
      try {
        return decodeAttachmentDataURL(`data:image/webp;base64,${input.content}`, MAX_THUMBNAIL_BYTES).bytes
      } catch {
        throw terminal("Studio thumbnail base64 is invalid or exceeds the maximum size.")
      }
    })()
    if (!studioThumbnailWebpAllowed(bytes)) throw terminal("Studio thumbnail is not a valid WebP file.")
    const temporary = `${target}.${randomUUID()}.tmp`
    await mkdir(path.dirname(target), { recursive: true })
    try {
      await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 })
      if (!(await validStoredThumbnail(temporary))) throw terminal("Generated Studio thumbnail failed validation.")
      // Preserve the previous target if replacement fails; never unlink it in advance.
      await rename(temporary, target)
    } finally {
      await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error
      })
    }
  }
  const manager = createAttachmentManager({ root: attachmentRoot(), maxBytes: MAX_THUMBNAIL_BYTES })
  const asset = await manager.ingestBytes(await readFile(target), "image/webp")
  manager.grant(asset.id, record.session_id)
  if (!commitMediaThumbnail(record, relativePath, asset.id)) {
    await unlink(target).catch(() => undefined)
    throw terminal("Studio generation was removed before its thumbnail completed.")
  }
  return { thumbnailUrl: relativePath }
}

/** @deprecated Use saveStudioMediaThumbnail. */
export const saveStudioVideoPoster = saveStudioMediaThumbnail
