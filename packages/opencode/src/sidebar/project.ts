import { randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import { constants } from "node:fs"
import path from "node:path"
import { and, eq, sql } from "drizzle-orm"
import { Database, type TxOrDb } from "@/storage/db"
import { ProjectID } from "@/project/schema"
import { AppRuntime } from "@/effect/app-runtime"
import { Project } from "@/project/project"
import { GlobalBus } from "@/bus/global"
import { SidebarError } from "./error"
import { SidebarEvent } from "./events"
import { normalizeSidebarPath } from "./path"
import { SidebarProjectPathTable, SidebarProjectTable } from "./project.sql"
import { SidebarMigrationTable } from "./submission.sql"

export type SidebarProjectInfo = {
  id: string
  kind: "default" | "linked"
  baseProjectId: ProjectID
  displayName?: string
  path: string
  pathKey: string
  pinned: boolean
  position: number
  hiddenAt?: number
  timeCreated: number
  timeUpdated: number
}

type ProjectRow = typeof SidebarProjectTable.$inferSelect
type PathRow = typeof SidebarProjectPathTable.$inferSelect

function emitChanged(projectId: string, action: string) {
  GlobalBus.emit("event", {
    directory: "global",
    project: projectId,
    payload: {
      type: SidebarEvent.Event.ProjectChanged.type,
      properties: { projectId, action },
    },
  })
}

function toInfo(project: ProjectRow, primary?: PathRow): SidebarProjectInfo {
  return {
    id: project.id,
    kind: project.kind,
    baseProjectId: project.base_project_id,
    displayName: project.display_name ?? undefined,
    path: primary?.path ?? "",
    pathKey: primary?.path_key ?? "",
    pinned: project.pinned === 1,
    position: project.position,
    hiddenAt: project.hidden_at ?? undefined,
    timeCreated: project.time_created,
    timeUpdated: project.time_updated,
  }
}

function primaryPath(db: TxOrDb, projectID: string) {
  return db
    .select()
    .from(SidebarProjectPathTable)
    .where(and(eq(SidebarProjectPathTable.sidebar_project_id, projectID), eq(SidebarProjectPathTable.is_primary, 1)))
    .get()
}

function readOne(db: TxOrDb, id: string) {
  const project = db.select().from(SidebarProjectTable).where(eq(SidebarProjectTable.id, id)).get()
  if (!project) return undefined
  return toInfo(project, primaryPath(db, project.id))
}

export function get(id: string): SidebarProjectInfo | undefined {
  return Database.use((db) => readOne(db, id))
}

function mustGet(id: string) {
  const project = get(id)
  if (!project) throw new SidebarError("METADATA_SERVER_UNAVAILABLE", "Sidebar project index is missing")
  return project
}

export function list(input?: { includeHidden?: boolean }): SidebarProjectInfo[] {
  return Database.use((db) => {
    const rows = db
      .select({ project: SidebarProjectTable, path: SidebarProjectPathTable })
      .from(SidebarProjectTable)
      .leftJoin(
        SidebarProjectPathTable,
        and(
          eq(SidebarProjectPathTable.sidebar_project_id, SidebarProjectTable.id),
          eq(SidebarProjectPathTable.is_primary, 1),
        ),
      )
      .all()
    return rows
      .filter((row) => input?.includeHidden || row.project.hidden_at === null)
      .map((row) => toInfo(row.project, row.path ?? undefined))
  })
}

function activePaths(db: TxOrDb, pathKey: string) {
  return db
    .select({ project: SidebarProjectTable, path: SidebarProjectPathTable })
    .from(SidebarProjectPathTable)
    .innerJoin(SidebarProjectTable, eq(SidebarProjectPathTable.sidebar_project_id, SidebarProjectTable.id))
    .where(and(eq(SidebarProjectPathTable.path_key, pathKey), eq(SidebarProjectPathTable.is_primary, 1)))
    .all()
}

function duplicateResult(db: TxOrDb, pathKey: string) {
  const matches = activePaths(db, pathKey)
  const active = matches.filter((match) => match.project.hidden_at === null)
  const hidden = matches.filter((match) => match.project.hidden_at !== null)
  if (active.length > 1) {
    throw new SidebarError("PROJECT_PATH_CONFLICT", "Multiple active projects share this canonical path")
  }
  if (active.length === 1) {
    return { status: "existing" as const, project: toInfo(active[0].project, active[0].path) }
  }
  if (hidden.length > 1) {
    throw new SidebarError("PROJECT_PATH_CONFLICT", "Multiple removed projects share this canonical path")
  }
  if (hidden.length === 1) {
    return { status: "hidden" as const, project: toInfo(hidden[0].project, hidden[0].path) }
  }
  return undefined
}

export async function associate(input: { path: string }): Promise<{
  status: "created" | "existing" | "hidden"
  project: SidebarProjectInfo
}> {
  const normalized = normalizeSidebarPath(input.path)
  try {
    const stat = await fs.stat(normalized.path)
    if (!stat.isDirectory()) throw new Error("not a directory")
    await fs.access(normalized.path, constants.R_OK)
  } catch {
    throw new SidebarError("PROJECT_PATH_UNAVAILABLE", "The selected folder is unavailable")
  }

  const before = Database.use((db) => duplicateResult(db, normalized.pathKey))
  if (before) return before

  const base = await AppRuntime.runPromise(
    Project.Service.use((project) => project.fromDirectory(normalized.path, { discover: false })),
  )

  const result = Database.transaction((db) => {
    const raced = duplicateResult(db, normalized.pathKey)
    if (raced) return raced
    const id = randomUUID()
    const now = Date.now()
    const max = db
      .select({ value: sql<number | null>`max(${SidebarProjectTable.position})` })
      .from(SidebarProjectTable)
      .where(and(eq(SidebarProjectTable.kind, "linked"), eq(SidebarProjectTable.pinned, 0)))
      .get()
    db.insert(SidebarProjectTable)
      .values({
        id,
        kind: "linked",
        base_project_id: base.project.id,
        display_name: path.basename(normalized.path) || null,
        pinned: 0,
        position: (max?.value ?? -1) + 1,
        hidden_at: null,
        time_created: now,
        time_updated: now,
      })
      .run()
    db.insert(SidebarProjectPathTable)
      .values({
        sidebar_project_id: id,
        path: input.path,
        path_key: normalized.pathKey,
        is_primary: 1,
        time_created: now,
      })
      .run()
    const project = readOne(db, id)
    if (!project) throw new SidebarError("METADATA_SERVER_UNAVAILABLE", "Project index write failed")
    return { status: "created" as const, project }
  })
  if (result.status === "created") emitChanged(result.project.id, "created")
  return result
}

function zoneProjects(db: TxOrDb, pinned: boolean) {
  return db
    .select()
    .from(SidebarProjectTable)
    .where(and(eq(SidebarProjectTable.kind, "linked"), eq(SidebarProjectTable.pinned, pinned ? 1 : 0)))
    .all()
    .sort((a, b) => a.position - b.position || a.time_created - b.time_created || a.id.localeCompare(b.id))
}

function writeOrder(db: TxOrDb, rows: ProjectRow[], pinned: boolean) {
  for (const [position, row] of rows.entries()) {
    if (row.position === position && row.pinned === (pinned ? 1 : 0)) continue
    db.update(SidebarProjectTable)
      .set({ pinned: pinned ? 1 : 0, position, time_updated: Date.now() })
      .where(eq(SidebarProjectTable.id, row.id))
      .run()
  }
}

export function setPinned(id: string, pinned: boolean) {
  const result = Database.transaction((db) => {
    const project = db.select().from(SidebarProjectTable).where(eq(SidebarProjectTable.id, id)).get()
    if (!project) throw new SidebarError("PROJECT_NOT_FOUND", "Sidebar project not found")
    if (project.kind === "default") throw new SidebarError("PROJECT_DEFAULT_IMMUTABLE", "Default workspace is fixed")
    const target = Boolean(project.pinned)
    if (target === pinned) return readOne(db, id)!
    const pinnedRows = zoneProjects(db, true).filter((row) => row.id !== id)
    const normalRows = zoneProjects(db, false).filter((row) => row.id !== id)
    if (pinned) {
      pinnedRows.unshift(project)
      writeOrder(db, pinnedRows, true)
      writeOrder(db, normalRows, false)
    } else {
      normalRows.push(project)
      writeOrder(db, pinnedRows, true)
      writeOrder(db, normalRows, false)
    }
    return readOne(db, id)!
  })
  emitChanged(id, pinned ? "pinned" : "unpinned")
  return result
}

export function update(id: string, input: { displayName?: string | null; pinned?: boolean }) {
  const project = Database.use((db) => db.select().from(SidebarProjectTable).where(eq(SidebarProjectTable.id, id)).get())
  if (!project) throw new SidebarError("PROJECT_NOT_FOUND", "Sidebar project not found")
  if (project.hidden_at !== null) throw new SidebarError("PROJECT_REMOVED", "Sidebar project was removed")
  if (project.kind === "default" && (input.displayName !== undefined || input.pinned !== undefined)) {
    throw new SidebarError("PROJECT_DEFAULT_IMMUTABLE", "Default workspace is fixed")
  }
  if (input.displayName !== undefined) {
    const displayName = input.displayName?.trim() || null
    Database.use((db) =>
      db
        .update(SidebarProjectTable)
        .set({ display_name: displayName, time_updated: Date.now() })
        .where(eq(SidebarProjectTable.id, id))
        .run(),
    )
    emitChanged(id, "renamed")
  }
  if (input.pinned !== undefined) setPinned(id, input.pinned)
  return mustGet(id)
}

export function reorder(zone: "pinned" | "normal", ids: readonly string[]) {
  const result = Database.transaction((db) => {
    const expected = zoneProjects(db, zone === "pinned").filter((project) => project.hidden_at === null)
    const expectedIDs = new Set(expected.map((project) => project.id))
    if (
      ids.length !== expectedIDs.size ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !expectedIDs.has(id))
    ) {
      throw new SidebarError("PROJECT_REORDER_INVALID", "Project order must contain exactly the visible zone")
    }
    const byID = new Map(expected.map((project) => [project.id, project]))
    for (const [position, id] of ids.entries()) {
      const project = byID.get(id)!
      if (project.position === position) continue
      db.update(SidebarProjectTable)
        .set({ position, time_updated: Date.now() })
        .where(eq(SidebarProjectTable.id, id))
        .run()
    }
    return ids
  })
  if (ids.length > 0) emitChanged(ids[0], "reordered")
  return result
}

// Active-task blocking is completed in M3-04. This basic service only changes
// visibility and never touches sessions, files, or drafts.
export async function relocate(id: string, input: { path: string }): Promise<SidebarProjectInfo> {
  const project = get(id)
  if (!project) throw new SidebarError("PROJECT_NOT_FOUND", "Sidebar project not found")
  if (project.kind === "default") throw new SidebarError("PROJECT_DEFAULT_IMMUTABLE", "Default workspace cannot be relocated")
  const normalized = normalizeSidebarPath(input.path)
  if (normalized.pathKey === project.pathKey) return project
  try {
    const stat = await fs.stat(normalized.path)
    if (!stat.isDirectory()) throw new Error("not a directory")
    await fs.access(normalized.path, constants.R_OK)
  } catch {
    throw new SidebarError("PROJECT_PATH_UNAVAILABLE", "The selected folder is unavailable")
  }
  const duplicate = Database.use((db) => duplicateResult(db, normalized.pathKey))
  if (duplicate && duplicate.project.id !== id) {
    throw new SidebarError("PROJECT_PATH_CONFLICT", "The selected folder is already associated with another project")
  }
  const base = await AppRuntime.runPromise(
    Project.Service.use((service) => service.fromDirectory(normalized.path, { discover: false })),
  )
  const result = Database.transaction((db) => {
    const current = db.select().from(SidebarProjectTable).where(eq(SidebarProjectTable.id, id)).get()
    if (!current) throw new SidebarError("PROJECT_NOT_FOUND", "Sidebar project not found")
    const raced = duplicateResult(db, normalized.pathKey)
    if (raced && raced.project.id !== id) {
      throw new SidebarError("PROJECT_PATH_CONFLICT", "The selected folder is already associated with another project")
    }
    const old = primaryPath(db, id)
    if (old && old.path_key !== normalized.pathKey) {
      db.update(SidebarProjectPathTable)
        .set({ is_primary: 0 })
        .where(
          and(
            eq(SidebarProjectPathTable.sidebar_project_id, id),
            eq(SidebarProjectPathTable.path_key, old.path_key),
          ),
        )
        .run()
    }
    const existing = db
      .select()
      .from(SidebarProjectPathTable)
      .where(
        and(
          eq(SidebarProjectPathTable.sidebar_project_id, id),
          eq(SidebarProjectPathTable.path_key, normalized.pathKey),
        ),
      )
      .get()
    const now = Date.now()
    if (existing) {
      db.update(SidebarProjectPathTable)
        .set({ path: normalized.path, is_primary: 1 })
        .where(
          and(
            eq(SidebarProjectPathTable.sidebar_project_id, id),
            eq(SidebarProjectPathTable.path_key, normalized.pathKey),
          ),
        )
        .run()
    } else {
      db.insert(SidebarProjectPathTable)
        .values({
          sidebar_project_id: id,
          path: normalized.path,
          path_key: normalized.pathKey,
          is_primary: 1,
          time_created: now,
        })
        .run()
    }
    db.update(SidebarProjectTable)
      .set({ base_project_id: base.project.id, time_updated: now })
      .where(eq(SidebarProjectTable.id, id))
      .run()
    const updated = readOne(db, id)
    if (!updated) throw new SidebarError("METADATA_SERVER_UNAVAILABLE", "Project index write failed")
    return updated
  })
  emitChanged(id, "relocated")
  return result
}

export function remove(id: string) {
  const project = Database.use((db) => db.select().from(SidebarProjectTable).where(eq(SidebarProjectTable.id, id)).get())
  if (!project) throw new SidebarError("PROJECT_NOT_FOUND", "Sidebar project not found")
  if (project.kind === "default") throw new SidebarError("PROJECT_DEFAULT_IMMUTABLE", "Default workspace cannot be removed")
  if (project.hidden_at !== null) return mustGet(id)
  Database.use((db) =>
    db
      .update(SidebarProjectTable)
      .set({ hidden_at: Date.now(), time_updated: Date.now() })
      .where(eq(SidebarProjectTable.id, id))
      .run(),
  )
  emitChanged(id, "removed")
  return mustGet(id)
}

export function restore(id: string) {
  const project = Database.use((db) => db.select().from(SidebarProjectTable).where(eq(SidebarProjectTable.id, id)).get())
  if (!project) throw new SidebarError("PROJECT_NOT_FOUND", "Sidebar project not found")
  if (project.kind === "default") throw new SidebarError("PROJECT_DEFAULT_IMMUTABLE", "Default workspace is always visible")
  if (project.hidden_at === null) return mustGet(id)
  Database.use((db) =>
    db
      .update(SidebarProjectTable)
      .set({ hidden_at: null, time_updated: Date.now() })
      .where(eq(SidebarProjectTable.id, id))
      .run(),
  )
  emitChanged(id, "restored")
  return mustGet(id)
}

export function findPathConflicts() {
  return Database.use((db) => {
    const rows = db
      .select({ project: SidebarProjectTable, path: SidebarProjectPathTable })
      .from(SidebarProjectPathTable)
      .innerJoin(SidebarProjectTable, eq(SidebarProjectPathTable.sidebar_project_id, SidebarProjectTable.id))
      .where(eq(SidebarProjectPathTable.is_primary, 1))
      .all()
    const grouped = new Map<string, typeof rows>()
    for (const row of rows) {
      const list = grouped.get(row.path.path_key) ?? []
      list.push(row)
      grouped.set(row.path.path_key, list)
    }
    return [...grouped.entries()]
      .filter(([, list]) => list.length > 1)
      .map(([pathKey, list]) => ({
        pathKey,
        projectIDs: list.map((item) => item.project.id),
      }))
  })
}

export type LegacyProjectOrderResult = {
  source: string
  skipped: boolean
  imported: number
  created: number
  missing: string[]
}

export async function importLegacyProjectOrder(input: {
  source: string
  paths: readonly string[]
}): Promise<LegacyProjectOrderResult> {
  const source = input.source.trim()
  if (!source) throw new SidebarError("INVALID_BODY", "A legacy source key is required")
  const marker = `legacy_project_order_v1:${source}`
  const existing = Database.use((db) =>
    db.select().from(SidebarMigrationTable).where(eq(SidebarMigrationTable.name, marker)).get(),
  )
  if (existing?.state === "done") {
    return { source, skipped: true, imported: 0, created: 0, missing: [] }
  }
  const startedAt = Date.now()
  Database.use((db) =>
    db
      .insert(SidebarMigrationTable)
      .values({ name: marker, state: "running", started_at: startedAt, updated_at: startedAt })
      .onConflictDoUpdate({
        target: SidebarMigrationTable.name,
        set: { state: "running", started_at: startedAt, completed_at: null, updated_at: startedAt },
      })
      .run(),
  )
  try {
    const seen = new Set<string>()
    const oldIDs: string[] = []
    const missing: string[] = []
    let created = 0
    for (const path of input.paths) {
      const normalized = normalizeSidebarPath(path)
      if (!normalized.pathKey || seen.has(normalized.pathKey)) continue
      seen.add(normalized.pathKey)
      try {
        const result = await associate({ path })
        if (result.status === "created") created += 1
        if (result.status !== "hidden" && result.project.kind === "linked") oldIDs.push(result.project.id)
      } catch {
        missing.push(path)
      }
    }
    const visible = list()
    const normal = visible.filter((project) => project.kind === "linked" && !project.pinned)
    const normalIDs = new Set(normal.map((project) => project.id))
    const ordered = oldIDs.filter((id) => normalIDs.has(id))
    const orderedSet = new Set(ordered)
    const remaining = normal.map((project) => project.id).filter((id) => !orderedSet.has(id))
    if (normal.length > 0) reorder("normal", [...ordered, ...remaining])
    const result: LegacyProjectOrderResult = { source, skipped: false, imported: ordered.length, created, missing }
    Database.use((db) =>
      db
        .update(SidebarMigrationTable)
        .set({
          state: "done",
          stats_json: JSON.stringify(result),
          completed_at: Date.now(),
          updated_at: Date.now(),
        })
        .where(eq(SidebarMigrationTable.name, marker))
        .run(),
    )
    return result
  } catch (error) {
    Database.use((db) =>
      db
        .update(SidebarMigrationTable)
        .set({
          state: "failed",
          last_error: error instanceof Error ? error.message : String(error),
          completed_at: Date.now(),
          updated_at: Date.now(),
        })
        .where(eq(SidebarMigrationTable.name, marker))
        .run(),
    )
    throw error
  }
}

export async function probe(id: string) {
  const project = get(id)
  if (!project) throw new SidebarError("PROJECT_NOT_FOUND", "Sidebar project not found")
  if (!project.path) return { available: false as const, reason: "主路径缺失" }
  try {
    const stat = await fs.stat(project.path)
    if (!stat.isDirectory()) return { available: false as const, reason: "不是目录" }
    await fs.access(project.path, constants.R_OK)
    return { available: true as const }
  } catch {
    return { available: false as const, reason: "目录不存在或不可访问" }
  }
}

export * as SidebarProjectIndex from "./project"
