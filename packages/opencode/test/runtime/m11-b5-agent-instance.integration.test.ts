import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { RuntimeAgentInstance } from "../../src/runtime/agent-instance"

/**
 * M11-B-5 / M10-E: the real-DSH evidence for the instance family.
 *
 * A parent turn delegates one child through DSH's own `subagent` tool. The
 * instance view must show both identities, the child's parent edge and its
 * catalog entry, and must keep the durable identities and parent edge after a
 * runtime restart without presenting the cold instances as live/idle.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM11B5 = DSH_BIN ? describe : describe.skip

describeM11B5("M11-B-5 agent instance family (real DSH)", () => {
  let stub: Server
  let workspace = ""
  let delegated = false
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const body = chunks.length ? Buffer.concat(chunks).toString("utf8") : ""
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
      if (!delegated && body.includes("instance-delegate-probe")) {
        delegated = true
        send({
          id: "c",
          object: "chat.completion.chunk",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "call_instance_delegate",
                    type: "function",
                    function: {
                      name: "subagent",
                      arguments: JSON.stringify({
                        description: "instance probe child",
                        prompt: "child task for the agent instance probe",
                        agent_preset: "octo_make",
                      }),
                    },
                  },
                ],
              },
            },
          ],
        })
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "instance probe ok" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const address = stub.address()
    const port = typeof address === "object" && address ? address.port : 0

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m11-b5-"))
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
        provider: {
          "octo-b5": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo B5",
            options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "b5-key" },
            models: { "b5-model": { name: "B5 Model" } },
          },
        },
      }),
    )
    process.chdir(workspace)
    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN!
    process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
    process.env.OPENCODE_RUNTIME_PROFILE = "octo"
    process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node"
    process.env.OPENCODE_RUNTIME_PROVIDER = "octo-b5"
    process.env.OPENCODE_RUNTIME_MODEL = "b5-model"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
  }, 180_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
  })

  const childOf = async (rootSessionID: string) => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()
    for (let attempt = 0; attempt < 60; attempt++) {
      const items = (await runtime.control.listAllSessions()) as Array<Record<string, unknown>>
      const child = items.find((item) => item.parentSessionId === rootSessionID)
      if (child !== undefined) return child
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    return undefined
  }

  test("parent and child identities, catalog and parent edge survive a runtime restart", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, getRuntimeAgentInstances, promptRuntimeSession } = await import(
      "../../src/runtime/session-view"
    )
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const runtime = await getRuntime()

    const created = await createRuntimeSession({ directory: workspace, title: "m11 b5 family" })
    const rootMapping = RuntimeSessionMap.byOctoSession(created.id)!
    await promptRuntimeSession(created.id, [{ type: "text", text: "instance-delegate-probe" }], {
      route: { provider: "octo-b5", model: "b5-model" },
    })
    const child = await childOf(rootMapping.dshSessionID)
    expect(child).toBeDefined()
    const childSessionID = String(child!.sessionId)

    let view: Awaited<ReturnType<typeof getRuntimeAgentInstances>> | undefined
    let childInstance: RuntimeAgentInstance | undefined
    for (let attempt = 0; attempt < 40; attempt++) {
      view = await getRuntimeAgentInstances(created.id)
      childInstance = view?.instances.find((item) => item.dshSessionID === childSessionID)
      if (childInstance?.status === "succeeded") break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    expect(view?.rootID).toBe(`dsh:${rootMapping.dshSessionID}`)
    const rootInstance = view?.instances.find((item) => item.dshSessionID === rootMapping.dshSessionID)
    expect(rootInstance).toBeDefined()
    expect(rootInstance?.status).toBe("idle")
    expect(rootInstance?.finishedAt).toBeNumber()
    expect(childInstance).toMatchObject({
      id: `dsh:${childSessionID}`,
      dshSessionID: childSessionID,
      parentDSHSessionID: rootMapping.dshSessionID,
      parentInstanceID: `dsh:${rootMapping.dshSessionID}`,
      origin: "subagent",
      status: "succeeded",
    })
    expect(childInstance?.finishedAt).toBeNumber()
    expect(childInstance?.catalog).toMatchObject({ id: childSessionID })

    const before: RuntimeAgentInstance[] = view!.instances
    const beforeChild = childInstance!

    // E-4: after a runtime restart, the durable header/mapping identities and
    // the parent edge remain; cold instances are not live/idle.
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime()
    const after = await getRuntimeAgentInstances(created.id)
    const afterChild = after?.instances.find((item) => item.dshSessionID === childSessionID)
    expect(after?.rootID).toBe(view?.rootID)
    expect(after?.instances.map((item) => item.id).sort()).toEqual(before.map((item) => item.id).sort())
    expect(afterChild).toMatchObject({
      id: beforeChild.id,
      dshSessionID: childSessionID,
      parentDSHSessionID: rootMapping.dshSessionID,
      parentInstanceID: `dsh:${rootMapping.dshSessionID}`,
      preset: beforeChild.preset,
      status: "unknown",
    })
    expect(afterChild?.finishedAt).toBeUndefined()
    expect(afterChild?.live).not.toBe(true)
  }, 600_000)
})
