import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { afterAll } from "bun:test"
import { eq } from "drizzle-orm"
import { Database } from "@/storage/db"
import { ProjectID } from "@/project/schema"
import { InstanceLoadMonitor } from "@/project/instance-load-monitor"
import { SidebarProjectIndex } from "@/sidebar/project"
import { SidebarProjectPathTable, SidebarProjectTable } from "@/sidebar/project.sql"
import { SessionTable } from "@/session/session.sql"
import { SessionID } from "@/session/schema"
import { SessionGroupTable } from "@/session/session-group.sql"
import { normalizeSidebarPath } from "@/sidebar/path"
import { resetDatabase } from "../fixture/db"
import { tmpdir } from "../fixture/fixture"

beforeEach(async () => {
  await resetDatabase()
})
afterEach(async () => {
  await resetDatabase()
})

describe("sidebar project index", () => {
  test("associates a directory without loading an instance and deduplicates canonical paths", async () => {
    await using root = await tmpdir()
    await using alpha = await tmpdir({ git: true })
    await using links = await tmpdir()

    const link = path.join(links.path, "alpha-link")
    await fs.symlink(alpha.path, link)

    InstanceLoadMonitor.reset()
    const created = await SidebarProjectIndex.associate({ path: alpha.path })
    expect(created.status).toBe("created")
    expect(created.project.kind).toBe("linked")
    expect(created.project.baseProjectId).toBeDefined()
    expect(created.project.path).toBe(alpha.path)
    expect(created.project.displayName).toBe(path.basename(alpha.path))
    expect(InstanceLoadMonitor.snapshot()).toEqual({ loads: 0, bootstraps: 0 })

    const existing = await SidebarProjectIndex.associate({ path: alpha.path })
    expect(existing.status).toBe("existing")
    expect(existing.project.id).toBe(created.project.id)

    const throughLink = await SidebarProjectIndex.associate({ path: link })
    expect(throughLink.status).toBe("existing")
    expect(throughLink.project.id).toBe(created.project.id)

    const missing = path.join(root.path, "not-there")
    await expect(SidebarProjectIndex.associate({ path: missing })).rejects.toMatchObject({
      code: "PROJECT_PATH_UNAVAILABLE",
    })
    expect(SidebarProjectIndex.list().filter((project) => project.path === missing)).toEqual([])
  })

  test("pins/reorders, renames, hides, restores, and reports a hidden duplicate", async () => {
    await using alpha = await tmpdir({ git: true })
    await using beta = await tmpdir({ git: true })
    await using gamma = await tmpdir({ git: true })

    const a = await SidebarProjectIndex.associate({ path: alpha.path })
    const b = await SidebarProjectIndex.associate({ path: beta.path })
    const c = await SidebarProjectIndex.associate({ path: gamma.path })
    expect([a.project.position, b.project.position, c.project.position]).toEqual([0, 1, 2])
    expect(SidebarProjectIndex.setPinned(b.project.id, true).pinned).toBe(true)
    expect(SidebarProjectIndex.setPinned(b.project.id, false).pinned).toBe(false)
    expect(SidebarProjectIndex.get(b.project.id)?.position).toBe(2)

    const renamed = SidebarProjectIndex.update(b.project.id, { displayName: "Renamed B" })
    expect(renamed?.displayName).toBe("Renamed B")
    expect(SidebarProjectIndex.get(b.project.id)?.displayName).toBe("Renamed B")

    SidebarProjectIndex.remove(b.project.id)
    expect(SidebarProjectIndex.list().some((project) => project.id === b.project.id)).toBe(false)
    expect(SidebarProjectIndex.list({ includeHidden: true }).some((project) => project.id === b.project.id)).toBe(true)
    const hiddenDuplicate = await SidebarProjectIndex.associate({ path: beta.path })
    expect(hiddenDuplicate.status).toBe("hidden")
    expect(hiddenDuplicate.project.id).toBe(b.project.id)

    SidebarProjectIndex.restore(b.project.id)
    expect(SidebarProjectIndex.list().some((project) => project.id === b.project.id)).toBe(true)

    expect(() => SidebarProjectIndex.reorder("normal", [a.project.id, c.project.id])).toThrow(
      "Project order must contain exactly the visible zone",
    )
  })

  test("imports the legacy project order once per source and preserves later user ordering", async () => {
    await using alpha = await tmpdir({ git: true })
    await using beta = await tmpdir({ git: true })
    const missing = "/tmp/octo-legacy-missing-project"
    const first = await SidebarProjectIndex.importLegacyProjectOrder({
      source: "test-source",
      paths: [beta.path, alpha.path, missing],
    })
    expect(first.created).toBe(2)
    expect(first.imported).toBe(2)
    expect(first.missing).toEqual([missing])
    const normal = () =>
      SidebarProjectIndex.list()
        .filter((project) => project.kind === "linked" && !project.pinned)
        .sort((a, b) => a.position - b.position)
        .map((project) => project.path)
    expect(normal()).toEqual([beta.path, alpha.path])
    const ids = SidebarProjectIndex.list()
      .filter((project) => project.kind === "linked")
      .map((project) => project.id)
    SidebarProjectIndex.reorder("normal", [...ids].reverse())
    expect(normal()).toEqual([alpha.path, beta.path])
    const again = await SidebarProjectIndex.importLegacyProjectOrder({
      source: "test-source",
      paths: [beta.path, alpha.path],
    })
    expect(again.skipped).toBe(true)
    expect(normal()).toEqual([alpha.path, beta.path])
  })

  test("relocates a project while retaining the old path and linked history", async () => {
    await using alpha = await tmpdir({ git: true })
    await using beta = await tmpdir({ git: true })
    await using gamma = await tmpdir({ git: true })
    const a = await SidebarProjectIndex.associate({ path: alpha.path })
    const b = await SidebarProjectIndex.associate({ path: beta.path })
    await expect(
      SidebarProjectIndex.relocate(a.project.id, { path: beta.path }),
    ).rejects.toMatchObject({ code: "PROJECT_PATH_CONFLICT" })
    expect(SidebarProjectIndex.get(a.project.id)?.id).toBe(a.project.id)

    const now = Date.now()
    Database.use((db) => {
      db.insert(SessionGroupTable)
        .values({
          id: "grp-relocate",
          project_id: a.project.baseProjectId,
          directory: alpha.path,
          namespace: "make",
          sidebar_project_id: a.project.id,
          name: "Relocate group",
          position: 0,
          time_created: now,
          time_updated: now,
        })
        .run()
      db.insert(SessionTable)
        .values({
          id: SessionID.make("ses_relocate"),
          project_id: a.project.baseProjectId,
          slug: "relocate",
          directory: alpha.path,
          title: "Relocate session",
          version: "test",
          agent: "octo_make",
          scope: "make",
          sidebar_project_id: a.project.id,
          pinned: 0,
          sort_order: 0,
          time_created: now,
          time_updated: now,
        })
        .run()
    })

    InstanceLoadMonitor.reset()
    const moved = await SidebarProjectIndex.relocate(a.project.id, { path: gamma.path })
    expect(moved.id).toBe(a.project.id)
    expect(moved.path).toBe(gamma.path)
    expect(moved.baseProjectId).not.toBe(a.project.baseProjectId)

    const paths = Database.use((db) =>
      db.select().from(SidebarProjectPathTable).where(eq(SidebarProjectPathTable.sidebar_project_id, a.project.id)).all(),
    )
    expect(
      paths.find((item) => item.path_key === normalizeSidebarPath(alpha.path).pathKey)?.is_primary,
    ).toBe(0)
    expect(
      paths.find((item) => item.path_key === normalizeSidebarPath(gamma.path).pathKey)?.is_primary,
    ).toBe(1)

    const group = Database.use((db) =>
      db.select().from(SessionGroupTable).where(eq(SessionGroupTable.sidebar_project_id, a.project.id)).get(),
    )
    expect(group?.id).toBe("grp-relocate")
    const session = Database.use((db) =>
      db.select().from(SessionTable).where(eq(SessionTable.sidebar_project_id, a.project.id)).get(),
    )
    expect(session?.id).toBe(SessionID.make("ses_relocate"))
    expect(InstanceLoadMonitor.snapshot()).toEqual({ loads: 0, bootstraps: 0 })
    expect(b.project.id).toBeDefined()
  })

  test("probes a project path and reports offline paths", async () => {
    await using alpha = await tmpdir({ git: true })
    const a = await SidebarProjectIndex.associate({ path: alpha.path })
    expect(await SidebarProjectIndex.probe(a.project.id)).toEqual({ available: true })
    await fs.rm(alpha.path, { recursive: true, force: true })
    expect(await SidebarProjectIndex.probe(a.project.id)).toMatchObject({ available: false })
  })

  test("keeps the default workspace fixed and always visible", async () => {
    const now = Date.now()
    Database.use((db) => {
      db.insert(SidebarProjectTable)
        .values({
          id: "default",
          kind: "default",
          base_project_id: ProjectID.global,
          display_name: null,
          pinned: 0,
          position: 0,
          hidden_at: null,
          time_created: now,
          time_updated: now,
        })
        .run()
      db.insert(SidebarProjectPathTable)
        .values({
          sidebar_project_id: "default",
          path: "/tmp/octo-default-workspace",
          path_key: normalizeSidebarPath("/tmp/octo-default-workspace").pathKey,
          is_primary: 1,
          time_created: now,
        })
        .run()
    })
    expect(SidebarProjectIndex.get("default")?.kind).toBe("default")
    expect(SidebarProjectIndex.list().find((project) => project.id === "default")?.path).toBe(
      "/tmp/octo-default-workspace",
    )
    expect(() => SidebarProjectIndex.remove("default")).toThrow("Default workspace cannot be removed")
    expect(() => SidebarProjectIndex.update("default", { displayName: "Renamed" })).toThrow(
      "Default workspace is fixed",
    )
    expect(() => SidebarProjectIndex.restore("default")).toThrow("Default workspace is always visible")
    await expect(SidebarProjectIndex.relocate("default", { path: "/tmp/not-relocatable" })).rejects.toMatchObject({
      code: "PROJECT_DEFAULT_IMMUTABLE",
    })
  })

  test("does not guess or merge two active projects with the same canonical path", async () => {
    await using alpha = await tmpdir({ git: true })
    const first = await SidebarProjectIndex.associate({ path: alpha.path })
    const normalized = normalizeSidebarPath(alpha.path)
    const now = Date.now()
    Database.use((db) => {
      db.insert(SidebarProjectTable)
        .values({
          id: "history-conflict",
          kind: "linked",
          base_project_id: ProjectID.global,
          display_name: "History conflict",
          pinned: 0,
          position: 1,
          hidden_at: null,
          time_created: now,
          time_updated: now,
        })
        .run()
      db.insert(SidebarProjectPathTable)
        .values({
          sidebar_project_id: "history-conflict",
          path: alpha.path,
          path_key: normalized.pathKey,
          is_primary: 1,
          time_created: now,
        })
        .run()
    })

    await expect(SidebarProjectIndex.associate({ path: alpha.path })).rejects.toMatchObject({
      code: "PROJECT_PATH_CONFLICT",
    })
    const conflicts = SidebarProjectIndex.findPathConflicts()
    expect(conflicts).toContainEqual({
      pathKey: normalized.pathKey,
      projectIDs: [first.project.id, "history-conflict"],
    })
  })
})

afterAll(async () => {
  await resetDatabase()
})
