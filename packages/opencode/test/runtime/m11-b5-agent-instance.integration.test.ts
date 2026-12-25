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
  let at07ParentStarted = false
  let at07ChildAStarted = false
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  beforeAll(async () => {
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const body = chunks.length ? Buffer.concat(chunks).toString("utf8") : ""
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
      // The M12 title provider sends the first prompt to an auxiliary request;
      // answer it without consuming the delegation flags below.
      if (body.includes("Generate the session title") || body.includes("Update the session title")) {
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "M11-B-5 instance probe" } }] })
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }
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
      if (!at07ParentStarted && body.includes("at07-parent-probe")) {
        at07ParentStarted = true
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
                    id: "call_at07_child_a",
                    type: "function",
                    function: {
                      name: "subagent",
                      arguments: JSON.stringify({
                        name: "child-a",
                        description: "AT07 child A",
                        prompt: "at07-child-a-probe",
                      }),
                    },
                  },
                  {
                    index: 1,
                    id: "call_at07_child_b",
                    type: "function",
                    function: {
                      name: "subagent",
                      arguments: JSON.stringify({
                        name: "child-b",
                        description: "AT07 child B",
                        prompt: "at07-child-b-probe",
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
      // The parent's follow-up request contains the child prompts as tool-call
      // arguments; a fresh child session does not contain the parent's prompt.
      if (
        !at07ChildAStarted &&
        body.includes("at07-child-a-probe") &&
        !body.includes("at07-parent-probe")
      ) {
        at07ChildAStarted = true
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
                    id: "call_at07_grandchild",
                    type: "function",
                    function: {
                      name: "subagent",
                      arguments: JSON.stringify({
                        name: "grandchild",
                        description: "AT07 grandchild",
                        prompt: "at07-grandchild-probe",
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

    // E-1 recovering/lost: a running plan step with a live owner marks the
    // worker recovering while DSH is cold; a later dead-owner step marks lost.
    const { TaskPlan } = await import("../../src/runtime/task-plan")
    const { TaskRegistry } = await import("../../src/runtime/task-registry")
    const recoveryPlan = TaskPlan.create({
      title: "recovering plan worker",
      sessionID: created.id,
      steps: [{ id: "build", title: "Build", prompt: "build it", verify: false }],
    })
    const recoveryStep = recoveryPlan.steps[0]
    expect(TaskPlan.claim(recoveryPlan.planId, recoveryStep.stepId, { workerSessionID: created.id }).ok).toBe(true)
    const recoveryTask = TaskRegistry.get(recoveryStep.taskId)!
    TaskRegistry.update(recoveryStep.taskId, { payload: { ...(recoveryTask.payload ?? {}), attempts: 1 } })
    const recoveryView = await getRuntimeAgentInstances(created.id)
    const rootRecovering = recoveryView?.instances.find((item) => item.dshSessionID === rootMapping.dshSessionID)
    expect(rootRecovering?.status).toBe("recovering")

    const plan = TaskPlan.create({
      title: "lost plan worker",
      sessionID: created.id,
      steps: [{ id: "build", title: "Build", prompt: "build it", verify: false }],
    })
    const step = plan.steps[0]
    expect(TaskPlan.claim(plan.planId, step.stepId, { workerSessionID: created.id }).ok).toBe(true)
    const task = TaskRegistry.get(step.taskId)!
    TaskRegistry.update(step.taskId, { payload: { ...(task.payload ?? {}), ownerPid: 999999 } })
    const lostView = await getRuntimeAgentInstances(created.id)
    const rootLost = lostView?.instances.find((item) => item.dshSessionID === rootMapping.dshSessionID)
    expect(rootLost?.status).toBe("lost")
  }, 600_000)

  test("AT-07: two same-preset children run in parallel, one delegates again, and the hierarchy survives restart", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, getRuntimeAgentInstances, promptRuntimeSession } = await import(
      "../../src/runtime/session-view"
    )
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const runtime = await getRuntime(workspace, undefined, { explicit: true })

    const created = await createRuntimeSession({ directory: workspace, title: "m11 at07 family" })
    const rootMapping = RuntimeSessionMap.byOctoSession(created.id)!
    const rootSessionID = rootMapping.dshSessionID
    await promptRuntimeSession(created.id, [{ type: "text", text: "at07-parent-probe" }], {
      route: { provider: "octo-b5", model: "b5-model" },
    })

    type SessionItem = Record<string, unknown>
    const list = async () => (await runtime.control.listAllSessions()) as SessionItem[]
    let childA: SessionItem | undefined
    let childB: SessionItem | undefined
    let grandchild: SessionItem | undefined
    for (let attempt = 0; attempt < 120; attempt++) {
      const items = await list()
      const children = items.filter((item) => item.parentSessionId === rootSessionID)
      for (const child of children) {
        const nested = items.find((item) => item.parentSessionId === child.sessionId)
        if (nested !== undefined) {
          childA = child
          childB = children.find((candidate) => candidate.sessionId !== child.sessionId)
          grandchild = nested
          break
        }
      }
      if (childA !== undefined && childB !== undefined && grandchild !== undefined) break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    expect(childA).toBeDefined()
    expect(childB).toBeDefined()
    expect(grandchild).toBeDefined()

    let view: Awaited<ReturnType<typeof getRuntimeAgentInstances>> | undefined
    for (let attempt = 0; attempt < 80; attempt++) {
      view = await getRuntimeAgentInstances(created.id)
      const settled =
        view !== undefined &&
        view.instances.length >= 4 &&
        view.instances.every((item) => item.status === "succeeded" || item.status === "idle")
      if (settled) break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    expect(view?.rootID).toBe(`dsh:${rootSessionID}`)
    const childAID = String(childA!.sessionId)
    const childBID = String(childB!.sessionId)
    const grandchildID = String(grandchild!.sessionId)
    const rootInstance = view?.instances.find((item) => item.dshSessionID === rootSessionID)
    const childAInstance = view?.instances.find((item) => item.dshSessionID === childAID)
    const childBInstance = view?.instances.find((item) => item.dshSessionID === childBID)
    const grandchildInstance = view?.instances.find((item) => item.dshSessionID === grandchildID)
    expect(rootInstance).toBeDefined()
    expect(childAInstance).toBeDefined()
    expect(childBInstance).toBeDefined()
    expect(grandchildInstance).toBeDefined()
    // Same preset, different stable instance IDs: the two children must not be merged.
    expect(childAInstance?.preset).toBe(childBInstance?.preset)
    expect(childAInstance?.id).not.toBe(childBInstance?.id)
    expect(childAInstance).toMatchObject({
      parentDSHSessionID: rootSessionID,
      parentInstanceID: `dsh:${rootSessionID}`,
      origin: "subagent",
    })
    expect(childBInstance).toMatchObject({
      parentDSHSessionID: rootSessionID,
      parentInstanceID: `dsh:${rootSessionID}`,
      origin: "subagent",
    })
    expect(grandchildInstance).toMatchObject({
      parentDSHSessionID: childAID,
      parentInstanceID: `dsh:${childAID}`,
      origin: "subagent",
    })
    expect(childAInstance?.catalog).toMatchObject({ id: childAID })
    expect(childBInstance?.catalog).toMatchObject({ id: childBID })
    expect(childAInstance?.finishedAt).toBeNumber()
    expect(childBInstance?.finishedAt).toBeNumber()
    expect(grandchildInstance?.finishedAt).toBeNumber()

    const beforeIDs = view!.instances.map((item) => item.id).sort()
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime()
    const after = await getRuntimeAgentInstances(created.id)
    expect(after?.instances.map((item) => item.id).sort()).toEqual(beforeIDs)
    for (const [id, parent] of [
      [childAID, rootSessionID],
      [childBID, rootSessionID],
      [grandchildID, childAID],
    ] as const) {
      const instance = after?.instances.find((item) => item.dshSessionID === id)
      expect(instance).toMatchObject({
        id: `dsh:${id}`,
        parentDSHSessionID: parent,
        parentInstanceID: `dsh:${parent}`,
        origin: "subagent",
        status: "unknown",
      })
      expect(instance?.finishedAt).toBeUndefined()
    }
  }, 900_000)
})
