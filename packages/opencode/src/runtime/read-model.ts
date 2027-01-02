import { toolFailed } from "./tool-outcome"
import { desc, eq } from "drizzle-orm"
import { Database } from "@/storage/db"
import { ControlPlaneError } from "./control"
import type { ControlPlane } from "./control"
import { RuntimeSessionProjectionTable } from "./read-model.sql"

export type SessionProjection = {
  dshSessionID: string
  octoSessionID: string
  directory: string
  title?: string
  /** True when the product renamed the session: later DSH auto-titles are ignored. */
  titleLocked?: boolean
  agent?: string
  createdAt: number
  updatedAt: number
  lastSeq: number
  messageCount: number
  toolCallCount: number
  running: boolean
  migrated: boolean
  refreshedAt: number
}

export type MessageView = {
  id: string
  role: "user" | "assistant" | "tool"
  seq: number
  time: number
  text: string
  tool?: { callId: string; name: string; arguments: string; output?: string; isError?: boolean }
}

type DshEvent = { type?: string; seq?: number; time?: number; data?: Record<string, unknown> }

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

/** Injected prompt-context blocks that must not become a fallback session title. */
const FALLBACK_CONTEXT_PREFIX = /^\[(?:Workspace|Artifact Folder)\]:\s*\S+\s*/

function visibleFallbackTitle(title: string): string | undefined {
  let text = title.trim()
  let stripped = false
  while (FALLBACK_CONTEXT_PREFIX.test(text)) {
    text = text.replace(FALLBACK_CONTEXT_PREFIX, "").trim()
    stripped = true
  }
  if (!stripped) return title
  return text.length > 0 ? text : undefined
}

/**
 * Title as shown to the user. Older sessions kept a DSH fallback title built
 * from the injected prompt context before the M12.1 filter existed; those rows
 * are already stored and are not reprocessed by the incremental projection.
 * Sanitize them on read as well, unless the product locked the title.
 */
export function visibleSessionTitle(title: string | undefined, locked = false): string | undefined {
  if (title === undefined) return undefined
  if (locked) return title.trim().length > 0 ? title : undefined
  const visible = visibleFallbackTitle(title)
  return visible !== undefined && visible.trim().length > 0 ? visible : undefined
}

export function blocksToText(content: unknown): string {
  if (!Array.isArray(content)) return ""
  return content
    .map((block) => {
      const value = asRecord(block)
      if (value.type === "text" || value.type === "reasoning") return String(value.text ?? "")
      return ""
    })
    .filter(Boolean)
    .join("\n")
}

/** Projection state a later, incremental read continues from. */
export type ProjectionBase = {
  lastSeq: number
  messageCount: number
  toolCallCount: number
  title?: string
  updatedAt: number
  /** True when the product renamed the session and the title must not change. */
  titleLocked?: boolean
}

/**
 * Pure projection of a DSH event log into the counts and title the list view
 * needs. With `base` the projection is **incremental**: events at or below the
 * base's `lastSeq` are skipped and counts continue from it, so a refresh only
 * has to read the tail of the log (R-46④).
 */
export function projectEvents(events: readonly unknown[], base?: ProjectionBase) {
  let lastSeq = base?.lastSeq ?? 0
  let messageCount = base?.messageCount ?? 0
  let toolCallCount = base?.toolCallCount ?? 0
  let title = base?.title
  let updatedAt = base?.updatedAt ?? 0
  // A product rename wins over DSH's own title generation: a fork inherits the
  // parent's history and DSH re-titles it afterwards, which used to overwrite
  // the explicit rename (M6).
  const titleLocked = base?.titleLocked === true

  for (const raw of events) {
    const event = raw as DshEvent
    const seq = typeof event.seq === "number" ? event.seq : 0
    if (base && seq <= base.lastSeq) continue
    if (seq > lastSeq) lastSeq = seq
    if (typeof event.time === "number" && event.time > updatedAt) updatedAt = event.time
    const data = asRecord(event.data)
    if (event.type === "user/message" || event.type === "assistant/message") messageCount += 1
    if (event.type === "tool/call") toolCallCount += 1
    if (event.type === "session/title" && typeof data.title === "string" && !titleLocked) {
      // M12.1-4-2: DSH's deterministic fallback takes the leading words of the
      // first prompt. Product prompts start with injected context such as
      // `[Workspace]: /path`, so a fallback title made only of that context is
      // not a usable title; strip it and drop an empty remainder.
      const source = asRecord(data.source)
      const next =
        source.kind === "fallback" ? visibleFallbackTitle(data.title) : data.title
      if (next !== undefined) title = next
    }
  }

  // The lock must survive the incremental chain: every page re-enters with the
  // previous return value as its base.
  return {
    lastSeq,
    messageCount,
    toolCallCount,
    ...(title === undefined ? {} : { title }),
    updatedAt,
    ...(titleLocked ? { titleLocked: true } : {}),
  }
}

/** Build product-facing message views from a DSH event log (read model for history rendering). */
export function buildMessageViews(events: readonly unknown[]): MessageView[] {
  const views: MessageView[] = []
  const toolIndex = new Map<string, MessageView>()

  for (const raw of events) {
    const event = raw as DshEvent
    const seq = typeof event.seq === "number" ? event.seq : -1
    const time = typeof event.time === "number" ? event.time : 0
    const data = asRecord(event.data)

    if (event.type === "user/message") {
      const message = asRecord(data)
      views.push({ id: String(message.id ?? `user-${seq}`), role: "user", seq, time, text: blocksToText(message.content) })
      continue
    }
    if (event.type === "assistant/message") {
      const message = asRecord(data.message)
      views.push({
        id: String(message.id ?? `assistant-${seq}`),
        role: "assistant",
        seq,
        time,
        text: blocksToText(message.content),
      })
      continue
    }
    if (event.type === "tool/call") {
      const callId = String(data.callId ?? "")
      const view: MessageView = {
        id: `tool-${callId || seq}`,
        role: "tool",
        seq,
        time,
        text: "",
        tool: { callId, name: String(data.name ?? ""), arguments: String(data.arguments ?? "") },
      }
      toolIndex.set(callId, view)
      views.push(view)
      continue
    }
    if (event.type === "tool/result") {
      const message = asRecord(data.message)
      const callId = String(message.toolCallId ?? "")
      const view = toolIndex.get(callId)
      if (!view?.tool) continue
      view.tool.output = blocksToText(message.content)
      view.tool.isError = toolFailed(view.tool.name, data, message)
      view.time = time
    }
  }

  return views
}

const toProjection = (row: typeof RuntimeSessionProjectionTable.$inferSelect): SessionProjection => ({
  dshSessionID: row.dsh_session_id,
  octoSessionID: row.octo_session_id,
  directory: row.directory,
  ...(row.title === null ? {} : { title: row.title }),
  ...(row.title_locked ? { titleLocked: true } : {}),
  ...(row.agent === null ? {} : { agent: row.agent }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  lastSeq: row.last_seq,
  messageCount: row.message_count,
  toolCallCount: row.tool_call_count,
  running: row.running,
  migrated: row.migrated,
  refreshedAt: row.refreshed_at,
})

/**
 * Rebuild one session's projection from the DSH control plane and persist it.
 * Safe to call repeatedly; the event log remains the source of truth.
 */
/** Events read per cursor page while catching a projection up. */
const PROJECTION_PAGE = 5_000
/** Safety bound on catch-up pages (25M events) so a pathological log cannot spin forever. */
const PROJECTION_MAX_PAGES = 5_000

/** In-flight refreshes, so concurrent callers share one catch-up per session. */
const inflight = new Map<string, Promise<SessionProjection>>()

export async function refreshSessionProjection(
  control: ControlPlane,
  input: { dshSessionID: string; octoSessionID: string; directory: string; agent?: string; migrated: boolean; createdAt?: number },
): Promise<SessionProjection> {
  const running = inflight.get(input.dshSessionID)
  if (running) return running
  const task = runRefresh(control, input)
    .catch((error: unknown) => {
      // A failed refresh must not leave the row looking unread forever: the
      // list treats `refreshedAt === 0` as stale and would re-read the whole
      // log on every synchronous list.
      markProjectionRead(input.dshSessionID)
      throw error
    })
    .finally(() => inflight.delete(input.dshSessionID))
  inflight.set(input.dshSessionID, task)
  return task
}

async function runRefresh(
  control: ControlPlane,
  input: { dshSessionID: string; octoSessionID: string; directory: string; agent?: string; migrated: boolean; createdAt?: number },
): Promise<SessionProjection> {
  // Incremental: continue from the stored watermark instead of re-reading the
  // whole log, and page through the tail until the projection has caught up
  // (review §2.4: a single 100k read cannot follow a very long history).
  const previous = getProjection(input.dshSessionID)
  let cursor = previous?.lastSeq ?? 0
  let projected = projectEvents([], previous)
  for (let page = 0; page < PROJECTION_MAX_PAGES; page++) {
    let chunk: { events: unknown[] }
    try {
      chunk = await control.events(input.dshSessionID, cursor, PROJECTION_PAGE)
    } catch (error) {
      // B07: deleting a session no longer stops the runtime that served it, so
      // a refresh may still be in flight for a session DSH has already dropped.
      // A gone session is not an error — the caller sees the stored projection.
      if (error instanceof ControlPlaneError && (error.code === "session/not-found" || error.status === 404)) {
        const stored = getProjection(input.dshSessionID)
        if (stored) {
          // Mark it as read: otherwise a row whose log is gone keeps
          // `refreshedAt: 0` and every synchronous list re-reads it.
          markProjectionRead(input.dshSessionID)
          return getProjection(input.dshSessionID) ?? stored
        }
        const now = Date.now()
        return {
          dshSessionID: input.dshSessionID,
          octoSessionID: input.octoSessionID,
          directory: input.directory,
          ...(input.agent === undefined ? {} : { agent: input.agent }),
          createdAt: input.createdAt ?? now,
          updatedAt: now,
          lastSeq: cursor,
          messageCount: 0,
          toolCallCount: 0,
          running: false,
          migrated: input.migrated,
          refreshedAt: now,
        } satisfies SessionProjection
      }
      throw error
    }
    const events = chunk.events
    if (events.length === 0) break
    projected = projectEvents(events, projected)
    const next = projected.lastSeq
    if (next <= cursor || events.length < PROJECTION_PAGE) break
    cursor = next
  }
  let running = false
  try {
    const state = await control.state(input.dshSessionID)
    running = state.running
  } catch {
    // a cold session cannot report state; treat it as idle
  }

  const now = Date.now()
  const row = {
    dsh_session_id: input.dshSessionID,
    octo_session_id: input.octoSessionID,
    directory: input.directory,
    title: projected.title ?? null,
    title_locked: previous?.titleLocked === true,
    agent: input.agent ?? null,
    created_at: input.createdAt ?? now,
    updated_at: projected.updatedAt || now,
    last_seq: projected.lastSeq,
    message_count: projected.messageCount,
    tool_call_count: projected.toolCallCount,
    running,
    migrated: input.migrated,
    refreshed_at: now,
  }

  // A rename that landed while this refresh was reading the log must win: the
  // refresh started from a snapshot without the lock and would otherwise write
  // the DSH title back and clear the lock (lost update).
  // Read-modify-write in one immediate transaction: a second process sharing
  // this SQLite file could otherwise rename between the select and the upsert.
  const locked = Database.transaction((db) => {
    const current = db
      .select()
      .from(RuntimeSessionProjectionTable)
      .where(eq(RuntimeSessionProjectionTable.dsh_session_id, input.dshSessionID))
      .get()
    const final = {
      ...row,
      ...(current?.title_locked === true ? { title: current.title, title_locked: true } : {}),
    }
    db.insert(RuntimeSessionProjectionTable)
      .values(final)
      .onConflictDoUpdate({
        target: RuntimeSessionProjectionTable.dsh_session_id,
        set: { ...final, created_at: undefined },
      })
      .run()
    return final
  }, { behavior: "immediate" })

  return toProjection({
    ...locked,
    title: locked.title,
    agent: locked.agent,
  } as typeof RuntimeSessionProjectionTable.$inferSelect)
}

export type TokenUsage = {
  uncachedInputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

/**
 * Read DSH's token-meter projection for one session.
 *
 * DSH's `ctx.tokenMeter` aggregates into the session projection
 * (`projections.values.tokenUsage`), which is the alignment point for
 * OctoAgent's own usage accounting (phase 5).
 */
export async function readTokenUsage(control: ControlPlane, dshSessionID: string): Promise<TokenUsage | undefined> {
  const items = await control.listAllSessions()
  const item = (items as Array<Record<string, unknown>>).find((entry) => entry.sessionId === dshSessionID)
  if (!item) return undefined
  const projections = asRecord(item.projections)
  const values = asRecord(projections.values)
  const usage = asRecord(values.tokenUsage)
  if (Object.keys(usage).length === 0) return undefined
  return {
    uncachedInputTokens: Number(usage.uncachedInputTokens ?? 0),
    outputTokens: Number(usage.outputTokens ?? 0),
    cacheReadTokens: Number(usage.cacheReadTokens ?? 0),
    cacheWriteTokens: Number(usage.cacheWriteTokens ?? 0),
  }
}

/** Stamp a projection row as read, so it is not re-read on every list. */
export function markProjectionRead(dshSessionID: string) {
  Database.use((db) =>
    db
      .update(RuntimeSessionProjectionTable)
      .set({ refreshed_at: Date.now() })
      .where(eq(RuntimeSessionProjectionTable.dsh_session_id, dshSessionID))
      .run(),
  )
}

/** Product-side rename: keep the projection title in sync with the session. */
export function setProjectionTitle(
  dshSessionID: string,
  title: string,
  identity?: { octoSessionID: string; directory: string; agent?: string; migrated?: boolean; createdAt?: number },
) {
  const now = Date.now()
  Database.use((db) => {
    // `refreshed_at` is the projection's freshness watermark: writing `now`
    // here would make a row that has never read the log (or a stale one) look
    // fresh for the list's freshness window, and the list would answer with
    // empty counters. The watermark is left to the refresh itself.
    const lock = { title, title_locked: true, updated_at: now }
    if (!identity) {
      db.update(RuntimeSessionProjectionTable)
        .set(lock)
        .where(eq(RuntimeSessionProjectionTable.dsh_session_id, dshSessionID))
        .run()
      return
    }
    // A session renamed before its first refresh has no projection row yet, so
    // an UPDATE alone locked nothing and DSH's own title generation won. The
    // insert creates the row; the conflict clause only re-locks an existing one
    // and leaves its counters alone.
    db.insert(RuntimeSessionProjectionTable)
      .values({
        dsh_session_id: dshSessionID,
        octo_session_id: identity.octoSessionID,
        directory: identity.directory,
        title,
        title_locked: true,
        agent: identity.agent ?? null,
        created_at: identity.createdAt ?? now,
        updated_at: now,
        last_seq: 0,
        message_count: 0,
        tool_call_count: 0,
        running: false,
        migrated: identity.migrated ?? false,
        refreshed_at: 0,
      })
      .onConflictDoUpdate({ target: RuntimeSessionProjectionTable.dsh_session_id, set: lock })
      .run()
  })
}

/** Remove a projection when its session is deleted. */
export function removeProjection(dshSessionID: string) {
  Database.use((db) =>
    db.delete(RuntimeSessionProjectionTable).where(eq(RuntimeSessionProjectionTable.dsh_session_id, dshSessionID)).run(),
  )
}

export function getProjection(dshSessionID: string) {
  const row = Database.use((db) =>
    db.select().from(RuntimeSessionProjectionTable).where(eq(RuntimeSessionProjectionTable.dsh_session_id, dshSessionID)).get(),
  )
  return row ? toProjection(row) : undefined
}

export function listProjections(limit = 200) {
  return Database.use((db) =>
    db.select().from(RuntimeSessionProjectionTable).orderBy(desc(RuntimeSessionProjectionTable.updated_at)).limit(limit).all(),
  ).map(toProjection)
}
