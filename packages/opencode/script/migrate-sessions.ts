#!/usr/bin/env bun
/**
 * Product entry for the history migration (M10-0-7).
 *
 * The migrator (`src/runtime/migrate-session.ts` / `migrate-batch.ts`) used to
 * be reachable from tests only. This script is the operator-facing entry: it
 * lists the in-tree sessions that have never entered DSH, migrates them one at
 * a time with progress output, and rolls a migrated session back.
 *
 * Source rows are never written: a migration only adds DSH-side artifacts
 * (event log, projection, shadow mapping), which is exactly what `--rollback`
 * removes again.
 *
 * Run it with the app closed: the script starts its own DSH child against the
 * same `dshHome`, and DSH allows one writer per session.
 */

import { sql } from "drizzle-orm"
import { existsSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Database } from "@/storage/db"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { SessionID as SessionIDSchema } from "@/session/schema"
import { ControlPlane } from "@/runtime/control"
import { exportSessionHistory } from "@/runtime/history-export"
import { inspectMigratedSession, migrateSessions, remigrateSession, rollbackSession } from "@/runtime/migrate-batch"
import { startDsh } from "@/runtime/process"
import { ensureProfile } from "@/runtime/profile"
import { RuntimeSessionMap } from "@/runtime/session-map"

const USAGE = `Usage: bun run script/migrate-sessions.ts [options]

Actions (default: --list)
  --list                 Show every in-tree session and its migration status
  --all                  Migrate every session that has never entered DSH
  --session <id>         Migrate one session (repeatable)
  --rollback <id>        Remove the DSH artifacts one migration created (repeatable)
  --remigrate            Re-migrate sessions an older migrator already imported
                         (backup -> rollback -> migrate again); needs --session or --all --yes

Options
  --yes                  Required by --all: confirms the batch
  --force                Allow re-migrating a session whose readable DSH log holds
                         messages the in-tree history does not have (they are backed
                         up first, but they are not restored into the new log)
  --dsh-home <path>      DSH home (default: $OPENCODE_RUNTIME_DSH_HOME)
  --dsh-bin <path>       DSH CLI entry (default: $OPENCODE_RUNTIME_DSH_BIN)
  --node-bin <path>      Node binary for the DSH child (default: $OPENCODE_RUNTIME_NODE_BIN, $OCTO_NODE_BIN)
  --profile <name>       DSH profile used for the migration child (default: $OPENCODE_RUNTIME_MIGRATE_PROFILE or octo-migrate)
  --help                 Show this text

Rollback
  A migration only adds DSH-side data; --rollback deletes the DSH event log
  directory, the projection cache entry, the shadow mapping and the read-model
  row of that session. The OctoAgent source rows are never touched, so a
  rolled-back session can simply be migrated again.

Re-migration (sessions that are already migrated)
  A session imported by a migrator that did not write a protected
  \`system/message\` head is NOT self-healing: after the next turn DSH appends its
  own system prompt and the stored log becomes unreadable on the following read
  ("stored log is corrupt: SessionFormatError: system/message requires a
  protected first surface head"). \`migrateSessions\` skips sessions already
  marked \`migrated\`, so such a session can only be fixed by rolling it back and
  migrating it again — that is what --remigrate does.

  Is a session affected? Either
    - restart the app and send one turn in that session: the error above means
      it is affected; or
    - read the DSH log: its FIRST surface event must be \`system/message\`.
      \`--remigrate\` classifies every target this way and skips the healthy ones.

  --remigrate never destroys data: the DSH artifacts are copied into
  <dsh-home>/octo-remigrate-backups/<timestamp>/<sessionID>/ before the rollback,
  the OctoAgent source rows are never written, and a failed re-migration leaves
  the session fully rolled back (no DSH log, no mapping, no projection) so it
  can simply be migrated again.
`

type CliOptions = {
  help: boolean
  list: boolean
  all: boolean
  yes: boolean
  remigrate: boolean
  force: boolean
  sessions: string[]
  rollback: string[]
  dshHome: string | undefined
  dshBin: string | undefined
  nodeBin: string | undefined
  profile: string
}

type SessionRow = {
  id: string
  title: string
  directory: string
  messages: number
  status: "migrated" | "runtime" | "empty" | "legacy"
}

function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    help: false,
    list: false,
    all: false,
    yes: false,
    remigrate: false,
    force: false,
    sessions: [],
    rollback: [],
    dshHome: process.env.OPENCODE_RUNTIME_DSH_HOME,
    dshBin: process.env.OPENCODE_RUNTIME_DSH_BIN,
    nodeBin: process.env.OPENCODE_RUNTIME_NODE_BIN ?? process.env.OCTO_NODE_BIN,
    profile: process.env.OPENCODE_RUNTIME_MIGRATE_PROFILE ?? "octo-migrate",
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    if (arg === "--help" || arg === "-h") options.help = true
    else if (arg === "--list") options.list = true
    else if (arg === "--all") options.all = true
    else if (arg === "--yes") options.yes = true
    else if (arg === "--remigrate") options.remigrate = true
    else if (arg === "--force") options.force = true
    else if (arg === "--session" || arg === "--rollback" || arg === "--dsh-home" || arg === "--dsh-bin" || arg === "--node-bin" || arg === "--profile") {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith("--")) throw new Error(`${arg} needs a value`)
      index += 1
      if (arg === "--session") options.sessions.push(value)
      else if (arg === "--rollback") options.rollback.push(value)
      else if (arg === "--dsh-home") options.dshHome = value
      else if (arg === "--dsh-bin") options.dshBin = value
      else if (arg === "--node-bin") options.nodeBin = value
      else options.profile = value
    } else throw new Error(`unknown option: ${arg}`)
  }
  return options
}

/** Directory that holds the OctoAgent DSH plugin packages. */
function pluginRoot(): string {
  const explicit = process.env.OPENCODE_RUNTIME_PLUGIN_ROOT
  if (explicit) return explicit
  let dir = import.meta.dir
  for (let depth = 0; depth < 10; depth++) {
    if (existsSync(path.join(dir, "packages", "octo-runtime"))) return path.join(dir, "packages")
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  throw new Error("cannot locate the OctoAgent DSH plugins: set OPENCODE_RUNTIME_PLUGIN_ROOT")
}

/** Every in-tree session with its message count and migration status. */
function readSessions(): SessionRow[] {
  const sessions = Database.use((db) => db.select().from(SessionTable).all())
  const counts = new Map(
    Database.use((db) =>
      db
        .select({ sessionID: MessageTable.session_id, total: sql<number>`count(*)`.as("total") })
        .from(MessageTable)
        .groupBy(MessageTable.session_id)
        .all(),
    ).map((row) => [row.sessionID, Number(row.total)]),
  )
  const mappings = new Map(RuntimeSessionMap.list().map((mapping) => [mapping.octoSessionID, mapping]))
  return sessions.map((session) => {
    const mapping = mappings.get(session.id)
    const messages = counts.get(session.id) ?? 0
    const status = mapping
      ? mapping.migrated
        ? "migrated"
        : "runtime"
      : messages === 0
        ? "empty"
        : "legacy"
    return { id: session.id, title: session.title, directory: session.directory, messages, status }
  })
}

function printSessions(rows: readonly SessionRow[]) {
  console.log(`database: ${Database.Path}`)
  console.log(`in-tree sessions: ${rows.length}`)
  for (const row of rows) {
    console.log(`  ${row.status.padEnd(8)} ${row.id}  messages=${row.messages}  ${row.title}`)
  }
  const legacy = rows.filter((row) => row.status === "legacy")
  console.log(`legacy sessions that can be migrated: ${legacy.length}`)
  const migrated = rows.filter((row) => row.status === "migrated")
  if (migrated.length > 0) {
    console.log(
      `already migrated: ${migrated.length} (a session an older migrator imported does not heal itself; ` +
        `run --remigrate --all --yes to roll it back and migrate it again)`,
    )
  }
}

async function runRollback(options: CliOptions): Promise<number> {
  if (!options.dshHome) {
    console.error("--rollback needs --dsh-home (or OPENCODE_RUNTIME_DSH_HOME)")
    return 2
  }
  let failed = false
  for (const id of options.rollback) {
    const mapping = RuntimeSessionMap.get(id) ?? RuntimeSessionMap.byOctoSession(id)
    if (!mapping) {
      console.log(`${id}: not a migrated session; nothing to roll back`)
      continue
    }
    if (!mapping.migrated) {
      // A runtime-native session was never created by a migration: deleting its
      // DSH log would destroy live history.
      console.error(`${id}: not created by a migration (runtime-native session); refusing to roll back`)
      failed = true
      continue
    }
    const outcome = await rollbackSession({ dshHome: options.dshHome, dshSessionID: mapping.dshSessionID })
    console.log(`${id}: rolled back (dsh log removed: ${outcome.removed}); migrate it again to restore it in DSH`)
  }
  return failed ? 1 : 0
}

async function runMigrate(options: CliOptions, rows: readonly SessionRow[]): Promise<number> {
  const requested = options.sessions.length > 0 ? rows.filter((row) => options.sessions.includes(row.id)) : rows.filter((row) => row.status === "legacy")
  const unknown = options.sessions.filter((id) => !rows.some((row) => row.id === id))
  for (const id of unknown) console.error(`${id}: no such in-tree session`)
  const targets = requested.filter((row) => row.status === "legacy")
  for (const row of requested.filter((row) => row.status !== "legacy")) {
    console.log(`${row.id}: skipped (${row.status})`)
  }
  if (unknown.length > 0) return 1
  if (targets.length === 0) {
    console.log("nothing to migrate")
    return 0
  }
  if (options.all && !options.yes) {
    printSessions(rows)
    console.log(`refusing to migrate ${targets.length} session(s) without --yes`)
    return 2
  }
  if (!options.dshHome || !options.dshBin) {
    console.error("migration needs --dsh-home and --dsh-bin (or OPENCODE_RUNTIME_DSH_HOME / OPENCODE_RUNTIME_DSH_BIN)")
    return 2
  }

  await ensureProfile({
    dshHome: options.dshHome,
    profile: options.profile,
    plugins: [{ name: "@octo-agent-ai/dsh-runtime-plugin", path: path.join(pluginRoot(), "octo-runtime") }],
  })

  const child = await startDsh({
    dshBin: options.dshBin,
    profile: options.profile,
    dshHome: options.dshHome,
    cwd: os.tmpdir(),
    ...(options.nodeBin === undefined ? {} : { nodeBin: options.nodeBin }),
  })

  const result = await migrateSessions(
    new ControlPlane(child.control),
    targets.map((row) => SessionIDSchema.make(row.id)),
    {
      onProgress: (done, total, sessionID) => {
        if (sessionID.length === 0) return
        console.log(`[${done + 1}/${total}] migrating ${sessionID}`)
      },
    },
  )
  await child.dispose()

  for (const id of result.migrated) console.log(`migrated ${id}`)
  for (const id of result.skipped) console.log(`skipped ${id} (already migrated)`)
  for (const failure of result.failed) console.error(`failed ${failure.sessionID}: ${failure.error}`)
  console.log(
    `done: migrated=${result.migrated.length} skipped=${result.skipped.length} failed=${result.failed.length}`,
  )
  console.log(`rollback one session with: bun run script/migrate-sessions.ts --rollback <sessionID> --dsh-home ${options.dshHome}`)
  return result.failed.length > 0 ? 1 : 0
}

async function runRemigrate(options: CliOptions, rows: readonly SessionRow[]): Promise<number> {
  const requested = options.sessions.length > 0 ? rows.filter((row) => options.sessions.includes(row.id)) : rows
  const unknown = options.sessions.filter((id) => !rows.some((row) => row.id === id))
  for (const id of unknown) console.error(`${id}: no such in-tree session`)
  if (unknown.length > 0) return 1
  if (options.sessions.length === 0 && !options.all) {
    printSessions(rows)
    console.log("--remigrate needs --session <id> or --all --yes")
    return 2
  }

  const targets = requested.filter((row) => row.status === "migrated")
  for (const row of requested.filter((row) => row.status !== "migrated")) {
    console.log(`${row.id}: skipped (${row.status}); --remigrate only touches sessions a migration created`)
  }
  if (targets.length === 0) {
    console.log("nothing to re-migrate")
    return 0
  }
  if (options.all && !options.yes) {
    printSessions(rows)
    console.log(`refusing to re-migrate ${targets.length} session(s) without --yes`)
    return 2
  }
  if (!options.dshHome || !options.dshBin) {
    console.error("re-migration needs --dsh-home and --dsh-bin (or OPENCODE_RUNTIME_DSH_HOME / OPENCODE_RUNTIME_DSH_BIN)")
    return 2
  }

  await ensureProfile({
    dshHome: options.dshHome,
    profile: options.profile,
    plugins: [{ name: "@octo-agent-ai/dsh-runtime-plugin", path: path.join(pluginRoot(), "octo-runtime") }],
  })
  const startChild = () =>
    startDsh({
      dshBin: options.dshBin!,
      profile: options.profile,
      dshHome: options.dshHome!,
      cwd: os.tmpdir(),
      ...(options.nodeBin === undefined ? {} : { nodeBin: options.nodeBin }),
    })
  const startChildOrReport = () =>
    startChild().catch((error: unknown) => {
      console.error(`cannot start the DSH child: ${error instanceof Error ? error.message : String(error)}`)
      console.error("nothing was rolled back; every session keeps its current state")
      return undefined
    })

  // Phase 1 — read-only inspection with a child of its own, so no DSH process
  // holds a session while the rollback deletes its log.
  const inspector = await startChildOrReport()
  if (!inspector) return 2
  const states = new Map<string, Awaited<ReturnType<typeof inspectMigratedSession>>>()
  try {
    const control = new ControlPlane(inspector.control)
    for (const row of targets) {
      const exported = exportSessionHistory(SessionIDSchema.make(row.id))
      const known = new Set(exported?.messages.map((message) => message.info.id) ?? [])
      states.set(row.id, await inspectMigratedSession(control, row.id, known))
    }
  } finally {
    await inspector.dispose()
  }

  // Phase 2 — decide. A healthy session is skipped (idempotent: re-running
  // changes nothing), and a session whose readable log holds messages the
  // in-tree history does not have is refused unless --force, because those
  // turns only exist in the DSH log this run would replace.
  const planned: SessionRow[] = []
  let refused = false
  for (const row of targets) {
    const state = states.get(row.id)!
    if (state.readable && state.protectedHead) {
      console.log(`${row.id}: already healthy (first surface event is system/message); nothing to re-migrate`)
      continue
    }
    if (state.readable && state.unknownMessageIDs.length > 0 && !options.force) {
      console.error(
        `${row.id}: its DSH log holds ${state.unknownMessageIDs.length} message(s) the in-tree history does not have ` +
          `(for example ${state.unknownMessageIDs[0]}); re-migrating would drop them from the session. ` +
          `They are backed up, but not restored — re-run with --force to proceed.`,
      )
      refused = true
      continue
    }
    if (state.readable && state.unknownMessageIDs.length > 0) {
      console.log(
        `${row.id}: --force given: ${state.unknownMessageIDs.length} message(s) only its DSH log has ` +
          `will be dropped from the session (kept in the backup)`,
      )
    }
    console.log(
      `${row.id}: needs re-migration (${
        state.readable
          ? "first surface event is not system/message"
          : `stored log is unreadable: ${state.error ?? "unknown error"}`
      })`,
    )
    planned.push(row)
  }
  if (refused) {
    console.error("refusing to re-migrate: nothing was rolled back, nothing was changed")
    return 1
  }
  if (planned.length === 0) {
    console.log(`done: re-migrated=0 skipped=${targets.length} failed=0`)
    return 0
  }

  // Phase 3 — backup, roll back and migrate again. The child is started before
  // the first rollback on purpose: when it cannot start, nothing was rolled back
  // and the sessions keep their current state.
  const backupRoot = path.join(options.dshHome, "octo-remigrate-backups", new Date().toISOString().replace(/[:.]/g, "-"))
  const child = await startChildOrReport()
  if (!child) return 2

  const control = new ControlPlane(child.control)
  const reMigrated: string[] = []
  const failed: Array<{ sessionID: string; error: string }> = []
  for (const [index, row] of planned.entries()) {
    console.log(`[${index + 1}/${planned.length}] re-migrating ${row.id}`)
    try {
      const result = await remigrateSession({
        control,
        sessionID: SessionIDSchema.make(row.id),
        dshHome: options.dshHome,
        backupRoot,
      })
      reMigrated.push(row.id)
      console.log(`${row.id}: re-migrated (events=${result.events} turns=${result.turns})${result.backup ? ` backup=${result.backup}` : ""}`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      failed.push({ sessionID: row.id, error: message })
      console.error(`${row.id}: failed: ${message}`)
      console.error(`${row.id}: left fully rolled back (no DSH log, no mapping, no projection); migrate it again with --session ${row.id}`)
    }
  }
  await child.dispose()

  console.log(`done: re-migrated=${reMigrated.length} skipped=${targets.length - planned.length} failed=${failed.length}`)
  if (reMigrated.length > 0) {
    console.log("verify each re-migrated session: restart the app and send one turn in it.")
    console.log(
      'it must answer without "stored log is corrupt: SessionFormatError: system/message requires a protected first surface head"',
    )
    console.log(`the previous DSH logs are kept in ${backupRoot}`)
  }
  return failed.length > 0 ? 1 : 0
}

async function main(): Promise<number> {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(USAGE)
    return 0
  }
  if (options.remigrate && options.rollback.length > 0) {
    console.error("--remigrate cannot be combined with --rollback")
    return 2
  }
  if (options.rollback.length > 0) return runRollback(options)

  const rows = readSessions()
  if (options.remigrate) return runRemigrate(options, rows)
  const migrating = options.all || options.sessions.length > 0
  if (!migrating || options.list) {
    printSessions(rows)
    if (!migrating) return 0
  }
  return runMigrate(options, rows)
}

process.exit(await main())
