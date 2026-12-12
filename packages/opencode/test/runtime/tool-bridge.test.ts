import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const describeBridge = process.env.OCTO_TOOL_BRIDGE_TEST === "1" ? describe : describe.skip

describeBridge("tool bridge endpoints", () => {
  let bridge: { url: string; close: () => Promise<void> }
  let root: string
  const token = "tool-bridge-token"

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

    const workspace = path.join(root, "ws")
    await mkdir(workspace, { recursive: true })
    await writeFile(path.join(workspace, "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json" }))

    const { startToolBridge } = await import("../../src/runtime/tool-bridge")
    bridge = await startToolBridge({ directory: workspace, token })
  }, 120_000)

  afterAll(async () => {
    await bridge?.close()
  })

  test("lists exposed tools with JSON Schema parameters", async () => {
    const response = await fetch(bridge.url + "/runtime/tool/list", { headers: { authorization: `Bearer ${token}` } })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { tools: Array<{ name: string; description: string; parameters: unknown }> }
    expect(body.tools.length).toBeGreaterThan(0)
    const names = body.tools.map((tool) => tool.name)
    expect(names).toContain("get_session_identity")
    for (const tool of body.tools) {
      expect(typeof tool.description).toBe("string")
      expect(typeof tool.parameters).toBe("object")
    }
  })

  test("rejects unauthenticated requests", async () => {
    const response = await fetch(bridge.url + "/runtime/tool/list")
    expect(response.status).toBe(401)
  })

  test("executes a session-independent tool", async () => {
    const response = await fetch(bridge.url + "/runtime/tool/execute", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "get_session_identity", args: {}, sessionId: "ses_tool_bridge" }),
    })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { value: { title: string; output: string } }
    expect(typeof body.value.title).toBe("string")
    expect(typeof body.value.output).toBe("string")
  }, 60_000)

  test("refuses tools outside the allow list", async () => {
    const response = await fetch(bridge.url + "/runtime/tool/execute", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "bash", args: { command: "echo hi" } }),
    })
    expect(response.status).toBe(500)
    const body = (await response.json()) as { error: { message: string } }
    expect(body.error.message).toContain("not exposed by the bridge")
  })
})
