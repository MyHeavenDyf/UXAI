import { randomUUID } from "node:crypto"
import { rmSync } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { and, desc, eq, isNull, ne, sql } from "drizzle-orm"
import { Global } from "@opencode-ai/core/global"
import { GlobalBus } from "@/bus/global"
import { Database } from "@/storage/db"
import { SessionID } from "@/session/schema"
import { SessionGroupTable } from "@/session/session-group.sql"
import { SessionTable } from "@/session/session.sql"
import { decodeCursor, encodeCursor, readLimit } from "./cursor"
import { SidebarDraftAttachmentTable, SidebarDraftTable } from "./draft.sql"
import { SidebarError } from "./error"
import { SidebarEvent } from "./events"
import { isScope, type SidebarScope } from "./scope"
import { SidebarProjectTable } from "./project.sql"
import { sniffAttachmentMime } from "@/util/media"

export type SidebarDraftAttachmentInfo = {
  id: string
  position: number
  filename: string
  mime?: string
  size: number
  kind?: string
  source: string
  originalPath?: string
  createdAt: number
}

export type SidebarDraftInfo = {
  id: string
  scope: SidebarScope
  projectId?: string
  groupId?: string
  sessionId?: string
  content: unknown
  previewText: string
  contentVersion: number
  revision: number
  nonEmpty: boolean
  legacyKey?: string
  pendingSubmissionId?: string
  timeCreated: number
  timeUpdated: number
  attachments: SidebarDraftAttachmentInfo[]
}

export type SidebarDraftSummary = Omit<SidebarDraftInfo, "content" | "attachments"> & {
  attachmentCount: number
}

const MAX_ATTACHMENTS = 5
const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024

function attachmentRoot() {
  return path.join(Global.Path.data, "sidebar-drafts")
}

type SaveInput = {
  id: string
  scope: string
  projectId?: string
  groupId?: string
  sessionId?: string
  content: unknown
  previewText?: string
  baseRevision?: number
  nonEmpty?: boolean
  legacyKey?: string
}

function scopeOf(value: string): SidebarScope {
  if (!isScope(value)) throw new SidebarError("SCOPE_INVALID", "A valid sidebar scope is required")
  return value
}

function cleanId(value: string | undefined) {
  const id = value?.trim()
  return id || undefined
}

function previewOf(content: unknown, provided?: string) {
  if (provided !== undefined) return provided
  if (typeof content === "string") return content
  if (content && typeof content === "object") {
    const candidate = content as { text?: unknown; prompt?: unknown }
    if (typeof candidate.text === "string") return candidate.text
    if (typeof candidate.prompt === "string") return candidate.prompt
  }
  return ""
}

function nonEmptyOf(content: unknown, preview: string, provided?: boolean) {
  if (provided !== undefined) return provided
  if (preview.trim().length > 0) return true
  if (typeof content === "string") return content.trim().length > 0
  if (content && typeof content === "object") {
    const candidate = content as { text?: unknown; prompt?: unknown; attachments?: unknown }
    if (typeof candidate.text === "string" && candidate.text.trim()) return true
    if (typeof candidate.prompt === "string" && candidate.prompt.trim()) return true
    if (Array.isArray(candidate.attachments) && candidate.attachments.length > 0) return true
  }
  return false
}

function emitChanged(draftId: string, scope: SidebarScope, projectId: string | undefined, action: string) {
  GlobalBus.emit("event", {
    directory: "global",
    payload: {
      type: SidebarEvent.Event.DraftChanged.type,
      properties: { draftId, scope, projectId, action },
    },
  })
}

function attachmentInfo(row: typeof SidebarDraftAttachmentTable.$inferSelect): SidebarDraftAttachmentInfo {
  return {
    id: row.id,
    position: row.position,
    filename: row.filename,
    mime: row.mime ?? undefined,
    size: row.size,
    kind: row.kind ?? undefined,
    source: row.source,
    originalPath: row.original_path ?? undefined,
    createdAt: row.created_at,
  }
}

function attachmentsOf(draftId: string): SidebarDraftAttachmentInfo[] {
  return Database.use((db) =>
    db
      .select()
      .from(SidebarDraftAttachmentTable)
      .where(eq(SidebarDraftAttachmentTable.draft_id, draftId))
      .orderBy(SidebarDraftAttachmentTable.position)
      .all()
      .map(attachmentInfo),
  )
}

function attachmentCountOf(draftId: string) {
  return Number(
    Database.Client()
      .select({ count: sql<number>`count(*)` })
      .from(SidebarDraftAttachmentTable)
      .where(eq(SidebarDraftAttachmentTable.draft_id, draftId))
      .get()?.count ?? 0,
  )
}

function validateTarget(input: {
  scope: SidebarScope
  projectId?: string
  groupId?: string
  sessionId?: string
}) {
  let projectId = input.projectId
  if (projectId) {
    const id = projectId
    const project = Database.use((db) =>
      db.select({ id: SidebarProjectTable.id, hidden_at: SidebarProjectTable.hidden_at }).from(SidebarProjectTable).where(eq(SidebarProjectTable.id, id)).get(),
    )
    if (!project || project.hidden_at !== null) {
      throw new SidebarError("DRAFT_TARGET_INVALID", "Draft project is missing or removed")
    }
  }
  if (input.sessionId) {
    const session = Database.use((db) =>
      db.select().from(SessionTable).where(eq(SessionTable.id, SessionID.make(input.sessionId!))).get(),
    )
    if (!session) throw new SidebarError("DRAFT_TARGET_INVALID", "Draft session does not exist")
    if (session.scope !== input.scope) throw new SidebarError("DRAFT_TARGET_INVALID", "Draft session scope mismatch")
    if (projectId && session.sidebar_project_id !== projectId) {
      throw new SidebarError("DRAFT_TARGET_INVALID", "Draft session belongs to another project")
    }
    projectId = projectId ?? session.sidebar_project_id ?? undefined
  }
  if (input.groupId) {
    if (!projectId) throw new SidebarError("DRAFT_TARGET_INVALID", "A draft group requires a project")
    const group = Database.use((db) =>
      db.select().from(SessionGroupTable).where(eq(SessionGroupTable.id, input.groupId!)).get(),
    )
    if (!group || group.namespace !== input.scope || group.sidebar_project_id !== projectId) {
      throw new SidebarError("DRAFT_TARGET_INVALID", "Draft group belongs to another project or scope")
    }
  }
  return { projectId }
}

function parseContent(value: string) {
  try {
    return JSON.parse(value) as unknown
  } catch {
    return value
  }
}

function toInfo(row: typeof SidebarDraftTable.$inferSelect): SidebarDraftInfo {
  return {
    id: row.id,
    scope: row.scope,
    projectId: row.sidebar_project_id ?? undefined,
    groupId: row.group_id ?? undefined,
    sessionId: row.session_id ?? undefined,
    content: parseContent(row.content_json),
    previewText: row.preview_text,
    contentVersion: row.content_version,
    revision: row.revision,
    nonEmpty: row.non_empty === 1,
    legacyKey: row.legacy_key ?? undefined,
    pendingSubmissionId: row.pending_submission_id ?? undefined,
    timeCreated: row.time_created,
    timeUpdated: row.time_updated,
    attachments: attachmentsOf(row.id),
  }
}

function toSummary(row: typeof SidebarDraftTable.$inferSelect): SidebarDraftSummary {
  const { content: _content, attachments: _attachments, ...rest } = toInfo(row)
  return { ...rest, attachmentCount: attachmentCountOf(row.id) }
}

export function get(id: string): SidebarDraftInfo | undefined {
  const row = Database.use((db) => db.select().from(SidebarDraftTable).where(eq(SidebarDraftTable.id, id)).get())
  if (!row) return undefined
  return toInfo(row)
}

export function save(input: SaveInput) {
  const scope = scopeOf(input.scope)
  const id = input.id.trim()
  if (!id) throw new SidebarError("DRAFT_TARGET_INVALID", "Draft id is required")
  const projectIdInput = cleanId(input.projectId)
  const groupId = cleanId(input.groupId)
  const sessionId = cleanId(input.sessionId)
  const target = validateTarget({ scope, projectId: projectIdInput, groupId, sessionId })
  const contentJson = JSON.stringify(input.content ?? {})
  const preview = previewOf(input.content, input.previewText)
  const nonEmpty = nonEmptyOf(input.content, preview, input.nonEmpty)
  const existing = get(id)
  if (existing) {
    if (input.baseRevision === undefined || input.baseRevision !== existing.revision) {
      throw new SidebarError("DRAFT_REVISION_CONFLICT", "Draft revision changed; reload before saving")
    }
  }
  if (!existing && input.baseRevision !== undefined) {
    throw new SidebarError("DRAFT_REVISION_CONFLICT", "Draft was removed; reload before saving")
  }
  if (sessionId) {
    const sameSession = Database.use((db) =>
      db.select({ id: SidebarDraftTable.id }).from(SidebarDraftTable).where(eq(SidebarDraftTable.session_id, SessionID.make(sessionId))).get(),
    )
    if (sameSession && sameSession.id !== id) {
      throw new SidebarError("DRAFT_TARGET_INVALID", "A draft already exists for this session")
    }
  }
  if (input.legacyKey) {
    const sameLegacy = Database.use((db) =>
      db.select({ id: SidebarDraftTable.id }).from(SidebarDraftTable).where(eq(SidebarDraftTable.legacy_key, input.legacyKey!)).get(),
    )
    if (sameLegacy && sameLegacy.id !== id) {
      throw new SidebarError("DRAFT_TARGET_INVALID", "A draft already exists for this legacy key")
    }
  }
  const now = Date.now()
  Database.transaction((db) => {
    if (existing) {
      db.update(SidebarDraftTable)
        .set({
          scope,
          sidebar_project_id: target.projectId ?? null,
          group_id: groupId ?? null,
          session_id: sessionId ? SessionID.make(sessionId) : null,
          content_json: contentJson,
          preview_text: preview,
          revision: existing.revision + 1,
          non_empty: nonEmpty ? 1 : 0,
          legacy_key: input.legacyKey ?? existing.legacyKey ?? null,
          time_updated: now,
        })
        .where(eq(SidebarDraftTable.id, id))
        .run()
      return
    }
    db.insert(SidebarDraftTable)
      .values({
        id,
        scope,
        sidebar_project_id: target.projectId ?? null,
        group_id: groupId ?? null,
        session_id: sessionId ? SessionID.make(sessionId) : null,
        content_json: contentJson,
        preview_text: preview,
        content_version: 1,
        revision: 1,
        non_empty: nonEmpty ? 1 : 0,
        legacy_key: input.legacyKey ?? null,
        pending_submission_id: null,
        time_created: now,
        time_updated: now,
      })
      .run()
  })
  emitChanged(id, scope, target.projectId, existing ? "updated" : "created")
  return get(id)!
}

export function remove(id: string) {
  const draft = get(id)
  if (!draft) throw new SidebarError("DRAFT_TARGET_INVALID", "Draft not found")
  if (draft.pendingSubmissionId) {
    throw new SidebarError("DRAFT_PENDING_SUBMISSION", "The draft still has a pending submission")
  }
  deleteAttachmentBlobs(id)
  Database.use((db) => db.delete(SidebarDraftTable).where(eq(SidebarDraftTable.id, id)).run())
  emitChanged(id, draft.scope, draft.projectId, "deleted")
  return draft
}

export function bindSubmission(id: string, submissionId: string) {
  const draft = get(id)
  if (!draft) throw new SidebarError("DRAFT_TARGET_INVALID", "Draft not found")
  if (draft.pendingSubmissionId && draft.pendingSubmissionId !== submissionId) {
    throw new SidebarError("DRAFT_PENDING_SUBMISSION", "The draft already has a pending submission")
  }
  Database.use((db) =>
    db
      .update(SidebarDraftTable)
      .set({ pending_submission_id: submissionId, time_updated: Date.now() })
      .where(eq(SidebarDraftTable.id, id))
      .run(),
  )
  return get(id)!
}

export function consume(
  id: string,
  input: { revision: number; submissionId?: string; sessionId?: string },
) {
  const draft = get(id)
  if (!draft) return undefined
  if (input.submissionId && draft.pendingSubmissionId && draft.pendingSubmissionId !== input.submissionId) {
    throw new SidebarError("DRAFT_PENDING_SUBMISSION", "The draft is bound to another pending submission")
  }
  if (draft.revision > input.revision) {
    Database.use((db) =>
      db
        .update(SidebarDraftTable)
        .set({
          pending_submission_id: null,
          session_id: input.sessionId ? SessionID.make(input.sessionId) : draft.sessionId ? SessionID.make(draft.sessionId) : null,
          time_updated: Date.now(),
        })
        .where(eq(SidebarDraftTable.id, id))
        .run(),
    )
    return get(id)!
  }
  deleteAttachmentBlobs(id)
  Database.use((db) => db.delete(SidebarDraftTable).where(eq(SidebarDraftTable.id, id)).run())
  return undefined
}

function deleteAttachmentBlobs(draftId: string) {
  const rows = Database.use((db) =>
    db
      .select({ storage_key: SidebarDraftAttachmentTable.storage_key })
      .from(SidebarDraftAttachmentTable)
      .where(eq(SidebarDraftAttachmentTable.draft_id, draftId))
      .all(),
  )
  for (const row of rows) rmSync(path.join(attachmentRoot(), row.storage_key), { force: true })
}

function attachmentFor(draftId: string, attachmentId: string) {
  return Database.use((db) =>
    db
      .select()
      .from(SidebarDraftAttachmentTable)
      .where(
        and(
          eq(SidebarDraftAttachmentTable.id, attachmentId),
          eq(SidebarDraftAttachmentTable.draft_id, draftId),
        ),
      )
      .get(),
  )
}

export async function addAttachment(
  draftId: string,
  input: {
    source: "local" | "upload"
    path?: string
    filename?: string
    mime?: string
    kind?: string
    dataBase64?: string
  },
) {
  const draft = get(draftId)
  if (!draft) throw new SidebarError("DRAFT_TARGET_INVALID", "Draft not found")
  if (attachmentCountOf(draftId) >= MAX_ATTACHMENTS) {
    throw new SidebarError("DRAFT_TARGET_INVALID", "Attachment limit reached")
  }
  let bytes: Buffer
  let filename: string
  let originalPath: string | undefined
  if (input.source === "local") {
    if (!input.path) throw new SidebarError("DRAFT_TARGET_INVALID", "Attachment path is required")
    const filePath = input.path
    const stat = await fs.stat(filePath).catch(() => undefined)
    if (!stat || !stat.isFile()) throw new SidebarError("DRAFT_TARGET_INVALID", "Attachment file is unavailable")
    bytes = await fs.readFile(filePath)
    filename = input.filename?.trim() || path.basename(filePath)
    originalPath = filePath
  } else {
    if (!input.dataBase64) throw new SidebarError("DRAFT_TARGET_INVALID", "Attachment data is required")
    bytes = Buffer.from(input.dataBase64, "base64")
    filename = input.filename?.trim() || "attachment"
    originalPath = input.path
  }
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new SidebarError("DRAFT_TARGET_INVALID", "Attachment is too large")
  }
  const mime = input.mime || sniffAttachmentMime(bytes, "application/octet-stream")
  const kind = input.kind || (mime.startsWith("image/") ? "image" : "file")
  const id = randomUUID()
  const storageKey = path.join(draftId, id)
  const filePath = path.join(attachmentRoot(), storageKey)
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, bytes)
  try {
    const now = Date.now()
    Database.use((db) => {
      const max = db
        .select({ value: sql<number | null>`max(${SidebarDraftAttachmentTable.position})` })
        .from(SidebarDraftAttachmentTable)
        .where(eq(SidebarDraftAttachmentTable.draft_id, draftId))
        .get()
      db.insert(SidebarDraftAttachmentTable)
        .values({
          id,
          draft_id: draftId,
          position: (max?.value ?? -1) + 1,
          filename,
          mime,
          size: bytes.byteLength,
          kind,
          source: input.source,
          storage_key: storageKey,
          original_path: originalPath ?? null,
          created_at: now,
        })
        .run()
    })
  } catch (error) {
    await fs.unlink(filePath).catch(() => undefined)
    throw error
  }
  emitChanged(draftId, draft.scope, draft.projectId, "attachment-added")
  return attachmentInfo(attachmentFor(draftId, id)!)
}

export async function removeAttachment(draftId: string, attachmentId: string) {
  const draft = get(draftId)
  if (!draft) throw new SidebarError("DRAFT_TARGET_INVALID", "Draft not found")
  if (draft.pendingSubmissionId) {
    throw new SidebarError("DRAFT_PENDING_SUBMISSION", "The draft still has a pending submission")
  }
  const attachment = attachmentFor(draftId, attachmentId)
  if (!attachment) throw new SidebarError("DRAFT_TARGET_INVALID", "Attachment not found")
  Database.use((db) =>
    db
      .delete(SidebarDraftAttachmentTable)
      .where(
        and(
          eq(SidebarDraftAttachmentTable.id, attachmentId),
          eq(SidebarDraftAttachmentTable.draft_id, draftId),
        ),
      )
      .run(),
  )
  await fs.unlink(path.join(attachmentRoot(), attachment.storage_key)).catch(() => undefined)
  emitChanged(draftId, draft.scope, draft.projectId, "attachment-removed")
  return attachmentInfo(attachment)
}

export function importLegacy(input: {
  legacyKey: string
  scope: SidebarScope
  projectId?: string
  groupId?: string
  sessionId?: string
  content: unknown
  previewText?: string
  nonEmpty?: boolean
}) {
  const scope = scopeOf(input.scope)
  const target = validateTarget({
    scope,
    projectId: input.projectId,
    groupId: input.groupId,
    sessionId: input.sessionId,
  })
  const id = randomUUID()
  const contentJson = JSON.stringify(input.content)
  const preview = previewOf(input.content, input.previewText)
  const nonEmpty = nonEmptyOf(input.content, preview, input.nonEmpty)
  const now = Date.now()
  Database.use((db) =>
    db
      .insert(SidebarDraftTable)
      .values({
        id,
        scope,
        sidebar_project_id: target.projectId ?? null,
        group_id: input.groupId ?? null,
        session_id: input.sessionId ? SessionID.make(input.sessionId) : null,
        content_json: contentJson,
        preview_text: preview,
        content_version: 1,
        revision: 1,
        non_empty: nonEmpty ? 1 : 0,
        legacy_key: input.legacyKey,
        pending_submission_id: null,
        time_created: now,
        time_updated: now,
      })
      .onConflictDoNothing()
      .run(),
  )
  const row = Database.use((db) =>
    db.select({ id: SidebarDraftTable.id }).from(SidebarDraftTable).where(eq(SidebarDraftTable.legacy_key, input.legacyKey)).get(),
  )
  if (!row) throw new SidebarError("DRAFT_TARGET_INVALID", "Legacy draft could not be imported")
  if (row.id === id) emitChanged(id, scope, target.projectId, "imported")
  return get(row.id)!
}

export function list(input: {
  scope: string
  projectId?: string
  groupId?: string
  sessionId?: string
  includeEmpty?: boolean
  cursor?: string
  limit?: number
}) {
  const scope = scopeOf(input.scope)
  const offset = decodeCursor(input.cursor)
  const limit = readLimit(input.limit, 20, 100)
  const conditions = [
    eq(SidebarDraftTable.scope, scope),
    input.sessionId ? eq(SidebarDraftTable.session_id, SessionID.make(input.sessionId)) : isNull(SidebarDraftTable.session_id),
  ]
  if (!(input.includeEmpty && input.sessionId)) conditions.push(eq(SidebarDraftTable.non_empty, 1))
  if (input.projectId) conditions.push(eq(SidebarDraftTable.sidebar_project_id, input.projectId))
  if (input.groupId) conditions.push(eq(SidebarDraftTable.group_id, input.groupId))
  return Database.use((db) => {
    const total = Number(
      db.select({ count: sql<number>`count(*)` }).from(SidebarDraftTable).where(and(...conditions)).get()?.count ?? 0,
    )
    const rows = db
      .select()
      .from(SidebarDraftTable)
      .where(and(...conditions))
      .orderBy(desc(SidebarDraftTable.time_updated), desc(SidebarDraftTable.id))
      .limit(limit)
      .offset(offset)
      .all()
    return {
      items: rows.map(toSummary),
      nextCursor: offset + rows.length < total ? encodeCursor(offset + limit) : undefined,
      total,
    }
  })
}

export * as SidebarDraft from "./draft"
