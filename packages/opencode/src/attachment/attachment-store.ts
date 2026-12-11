import { createHash, randomUUID } from "node:crypto"
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from "node:fs/promises"
import path from "node:path"
import { createReadStream } from "node:fs"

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
    const stat = await lstat(filename)
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Unsafe attachment blob")
    if (stat.size > maxBytes) throw new Error("Attachment exceeds size limit")
    const bytes = await readFile(filename)
    if (digest(bytes) !== sha256) throw new Error(`Attachment integrity check failed: ${assetID}`)
    return bytes
  }
  const verify = async (assetID: string) => {
    const hash = attachmentHash(assetID)
    const filename = await locate(attachmentStorageKey(hash))
    const stat = await lstat(filename)
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Unsafe attachment blob")
    if (stat.size > maxBytes) throw new Error("Attachment exceeds size limit")
    if ((await fileDigest(filename)) !== hash) throw new Error(`Attachment integrity check failed: ${assetID}`)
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

  const quarantine = async (assetID: string) => {
    const hash = attachmentHash(assetID)
    await read(assetID)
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
  return { put, read, verify, locate, quarantine, restore, maxBytes }
}
