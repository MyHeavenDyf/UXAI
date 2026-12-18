import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readdir } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const DSH_BIN = process.env.OCTO_DSH_BIN
const PROFILE = "octo-migrate-cli-test"
const REPO_PACKAGE = path.resolve(import.meta.dirname, "../..")

/**
 * The CLI runs in its own process, so the fixture database is seeded with a
 * raw `bun:sqlite` handle instead of `src/storage/db`: the test process has
 * already frozen its own database path through `test/preload.ts`.
 */
describe("migrate-sessions CLI entry", () => {
  let root: string
  let dbPath: string
  let dshHome: string
  let workspace: string
  let legacySessionId: string
  let emptySessionId: string

  const runCli = async (args: string[]) => {
    const child = Bun.spawn([process.execPath, "run", path.join(REPO_PACKAGE, "script/migrate-sessions.ts"), ...args], {
      cwd: REPO_PACKAGE,
      env: {
        ...process.env,
        XDG_DATA_HOME: path.join(root, "isolated", "data"),
        XDG_CONFIG_HOME: path.join(root, "isolated", "config"),
        XDG_STATE_HOME: path.join(root, "isolated", "state"),
        XDG_CACHE_HOME: path.join(root, "isolated", "cache"),
        OPENCODE_TEST_HOME: path.join(root, "isolated", "home"),
        OPENCODE_DB: dbPath,
        OPENCODE_RUNTIME_MIGRATE_PROFILE: PROFILE,
      },
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    return { stdout, stderr, exitCode }
  }

  const query = (sql: string, params: unknown[] = []) => {
    const db = new Database(dbPath, { readonly: true })
    const rows = db.query(sql).all(...(params as never[]))
    db.close()
    return rows as Array<Record<string, unknown>>
  }

  const dshLogExists = async (sessionID: string) => {
    const sessionsRoot = path.join(dshHome, "sessions")
    if (!existsSync(sessionsRoot)) return false
    for (const entry of await readdir(sessionsRoot)) {
      if (existsSync(path.join(sessionsRoot, entry, sessionID))) return true
    }
    return false
  }

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "octo-migrate-cli-"))
    for (const dir of ["data", "config", "state", "cache", "home"]) {
      await mkdir(path.join(root, "isolated", dir), { recursive: true })
    }
    dbPath = path.join(root, "isolated", "data", "opencode.db")
    dshHome = path.join(root, "dsh-home")
    workspace = path.join(root, "ws")
    await mkdir(workspace, { recursive: true })
    legacySessionId = `ses_cli_${Date.now().toString(36)}`
    emptySessionId = `ses_cli_empty_${Date.now().toString(36)}`

    // The first run creates the isolated database and applies its migrations.
    const bootstrap = await runCli(["--list", "--dsh-home", dshHome])
    expect(bootstrap.exitCode).toBe(0)

    const db = new Database(dbPath)
    db.run(
      `INSERT INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES (?, ?, ?, ?, ?)`,
      ["legacy-project", workspace, 1, 1, "[]"],
    )
    db.run(
      `INSERT INTO session (id, project_id, slug, directory, title, version, agent, time_created, time_updated)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [legacySessionId, "legacy-project", "legacy", workspace, "CLI 历史会话", "old", "octo_make", 1000, 2000],
    )
    db.run(
      `INSERT INTO session (id, project_id, slug, directory, title, version, agent, time_created, time_updated)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [emptySessionId, "legacy-project", "legacy-empty", workspace, "空会话", "old", "octo_make", 1200, 2200],
    )
    db.run(
      `INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)`,
      ["msg_cli_user", legacySessionId, 1000, 1000, JSON.stringify({ role: "user", time: { created: 1000 } })],
    )
    db.run(
      `INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)`,
      ["prt_cli_user", "msg_cli_user", legacySessionId, 1000, 1000, JSON.stringify({ type: "text", text: "历史问题" })],
    )
    db.run(
      `INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)`,
      [
        "msg_cli_asst",
        legacySessionId,
        1100,
        1100,
        JSON.stringify({ role: "assistant", time: { created: 1100 }, providerID: "octo-test", modelID: "test-model" }),
      ],
    )
    db.run(
      `INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)`,
      ["prt_cli_asst", "msg_cli_asst", legacySessionId, 1100, 1100, JSON.stringify({ type: "text", text: "历史回答" })],
    )
    db.close()
  }, 120_000)

  afterAll(async () => {
    // The isolated fixture lives in a temp directory; nothing outside it is touched.
  })

  test("lists legacy in-tree sessions without starting a runtime", async () => {
    const result = await runCli(["--list", "--dsh-home", dshHome])
    expect(result.stderr).not.toContain("Module not found")
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain(legacySessionId)
    expect(result.stdout).toContain("legacy")
    // An empty session is reported but never offered for migration.
    expect(result.stdout).toContain(emptySessionId)
    expect(result.stdout).toContain("empty")
    expect(await dshLogExists(legacySessionId)).toBe(false)
  }, 120_000)

  test("refuses --all without --yes and migrates nothing", async () => {
    const result = await runCli(["--all", "--dsh-home", dshHome, "--dsh-bin", DSH_BIN ?? "missing"])
    expect(result.exitCode).toBe(2)
    expect(result.stdout).toContain("--yes")
    expect(query(`SELECT dsh_session_id FROM runtime_session_map WHERE octo_session_id = ?`, [legacySessionId])).toEqual([])
  }, 120_000)

  test.skipIf(DSH_BIN === undefined)(
    "migrates one legacy session through the CLI and rolls it back",
    async () => {
      const migrate = await runCli([
        "--all",
        "--yes",
        "--dsh-home",
        dshHome,
        "--dsh-bin",
        DSH_BIN!,
        "--node-bin",
        process.env.OCTO_NODE_BIN ?? "node",
      ])
      expect(migrate.stderr).not.toContain("Module not found")
      expect(migrate.exitCode).toBe(0)
      expect(migrate.stdout).toContain("[1/1]")
      expect(migrate.stdout).toContain(legacySessionId)
      expect(migrate.stdout).toContain("--rollback")

      const mapping = query(`SELECT migrated FROM runtime_session_map WHERE dsh_session_id = ?`, [legacySessionId])
      expect(mapping).toEqual([{ migrated: 1 }])
      const projection = query(`SELECT message_count FROM runtime_session_projection WHERE dsh_session_id = ?`, [
        legacySessionId,
      ])
      expect(projection).toEqual([{ message_count: 2 }])
      expect(await dshLogExists(legacySessionId)).toBe(true)
      // The empty session is never migrated.
      expect(query(`SELECT dsh_session_id FROM runtime_session_map WHERE octo_session_id = ?`, [emptySessionId])).toEqual([])
      // The source rows are untouched by the migration.
      expect(query(`SELECT id FROM message WHERE session_id = ?`, [legacySessionId])).toHaveLength(2)

      const rollback = await runCli(["--rollback", legacySessionId, "--dsh-home", dshHome])
      expect(rollback.exitCode).toBe(0)
      expect(query(`SELECT dsh_session_id FROM runtime_session_map WHERE dsh_session_id = ?`, [legacySessionId])).toEqual([])
      expect(
        query(`SELECT dsh_session_id FROM runtime_session_projection WHERE dsh_session_id = ?`, [legacySessionId]),
      ).toEqual([])
      expect(await dshLogExists(legacySessionId)).toBe(false)
      // Rollback never touches the OctoAgent source rows.
      expect(query(`SELECT id FROM message WHERE session_id = ?`, [legacySessionId])).toHaveLength(2)

      // A second rollback is refused instead of deleting anything else.
      const again = await runCli(["--rollback", legacySessionId, "--dsh-home", dshHome])
      expect(again.exitCode).toBe(0)
      expect(again.stdout).toContain("nothing to roll back")
    },
    300_000,
  )
})
