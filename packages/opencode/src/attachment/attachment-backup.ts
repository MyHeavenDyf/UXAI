import path from "node:path"
import { mkdir, lstat, mkdtemp, chmod, link, rm } from "node:fs/promises"
import { sql } from "drizzle-orm"
import { Database } from "../storage/db"
import { init } from "#db"

/** SQLite itself creates a consistent snapshot, including committed WAL data. Never copy a live DB file. */
export async function backupAttachmentDatabase(output: string, source?: Database.TxOrDb) {
  if (!path.isAbsolute(output)) throw new Error("Backup output must be absolute")
  if (output === Database.Path) throw new Error("Backup cannot replace the active database")
  await mkdir(path.dirname(output), { recursive: true, mode: 0o700 })
  const temporary = await mkdtemp(path.join(path.dirname(output), ".octo-backup-"))
  const target = path.join(temporary, "snapshot.db")
  try {
    if (source) source.run(sql`VACUUM INTO ${target}`)
    if (!source) Database.use((db) => db.run(sql`VACUUM INTO ${target}`))
    const stat = await lstat(target)
    if (!stat.isFile() || stat.isSymbolicLink() || !stat.size) throw new Error("Invalid SQLite backup")
    const backup = init(target)
    try {
      const result = backup.all<{ integrity_check: string }>(sql`PRAGMA integrity_check`)
      if (result.length !== 1 || result[0]?.integrity_check !== "ok")
        throw new Error("SQLite backup integrity check failed")
    } finally {
      backup.$client.close()
    }
    await chmod(target, 0o600)
    // Same-directory hard link publishes atomically and refuses an existing output.
    await link(target, output)
    return { output, bytes: stat.size, integrity: "ok" }
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}
