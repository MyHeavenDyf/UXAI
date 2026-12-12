import { lstat, opendir } from "node:fs/promises"
import path from "node:path"
import { eq } from "drizzle-orm"
import { Flock } from "@opencode-ai/core/util/flock"
import { Database } from "../storage/db"
import { AttachmentAssetTable } from "./attachment.sql"
import { createAttachmentStore } from "./attachment-store"

/** Read-only inventory of managed blobs without metadata. Never follows links or deletes bytes. */
export function scanAttachmentOrphans(root: string) {
  return Flock.withLock(`attachment-gc:${Database.Path}`, async () => {
    const base = path.join(root, "blobs")
    const stat = await lstat(base).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
      return undefined
    })
    const orphans: string[] = []
    const failures: { path: string; error: string }[] = []
    if (!stat) return { scanned: 0, orphans, failures }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe attachment blob directory")
    const store = createAttachmentStore({ root })
    let scanned = 0
    for await (const shard of await opendir(base)) {
      if (!/^[a-f0-9]{2}$/.test(shard.name) || !shard.isDirectory() || shard.isSymbolicLink()) {
        failures.push({ path: shard.name, error: "Unexpected attachment shard" })
        continue
      }
      for await (const file of await opendir(path.join(base, shard.name))) {
        const relative = `${shard.name}/${file.name}`
        if (
          !/^[a-f0-9]{64}$/.test(file.name) ||
          !file.name.startsWith(shard.name) ||
          !file.isFile() ||
          file.isSymbolicLink()
        ) {
          failures.push({ path: relative, error: "Unexpected attachment blob" })
          continue
        }
        scanned++
        const id = `ast_${file.name}`
        if (
          Database.use((db) =>
            db
              .select({ id: AttachmentAssetTable.id })
              .from(AttachmentAssetTable)
              .where(eq(AttachmentAssetTable.id, id))
              .get(),
          )
        )
          continue
        try {
          await store.verify(id)
          orphans.push(id)
        } catch (error) {
          failures.push({ path: relative, error: error instanceof Error ? error.message : String(error) })
        }
      }
    }
    return { scanned, orphans, failures }
  })
}
