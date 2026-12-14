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

  test("streams bounded chunks into a staged blob and only publishes after validation", async () => {
    await using tmp = await tmpdir()
    const store = createAttachmentStore({ root: tmp.path, maxBytes: 8 })
    const chunks = [Buffer.from("abc"), Buffer.from("defgh")]
    let index = 0
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const chunk = chunks[index++]
          if (chunk) controller.enqueue(chunk)
          else controller.close()
        },
      },
      { highWaterMark: 0 },
    )
    const staged = await store.stageStream(stream, (header) => expect(header).toEqual(Buffer.from("abcdefgh")))
    expect(staged.size).toBe(8)
    expect(await readdir(path.join(tmp.path, "blobs")).catch(() => [])).toEqual([])
    const published = await staged.publish()
    expect(await store.read(published.id)).toEqual(Buffer.from("abcdefgh"))
    await staged.discard()
    expect(await readdir(path.join(tmp.path, "temp"))).toEqual([])

    const tooLarge = new ReadableStream<Uint8Array>({ start: (controller) => controller.enqueue(Buffer.alloc(9)) })
    await expect(store.stageStream(tooLarge, () => undefined)).rejects.toThrow("size limit")
    expect(await readdir(path.join(tmp.path, "temp"))).toEqual([])

    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("network lost"))
      },
    })
    await expect(store.stageStream(broken, () => undefined)).rejects.toThrow("request stream failed")
    const abort = new AbortController()
    let cancelled = false
    const waiting = new ReadableStream<Uint8Array>(
      {
        cancel() {
          cancelled = true
        },
      },
      { highWaterMark: 0 },
    )
    const uploading = store.stageStream(waiting, () => undefined, abort.signal)
    abort.abort()
    await expect(uploading).rejects.toThrow("aborted")
    expect(cancelled).toBe(true)
    expect(await readdir(path.join(tmp.path, "temp"))).toEqual([])

    const invalid = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from("bad"))
        controller.close()
      },
    })
    await expect(
      store.stageStream(invalid, () => {
        throw new Error("invalid header")
      }),
    ).rejects.toThrow("invalid header")
    expect(await readdir(path.join(tmp.path, "temp"))).toEqual([])
  })

  test("verified streams emit bounded binary blocks and serve ranges from the opened file", async () => {
    await using tmp = await tmpdir()
    const store = createAttachmentStore({ root: tmp.path })
    const bytes = Buffer.alloc(256 * 1024 + 17)
    for (const index of bytes.keys()) bytes[index] = index % 251
    const asset = await store.put(bytes)
    const opened = await store.openRead(asset.id)
    expect(opened.size).toBe(bytes.length)
    const reader = opened.stream().getReader()
    const chunks: Uint8Array[] = []
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      expect(chunk.value.length).toBeLessThanOrEqual(64 * 1024)
      chunks.push(chunk.value)
    }
    expect(Buffer.concat(chunks)).toEqual(bytes)
    await opened.close()
    const range = await store.openRead(asset.id)
    // The verified file descriptor remains valid if GC moves its path before delivery.
    await store.quarantine(asset.id)
    expect(new Uint8Array(await new Response(range.stream(65000, 140000)).arrayBuffer())).toEqual(
      new Uint8Array(bytes.subarray(65000, 140000)),
    )
    await store.restore(asset.id)
  })

  test("stream cancellation and no-body responses release their handles; empty streams close", async () => {
    await using tmp = await tmpdir()
    const store = createAttachmentStore({ root: tmp.path })
    const asset = await store.put(Buffer.alloc(256 * 1024))
    const opened = await store.openRead(asset.id)
    const reader = opened.stream().getReader()
    expect((await reader.read()).done).toBe(false)
    await reader.cancel()
    expect(() => opened.stream()).toThrow("consumed")
    const head = await store.openRead(asset.id)
    await head.close()
    expect(() => head.stream()).toThrow("consumed")
    const empty = await store.openRead((await store.put(new Uint8Array())).id)
    expect(await new Response(empty.stream()).text()).toBe("")
    expect(() => empty.stream()).toThrow("consumed")
    const invalid = await store.openRead(asset.id)
    expect(() => invalid.stream(-1, 2)).toThrow("range")
    await invalid.close()
  })

  test("limits size before writing and validates configuration", async () => {
    await using tmp = await tmpdir()
    const store = createAttachmentStore({ root: tmp.path, maxBytes: 2 })
    await expect(store.put(new Uint8Array(3))).rejects.toThrow("size limit")
    expect(await readdir(tmp.path)).toEqual([])
    expect(() => createAttachmentStore({ root: tmp.path, maxBytes: -1 })).toThrow("size limit")
    expect((await store.put(new Uint8Array(2))).size).toBe(2)
    const large = await createAttachmentStore({ root: tmp.path }).put(Buffer.alloc(3))
    await expect(store.read(large.id)).rejects.toThrow("size limit")
    await expect(store.verify(large.id)).rejects.toThrow("size limit")
    await expect(store.openRead(large.id)).rejects.toThrow("size limit")
  })

  test("detects corruption and missing blobs without silently replacing them", async () => {
    await using tmp = await tmpdir()
    const store = createAttachmentStore({ root: tmp.path })
    const asset = await store.put(Buffer.from("original"))
    const filename = await store.locate(asset.storage_key)
    await writeFile(filename, "damaged")
    await expect(store.read(asset.id)).rejects.toThrow("integrity")
    await expect(store.openRead(asset.id)).rejects.toThrow("integrity")
    await expect(store.put(Buffer.from("original"))).rejects.toThrow("integrity")
    await unlink(filename)
    await expect(store.read(asset.id)).rejects.toThrow()
    await expect(store.openRead(asset.id)).rejects.toThrow()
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
    await expect(store.openRead(asset.id)).rejects.toThrow("Unsafe")
    await expect(store.verify(asset.id)).rejects.toThrow("Unsafe")
  })
})
