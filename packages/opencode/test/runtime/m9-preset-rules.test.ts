import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { AppRuntime } from "../../src/effect/app-runtime"
import { WithInstance } from "../../src/project/with-instance"
import { Permission } from "../../src/permission"
import type { PermissionID } from "../../src/permission/schema"
import { Approvals } from "../../src/runtime/approval"
import { RuntimeSessionMap } from "../../src/runtime/session-map"

/**
 * M9-15: a delegated child session must be governed by the DSH agent preset it
 * was delegated to — the preset id is the OctoAgent agent name — instead of
 * falling back to the default agent's rules. An unknown preset is refused, and
 * the MCP list is scoped to the session's agent.
 */

const TOKEN = "m9-preset-token"
const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }

let root: string
let workspace: string
let toolBridge: { url: string; close: () => Promise<void> }
let mcpBridge: { url: string; close: () => Promise<void> }

const ORIGINAL_ENV = { ...process.env }

const PROBE_TOOL = `
export default {
  description: "Returns immediately; the probe for agent-scoped visibility.",
  args: {},
  async execute() {
    return "probe ok"
  },
}
`

function map(dshSessionID: string, input: { agent?: string; agentPreset?: string; parent?: string }) {
  RuntimeSessionMap.upsert({
    dshSessionID,
    octoSessionID: `ses_octo_${dshSessionID}`,
    directory: workspace,
    migrated: false,
    ...(input.agent === undefined ? {} : { agent: input.agent }),
    ...(input.parent === undefined ? {} : { parentDSHSessionID: input.parent }),
  })
  if (input.agentPreset !== undefined) RuntimeSessionMap.setAgentPreset(dshSessionID, input.agentPreset)
}

async function listPending() {
  return WithInstance.provide({
    directory: workspace,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const permission = yield* Permission.Service
          return yield* permission.list()
        }),
      ),
  })
}

async function answer(requestID: PermissionID, reply: "once" | "reject") {
  return WithInstance.provide({
    directory: workspace,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const permission = yield* Permission.Service
          yield* permission.reply({ requestID, reply })
        }),
      ),
  })
}

async function waitForPending(count: number) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const items = await listPending()
    if (items.length >= count) return items
    await Bun.sleep(20)
  }
  return listPending()
}

const execute = (body: Record<string, unknown>) =>
  fetch(toolBridge.url + "/runtime/tool/execute", { method: "POST", headers, body: JSON.stringify(body) })

const mcpList = async (sessionId?: string) => {
  const response = await fetch(
    mcpBridge.url + "/runtime/mcp/list" + (sessionId === undefined ? "" : `?sessionId=${encodeURIComponent(sessionId)}`),
    { headers },
  )
  return { status: response.status, body: (await response.json()) as { servers?: Array<{ name: string }>; withheld?: Array<{ name: string; reason: string }>; error?: { message: string } } }
}

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "octo-m9-preset-"))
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

  workspace = path.join(root, "ws")
  await mkdir(path.join(workspace, ".opencode", "tool"), { recursive: true })
  await writeFile(path.join(workspace, ".opencode", "tool", "probe.ts"), PROBE_TOOL)
  await writeFile(
    path.join(workspace, "opencode.json"),
    JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      default_agent: "open",
      agent: {
        // The default agent asks before `bash` and may use the bridged probe.
        open: { mode: "primary", permission: { bash: "ask", probe: "allow" } },
        // The preset a restricted child is delegated to.
        locked: { mode: "subagent", permission: { bash: "deny", probe: "deny" } },
        // Binds one builtin MCP server.
        bound: { mode: "subagent", permission: { probe: "allow" }, mcp: ["pixso"] },
      },
      mcp: { "user-remote": { type: "remote", url: "http://127.0.0.1:1/mcp" } },
    }),
  )

  const [{ startToolBridge }, { startMcpBridge }] = await Promise.all([
    import("../../src/runtime/tool-bridge"),
    import("../../src/runtime/mcp-bridge"),
  ])
  toolBridge = await startToolBridge({ directory: workspace, token: TOKEN, provider: "opencode", model: "test-model", allow: ["probe"] })
  mcpBridge = await startMcpBridge({ directory: workspace, token: TOKEN })
}, 120_000)

afterAll(async () => {
  await toolBridge?.close()
  await mcpBridge?.close()
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) delete process.env[key]
  }
  Object.assign(process.env, ORIGINAL_ENV)
})

describe("M9-15: approvals follow the recorded preset", () => {
  test("a child delegated to a restricted preset is refused by that preset, without asking", async () => {
    map("dsh-child-locked", { agentPreset: "locked", parent: "dsh-root" })
    await expect(Approvals.request({ sessionId: "dsh-child-locked", toolName: "bash" })).resolves.toBe("rejected")
    expect(await listPending()).toHaveLength(0)
  }, 60_000)

  test("an unknown preset is refused, never treated as having no rules", async () => {
    map("dsh-child-ghost", { agentPreset: "ghost-preset", parent: "dsh-root" })
    await expect(Approvals.request({ sessionId: "dsh-child-ghost", toolName: "bash" })).resolves.toBe("rejected")
    expect(await listPending()).toHaveLength(0)
  }, 60_000)

  test("a product session keeps the agent the product chose", async () => {
    map("dsh-root-open", { agent: "open", agentPreset: "locked" })
    const decision = Approvals.request({ sessionId: "dsh-root-open", toolName: "bash" })
    const pending = await waitForPending(1)
    expect(pending).toHaveLength(1)
    await answer(pending[0]!.id, "once")
    await expect(decision).resolves.toBe("allowed-once")
  }, 60_000)
})

describe("M9-15: the tool bridge follows the recorded preset", () => {
  test("a child delegated to a restricted preset cannot use a tool that preset denies", async () => {
    map("dsh-tool-child-locked", { agentPreset: "locked", parent: "dsh-root" })
    const response = await execute({ name: "probe", args: {}, sessionId: "dsh-tool-child-locked" })
    expect(response.status).toBe(500)
    expect(((await response.json()) as { error: { message: string } }).error.message).toContain("not exposed by the bridge")
  }, 60_000)

  test("a child delegated to a permissive preset may", async () => {
    map("dsh-tool-child-open", { agentPreset: "open", parent: "dsh-root" })
    const response = await execute({ name: "probe", args: {}, sessionId: "dsh-tool-child-open" })
    expect(response.status).toBe(200)
    expect(((await response.json()) as { value: { output: string } }).value.output).toContain("probe ok")
  }, 60_000)

  test("an unknown preset is refused", async () => {
    map("dsh-tool-child-ghost", { agentPreset: "ghost-preset", parent: "dsh-root" })
    const response = await execute({ name: "probe", args: {}, sessionId: "dsh-tool-child-ghost" })
    expect(response.status).toBe(500)
    expect(((await response.json()) as { error: { message: string } }).error.message).toContain("is not configured")
  }, 60_000)
})

describe("M9-15: the MCP list is scoped to the session's agent", () => {
  test("without a session the list is unchanged", async () => {
    const { status, body } = await mcpList()
    expect(status).toBe(200)
    const names = (body.servers ?? []).map((server) => server.name)
    expect(names).toContain("user-remote")
    expect(names).toContain("uxr-tool")
    expect(names).toContain("pixso")
  }, 60_000)

  test("an agent without MCP bindings sees only user-configured servers", async () => {
    map("dsh-mcp-open", { agent: "open" })
    const { status, body } = await mcpList("dsh-mcp-open")
    expect(status).toBe(200)
    expect((body.servers ?? []).map((server) => server.name)).toEqual(["user-remote"])
    const withheld = Object.fromEntries((body.withheld ?? []).map((item) => [item.name, item.reason]))
    expect(withheld["uxr-tool"]).toBe('not bound to agent "open"')
    expect(withheld["pixso"]).toBe('not bound to agent "open"')
  }, 60_000)

  test("a child delegated to a preset that binds a server sees that server", async () => {
    map("dsh-mcp-child-bound", { agentPreset: "bound", parent: "dsh-root" })
    const { status, body } = await mcpList("dsh-mcp-child-bound")
    expect(status).toBe(200)
    const names = (body.servers ?? []).map((server) => server.name).sort()
    expect(names).toEqual(["pixso", "user-remote"])
  }, 60_000)

  test("an unknown session and an unknown preset are refused", async () => {
    expect((await mcpList("dsh-mcp-unknown")).status).toBe(403)
    map("dsh-mcp-ghost", { agentPreset: "ghost-preset", parent: "dsh-root" })
    expect((await mcpList("dsh-mcp-ghost")).status).toBe(403)
  }, 60_000)
})

describe("M9-15: a child mapped on demand records its preset", () => {
  const fakeRuntime = (item: Record<string, unknown>, headers: Array<Record<string, unknown>>) =>
    ({
      control: {
        listAllSessions: async () => [item],
        persistence: async () => ({ sessions: headers }),
      },
    }) as never

  test("the preset comes from the persistence header when the list item has none", async () => {
    const { ensureSessionMapping } = await import("../../src/runtime/session-resolve")
    const mapping = await ensureSessionMapping(
      fakeRuntime(
        { sessionId: "dsh-resolve-child", cwd: workspace, parentSessionId: "dsh-root" },
        [{ id: "dsh-resolve-child", origin: "subagent", delegationDepth: 1, agentPreset: "locked" }],
      ),
      "dsh-resolve-child",
      workspace,
    )
    expect(mapping?.parentDSHSessionID).toBe("dsh-root")
    expect(mapping?.agentPreset).toBe("locked")
  }, 60_000)

  test("the preset comes from a real SessionPersistenceSnapshot shape ({ header })", async () => {
    const { ensureSessionMapping } = await import("../../src/runtime/session-resolve")
    const mapping = await ensureSessionMapping(
      fakeRuntime(
        { sessionId: "dsh-resolve-snapshot", cwd: workspace, parentSessionId: "dsh-root" },
        [
          {
            header: { id: "dsh-resolve-snapshot", origin: "subagent", delegationDepth: 1, agentPreset: "snapshot-preset" },
            revision: "r1",
          },
        ],
      ),
      "dsh-resolve-snapshot",
      workspace,
    )
    expect(mapping?.parentDSHSessionID).toBe("dsh-root")
    expect(mapping?.agentPreset).toBe("snapshot-preset")
  }, 60_000)

  test("a list item that carries the preset wins without a header round trip", async () => {
    const { ensureSessionMapping } = await import("../../src/runtime/session-resolve")
    let headers = 0
    const runtime = {
      control: {
        listAllSessions: async () => [{ sessionId: "dsh-resolve-item", cwd: workspace, agentPreset: "bound" }],
        persistence: async () => {
          headers += 1
          return { sessions: [] }
        },
      },
    } as never
    const mapping = await ensureSessionMapping(runtime, "dsh-resolve-item", workspace)
    expect(mapping?.agentPreset).toBe("bound")
    expect(headers).toBe(0)
  }, 60_000)
})
