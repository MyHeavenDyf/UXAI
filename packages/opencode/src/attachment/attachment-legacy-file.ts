import { constants } from "node:fs"
import { lstat, open } from "node:fs/promises"
import { fileURLToPath } from "node:url"

/** Local legacy references are read only from regular files, bounded before allocation. */
async function legacyAttachmentFile(value: string) {
  const url = new URL(value)
  if (url.protocol !== "file:" || (url.hostname && url.hostname !== "localhost") || url.search || url.hash)
    throw new Error("Unsupported legacy attachment file URL")
  const filename = fileURLToPath(url)
  const link = await lstat(filename)
  if (!link.isFile() || link.isSymbolicLink()) throw new Error("Legacy attachment is not a regular file")
  return { filename, size: link.size }
}

export async function legacyAttachmentSize(value: string) {
  return (await legacyAttachmentFile(value)).size
}

export async function readLegacyAttachmentFile(value: string, maxBytes: number) {
  const { filename } = await legacyAttachmentFile(value)
  const handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > maxBytes) throw new Error("Legacy attachment exceeds size limit")
    const bytes = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      const read = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (!read.bytesRead) throw new Error("Legacy attachment changed during read")
      offset += read.bytesRead
    }
    const after = await handle.stat()
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs)
      throw new Error("Legacy attachment changed during read")
    return bytes
  } finally {
    await handle.close()
  }
}
