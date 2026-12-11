import { expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { tmpdir } from "../fixture/fixture"
import { init } from "#db"
import { backupAttachmentDatabase } from "../../src/attachment/attachment-backup"
import { attachmentMaintenance } from "../../src/cli/cmd/attachment"

test("SQLite backup includes committed WAL data, verifies integrity, and never overwrites a snapshot", async () => {
  await using tmp = await tmpdir()
  const live = init(tmp.path + "/live.db")
  live.run(sql`PRAGMA journal_mode = WAL`)
  live.run(sql`CREATE TABLE fixture (id TEXT PRIMARY KEY, payload TEXT NOT NULL)`)
  live.run(sql`INSERT INTO fixture VALUES ('one','committed WAL content')`)
  const snapshot = tmp.path + "/snapshot.db"
  try {
    expect(await backupAttachmentDatabase(snapshot, live)).toMatchObject({ integrity: "ok", output: snapshot })
    const restored = init(snapshot)
    try {
      expect(restored.all(sql`SELECT payload FROM fixture`)).toEqual([{ payload: "committed WAL content" }])
    } finally {
      restored.$client.close()
    }
    live.run(sql`INSERT INTO fixture VALUES ('two','newer live record')`)
    await expect(backupAttachmentDatabase(snapshot, live)).rejects.toThrow()
    const unchanged = init(snapshot)
    try {
      expect(unchanged.all(sql`SELECT id FROM fixture`)).toEqual([{ id: "one" }])
    } finally {
      unchanged.$client.close()
    }
  } finally {
    live.$client.close()
  }
})

test("maintenance exposes persistent pause/resume state and validates destructive operation targets", async () => {
  await using tmp = await tmpdir()
  expect(await attachmentMaintenance("pause", { root: tmp.path })).toMatchObject({ paused: 1 })
  expect(await attachmentMaintenance("migrate", { root: tmp.path })).toMatchObject({
    batches: [{ paused: true, processed: 0 }],
  })
  expect(await attachmentMaintenance("resume", { root: tmp.path })).toMatchObject({ paused: 0 })
  expect(await attachmentMaintenance("status", { root: tmp.path })).toMatchObject({ root: tmp.path, paused: 0 })
  await expect(attachmentMaintenance("rollback")).rejects.toThrow("--part")
  await expect(attachmentMaintenance("restore")).rejects.toThrow("--asset")
  await expect(attachmentMaintenance("backup")).rejects.toThrow("--output")
  await expect(attachmentMaintenance("migrate", { batches: 0 })).rejects.toThrow("--batches")
  expect(await attachmentMaintenance("gc", { root: tmp.path })).toMatchObject({ dryRun: true })
})
