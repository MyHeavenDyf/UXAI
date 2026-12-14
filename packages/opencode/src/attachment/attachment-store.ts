import { createHash, randomUUID } from "node:crypto"
import { link, lstat, mkdir, open, readFile, realpath, rename, unlink } from "node:fs/promises"
import path from "node:path"
import { constants, createReadStream } from "node:fs"

export class AttachmentStreamReadError extends Error {
  constructor(cause: unknown) {
    super("Attachment request stream failed", { cause })
  }
}

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const hashPattern = /^[a-f0-9]{64}$/
async function fileDigest(filename: string) {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(filename)) hash.update(chunk)
  return hash.digest("hex")
}

export function attachmentStorageKey(sha256: string) {
  if (!hashPattern.test(sha256)) throw new Error("Invalid attachment SHA256")
  return `blobs/${sha256.slice(0, 2)}/${sha256}`
}

export function attachmentHash(assetID: string) {
  if (!/^ast_[a-f0-9]{64}$/.test(assetID)) throw new Error("Invalid attachment asset ID")
  return assetID.slice(4)
}

/** Content-addressed binary storage. Database references must only be published after put succeeds. */
export function createAttachmentStore(input: { root: string; maxBytes?: number }) {
  const root = path.resolve(input.root)
  const maxBytes = input.maxBytes ?? 100 * 1024 * 1024
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error("Invalid attachment size limit")

  // Resolve every managed directory before touching files: symlinked shards must not escape the store.
  const directory = async (relative: string) => {
    await mkdir(root, { recursive: true, mode: 0o700 })
    const base = await realpath(root)
    const segments = relative.split("/")
    for (const index of segments.keys()) {
      const target = path.join(base, ...segments.slice(0, index + 1))
      await mkdir(target, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error
      })
      const stat = await lstat(target)
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe attachment storage directory")
    }
    return path.join(base, ...segments)
  }

  const locate = async (storageKey: string) => {
    const match = /^blobs\/([a-f0-9]{2})\/([a-f0-9]{64})$/.exec(storageKey)
    if (!match || match[1] !== match[2]!.slice(0, 2)) throw new Error("Invalid attachment storage key")
    return path.join(await directory(`blobs/${match[1]}`), match[2]!)
  }

  const read = async (assetID: string) => {
    const sha256 = attachmentHash(assetID)
    const filename = await locate(attachmentStorageKey(sha256))
    const link = await lstat(filename)
    if (!link.isFile() || link.isSymbolicLink()) throw new Error("Unsafe attachment blob")
    const handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const stat = await handle.stat()
      if (!stat.isFile()) throw new Error("Unsafe attachment blob")
      if (stat.size > maxBytes) throw new Error("Attachment exceeds size limit")
      const bytes = Buffer.alloc(stat.size)
      let offset = 0
      while (offset < bytes.length) {
        const chunk = await handle.read(bytes, offset, bytes.length - offset, offset)
        if (!chunk.bytesRead) throw new Error("Attachment changed during read")
        offset += chunk.bytesRead
      }
      const after = await handle.stat()
      if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || digest(bytes) !== sha256)
        throw new Error(`Attachment integrity check failed: ${assetID}`)
      return bytes
    } finally {
      await handle.close()
    }
  }
  const verify = async (assetID: string) => {
    const content = await openRead(assetID)
    await content.close()
  }

  // Verify and stream from the same open file, so a concurrent rename cannot change the response.
  const openRead = async (assetID: string) => {
    const hash = attachmentHash(assetID)
    const filename = await locate(attachmentStorageKey(hash))
    const link = await lstat(filename)
    if (!link.isFile() || link.isSymbolicLink()) throw new Error("Unsafe attachment blob")
    const handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    let closed = false
    let started = false
    const close = async () => {
      if (closed) return
      closed = true
      await handle.close()
    }
    try {
      const stat = await handle.stat()
      if (!stat.isFile()) throw new Error("Unsafe attachment blob")
      if (stat.size > maxBytes) throw new Error("Attachment exceeds size limit")
      const digest = createHash("sha256")
      const block = Buffer.allocUnsafe(64 * 1024)
      let verified = 0
      while (verified < stat.size) {
        const chunk = await handle.read(block, 0, Math.min(block.length, stat.size - verified), verified)
        if (!chunk.bytesRead) throw new Error("Attachment changed during verification")
        digest.update(block.subarray(0, chunk.bytesRead))
        verified += chunk.bytesRead
      }
      const after = await handle.stat()
      if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || digest.digest("hex") !== hash)
        throw new Error(`Attachment integrity check failed: ${assetID}`)
      const stream = (start = 0, end = stat.size) => {
        if (closed || started) throw new Error("Attachment read handle already consumed")
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > stat.size)
          throw new Error("Invalid attachment byte range")
        started = true
        let offset = start
        return new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              if (offset >= end) {
                await close()
                controller.close()
                return
              }
              const block = Buffer.allocUnsafe(Math.min(64 * 1024, end - offset))
              const chunk = await handle.read(block, 0, block.length, offset)
              if (!chunk.bytesRead) throw new Error("Attachment changed during response")
              offset += chunk.bytesRead
              controller.enqueue(block.subarray(0, chunk.bytesRead))
              if (offset >= end) {
                await close()
                controller.close()
              }
            } catch (error) {
              await close()
              controller.error(error)
            }
          },
          cancel: close,
        })
      }
      return { size: stat.size, stream, close }
    } catch (error) {
      await close()
      throw error
    }
  }

  const put = async (value: Uint8Array) => {
    if (value.byteLength > maxBytes) throw new Error("Attachment exceeds size limit")
    // Own the bytes across await boundaries; callers may reuse or mutate their input buffer.
    const bytes = Buffer.from(value)
    const sha256 = digest(bytes)
    const id = `ast_${sha256}`
    const storage_key = attachmentStorageKey(sha256)
    const filename = await locate(storage_key)
    const existing = await lstat(filename).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
      return undefined
    })
    if (existing) {
      await verify(id)
      return { id, sha256, storage_key, size: bytes.byteLength }
    }
    const temporary = path.join(await directory("temp"), randomUUID())
    try {
      const handle = await open(temporary, "wx", 0o600)
      try {
        await handle.writeFile(bytes)
        await handle.sync()
      } finally {
        await handle.close()
      }
      if ((await fileDigest(temporary)) !== sha256) throw new Error("Attachment temporary write integrity failure")
      await rename(temporary, filename).catch(async (error: NodeJS.ErrnoException) => {
        // Windows can reject replacing an already-created destination during a concurrent put.
        if (error.code !== "EEXIST" && error.code !== "EPERM") throw error
        await verify(id)
      })
      await verify(id)
      return { id, sha256, storage_key, size: bytes.byteLength }
    } finally {
      await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error
      })
    }
  }

  const stageStream = async (
    stream: ReadableStream<Uint8Array>,
    validate: (header: Uint8Array) => unknown,
    signal?: AbortSignal,
  ) => {
    const temporary = path.join(await directory("temp"), randomUUID())
    const reader = stream.getReader()
    const hash = createHash("sha256")
    const header: Uint8Array[] = []
    let headerSize = 0
    let size = 0
    const abort = () => void reader.cancel().catch(() => undefined)
    signal?.addEventListener("abort", abort, { once: true })
    try {
      const handle = await open(temporary, "wx", 0o600)
      try {
        while (true) {
          if (signal?.aborted) throw new Error("Attachment upload aborted")
          const chunk = await reader.read().catch((error: unknown) => {
            throw new AttachmentStreamReadError(error)
          })
          if (signal?.aborted) throw new Error("Attachment upload aborted")
          if (chunk.done) break
          size += chunk.value.byteLength
          if (size > maxBytes) throw new Error("Attachment exceeds size limit")
          hash.update(chunk.value)
          if (headerSize < 16) {
            const part = chunk.value.subarray(0, 16 - headerSize)
            header.push(Buffer.from(part))
            headerSize += part.byteLength
          }
          let offset = 0
          while (offset < chunk.value.byteLength) {
            const written = await handle.write(chunk.value, offset, chunk.value.byteLength - offset)
            if (!written.bytesWritten) throw new Error("Attachment temporary write failed")
            offset += written.bytesWritten
          }
        }
        await handle.sync()
      } finally {
        await handle.close()
      }
      validate(Buffer.concat(header, headerSize))
      const sha256 = hash.digest("hex")
      const id = `ast_${sha256}`
      const storage_key = attachmentStorageKey(sha256)
      return {
        id,
        sha256,
        storage_key,
        size,
        publish: async () => {
          const filename = await locate(storage_key)
          const existing = await lstat(filename).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error
            return undefined
          })
          if (existing) {
            await verify(id)
            return { id, sha256, storage_key, size }
          }
          await link(temporary, filename).catch(async (error: NodeJS.ErrnoException) => {
            if (error.code !== "EEXIST" && error.code !== "EPERM") throw error
            await verify(id)
          })
          await verify(id)
          return { id, sha256, storage_key, size }
        },
        discard: async () => {
          await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error
          })
        },
      }
    } catch (error) {
      await unlink(temporary).catch((cleanupError: NodeJS.ErrnoException) => {
        if (cleanupError.code !== "ENOENT") throw cleanupError
      })
      throw error
    } finally {
      signal?.removeEventListener("abort", abort)
      await reader.cancel().catch(() => undefined)
      reader.releaseLock()
    }
  }

  const quarantine = async (assetID: string) => {
    const hash = attachmentHash(assetID)
    await verify(assetID)
    await rename(await locate(attachmentStorageKey(hash)), path.join(await directory("migration/quarantine"), hash))
  }
  const restore = async (assetID: string) => {
    const hash = attachmentHash(assetID)
    const source = path.join(await directory("migration/quarantine"), hash)
    const stat = await lstat(source)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes)
      throw new Error("Unsafe quarantined attachment")
    if (digest(await readFile(source)) !== hash) throw new Error("Quarantined attachment integrity failure")
    await rename(source, await locate(attachmentStorageKey(hash)))
    await read(assetID)
  }
  return { put, stageStream, read, openRead, verify, locate, quarantine, restore, maxBytes }
}
