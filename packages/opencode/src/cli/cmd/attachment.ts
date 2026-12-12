import { and, eq, gt, sql } from "drizzle-orm"
import { cmd } from "./cmd"
import { Database } from "@/storage/db"
import { attachmentRoot } from "@/attachment/attachment-path"
import { createAttachmentMigration } from "@/attachment/attachment-migration"
import { createAttachmentGC } from "@/attachment/attachment-gc"
import { createAttachmentStore } from "@/attachment/attachment-store"
import { backupAttachmentDatabase } from "@/attachment/attachment-backup"
import { AttachmentMigrationTable } from "@/attachment/attachment-migration.sql"
import { AttachmentAssetTable } from "@/attachment/attachment.sql"
import { PartID, SessionID } from "@/session/schema"
import { scanAttachmentOrphans } from "@/attachment/attachment-audit"

const actions = [
  "status",
  "migrate",
  "pause",
  "resume",
  "retry",
  "rollback",
  "gc",
  "recover",
  "restore",
  "integrity",
  "backup",
  "scan",
] as const
export async function attachmentMaintenance(
  action: (typeof actions)[number],
  input: {
    session?: string
    part?: string
    asset?: string
    output?: string
    apply?: boolean
    batches?: number
    root?: string
  } = {},
) {
  const root = input.root ?? attachmentRoot()
  const migration = createAttachmentMigration({ root })
  const gc = createAttachmentGC({ root })
  if (action === "scan") return scanAttachmentOrphans(root)
  if (action === "backup") {
    if (!input.output) throw new Error("--output is required")
    return backupAttachmentDatabase(input.output)
  }
  if (action === "status")
    return {
      database: Database.Path,
      root,
      ...migration.state(),
      tracked: Database.use((db) =>
        db
          .select({ status: AttachmentMigrationTable.status, count: sql<number>`count(*)` })
          .from(AttachmentMigrationTable)
          .groupBy(AttachmentMigrationTable.status)
          .all(),
      ),
      failures: Database.use((db) =>
        db
          .select({ partID: AttachmentMigrationTable.part_id, error: AttachmentMigrationTable.error })
          .from(AttachmentMigrationTable)
          .where(sql`${AttachmentMigrationTable.status} = 'failed'`)
          .limit(100)
          .all(),
      ),
    }
  if (action === "pause") {
    migration.pause()
    return migration.state()
  }
  if (action === "resume") {
    migration.resume()
    return migration.state()
  }
  if (action === "retry") {
    migration.retry()
    return migration.state()
  }
  if (action === "rollback") {
    if (!input.part) throw new Error("--part is required")
    await migration.rollback(PartID.make(input.part))
    return { partID: input.part, restored: true }
  }
  if (action === "gc") return { dryRun: !input.apply, candidates: await gc.collect({ dryRun: !input.apply }) }
  if (action === "recover") return gc.recover()
  if (action === "restore") {
    if (!input.asset) throw new Error("--asset is required")
    await gc.restore(input.asset)
    return { assetID: input.asset, restored: true }
  }
  if (action === "integrity") {
    const store = createAttachmentStore({ root })
    const failures: { id: string; error: string }[] = []
    let cursor = ""
    let ready = 0
    while (true) {
      const assets = Database.use((db) =>
        db
          .select({ id: AttachmentAssetTable.id })
          .from(AttachmentAssetTable)
          .where(and(eq(AttachmentAssetTable.status, "ready"), gt(AttachmentAssetTable.id, cursor)))
          .orderBy(AttachmentAssetTable.id)
          .limit(100)
          .all(),
      )
      if (!assets.length) break
      for (const asset of assets) {
        await store.verify(asset.id).catch((error: unknown) => {
          failures.push({ id: asset.id, error: error instanceof Error ? error.message : String(error) })
        })
        ready++
      }
      cursor = assets[assets.length - 1]!.id
    }
    return { ready, failures }
  }
  const batches = input.batches ?? 1
  if (!Number.isSafeInteger(batches) || batches < 1 || batches > 1000)
    throw new Error("--batches must be between 1 and 1000")
  const results = []
  for (let index = 0; index < batches; index++) {
    const result = await migration.runBatch(input.session ? SessionID.make(input.session) : undefined)
    results.push(result)
    if (!result.processed || result.paused) break
  }
  return { batches: results }
}

export const AttachmentCommand = cmd({
  command: "attachment <action>",
  describe: "inspect, migrate, back up and recover attachment assets",
  builder: (yargs) =>
    yargs
      .positional("action", { choices: actions, demandOption: true })
      .option("session", { type: "string" })
      .option("part", { type: "string" })
      .option("asset", { type: "string" })
      .option("output", { type: "string" })
      .option("batches", { type: "number", default: 1 })
      .option("apply", {
        type: "boolean",
        default: false,
        describe: "move eligible managed blobs to recoverable quarantine",
      }),
  handler: async (args) => {
    console.log(JSON.stringify(await attachmentMaintenance(args.action, args), null, 2))
  },
})
