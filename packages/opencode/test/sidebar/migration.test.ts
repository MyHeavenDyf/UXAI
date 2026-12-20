import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import type { SQLQueryBindings } from "bun:sqlite"
import fs from "node:fs/promises"
import path from "node:path"
import { init, migrate } from "../../src/storage/db.bun"
import { resumableMigrations } from "@/storage/db"
import { applyMigration, ensureDefaultWorkspace, importLegacyDraft } from "@/sidebar/migration"
import { tmpdir } from "../fixture/fixture"

async function migrationEntries(includeSidebar: boolean) {
  const root = path.resolve(import.meta.dirname, "../../migration")
  const names = (await fs.readdir(root))
    .filter((name) => /^\d{14}_/.test(name))
    .filter((name) => includeSidebar || !name.includes("sidebar_management"))
    .sort()
  return Promise.all(
    names.map(async (name, index) => ({
      name,
      timestamp: index + 1,
      sql: await fs.readFile(path.join(root, name, "migration.sql"), "utf-8"),
    })),
  )
}

function run(db: ReturnType<typeof init>, sql: string, params: SQLQueryBindings[] = []) {
  return db.$client.run(sql, params)
}

function get<T>(db: ReturnType<typeof init>, sql: string, params: SQLQueryBindings[] = []) {
  return db.$client.query(sql).get(...params) as T | null
}

function all<T>(db: ReturnType<typeof init>, sql: string, params: SQLQueryBindings[] = []) {
  return db.$client.query(sql).all(...params) as T[]
}

describe("sidebar migration prototype", () => {
  let directory: Awaited<ReturnType<typeof tmpdir>>
  let root: string
  let file: string
  let backup: string
  let defaultWorkspacePath: string

  beforeEach(async () => {
    directory = await tmpdir()
    root = directory.path
    file = path.join(root, "upgrade.db")
    backup = path.join(root, "upgrade-backup.db")
    defaultWorkspacePath = path.join(root, "sidebar-default-workspace")

    const projectA = path.join(root, "project-a")
    const projectB = path.join(root, "project-b")
    const projectC = path.join(root, "project-c")
    const studio = path.join(root, "studio-config")
    const pattern = path.join(root, "pattern-dir")
    await Promise.all(
      [projectA, projectB, projectC, studio, pattern, defaultWorkspacePath].map((item) =>
        fs.mkdir(item, { recursive: true }),
      ),
    )

    const old = init(file)
    migrate(old, resumableMigrations(old, await migrationEntries(false)))
    old.$client.run("PRAGMA foreign_keys = ON")
    const now = 10_000

    for (const [id, worktree, name, updated] of [
      ["proj-a", projectA, "Project A", 100],
      ["proj-b", projectB, "Project B", 100],
      ["global", "/", "Global", 100],
    ] as const) {
      run(
        old,
        "INSERT INTO project (id, worktree, vcs, name, time_created, time_updated, sandboxes) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [id, worktree, null, name, now, now + updated, "[]"],
      )
    }

    const group = (id: string, projectID: string, dir: string, namespace: string, name: string, position: number) =>
      run(
        old,
        "INSERT INTO session_group (id, project_id, directory, namespace, name, position, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [id, projectID, dir, namespace, name, position, now, now],
      )
    group("grp-a-make", "proj-a", projectA, "make", "Make A", 2)
    group("grp-b-insight", "proj-b", projectB, "insight", "Insight B", 3)
    group("grp-studio", "global", studio, "studio", "Studio", 4)

    const session = (input: {
      id: string
      projectID: string
      directory: string
      agent: string | null
      parentID?: string
      pinned?: number
      sortOrder?: number
      archived?: number | null
      updated?: number
    }) =>
      run(
        old,
        "INSERT INTO session (id, project_id, parent_id, slug, directory, title, version, agent, pinned, sort_order, time_created, time_updated, time_archived) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
          input.id,
          input.projectID,
          input.parentID ?? null,
          input.id,
          input.directory,
          `Title ${input.id}`,
          "old",
          input.agent,
          input.pinned ?? 0,
          input.sortOrder ?? 0,
          now,
          input.updated ?? now,
          input.archived ?? null,
        ],
      )

    session({ id: "ses-make-root", projectID: "proj-a", directory: projectA, agent: "octo_make", pinned: 1, sortOrder: 7, updated: now + 1000 })
    session({ id: "ses-make-child", projectID: "proj-a", directory: projectA, agent: "octo_make_plan", parentID: "ses-make-root" })
    session({ id: "ses-conflict", projectID: "proj-a", directory: projectA, agent: "octo_insight", updated: now + 700 })
    session({ id: "ses-ungrouped", projectID: "proj-a", directory: projectA, agent: "octo_make", updated: now + 600 })
    session({ id: "ses-legacy", projectID: "proj-a", directory: projectA, agent: "octo_design", updated: now + 600 })
    session({ id: "ses-title", projectID: "proj-a", directory: projectA, agent: "title", updated: now + 600 })
    session({ id: "ses-missing-parent", projectID: "proj-a", directory: projectA, agent: "octo_make", parentID: "ses-absent", updated: now + 600 })
    session({ id: "ses-insight", projectID: "proj-b", directory: projectB, agent: "octo_insight", updated: now + 900 })
    session({ id: "ses-studio", projectID: "global", directory: studio, agent: "octo_studio" })
    session({ id: "ses-pattern", projectID: "global", directory: pattern, agent: "proto_triage" })
    session({ id: "ses-general", projectID: "global", directory: projectC, agent: null, updated: now + 500 })
    session({ id: "ses-make-newdir", projectID: "global", directory: projectC, agent: "octo_make", updated: now + 800 })
    session({ id: "ses-archived", projectID: "proj-a", directory: projectA, agent: "octo_make", archived: now + 400, updated: now + 500 })

    run(old, "INSERT INTO session_group_mapping (session_id, group_id, position, time_created, time_updated) VALUES (?, ?, ?, ?, ?)", [
      "ses-make-root",
      "grp-a-make",
      0,
      now,
      now,
    ])
    run(old, "INSERT INTO session_group_mapping (session_id, group_id, position, time_created, time_updated) VALUES (?, ?, ?, ?, ?)", [
      "ses-conflict",
      "grp-a-make",
      1,
      now,
      now,
    ])
    run(old, "INSERT INTO session_group_mapping (session_id, group_id, position, time_created, time_updated) VALUES (?, ?, ?, ?, ?)", [
      "ses-insight",
      "grp-b-insight",
      0,
      now,
      now,
    ])
    old.$client.close()
    await fs.copyFile(file, backup)

    const upgraded = init(file)
    migrate(upgraded, resumableMigrations(upgraded, await migrationEntries(true)))
    upgraded.$client.close()
  })

  afterEach(async () => {
    await directory[Symbol.asyncDispose]()
  })

  test("upgrades a database copy, preserves history, and can be re-run", async () => {
    const db = init(file)
    const beforeSessions = get<{ count: number }>(db, "SELECT COUNT(*) AS count FROM session")
    const beforeProjects = get<{ count: number }>(db, "SELECT COUNT(*) AS count FROM project")
    const beforeGroups = get<{ count: number }>(db, "SELECT COUNT(*) AS count FROM session_group")
    const beforeMappings = get<{ count: number }>(db, "SELECT COUNT(*) AS count FROM session_group_mapping")
    expect(beforeSessions?.count).toBe(13)
    expect(beforeProjects?.count).toBe(3)
    expect(beforeGroups?.count).toBe(3)
    expect(beforeMappings?.count).toBe(3)

    const first = applyMigration(db, { defaultWorkspacePath })
    expect(first.scope.skipped).toBe(false)
    expect(first.projects.skipped).toBe(false)
    expect(first.links.skipped).toBe(false)
    expect(first.scope.stats?.roots).toBe(11)
    expect(first.scope.stats?.children).toBe(2)
    expect(first.scope.stats?.inherited).toBe(1)
    expect(first.scope.stats?.legacy).toBe(1)
    expect(first.scope.stats?.conflicts.some((item) => item.kind === "group_agent_conflict")).toBe(true)
    expect(first.scope.stats?.conflicts.some((item) => item.kind === "missing_parent")).toBe(true)
    expect(first.projects.stats?.created).toBe(3)
    expect(first.projects.stats?.reused).toBe(0)
    expect(first.links.stats?.groupsLinked).toBe(2)
    expect(first.links.stats?.childrenLinked).toBe(2)

    const afterSessions = get<{ count: number }>(db, "SELECT COUNT(*) AS count FROM session")
    const afterProjects = get<{ count: number }>(db, "SELECT COUNT(*) AS count FROM project")
    const afterGroups = get<{ count: number }>(db, "SELECT COUNT(*) AS count FROM session_group")
    const afterMappings = get<{ count: number }>(db, "SELECT COUNT(*) AS count FROM session_group_mapping")
    expect(afterSessions?.count).toBe(13)
    expect(afterProjects?.count).toBe(3)
    expect(afterGroups?.count).toBe(3)
    expect(afterMappings?.count).toBe(3)

    const projectRows = all<{
      id: string
      kind: string
      base_project_id: string
      display_name: string | null
      position: number
      path: string
    }>(
      db,
      `SELECT p.id, p.kind, p.base_project_id, p.display_name, p.position, path.path
       FROM sidebar_project p JOIN sidebar_project_path path ON path.sidebar_project_id = p.id
       WHERE path.is_primary = 1 ORDER BY p.kind = 'default' DESC, p.position ASC`,
    )
    expect(projectRows.map((row) => row.path).sort()).toEqual(
      [defaultWorkspacePath, path.join(root, "project-a"), path.join(root, "project-b"), path.join(root, "project-c")].sort(),
    )
    expect(projectRows.find((row) => row.kind === "default")?.id).toBe("default")
    expect(projectRows.find((row) => row.path === path.join(root, "project-a"))?.display_name).toBe("Project A")
    const linked = projectRows.filter((row) => row.kind === "linked")
    expect(linked.map((row) => row.path)).toEqual([
      path.join(root, "project-a"),
      path.join(root, "project-b"),
      path.join(root, "project-c"),
    ])

    const projectID = (dir: string) =>
      get<{ sidebar_project_id: string }>(
        db,
        "SELECT sidebar_project_id FROM sidebar_project_path WHERE path = ? AND is_primary = 1",
        [dir],
      )!.sidebar_project_id
    const projectAID = projectID(path.join(root, "project-a"))
    const projectBID = projectID(path.join(root, "project-b"))
    const projectCID = projectID(path.join(root, "project-c"))

    const scope = (id: string) =>
      get<{ scope: string; sidebar_project_id: string | null }>(
        db,
        "SELECT scope, sidebar_project_id FROM session WHERE id = ?",
        [id],
      )!

    expect(scope("ses-make-root").scope).toBe("make")
    expect(scope("ses-make-child").scope).toBe("make")
    expect(scope("ses-conflict").scope).toBe("make")
    expect(scope("ses-ungrouped").scope).toBe("make")
    expect(scope("ses-legacy").scope).toBe("legacy")
    expect(scope("ses-title").scope).toBe("general")
    expect(scope("ses-missing-parent").scope).toBe("make")
    expect(scope("ses-insight").scope).toBe("insight")
    expect(scope("ses-studio").scope).toBe("studio")
    expect(scope("ses-pattern").scope).toBe("pattern")
    expect(scope("ses-general").scope).toBe("general")
    expect(scope("ses-make-newdir").scope).toBe("make")
    expect(scope("ses-archived").scope).toBe("make")

    expect(scope("ses-make-root").sidebar_project_id).toBe(projectAID)
    expect(scope("ses-make-child").sidebar_project_id).toBe(projectAID)
    expect(scope("ses-conflict").sidebar_project_id).toBe(projectAID)
    expect(scope("ses-missing-parent").sidebar_project_id).toBe(projectAID)
    expect(scope("ses-archived").sidebar_project_id).toBe(projectAID)
    expect(scope("ses-insight").sidebar_project_id).toBe(projectBID)
    expect(scope("ses-make-newdir").sidebar_project_id).toBe(projectCID)
    expect(scope("ses-general").sidebar_project_id).toBe(projectCID)
    expect(scope("ses-studio").sidebar_project_id).toBeNull()
    expect(scope("ses-pattern").sidebar_project_id).toBeNull()

    const groupLink = (id: string) =>
      get<{ sidebar_project_id: string | null }>(db, "SELECT sidebar_project_id FROM session_group WHERE id = ?", [id])!
        .sidebar_project_id
    expect(groupLink("grp-a-make")).toBe(projectAID)
    expect(groupLink("grp-b-insight")).toBe(projectBID)
    expect(groupLink("grp-studio")).toBeNull()

    const archived = get<{ pinned: number; sort_order: number; time_archived: number | null }>(
      db,
      "SELECT pinned, sort_order, time_archived FROM session WHERE id = ?",
      ["ses-archived"],
    )
    expect(archived).toEqual({ pinned: 0, sort_order: 0, time_archived: 10_400 })
    expect(
      get<{ pinned: number; sort_order: number; time_updated: number }>(
        db,
        "SELECT pinned, sort_order, time_updated FROM session WHERE id = ?",
        ["ses-make-root"],
      ),
    ).toEqual({ pinned: 1, sort_order: 7, time_updated: 11_000 })

    const legacyDraft = importLegacyDraft(db, {
      id: "draft-legacy",
      scope: "make",
      sidebarProjectId: projectAID,
      contentJson: JSON.stringify({ text: "old draft" }),
      previewText: "old draft",
      legacyKey: "octo:make:prompt:ses-make-root",
    })
    expect(legacyDraft?.legacy_key).toBe("octo:make:prompt:ses-make-root")
    expect(legacyDraft?.non_empty).toBe(1)
    const duplicate = importLegacyDraft(db, {
      id: "draft-legacy-duplicate",
      scope: "make",
      sidebarProjectId: projectAID,
      contentJson: JSON.stringify({ text: "changed" }),
      previewText: "changed",
      legacyKey: "octo:make:prompt:ses-make-root",
    })
    expect(duplicate?.id).toBe("draft-legacy")
    expect(get<{ count: number }>(db, "SELECT COUNT(*) AS count FROM sidebar_draft")?.count).toBe(1)
    importLegacyDraft(db, {
      id: "draft-empty",
      scope: "make",
      contentJson: JSON.stringify({ text: "" }),
      previewText: "",
      legacyKey: "octo:make:prompt:__draft__",
      attachmentCount: 0,
    })
    expect(get<{ non_empty: number }>(db, "SELECT non_empty FROM sidebar_draft WHERE id = ?", ["draft-empty"])?.non_empty).toBe(
      0,
    )

    const markers = all<{ name: string; state: string; started_at: number; completed_at: number }>(
      db,
      "SELECT name, state, started_at, completed_at FROM sidebar_migration ORDER BY name",
    )
    expect(markers.map((item) => item.name)).toEqual(["link_backfill_v1", "project_seed_v1", "scope_backfill_v1"])
    for (const marker of markers) {
      expect(marker.state).toBe("done")
      expect(marker.completed_at).toBeGreaterThanOrEqual(marker.started_at)
    }

    const second = applyMigration(db, { defaultWorkspacePath })
    expect(second.scope.skipped).toBe(true)
    expect(second.projects.skipped).toBe(true)
    expect(second.links.skipped).toBe(true)
    expect(get<{ count: number }>(db, "SELECT COUNT(*) AS count FROM sidebar_project")?.count).toBe(4)
    expect(get<{ count: number }>(db, "SELECT COUNT(*) AS count FROM sidebar_project_path")?.count).toBe(4)
    expect(get<{ count: number }>(db, "SELECT COUNT(*) AS count FROM sidebar_draft")?.count).toBe(2)
    db.$client.close()

    // A rollback copy created before migration still opens with the old data.
    const rollback = init(backup)
    expect(rollback.$client.query("SELECT COUNT(*) AS count FROM session").get()).toEqual({ count: 13 })
    expect(
      rollback.$client
        .query("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name LIKE 'sidebar_%'")
        .get(),
    ).toEqual({ count: 0 })
    rollback.$client.close()
  })

  test("retries only the failed migration step and reports reusable stats", async () => {
    const db = init(file)
    const first = applyMigration(db, { defaultWorkspacePath })
    expect(first.projects.skipped).toBe(false)
    run(db, "UPDATE sidebar_migration SET state = 'failed' WHERE name = 'project_seed_v1'")
    const retry = applyMigration(db, { defaultWorkspacePath })
    expect(retry.scope.skipped).toBe(true)
    expect(retry.projects.skipped).toBe(false)
    expect(retry.links.skipped).toBe(true)
    expect(retry.projects.stats?.reused).toBe(3)
    expect(retry.projects.stats?.created).toBe(0)
  })

  test("does not merge two historical projects that resolve to the same path", async () => {
    const db = init(file)
    const projA = path.join(root, "project-a")
    const now = Date.now()
    run(
      db,
      "INSERT INTO sidebar_project (id, kind, base_project_id, display_name, pinned, position, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ["history-one", "linked", "proj-a", "History One", 0, 0, now, now],
    )
    run(
      db,
      "INSERT INTO sidebar_project (id, kind, base_project_id, display_name, pinned, position, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ["history-two", "linked", "proj-a", "History Two", 0, 1, now, now],
    )
    for (const id of ["history-one", "history-two"]) {
      run(
        db,
        "INSERT INTO sidebar_project_path (sidebar_project_id, path, path_key, is_primary, time_created) VALUES (?, ?, ?, ?, ?)",
        [id, projA, projA, 1, now],
      )
    }

    const result = applyMigration(db, { defaultWorkspacePath })
    expect(result.projects.stats?.conflicts.some((item) => item.kind === "path_conflict")).toBe(true)
    expect(result.links.stats?.conflicts.some((item) => item.kind === "path_conflict")).toBe(true)
    expect(
      all<{ id: string }>(db, "SELECT id FROM sidebar_project WHERE id IN (?, ?) ORDER BY id", ["history-one", "history-two"]),
    ).toEqual([{ id: "history-one" }, { id: "history-two" }])
    expect(
      get<{ sidebar_project_id: string | null }>(db, "SELECT sidebar_project_id FROM session WHERE id = ?", ["ses-make-root"]),
    ).toEqual({ sidebar_project_id: null })
    db.$client.close()
  })
})

