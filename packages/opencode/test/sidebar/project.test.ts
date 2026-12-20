import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { afterAll } from "bun:test"
import { Database } from "@/storage/db"
import { ProjectID } from "@/project/schema"
import { InstanceLoadMonitor } from "@/project/instance-load-monitor"
import { SidebarProjectIndex } from "@/sidebar/project"
import { SidebarProjectPathTable, SidebarProjectTable } from "@/sidebar/project.sql"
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

  test("keeps the default workspace fixed and always visible", () => {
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
