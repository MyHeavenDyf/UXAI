import { Database } from "@/storage/db"
import { eq, and, gte, isNull, desc, asc, gt, like, inArray, lt, or, sql } from "drizzle-orm"
import * as Log from "@opencode-ai/core/util/log"
import { SessionTable, PartTable } from "./session.sql"
import { ProjectTable } from "../project/project.sql"
import { SessionCategoryTable } from "./session-category.sql"
import { SessionGroupMappingTable } from "./session-group.sql"
import { agentToCategory } from "./session-category"
import { fromRow, type Info, type GlobalInfo, type ListInput } from "./session"
import { elapsedMs, PerfPrefix, perfDebug, perfWarn } from "@/util/perf"
import type { SessionID } from "./schema"
import type { ProjectID } from "../project/schema"

const log = Log.create({ service: "session-category-query" })

export function getWithCategory(id: SessionID): Info | null {
  const row = Database.use((db) =>
    db
      .select({ session: SessionTable, category: SessionCategoryTable.category })
      .from(SessionTable)
      .leftJoin(SessionCategoryTable, eq(SessionTable.id, SessionCategoryTable.session_id))
      .where(eq(SessionTable.id, id))
      .get(),
  )
  if (!row) return null
  try {
    return fromRow(row.session as typeof SessionTable.$inferSelect, row.category ?? undefined)
  } catch (err) {
    log.error("session-get:bad-row", { sessionID: id, error: String(err) })
    return null
  }
}

export function childrenWithCategory(parentID: SessionID): Info[] {
  const rows = Database.use((db) =>
    db
      .select({ session: SessionTable, category: SessionCategoryTable.category })
      .from(SessionTable)
      .leftJoin(SessionCategoryTable, eq(SessionTable.id, SessionCategoryTable.session_id))
      .where(and(eq(SessionTable.parent_id, parentID)))
      .orderBy(desc(SessionTable.time_updated), desc(SessionTable.id))
      .all(),
  )
  return rows.flatMap((row) => {
    try {
      return [fromRow(row.session as typeof SessionTable.$inferSelect, row.category ?? undefined)]
    } catch (err) {
      log.error("session-children:skip-bad-row", { sessionID: row.session.id, error: String(err) })
      return []
    }
  })
}

export function* listByProjectWithCategory(
  input: ListInput & { projectID: ProjectID },
  trace?: { traceId?: string },
): Generator<Info> {
  const conditions = [eq(SessionTable.project_id, input.projectID)]

  if (input.workspaceID) {
    conditions.push(eq(SessionTable.workspace_id, input.workspaceID))
  }
  if (input.path !== undefined) {
    if (input.path) {
      const conds = [eq(SessionTable.path, input.path), like(SessionTable.path, `${input.path}/%`)]
      conditions.push(
        input.directory
          ? or(...conds, and(isNull(SessionTable.path), eq(SessionTable.directory, input.directory))!)!
          : or(...conds)!,
      )
    }
  } else if (input.scope !== "project") {
    if (input.directory) {
      conditions.push(eq(SessionTable.directory, input.directory))
    }
  }
  if (input.roots) {
    conditions.push(isNull(SessionTable.parent_id))
  }
  if (input.start) {
    conditions.push(gte(SessionTable.time_updated, input.start))
  }
  if (input.search) {
    conditions.push(like(SessionTable.title, `%${input.search}%`))
  }

  const limit = input.limit ?? 100
  const traceId = trace?.traceId ?? "-"
  const startedAt = performance.now()
  perfDebug(PerfPrefix.session, "query.start", {
    traceId,
    projectID: input.projectID,
    directory: input.directory,
    scope: input.scope,
    roots: input.roots,
    limit,
    hasCategory: !!input.category,
  })
  const queryStartedAt = performance.now()
  const rows = Database.use((db) =>
    db
      .select({ session: SessionTable, category: SessionCategoryTable.category })
      .from(SessionTable)
      .leftJoin(SessionCategoryTable, eq(SessionTable.id, SessionCategoryTable.session_id))
      .where(
        input.category
          ? and(...conditions, sql`${SessionCategoryTable.category} = ${input.category}`)
          : and(...conditions),
      )
      .orderBy(desc(SessionTable.time_updated))
      .limit(limit)
      .all(),
  )
  const queryMs = elapsedMs(queryStartedAt)
  perfDebug(PerfPrefix.session, "query.complete", { traceId, durationMs: queryMs, rows: rows.length, limit })

  const mappingStartedAt = performance.now()
  let mapped = 0
  let skipped = 0
  for (const row of rows) {
    try {
      yield fromRow(row.session as typeof SessionTable.$inferSelect, row.category ?? undefined)
      mapped++
    } catch (err) {
      skipped++
      log.error("session-list:skip-bad-row", { sessionID: row.session.id, error: String(err) })
    }
  }
  const mappingMs = elapsedMs(mappingStartedAt)
  const totalMs = elapsedMs(startedAt)
  perfDebug(PerfPrefix.session, "mapping.complete", {
    traceId,
    durationMs: mappingMs,
    mapped,
    skipped,
    rows: rows.length,
  })
  if (queryMs > 500 || totalMs > 500) {
    perfWarn(PerfPrefix.slow, "session.list", {
      traceId,
      queryMs,
      mappingMs,
      totalMs,
      rows: rows.length,
      limit,
      projectID: input.projectID,
      directory: input.directory,
      scope: input.scope,
      roots: input.roots,
    })
  }
}

export function* listGlobalWithCategory(input?: {
  directory?: string
  roots?: boolean
  start?: number
  cursor?: string | number
  search?: string
  limit?: number
  archived?: boolean
  agent?: string
  pinned?: boolean
  grouped?: boolean
  studio_mode?: "conversation" | "board"
  /** "sort_order": page in the sidebar's "最近" display order (sort_order asc,
   *  then time_updated desc, then id desc). Default pages by time_updated desc only.
   *  Without this, clients that display sort_order-first (AgentSidebar's recentSessions)
   *  get pages that can rank ABOVE already-shown items — loading page 2 can displace
   *  the first session (e.g. stale sessions created with sort_order 0 jumping above
   *  reordered sessions holding sort_order 1..N). */
  order?: "sort_order"
}): Generator<GlobalInfo> {
  const conditions: (ReturnType<typeof sql> | ReturnType<typeof eq> | ReturnType<typeof gte> | ReturnType<typeof isNull> | ReturnType<typeof lt> | ReturnType<typeof like> | ReturnType<typeof gt>)[] = []

  if (input?.directory) {
    conditions.push(eq(SessionTable.directory, input.directory))
  }
  if (input?.agent) {
    conditions.push(eq(SessionTable.agent, input.agent))
  }
  if (input?.studio_mode) {
    conditions.push(eq(SessionTable.agent, "octo_studio"))
    conditions.push(
      input.studio_mode === "board"
        ? eq(SessionTable.studio_mode, "board")
        : or(eq(SessionTable.studio_mode, "conversation"), isNull(SessionTable.studio_mode))!,
    )
  }
  if (input?.pinned === true) {
    conditions.push(eq(SessionTable.pinned, 1))
  }
  if (input?.grouped === true) {
    conditions.push(sql`EXISTS (SELECT 1 FROM ${SessionGroupMappingTable} WHERE ${SessionGroupMappingTable.session_id} = ${SessionTable.id})`)
  }
  if (input?.roots) {
    conditions.push(isNull(SessionTable.parent_id))
  }
  if (input?.start) {
    conditions.push(gte(SessionTable.time_updated, input.start))
  }
  if (input?.cursor !== undefined) {
    const cursorParts = String(input.cursor).split(":")
    if (input.order === "sort_order") {
      // Cursor is `${sort_order}:${time_updated}:${id}` — resume strictly below
      // the last row of the previous page in the (sort_order, time, id) ordering.
      const cursorSort = Number(cursorParts[0])
      const cursorTime = Number(cursorParts[1])
      if (!Number.isNaN(cursorSort) && !Number.isNaN(cursorTime) && cursorParts.length > 2) {
        const cursorId = cursorParts.slice(2).join(":")
        conditions.push(
          or(
            gt(SessionTable.sort_order, cursorSort),
            and(eq(SessionTable.sort_order, cursorSort), lt(SessionTable.time_updated, cursorTime))!,
            and(
              eq(SessionTable.sort_order, cursorSort),
              eq(SessionTable.time_updated, cursorTime),
              sql`${SessionTable.id} < ${cursorId}`,
            )!,
          )!,
        )
      }
    } else {
      const cursorTime = Number(cursorParts[0])
      if (!Number.isNaN(cursorTime)) {
        if (cursorParts.length > 1) {
          const cursorId = cursorParts.slice(1).join(":")
          conditions.push(
            or(
              lt(SessionTable.time_updated, cursorTime),
              and(eq(SessionTable.time_updated, cursorTime), sql`${SessionTable.id} < ${cursorId}`)!,
            )!,
          )
        } else {
          conditions.push(lt(SessionTable.time_updated, cursorTime))
        }
      }
    }
  }
  if (input?.search) {
    conditions.push(like(SessionTable.title, `%${input.search}%`))
  }
  if (!input?.archived) {
    conditions.push(isNull(SessionTable.time_archived))
  }

  const limit = input?.limit ?? 100

  const rows = Database.use((db) => {
    const base = db
      .select({ session: SessionTable, category: SessionCategoryTable.category })
      .from(SessionTable)
      .leftJoin(SessionCategoryTable, eq(SessionTable.id, SessionCategoryTable.session_id))
    const query =
      conditions.length > 0
        ? base.where(and(...conditions))
        : base
    return query
      .orderBy(
        ...(input?.order === "sort_order"
          ? [asc(SessionTable.sort_order), desc(SessionTable.time_updated), desc(SessionTable.id)]
          : [desc(SessionTable.time_updated), desc(SessionTable.id)]),
      )
      .limit(limit)
      .all()
  })

  const ids = [...new Set(rows.map((row) => row.session.project_id))]
  const projects = new Map<string, GlobalInfo["project"]>()

  if (ids.length > 0) {
    const items = Database.use((db) =>
      db
        .select({ id: ProjectTable.id, name: ProjectTable.name, worktree: ProjectTable.worktree })
        .from(ProjectTable)
        .where(inArray(ProjectTable.id, ids))
        .all(),
    )
    for (const item of items) {
      projects.set(item.id, {
        id: item.id,
        name: item.name ?? undefined,
        worktree: item.worktree,
      })
    }
  }

  for (const row of rows) {
    try {
      const project = projects.get(row.session.project_id) ?? null
      yield { ...fromRow(row.session as typeof SessionTable.$inferSelect, row.category ?? undefined), project }
    } catch (err) {
      log.error("session-global-list:skip-bad-row", { sessionID: row.session.id, error: String(err) })
    }
  }
}

export function getAllWithCategory(): Info[] {
  return Database.use((db) =>
    db
      .select({ session: SessionTable, category: SessionCategoryTable.category })
      .from(SessionTable)
      .leftJoin(SessionCategoryTable, eq(SessionTable.id, SessionCategoryTable.session_id))
      .all(),
  ).flatMap((row) => {
    try {
      return [fromRow(row.session as typeof SessionTable.$inferSelect, row.category ?? undefined)]
    } catch (err) {
      log.error("session-all:skip-bad-row", { sessionID: row.session.id, error: String(err) })
      return []
    }
  })
}

export function insertCategory(sessionID: SessionID, agentName: string): void {
  const category = agentToCategory(agentName)
  const now = Date.now()
  Database.use((db) =>
    db
      .insert(SessionCategoryTable)
      .values({ session_id: sessionID, category, time_created: now, time_updated: now })
      .onConflictDoUpdate({
        target: SessionCategoryTable.session_id,
        set: { category, time_updated: now },
      })
      .run(),
  )
}

export function syncOnAgentSwitch(
  db: Parameters<Parameters<typeof Database.use>[0]>[0],
  sessionID: SessionID,
  agentName: string,
  timestamp: number,
): void {
  const category = agentToCategory(agentName)
  db.insert(SessionCategoryTable)
    .values({ session_id: sessionID, category, time_created: timestamp, time_updated: timestamp })
    .onConflictDoNothing({ target: SessionCategoryTable.session_id })
    .run()
}
