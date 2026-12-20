import { and, asc, desc, eq, inArray, isNotNull, isNull, sql, type AnyColumn, type SQL } from "drizzle-orm"
import { AppRuntime } from "@/effect/app-runtime"
import { GlobalBus } from "@/bus/global"
import { listPendingAsks as permissionPending } from "@/permission/pending-registry"
import { listPendingAsks as questionPending } from "@/question/pending-registry"
import { ScheduleRunTable } from "@/schedule/schedule.sql"
import { SessionGroupMappingTable, SessionGroupTable } from "@/session/session-group.sql"
import { SessionTable } from "@/session/session.sql"
import { SessionStatus } from "@/session/status"
import { SessionID } from "@/session/schema"
import { Database, type TxOrDb } from "@/storage/db"
import { ProjectTable } from "@/project/project.sql"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { decodeCursor, page, readLimit } from "./cursor"
import { SidebarDraftTable } from "./draft.sql"
import { SidebarError } from "./error"
import { SidebarEvent } from "./events"
import { getStatus } from "./migration-service"
import { SidebarProjectIndex } from "./project"
import { SidebarProjectPathTable, SidebarProjectTable } from "./project.sql"
import { isScope, enabledScopes, type SidebarScope } from "./scope"
import { SidebarSchema, type SessionSection } from "./schema"

type Section = "root" | "pinned" | "scheduled" | "recent" | "archived"
type SidebarGroupInfo = { id: string; projectId: string; scope: SidebarScope; name: string; position: number; sessionCount: number; draftCount: number; timeCreated: number; timeUpdated: number }

const groupScopes = new Set<SidebarScope>(["make", "insight", "studio"])

const scheduled = sql`(EXISTS (SELECT 1 FROM ${ScheduleRunTable} WHERE ${ScheduleRunTable.session_id} = ${SessionTable.id}) OR ${SessionTable.title} LIKE 'Scheduled:%')`
const notGrouped = sql`NOT EXISTS (SELECT 1 FROM ${SessionGroupMappingTable} WHERE ${SessionGroupMappingTable.session_id} = ${SessionTable.id})`

function requireScope(scope: string | undefined): SidebarScope {
  if (!scope || !isScope(scope)) throw new SidebarError("SCOPE_INVALID", "A valid sidebar scope is required")
  return scope
}

function optionalScope(scope: string | undefined) {
  if (scope !== undefined && !isScope(scope)) throw new SidebarError("SCOPE_INVALID", "Invalid sidebar scope")
  return scope
}

function requireProject(id: string, allowRemoved = false) {
  const project = SidebarProjectIndex.get(id)
  if (!project) throw new SidebarError("PROJECT_NOT_FOUND", "Sidebar project not found")
  if (project.hiddenAt !== undefined && !allowRemoved) {
    throw new SidebarError("PROJECT_REMOVED", "Sidebar project was removed")
  }
  return project
}

function projectName(project: { displayName?: string; path: string }) {
  return project.displayName || project.path.split(/[\\/]/).filter(Boolean).at(-1) || project.path
}

function sessionSelect() {
  return {
    id: SessionTable.id,
    parent_id: SessionTable.parent_id,
    project_id: SessionTable.sidebar_project_id,
    group_id: SessionGroupMappingTable.group_id,
    scope: SessionTable.scope,
    title: SessionTable.title,
    agent: SessionTable.agent,
    directory: SessionTable.directory,
    pinned: SessionTable.pinned,
    sort_order: SessionTable.sort_order,
    time_created: SessionTable.time_created,
    time_updated: SessionTable.time_updated,
    time_archived: SessionTable.time_archived,
    scheduled: sql<number>`CASE WHEN ${scheduled} THEN 1 ELSE 0 END`,
  }
}

type SessionRow = {
  id: string
  parent_id: string | null
  project_id: string | null
  group_id: string | null
  scope: SidebarScope
  title: string
  agent: string | null
  directory: string
  pinned: number
  sort_order: number
  time_created: number
  time_updated: number
  time_archived: number | null
  scheduled: number
}

function toSession(row: SessionRow, section: SessionSection) {
  if (!row.project_id) return undefined
  return {
    id: row.id,
    projectId: row.project_id,
    groupId: row.group_id ?? undefined,
    scope: row.scope,
    section,
    title: row.title,
    agent: row.agent ?? undefined,
    directory: row.directory,
    pinned: row.pinned === 1,
    sortOrder: row.sort_order,
    scheduled: row.scheduled === 1,
    archived: row.time_archived !== null,
    timeCreated: row.time_created,
    timeUpdated: row.time_updated,
    timeArchived: row.time_archived ?? undefined,
  }
}

function sessionCount(db: TxOrDb, conditions: SQL[]) {
  return Number(
    db.select({ count: sql<number>`count(*)` }).from(SessionTable).where(and(...conditions)).get()?.count ?? 0,
  )
}

function emitSession(projectId: string, scope: SidebarScope, sessionId: string, action: string) {
  GlobalBus.emit("event", {
    directory: "global",
    project: projectId,
    payload: {
      type: SidebarEvent.Event.SessionChanged.type,
      properties: { projectId, scope, sessionId, action },
    },
  })
}

function requireRootSession(input: { sessionId: string; projectId: string; scope: SidebarScope; allowArchived?: boolean }) {
  const row = Database.use((db) =>
    db
      .select(sessionSelect())
      .from(SessionTable)
      .leftJoin(SessionGroupMappingTable, eq(SessionGroupMappingTable.session_id, SessionTable.id))
      .where(eq(SessionTable.id, SessionID.make(input.sessionId)))
      .get(),
  ) as SessionRow | undefined
  if (!row) throw new SidebarError("SESSION_TARGET_MISMATCH", "Session does not exist")
  if (row.parent_id) throw new SidebarError("SESSION_NOT_ROOT", "Only root sessions can be updated")
  if (row.scope !== input.scope) throw new SidebarError("SESSION_SCOPE_MISMATCH", "Session belongs to another scope")
  if (row.project_id !== input.projectId) {
    throw new SidebarError("SESSION_TARGET_MISMATCH", "Session belongs to another project")
  }
  if (!input.allowArchived && row.time_archived) {
    throw new SidebarError("SESSION_TARGET_MISMATCH", "Archived sessions cannot be updated")
  }
  return row
}

function rootConditions(input: { projectId: string; scope: SidebarScope; section: Section }): SQL[] {
  const conditions: SQL[] = [
    eq(SessionTable.scope, input.scope),
    eq(SessionTable.sidebar_project_id, input.projectId),
    isNull(SessionTable.parent_id),
  ]
  if (input.section === "archived") {
    conditions.push(isNotNull(SessionTable.time_archived))
    return conditions
  }
  conditions.push(isNull(SessionTable.time_archived))
  conditions.push(notGrouped)
  if (input.section === "pinned") conditions.push(eq(SessionTable.pinned, 1))
  if (input.section === "scheduled") {
    conditions.push(eq(SessionTable.pinned, 0))
    conditions.push(scheduled)
  }
  if (input.section === "recent") {
    conditions.push(eq(SessionTable.pinned, 0))
    conditions.push(sql`NOT (${scheduled})`)
  }
  return conditions
}

function groupConditions(input: { projectId: string; scope: SidebarScope; groupId: string }): SQL[] {
  return [
    eq(SessionTable.scope, input.scope),
    eq(SessionTable.sidebar_project_id, input.projectId),
    isNull(SessionTable.parent_id),
    isNull(SessionTable.time_archived),
    eq(SessionGroupMappingTable.group_id, input.groupId),
  ]
}

export function migrationStatus() {
const status = getStatus()
const result = status.result
const migration = {
  state: status.state,
  startedAt: status.startedAt,
  completedAt: status.completedAt,
  error: status.error,
  ...(result
    ? {
        scope: {
          skipped: result.scope.skipped,
          stats: result.scope.stats
            ? {
                roots: result.scope.stats.roots,
                children: result.scope.stats.children,
                inherited: result.scope.stats.inherited,
                legacy: result.scope.stats.legacy,
                conflicts: result.scope.stats.conflicts.length,
                missingParents: result.scope.stats.missingParents.length,
              }
            : undefined,
        },
        projects: {
          skipped: result.projects.skipped,
          stats: result.projects.stats
            ? {
                candidates: result.projects.stats.candidates,
                created: result.projects.stats.created,
                reused: result.projects.stats.reused,
                conflicts: result.projects.stats.conflicts.length,
              }
            : undefined,
        },
        links: {
          skipped: result.links.skipped,
          stats: result.links.stats
            ? {
                sessionsLinked: result.links.stats.sessionsLinked,
                childrenLinked: result.links.stats.childrenLinked,
                groupsLinked: result.links.stats.groupsLinked,
                conflicts: result.links.stats.conflicts.length,
              }
            : undefined,
        },
        conflicts: [
          ...(result.scope.stats?.conflicts ?? []),
          ...(result.projects.stats?.conflicts ?? []),
          ...(result.links.stats?.conflicts ?? []),
        ],
      }
    : {}),
}
  return migration
}

export function bootstrap(input?: { scope?: string }) {
  optionalScope(input?.scope)
  const all = SidebarProjectIndex.list()
  const defaultProject = all.find((project) => project.id === "default") ?? null
  const projects = all
    .filter((project) => project.kind === "linked")
    .toSorted(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        a.position - b.position ||
        a.timeCreated - b.timeCreated ||
        a.id.localeCompare(b.id),
    )
  return {
    enabledScopes: enabledScopes(),
    defaultProject,
    projects,
    conflicts: { count: SidebarProjectIndex.findPathConflicts().length },
    migration: migrationStatus(),
    version: InstallationVersion,
  }
}

function readGroup(
  db: TxOrDb,
  row: typeof SessionGroupTable.$inferSelect,
  projectId: string,
): SidebarGroupInfo | undefined {
  if (row.namespace !== "make" && row.namespace !== "insight" && row.namespace !== "studio") return undefined
  const sessionCount = Number(
    db
      .select({ count: sql<number>`count(*)` })
      .from(SessionTable)
      .innerJoin(SessionGroupMappingTable, eq(SessionGroupMappingTable.session_id, SessionTable.id))
      .where(and(...groupConditions({ projectId, scope: row.namespace, groupId: row.id })))
      .get()?.count ?? 0,
  )
  const draftCount = Number(
    db
      .select({ count: sql<number>`count(*)` })
      .from(SidebarDraftTable)
      .where(
        and(
          eq(SidebarDraftTable.group_id, row.id),
          eq(SidebarDraftTable.scope, row.namespace),
          isNull(SidebarDraftTable.session_id),
          eq(SidebarDraftTable.non_empty, 1),
        ),
      )
      .get()?.count ?? 0,
  )
  return {
    id: row.id,
    projectId,
    scope: row.namespace,
    name: row.name,
    position: row.position,
    sessionCount,
    draftCount,
    timeCreated: row.time_created,
    timeUpdated: row.time_updated,
  }
}

export function projectGroups(input: {
  projectId: string
  scope: string | undefined
  cursor?: string
  limit?: number
}) {
  const scope = requireScope(input.scope)
  const project = requireProject(input.projectId)
  if (!groupScopes.has(scope)) return { items: [], total: 0 }
  const limit = readLimit(input.limit)
  const offset = decodeCursor(input.cursor)
  const db = Database.Client()
  const conditions = [
    eq(SessionGroupTable.sidebar_project_id, project.id),
    eq(SessionGroupTable.namespace, scope as "make" | "insight" | "studio"),
  ]
  const total = Number(
    db.select({ count: sql<number>`count(*)` }).from(SessionGroupTable).where(and(...conditions)).get()?.count ?? 0,
  )
  const rows = db
    .select()
    .from(SessionGroupTable)
    .where(and(...conditions))
    .orderBy(asc(SessionGroupTable.position), asc(SessionGroupTable.time_created), asc(SessionGroupTable.id))
    .limit(limit)
    .offset(offset)
    .all()
  const items = rows.flatMap((row) => {
    const group = readGroup(db, row, project.id)
    return group ? [group] : []
  })
  return page(items, total, offset, limit)
}

function groupRow(groupId: string) {
  return Database.use((db) => db.select().from(SessionGroupTable).where(eq(SessionGroupTable.id, groupId)).get())
}

function requireGroup(groupId: string, scope: string | undefined) {
  const selectedScope = requireScope(scope)
  const row = groupRow(groupId)
  if (!row) throw new SidebarError("GROUP_NOT_FOUND", "Sidebar group not found")
  if (row.namespace !== selectedScope) throw new SidebarError("GROUP_SCOPE_MISMATCH", "Group belongs to another scope")
  if (!row.sidebar_project_id) throw new SidebarError("GROUP_NOT_FOUND", "Group has no sidebar project")
  const project = requireProject(row.sidebar_project_id)
  return { row, project, scope: selectedScope }
}

export function groupSessions(input: {
  groupId: string
  scope: string | undefined
  cursor?: string
  limit?: number
}) {
  const { row, project, scope } = requireGroup(input.groupId, input.scope)
  const limit = readLimit(input.limit)
  const offset = decodeCursor(input.cursor)
  const db = Database.Client()
  const conditions = groupConditions({ projectId: project.id, scope, groupId: row.id })
  const total = Number(
    db
      .select({ count: sql<number>`count(*)` })
      .from(SessionTable)
      .innerJoin(SessionGroupMappingTable, eq(SessionGroupMappingTable.session_id, SessionTable.id))
      .where(and(...conditions))
      .get()?.count ?? 0,
  )
  const rows = db
    .select(sessionSelect())
    .from(SessionTable)
    .innerJoin(SessionGroupMappingTable, eq(SessionGroupMappingTable.session_id, SessionTable.id))
    .where(and(...conditions))
    .orderBy(
      asc(SessionGroupMappingTable.position),
      desc(SessionTable.time_updated),
      desc(SessionTable.id),
    )
    .limit(limit)
    .offset(offset)
    .all() as SessionRow[]
  const items = rows.flatMap((row) => {
    const item = toSession(row, "group")
    return item ? [item] : []
  })
  const group = readGroup(db, row, project.id)
  if (!group) throw new SidebarError("GROUP_NOT_FOUND", "Sidebar group not found")
  return { group, ...page(items, total, offset, limit) }
}

export function projectSessions(input: {
  projectId: string
  scope: string | undefined
  section: string | undefined
  q?: string
  cursor?: string
  limit?: number
}) {
  const scope = requireScope(input.scope)
  const project = requireProject(input.projectId)
  if (
    input.section !== "root" &&
    input.section !== "pinned" &&
    input.section !== "scheduled" &&
    input.section !== "recent" &&
    input.section !== "archived"
  ) {
    throw new SidebarError("SESSION_SECTION_INVALID", "Invalid session section")
  }
  const section = input.section
  const limit = readLimit(input.limit)
  const offset = decodeCursor(input.cursor)
  const db = Database.Client()
  const conditions = rootConditions({ projectId: project.id, scope, section })
  const query = input.q?.trim()
  if (query) {
    conditions.push(
      sql`instr(lower(coalesce(${SessionTable.title}, '')), lower(${query})) > 0`,
    )
  }
  const total = sessionCount(db, conditions)
  const rows = db
    .select(sessionSelect())
    .from(SessionTable)
    .leftJoin(SessionGroupMappingTable, eq(SessionGroupMappingTable.session_id, SessionTable.id))
    .where(and(...conditions))
    .orderBy(
      ...(section === "archived"
        ? [desc(SessionTable.time_archived), desc(SessionTable.time_updated), desc(SessionTable.id)]
        : [
            desc(SessionTable.pinned),
            asc(SessionTable.sort_order),
            desc(SessionTable.time_updated),
            desc(SessionTable.id),
          ]),
    )
    .limit(limit)
    .offset(offset)
    .all() as SessionRow[]
  const items = rows.flatMap((row) => {
    const item = toSession(row, section)
    return item ? [item] : []
  })
  return page(items, total, offset, limit)
}

export function sessionLocation(input: { sessionId: string; scope?: string }) {
  const scope = requireScope(input.scope)
  const row = Database.use((db) =>
    db.select(sessionSelect()).from(SessionTable).leftJoin(
      SessionGroupMappingTable,
      eq(SessionGroupMappingTable.session_id, SessionTable.id),
    ).where(eq(SessionTable.id, SessionID.make(input.sessionId))).get(),
  ) as SessionRow | undefined
  if (!row) throw new SidebarError("SESSION_TARGET_MISMATCH", "Session does not belong to this sidebar target")
  if (row.scope !== scope) throw new SidebarError("SESSION_SCOPE_MISMATCH", "Session belongs to another scope")
  if (!row.project_id) throw new SidebarError("SESSION_TARGET_MISMATCH", "Session has no sidebar project link")
  const project = requireProject(row.project_id)
  const group = row.group_id ? groupRow(row.group_id) : undefined
  const section: SessionSection = row.time_archived
    ? "archived"
    : row.group_id
      ? "group"
      : row.pinned
        ? "pinned"
        : row.scheduled
          ? "scheduled"
          : "recent"
  const session = toSession(row, section)
  if (!session) throw new SidebarError("SESSION_TARGET_MISMATCH", "Session has no sidebar project link")
  return {
    project,
    session,
    group: group ? readGroup(Database.Client(), group, project.id) : undefined,
    section,
  }
}

export async function updateSession(input: {
  sessionId: string
  scope: string
  projectId: string
  pinned?: boolean
  sortOrder?: number
  archived?: boolean
}) {
  const scope = requireScope(input.scope)
  const project = requireProject(input.projectId)
  const row = requireRootSession({ sessionId: input.sessionId, projectId: project.id, scope, allowArchived: true })
  if (input.archived === true && (input.pinned !== undefined || input.sortOrder !== undefined)) {
    throw new SidebarError("INVALID_BODY", "Archived sessions cannot be pinned or sorted")
  }
  if ((input.pinned !== undefined || input.sortOrder !== undefined) && row.time_archived && input.archived !== true) {
    throw new SidebarError("SESSION_TARGET_MISMATCH", "Archived sessions cannot be pinned or sorted")
  }
  if (input.sortOrder !== undefined && (!Number.isInteger(input.sortOrder) || input.sortOrder < 0)) {
    throw new SidebarError("INVALID_BODY", "sortOrder must be a non-negative integer")
  }
  if (input.pinned === undefined && input.sortOrder === undefined && input.archived === undefined) {
    return sessionLocation({ sessionId: input.sessionId, scope }).session
  }
  const sessionId = SessionID.make(input.sessionId)
  Database.transaction((db) => {
    const updates: Partial<typeof SessionTable.$inferInsert> = {}
    if (input.pinned !== undefined) updates.pinned = input.pinned ? 1 : 0
    if (input.sortOrder !== undefined) updates.sort_order = input.sortOrder
    if (input.archived !== undefined) updates.time_archived = input.archived ? Date.now() : null
    if (Object.keys(updates).length) {
      db.update(SessionTable).set(updates).where(eq(SessionTable.id, sessionId)).run()
    }
  })
  const action =
    input.archived !== undefined
      ? input.archived
        ? "archived"
        : "unarchived"
      : input.pinned !== undefined
        ? input.pinned
          ? "pinned"
          : "unpinned"
        : input.sortOrder !== undefined
          ? "sorted"
          : "updated"
  emitSession(project.id, scope, input.sessionId, action)
  return sessionLocation({ sessionId: input.sessionId, scope }).session
}

export async function reorderSessions(input: {
  scope: string
  projectId: string
  section: "pinned" | "scheduled" | "recent"
  sessionIds: readonly string[]
}) {
  const scope = requireScope(input.scope)
  const project = requireProject(input.projectId)
  if (input.section !== "pinned" && input.section !== "scheduled" && input.section !== "recent") {
    throw new SidebarError("INVALID_BODY", "Invalid session section")
  }
  if (new Set(input.sessionIds).size !== input.sessionIds.length) {
    throw new SidebarError("INVALID_BODY", "Session order must not contain duplicates")
  }
  const rows = input.sessionIds.length
    ? (Database.use((db) =>
        db
          .select(sessionSelect())
          .from(SessionTable)
          .leftJoin(SessionGroupMappingTable, eq(SessionGroupMappingTable.session_id, SessionTable.id))
          .where(inArray(SessionTable.id, input.sessionIds.map((id) => SessionID.make(id))))
          .all(),
      ) as SessionRow[])
    : []
  if (rows.length !== input.sessionIds.length) {
    throw new SidebarError("SESSION_TARGET_MISMATCH", "Session order contains an unknown session")
  }
  for (const row of rows) {
    if (row.parent_id) throw new SidebarError("SESSION_NOT_ROOT", "Only root sessions can be sorted")
    if (row.scope !== scope) throw new SidebarError("SESSION_SCOPE_MISMATCH", "Session belongs to another scope")
    if (row.project_id !== project.id) throw new SidebarError("SESSION_TARGET_MISMATCH", "Session belongs to another project")
    if (row.time_archived) throw new SidebarError("SESSION_TARGET_MISMATCH", "Archived sessions cannot be sorted")
    if (row.group_id) throw new SidebarError("SESSION_TARGET_MISMATCH", "Grouped sessions must be sorted inside their group")
    const section = row.pinned ? "pinned" : row.scheduled ? "scheduled" : "recent"
    if (section !== input.section) {
      throw new SidebarError("SESSION_TARGET_MISMATCH", "Session belongs to another section")
    }
  }
  Database.transaction((db) => {
    for (const [index, id] of input.sessionIds.entries()) {
      db.update(SessionTable)
        .set({ sort_order: index })
        .where(eq(SessionTable.id, SessionID.make(id)))
        .run()
    }
  })
  if (input.sessionIds[0]) emitSession(project.id, scope, input.sessionIds[0], "reordered")
  return input.sessionIds
}

export function search(input: {
  scope?: string
  q?: string
  type: "project" | "group" | "session"
  includeArchived?: boolean
  cursor?: string
  limit?: number
}) {
  if (input.type !== "project" && input.type !== "group" && input.type !== "session") {
    throw new SidebarError("SEARCH_TYPE_INVALID", "Invalid search type")
  }
  const query = input.q?.trim() ?? ""
  const limit = readLimit(input.limit)
  const offset = decodeCursor(input.cursor)
  if (!query) return { items: [], nextCursor: undefined }
  const db = Database.Client()
  const contains = (column: AnyColumn, value: string) =>
    sql`instr(lower(coalesce(${column}, '')), lower(${value})) > 0`

  if (input.type === "project") {
    optionalScope(input.scope)
    const conditions = [
      isNull(SidebarProjectTable.hidden_at),
      sql`(${contains(SidebarProjectTable.display_name, query)} OR ${contains(SidebarProjectPathTable.path, query)} OR ${contains(ProjectTable.name, query)})`,
    ]
    const total = Number(
      db
        .select({ count: sql<number>`count(*)` })
        .from(SidebarProjectTable)
        .leftJoin(
          SidebarProjectPathTable,
          and(
            eq(SidebarProjectPathTable.sidebar_project_id, SidebarProjectTable.id),
            eq(SidebarProjectPathTable.is_primary, 1),
          ),
        )
        .leftJoin(ProjectTable, eq(ProjectTable.id, SidebarProjectTable.base_project_id))
        .where(and(...conditions))
        .get()?.count ?? 0,
    )
    const rows = db
      .select({ project: SidebarProjectTable, path: SidebarProjectPathTable, baseProject: ProjectTable })
      .from(SidebarProjectTable)
      .leftJoin(
        SidebarProjectPathTable,
        and(
          eq(SidebarProjectPathTable.sidebar_project_id, SidebarProjectTable.id),
          eq(SidebarProjectPathTable.is_primary, 1),
        ),
      )
      .leftJoin(ProjectTable, eq(ProjectTable.id, SidebarProjectTable.base_project_id))
      .where(and(...conditions))
      .orderBy(
        desc(SidebarProjectTable.pinned),
        asc(SidebarProjectTable.position),
        asc(SidebarProjectTable.id),
      )
      .limit(limit)
      .offset(offset)
      .all()
    return {
      items: rows.map((row) => ({
        type: "project" as const,
        id: row.project.id,
        title:
          row.project.display_name ||
          row.baseProject?.name ||
          projectName({ path: row.path?.path ?? "" }),
        projectId: row.project.id,
        projectName:
          row.project.display_name ||
          row.baseProject?.name ||
          projectName({ path: row.path?.path ?? "" }),
        path: row.path?.path,
      })),
      nextCursor: offset + limit < total ? page(rows, total, offset, limit).nextCursor : undefined,
    }
  }

  const scope = requireScope(input.scope)
  if (input.type === "group") {
    const conditions = [
      eq(SessionGroupTable.namespace, scope as "make" | "insight" | "studio"),
      isNull(SidebarProjectTable.hidden_at),
      contains(SessionGroupTable.name, query),
    ]
    const total = Number(
      db
        .select({ count: sql<number>`count(*)` })
        .from(SessionGroupTable)
        .innerJoin(SidebarProjectTable, eq(SidebarProjectTable.id, SessionGroupTable.sidebar_project_id))
        .leftJoin(
          SidebarProjectPathTable,
          and(
            eq(SidebarProjectPathTable.sidebar_project_id, SidebarProjectTable.id),
            eq(SidebarProjectPathTable.is_primary, 1),
          ),
        )
        .where(and(...conditions))
        .get()?.count ?? 0,
    )
    const rows = db
      .select({ group: SessionGroupTable, project: SidebarProjectTable, path: SidebarProjectPathTable })
      .from(SessionGroupTable)
      .innerJoin(SidebarProjectTable, eq(SidebarProjectTable.id, SessionGroupTable.sidebar_project_id))
      .leftJoin(
        SidebarProjectPathTable,
        and(
          eq(SidebarProjectPathTable.sidebar_project_id, SidebarProjectTable.id),
          eq(SidebarProjectPathTable.is_primary, 1),
        ),
      )
      .where(and(...conditions))
      .orderBy(asc(SessionGroupTable.position), asc(SessionGroupTable.time_created), asc(SessionGroupTable.id))
      .limit(limit)
      .offset(offset)
      .all()
    return {
      items: rows.map((row) => ({
        type: "group" as const,
        id: row.group.id,
        title: row.group.name,
        projectId: row.project.id,
        projectName: row.project.display_name || projectName({ path: row.path?.path ?? "" }),
        groupId: row.group.id,
        scope,
        path: row.path?.path,
      })),
      nextCursor: offset + limit < total ? page(rows, total, offset, limit).nextCursor : undefined,
    }
  }

  const conditions = [
    eq(SessionTable.scope, scope),
    isNull(SidebarProjectTable.hidden_at),
    isNull(SessionTable.parent_id),
    ...(input.includeArchived ? [] : [isNull(SessionTable.time_archived)]),
    contains(SessionTable.title, query),
  ]
  const total = Number(
    db
      .select({ count: sql<number>`count(*)` })
      .from(SessionTable)
      .innerJoin(SidebarProjectTable, eq(SidebarProjectTable.id, SessionTable.sidebar_project_id))
      .where(and(...conditions))
      .get()?.count ?? 0,
  )
  const rows = db
    .select({
      session: SessionTable,
      project: SidebarProjectTable,
      path: SidebarProjectPathTable,
      group: SessionGroupMappingTable,
    })
    .from(SessionTable)
    .innerJoin(SidebarProjectTable, eq(SidebarProjectTable.id, SessionTable.sidebar_project_id))
    .leftJoin(
      SidebarProjectPathTable,
      and(
        eq(SidebarProjectPathTable.sidebar_project_id, SidebarProjectTable.id),
        eq(SidebarProjectPathTable.is_primary, 1),
      ),
    )
    .leftJoin(SessionGroupMappingTable, eq(SessionGroupMappingTable.session_id, SessionTable.id))
    .where(and(...conditions))
    .orderBy(desc(SessionTable.time_updated), desc(SessionTable.id))
    .limit(limit)
    .offset(offset)
    .all()
  return {
    items: rows.map((row) => ({
      type: "session" as const,
      id: row.session.id,
      title: row.session.title,
      projectId: row.project.id,
      projectName: row.project.display_name || projectName({ path: row.path?.path ?? "" }),
      groupId: row.group?.group_id,
      scope,
      path: row.path?.path,
    })),
    nextCursor: offset + limit < total ? page(rows, total, offset, limit).nextCursor : undefined,
  }
}

export async function activity(input: { scope?: string }) {
  const scope = requireScope(input.scope)
  const statuses = await AppRuntime.runPromise(SessionStatus.Service.use((service) => service.listAll()))
  const pending = new Map<
    SessionID,
    { kinds: Set<"permission" | "question">; requestIDs: string[] }
  >()
  for (const ask of permissionPending()) {
    const entry = pending.get(ask.info.sessionID) ?? { kinds: new Set(), requestIDs: [] }
    entry.kinds.add("permission")
    entry.requestIDs.push(String(ask.info.id))
    pending.set(ask.info.sessionID, entry)
  }
  for (const ask of questionPending()) {
    const entry = pending.get(ask.info.sessionID) ?? { kinds: new Set(), requestIDs: [] }
    entry.kinds.add("question")
    entry.requestIDs.push(String(ask.info.id))
    pending.set(ask.info.sessionID, entry)
  }
  const ids = [...new Set<SessionID>([...statuses.keys(), ...pending.keys()])]
  if (ids.length === 0) return { items: [], projects: [] }
  const rows = Database.use((db) =>
    db
      .select({
        id: SessionTable.id,
        project_id: SessionTable.sidebar_project_id,
        scope: SessionTable.scope,
        title: SessionTable.title,
        directory: SessionTable.directory,
      })
      .from(SessionTable)
      .where(inArray(SessionTable.id, ids))
      .all(),
  )
  const linked = new Map<
    SessionID,
    { projectId: string; scope: SidebarScope; title: string; directory: string }
  >(
    rows
      .filter((row) => row.project_id && row.scope === scope)
      .map((row) => [
        row.id,
        { projectId: row.project_id!, scope: row.scope, title: row.title ?? "", directory: row.directory ?? "" },
      ]),
  )
  const groupRows = linked.size
    ? Database.use((db) =>
        db
          .select({ sessionID: SessionGroupMappingTable.session_id, groupID: SessionGroupMappingTable.group_id })
          .from(SessionGroupMappingTable)
          .where(inArray(SessionGroupMappingTable.session_id, [...linked.keys()]))
          .all(),
      )
    : []
  const groups = new Map<SessionID, string>(groupRows.map((row) => [row.sessionID, row.groupID]))
  const running = new Map<SessionID, boolean>()
  for (const sessionID of statuses.keys()) {
    if (linked.has(sessionID)) running.set(sessionID, true)
  }
  const items = new Map<
    SessionID,
    {
      sessionId: string
      projectId: string
      groupId?: string
      scope: SidebarScope
      title: string
      directory: string
      state: "pending" | "running"
      kind?: "permission" | "question" | "status"
      requestIDs: string[]
    }
  >()
  for (const [sessionID, entry] of pending) {
    const target = linked.get(sessionID)
    if (!target) continue
    items.set(sessionID, {
      sessionId: sessionID,
      projectId: target.projectId,
      groupId: groups.get(sessionID),
      scope: target.scope,
      title: target.title,
      directory: target.directory,
      state: "pending",
      kind: entry.kinds.has("permission") ? "permission" : "question",
      requestIDs: entry.requestIDs,
    })
  }
  for (const sessionID of running.keys()) {
    if (items.has(sessionID)) continue
    const target = linked.get(sessionID)
    if (!target) continue
    items.set(sessionID, {
      sessionId: sessionID,
      projectId: target.projectId,
      groupId: groups.get(sessionID),
      scope: target.scope,
      title: target.title,
      directory: target.directory,
      state: "running",
      kind: "status",
      requestIDs: [],
    })
  }
  const projectCounts = new Map<string, { running: number; pending: number }>()
  for (const sessionID of running.keys()) {
    const target = linked.get(sessionID)
    if (!target) continue
    const counts = projectCounts.get(target.projectId) ?? { running: 0, pending: 0 }
    counts.running++
    projectCounts.set(target.projectId, counts)
  }
  for (const [sessionID, entry] of pending) {
    const target = linked.get(sessionID)
    if (!target) continue
    const counts = projectCounts.get(target.projectId) ?? { running: 0, pending: 0 }
    counts.pending += entry.requestIDs.length
    projectCounts.set(target.projectId, counts)
  }
  return {
    items: [...items.values()].toSorted(
      (a, b) =>
        Number(b.state === "pending") - Number(a.state === "pending") ||
        a.projectId.localeCompare(b.projectId) ||
        a.sessionId.localeCompare(b.sessionId),
    ),
    projects: [...projectCounts.entries()].map(([projectId, counts]) => ({ projectId, ...counts })),
  }
}

export async function projectHasActiveTasks(projectId: string) {
  const statuses = await AppRuntime.runPromise(SessionStatus.Service.use((service) => service.listAll()))
  const pending = new Set<SessionID>([
    ...permissionPending().map((ask) => ask.info.sessionID),
    ...questionPending().map((ask) => ask.info.sessionID),
  ])
  const ids = [...new Set<SessionID>([...statuses.keys(), ...pending])]
  if (ids.length === 0) return false
  const rows = Database.use((db) =>
    db
      .select({ id: SessionTable.id })
      .from(SessionTable)
      .where(and(eq(SessionTable.sidebar_project_id, projectId), inArray(SessionTable.id, ids)))
      .limit(1)
      .all(),
  )
  return rows.length > 0
}

export async function projectSummary(input: {
  projectId: string
  scope: string | undefined
  limit?: number
}) {
  const scope = requireScope(input.scope)
  const project = requireProject(input.projectId)
  const firstPage = readLimit(input.limit, 5, 20)
  const groups = projectGroups({ projectId: project.id, scope, limit: firstPage })
  const pinned = projectSessions({ projectId: project.id, scope, section: "pinned", limit: firstPage })
  const scheduled = projectSessions({ projectId: project.id, scope, section: "scheduled", limit: firstPage })
  const recent = projectSessions({ projectId: project.id, scope, section: "recent", limit: firstPage })
  const draftCount = Number(
    Database.Client()
      .select({ count: sql<number>`count(*)` })
      .from(SidebarDraftTable)
      .where(
        and(
          eq(SidebarDraftTable.scope, scope),
          eq(SidebarDraftTable.sidebar_project_id, project.id),
          isNull(SidebarDraftTable.session_id),
          eq(SidebarDraftTable.non_empty, 1),
        ),
      )
      .get()?.count ?? 0,
  )
  const projectActivity = (await activity({ scope })).projects.find((item) => item.projectId === project.id)
  return {
    project,
    groups,
    groupCount: groups.total,
    draftCount,
    pinned,
    scheduled,
    recent,
    activity: projectActivity ? { running: projectActivity.running, pending: projectActivity.pending } : { running: 0, pending: 0 },
  }
}

export function conflicts() {
  return SidebarProjectIndex.findPathConflicts()
}

export function removedProjects() {
  return SidebarProjectIndex.list({ includeHidden: true }).filter((project) => project.hiddenAt !== undefined)
}

export * as SidebarQuery from "./query"
