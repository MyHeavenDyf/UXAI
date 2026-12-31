import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { BusEvent } from "@/bus/bus-event"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const describeBridge = process.env.OCTO_TOOL_BRIDGE_TEST === "1" ? describe : describe.skip

describeBridge("tool bridge endpoints", () => {
  let bridge: { url: string; close: () => Promise<void> }
  let root: string
  let workspace: string
  const token = "tool-bridge-token"
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" }
  const execute = (body: Record<string, unknown>) =>
    fetch(bridge.url + "/runtime/tool/execute", { method: "POST", headers, body: JSON.stringify(body) })

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "octo-tool-bridge-"))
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
    await mkdir(workspace, { recursive: true })
    await writeFile(
      path.join(workspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        default_agent: "open",
        agent: {
          // Allows every bridged tool.
          open: { mode: "primary", permission: { websearch: "allow", extract_document: "allow", load_components_docs: "allow" } },
          // Every bridged tool denied for this agent.
          locked: { mode: "subagent", permission: { websearch: "deny", extract_document: "deny", load_components_docs: "deny" } },
          // Whole-tool `ask` rules must surface as a product approval request.
          asking: { mode: "subagent", permission: { websearch: "ask" } },
        },
      }),
    )

    const tools = path.join(workspace, ".opencode", "tool")
    await mkdir(tools, { recursive: true })
    const zod = Bun.resolveSync("zod", import.meta.dir)
    for (const name of ["required_input", "no_input"]) {
      await writeFile(
        path.join(tools, name + ".ts"),
        String.raw`import { z } from ${JSON.stringify(zod)}
         import { appendFileSync } from "node:fs"
         export default {
           description: "Count invocations",
           args: ${name === "required_input" ? "{ amount: z.number() }" : "{}"},
           async execute() {
             appendFileSync(${JSON.stringify(path.join(workspace, "ledger"))}, "${name}\n")
             return "recorded"
           }
         }`,
      )
    }
    await writeFile(path.join(workspace, "ledger"), "")
    const { startToolBridge } = await import("../../src/runtime/tool-bridge")
    // `opencode` is the provider that unlocks websearch in `ToolRegistry.tools`.
    bridge = await startToolBridge({ directory: workspace, token, provider: "opencode", model: "test-model", allow: ["required_input", "no_input"] })
  }, 120_000)

  afterAll(async () => {
    await bridge?.close()
  })

  test("lists only agent-visible tools, never the insight-only ones", async () => {
    const response = await fetch(bridge.url + "/runtime/tool/list", { headers })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { tools: Array<{ name: string; description: string; parameters: unknown }> }
    const names = body.tools.map((tool) => tool.name)
    expect(names).toEqual(expect.arrayContaining(["websearch", "extract_document"]))
    expect(names).not.toContain("knowledge_search")
    expect(names).not.toContain("insight_report_search")
    expect(names).not.toContain("get_session_identity")
    expect(names).not.toContain("bash")
    for (const tool of body.tools) {
      expect(typeof tool.description).toBe("string")
      expect(typeof tool.parameters).toBe("object")
    }
  })

  test("rejects unauthenticated requests", async () => {
    const response = await fetch(bridge.url + "/runtime/tool/list")
    expect(response.status).toBe(401)
  })

  test("refuses tools outside the allow list", async () => {
    const response = await execute({ name: "bash", args: { command: "echo hi" }, sessionId: "ses_tool_bridge" })
    // An unknown session is refused before the tool is even looked up.
    expect(response.status).toBe(500)
    const body = (await response.json()) as { error: { message: string } }
    expect(body.error.message).toContain("unknown runtime session")
  })

  test("refuses every call from a session the runtime does not know", async () => {
    const response = await execute({ name: "load_components_docs", args: {}, sessionId: "ses_tool_bridge" })
    expect(response.status).toBe(500)
    const body = (await response.json()) as { error: { message: string } }
    expect(body.error.message).toContain("unknown runtime session")
  })

  test("refuses tools the session's agent denies", async () => {
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const dshSessionID = "ses_tool_bridge_locked"
    RuntimeSessionMap.upsert({ dshSessionID, octoSessionID: "ses_tool_bridge_octo", directory: workspace, agent: "locked", migrated: false })
    for (const name of ["extract_document", "load_components_docs"]) {
      const response = await execute({ name, args: {}, sessionId: dshSessionID })
      expect(response.status).toBe(500)
      const body = (await response.json()) as { error: { message: string } }
      expect(body.error.message).toContain("not exposed by the bridge")
    }
    RuntimeSessionMap.remove(dshSessionID)
  })

  test("H08: malformed JSON and invalid arguments do not reach tools, empty object executes once", async () => {
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const sessionId = "ses_tool_bridge_h08"
    RuntimeSessionMap.upsert({ dshSessionID: sessionId, octoSessionID: "ses_h08", directory: workspace, agent: "open", migrated: false })
    const ledger = () => Bun.file(path.join(workspace, "ledger")).text()
    try {
      const request = { name: "required_input", sessionId }
      const bad = await Promise.all([
        fetch(bridge.url + "/runtime/tool/execute", {
          method: "POST",
          headers,
          body: JSON.stringify({ ...request, args: { amount: 1 } }).slice(0, -2),
        }),
        execute({ ...request, args: {} }),
        execute({ ...request, args: { amount: "one" } }),
        execute({ name: "no_input", sessionId, args: null }),
        execute({ name: "no_input", sessionId, args: [] }),
        execute({ name: "no_input", sessionId }),
      ])
      const errors = await Promise.all(bad.map((response) => response.text()))
      expect(await ledger()).toBe("")
      expect(bad.map((response) => response.status)).toEqual([400, 400, 400, 400, 400, 400])
      expect(errors[0]).toContain("invalid JSON")
      for (const message of errors.slice(1)) expect(message).toContain("invalid arguments")
      expect((await execute({ name: "no_input", sessionId, args: {} })).status).toBe(200)
      expect(await ledger()).toBe("no_input\n")
    } finally {
      RuntimeSessionMap.remove(sessionId)
    }
  })

  test("routes tool permission requests through the product approval flow", async () => {
    const [{ RuntimeSessionMap }, { Bus }, { AppRuntime }, { Permission }, { WithInstance }] = await Promise.all([
      import("../../src/runtime/session-map"),
      import("@/bus"),
      import("@/effect/app-runtime"),
      import("@/permission"),
      import("@/project/with-instance"),
    ])
    const dshSessionID = "ses_tool_bridge_asking"
    const octoSessionID = "ses_tool_bridge_asking_octo"
    RuntimeSessionMap.upsert({ dshSessionID, octoSessionID, directory: workspace, agent: "asking", migrated: false })

    const asked: Array<{ id: string; sessionID: string; permission: string; metadata: Record<string, unknown> }> = []
    const unsubscribe = await WithInstance.provide({
      directory: workspace,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const bus = yield* Bus.Service
            return yield* bus.subscribeCallback(BusEvent.define("permission.asked", Schema.Any) as never, (event) => {
              asked.push((event as { properties: typeof asked[number] }).properties)
            })
          }),
        ),
    })
    // `websearch` gates itself with `ctx.ask({ permission: "websearch", patterns: [query] })`.
    const pending = execute({ name: "websearch", args: { query: "release notes" }, sessionId: dshSessionID })
    for (let i = 0; i < 100 && asked.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 20))
    expect(asked).toHaveLength(1)
    expect(asked[0]!.sessionID).toBe(octoSessionID)
    expect(asked[0]!.permission).toBe("websearch")
    expect(asked[0]!.metadata).toMatchObject({ query: "release notes" })

    // The user rejects: the call must fail without reaching the search provider.
    await WithInstance.provide({
      directory: workspace,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const permission = yield* Permission.Service
            yield* permission.reply({ requestID: asked[0]!.id as never, reply: "reject" })
          }),
        ),
    })
    const response = await pending
    unsubscribe()
    RuntimeSessionMap.remove(dshSessionID)
    expect(response.status).toBe(500)
    const body = (await response.json()) as { error: { message: string } }
    expect(body.error.message).toContain("rejected permission")
  }, 20_000)
})
