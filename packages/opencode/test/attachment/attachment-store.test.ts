import { describe, expect, test } from "bun:test"
import { readdir, symlink, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "../fixture/fixture"
import { attachmentHash, attachmentStorageKey, createAttachmentStore } from "../../src/attachment/attachment-store"

describe("attachment blob store", () => {
  test("round trips binary and empty content and deduplicates concurrent writes", async () => {
    await using tmp = await tmpdir()
    const store = createAttachmentStore({ root: tmp.path })
    const bytes = Buffer.from([0, 255, 1, 200])
    const assets = await Promise.all(
      Array.from({ length: 20 }, () => createAttachmentStore({ root: tmp.path }).put(bytes)),
    )
    expect(new Set(assets.map((item) => item.id)).size).toBe(1)
    expect(await store.read(assets[0]!.id)).toEqual(bytes)
    expect(await readdir(path.dirname(await store.locate(assets[0]!.storage_key)))).toHaveLength(1)
    expect(await readdir(path.join(tmp.path, "temp"))).toEqual([])
    expect(await store.read((await store.put(new Uint8Array())).id)).toHaveLength(0)
  })

  test("owns input bytes while asynchronous filesystem writes are pending", async () => {
    await using tmp = await tmpdir()
    const store = createAttachmentStore({ root: tmp.path })
    const bytes = Buffer.from("original")
    const pending = store.put(bytes)
    bytes.fill(0)
    expect(await store.read((await pending).id)).toEqual(Buffer.from("original"))
  })

  test("limits size before writing and validates configuration", async () => {
    await using tmp = await tmpdir()
    const store = createAttachmentStore({ root: tmp.path, maxBytes: 2 })
    await expect(store.put(new Uint8Array(3))).rejects.toThrow("size limit")
    expect(await readdir(tmp.path)).toEqual([])
    expect(() => createAttachmentStore({ root: tmp.path, maxBytes: -1 })).toThrow("size limit")
    expect((await store.put(new Uint8Array(2))).size).toBe(2)
  })

  test("detects corruption and missing blobs without silently replacing them", async () => {
    await using tmp = await tmpdir()
    const store = createAttachmentStore({ root: tmp.path })
    const asset = await store.put(Buffer.from("original"))
    const filename = await store.locate(asset.storage_key)
    await writeFile(filename, "damaged")
    await expect(store.read(asset.id)).rejects.toThrow("integrity")
    await expect(store.put(Buffer.from("original"))).rejects.toThrow("integrity")
    await unlink(filename)
    await expect(store.read(asset.id)).rejects.toThrow()
  })

  test("rejects traversal, arbitrary IDs and mismatched shards", async () => {
    await using tmp = await tmpdir()
    const store = createAttachmentStore({ root: tmp.path })
    for (const value of ["../secret", "ast_../secret", "file:///etc/passwd", `ast_${"f".repeat(65)}`]) {
      expect(() => attachmentHash(value)).toThrow("asset ID")
      await expect(store.read(value)).rejects.toThrow("asset ID")
    }
    expect(() => attachmentStorageKey("../secret")).toThrow("SHA256")
    for (const value of ["../secret", `blobs/ff/${"a".repeat(64)}`, "blobs/aa/../secret"]) {
      await expect(store.locate(value)).rejects.toThrow("storage key")
    }
    expect(await readdir(tmp.path)).toEqual([])
  })

  test("rejects symlinked storage directories and blob files", async () => {
    await using tmp = await tmpdir()
    await using outside = await tmpdir()
    const store = createAttachmentStore({ root: tmp.path })
    await symlink(outside.path, path.join(tmp.path, "blobs"), process.platform === "win32" ? "junction" : "dir")
    await expect(store.put(Buffer.from("secret"))).rejects.toThrow("Unsafe")
    expect(await readdir(outside.path)).toEqual([])
    await unlink(path.join(tmp.path, "blobs"))
    const asset = await store.put(Buffer.from("safe"))
    const filename = await store.locate(asset.storage_key)
    await unlink(filename)
    await writeFile(path.join(outside.path, "secret"), "safe")
    await symlink(path.join(outside.path, "secret"), filename)
    await expect(store.read(asset.id)).rejects.toThrow("Unsafe")
  })
})
