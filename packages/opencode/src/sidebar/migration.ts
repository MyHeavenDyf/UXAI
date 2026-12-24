import { randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { eq, inArray, sql } from "drizzle-orm"
import { Global } from "@opencode-ai/core/global"
import type { TxOrDb } from "@/storage/db"
import { Database } from "@/storage/db"
import { ProjectID } from "@/project/schema"
import { ProjectTable } from "@/project/project.sql"
import { SessionTable } from "@/session/session.sql"
import type { SessionID } from "@/session/schema"
import { SessionGroupMappingTable, SessionGroupTable } from "@/session/session-group.sql"
import { SidebarDraftTable } from "./draft.sql"
import { normalizeSidebarPath } from "./path"
import { SidebarProjectPathTable, SidebarProjectTable } from "./project.sql"
import { scopeForRootAgent, type SidebarScope } from "./scope"
import { SidebarMigrationTable } from "./submission.sql"

export const DEFAULT_WORKSPACE_ID = "default"
export const DEFAULT_WORKSPACE_DIRECTORY = "sidebar-default-workspace"

const scopeBackfillName = "scope_backfill_v1"
const projectSeedName = "project_seed_v1"
const linkBackfillName = "link_backfill_v1"
const chunkSize = 400

type Db = TxOrDb

type Conflict = {
  kind: string
  sessionID?: string
  groupID?: string
  pathKey?: string
  projectIDs?: string[]
  detail?: string
}

type ScopeStats = {
  roots: number
  children: number
  inherited: number
  legacy: number
  conflicts: Conflict[]
  missingParents: string[]
}

type ProjectSeedStats = {
  candidates: number
  created: number
  reused: number
  conflicts: Conflict[]
}

type LinkStats = {
  sessionsLinked: number
  childrenLinked: number
  groupsLinked: number
  conflicts: Conflict[]
}

type StepResult<T> = { skipped: true; stats: T | undefined } | { skipped: false; stats: T }

export type MigrationResult = {
  defaultWorkspacePath: string
  scope: StepResult<ScopeStats>
  projects: StepResult<ProjectSeedStats>
  links: StepResult<LinkStats>
}

export async function ensureDefaultWorkspace(dataDir = Global.Path.data) {
  const directory = path.join(dataDir, DEFAULT_WORKSPACE_DIRECTORY)
  await fs.mkdir(directory, { recursive: true })
  return directory
}

function chunks<T>(items: T[]) {
  return Array.from({ length: Math.ceil(items.length / chunkSize) }, (_, index) =>
    items.slice(index * chunkSize, (index + 1) * chunkSize),
  )
}

function parseStats<T>(value: string | null): T | undefined {
  if (!value) return undefined
  try {
    return JSON.parse(value) as T
  } catch {
    return undefined
  }
}

function marker(db: Db, name: string) {
  return db.select().from(SidebarMigrationTable).where(eq(SidebarMigrationTable.name, name)).get()
}

function mark(db: Db, name: string, state: "running" | "done" | "failed", value?: unknown, startedAt?: number) {
  const now = Date.now()
  const stats = value === undefined ? undefined : JSON.stringify(value)
  db.insert(SidebarMigrationTable)
    .values({
      name,
      state,
      stats_json: stats,
      started_at: startedAt ?? now,
      completed_at: state === "done" ? now : null,
      updated_at: now,
    })
    .onConflictDoUpdate({
      target: SidebarMigrationTable.name,
      set: {
        state,
        stats_json: stats ?? null,
        completed_at: state === "done" ? now : null,
        updated_at: now,
      },
    })
    .run()
}

function runOnce<T>(db: Db, name: string, run: () => T) {
  const existing = marker(db, name)
  if (existing?.state === "done") {
    return { skipped: true as const, stats: parseStats<T>(existing.stats_json) }
  }
  const startedAt = Date.now()
  mark(db, name, "running", undefined, startedAt)
  try {
    const stats = run()
    mark(db, name, "done", stats, startedAt)
    return { skipped: false as const, stats }
  } catch (error) {
    mark(db, name, "failed", { error: error instanceof Error ? error.message : String(error) }, startedAt)
    throw error
  }
}

function ensureDefaultProject(db: Db, defaultWorkspacePath: string) {
  const pathInfo = normalizeSidebarPath(defaultWorkspacePath)
  const existing = db
    .select()
    .from(SidebarProjectTable)
    .where(eq(SidebarProjectTable.id, DEFAULT_WORKSPACE_ID))
    .get()
  if (!existing) {
    const now = Date.now()
    db.insert(SidebarProjectTable)
      .values({
        id: DEFAULT_WORKSPACE_ID,
        kind: "default",
        base_project_id: ProjectID.global,
        display_name: null,
        pinned: 0,
        position: 0,
        hidden_at: null,
        time_created: now,
        time_updated: now,
      })
      .onConflictDoNothing()
      .run()
  }

  const primary = db
    .select()
    .from(SidebarProjectPathTable)
    .where(
      eq(SidebarProjectPathTable.sidebar_project_id, DEFAULT_WORKSPACE_ID),
    )
    .all()
    .find((row) => row.is_primary === 1)
  if (primary) return
  db.insert(SidebarProjectPathTable)
    .values({
      sidebar_project_id: DEFAULT_WORKSPACE_ID,
      path: defaultWorkspacePath,
      path_key: pathInfo.pathKey,
      is_primary: 1,
      time_created: Date.now(),
    })
    .onConflictDoNothing()
    .run()
}

function backfillScopes(db: Db): ScopeStats {
  const sessions = db
    .select({
      id: SessionTable.id,
      parent_id: SessionTable.parent_id,
      agent: SessionTable.agent,
      directory: SessionTable.directory,
    })
    .from(SessionTable)
    .all()
  const groups = db
    .select({ id: SessionGroupTable.id, namespace: SessionGroupTable.namespace })
    .from(SessionGroupTable)
    .all()
  const mappings = db
    .select({ session_id: SessionGroupMappingTable.session_id, group_id: SessionGroupMappingTable.group_id })
    .from(SessionGroupMappingTable)
    .all()

  const groupByID = new Map(groups.map((group) => [group.id, group]))
  const mappingBySession = new Map(mappings.map((mapping) => [mapping.session_id, mapping]))
  const sessionByID = new Map(sessions.map((session) => [session.id, session]))
  const memo = new Map<SessionID, SidebarScope>()
  const stats: ScopeStats = {
    roots: 0,
    children: 0,
    inherited: 0,
    legacy: 0,
    conflicts: [],
    missingParents: [],
  }

  const resolve = (sessionID: SessionID, trail = new Set<SessionID>()): SidebarScope => {
    const cached = memo.get(sessionID)
    if (cached) return cached
    // Corrupt parent cycles must not hang startup migration.
    if (trail.has(sessionID)) {
      memo.set(sessionID, "legacy")
      stats.conflicts.push({ kind: "parent_cycle", sessionID })
      return "legacy"
    }
    trail.add(sessionID)
    const session = sessionByID.get(sessionID)
    if (!session) {
      memo.set(sessionID, "legacy")
      return "legacy"
    }

    if (session.parent_id && sessionByID.has(session.parent_id)) {
      const scope = resolve(session.parent_id, trail)
      memo.set(sessionID, scope)
      stats.children++
      stats.inherited++
      const mapping = mappingBySession.get(sessionID)
      if (mapping) {
        stats.conflicts.push({
          kind: "child_group_mapping_ignored",
          sessionID,
          groupID: mapping.group_id,
          detail: "child sessions inherit their root scope",
        })
      }
      return scope
    }

    if (session.parent_id) {
      stats.missingParents.push(session.id)
      stats.children++
      stats.conflicts.push({ kind: "missing_parent", sessionID: session.id, detail: session.parent_id })
    } else {
      stats.roots++
    }

    const mapping = mappingBySession.get(session.id)
    const group = mapping ? groupByID.get(mapping.group_id) : undefined
    const groupScope =
      group && (group.namespace === "make" || group.namespace === "insight" || group.namespace === "studio")
        ? group.namespace
        : undefined
    const agentScope = scopeForRootAgent(session.agent)
    if (group && !groupScope) {
      stats.conflicts.push({
        kind: "unknown_group_namespace",
        sessionID: session.id,
        groupID: group.id,
      })
    }
    if (groupScope && agentScope && groupScope !== agentScope) {
      stats.conflicts.push({
        kind: "group_agent_conflict",
        sessionID: session.id,
        groupID: group?.id,
        detail: `${groupScope} != ${agentScope}`,
      })
    }
    const scope = groupScope ?? agentScope ?? (session.agent ? "legacy" : "general")
    if (scope === "legacy") stats.legacy++
    memo.set(sessionID, scope)
    return scope
  }

  const byScope = new Map<SidebarScope, SessionID[]>()
  for (const session of sessions) {
    const scope = resolve(session.id)
    const ids = byScope.get(scope) ?? []
    ids.push(session.id)
    byScope.set(scope, ids)
  }
  for (const [scope, ids] of byScope) {
    for (const batch of chunks(ids)) {
      db.update(SessionTable)
        .set({ scope, time_updated: sql`${SessionTable.time_updated}` })
        .where(inArray(SessionTable.id, batch))
        .run()
    }
  }
  return stats
}

type SeedCandidate = {
  path: string
  baseProjectId: ProjectID
  displayName?: string
  timeCreated: number
  timeUpdated: number
  source: "project" | "sandbox" | "session" | "group"
}

function seedProjects(db: Db): ProjectSeedStats {
  const stats: ProjectSeedStats = { candidates: 0, created: 0, reused: 0, conflicts: [] }
  const candidates = new Map<string, SeedCandidate>()
  const add = (candidate: SeedCandidate) => {
    const normalized = normalizeSidebarPath(candidate.path)
    if (!normalized.pathKey) return
    if (candidates.has(normalized.pathKey)) return
    candidates.set(normalized.pathKey, candidate)
  }

  const projects = db.select().from(ProjectTable).all()
  for (const project of projects) {
    if (project.worktree && project.worktree !== "/") {
      add({
        path: project.worktree,
        baseProjectId: project.id,
        displayName: project.name ?? undefined,
        timeCreated: project.time_created,
        timeUpdated: project.time_updated,
        source: "project",
      })
    }
    for (const sandbox of project.sandboxes ?? []) {
      if (sandbox === "/") continue
      add({
        path: sandbox,
        baseProjectId: project.id,
        displayName: project.name ?? undefined,
        timeCreated: project.time_created,
        timeUpdated: project.time_updated,
        source: "sandbox",
      })
    }
  }

  const sessions = db
    .select({
      directory: SessionTable.directory,
      project_id: SessionTable.project_id,
      time_created: SessionTable.time_created,
      time_updated: SessionTable.time_updated,
      scope: SessionTable.scope,
      parent_id: SessionTable.parent_id,
    })
    .from(SessionTable)
    .all()
  for (const session of sessions) {
    if (session.scope !== "make" && session.scope !== "insight") continue
    if (session.parent_id) continue
    add({
      path: session.directory,
      baseProjectId: session.project_id,
      timeCreated: session.time_created,
      timeUpdated: session.time_updated,
      source: "session",
    })
  }

  const groups = db
    .select({ directory: SessionGroupTable.directory, project_id: SessionGroupTable.project_id, namespace: SessionGroupTable.namespace, time_created: SessionGroupTable.time_created })
    .from(SessionGroupTable)
    .all()
  for (const group of groups) {
    if (group.namespace !== "make" && group.namespace !== "insight") continue
    add({
      path: group.directory,
      baseProjectId: group.project_id,
      timeCreated: group.time_created,
      timeUpdated: group.time_created,
      source: "group",
    })
  }

  const existingPaths = db.select().from(SidebarProjectPathTable).all()
  const existingByKey = new Map<string, Set<string>>()
  for (const row of existingPaths) {
    const set = existingByKey.get(row.path_key) ?? new Set<string>()
    set.add(row.sidebar_project_id)
    existingByKey.set(row.path_key, set)
  }

  const activity = new Map<string, number>()
  for (const session of sessions) {
    const key = normalizeSidebarPath(session.directory).pathKey
    activity.set(key, Math.max(activity.get(key) ?? 0, session.time_updated))
  }

  const defaultPrimary = db
    .select()
    .from(SidebarProjectPathTable)
    .where(eq(SidebarProjectPathTable.sidebar_project_id, DEFAULT_WORKSPACE_ID))
    .all()
    .find((row) => row.is_primary === 1)
  const defaultKey = defaultPrimary?.path_key
  const ordered = [...candidates.entries()]
    .filter(([key]) => key !== defaultKey)
    .map(([key, candidate]) => ({
      key,
      candidate,
      updatedAt: Math.max(candidate.timeUpdated, activity.get(key) ?? 0),
    }))
    .sort(
      (a, b) =>
        b.updatedAt - a.updatedAt ||
        a.candidate.timeCreated - b.candidate.timeCreated ||
        a.key.localeCompare(b.key),
    )

  stats.candidates = ordered.length
  for (const [position, item] of ordered.entries()) {
    const existing = existingByKey.get(item.key)
    if (existing && existing.size > 0) {
      if (existing.size > 1) {
        stats.conflicts.push({
          kind: "path_conflict",
          pathKey: item.key,
          projectIDs: [...existing],
        })
      } else {
        stats.reused++
      }
      continue
    }
    const now = Date.now()
    const id = randomUUID()
    db.insert(SidebarProjectTable)
      .values({
        id,
        kind: "linked",
        base_project_id: item.candidate.baseProjectId,
        display_name: item.candidate.displayName ?? path.basename(item.candidate.path) ?? null,
        pinned: 0,
        position,
        hidden_at: null,
        time_created: now,
        time_updated: now,
      })
      .run()
    db.insert(SidebarProjectPathTable)
      .values({
        sidebar_project_id: id,
        path: item.candidate.path,
        path_key: item.key,
        is_primary: 1,
        time_created: now,
      })
      .run()
    existingByKey.set(item.key, new Set([id]))
    stats.created++
  }
  return stats
}

function linkBackfill(db: Db): LinkStats {
  const stats: LinkStats = {
    sessionsLinked: 0,
    childrenLinked: 0,
    groupsLinked: 0,
    conflicts: [],
  }
  const paths = db.select().from(SidebarProjectPathTable).all()
  const projectByKey = new Map<string, Set<string>>()
  for (const row of paths) {
    const set = projectByKey.get(row.path_key) ?? new Set<string>()
    set.add(row.sidebar_project_id)
    projectByKey.set(row.path_key, set)
  }

  const uniqueProject = (value: string, conflict: Omit<Conflict, "kind">) => {
    const key = normalizeSidebarPath(value).pathKey
    const matches = projectByKey.get(key)
    if (!matches || matches.size === 0) return undefined
    if (matches.size > 1) {
      stats.conflicts.push({ kind: "path_conflict", pathKey: key, projectIDs: [...matches], ...conflict })
      return undefined
    }
    return [...matches][0]
  }

  const sessions = db
    .select({
      id: SessionTable.id,
      parent_id: SessionTable.parent_id,
      directory: SessionTable.directory,
      sidebar_project_id: SessionTable.sidebar_project_id,
    })
    .from(SessionTable)
    .all()
  const sessionByID = new Map(sessions.map((session) => [session.id, session]))
  const memo = new Map<SessionID, string | null>()
  const resolve = (sessionID: SessionID, trail = new Set<SessionID>()): string | null => {
    const cached = memo.get(sessionID)
    if (cached !== undefined) return cached
    if (trail.has(sessionID)) return null
    trail.add(sessionID)
    const session = sessionByID.get(sessionID)
    if (!session) return null
    if (session.sidebar_project_id) {
      memo.set(sessionID, session.sidebar_project_id)
      return session.sidebar_project_id
    }
    if (session.parent_id && sessionByID.has(session.parent_id)) {
      const link = resolve(session.parent_id, trail)
      memo.set(sessionID, link)
      return link
    }
    const link = uniqueProject(session.directory, { sessionID: session.id }) ?? null
    memo.set(sessionID, link)
    return link
  }

  const sessionLinks: { id: SessionID; projectID: string | null; child: boolean }[] = []
  for (const session of sessions) {
    if (session.sidebar_project_id) {
      memo.set(session.id, session.sidebar_project_id)
      continue
    }
    const projectID = resolve(session.id)
    if (projectID) {
      sessionLinks.push({ id: session.id, projectID, child: Boolean(session.parent_id) })
    }
  }
  const rootLinks = sessionLinks.filter((item) => !item.child)
  const childLinks = sessionLinks.filter((item) => item.child)
  for (const item of rootLinks) {
    db.update(SessionTable)
      .set({ sidebar_project_id: item.projectID, time_updated: sql`${SessionTable.time_updated}` })
      .where(eq(SessionTable.id, item.id))
      .run()
  }
  for (const item of childLinks) {
    db.update(SessionTable)
      .set({ sidebar_project_id: item.projectID, time_updated: sql`${SessionTable.time_updated}` })
      .where(eq(SessionTable.id, item.id))
      .run()
  }
  stats.sessionsLinked = rootLinks.length
  stats.childrenLinked = childLinks.length

  const groups = db
    .select({ id: SessionGroupTable.id, directory: SessionGroupTable.directory, sidebar_project_id: SessionGroupTable.sidebar_project_id })
    .from(SessionGroupTable)
    .all()
  for (const group of groups) {
    if (group.sidebar_project_id) continue
    const projectID = uniqueProject(group.directory, { groupID: group.id })
    if (!projectID) continue
    db.update(SessionGroupTable)
      .set({ sidebar_project_id: projectID, time_updated: sql`${SessionGroupTable.time_updated}` })
      .where(eq(SessionGroupTable.id, group.id))
      .run()
    stats.groupsLinked++
  }
  return stats
}

export function importLegacyDraft(
  db: Db,
  input: {
    id: string
    scope: SidebarScope
    sidebarProjectId?: string
    groupId?: string
    sessionId?: string
    contentJson: string
    previewText: string
    legacyKey: string
    pendingSubmissionId?: string
    timeCreated?: number
    timeUpdated?: number
    attachmentCount?: number
  },
) {
  const existing = db
    .select()
    .from(SidebarDraftTable)
    .where(eq(SidebarDraftTable.legacy_key, input.legacyKey))
    .get()
  if (existing) return existing
  const now = Date.now()
  const nonEmpty = input.previewText.trim().length > 0 || (input.attachmentCount ?? 0) > 0
  db.insert(SidebarDraftTable)
    .values({
      id: input.id,
      scope: input.scope,
      sidebar_project_id: input.sidebarProjectId ?? null,
      group_id: input.groupId ?? null,
      session_id: input.sessionId ?? null,
      content_json: input.contentJson,
      preview_text: input.previewText,
      content_version: 1,
      revision: 1,
      non_empty: nonEmpty ? 1 : 0,
      legacy_key: input.legacyKey,
      pending_submission_id: input.pendingSubmissionId ?? null,
      time_created: input.timeCreated ?? now,
      time_updated: input.timeUpdated ?? now,
    })
    .onConflictDoNothing()
    .run()
  return db
    .select()
    .from(SidebarDraftTable)
    .where(eq(SidebarDraftTable.legacy_key, input.legacyKey))
    .get()
}

export function applyMigration(
  db: Db,
  options: { defaultWorkspacePath: string },
): MigrationResult {
  ensureDefaultProject(db, options.defaultWorkspacePath)
  return {
    defaultWorkspacePath: options.defaultWorkspacePath,
    scope: runOnce(db, scopeBackfillName, () => backfillScopes(db)),
    projects: runOnce(db, projectSeedName, () => seedProjects(db)),
    links: runOnce(db, linkBackfillName, () => linkBackfill(db)),
  }
}

export async function runMigration(db?: Db) {
  const defaultWorkspacePath = await ensureDefaultWorkspace()
  const execute = (target: Db) => applyMigration(target, { defaultWorkspacePath })
  if (db) return execute(db)
  return Database.transaction(execute)
}

export * as SidebarMigration from "./migration"
