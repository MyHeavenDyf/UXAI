import { expect, test } from "bun:test"
import { readdir } from "node:fs/promises"
import path from "node:path"
import { init, migrate } from "../../src/storage/db.bun"
import { resumableMigrations } from "@/storage/db"
import { tmpdir } from "../fixture/fixture"

test("pre-canvas disk database upgrades and reopens without losing historical Studio sessions", async () => {
  await using directory = await tmpdir()
  const root = path.resolve(import.meta.dirname, "../../migration")
  const names = (await readdir(root)).filter((name) => /^\d{14}_/.test(name)).sort()
  const entries = await Promise.all(
    names.map(async (name, index) => ({
      name,
      timestamp: index + 1,
      sql: await Bun.file(path.join(root, name, "migration.sql")).text(),
    })),
  )
  // "pre-canvas" = every migration before studio_board itself. Later
  // migrations (e.g. studio_sidebar_v2) backfill columns studio_board adds,
  // so excluding the board folder by name no longer yields an applicable set.
  const boardIndex = entries.findIndex((entry) => entry.name.includes("studio_board"))
  const older = entries.slice(0, boardIndex)
  const file = path.join(directory.path, "upgrade.db")
  const before = init(file)
  migrate(before, resumableMigrations(before, older))
  before.$client.run(
    "INSERT INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES (?, ?, ?, ?, ?)",
    ["legacy-project", directory.path, 1, 1, "[]"],
  )
  before.$client.run(
    "INSERT INTO session (id, project_id, slug, directory, title, version, agent, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ["legacy-session", "legacy-project", "old", directory.path, "历史 Studio 会话", "old", "octo_studio", 1, 1],
  )
  before.$client.close()

  const upgraded = init(file)
  migrate(upgraded, resumableMigrations(upgraded, entries))
  expect(upgraded.$client.query("SELECT id, title, agent, studio_mode FROM session").all()).toEqual([
    { id: "legacy-session", title: "历史 Studio 会话", agent: "octo_studio", studio_mode: null },
  ])
  expect(
    upgraded.$client.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'studio_board%'").all(),
  ).toHaveLength(3)
  expect(upgraded.$client.query("PRAGMA table_info(studio_board_operation)").all()).toContainEqual(
    expect.objectContaining({ name: "execution_baseline" }),
  )
  upgraded.$client.close()

  const reopened = init(file)
  migrate(reopened, resumableMigrations(reopened, entries))
  expect(reopened.$client.query("SELECT title FROM session WHERE id = 'legacy-session'").get()).toEqual({
    title: "历史 Studio 会话",
  })
  reopened.$client.close()
})
