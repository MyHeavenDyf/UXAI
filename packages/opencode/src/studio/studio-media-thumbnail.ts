import { createHash, randomUUID } from "node:crypto"
import { constants, statSync } from "node:fs"
import { mkdir, open, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises"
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
import { StudioGenerationTable } from "./studio-generation.sql"
import { StudioHistoryTable } from "./studio-history.sql"
import { StudioMediaThumbnailTable } from "./studio-media-thumbnail.sql"
import { layerSeparationOriginalImage, markStudioHistoryThumbnailFailed, markStudioHistoryThumbnailFailedByGeneration } from "./studio-history-service"

const MAX_IMAGE_BYTES = 50 * 1024 * 1024
const MAX_THUMBNAIL_BYTES = 10 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 30_000
const MAX_REDIRECTS = 5

// 确定性失败（非 HTTPS、参数非法、体积/类型不符等）重试不会成功，
// 记为终态失败，避免服务端反复回炉。
class StudioThumbnailTerminalError extends Error {}

// 取源与保存之间来源图片发生变化（例如图层分离原图被删除/恢复）：本次缩略图已不可用，
// 但重新取源再生成即可成功，因此保持可重试而不是终态失败。
class StudioThumbnailSourceChangedError extends Error {}

export function isStudioThumbnailTerminalError(error: unknown) {
  return error instanceof StudioThumbnailTerminalError
}

export function isStudioThumbnailSourceChangedError(error: unknown) {
  return error instanceof StudioThumbnailSourceChangedError
}

export const STUDIO_THUMBNAIL_SOURCE_HEADER = "X-Studio-Thumbnail-Source"

function terminal(message: string) {
  return new StudioThumbnailTerminalError(message)
}

function sourceChanged() {
  return new StudioThumbnailSourceChangedError("Studio thumbnail source changed while generating; retry is required.")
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

// 缩略图的来源图片。图层分离的首图在「我的资产」里显示的是发送前上传的原图，它的缩略图也按原图生成
// （原图是本机文件，由浏览器生成缩略图时通过来源接口直接读取）；其他媒体仍使用结果图片
function thumbnailSource(
  generation: Pick<typeof StudioGenerationTable.$inferSelect, "request" | "result">,
  mediaIndex: number,
  media: StudioThumbnailMedia,
) {
  if (mediaIndex === 0 && mediaResult(generation.result)?.capability === "image.layer-separation") {
    const input = generation.request?.input
    const original = layerSeparationOriginalImage(input)
    if (original) return original
    // 相对路径/未知协议的上传引用不是合法来源：不要静默回退到结果图，交给读取逻辑按确定性失败处理
    const record = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : undefined
    const raw = [Array.isArray(record?.referenceImages) ? record.referenceImages[0] : undefined, record?.sourceImage]
      .find((item): item is string => typeof item === "string" && Boolean(item) && !item.startsWith("data:"))
    if (raw && !path.isAbsolute(raw) && !path.win32.isAbsolute(raw) && !/^https?:\/\//i.test(raw)) return raw
  }
  return media.remoteUrl ?? media.url
}

// 本机文件来源（图层分离上传的原图）：只允许读取当前会话 uploads 目录内的真实文件，
// 相对路径、`..` 与指向目录外的符号链接一律按确定性失败拒绝。大小限制与网络下载相同。
async function readLocalImageSource(file: string, sessionID: string) {
  if (!path.isAbsolute(file)) throw terminal("Thumbnail source path is invalid.")
  const root = await realpath(path.join(Instance.directory, ".octo", sessionID, "uploads")).catch(() => undefined)
  if (!root) throw terminal("Thumbnail source file was not found.")
  const resolved = await realpath(file).catch(() => undefined)
  if (!resolved) throw terminal("Thumbnail source file was not found.")
  const relative = path.relative(root, resolved)
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
    throw terminal("Thumbnail source is outside the session uploads directory.")
  // realpath 与 open 之间路径可能被替换成指向目录外的符号链接：尽量不跟随最终组件符号链接，
  // 并在打开后复核路径仍解析到同一文件；实际读取始终走已打开的句柄。
  const handle = await open(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => undefined)
  if (!handle) throw terminal("Thumbnail source file was not found.")
  try {
    const latest = await realpath(file).catch(() => undefined)
    if (latest !== resolved) throw terminal("Thumbnail source file changed while it was being read.")
    const info = await handle.stat()
    if (!info.isFile()) throw terminal("Thumbnail source file was not found.")
    if (info.size === 0 || info.size > MAX_IMAGE_BYTES)
      throw terminal("Thumbnail source exceeds the maximum download size.")
    const bytes = await handle.readFile()
    return { bytes, contentType: sniffAttachmentMime(bytes, "image/png") }
  } finally {
    await handle.close().catch(() => undefined)
  }
}

// 缩略图来源标识：来源地址 + 本机文件的轻量元数据指纹。取源响应把它返回给浏览器，
// 保存时带上并在提交前复核，避免来源在取源后、保存前被删除/恢复导致缩略图内容与 source_url 不一致。
function isLocalThumbnailSource(source: string) {
  if (source.startsWith("data:")) return false
  return !/^https?:\/\//i.test(source)
}

function localThumbnailSignature(file: string) {
  try {
    const info = statSync(file)
    if (!info.isFile()) return "missing"
    return `${info.size}:${Math.trunc(info.mtimeMs)}:${Math.trunc(info.ctimeMs)}`
  } catch {
    return "missing"
  }
}

function thumbnailSourceTokenFor(source: string) {
  const descriptor = isLocalThumbnailSource(source)
    ? `${source}|${localThumbnailSignature(source)}`
    : source
  return createHash("sha256").update(descriptor).digest("hex")
}

function thumbnailSourceTokenOf(
  generation: Pick<typeof StudioGenerationTable.$inferSelect, "request" | "result">,
  mediaIndex: number,
  media: StudioThumbnailMedia,
) {
  return thumbnailSourceTokenFor(thumbnailSource(generation, mediaIndex, media))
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

type ThumbnailCommitOutcome =
  | { status: "updated"; result?: StudioThumbnailResult }
  | { status: "source_changed" }
  | { status: "generation_removed" }

function commitMediaThumbnail(
  record: StudioMediaThumbnailRecord,
  relativePath: string,
  expectedToken: string,
): ThumbnailCommitOutcome {
  const outcome = Database.transaction(
    (db) => {
      const generation = db
        .select()
        .from(StudioGenerationTable)
        .where(eq(StudioGenerationTable.id, record.generation_id))
        .get()
      const current = mediaResult(generation?.result)
      const media = current?.images[record.media_index]
      if (!generation || !current || !media) return { status: "generation_removed" as const }
      const source = thumbnailSource(generation, record.media_index, media)
      if (thumbnailSourceTokenFor(source) !== expectedToken) return { status: "source_changed" as const }
      // 图层分离首图的缩略图按上传原图生成，但 generation 结果首图是拆出的底图：
      // 原图缩略图只回写历史行/缩略图记录，不能写回结果图片（否则结果首图语义被替换）。
      const usesResultImage = source === (media.remoteUrl ?? media.url)
      const now = Date.now()
      const next = usesResultImage
        ? {
            ...current,
            images: current.images.map((item, index) =>
              index === record.media_index
                ? { ...item, thumbnailUrl: relativePath, thumbnailStatus: "ready" as const }
                : item,
            ),
          }
        : undefined
      if (next) {
        db.update(StudioGenerationTable)
          .set({ result: next, time_updated: now })
          .where(eq(StudioGenerationTable.id, record.generation_id))
          .run()
      }
      db.update(StudioMediaThumbnailTable)
        .set({
          source_url: source,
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
      // 与来源校验在同一事务内回写历史行，避免并发修复切换来源后把旧来源缩略图写到新的历史行上
      db.update(StudioHistoryTable)
        .set({
          thumbnail_url: relativePath,
          thumbnail_status: "ready",
          time_updated: now,
        })
        .where(
          and(
            eq(StudioHistoryTable.directory, record.directory),
            eq(StudioHistoryTable.generation_id, record.generation_id),
            eq(StudioHistoryTable.media_index, record.media_index),
          ),
        )
        .run()
      return { status: "updated" as const, result: next }
    },
    { behavior: "immediate" },
  )
  if (outcome.status !== "updated") return outcome
  if (outcome.result) syncCompletedMessage(record, outcome.result)
  return outcome
}

function enqueueResult(record: typeof StudioGenerationTable.$inferSelect, result: StudioThumbnailResult) {
  const now = Date.now()
  const jobs = result.images.flatMap((media, mediaIndex) => {
    if (usableLocalThumbnail(media)) return []
    const source = thumbnailSource(record, mediaIndex, media)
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
          ) return { media: { ...item, thumbnailStatus: "ready" as const }, missing: false, requeued: 0 }
          const requeued = Database.use((db) =>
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
    source_url: thumbnailSource(input.generation, mediaIndex, input.media),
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
    const match = source.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/is)
    if (!match) throw terminal("Thumbnail data URL is invalid.")
    const bytes = Buffer.from(match[2], "base64")
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES)
      throw terminal("Thumbnail source exceeds the maximum download size.")
    return { bytes, contentType: sniffAttachmentMime(bytes, match[1].toLowerCase()) }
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
  if (!terminalFailure) return
  if (generation?.directory) markStudioHistoryThumbnailFailed(generation.directory, resolvedID, mediaIndex)
  else markStudioHistoryThumbnailFailedByGeneration(resolvedID, mediaIndex)
}

export async function loadStudioThumbnailSource(input: {
  generationID: string
  mediaIndex: number
  signal?: AbortSignal
}) {
  const found = generationMedia(input.generationID, input.mediaIndex)
  if (isVideo(found.media)) throw terminal("Studio thumbnail source target is not an image.")
  const controller = new AbortController()
  const abort = () => controller.abort(input.signal?.reason)
  input.signal?.addEventListener("abort", abort, { once: true })
  const timeout = setTimeout(
    () => controller.abort(new Error("Thumbnail source download timed out.")),
    DOWNLOAD_TIMEOUT_MS,
  )
  const source = thumbnailSource(found.generation, input.mediaIndex, found.media)
  const sourceToken = thumbnailSourceTokenFor(source)
  const read = () =>
    isLocalThumbnailSource(source)
      ? readLocalImageSource(source, found.generation.session_id)
      : downloadImage(source, controller.signal)
  return read()
    .then((result) => {
      const latest = generationMedia(input.generationID, input.mediaIndex)
      if (thumbnailSourceTokenOf(latest.generation, input.mediaIndex, latest.media) !== sourceToken) throw sourceChanged()
      console.info("[studio.thumbnail] image source loaded", {
        generationID: input.generationID,
        mediaIndex: input.mediaIndex,
        bytes: result.bytes.byteLength,
      })
      return { ...result, sourceToken }
    })
    .catch((error) => {
      const changed = (() => {
        try {
          const latest = generationMedia(input.generationID, input.mediaIndex)
          return thumbnailSourceTokenOf(latest.generation, input.mediaIndex, latest.media) !== sourceToken
        } catch {
          return false
        }
      })()
      const failure = changed ? sourceChanged() : error
      recordTaskError(found.generation.id, input.mediaIndex, failure)
      throw failure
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
// 同一目标文件的保存/失效必须串行：不同内容/来源的并发写入共用同一个缩略图路径，
// 交错执行会让旧任务在来源失效后误删或覆盖新任务刚写入的文件
const thumbnailTargetQueues = new Map<string, Promise<void>>()

function thumbnailTargetKey(directory: string, generationID: string, mediaIndex: number) {
  return `${directory}:${generationID}:${mediaIndex}`
}

function serializeThumbnailTarget<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = thumbnailTargetQueues.get(key) ?? Promise.resolve()
  const result = previous.then(task, task)
  const tail = result.then(
    () => undefined,
    () => undefined,
  )
  thumbnailTargetQueues.set(key, tail)
  void tail.then(() => {
    if (thumbnailTargetQueues.get(key) === tail) thumbnailTargetQueues.delete(key)
  })
  return result
}

export function saveStudioMediaThumbnail(input: {
  generationID: string
  mediaIndex: number
  content: string
  sourceToken?: string
}) {
  const directory = Instance.directory
  const resolvedID = generationRecord(input.generationID)?.id ?? input.generationID
  // 并发去重只合并完全相同的写入（同一来源标识 + 同一内容）；来源或内容不同的保存不能复用彼此结果
  const contentDigest = createHash("sha256").update(input.content).digest("hex")
  const key = `${directory}:${resolvedID}:${input.mediaIndex}:${input.sourceToken ?? ""}:${contentDigest}`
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
  const task = serializeThumbnailTarget(
    thumbnailTargetKey(directory, resolvedID, input.mediaIndex),
    () => materializeStudioMediaThumbnail(input),
  )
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

export function invalidateStudioMediaThumbnail(input: { generationID: string; mediaIndex: number }) {
  const directory = Instance.directory
  const resolvedID = generationRecord(input.generationID)?.id ?? input.generationID
  return serializeThumbnailTarget(
    thumbnailTargetKey(directory, resolvedID, input.mediaIndex),
    () => invalidateStudioMediaThumbnailNow(input),
  )
}

async function invalidateStudioMediaThumbnailNow(input: { generationID: string; mediaIndex: number }) {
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
      const media = current?.images[input.mediaIndex]
      if (!generation || !current || !media) return
      const source = thumbnailSource(generation, input.mediaIndex, media)
      const usesResultImage = source === (media.remoteUrl ?? media.url)
      const next = usesResultImage
        ? {
            ...current,
            images: current.images.map((item, index) =>
              index === input.mediaIndex
                ? { ...item, thumbnailUrl: undefined, thumbnailStatus: "pending" as const }
                : item,
            ),
          }
        : undefined
      const now = Date.now()
      if (next) {
        db.update(StudioGenerationTable)
          .set({ result: next, time_updated: now })
          .where(eq(StudioGenerationTable.id, generation.id))
          .run()
      }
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
      db.update(StudioHistoryTable)
        .set({ thumbnail_url: null, thumbnail_status: "pending", time_updated: now })
        .where(
          and(
            eq(StudioHistoryTable.directory, found.generation.directory),
            eq(StudioHistoryTable.generation_id, generation.id),
            eq(StudioHistoryTable.media_index, input.mediaIndex),
          ),
        )
        .run()
      return { result: next }
    },
    { behavior: "immediate" },
  )
  if (!result) throw new Error("Studio generation was removed before its thumbnail could be invalidated.")
  enqueueResult(found.generation, result.result ?? found.result)
  if (result.result) syncCompletedMessage(record, result.result)
  return { invalidated: true }
}

async function materializeStudioMediaThumbnail(input: {
  generationID: string
  mediaIndex: number
  content: string
  sourceToken?: string
}) {
  const found = generationMedia(input.generationID, input.mediaIndex)
  enqueueResult(found.generation, found.result)
  const source = thumbnailSource(found.generation, input.mediaIndex, found.media)
  const currentToken = thumbnailSourceTokenFor(source)
  if (input.sourceToken && input.sourceToken !== currentToken) throw sourceChanged()
  // 本机文件来源可能在取源后被删除/恢复切换；缺少 sourceToken 时无法确认浏览器内容对应当前来源，
  // 必须让客户端重新取源拿标识，不能用当前 token 兜底绕过竞态校验。
  if (!input.sourceToken && isLocalThumbnailSource(source)) throw sourceChanged()
  const expectedToken = input.sourceToken ?? currentToken
  const record = thumbnailRecord(found, input.mediaIndex)
  const target = absoluteThumbnailPath(record)
  const relativePath = thumbnailPath(record)
  // 新缩略图可能来自与原文件不同的来源图片（例如图层分离从原图切换为结果图重试）：
  // 无论目标文件是否仍然有效都必须用本次校验通过的内容覆盖，避免继续展示旧来源的缩略图
  if (input.content.length > Math.ceil((MAX_THUMBNAIL_BYTES * 4) / 3) + 8)
    throw terminal("Studio thumbnail exceeds the maximum size.")
  const bytes = Buffer.from(input.content, "base64")
  if (!studioThumbnailWebpAllowed(bytes)) throw terminal("Studio thumbnail is not a valid WebP file.")
  const temporary = `${target}.${randomUUID()}.tmp`
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(temporary, bytes)
  if (!(await validStoredThumbnail(temporary))) {
    await unlink(temporary).catch(() => undefined)
    throw terminal("Generated Studio thumbnail failed validation.")
  }
  const latest = generationMedia(input.generationID, input.mediaIndex)
  if (thumbnailSourceTokenOf(latest.generation, input.mediaIndex, latest.media) !== expectedToken) {
    await unlink(temporary).catch(() => undefined)
    throw sourceChanged()
  }
  await unlink(target).catch(() => undefined)
  await rename(temporary, target)
  const committed = commitMediaThumbnail(record, relativePath, expectedToken)
  if (committed.status === "source_changed") {
    await unlink(target).catch(() => undefined)
    throw sourceChanged()
  }
  if (committed.status === "generation_removed") {
    await unlink(target).catch(() => undefined)
    throw terminal("Studio generation was removed before its thumbnail completed.")
  }
  return { thumbnailUrl: relativePath }
}

/** @deprecated Use saveStudioMediaThumbnail. */
export const saveStudioVideoPoster = saveStudioMediaThumbnail
