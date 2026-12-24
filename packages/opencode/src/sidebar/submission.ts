import { createHash } from "node:crypto"
import { eq, sql } from "drizzle-orm"
import { GlobalBus } from "@/bus/global"
import { Database } from "@/storage/db"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { SessionID } from "@/session/schema"
import { SidebarDraftTable } from "./draft.sql"
import { SidebarSubmissionTable, type SubmissionState } from "./submission.sql"
import { SidebarError } from "./error"
import { SidebarEvent } from "./events"
import { isScope, type SidebarScope } from "./scope"

export type SidebarSubmissionInfo = {
  id: string
  draftId?: string
  draftRevision?: number
  scope: SidebarScope
  sidebarProjectId: string
  targetGroupId?: string
  directory: string
  firstMessageId?: string
  sessionId?: string
  messageId?: string
  state: SubmissionState
  requestHash: string
  errorCode?: string
  timeCreated: number
  timeUpdated: number
}

export type SubmissionPart = {
  type: string
  text?: string
  filename?: string
  mime?: string
  url?: string
}

function scopeOf(value: string): SidebarScope {
  if (!isScope(value)) throw new SidebarError("SCOPE_INVALID", "A valid sidebar scope is required")
  return value
}

function filesOf(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.map((item) => {
    if (typeof item === "string") return { filename: "", mime: "", url: item }
    if (item && typeof item === "object") {
      const file = item as { filename?: unknown; mime?: unknown; url?: unknown }
      return {
        filename: typeof file.filename === "string" ? file.filename : "",
        mime: typeof file.mime === "string" ? file.mime : "",
        url: typeof file.url === "string" ? file.url : "",
      }
    }
    return { filename: "", mime: "", url: "" }
  })
}

export function messageFingerprint(parts: readonly SubmissionPart[]) {
  const text = parts.filter((part) => part.type === "text").map((part) => part.text ?? "").join("")
  const files = parts
    .filter((part) => part.type === "file")
    .map((part) => ({ filename: part.filename ?? "", mime: part.mime ?? "", url: part.url ?? "" }))
  return JSON.stringify({ text, files })
}

export function contentFingerprint(content: unknown) {
  if (typeof content === "string") return JSON.stringify({ text: content, files: [] })
  if (content && typeof content === "object") {
    const data = content as { text?: unknown; prompt?: unknown; files?: unknown; attachments?: unknown }
    const text = typeof data.text === "string" ? data.text : typeof data.prompt === "string" ? data.prompt : ""
    return JSON.stringify({
      text,
      files: filesOf(data.files ?? data.attachments),
    })
  }
  return JSON.stringify({ text: content == null ? "" : String(content), files: [] })
}

export function requestHash(input: {
  directory: string
  scope: string
  parentID?: string
  agent?: string
  message: string
}) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        directory: input.directory,
        scope: input.scope,
        parentID: input.parentID ?? null,
        agent: input.agent ?? null,
        message: input.message,
      }),
    )
    .digest("hex")
}

function toInfo(row: typeof SidebarSubmissionTable.$inferSelect): SidebarSubmissionInfo {
  return {
    id: row.id,
    draftId: row.draft_id ?? undefined,
    draftRevision: row.draft_revision ?? undefined,
    scope: row.scope as SidebarScope,
    sidebarProjectId: row.sidebar_project_id,
    targetGroupId: row.target_group_id ?? undefined,
    directory: row.directory,
    firstMessageId: row.first_message_id ?? undefined,
    sessionId: row.session_id ?? undefined,
    messageId: row.message_id ?? undefined,
    state: row.state,
    requestHash: row.request_hash,
    errorCode: row.error_code ?? undefined,
    timeCreated: row.time_created,
    timeUpdated: row.time_updated,
  }
}

function emitChanged(id: string, state: SubmissionState) {
  GlobalBus.emit("event", {
    directory: "global",
    payload: {
      type: SidebarEvent.Event.SubmissionChanged.type,
      properties: { submissionId: id, state },
    },
  })
}

export function get(id: string): SidebarSubmissionInfo | undefined {
  const row = Database.use((db) => db.select().from(SidebarSubmissionTable).where(eq(SidebarSubmissionTable.id, id)).get())
  if (!row) return undefined
  return toInfo(row)
}

export function open(input: {
  id: string
  draftId?: string
  draftRevision?: number
  scope: SidebarScope
  sidebarProjectId: string
  targetGroupId?: string
  directory: string
  firstMessageId?: string
  requestHash: string
}) {
  const scope = scopeOf(input.scope)
  if (!input.sidebarProjectId) throw new SidebarError("DRAFT_TARGET_INVALID", "Submission requires a sidebar project")
  const existing = get(input.id)
  if (existing) {
    if (existing.requestHash !== input.requestHash) {
      throw new SidebarError("SUBMISSION_KEY_CONFLICT", "Submission id was reused with a different request")
    }
    if (existing.sidebarProjectId !== input.sidebarProjectId || existing.directory !== input.directory) {
      throw new SidebarError("SUBMISSION_TARGET_CHANGED", "Submission target changed")
    }
    return existing
  }
  const now = Date.now()
  const row = {
    id: input.id,
    draft_id: input.draftId ?? null,
    draft_revision: input.draftRevision ?? null,
    scope,
    sidebar_project_id: input.sidebarProjectId,
    target_group_id: input.targetGroupId ?? null,
    directory: input.directory,
    first_message_id: input.firstMessageId ?? null,
    session_id: null,
    message_id: null,
    state: "session_created" as const,
    request_hash: input.requestHash,
    error_code: null,
    time_created: now,
    time_updated: now,
  }
  Database.use((db) => db.insert(SidebarSubmissionTable).values(row).run())
  emitChanged(input.id, "session_created")
  return get(input.id)!
}

export function attachSession(id: string, sessionId: string) {
  const row = get(id)
  if (!row) throw new SidebarError("SUBMISSION_TARGET_CHANGED", "Submission does not exist")
  if (row.sessionId && row.sessionId !== sessionId) {
    throw new SidebarError("SUBMISSION_TARGET_CHANGED", "Submission belongs to another session")
  }
  if (row.sessionId === sessionId) return row
  Database.use((db) =>
    db
      .update(SidebarSubmissionTable)
      .set({ session_id: sessionId, time_updated: Date.now() })
      .where(eq(SidebarSubmissionTable.id, id))
      .run(),
  )
  return get(id)!
}

function transition(
  id: string,
  state: SubmissionState,
  allowed: SubmissionState[],
  input?: { sessionId?: string; messageId?: string; errorCode?: string },
) {
  const row = get(id)
  if (!row) throw new SidebarError("SUBMISSION_TARGET_CHANGED", "Submission does not exist")
  if (!allowed.includes(row.state)) return row
  if (row.sessionId && input?.sessionId && row.sessionId !== input.sessionId) {
    throw new SidebarError("SUBMISSION_TARGET_CHANGED", "Submission belongs to another session")
  }
  if (row.messageId && input?.messageId && row.messageId !== input.messageId) {
    throw new SidebarError("SUBMISSION_KEY_CONFLICT", "Submission already has another message")
  }
  Database.use((db) =>
    db
      .update(SidebarSubmissionTable)
      .set({
        state,
        session_id: input?.sessionId ?? row.sessionId,
        message_id: input?.messageId ?? row.messageId,
        error_code: input?.errorCode ?? row.errorCode,
        time_updated: Date.now(),
      })
      .where(eq(SidebarSubmissionTable.id, id))
      .run(),
  )
  emitChanged(id, state)
  return get(id)!
}

export function markAccepted(id: string, sessionId: string, messageId: string) {
  return transition(id, "message_accepted", ["session_created", "message_accepted"], { sessionId, messageId })
}

export function markRunning(id: string) {
  return transition(id, "running", ["message_accepted"])
}

export function markCompleted(id: string) {
  return transition(id, "completed", ["message_accepted", "running"])
}

export function markFailed(id: string, errorCode = "failed") {
  return transition(id, "failed", ["session_created", "message_accepted", "running"], { errorCode })
}

export function markInterrupted(id: string) {
  return transition(id, "interrupted", ["message_accepted", "running"], { errorCode: "interrupted" })
}

export function abandon(id: string) {
  const row = get(id)
  if (!row || !row.sessionId) throw new SidebarError("SUBMISSION_TARGET_CHANGED", "Submission has no created session")
  if (row.state !== "session_created" && row.state !== "message_accepted") {
    throw new SidebarError("SUBMISSION_TARGET_CHANGED", "Submission is already beyond the created-message state")
  }
  const sessionID = SessionID.make(row.sessionId)
  Database.transaction((db) => {
    const messages = Number(
      db
        .select({ count: sql<number>`count(*)` })
        .from(MessageTable)
        .where(eq(MessageTable.session_id, sessionID))
        .get()?.count ?? 0,
    )
    if (messages > 0) throw new SidebarError("SUBMISSION_TARGET_CHANGED", "The created session already has messages")
    db.update(SidebarSubmissionTable)
      .set({ state: "aborted", error_code: "abandoned", time_updated: Date.now() })
      .where(eq(SidebarSubmissionTable.id, id))
      .run()
    db.delete(SessionTable).where(eq(SessionTable.id, sessionID)).run()
    if (row.draftId) {
      db.update(SidebarDraftTable)
        .set({ pending_submission_id: null, time_updated: Date.now() })
        .where(eq(SidebarDraftTable.id, row.draftId))
        .run()
    }
  })
  emitChanged(id, "aborted")
  return get(id)!
}

export * as SidebarSubmission from "./submission"
