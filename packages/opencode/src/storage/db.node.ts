import { DatabaseSync } from "node:sqlite"
import { drizzle } from "drizzle-orm/node-sqlite"
import { migrate as drizzleMigrate } from "drizzle-orm/node-sqlite/migrator"
import { MCPDiagnostics } from "../mcp/diagnostics.ts"

class DiagnosticDatabase extends DatabaseSync {
  override prepare(sql: string) {
    try {
      return super.prepare(sql)
    } catch (error) {
      MCPDiagnostics.sqliteError("sqlite.prepare.error", error)
      throw error
    }
  }

  override exec(sql: string) {
    try {
      return super.exec(sql)
    } catch (error) {
      MCPDiagnostics.sqliteError("sqlite.exec.error", error)
      throw error
    }
  }
}

export function init(path: string) {
  const sqlite = process.env.OCTO_DIAGNOSTICS_DIR?.trim() ? new DiagnosticDatabase(path) : new DatabaseSync(path)
  const db = drizzle({ client: sqlite })
  return db
}

type JournalEntry = { sql: string; timestamp: number; name: string }

export function migrate(
  db: ReturnType<typeof drizzle>,
  config: JournalEntry[] | { migrationsFolder: string },
) {
  if (Array.isArray(config)) {
    const migrations = config.map((d) => ({
      sql: d.sql.split("--> statement-breakpoint"),
      folderMillis: d.timestamp,
      hash: "",
      bps: true,
      name: d.name,
    }))
    const anyDb = db as any
    return anyDb.dialect.migrate(migrations, anyDb.session, {})
  }
  return drizzleMigrate(db, config)
}
