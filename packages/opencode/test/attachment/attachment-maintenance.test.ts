import { expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { tmpdir } from "../fixture/fixture"
import { init } from "#db"
import { backupAttachmentDatabase } from "../../src/attachment/attachment-backup"
import { attachmentMaintenance } from "../../src/cli/cmd/attachment"
import { createAttachmentManager } from "../../src/attachment/attachment"
import { createAttachmentStore } from "../../src/attachment/attachment-store"
import { mkdir, symlink, unlink } from "node:fs/promises"
import { Database } from "../../src/storage/db"

test("orphan scan rejects linked roots and reports linked shards and blobs without reading outside bytes", async () => {
  await using tmp = await tmpdir()
  await using outside = await tmpdir()
  await using linked = await tmpdir()
  const external = outside.path + "/secret"
  await Bun.write(external, "outside bytes must remain untouched")
  await mkdir(tmp.path + "/blobs/aa", { recursive: true })
  await symlink(outside.path, tmp.path + "/blobs/bb", process.platform === "win32" ? "junction" : "dir")
  const hash = "aa" + "b".repeat(62)
  await symlink(external, tmp.path + "/blobs/aa/" + hash)
  await Bun.write(tmp.path + "/blobs/unexpected", "not a shard")
  const result = await attachmentMaintenance("scan", { root: tmp.path })
  expect(result).toMatchObject({ scanned: 0, orphans: [] })
  if (!("failures" in result) || !Array.isArray(result.failures)) throw new Error("Missing scan report")
  expect(
    result.failures
      .map((failure) => {
        if (!("path" in failure)) throw new Error("Invalid scan failure")
        return failure.path
      })
      .sort(),
  ).toEqual([`aa/${hash}`, "bb", "unexpected"].sort())
  expect(await Bun.file(external).text()).toBe("outside bytes must remain untouched")
  await symlink(outside.path, linked.path + "/blobs", process.platform === "win32" ? "junction" : "dir")
  await expect(attachmentMaintenance("scan", { root: linked.path })).rejects.toThrow("Unsafe attachment blob directory")
  expect(await Bun.file(external).text()).toBe("outside bytes must remain untouched")
})

test("orphan scan reports verified untracked blobs without deleting or registering them", async () => {
  await using tmp = await tmpdir()
  const store = createAttachmentStore({ root: tmp.path })
  expect(await attachmentMaintenance("scan", { root: tmp.path })).toMatchObject({ scanned: 0, orphans: [] })
  const orphan = await store.put(Buffer.from("untracked audit fixture"))
  const tracked = await createAttachmentManager({ root: tmp.path }).ingestBytes(
    Buffer.from("tracked audit fixture"),
    "text/plain",
  )
  expect(await attachmentMaintenance("scan", { root: tmp.path })).toEqual({
    scanned: 2,
    orphans: [orphan.id],
    failures: [],
  })
  expect(await store.read(orphan.id)).toEqual(Buffer.from("untracked audit fixture"))
  await Bun.write(await store.locate(orphan.storage_key), "damaged")
  const damaged = await attachmentMaintenance("scan", { root: tmp.path })
  expect(damaged).toMatchObject({ scanned: 2, orphans: [] })
  if (!("failures" in damaged) || !Array.isArray(damaged.failures)) throw new Error("Missing scan failures")
  expect(damaged.failures).toHaveLength(1)
  expect(await store.read(tracked.id)).toEqual(Buffer.from("tracked audit fixture"))
  Database.use((db) => db.run(sql`DELETE FROM attachment_asset WHERE id = ${tracked.id}`))
})

test("integrity reports corrupt and missing assets without stopping or rewriting user bytes", async () => {
  await using tmp = await tmpdir()
  const manager = createAttachmentManager({ root: tmp.path })
  const store = createAttachmentStore({ root: tmp.path })
  const good = await manager.ingestBytes(Buffer.from("good maintenance asset"), "text/plain")
  const corrupt = await manager.ingestBytes(Buffer.from("corrupt maintenance asset"), "text/plain")
  const missing = await manager.ingestBytes(Buffer.from("missing maintenance asset"), "text/plain")
  for (let index = 0; index < 101; index++)
    await manager.ingestBytes(Buffer.from(`paged integrity fixture ${index}`), "text/plain")
  const damaged = await store.locate(corrupt.storage_key)
  await Bun.write(damaged, "retain these damaged bytes for recovery")
  await unlink(await store.locate(missing.storage_key))
  const result = await attachmentMaintenance("integrity", { root: tmp.path })
  expect(result).toMatchObject({ ready: 104 })
  if (!("failures" in result) || !Array.isArray(result.failures)) throw new Error("Missing integrity report")
  expect(
    result.failures
      .map((failure) => {
        if (!("id" in failure)) throw new Error("Unexpected integrity failure shape")
        return failure.id
      })
      .sort(),
  ).toEqual([corrupt.id, missing.id].sort())
  expect(await store.read(good.id)).toEqual(Buffer.from("good maintenance asset"))
  expect(await Bun.file(damaged).text()).toBe("retain these damaged bytes for recovery")
  expect(await Bun.file(await store.locate(missing.storage_key)).exists()).toBe(false)
})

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
