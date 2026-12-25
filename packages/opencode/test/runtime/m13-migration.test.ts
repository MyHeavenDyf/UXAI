import { afterAll, describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M13 A31: the engine backfill on a synthetic pre-M13 database with the four
 * sample classes (no history, history only, active, pending compensation).
 * The migration must add engine/origin, backfill engine=legacy, and leave the
 * old task rows untouched.
 */
const migrations = path.join(import.meta.dir, "../../migration")

const tempDirs: string[] = []
afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })))
})

describe("M13 migration backfill", () => {
  test("adds engine/origin, backfills legacy, and preserves task rows", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "octo-m13-migration-"))
    tempDirs.push(dir)
    const db = new Database(path.join(dir, "old.db"))
    try {
      db.exec(`
        CREATE TABLE runtime_session_map (
          dsh_session_id TEXT PRIMARY KEY,
          octo_session_id TEXT NOT NULL,
          directory TEXT NOT NULL,
          migrated INTEGER NOT NULL DEFAULT 0,
          materialized INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE runtime_task (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          status TEXT NOT NULL,
          session_id TEXT,
          payload TEXT
        );
      `)
      const insertSession = db.prepare(
        "INSERT INTO runtime_session_map (dsh_session_id, octo_session_id, directory, migrated, materialized) VALUES (?, ?, ?, 0, 1)",
      )
      insertSession.run("dsh_empty", "ses_empty", "/tmp/empty")
      insertSession.run("dsh_history", "ses_history", "/tmp/history")
      insertSession.run("dsh_active", "ses_active", "/tmp/active")
      insertSession.run("dsh_pending", "ses_pending", "/tmp/pending")

      const insertTask = db.prepare(
        "INSERT INTO runtime_task (id, kind, status, session_id, payload) VALUES (?, ?, ?, ?, ?)",
      )
      insertTask.run("plan_history", "plan", "succeeded", "ses_history", JSON.stringify({ phase: "accepted" }))
      insertTask.run("step_history", "plan.step", "succeeded", "ses_history", JSON.stringify({ status: "succeeded" }))
      insertTask.run("plan_active", "plan", "running", "ses_active", JSON.stringify({ phase: "running" }))
      insertTask.run("step_active", "plan.step", "running", "ses_active", JSON.stringify({ status: "running" }))
      insertTask.run(
        "plan_pending",
        "plan",
        "running",
        "ses_pending",
        JSON.stringify({ boardPending: [{ taskId: "task-1", operation: "create" }] }),
      )

      const beforeTasks = db.prepare("SELECT * FROM runtime_task ORDER BY id").all()
      db.exec(await Bun.file(path.join(migrations, "20261225100000_runtime_session_map_engine/migration.sql")).text())
      db.exec(await Bun.file(path.join(migrations, "20261225110000_runtime_session_map_origin/migration.sql")).text())

      const rows = db
        .prepare("SELECT dsh_session_id, engine, origin FROM runtime_session_map ORDER BY dsh_session_id")
        .all() as Array<{ dsh_session_id: string; engine: string | null; origin: string | null }>
      expect(rows).toEqual([
        { dsh_session_id: "dsh_active", engine: "legacy", origin: null },
        { dsh_session_id: "dsh_empty", engine: "legacy", origin: null },
        { dsh_session_id: "dsh_history", engine: "legacy", origin: null },
        { dsh_session_id: "dsh_pending", engine: "legacy", origin: null },
      ])

      const afterTasks = db.prepare("SELECT * FROM runtime_task ORDER BY id").all()
      expect(afterTasks).toEqual(beforeTasks)
    } finally {
      db.close()
    }
  })
})
