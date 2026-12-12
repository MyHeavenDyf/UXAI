import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const DSH_BIN = process.env.OCTO_DSH_BIN
const PROFILE = "octo-migrate-test"

const describeMigration = DSH_BIN ? describe : describe.skip

describeMigration("history migration into the DSH event log", () => {
  let runtime: import("../../src/runtime").AgentRuntime
  let control: import("../../src/runtime").ControlPlane
  let paths: { root: string; dshHome: string; workspace: string }
  const sessionId = `ses_migrate_${Date.now().toString(36)}`

  beforeAll(async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-migrate-"))
    const isolated = path.join(root, "isolated")
    for (const dir of ["data", "config", "state", "cache", "home"]) {
      await mkdir(path.join(isolated, dir), { recursive: true })
    }
    process.env.XDG_DATA_HOME = path.join(isolated, "data")
    process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
    process.env.XDG_STATE_HOME = path.join(isolated, "state")
    process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
    process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
    process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")

    paths = { root, dshHome: path.join(root, "dsh-home"), workspace: path.join(root, "ws") }
    const profile = path.join(paths.dshHome, "profiles", PROFILE)
    await mkdir(path.join(profile, "node_modules", "@octo-agent-ai"), { recursive: true })
    await mkdir(paths.workspace, { recursive: true })

    await writeFile(
      path.join(profile, "package.json"),
      JSON.stringify({
        name: `dsh-profile-${PROFILE}`,
        private: true,
        dependencies: {},
        dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-sdk-app"] } },
      }),
    )
    await writeFile(path.join(profile, "cordis.yml"), "[]\n")
    await writeFile(
      path.join(profile, "cordis.patch.yml"),
      [
        "- insert:",
        "    - id: session-controller",
        "      name: '@deepseek-ai/dsh-api-session-controller'",
        "",
        "    - id: workspace-controller",
        "      name: '@deepseek-ai/dsh-api-workspace-controller'",
        "",
        "    - id: octo-runtime",
        "      name: '@octo-agent-ai/dsh-runtime-plugin'",
        "",
      ].join("\n"),
    )
    const repoRoot = path.resolve(import.meta.dirname, "../../../..")
    await symlink(path.join(repoRoot, "packages", "octo-runtime"), path.join(profile, "node_modules", "@octo-agent-ai", "dsh-runtime-plugin"))

    // Seed an OctoAgent-shaped history directly in the isolated database.
    const { Database } = await import("@/storage/db")
    Database.use((db) => {
      const raw = (db as unknown as { $client: { run: (sql: string, params?: unknown[]) => unknown } }).$client
      raw.run(
        `INSERT INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES (?, ?, ?, ?, ?)`,
        ["legacy-project", paths.workspace, 1, 1, "[]"],
      )
      raw.run(
        `INSERT INTO session (id, project_id, slug, directory, title, version, agent, time_created, time_updated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [sessionId, "legacy-project", "legacy", paths.workspace, "历史会话", "old", "octo_make", 1000, 2000],
      )
      raw.run(`INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)`,
        ["msg_user_1", sessionId, 1000, 1000, JSON.stringify({ role: "user", time: { created: 1000 } })])
      raw.run(`INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)`,
        ["prt_user_1", "msg_user_1", sessionId, 1000, 1000, JSON.stringify({ type: "text", text: "历史问题" })])
      raw.run(`INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)`,
        ["msg_asst_1", sessionId, 1100, 1100, JSON.stringify({ role: "assistant", time: { created: 1100 }, providerID: "octo-test", modelID: "test-model" })])
      raw.run(`INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)`,
        ["prt_asst_1", "msg_asst_1", sessionId, 1100, 1100, JSON.stringify({ type: "text", text: "历史回答" })])
      raw.run(`INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)`,
        [
          "prt_asst_2",
          "msg_asst_1",
          sessionId,
          1110,
          1110,
          JSON.stringify({
            type: "tool",
            tool: "read",
            callID: "call_legacy_1",
            state: { status: "completed", input: { filePath: "a.txt" }, output: "file contents" },
          }),
        ])
    })

    const { AgentRuntime } = await import("../../src/runtime")
    runtime = await AgentRuntime.start({
      dshBin: DSH_BIN!,
      nodeBin: process.env.OCTO_NODE_BIN ?? "/usr/local/bin/node",
      profile: PROFILE,
      dshHome: paths.dshHome,
      cwd: paths.workspace,
      provider: "deepseek-official",
      model: "deepseek-v4-flash",
      env: { PATH: "/usr/local/bin:/usr/bin:/bin" },
    })
    control = runtime.control
  }, 180_000)

  afterAll(async () => {
    await runtime?.dispose()
  })

  test("exports the legacy rows read-only and imports them into DSH", async () => {
    const { exportSessionHistory } = await import("../../src/runtime/history-export")
    const { migrateSessionToDsh } = await import("../../src/runtime/migrate-session")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { SessionID } = await import("@/session/schema")
    const exported = exportSessionHistory(SessionID.make(sessionId))
    expect(exported).toBeDefined()
    expect(exported!.messages).toHaveLength(2)
    expect(exported!.messages[0]!.parts[0]).toMatchObject({ type: "text", text: "历史问题" })
    // The fixture rows are deliberately minimal raw JSON, so the export reports
    // them as schema-invalid instead of failing (D-005 ⑤).
    expect(exported!.invalid).toEqual(["msg_user_1", "msg_asst_1"])

    const result = await migrateSessionToDsh(control, SessionID.make(sessionId))
    expect(result.dshSessionID).toBe(sessionId)
    expect(result.turns).toBe(1)
    expect(result.events).toBeGreaterThan(8)

    // The shadow mapping resolves the DSH session back to its OctoAgent identity.
    const mapping = RuntimeSessionMap.get(sessionId)
    expect(mapping).toMatchObject({ dshSessionID: sessionId, octoSessionID: sessionId, migrated: true })
    expect(mapping?.directory).toBe(paths.workspace)

    const events = await control.events(sessionId, 0, 200)
    const types = (events.events as Array<{ type: string }>).map((event) => event.type)
    expect(types).toContain("turn/start")
    expect(types).toContain("user/message")
    expect(types).toContain("assistant/message")
    expect(types).toContain("tool/call")
    expect(types).toContain("tool/result")
    expect(types).toContain("turn/end")

    const persisted = await control.persistence()
    expect((persisted.sessions as Array<{ header: { id: string } }>).some((entry) => entry.header.id === sessionId)).toBe(true)

    // The migrated session is resumable through the SDK data plane.
    await runtime.resume(sessionId)
    const state = await control.state(sessionId)
    expect(state.active).toBe(true)
  }, 180_000)
})
