import { expect, test } from "bun:test"
import { readdir } from "node:fs/promises"
import path from "node:path"
import { init, migrate } from "../../src/storage/db.bun"
import { resumableMigrations } from "../../src/storage/db"
import { tmpdir } from "../fixture/fixture"

test("asset schema upgrades and reopens without changing historical messages", async () => {
  await using tmp = await tmpdir()
  const root = path.resolve(import.meta.dirname, "../../migration")
  const names = (await readdir(root)).filter((name) => /^\d{14}_/.test(name)).sort()
  const entries = await Promise.all(
    names.map(async (name, index) => ({
      name,
      timestamp: index + 1,
      sql: await Bun.file(path.join(root, name, "migration.sql")).text(),
    })),
  )
  const before = init(path.join(tmp.path, "upgrade.db"))
  migrate(
    before,
    resumableMigrations(
      before,
      entries.filter((entry) => !entry.name.endsWith("_attachment_assets")),
    ),
  )
  before.$client.run("INSERT INTO project (id,worktree,time_created,time_updated,sandboxes) VALUES ('p','/',1,1,'[]')")
  before.$client.run(
    "INSERT INTO session (id,project_id,slug,directory,title,version,time_created,time_updated) VALUES ('s','p','s','/','history','old',1,1)",
  )
  const original = JSON.stringify({ role: "user", legacy: "data:image/png;base64,unchanged" })
  before.$client.run("INSERT INTO message (id,session_id,time_created,time_updated,data) VALUES ('m','s',1,1,?)", [
    original,
  ])
  before.$client.close()
  const upgraded = init(path.join(tmp.path, "upgrade.db"))
  // Match storage/db.ts production setup: the low-level driver leaves FK enforcement off.
  upgraded.$client.run("PRAGMA foreign_keys = ON")
  migrate(upgraded, resumableMigrations(upgraded, entries))
  migrate(upgraded, resumableMigrations(upgraded, entries))
  expect(upgraded.$client.query("SELECT data FROM message WHERE id='m'").get()).toEqual({ data: original })
  expect(
    upgraded.$client
      .query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('attachment_asset','attachment_reference')",
      )
      .all(),
  ).toHaveLength(2)
  expect(() =>
    upgraded.$client.run("INSERT INTO attachment_reference VALUES ('r','missing','s','m','missing',1)"),
  ).toThrow()
  upgraded.$client.close()
})
