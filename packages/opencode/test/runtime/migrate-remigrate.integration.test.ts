import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { createServer, type Server } from "node:http"
import { existsSync } from "node:fs"
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * R-137: a session an **older** migrator imported (one that wrote no protected
 * `system/message` head) does not heal itself — the next turn DSH runs appends
 * its own system prompt and the stored log becomes unreadable on the following
 * read. `migrateSessions` skips sessions already marked `migrated`, so the only
 * fix used to be a manual `--rollback` followed by a migration.
 *
 * These tests drive the product CLI (`script/migrate-sessions.ts --remigrate`)
 * against a real DSH child and then verify, with the real product runtime and a
 * local stub provider, that the re-migrated session survives runtime restarts.
 *
 * The "old migrator" is reproduced faithfully: the OctoAgent DSH plugin is
 * copied into the fixture and the protected-head block is removed from the
 * copy, which is exactly the code that produced the broken logs in production.
 *
 * No mocks, no real user data: everything lives in a temporary directory.
 */

const DSH_BIN = process.env.OCTO_DSH_BIN
const REPO_PACKAGE = path.resolve(import.meta.dirname, "../..")
const PROVIDER = "octo-remigrate"
const MODEL = "remigrate-model"
const OLD_PROFILE = "octo-remigrate-old"
const NEW_PROFILE = "octo-remigrate-new"
const SURFACE_TYPES = new Set(["system/message", "developer/message", "user/message", "assistant/message", "tool/result"])

const describeRemigrate = DSH_BIN ? describe : describe.skip

describeRemigrate("re-migrating sessions an older migrator imported", () => {
  let root: string
  let dbPath: string
  let dshHome: string
  let workspace: string
  let oldPluginRoot: string
  let stub: Server
  let affectedId: string
  let healthyId: string
  let guardedId: string

  // The suite runs every file in one process: these variables configure the
  // runtime for every later file unless they are restored.
  const injectedKeys = [
    "XDG_DATA_HOME",
    "XDG_CONFIG_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "OPENCODE_TEST_HOME",
    "OPENCODE_DB",
    "OPENCODE_RUNTIME",
    "OPENCODE_RUNTIME_DSH_BIN",
    "OPENCODE_RUNTIME_DSH_HOME",
    "OPENCODE_RUNTIME_PROFILE",
    "OPENCODE_RUNTIME_NODE_BIN",
  ] as const
  const previousEnv = new Map<string, string | undefined>()

  const cliEnv = (extra: Record<string, string> = {}) => ({
    ...process.env,
    XDG_DATA_HOME: path.join(root, "isolated", "data"),
    XDG_CONFIG_HOME: path.join(root, "isolated", "config"),
    XDG_STATE_HOME: path.join(root, "isolated", "state"),
    XDG_CACHE_HOME: path.join(root, "isolated", "cache"),
    OPENCODE_TEST_HOME: path.join(root, "isolated", "home"),
    OPENCODE_DB: dbPath,
    ...extra,
  })

  const runCli = async (args: string[], extra: Record<string, string> = {}) => {
    const child = Bun.spawn([process.execPath, "run", path.join(REPO_PACKAGE, "script/migrate-sessions.ts"), ...args], {
      cwd: REPO_PACKAGE,
      env: cliEnv(extra),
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

  const dshArgs = (profile: string) => [
    "--dsh-home",
    dshHome,
    "--dsh-bin",
    DSH_BIN!,
    "--node-bin",
    process.env.OCTO_NODE_BIN ?? "node",
    "--profile",
    profile,
  ]

  const query = (sql: string, params: unknown[] = []) => {
    const db = new Database(dbPath, { readonly: true })
    const rows = db.query(sql).all(...(params as never[]))
    db.close()
    return rows as Array<Record<string, unknown>>
  }

  const sessionLogPath = async (sessionID: string) => {
    const sessionsRoot = path.join(dshHome, "sessions")
    if (!existsSync(sessionsRoot)) return undefined
    for (const entry of await readdir(sessionsRoot)) {
      const candidate = path.join(sessionsRoot, entry, sessionID, "session.v4.jsonl.zstd")
      if (existsSync(candidate)) return candidate
    }
    return undefined
  }

  const backups = async () => {
    const dir = path.join(dshHome, "octo-remigrate-backups")
    if (!existsSync(dir)) return []
    return (await readdir(dir)).sort()
  }

  /** One "restart the runtime, then send a turn" cycle; returns the failure text or "ok". */
  const restartAndPrompt = async (dshSessionID: string, text: string) => {
    const { getRuntime, stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime(workspace)
    const cold = await getRuntime(workspace, { provider: PROVIDER, model: MODEL }, { explicit: true })
    try {
      await cold.submit(dshSessionID, [{ type: "text", text }])
      await cold.wait(dshSessionID)
      return "ok"
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  beforeAll(async () => {
    for (const key of injectedKeys) previousEnv.set(key, process.env[key])
    root = await mkdtemp(path.join(os.tmpdir(), "octo-remigrate-"))
    const isolated = path.join(root, "isolated")
    for (const dir of ["data", "config", "state", "cache", "home"]) {
      await mkdir(path.join(isolated, dir), { recursive: true })
    }
    dbPath = path.join(isolated, "data", "opencode.db")
    dshHome = path.join(root, "dsh-home")
    await mkdir(path.join(root, "ws"), { recursive: true })
    workspace = await realpath(path.join(root, "ws"))

    // In-process product runtime (used to verify "restart, then send a turn").
    process.env.XDG_DATA_HOME = path.join(isolated, "data")
    process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
    process.env.XDG_STATE_HOME = path.join(isolated, "state")
    process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
    process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
    process.env.OPENCODE_DB = dbPath
    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN
    process.env.OPENCODE_RUNTIME_DSH_HOME = dshHome
    process.env.OPENCODE_RUNTIME_PROFILE = "octo-remigrate-runtime"
    process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? "node"

    stub = createServer(async (req, res) => {
      for await (const _chunk of req) void _chunk
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ok" } }] })
      send({
        id: "c",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const stubPort = (stub.address() as { port: number }).port
    await writeFile(
      path.join(workspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        model: `${PROVIDER}/${MODEL}`,
        provider: {
          [PROVIDER]: {
            npm: "@ai-sdk/openai-compatible",
            name: "Re-migrate Stub",
            options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "remigrate-key" },
            models: { [MODEL]: { name: "Re-migrate Model" } },
          },
        },
      }),
    )

    // The migrator as it was before the protected-head fix: a copy of the
    // plugin without the `system/message` head block.
    oldPluginRoot = path.join(root, "old-packages")
    await mkdir(oldPluginRoot, { recursive: true })
    await cp(path.join(REPO_PACKAGE, "..", "octo-runtime"), path.join(oldPluginRoot, "octo-runtime"), { recursive: true })
    const pluginFile = path.join(oldPluginRoot, "octo-runtime", "index.js")
    const source = await readFile(pluginFile, "utf8")
    const headBlock = / {4}if \(!systemHeadWritten\) \{\n[\s\S]*?\n {4}\}\n/
    const patched = source.replace(headBlock, "")
    expect(patched).not.toBe(source)
    expect(patched).not.toContain("systemHeadWritten = true")
    await writeFile(pluginFile, patched)

    // The first run creates the isolated database and applies its migrations.
    const bootstrap = await runCli(["--list", "--dsh-home", dshHome])
    expect(bootstrap.exitCode).toBe(0)

    const stamp = Date.now().toString(36)
    affectedId = `ses_remig_affected_${stamp}`
    healthyId = `ses_remig_healthy_${stamp}`
    guardedId = `ses_remig_guarded_${stamp}`

    const db = new Database(dbPath)
    db.run(`INSERT INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES (?, ?, ?, ?, ?)`, [
      "legacy-project",
      workspace,
      1,
      1,
      "[]",
    ])
    for (const [id, title, created] of [
      [affectedId, "旧迁移器导入的会话", 1000],
      [healthyId, "新迁移器导入的会话", 2000],
      [guardedId, "日志里有额外消息的会话", 3000],
    ] as const) {
      db.run(
        `INSERT INTO session (id, project_id, slug, directory, title, version, agent, time_created, time_updated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, "legacy-project", `slug-${id}`, workspace, title, "old", "octo_make", created, created + 1000],
      )
      db.run(`INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)`, [
        `msg_u_${id}`,
        id,
        created,
        created,
        JSON.stringify({ role: "user", time: { created } }),
      ])
      db.run(`INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)`, [
        `prt_u_${id}`,
        `msg_u_${id}`,
        id,
        created,
        created,
        JSON.stringify({ type: "text", text: "历史问题" }),
      ])
      db.run(`INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)`, [
        `msg_a_${id}`,
        id,
        created + 100,
        created + 100,
        JSON.stringify({ role: "assistant", time: { created: created + 100 }, providerID: "octo-test", modelID: "test-model" }),
      ])
      db.run(`INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)`, [
        `prt_a_${id}`,
        `msg_a_${id}`,
        id,
        created + 100,
        created + 100,
        JSON.stringify({ type: "text", text: "历史回答" }),
      ])
    }
    db.close()

    // Import with the pre-fix migrator: these logs have no protected head.
    for (const id of [affectedId, guardedId]) {
      const old = await runCli(["--session", id, ...dshArgs(OLD_PROFILE)], { OPENCODE_RUNTIME_PLUGIN_ROOT: oldPluginRoot })
      expect(old.exitCode).toBe(0)
      expect(query(`SELECT migrated FROM runtime_session_map WHERE octo_session_id = ?`, [id])).toEqual([{ migrated: 1 }])
    }
    // Import with the current migrator: this log is healthy.
    for (const id of [healthyId]) {
      const current = await runCli(["--session", id, ...dshArgs(NEW_PROFILE)])
      expect(current.exitCode).toBe(0)
      expect(query(`SELECT migrated FROM runtime_session_map WHERE octo_session_id = ?`, [id])).toEqual([{ migrated: 1 }])
    }
  }, 600_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    await new Promise<void>((resolve) => stub.close(() => resolve()))
    for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  test("the session the pre-fix migrator imported really is broken after the first turn", async () => {
    // The pre-fix log really is the defect: DSH reads it once, appends its own
    // system prompt, and every later read fails. Nothing in the product heals
    // it — the next test is the entry that does.
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime(workspace, { provider: PROVIDER, model: MODEL }, { explicit: true })
    const page = await runtime.control.events(affectedId, 0, 200)
    const surface = (page.events as Array<{ type: string }>)
      .map((event) => event.type)
      .filter((type) => SURFACE_TYPES.has(type))
    expect(surface[0]).toBe("user/message")

    const outcome: string[] = []
    for (let cycle = 0; cycle < 3; cycle++) outcome.push(await restartAndPrompt(affectedId, `broken ${cycle}`))
    expect(outcome[0]).toBe("ok")
    expect(outcome[1]).toContain("system/message requires a protected first surface head")
    expect(outcome[2]).toContain("system/message requires a protected first surface head")
  }, 600_000)

  test("re-migrates the affected session, keeps its data and the result survives restarts", async () => {
    const run = await runCli(["--remigrate", "--session", affectedId, ...dshArgs(NEW_PROFILE)])
    expect(run.stderr).not.toContain("Module not found")
    expect(run.exitCode).toBe(0)
    expect(run.stdout).toContain("re-migrated")
    expect(run.stdout).toContain("restart the app and send one turn")

    // Source rows are never written by a re-migration.
    expect(query(`SELECT id FROM message WHERE session_id = ?`, [affectedId])).toHaveLength(2)
    expect(query(`SELECT migrated FROM runtime_session_map WHERE octo_session_id = ?`, [affectedId])).toEqual([
      { migrated: 1 },
    ])
    expect(query(`SELECT message_count FROM runtime_session_projection WHERE dsh_session_id = ?`, [affectedId])).toEqual([
      { message_count: 2 },
    ])

    // The previous (broken) log was backed up instead of being destroyed.
    const runs = await backups()
    expect(runs).toHaveLength(1)
    const backupLog = path.join(dshHome, "octo-remigrate-backups", runs[0]!, affectedId, "session", "session.v4.jsonl.zstd")
    expect(existsSync(backupLog)).toBe(true)
    expect((await readFile(backupLog)).byteLength).toBeGreaterThan(0)

    // The new log opens its surface with the protected head.
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime(workspace, { provider: PROVIDER, model: MODEL }, { explicit: true })
    const page = await runtime.control.events(affectedId, 0, 200)
    const surface = (page.events as Array<{ type: string }>)
      .map((event) => event.type)
      .filter((type) => SURFACE_TYPES.has(type))
    expect(surface[0]).toBe("system/message")
    expect(surface).toContain("user/message")
    expect(surface).toContain("assistant/message")

    // The real acceptance: restart the runtime and send a turn, three times.
    const outcome: string[] = []
    for (let cycle = 0; cycle < 3; cycle++) outcome.push(await restartAndPrompt(affectedId, `fixed ${cycle}`))
    expect(outcome).toEqual(["ok", "ok", "ok"])
  }, 600_000)

  test("re-running --remigrate changes nothing (idempotent)", async () => {
    const before = await readFile((await sessionLogPath(affectedId))!)
    const backupsBefore = await backups()

    const again = await runCli(["--remigrate", "--session", affectedId, ...dshArgs(NEW_PROFILE)])
    expect(again.exitCode).toBe(0)
    expect(again.stdout).toContain("already healthy")
    expect(again.stdout).toContain("re-migrated=0")

    const healthy = await runCli(["--remigrate", "--session", healthyId, ...dshArgs(NEW_PROFILE)])
    expect(healthy.exitCode).toBe(0)
    expect(healthy.stdout).toContain("already healthy")

    expect(await readFile((await sessionLogPath(affectedId))!)).toEqual(before)
    expect(await backups()).toEqual(backupsBefore)
    expect(query(`SELECT id FROM message WHERE session_id = ?`, [healthyId])).toHaveLength(2)
  }, 600_000)

  test("refuses --all without --yes and refuses a session whose log holds messages the source lacks", async () => {
    const withoutYes = await runCli(["--remigrate", "--all", ...dshArgs(NEW_PROFILE)])
    expect(withoutYes.exitCode).toBe(2)
    expect(withoutYes.stdout).toContain("--yes")

    const needsSession = await runCli(["--remigrate", ...dshArgs(NEW_PROFILE)])
    expect(needsSession.exitCode).toBe(2)
    expect(needsSession.stdout).toContain("--session")

    // `guardedId` was imported by the pre-fix migrator and its log holds a
    // message the in-tree history no longer has — the same shape as turns that
    // ran in DSH after the migration. Replacing that log would drop them, so
    // the CLI refuses and changes nothing.
    const db = new Database(dbPath)
    db.run(`DELETE FROM part WHERE message_id = ?`, [`msg_a_${guardedId}`])
    db.run(`DELETE FROM message WHERE id = ?`, [`msg_a_${guardedId}`])
    db.close()

    const guarded = await runCli(["--remigrate", "--session", guardedId, ...dshArgs(NEW_PROFILE)])
    expect(guarded.exitCode).toBe(1)
    expect(guarded.stderr).toContain("--force")
    expect(guarded.stderr).toContain("nothing was rolled back")
    expect(await sessionLogPath(guardedId)).toBeDefined()
    expect(query(`SELECT migrated FROM runtime_session_map WHERE octo_session_id = ?`, [guardedId])).toEqual([
      { migrated: 1 },
    ])

    // --force proceeds, and the old log is still preserved in the backup.
    const forced = await runCli(["--remigrate", "--session", guardedId, "--force", ...dshArgs(NEW_PROFILE)])
    expect(forced.exitCode).toBe(0)
    const runs = await backups()
    expect(existsSync(path.join(dshHome, "octo-remigrate-backups", runs.at(-1)!, guardedId, "session"))).toBe(true)
  }, 600_000)

  test("a DSH child that cannot start leaves every session untouched", async () => {
    const broken = await runCli([
      "--remigrate",
      "--session",
      healthyId,
      "--dsh-home",
      dshHome,
      "--dsh-bin",
      path.join(root, "no-such-dsh.js"),
      "--node-bin",
      process.env.OCTO_NODE_BIN ?? "node",
      "--profile",
      NEW_PROFILE,
    ])
    expect(broken.exitCode).toBe(2)
    expect(broken.stderr).toContain("nothing was rolled back")
    expect(await sessionLogPath(healthyId)).toBeDefined()
    expect(query(`SELECT migrated FROM runtime_session_map WHERE octo_session_id = ?`, [healthyId])).toEqual([
      { migrated: 1 },
    ])
  }, 600_000)

  test("a failed re-migration leaves the session fully rolled back, never half migrated", async () => {
    const { Database: InProcessDatabase } = await import("@/storage/db")
    const { startDsh } = await import("../../src/runtime/process")
    const { ControlPlane } = await import("../../src/runtime/control")
    const { migrateSessionToDsh } = await import("../../src/runtime/migrate-session")
    const { remigrateSession } = await import("../../src/runtime/migrate-batch")
    const { refreshSessionProjection, getProjection } = await import("../../src/runtime/read-model")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { SessionID } = await import("@/session/schema")

    // This case runs entirely in the test process (its own database), so the
    // mapping, the projection and the source rows it asserts on are the ones
    // `remigrateSession` itself reads and writes.
    const atomicId = `ses_remig_atomic_${Date.now().toString(36)}`
    InProcessDatabase.use((db) => {
      const raw = (db as unknown as { $client: { run: (sql: string, params?: unknown[]) => unknown } }).$client
      raw.run(`INSERT INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES (?, ?, ?, ?, ?)`, [
        "remig-atomic-project",
        workspace,
        1,
        1,
        "[]",
      ])
      raw.run(
        `INSERT INTO session (id, project_id, slug, directory, title, version, agent, time_created, time_updated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [atomicId, "remig-atomic-project", "atomic", workspace, "原子性会话", "old", "octo_make", 1000, 2000],
      )
      raw.run(`INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)`, [
        `msg_u_${atomicId}`,
        atomicId,
        1000,
        1000,
        JSON.stringify({ role: "user", time: { created: 1000 } }),
      ])
      raw.run(`INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)`, [
        `prt_u_${atomicId}`,
        `msg_u_${atomicId}`,
        atomicId,
        1000,
        1000,
        JSON.stringify({ type: "text", text: "历史问题" }),
      ])
    })

    // No other DSH process may hold this `dshHome` while a rollback deletes
    // files under it (the CLI requires the app to be closed).
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime()

    const child = await startDsh({
      dshBin: DSH_BIN!,
      profile: NEW_PROFILE,
      dshHome,
      cwd: os.tmpdir(),
      ...(process.env.OCTO_NODE_BIN === undefined ? {} : { nodeBin: process.env.OCTO_NODE_BIN }),
    })
    const control = new ControlPlane(child.control)
    const migrated = await migrateSessionToDsh(control, SessionID.make(atomicId))
    expect(migrated.dshSessionID).toBe(atomicId)
    await refreshSessionProjection(control, {
      dshSessionID: atomicId,
      octoSessionID: atomicId,
      directory: workspace,
      migrated: true,
    })
    expect(await sessionLogPath(atomicId)).toBeDefined()
    expect(RuntimeSessionMap.byOctoSession(atomicId)?.migrated).toBe(true)
    expect(getProjection(atomicId)).toBeDefined()

    // The DSH child dies between the rollback and the migration — the realistic
    // failure. The rollback already happened, so the re-migration must not leave
    // a half-written log, mapping or projection behind.
    await child.dispose()
    const deadControl = new ControlPlane(child.control)
    const backupRoot = path.join(root, "failure-backup")
    await expect(
      remigrateSession({
        control: deadControl,
        sessionID: SessionID.make(atomicId),
        dshHome,
        backupRoot,
      }),
    ).rejects.toThrow()

    expect(await sessionLogPath(atomicId)).toBeUndefined()
    expect(RuntimeSessionMap.byOctoSession(atomicId)).toBeUndefined()
    expect(getProjection(atomicId)).toBeUndefined()
    // The source rows are untouched, so the session can simply be migrated again.
    expect(
      InProcessDatabase.use((db) =>
        (db as unknown as { $client: { query: (sql: string) => { all: (...params: unknown[]) => unknown[] } } }).$client
          .query(`SELECT id FROM message WHERE session_id = ?`)
          .all(atomicId),
      ),
    ).toHaveLength(1)
    // Nothing was destroyed: the log the session had is in the backup.
    expect(existsSync(path.join(backupRoot, atomicId, "session", "session.v4.jsonl.zstd"))).toBe(true)

    await rm(backupRoot, { recursive: true, force: true })
  }, 600_000)
})
