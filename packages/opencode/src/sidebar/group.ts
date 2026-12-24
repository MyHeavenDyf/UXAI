import { randomUUID } from "node:crypto"
import { and, eq, inArray, isNull, sql } from "drizzle-orm"
import { GlobalBus } from "@/bus/global"
import { Database, type TxOrDb } from "@/storage/db"
import { SessionID } from "@/session/schema"
import { SessionGroupMappingTable, SessionGroupTable } from "@/session/session-group.sql"
import { SessionTable } from "@/session/session.sql"
import { SidebarDraftTable } from "./draft.sql"
import { SidebarError } from "./error"
import { SidebarEvent } from "./events"
import { SidebarProjectIndex } from "./project"

type GroupScope = "make" | "insight" | "studio"

export type SidebarGroupInfo = {
  id: string
  projectId: string
  scope: GroupScope
  name: string
  position: number
  sessionCount: number
  draftCount: number
  timeCreated: number
  timeUpdated: number
}

function scopeOf(scope: string): GroupScope {
  if (scope !== "make" && scope !== "insight" && scope !== "studio") {
    throw new SidebarError("GROUP_SCOPE_MISMATCH", "Group belongs to another scope")
  }
  return scope
}

function projectOf(projectId: string) {
  const project = SidebarProjectIndex.get(projectId)
  if (!project) throw new SidebarError("PROJECT_NOT_FOUND", "Sidebar project not found")
  if (project.hiddenAt !== undefined) throw new SidebarError("PROJECT_REMOVED", "Sidebar project was removed")
  return project
}

function cleanName(name: string) {
  const value = name.trim()
  if (!value) throw new SidebarError("INVALID_BODY", "Group name cannot be empty")
  return value
}

function duplicate(db: TxOrDb, projectId: string, scope: GroupScope, name: string, except?: string) {
  const rows = db
    .select({ id: SessionGroupTable.id })
    .from(SessionGroupTable)
    .where(
      and(
        eq(SessionGroupTable.sidebar_project_id, projectId),
        eq(SessionGroupTable.namespace, scope),
        sql`lower(${SessionGroupTable.name}) = lower(${name})`,
      ),
    )
    .all()
  return rows.some((row) => row.id !== except)
}

function requireGroup(id: string, projectId: string, scopeValue: string) {
  const scope = scopeOf(scopeValue)
  const group = Database.use((db) => db.select().from(SessionGroupTable).where(eq(SessionGroupTable.id, id)).get())
  if (!group) throw new SidebarError("GROUP_NOT_FOUND", "Sidebar group not found")
  if (group.namespace !== scope || group.sidebar_project_id !== projectId) {
    throw new SidebarError("GROUP_SCOPE_MISMATCH", "Group belongs to another project or scope")
  }
  return { group, scope }
}

function readGroup(id: string) {
  return Database.use((db) => {
    const group = db.select().from(SessionGroupTable).where(eq(SessionGroupTable.id, id)).get()
    if (!group || !group.sidebar_project_id) return undefined
    if (group.namespace !== "make" && group.namespace !== "insight" && group.namespace !== "studio") return undefined
    const sessionCount = Number(
      db
        .select({ count: sql<number>`count(*)` })
        .from(SessionTable)
        .innerJoin(SessionGroupMappingTable, eq(SessionGroupMappingTable.session_id, SessionTable.id))
        .where(
          and(
            eq(SessionTable.scope, group.namespace),
            eq(SessionTable.sidebar_project_id, group.sidebar_project_id),
            eq(SessionGroupMappingTable.group_id, group.id),
            isNull(SessionTable.parent_id),
          ),
        )
        .get()?.count ?? 0,
    )
    return {
      id: group.id,
      projectId: group.sidebar_project_id,
      scope: group.namespace,
      name: group.name,
      position: group.position,
      sessionCount,
      draftCount: Number(
        db
          .select({ count: sql<number>`count(*)` })
          .from(SidebarDraftTable)
          .where(
            and(
              eq(SidebarDraftTable.group_id, group.id),
              eq(SidebarDraftTable.scope, group.namespace),
              sql`${SidebarDraftTable.session_id} IS NULL`,
              eq(SidebarDraftTable.non_empty, 1),
            ),
          )
          .get()?.count ?? 0,
      ),
      timeCreated: group.time_created,
      timeUpdated: group.time_updated,
    } satisfies SidebarGroupInfo
  })
}

function emitGroup(projectId: string, scope: GroupScope, groupId: string, action: string) {
  GlobalBus.emit("event", {
    directory: "global",
    project: projectId,
    payload: {
      type: SidebarEvent.Event.GroupChanged.type,
      properties: { projectId, scope, groupId, action },
    },
  })
}

function emitMapping(projectId: string, scope: GroupScope, sessionId: string, groupId: string | undefined, action: string) {
  GlobalBus.emit("event", {
    directory: "global",
    project: projectId,
    payload: {
      type: SidebarEvent.Event.MappingChanged.type,
      properties: { projectId, scope, sessionId, groupId, action },
    },
  })
}

export function create(input: { projectId: string; scope: string; name: string }) {
  const scope = scopeOf(input.scope)
  const project = projectOf(input.projectId)
  const name = cleanName(input.name)
  const id = randomUUID()
  Database.transaction((db) => {
    if (duplicate(db, project.id, scope, name)) {
      throw new SidebarError("GROUP_NAME_CONFLICT", "A group with this name already exists in the scope")
    }
    const max = db
      .select({ value: sql<number | null>`max(${SessionGroupTable.position})` })
      .from(SessionGroupTable)
      .where(
        and(eq(SessionGroupTable.sidebar_project_id, project.id), eq(SessionGroupTable.namespace, scope)),
      )
      .get()
    const now = Date.now()
    db.insert(SessionGroupTable)
      .values({
        id,
        project_id: project.baseProjectId,
        directory: project.path,
        namespace: scope,
        sidebar_project_id: project.id,
        name,
        position: (max?.value ?? -1) + 1,
        time_created: now,
        time_updated: now,
      })
      .run()
  })
  emitGroup(project.id, scope, id, "created")
  return readGroup(id)!
}

export function rename(input: { id: string; projectId: string; scope: string; name: string }) {
  const { scope, group } = requireGroup(input.id, input.projectId, input.scope)
  const name = cleanName(input.name)
  Database.transaction((db) => {
    if (duplicate(db, input.projectId, scope, name, group.id)) {
      throw new SidebarError("GROUP_NAME_CONFLICT", "A group with this name already exists in the scope")
    }
    db.update(SessionGroupTable)
      .set({ name, time_updated: Date.now() })
      .where(eq(SessionGroupTable.id, group.id))
      .run()
  })
  emitGroup(input.projectId, scope, group.id, "renamed")
  return readGroup(group.id)!
}

export function reorder(input: { projectId: string; scope: string; ids: readonly string[] }) {
  const scope = scopeOf(input.scope)
  const project = projectOf(input.projectId)
  Database.transaction((db) => {
    const rows = db
      .select({ id: SessionGroupTable.id })
      .from(SessionGroupTable)
      .where(
        and(eq(SessionGroupTable.sidebar_project_id, project.id), eq(SessionGroupTable.namespace, scope)),
      )
      .all()
    const expected = new Set(rows.map((row) => row.id))
    if (input.ids.length !== expected.size || new Set(input.ids).size !== input.ids.length || input.ids.some((id) => !expected.has(id))) {
      throw new SidebarError("GROUP_SCOPE_MISMATCH", "Group order must contain exactly the project scope")
    }
    for (const [position, id] of input.ids.entries()) {
      db.update(SessionGroupTable)
        .set({ position, time_updated: Date.now() })
        .where(eq(SessionGroupTable.id, id))
        .run()
    }
  })
  emitGroup(project.id, scope, input.ids[0] ?? "", "reordered")
  return input.ids
}

export function dissolve(input: { id: string; projectId: string; scope: string }) {
  const { scope, group } = requireGroup(input.id, input.projectId, input.scope)
  const result = Database.transaction((db) => {
    const sessionIds = db
      .select({ id: SessionGroupMappingTable.session_id })
      .from(SessionGroupMappingTable)
      .where(eq(SessionGroupMappingTable.group_id, group.id))
      .all()
      .map((row) => row.id)
    const draftIds = db
      .select({ id: SidebarDraftTable.id })
      .from(SidebarDraftTable)
      .where(eq(SidebarDraftTable.group_id, group.id))
      .all()
      .map((row) => row.id)
    db.update(SidebarDraftTable)
      .set({ group_id: null, time_updated: Date.now() })
      .where(eq(SidebarDraftTable.group_id, group.id))
      .run()
    db.delete(SessionGroupMappingTable).where(eq(SessionGroupMappingTable.group_id, group.id)).run()
    db.delete(SessionGroupTable).where(eq(SessionGroupTable.id, group.id)).run()
    return { sessionIds, draftIds }
  })
  emitGroup(input.projectId, scope, group.id, "dissolved")
  for (const sessionId of result.sessionIds) {
    emitMapping(input.projectId, scope, sessionId, undefined, "dissolved")
  }
  return { groupId: group.id, ...result }
}

export function mapSession(input: { sessionId: string; scope: string; projectId: string; groupId: string | null }) {
  const scope = scopeOf(input.scope)
  const project = projectOf(input.projectId)
  const sessionId = SessionID.make(input.sessionId)
  const session = Database.use((db) => db.select().from(SessionTable).where(eq(SessionTable.id, sessionId)).get())
  if (!session) throw new SidebarError("SESSION_TARGET_MISMATCH", "Session does not exist")
  if (session.parent_id) throw new SidebarError("SESSION_NOT_ROOT", "Only root sessions can be moved to a group")
  if (session.scope !== scope) throw new SidebarError("SESSION_SCOPE_MISMATCH", "Session belongs to another scope")
  if (session.sidebar_project_id !== project.id) {
    throw new SidebarError("SESSION_TARGET_MISMATCH", "Session belongs to another project")
  }
  if (session.time_archived) throw new SidebarError("SESSION_TARGET_MISMATCH", "Archived sessions cannot be moved")
  let targetGroupId: string | null = null
  if (input.groupId) {
    const group = requireGroup(input.groupId, project.id, scope).group
    targetGroupId = group.id
  }
  Database.transaction((db) => {
    const existing = db.select().from(SessionGroupMappingTable).where(eq(SessionGroupMappingTable.session_id, sessionId)).get()
    if (!targetGroupId) {
      db.delete(SessionGroupMappingTable).where(eq(SessionGroupMappingTable.session_id, sessionId)).run()
      return
    }
    if (existing?.group_id === targetGroupId) return
    const max = db
      .select({ value: sql<number | null>`max(${SessionGroupMappingTable.position})` })
      .from(SessionGroupMappingTable)
      .where(eq(SessionGroupMappingTable.group_id, targetGroupId))
      .get()
    const now = Date.now()
    db.insert(SessionGroupMappingTable)
      .values({
        session_id: sessionId,
        group_id: targetGroupId,
        position: (max?.value ?? -1) + 1,
        time_created: now,
        time_updated: now,
      })
      .onConflictDoUpdate({
        target: SessionGroupMappingTable.session_id,
        set: {
          group_id: targetGroupId,
          position: (max?.value ?? -1) + 1,
          time_updated: now,
        },
      })
      .run()
  })
  emitMapping(project.id, scope, sessionId, targetGroupId ?? undefined, targetGroupId ? "mapped" : "unmapped")
  return { sessionId, groupId: targetGroupId }
}

export function reorderSessions(input: { groupId: string; projectId: string; scope: string; sessionIds: readonly string[] }) {
  const { scope, group } = requireGroup(input.groupId, input.projectId, input.scope)
  const ids = input.sessionIds.map((id) => SessionID.make(id))
  const mappings = Database.use((db) =>
    db
      .select({ sessionId: SessionGroupMappingTable.session_id, groupId: SessionGroupMappingTable.group_id })
      .from(SessionGroupMappingTable)
      .where(inArray(SessionGroupMappingTable.session_id, ids))
      .all(),
  )
  const byID = new Map(mappings.map((row) => [row.sessionId, row.groupId]))
  if (ids.some((id) => byID.get(id) !== group.id)) {
    throw new SidebarError("SESSION_TARGET_MISMATCH", "Every session must belong to the target group")
  }
  const sessions = Database.use((db) =>
    db
      .select({
        id: SessionTable.id,
        parent_id: SessionTable.parent_id,
        scope: SessionTable.scope,
        sidebar_project_id: SessionTable.sidebar_project_id,
        time_archived: SessionTable.time_archived,
      })
      .from(SessionTable)
      .where(inArray(SessionTable.id, ids))
      .all(),
  )
  const sessionByID = new Map(sessions.map((session) => [session.id, session]))
  for (const id of ids) {
    const session = sessionByID.get(id)
    if (!session) throw new SidebarError("SESSION_TARGET_MISMATCH", "Session does not exist")
    if (session.parent_id) throw new SidebarError("SESSION_NOT_ROOT", "Only root sessions can be ordered")
    if (session.scope !== scope || session.sidebar_project_id !== input.projectId) {
      throw new SidebarError("SESSION_SCOPE_MISMATCH", "Session belongs to another scope or project")
    }
    if (session.time_archived) throw new SidebarError("SESSION_TARGET_MISMATCH", "Archived sessions cannot be reordered")
  }
  Database.transaction((db) => {
    for (const [position, sessionId] of ids.entries()) {
      db.update(SessionGroupMappingTable)
        .set({ position, time_updated: Date.now() })
        .where(
          and(
            eq(SessionGroupMappingTable.session_id, sessionId),
            eq(SessionGroupMappingTable.group_id, group.id),
          ),
        )
        .run()
    }
  })
  for (const sessionId of ids) emitMapping(input.projectId, scope, sessionId, group.id, "reordered")
  return ids
}

export * as SidebarGroup from "./group"
