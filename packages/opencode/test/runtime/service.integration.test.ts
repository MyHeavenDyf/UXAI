import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server, type ServerResponse } from "node:http"
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises"
import { spawn } from "node:child_process"
import os from "node:os"
import path from "node:path"
import type { RuntimeAgentInstance } from "../../src/runtime/agent-instance"

const DSH_BIN = process.env.OCTO_DSH_BIN
const describeService = DSH_BIN ? describe : describe.skip

describeService("runtime service starts the DSH runtime from env alone", () => {
  let stub: Server
  let stubPort = 0
  /** Every model request the runtime sent to the stub provider. */
  const stubRequests: Array<Record<string, unknown>> = []
  /** The delegate-probe turn may only request one subagent; later turns answer. */
  let delegated = false
  let requestedWrite = false
  let rejectedChild: string | undefined
  /** M13 slow goal: hold one goal round open until the user pauses it. */
  let slowGoalResponse: ServerResponse | undefined
  let slowGoalRequests = 0

  /**
   * The stub and the runtime are shared by every test in this file, so one
   * test's goal rounds must not be counted by the next one. Wait until the
   * stub has been quiet for `quietMs` (bounded), instead of assuming it.
   */
  async function settleRequests(maxMs = 8_000, quietMs = 300) {
    const deadline = Date.now() + maxMs
    let last = stubRequests.length
    let quietSince = Date.now()
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      if (stubRequests.length !== last) {
        last = stubRequests.length
        quietSince = Date.now()
        continue
      }
      if (Date.now() - quietSince >= quietMs) return
    }
  }
  /** M13 slow clear: hold one goal round open until the user clears the goal. */
  let slowClearResponse: ServerResponse | undefined
  let slowClearRequests = 0
  /** File the workspace-change probe rewrites while its turn is open. */
  let changeTarget: string | undefined
  /** The workspace-change probe runs once; its follow-up request answers plainly. */
  let changed = false
  let workspace: string
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  let restoreApprovals: (() => void) | undefined

  beforeAll(async () => {
    // 4b9c2dd11 的原生写入门禁要求宿主决定（tool-bridge → Approvals.request）。
    // 集成用例没有权限 UI 答复，这里按"无人值守策略允许写工具"处理：测试意图是
    // 验证业务流，不是验证拒绝路径。
    const { Approvals } = await import("../../src/runtime/approval")
    const original = Approvals.request.bind(Approvals)
    Approvals.request = async (params, gate) => {
      if (params.callId === "call_child_write") {
        rejectedChild = params.sessionId
        return "rejected"
      }
      if (["bash", "write", "edit", "apply_patch"].includes(params.toolName)) return "allowed-once"
      return original(params, gate)
    }
    // Bun shares module state across test files in one process: restore it so the
    // approval suites that follow still see the real gate.
    restoreApprovals = () => {
      Approvals.request = original
    }
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const body = (chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}) as Record<string, unknown>
      stubRequests.push(body)
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)

      // The M12 title provider re-sends the first prompt in an auxiliary
      // request. Answer it without consuming the stateful M13/workspace probes.
      if (
        JSON.stringify(body).includes("Generate the session title") ||
        JSON.stringify(body).includes("Update the session title")
      ) {
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "session title" } }] })
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }

      // M13: hold the goal round open so the test can pause it while the
      // model request is still in flight. The abort must close this response.
      if (JSON.stringify(body).includes("M13 slow goal")) {
        slowGoalRequests += 1
        slowGoalResponse = res
        return
      }
      if (JSON.stringify(body).includes("M13 slow clear goal")) {
        slowClearRequests += 1
        slowClearResponse = res
        return
      }

      // A prompt marked `continue-probe` returns partial assistant text and
      // then drops the stream without a finish reason after one completed tool
      // step. The completed tool gives the turn reusable content, so the
      // product's continue overlay must treat it as resumable and submit a
      // recovery prompt.
      if (
        JSON.stringify(body).includes("continue-probe") &&
        !JSON.stringify(body).includes("octo:continue-recovery")
      ) {
        if (!JSON.stringify(body).includes('"role":"tool"')) {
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
                      id: "call_continue_read",
                      type: "function",
                      function: {
                        name: "read",
                        arguments: JSON.stringify({ file_path: path.join(workspace, "opencode.json") }),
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
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "partial" } }] })
        res.end()
        return
      }

      // An `octo_insight` session writes a relative file through DSH's native
      // write tool. The isolation layer must have moved its working directory
      // to `.octo/<session>/outputs` before the tool runs.
      if (
        JSON.stringify(body).includes("workdir-probe") &&
        !JSON.stringify(body).includes('"role":"tool"')
      ) {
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
                    id: "call_workdir_write",
                    type: "function",
                    function: {
                      name: "write",
                      arguments: JSON.stringify({ file_path: "probe.md", content: "insight output" }),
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

      // A prompt marked `workspace-change-probe` changes one file of the git
      // repository while the turn is open and runs one read-only tool call, so
      // `dsh-workspace-changes` records the turn after `turn/end` (M10-C-1).
      if (!changed && JSON.stringify(body).includes("workspace-change-probe")) {
        changed = true
        if (changeTarget) await writeFile(changeTarget, "changed by the probe turn\n")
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
                    id: "call_read_probe",
                    type: "function",
                    function: {
                      name: "read",
                      arguments: JSON.stringify({ file_path: path.join(workspace, "opencode.json") }),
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

      if (!requestedWrite && JSON.stringify(body).includes("child-write-probe") && !JSON.stringify(body).includes("delegate-probe")) {
        requestedWrite = true
        send({
          id: "c",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{
            index: 0, id: "call_child_write", type: "function",
            function: { name: "write", arguments: JSON.stringify({ file_path: path.join(workspace, "denied.txt"), content: "unexpected" }) },
          }] } }],
        })
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }

      // A prompt marked `delegate-probe` makes the model call DSH's `subagent`
      // tool with an OctoAgent agent preset; every other turn answers plainly.
      if (!delegated && JSON.stringify(body).includes("delegate-probe")) {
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
                    id: "call_delegate",
                    type: "function",
                    function: {
                      name: "subagent",
                      arguments: JSON.stringify({
                        description: "delegation probe",
                        prompt: "child-write-probe",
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
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "service OK" } }] })
      send({
        id: "c",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const address = stub.address()
    stubPort = typeof address === "object" && address ? address.port : 0

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-service-"))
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
    // OctoAgent project skill root mapped into DSH's skill-filesystem provider.
    await mkdir(path.join(workspace, ".opencode", "skill", "octo-demo"), { recursive: true })
    await writeFile(
      path.join(workspace, ".opencode", "skill", "octo-demo", "SKILL.md"),
      ["---", "name: octo-demo", "description: Demo skill for the runtime switch.", "---", "", "# Demo", ""].join("\n"),
    )
    await writeFile(
      path.join(workspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        mcp: {
          // Built-ins are disabled for the test; one OctoAgent server is mapped
          // into DSH's mcp-manager (phase 6).
          "uxr-tool": { type: "remote", url: "http://127.0.0.1:1/mcp", enabled: false },
          pixso: { type: "remote", url: "http://127.0.0.1:1/mcp", enabled: false },
          "octo-d2c": { type: "local", command: ["true"], enabled: false },
          "octo-test-mcp": { type: "remote", url: "http://127.0.0.1:1/mcp", enabled: true, timeout: 2000 },
        },
        provider: {
          "octo-service": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo Service",
            options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "service-key" },
            models: { "service-model": { name: "Service Model" } },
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
    process.env.OPENCODE_RUNTIME_PROVIDER = "octo-service"
    process.env.OPENCODE_RUNTIME_MODEL = "service-model"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"
  }, 180_000)

  afterAll(async () => {
    restoreApprovals?.()
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub.close(() => resolve()))
  })

  test("materializes the profile, starts bridges and runs a turn", async () => {
    const { getRuntime, runtimeStatus } = await import("../../src/runtime/service")
    const runtime = await getRuntime()

    const status = runtimeStatus()
    expect(status.enabled).toBe(true)
    expect(status.started).toBe(true)
    expect(status.modelBridge).toContain("http://127.0.0.1:")
    expect(status.toolBridge).toContain("http://127.0.0.1:")

    const sessionId = `ses_service_${Date.now().toString(36)}`
    const events: Array<{ type: string }> = []
    const unsubscribe = runtime.subscribe(sessionId, (event) => events.push(event as { type: string }))
    await runtime.submit(sessionId, [{ type: "text", text: "service probe" }])
    await runtime.wait(sessionId)
    await new Promise((resolve) => setTimeout(resolve, 500))
    unsubscribe()

    const committed = events.find(
      (event) => event.type === "message.committed" && (event as { role?: string }).role === "assistant",
    ) as { message?: { content?: Array<{ text?: string }> } } | undefined
    expect(committed).toBeDefined()
    const text = (committed?.message?.content ?? []).map((block) => block.text ?? "").join("")
    expect(text).toContain("service OK")
    expect(events.some((event) => event.type === "part.delta")).toBe(true)

    // The OctoAgent skill root is visible to the DSH runtime (phase 6).
    const injected = events
      .filter((event) => event.type === "message.committed")
      .map((event) => JSON.stringify((event as { message?: unknown }).message ?? ""))
      .join("\n")
    expect(injected).toContain("octo-demo")
  }, 240_000)

  test("continues an interrupted DSH turn through the product overlay", async () => {
    const {
      createRuntimeSession,
      promptRuntimeSession,
      continueRuntimeSession,
      getRuntimeSessionMessages,
    } = await import("../../src/runtime/session-view")

    const created = await createRuntimeSession({ directory: workspace, title: "continue probe" })
    const first = await promptRuntimeSession(created.id, [{ type: "text", text: "continue-probe" }])
    expect(first?.info.role).toBe("assistant")

    const before = (await getRuntimeSessionMessages(created.id)) ?? []
    expect(before.at(-1)?.info.role).toBe("assistant")
    expect((before.at(-1)?.info as { error?: unknown } | undefined)?.error).toBeDefined()

    const continued = await continueRuntimeSession(created.id)
    expect(continued?.info.role).toBe("assistant")

    const after = (await getRuntimeSessionMessages(created.id)) ?? []
    const recovery = after.find(
      (row) =>
        row.info.role === "user" &&
        row.parts.some(
          (part) =>
            part.type === "text" &&
            part.synthetic === true &&
            (part.metadata as { continue_recovery?: unknown } | undefined)?.continue_recovery === true,
        ),
    )
    expect(recovery).toBeDefined()
    const recoveryPart = recovery?.parts.find((part) => part.type === "text") as
      | { text?: string; metadata?: { continue_recovery?: unknown } }
      | undefined
    expect(recoveryPart?.text ?? "").not.toContain("octo:continue-recovery")
    expect(JSON.stringify(after)).toContain("service OK")
  }, 240_000)

  test("an octo_insight session writes into its outputs working directory", async () => {
    const { createRuntimeSession, promptRuntimeSession } = await import("../../src/runtime/session-view")

    const created = await createRuntimeSession({
      directory: workspace,
      title: "insight workdir",
      agent: "octo_insight",
    })
    const message = await promptRuntimeSession(created.id, [{ type: "text", text: "workdir-probe" }])
    expect(message?.info.role).toBe("assistant")

    const expected = path.join(workspace, ".octo", created.id, "outputs", "probe.md")
    expect(await Bun.file(expected).text()).toContain("insight output")
  }, 240_000)

  test("a background entry applies its per-run context only for that run", async () => {
    const { runBackgroundEntry } = await import("../../src/runtime/entry")
    const marker = "octo-backed-context-probe"
    let cleaned = false
    const entry = await runBackgroundEntry({
      directory: workspace,
      title: "context probe",
      agent: "octo_insight",
      parts: [{ type: "text", text: "context probe" }],
      context: () => `${marker}: only this scheduled run`,
      onCreated: (session) => {
        expect(session.id.startsWith("ses")).toBe(true)
        return () => {
          cleaned = true
        }
      },
    })
    expect(entry.sessionID.startsWith("ses")).toBe(true)
    expect(cleaned).toBe(true)
    expect(JSON.stringify(stubRequests)).toContain(marker)
  }, 240_000)

  test("creates, prompts, queues and aborts sessions on the default runtime", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const {
      createRuntimeSession,
      promptRuntimeSession,
      abortRuntimeSession,
      submitRuntimePromptAsync,
      getRuntimeSessionMessages,
    } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    const created = await createRuntimeSession({ directory: workspace, title: "created by test" })
    expect(created.id.startsWith("ses")).toBe(true)
    expect(created.title).toBe("created by test")
    expect(RuntimeSessionMap.byOctoSession(created.id)).toBeDefined()

    const message = await promptRuntimeSession(created.id, [{ type: "text", text: "created probe" }])
    expect(message?.info.role).toBe("assistant")

    // The async prompt contract queues the turn without waiting for it.
    expect(await submitRuntimePromptAsync(created.id, [{ type: "text", text: "async probe" }])).toBe(true)
    for (let attempt = 0; attempt < 40; attempt++) {
      const rows = (await getRuntimeSessionMessages(created.id)) ?? []
      if (rows.filter((row) => row.info.role === "assistant").length >= 2) break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    expect(JSON.stringify((await getRuntimeSessionMessages(created.id)) ?? [])).toContain("async probe")

    // Aborting an idle session is an idempotent success.
    expect(await abortRuntimeSession(created.id)).toBe(true)
  }, 240_000)

  test("M13 binds a native engine and masks the other path's tools", async () => {
    const { createRuntimeSession, getRuntimeSessionTools, promptRuntimeSession, setRuntimeTeamTasksEnabled } =
      await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    const native = await createRuntimeSession({ directory: workspace, title: "native probe" })
    await promptRuntimeSession(native.id, [{ type: "text", text: "native probe" }])
    const nativeTools = async () => (await getRuntimeSessionTools(native.id))?.tools ?? []
    let tools: string[] = []
    for (let attempt = 0; attempt < 60; attempt++) {
      tools = await nativeTools()
      if (tools.includes("get_goal")) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(tools).toContain("get_goal")
    expect(tools.some((name) => name.startsWith("octo_plan_"))).toBe(false)
    // DSH's Team mode is off by default, so the team tools are hidden even for
    // a native session until the user opens Teams.
    expect(tools).not.toContain("team_task_create")

    await setRuntimeTeamTasksEnabled(native.id, true)
    for (let attempt = 0; attempt < 60; attempt++) {
      tools = await nativeTools()
      if (tools.includes("team_task_create")) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(tools).toContain("team_task_create")
    await setRuntimeTeamTasksEnabled(native.id, false)
    for (let attempt = 0; attempt < 60; attempt++) {
      tools = await nativeTools()
      if (!tools.includes("team_task_create")) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(tools).not.toContain("team_task_create")

    const legacyID = `ses_legacy_${Date.now().toString(36)}`
    RuntimeSessionMap.upsert({
      dshSessionID: legacyID,
      octoSessionID: legacyID,
      directory: workspace,
      engine: "legacy",
      migrated: false,
    })
    await promptRuntimeSession(legacyID, [{ type: "text", text: "legacy probe" }])
    const legacyTools = async () => (await getRuntimeSessionTools(legacyID))?.tools ?? []
    let legacy: string[] = []
    for (let attempt = 0; attempt < 60; attempt++) {
      legacy = await legacyTools()
      if (legacy.includes("octo_plan_create")) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(legacy).toContain("octo_plan_create")
    expect(legacy).not.toContain("team_task_create")
    expect(legacy).not.toContain("get_goal")
  }, 240_000)

  test("M13 native /goal uses DSH's command plane and records a command", async () => {
    const {
      createRuntimeSession,
      commandRuntimeNative,
      getRuntimeGoal,
      getRuntimeSessionMessages,
      promptRuntimeSession,
      runtimeGoalAction,
    } = await import("../../src/runtime/session-view")
    const { TaskPlan } = await import("../../src/runtime/task-plan")

    const created = await createRuntimeSession({ directory: workspace, title: "goal probe" })
    await promptRuntimeSession(created.id, [{ type: "text", text: "goal seed" }])

    // A bare query is direct output: no model request, no goal created.
    // Auxiliary title/memory requests are background features, not the command.
    const conversationRequests = () =>
      stubRequests.filter((body) => {
        const text = JSON.stringify(body)
        return (
          !text.includes("Generate the session title") &&
          !text.includes("Update the session title") &&
          !text.includes("按系统提示的规则提取上述对话中的记忆")
        )
      })
    const before = conversationRequests().length
    const query = await commandRuntimeNative(created.id, "/goal")
    expect(query?.execution).not.toBeNull()
    expect(conversationRequests().length).toBe(before)
    expect((await getRuntimeGoal(created.id))?.goal ?? null).toBeNull()

    const createdGoal = await commandRuntimeNative(created.id, "/goal write the M13 acceptance report")
    expect(createdGoal?.execution).not.toBeNull()
    const rows = (await getRuntimeSessionMessages(created.id)) ?? []
    expect(
      rows.some((row) =>
        row.parts.some(
          (part) =>
            part.type === "text" &&
            part.text.includes("/goal write the M13 acceptance report") &&
            (part as { metadata?: { command?: unknown } }).metadata?.command !== undefined,
        ),
      ),
    ).toBe(true)
    const goal = await getRuntimeGoal(created.id)
    expect(goal?.goal?.objective).toBe("write the M13 acceptance report")

    // Pause and clear with the authoritative revision; the old TaskPlan path
    // must have no record for this native session.
    const current = (await getRuntimeGoal(created.id))?.goal
    expect(current).toBeDefined()
    await runtimeGoalAction(created.id, {
      action: "pause",
      ref: { id: current!.id as string, revision: current!.revision as number },
    })
    const paused = (await getRuntimeGoal(created.id))?.goal
    expect(paused?.phase).toBe("paused")
    await runtimeGoalAction(created.id, {
      action: "clear",
      ref: { id: paused!.id as string, revision: paused!.revision as number },
    })
    expect((await getRuntimeGoal(created.id))?.goal ?? null).toBeNull()
    expect(TaskPlan.list({ sessionIDs: [created.id] }).items).toHaveLength(0)
  }, 240_000)

  test("M14 T2 native commands keep extra context and image attachments", async () => {
    const { createRuntimeSession, commandRuntimeNative, getRuntimeGoal } = await import("../../src/runtime/session-view")
    const created = await createRuntimeSession({ directory: workspace, title: "command context probe" })
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
    const result = await commandRuntimeNative(created.id, "/goal image objective", [
      { type: "text", text: "with extra context", metadata: { command: "goal" } },
      { type: "text", text: "extra context" },
      { type: "file", mime: "image/png", filename: "probe.png", url: `data:image/png;base64,${png}` },
    ])
    expect(result?.execution).not.toBeNull()
    const goal = await getRuntimeGoal(created.id)
    expect(goal?.goal?.objective).toContain("image objective")
    expect(goal?.goal?.objective).toContain("extra context")
    expect(goal?.goal?.objective).not.toContain("with extra context")
  }, 240_000)

  test("M13 native /goal creates a brand-new session that was never prompted", async () => {
    const {
      createRuntimeSession,
      commandRuntimeNative,
      getRuntimeGoal,
      getRuntimeSessionMessages,
      runtimeGoalAction,
    } = await import("../../src/runtime/session-view")

    const created = await createRuntimeSession({ directory: workspace, title: "goal cold start" })
    const result = await commandRuntimeNative(created.id, "/goal cold start objective")
    expect(result?.execution).not.toBeNull()

    const rows = (await getRuntimeSessionMessages(created.id)) ?? []
    expect(
      rows.some((row) =>
        row.parts.some(
          (part) =>
            part.type === "text" &&
            part.text.includes("/goal cold start objective") &&
            (part as { metadata?: { command?: unknown } }).metadata?.command !== undefined,
        ),
      ),
    ).toBe(true)

    const goal = (await getRuntimeGoal(created.id))?.goal
    expect(goal).toBeDefined()
    expect(goal?.objective).toBe("cold start objective")
    await runtimeGoalAction(created.id, {
      action: "pause",
      ref: { id: goal!.id as string, revision: goal!.revision as number },
    })
    const paused = (await getRuntimeGoal(created.id))?.goal
    expect(paused?.phase).toBe("paused")
    await runtimeGoalAction(created.id, {
      action: "clear",
      ref: { id: paused!.id as string, revision: paused!.revision as number },
    })
  }, 240_000)

  test("M13 native goal auto-continues and stops at the round cap", async () => {
    const { createRuntimeSession, promptRuntimeSession, getRuntimeGoal, runtimeGoalAction } =
      await import("../../src/runtime/session-view")

    const created = await createRuntimeSession({ directory: workspace, title: "goal round probe" })
    await promptRuntimeSession(created.id, [{ type: "text", text: "goal round seed" }])
    const before = stubRequests.length
    await runtimeGoalAction(created.id, {
      action: "create",
      objective: "M13 auto round probe",
      maxGoalRounds: 1,
    })
    let goal = (await getRuntimeGoal(created.id))?.goal
    for (let attempt = 0; attempt < 120; attempt++) {
      goal = (await getRuntimeGoal(created.id))?.goal
      if (goal?.phase === "blocked") break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(stubRequests.length).toBeGreaterThan(before)
    expect(JSON.stringify(stubRequests.slice(before))).toContain("M13 auto round probe")
    expect(goal?.phase).toBe("blocked")
    expect((goal?.blockedReason as { code?: string } | undefined)?.code).toBe("round-limit")
    const current = (await getRuntimeGoal(created.id))?.goal
    expect(current).toBeDefined()
    await runtimeGoalAction(created.id, {
      action: "clear",
      ref: { id: current!.id as string, revision: current!.revision as number },
    })
  }, 240_000)

  test("M13 pausing a native goal takes effect while a goal round is in flight", async () => {
    const { createRuntimeSession, promptRuntimeSession, getRuntimeGoal, runtimeGoalAction } =
      await import("../../src/runtime/session-view")

    slowGoalRequests = 0
    await settleRequests()
    const created = await createRuntimeSession({ directory: workspace, title: "slow goal probe" })
    await promptRuntimeSession(created.id, [{ type: "text", text: "slow goal seed" }])
    await runtimeGoalAction(created.id, {
      action: "create",
      objective: "M13 slow goal",
      maxGoalRounds: 5,
    })
    try {
      let goal = (await getRuntimeGoal(created.id))?.goal
      for (let attempt = 0; attempt < 120 && slowGoalRequests === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      expect(slowGoalRequests).toBe(1)
      const before = stubRequests.length
      const current = (await getRuntimeGoal(created.id))?.goal
      expect(current).toBeDefined()
      await runtimeGoalAction(created.id, {
        action: "pause",
        ref: { id: current!.id as string, revision: current!.revision as number },
      })
      for (let attempt = 0; attempt < 100; attempt++) {
        goal = (await getRuntimeGoal(created.id))?.goal
        if (goal?.phase === "paused") break
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      expect(goal?.phase).toBe("paused")
      // The host control path takes effect while the long model request is still
      // open; a paused goal must not dispatch another round.
      expect(slowGoalResponse?.writableEnded ?? true).toBe(false)
      // The property under test is "no round after the pause is in effect". A
      // round DSH dispatches while the pause is still being applied belongs to
      // the in-flight window, so the baseline is taken once the goal reports
      // `paused`.
      // Counted per goal objective: the shared stub also serves the sessions
      // earlier tests left behind, so the global request count cannot decide
      // whether *this* goal dispatched another round.
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(slowGoalRequests).toBe(1)
  } finally {
    // A failed assertion must not leave the slow response open or the goal
    // running: either would be counted by the next test.
    if (slowGoalResponse !== undefined && !slowGoalResponse.destroyed) slowGoalResponse.end()
    const left = (await getRuntimeGoal(created.id).catch(() => undefined))?.goal
    if (left) {
      await runtimeGoalAction(created.id, {
        action: "clear",
        ref: { id: left.id as string, revision: left.revision as number },
      }).catch(() => {})
    }
  }
  }, 240_000)

  test("M13 clearing a native goal stops further auto rounds", async () => {
    const { createRuntimeSession, promptRuntimeSession, getRuntimeGoal, runtimeGoalAction } = await import(
      "../../src/runtime/session-view"
    )
    slowClearRequests = 0
    await settleRequests()
    const created = await createRuntimeSession({ directory: workspace, title: "slow clear probe" })
    await promptRuntimeSession(created.id, [{ type: "text", text: "slow clear seed" }])
    await runtimeGoalAction(created.id, {
      action: "create",
      objective: "M13 slow clear goal",
      maxGoalRounds: 5,
    })
    for (let attempt = 0; attempt < 120 && slowClearRequests === 0; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    expect(slowClearRequests).toBe(1)
    const current = (await getRuntimeGoal(created.id))?.goal
    expect(current).toBeDefined()
    const before = stubRequests.length
    await runtimeGoalAction(created.id, {
      action: "clear",
      ref: { id: current!.id as string, revision: current!.revision as number },
    })
    const cleared = (await getRuntimeGoal(created.id))?.goal
    expect(cleared ?? undefined).toBeUndefined()
    // Scoped to this goal's rounds: the shared stub also serves sessions earlier
    // tests left behind, so the global count cannot decide whether this goal
    // dispatched another round.
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(slowClearRequests).toBe(1)
    if (slowClearResponse !== undefined && !slowClearResponse.destroyed) slowClearResponse.end()
    await settleRequests()
  }, 240_000)

  test("M13 normal prompt adds no extra model requests", async () => {
    const { createRuntimeSession, promptRuntimeSession } = await import("../../src/runtime/session-view")
    await settleRequests()
    const created = await createRuntimeSession({ directory: workspace, title: "request count probe" })
    const before = stubRequests.length
    await promptRuntimeSession(created.id, [{ type: "text", text: "normal count probe" }])
    const delta = stubRequests.length - before
    console.log("M13_NORMAL_PROMPT_REQUESTS", delta)
    // One turn request; the product's title provider is the only possible
    // additional request and is part of the M12 baseline, not M13.
    expect(delta).toBeGreaterThanOrEqual(1)
    expect(delta).toBeLessThanOrEqual(2)
  }, 240_000)

  test("surfaces DSH sessions in the product session list and message view", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { listRuntimeSessionInfos, getRuntimeSessionInfo, getRuntimeSessionMessages, mergeRuntimeSessions } =
      await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { inspectMessages } = await import("../../src/server/routes/instance/message-inspect")
    const runtime = await getRuntime()

    const dshSessionID = `ses_view_${Date.now().toString(36)}`
    await runtime.submit(dshSessionID, [{ type: "text", text: "view probe" }])
    await runtime.wait(dshSessionID)

    const infos = await listRuntimeSessionInfos()
    const mapping = RuntimeSessionMap.get(dshSessionID)
    expect(mapping).toBeDefined()
    const info = infos.find((entry) => entry.id === mapping!.octoSessionID)
    expect(info).toBeDefined()
    // The product sees an ordinary session row: OctoAgent id format, project,
    // directory and timestamps.
    expect(info!.id.startsWith("ses")).toBe(true)
    expect(typeof info!.title).toBe("string")
    expect(typeof info!.projectID).toBe("string")
    expect(info!.time.updated).toBeGreaterThan(0)

    expect(String((await getRuntimeSessionInfo(mapping!.octoSessionID))?.id)).toBe(mapping!.octoSessionID)

    const messages = (await getRuntimeSessionMessages(mapping!.octoSessionID)) ?? []
    expect(messages.length).toBeGreaterThanOrEqual(2)
    expect(inspectMessages(messages).invalid).toEqual([])
    const text = messages.flatMap((message) => message.parts.map((part) => ("text" in part ? part.text : ""))).join("\n")
    expect(text).toContain("view probe")
    expect(text).toContain("service OK")

    // Merging with the in-tree list keeps both and never duplicates a session.
    const inTree = [{ id: mapping!.octoSessionID, time: { updated: 1 } }]
    const merged = await mergeRuntimeSessions(inTree)
    expect(merged.filter((entry) => entry.id === mapping!.octoSessionID)).toHaveLength(1)
    expect(merged.length).toBe(infos.length)
  }, 240_000)

  test("M13 native Teams board writes and CAS ownership on a real session", async () => {
    const {
      createRuntimeSession,
      promptRuntimeSession,
      getRuntimeTeamTasks,
      createRuntimeTeamTask,
      updateRuntimeTeamTask,
      setRuntimeTeamTasksEnabled,
    } = await import("../../src/runtime/session-view")

    const created = await createRuntimeSession({ directory: workspace, title: "native team board probe" })
    await promptRuntimeSession(created.id, [{ type: "text", text: "native team seed" }])
    await setRuntimeTeamTasksEnabled(created.id, true)
    const made = await createRuntimeTeamTask(created.id, {
      subject: "native shared task",
      description: "owned by the native path",
    })
    expect(made?.live).toBe(true)
    expect(made?.task.subject).toBe("native shared task")
    const claimed = await updateRuntimeTeamTask(created.id, {
      taskId: made!.task.id,
      expectedRevision: made!.task.revision,
      action: "claim",
    })
    expect(claimed?.task.status).toBe("in_progress")
    expect(claimed?.task.ownerName).toBeDefined()
    const completed = await updateRuntimeTeamTask(created.id, {
      taskId: claimed!.task.id,
      expectedRevision: claimed!.task.revision,
      action: "complete",
    })
    expect(completed?.task.status).toBe("completed")
    const board = await getRuntimeTeamTasks(created.id)
    expect(board?.live).toBe(true)
    expect(board?.tasks?.some((task) => task.id === made!.task.id && task.status === "completed")).toBe(true)
    await setRuntimeTeamTasksEnabled(created.id, false)
  }, 240_000)

  test("M13 a fork is a new native root and does not copy the legacy board plan", async () => {
    const {
      createRuntimeSession,
      promptRuntimeSession,
      getRuntimeGoal,
      runtimeGoalAction,
      forkRuntimeSession,
    } = await import("../../src/runtime/session-view")
    const { TaskPlan } = await import("../../src/runtime/task-plan")

    const source = await createRuntimeSession({ directory: workspace, title: "fork source" })
    await promptRuntimeSession(source.id, [{ type: "text", text: "fork seed" }])
    await runtimeGoalAction(source.id, { action: "create", objective: "fork goal", maxGoalRounds: 5 })
    const current = (await getRuntimeGoal(source.id))?.goal
    expect(current).toBeDefined()
    await runtimeGoalAction(source.id, {
      action: "pause",
      ref: { id: current!.id as string, revision: current!.revision as number },
    })
    // The fork copies the goal from the durable summary. Let the paused phase
    // settle before forking so this assertion does not race the summary write.
    for (let attempt = 0; attempt < 100; attempt++) {
      const sourceGoal = (await getRuntimeGoal(source.id))?.goal
      if (sourceGoal?.phase === "paused") break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const pausedSource = (await getRuntimeGoal(source.id))?.goal
    expect(pausedSource?.phase).toBe("paused")
    const fork = await forkRuntimeSession(source.id)
    expect(fork).toBeDefined()
    const forkGoal = (await getRuntimeGoal(fork!.id))?.goal
    expect(forkGoal).toMatchObject({ objective: "fork goal", phase: "paused" })
    expect((forkGoal as { activation?: string } | undefined)?.activation).toBe("disarmed")
    expect(TaskPlan.list({ sessionIDs: [fork!.id] }).items).toHaveLength(0)
    // The source remains paused; the fork did not inherit board write authority.
    for (const id of [source.id, fork!.id]) {
      const goal = (await getRuntimeGoal(id))?.goal
      if (!goal) continue
      await runtimeGoalAction(id, {
        action: "clear",
        ref: { id: goal.id as string, revision: goal.revision as number },
      })
    }
  }, 240_000)

  test("exposes the essential DSH tool surface (R-53 measurement)", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()
    const { tools } = (await runtime.control.tools()) as { tools: Array<{ name: string }> }
    const names = new Set(tools.map((tool) => tool.name))
    console.log(
      "M13_TOOL_SURFACE",
      JSON.stringify({ count: names.size, jsonBytes: JSON.stringify(tools).length }),
    )
    // Native DSH tools the product agents rely on.
    for (const name of ["bash", "read", "write", "edit", "glob", "grep", "todo_write", "subagent"]) {
      expect(names.has(name)).toBe(true)
    }
    // M13: the native Goal and Team tools are registered. DSH selects the
    // Team tools per root mode; the runtime plugin masks them for legacy
    // engines, so this global probe sees the registration, not every Agent's
    // effective view.
    for (const name of ["get_goal", "create_goal", "update_goal"]) {
      expect(names.has(name)).toBe(true)
    }
    for (const name of ["team_task_create", "team_task_list", "team_task_get", "team_task_update"]) {
      expect(names.has(name)).toBe(true)
    }
    // Bridged OctoAgent tools are registered for the agents that may use them.
    // `websearch` depends on the provider (only opencode/EXA expose it), so a
    // generic provider like this test's does not show it. Insight-only tools
    // are deliberately not bridged (the synthetic context has no account
    // identity; ninth review P0-01).
    expect(names.has("extract_document")).toBe(true)
    for (const name of ["knowledge_search", "insight_report_search", "get_session_identity"]) {
      expect(names.has(name)).toBe(false)
    }
  }, 120_000)

  test("applies the OctoAgent agent tool policy to presets (R-53)", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()
    const names = async (preset?: string) =>
      (await runtime.control.tools(preset)).tools.map((tool) => tool.name)

    // Preset plugins activate asynchronously (tool bridge registration), so wait
    // until the restriction is visible.
    let make = await names("octo_make")
    for (let attempt = 0; attempt < 30 && make.includes("extract_document"); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      make = await names("octo_make")
    }
    const global = await names()

    // The global surface has these tools; the octo_make preset removes them
    // because its OctoAgent policy denies them as whole tools.
    expect(global).toContain("extract_document")
    expect(global).toContain("todo_write")
    expect(global).toContain("edit")
    expect(make).not.toContain("extract_document")
    expect(make).not.toContain("todo_write")
    expect(make).not.toContain("edit")
    // A tool with pattern-scoped rules (`task` → specific subagent types) is not
    // masked at the tool level, so octo_make delegation still works.
    expect(make).toContain("subagent")
  }, 120_000)

  test("injects the product agent persona into the DSH model request (P0-03)", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, promptRuntimeSession } = await import("../../src/runtime/session-view")
    await getRuntime()

    // Design agent: its prompt must reach the provider request through
    // DSH → model bridge → buildRuntimeContext.
    stubRequests.length = 0
    const design = await createRuntimeSession({ directory: workspace, title: "persona design", agent: "octo_design" })
    await promptRuntimeSession(design.id, [{ type: "text", text: "persona design probe" }])
    const designBody = stubRequests
      .map((request) => JSON.stringify(request))
      .filter((body) => body.includes("persona design probe"))
      .join("\n")
    expect(designBody).toContain("你是一位资深设计师")

    // A different session/agent must get a different context (no cross-bleed).
    stubRequests.length = 0
    const insight = await createRuntimeSession({ directory: workspace, title: "persona insight", agent: "octo_insight" })
    await promptRuntimeSession(insight.id, [{ type: "text", text: "persona insight probe" }])
    // The M12 title provider is an auxiliary request that re-sends the first
    // prompt. A late title request for the design session must not be counted
    // as the insight session's model context.
    const insightBody = stubRequests
      .map((request) => JSON.stringify(request))
      .filter((body) => body.includes("persona insight probe"))
      .join("\n")
    expect(insightBody).toContain("你是专业的用户研究分析师")
    expect(insightBody).not.toContain("你是一位资深设计师")
  }, 240_000)

  test("archives, pins, lists children/todos and deletes a DSH session (P1-06)", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const {
      createRuntimeSession,
      promptRuntimeSession,
      listRuntimeSessionInfos,
      archiveRuntimeSession,
      pinRuntimeSession,
      listRuntimeChildren,
      getRuntimeSessionTodos,
      deleteRuntimeSession,
      getRuntimeSessionInfo,
    } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const fs = await import("node:fs/promises")
    const nodePath = await import("node:path")
    const nodeFs = await import("node:fs")
    await getRuntime()

    const created = await createRuntimeSession({ directory: workspace, title: "crud probe" })
    await promptRuntimeSession(created.id, [{ type: "text", text: "crud probe" }])
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!
    expect(mapping).toBeDefined()

    // Archive hides it from the default list; archived:true still shows it.
    await archiveRuntimeSession(created.id, true)
    const visible = await listRuntimeSessionInfos({ directory: workspace })
    expect(visible.some((info) => String(info.id) === created.id)).toBe(false)
    const archived = await listRuntimeSessionInfos({ directory: workspace, archived: true })
    const archivedInfo = archived.find((info) => String(info.id) === created.id)
    expect(archivedInfo).toBeDefined()
    expect(archivedInfo?.time.archived).toBeGreaterThan(0)

    // Unarchive restores it; pin exposes it in the pinned filter.
    await archiveRuntimeSession(created.id, false)
    expect((await listRuntimeSessionInfos({ directory: workspace })).some((info) => String(info.id) === created.id)).toBe(true)
    await pinRuntimeSession(created.id, true)
    const pinned = await listRuntimeSessionInfos({ directory: workspace, pinned: true })
    expect(pinned.some((info) => String(info.id) === created.id)).toBe(true)
    expect((await getRuntimeSessionInfo(created.id))?.pinned).toBe(true)

    // Children/todos are served (empty is a valid answer for a fresh session).
    expect(await listRuntimeChildren(created.id)).toEqual([])
    expect(await getRuntimeSessionTodos(created.id)).toEqual([])

    // Delete removes the product rows and the on-disk DSH log; a restarted
    // runtime cannot resurrect it.
    const home = process.env.OPENCODE_RUNTIME_DSH_HOME!
    const sessionDirs = () => {
      const root = nodePath.join(home, "sessions")
      if (!nodeFs.existsSync(root)) return []
      return nodeFs
        .readdirSync(root)
        .map((scope) => nodePath.join(root, scope, mapping.dshSessionID))
        .filter((dir) => nodeFs.existsSync(dir))
    }
    expect(sessionDirs().length).toBe(1)
    expect(await deleteRuntimeSession(created.id)).toBe(true)
    expect(RuntimeSessionMap.byOctoSession(created.id)).toBeUndefined()
    expect(sessionDirs()).toEqual([])
    const afterDelete = await listRuntimeSessionInfos({ directory: workspace, archived: true })
    expect(afterDelete.some((info) => String(info.id) === created.id)).toBe(false)
    void fs
  }, 240_000)

  test("pages a DSH session's history and answers the standard prompt contract", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const {
      listRuntimeSessionInfos,
      pageRuntimeSessionMessages,
      promptRuntimeSession,
      getRuntimeSessionMessages,
      readRuntimeMessages,
    } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const runtime = await getRuntime()

    const dshSessionID = `ses_page_${Date.now().toString(36)}`
    await runtime.submit(dshSessionID, [{ type: "text", text: "first probe" }])
    await runtime.wait(dshSessionID)

    // The standard prompt contract (R-46): submit through the product shape and
    // get the assistant message back.
    const infos = await listRuntimeSessionInfos()
    const mapping = RuntimeSessionMap.get(dshSessionID)
    expect(mapping).toBeDefined()
    expect(infos.some((info) => info.id === mapping!.octoSessionID)).toBe(true)

    const message = await promptRuntimeSession(mapping!.octoSessionID, [{ type: "text", text: "second probe" }])
    expect(message?.info.role).toBe("assistant")
    const text = (message?.parts ?? []).map((part) => ("text" in part ? part.text : "")).join("")
    expect(text).toContain("service OK")

    const all = (await getRuntimeSessionMessages(mapping!.octoSessionID)) ?? []
    expect(all.length).toBeGreaterThanOrEqual(4)

    // P1-02: the shared reader must take the paging branch when a limit is set
    // (and the full branch without one) — both HTTP backends use it.
    const onePage = await readRuntimeMessages(mapping!.octoSessionID, { limit: 1 })
    expect(onePage?.items.length).toBe(1)
    const fullRead = await readRuntimeMessages(mapping!.octoSessionID, {})
    expect(fullRead?.items.length).toBe(all.length)

    // Paging walks backwards with an opaque cursor, never repeats a row and
    // ends without a cursor. Rows created in the same millisecond are ordered
    // by id, so the page order is checked by time, not by event order.
    const seen: string[] = []
    const times: number[] = []
    let cursor: string | undefined
    for (let page = 0; page < 10; page++) {
      const result = await pageRuntimeSessionMessages(mapping!.octoSessionID, { limit: 1, before: cursor })
      expect(result).toBeDefined()
      seen.push(...result!.items.map((row) => row.info.id))
      times.push(...result!.items.map((row) => row.info.time.created))
      cursor = result!.cursor
      if (!cursor) break
    }
    expect(seen.length).toBe(all.length)
    expect(new Set(seen).size).toBe(all.length)
    expect([...seen].sort()).toEqual(all.map((row) => row.info.id).sort())
    expect(times.every((time, index) => index === 0 || time <= times[index - 1]!)).toBe(true)
  }, 240_000)

  test("republishes committed DSH messages on the product event bus", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, promptRuntimeSession, getRuntimeSessionMessages } = await import(
      "../../src/runtime/session-view"
    )
    const { Bus } = await import("../../src/bus")
    const { WithInstance } = await import("../../src/project/with-instance")
    const { AppRuntime } = await import("../../src/effect/app-runtime")
    const { Effect } = await import("effect")
    await getRuntime()

    const seen: Array<{ type: string; properties: Record<string, unknown> }> = []
    const unsubscribe = await WithInstance.provide({
      directory: workspace,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const bus = yield* Bus.Service
            return yield* bus.subscribeAllCallback((event: { type: string; properties: Record<string, unknown> }) => {
              seen.push(event)
            })
          }),
        ),
    })

    const created = await createRuntimeSession({ directory: workspace, title: "bus probe" })
    await promptRuntimeSession(created.id, [{ type: "text", text: "bus probe" }])
    await new Promise((resolve) => setTimeout(resolve, 1_000))
    unsubscribe()

    const rows = (await getRuntimeSessionMessages(created.id)) ?? []
    const messageIds = new Set<string>(rows.map((row) => row.info.id))
    const partIds = new Set<string>(rows.flatMap((row) => row.parts.map((part) => part.id)))

    const provisional = (id: unknown) =>
      typeof id === "string" && (id.startsWith("msg_stream_") || id.startsWith("prt_msg_stream_"))
    const updated = seen.filter(
      (event) => event.type === "message.updated" && event.properties.sessionID === created.id,
    )
    const parts = seen.filter(
      (event) => event.type === "message.part.updated" && event.properties.sessionID === created.id,
    )
    const finalUpdated = updated.filter((event) => !provisional((event.properties.info as { id?: string }).id))
    const finalParts = parts.filter((event) => !provisional((event.properties.part as { id?: string }).id))
    expect(finalUpdated.length).toBeGreaterThan(0)
    expect(finalParts.length).toBeGreaterThan(0)
    // Authoritative events carry exactly the ids the history read model returns.
    expect(finalUpdated.every((event) => messageIds.has((event.properties.info as { id: string }).id))).toBe(true)
    expect(finalParts.every((event) => partIds.has((event.properties.part as { id: string }).id))).toBe(true)

    // Token-level deltas either stream into a provisional row (D-096, removed at
    // commit) or are replayed from the durable stream right after the commit.
    const deltas = seen.filter(
      (event) => event.type === "message.part.delta" && event.properties.sessionID === created.id,
    )
    expect(deltas.length).toBeGreaterThan(0)
    expect(
      deltas.every((event) => {
        const messageID = event.properties.messageID as string
        return messageIds.has(messageID) || provisional(messageID)
      }),
    ).toBe(true)
    expect(
      deltas.every((event) => {
        const partID = event.properties.partID as string
        return partIds.has(partID) || partID.startsWith("prt_msg_stream_")
      }),
    ).toBe(true)
    if (deltas.some((event) => provisional(event.properties.messageID))) {
      // A provisional row must be removed when the committed row arrives.
      expect(
        seen.some(
          (event) => event.type === "message.removed" && provisional(event.properties.messageID),
        ),
      ).toBe(true)
    }

    const textByPart = new Map<string, string>()
    for (const event of deltas) {
      const partID = event.properties.partID as string
      textByPart.set(partID, `${textByPart.get(partID) ?? ""}${event.properties.delta as string}`)
    }
    for (const [partID, text] of textByPart) {
      // Only catch-up deltas target committed parts; live deltas target the
      // provisional row that is removed before the commit.
      if (!partIds.has(partID)) continue
      const part = rows.flatMap((row) => row.parts).find((candidate) => candidate.id === partID)
      expect(part && "text" in part ? part.text : "").toBe(text)

      // P1-01: the app reducer appends deltas, so the authoritative snapshot
      // must come last and the shaping snapshot must start empty.
      // (provisional part ids are skipped above)
      const related = seen.filter(
        (event) =>
          (event.properties.part as { id?: string } | undefined)?.id === partID || event.properties.partID === partID,
      )
      const snapshots = related.filter((event) => event.type === "message.part.updated")
      expect((snapshots[0]?.properties.part as { text?: string }).text ?? "").toBe("")
      expect((snapshots.at(-1)?.properties.part as { text?: string }).text).toBe(text)
      const lastDeltaAt = seen.indexOf(related.filter((event) => event.type === "message.part.delta").at(-1)!)
      const lastSnapshotAt = seen.indexOf(snapshots.at(-1)!)
      expect(lastDeltaAt).toBeLessThan(lastSnapshotAt)
    }
  }, 240_000)

  test("forks a DSH session at the head and at a specific message", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, promptRuntimeSession, getRuntimeSessionMessages, forkRuntimeSession } = await import(
      "../../src/runtime/session-view"
    )
    await getRuntime()

    const created = await createRuntimeSession({ directory: workspace, title: "fork probe" })
    await promptRuntimeSession(created.id, [{ type: "text", text: "first turn" }])
    await promptRuntimeSession(created.id, [{ type: "text", text: "second turn" }])

    const rows = (await getRuntimeSessionMessages(created.id)) ?? []
    const firstUser = rows.find((row) => row.info.role === "user")
    expect(firstUser).toBeDefined()

    // Fork at a specific message: the message id is resolved to its event seq.
    const forked = await forkRuntimeSession(created.id, { messageID: firstUser!.info.id })
    expect(forked).toBeDefined()
    expect(forked!.id).not.toBe(created.id)
    const forkedRows = (await getRuntimeSessionMessages(forked!.id)) ?? []
    expect(forkedRows.length).toBeGreaterThan(0)
    expect(forkedRows.length).toBeLessThanOrEqual(rows.length)

    // M14 T5: `before` excludes the target message and everything after it.
    const beforeFirst = await forkRuntimeSession(created.id, {
      messageID: firstUser!.info.id,
      before: true,
    })
    expect(beforeFirst).toBeDefined()
    expect(beforeFirst!.id).not.toBe(created.id)
    const beforeRows = (await getRuntimeSessionMessages(beforeFirst!.id)) ?? []
    expect(beforeRows.some((row) => row.info.id === firstUser!.info.id)).toBe(false)
    expect(beforeRows.length).toBeLessThan(rows.length)

    // Head fork.
    const head = await forkRuntimeSession(created.id)
    expect(head).toBeDefined()
    expect(head!.id).not.toBe(created.id)
  }, 240_000)

  test("a fork given an explicit title is renamed (D-115)", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, promptRuntimeSession, forkRuntimeSession, renameRuntimeSession, listRuntimeSessionInfos } =
      await import("../../src/runtime/session-view")
    await getRuntime()

    const created = await createRuntimeSession({ directory: workspace, title: "fork title probe" })
    await promptRuntimeSession(created.id, [{ type: "text", text: "first turn" }])

    const forked = await forkRuntimeSession(created.id)
    expect(forked).toBeDefined()
    // A DSH fork takes no title: without an explicit one the fork inherits the
    // parent's title rather than showing an empty row.
    expect(forked!.title).toBe("fork title probe")

    // The product route renames the fork when the caller supplies a title.
    const titled = await renameRuntimeSession(forked!.id, "forked branch")
    expect(titled?.title).toBe("forked branch")

    const infos = await listRuntimeSessionInfos({ directory: workspace })
    expect(infos.find((info) => info.id === forked!.id)?.title).toBe("forked branch")
    // The parent keeps its own title.
    expect(infos.find((info) => info.id === created.id)?.title).toBe("fork title probe")
  }, 240_000)

  test("exports a DSH session into a portable bundle that imports cleanly", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, promptRuntimeSession } = await import("../../src/runtime/session-view")
    const { exportRuntimeSession } = await import("../../src/runtime/portable")
    const { importPortableSession } = await import("../../src/session/portable")
    const { Session } = await import("../../src/session/session")
    const { WithInstance } = await import("../../src/project/with-instance")
    const { AppRuntime } = await import("../../src/effect/app-runtime")
    const { Effect } = await import("effect")
    const fs = await import("node:fs/promises")
    const nodeOs = await import("node:os")
    const nodePath = await import("node:path")
    await getRuntime()

    const created = await createRuntimeSession({ directory: workspace, title: "export probe" })
    await promptRuntimeSession(created.id, [{ type: "text", text: "export me" }])

    const out = nodePath.join(await fs.mkdtemp(nodePath.join(nodeOs.tmpdir(), "octo-export-")), "session.zip")
    const exported = await exportRuntimeSession(created.id, out)
    expect(exported?.sessions).toBe(1)
    expect((await fs.stat(out)).size).toBeGreaterThan(0)

    // Round-trip: the in-tree importer must accept the bundle and keep the text.
    const target = await fs.mkdtemp(nodePath.join(nodeOs.tmpdir(), "octo-import-"))
    const imported = await WithInstance.provide({
      directory: target,
      fn: () => AppRuntime.runPromise(importPortableSession(out)),
    })
    expect(imported.sessions).toBe(1)
    const rows = await WithInstance.provide({
      directory: target,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            return yield* sessions.messages({ sessionID: imported.sessionID })
          }),
        ),
    })
    expect(JSON.stringify(rows)).toContain("export me")
  }, 240_000)

  test("revert, edit and delete are display-only overlays for DSH sessions", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const {
      createRuntimeSession,
      promptRuntimeSession,
      getRuntimeSessionMessages,
      revertRuntimeSession,
      unrevertRuntimeSession,
      deleteRuntimeMessage,
      editRuntimePart,
    } = await import("../../src/runtime/session-view")
    const { exportRuntimeSession } = await import("../../src/runtime/portable")
    const { importPortableSession } = await import("../../src/session/portable")
    const { Session } = await import("../../src/session/session")
    const { WithInstance } = await import("../../src/project/with-instance")
    const { AppRuntime } = await import("../../src/effect/app-runtime")
    const { Effect } = await import("effect")
    const fs = await import("node:fs/promises")
    const nodeOs = await import("node:os")
    const nodePath = await import("node:path")
    await getRuntime()

    const created = await createRuntimeSession({ directory: workspace, title: "overlay probe" })
    await promptRuntimeSession(created.id, [{ type: "text", text: "overlay one" }])
    await promptRuntimeSession(created.id, [{ type: "text", text: "overlay two" }])
    const before = (await getRuntimeSessionMessages(created.id)) ?? []
    const firstUser = before.find((row) => row.info.role === "user")
    expect(firstUser).toBeDefined()

    // Revert hides later messages; unrevert restores them.
    const reverted = await revertRuntimeSession(created.id, firstUser!.info.id)
    expect(reverted).toBeDefined()
    const afterRevert = (await getRuntimeSessionMessages(created.id)) ?? []
    expect(afterRevert.length).toBeLessThan(before.length)
    await unrevertRuntimeSession(created.id)
    expect(((await getRuntimeSessionMessages(created.id)) ?? []).length).toBe(before.length)

    // Edit one part (display-only).
    const target = (await getRuntimeSessionMessages(created.id))![0]!
    editRuntimePart(created.id, target.info.id, target.parts[0]!.id, "edited overlay text")
    const edited = (await getRuntimeSessionMessages(created.id)) ?? []
    expect((edited[0]!.parts[0] as { text: string }).text).toBe("edited overlay text")

    // Delete hides one message and the exported bundle excludes it.
    deleteRuntimeMessage(created.id, target.info.id)
    expect((await getRuntimeSessionMessages(created.id))!.some((row) => row.info.id === target.info.id)).toBe(false)

    const out = nodePath.join(await fs.mkdtemp(nodePath.join(nodeOs.tmpdir(), "octo-overlay-export-")), "session.zip")
    const exported = await exportRuntimeSession(created.id, out)
    expect(exported?.sessions).toBe(1)
    const target2 = await fs.mkdtemp(nodePath.join(nodeOs.tmpdir(), "octo-overlay-import-"))
    const imported = await WithInstance.provide({
      directory: target2,
      fn: () => AppRuntime.runPromise(importPortableSession(out)),
    })
    const rows = await WithInstance.provide({
      directory: target2,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            return yield* sessions.messages({ sessionID: imported.sessionID })
          }),
        ),
    })
    const text = JSON.stringify(rows)
    expect(text).toContain("overlay two")
    expect(text).not.toContain("edited overlay text")
  }, 240_000)

  test("runs a scheduled task through the DSH runtime (P0-08)", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { Schedule } = await import("../../src/schedule/schedule")
    const { ScheduleRunTable, ScheduleTaskTable } = await import("../../src/schedule/schedule.sql")
    const { tick } = await import("../../src/schedule/worker")
    const { Bus } = await import("../../src/bus")
    const { Session } = await import("../../src/session/session")
    const { SessionPrompt } = await import("../../src/session/prompt")
    const { Provider } = await import("../../src/provider/provider")
    const { Database } = await import("../../src/storage/db")
    const { WithInstance } = await import("../../src/project/with-instance")
    const { AppRuntime } = await import("../../src/effect/app-runtime")
    const { Effect, Exit, Scope } = await import("effect")
    const { eq } = await import("drizzle-orm")
    await getRuntime()

    const created = await WithInstance.provide({
      directory: workspace,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const schedule = yield* Schedule.Service
            return yield* schedule.create({
              name: "runtime scheduled",
              prompt: "scheduled probe",
              schedule_kind: "daily",
              time: "23:59",
              source: "user",
            })
          }),
        ),
    })
    Database.use((db) =>
      db
        .update(ScheduleTaskTable)
        .set({ next_run_at: Date.now() - 1000 })
        .where(eq(ScheduleTaskTable.id, created.id))
        .run(),
    )

    await WithInstance.provide({
      directory: workspace,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const schedule = yield* Schedule.Service
            const sessions = yield* Session.Service
            const prompts = yield* SessionPrompt.Service
            const provider = yield* Provider.Service
            const bus = yield* Bus.Service
            const state = { directory: workspace, active: new Set<string>(), workerScope: yield* Scope.make() }
            yield* tick({ bus, schedule, sessions, prompts, provider }, state)
            // Wait for the forked run to settle before closing its scope.
            for (let attempt = 0; attempt < 120; attempt += 1) {
              const row = Database.use((db) =>
                db.select().from(ScheduleRunTable).where(eq(ScheduleRunTable.task_id, created.id)).get(),
              )
              if (row !== undefined && row.status !== "running") break
              yield* Effect.sleep(500)
            }
            yield* Scope.close(state.workerScope, Exit.void)
          }),
        ),
    })

    const run = Database.use((db) =>
      db.select().from(ScheduleRunTable).where(eq(ScheduleRunTable.task_id, created.id)).get(),
    )
    expect(run?.status).toBe("success")
    const mapping = RuntimeSessionMap.get(run!.session_id as string)
    expect(mapping).toBeDefined()
    // The scheduled run is a real product session backed by the DSH runtime.
    const { getRuntimeSessionMessages } = await import("../../src/runtime/session-view")
    const rows = (await getRuntimeSessionMessages(mapping!.octoSessionID)) ?? []
    expect(JSON.stringify(rows)).toContain("scheduled probe")
    expect(JSON.stringify(rows)).toContain("service OK")
  }, 240_000)

  test("admits a non-image attachment into the DSH attachment store", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, promptRuntimeSession } = await import("../../src/runtime/session-view")
    const runtime = await getRuntime()

    const created = await createRuntimeSession({ directory: workspace, title: "attachment probe" })
    const message = await promptRuntimeSession(created.id, [
      { type: "text", text: "read this file" },
      {
        type: "file",
        mime: "text/plain",
        filename: "notes.txt",
        url: `data:text/plain;base64,${Buffer.from("hello attachment").toString("base64")}`,
      },
    ])
    expect(message?.info.role).toBe("assistant")

    const page = await runtime.control.events(created.id, 0, 10_000)
    expect(JSON.stringify(page.events)).toContain('"type":"file"')
    const attachments = await runtime.control.sessionAttachments(created.id)
    expect(attachments.attachments.some((attachment) => attachment.kind === "file")).toBe(true)
  }, 240_000)

  test("materializes a DSH session's attachments into the asset library", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { listRuntimeSessionInfos, materializeRuntimeSessionAssets } = await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { stat } = await import("node:fs/promises")
    const nodePath = await import("node:path")
    const runtime = await getRuntime()

    // 1×1 PNG; DSH admits it into its durable attachment store.
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
    const dshSessionID = `ses_asset_${Date.now().toString(36)}`
    await runtime.submit(dshSessionID, [{ type: "image", mimeType: "image/png", data: png, name: "probe.png" }])
    await runtime.wait(dshSessionID)

    await listRuntimeSessionInfos()
    const mapping = RuntimeSessionMap.get(dshSessionID)
    expect(mapping).toBeDefined()

    const materialized = await materializeRuntimeSessionAssets(mapping!.octoSessionID, workspace)
    expect(materialized?.files.length).toBeGreaterThan(0)
    const file = materialized!.files[0]!
    expect(file.name).toContain("probe")
    expect(file.path).toContain(nodePath.join(".octo", mapping!.octoSessionID, "outputs"))
    expect((await stat(file.path)).size).toBeGreaterThan(0)

    // Materialization is idempotent.
    const again = await materializeRuntimeSessionAssets(mapping!.octoSessionID, workspace)
    expect(again?.files.map((entry) => entry.path)).toEqual(materialized!.files.map((entry) => entry.path))

    // R-47: the same attachment joins the Studio history index (R-47).
    const { syncRuntimeStudioMedia } = await import("../../src/runtime/session-view")
    const { listStudioHistoryMedia } = await import("../../src/studio/studio-history-service")
    // `force` bypasses the 30s throttle the Studio history route relies on.
    expect(await syncRuntimeStudioMedia(workspace, 20, true)).toBeGreaterThan(0)
    const history = listStudioHistoryMedia(workspace, { limit: 50 })
    const item = history.items.find((entry) => entry.sessionID === mapping!.octoSessionID)
    expect(item).toBeDefined()
    expect(item!.url.startsWith("data:image/png")).toBe(true)
    expect(item!.kind).toBe("image")
  }, 240_000)

  test("exposes the OctoAgent agent catalog for delegation", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()
    const catalog = await runtime.control.agents()
    expect(catalog.agents.length).toBeGreaterThan(0)
    const names = catalog.agents.map((agent) => String(agent.name))
    expect(names).toContain("octo_make")
    const make = catalog.agents.find((agent) => agent.name === "octo_make")
    expect(make?.hasPrompt).toBe(true)
  }, 120_000)

  test("delegates to an OctoAgent agent preset end to end", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()

    const catalog = await runtime.control.agents()
    const make = catalog.agents.find((agent) => agent.name === "octo_make") as { prompt?: string } | undefined
    expect(make?.prompt).toBeTypeOf("string")
    // A distinctive slice of the OctoAgent agent prompt; DSH has no other way
    // to produce it than the preset's persona plugin.
    const persona = make!.prompt!.replace(/\s+/g, " ").trim().slice(0, 60)
    expect(persona.length).toBeGreaterThan(20)

    const sessionId = `ses_delegate_${Date.now().toString(36)}`
    await runtime.submit(sessionId, [{ type: "text", text: "delegate-probe" }])
    await runtime.wait(sessionId)

    // The child session is created under the parent, and its model request
    // carries the OctoAgent persona as the system prompt.
    let child: Record<string, unknown> | undefined
    for (let attempt = 0; attempt < 40 && !child; attempt++) {
      const list = await runtime.control.listSessions()
      child = (list.items as Array<Record<string, unknown>>).find((item) => item.parentSessionId === sessionId)
      if (!child) await new Promise((resolve) => setTimeout(resolve, 500))
    }
    expect(child).toBeDefined()

    let personaSeen = false
    for (let attempt = 0; attempt < 40 && !personaSeen; attempt++) {
      personaSeen = stubRequests.some((request) => JSON.stringify(request).includes(persona))
      if (!personaSeen) await new Promise((resolve) => setTimeout(resolve, 500))
    }
    expect(personaSeen).toBe(true)
    for (let attempt = 0; attempt < 50 && !rejectedChild; attempt++) await Bun.sleep(200)
    expect(rejectedChild).toBeDefined()
    expect(rejectedChild).toBe(child!.sessionId as string)
    const denied = async () => (await runtime.control.events(rejectedChild!, 0, 500)).events
      .some((event) => JSON.stringify(event).includes("OCTO_PERMISSION_DENIED"))
    for (let attempt = 0; attempt < 50 && !(await denied()); attempt++) await Bun.sleep(100)
    expect(await denied()).toBe(true)
    expect(await Bun.file(path.join(workspace, "denied.txt")).exists()).toBe(false)
  }, 240_000)

  test("registers the durable plan tools for model-driven execution", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()

    let names: string[] = []
    for (let attempt = 0; attempt < 20; attempt++) {
      names = (await runtime.control.tools()).tools.map((tool) => tool.name)
      if (names.includes("octo_plan_create")) break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }

    // The model drives the plan: claim a step, delegate it with the `subagent`
    // tool, then record the outcome (phase 7.13 / R-45).
    for (const tool of [
      "octo_plan_create",
      "octo_plan_status",
      "octo_plan_ready",
      "octo_plan_claim",
      "octo_plan_complete",
      "octo_plan_fail",
      "octo_plan_checkpoint",
      "octo_plan_milestone",
      "octo_plan_cancel",
    ]) {
      expect(names).toContain(tool)
    }
    // M8 B-03 / D-M8-04: resuming a plan is a product operation.
    expect(names).not.toContain("octo_plan_resume")
  }, 120_000)

  test("mounts DSH's delegation, team and job surfaces", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()
    const capabilities = await runtime.control.capabilities()
    expect(capabilities).toMatchObject({
      subagents: true,
      agentTeams: true,
      jobs: true,
      agentPresets: true,
      mcpManager: true,
      // Phase 5: the compaction backend and its shrink steps are mounted.
      compaction: true,
      toolResultPruner: true,
      tokenMeter: true,
    })
    // M10-C-6 / M11-0-11: the eight fields above are probes. The host declares
    // the product-open dimension; M13 opens agentTeams and jobs, while
    // toolResultPruner still has no product entry.
    expect(capabilities.exposedDeclared).toBe(true)
    expect(Object.keys(capabilities.exposed).sort()).toEqual(
      [
        "agentPresets",
        "agentTeams",
        "compaction",
        "jobs",
        "mcpManager",
        "subagents",
        "tokenMeter",
        "toolResultPruner",
      ].sort(),
    )
    expect(capabilities.exposed).toMatchObject({
      subagents: true,
      agentPresets: true,
      mcpManager: true,
      compaction: true,
      tokenMeter: true,
      // M13 opens both native surfaces in the session UI.
      agentTeams: true,
      jobs: true,
      toolResultPruner: false,
    })
  }, 120_000)

  test("drives a durable plan through the hosted plan tools", async () => {
    // D-114: the model no longer reaches the task bridge through the DSH
    // control plane. Plans are driven by the host, and from the model side by
    // the hosted `octo_plan_*` tools the tool bridge authenticates per session.
    const { getRuntime } = await import("../../src/runtime/service")
    await getRuntime()

    const { Effect } = await import("effect")
    const { WithInstance } = await import("../../src/project/with-instance")
    const { AppRuntime } = await import("../../src/effect/app-runtime")
    const { ToolRegistry } = await import("../../src/tool/registry")
    const { Agent } = await import("../../src/agent/agent")
    const { ProviderID, ModelID } = await import("../../src/provider/schema")
    const { PLAN_TOOL_IDS } = await import("../../src/runtime/plan-tools")
    const { TaskPlan, authorizePlanAccess } = await import("../../src/runtime/task-plan")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")

    // The hosted plan tools are registered and visible to an agent, which is
    // what the tool bridge exposes to DSH.
    const registered = await WithInstance.provide({
      directory: process.cwd(),
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const agents = yield* Agent.Service
            const registry = yield* ToolRegistry.Service
            const agent = yield* agents.get(yield* agents.defaultAgent())
            const tools = yield* registry.tools({
              agent,
              providerID: ProviderID.make("octo-service"),
              modelID: ModelID.make("service-model"),
            })
            return tools.map((tool) => tool.id)
          }),
        ),
    })
    for (const id of PLAN_TOOL_IDS) expect(registered).toContain(id)

    // The host drives the plan lifecycle; the model reaches the same state
    // through the hosted tools (their authorization is covered by
    // `repro-authz.test.ts`).
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_plan_tools",
      octoSessionID: "ses_plan_tools_octo",
      directory: process.cwd(),
      migrated: false,
    })
    const created = TaskPlan.create({
      title: "hosted plan",
      sessionID: "ses_plan_tools_octo",
      steps: [
        { id: "collect", title: "collect" },
        { id: "apply", title: "apply", dependsOn: ["collect"], sideEffect: true },
      ],
    })
    expect(created.acceptance).toBe("pending")
    expect(TaskPlan.claim(created.planId, "apply").ok).toBe(false)
    const collectClaim = TaskPlan.claim(created.planId, "collect")
    expect(collectClaim.ok).toBe(true)
    TaskPlan.checkpoint(created.planId, "collect", { files: 3 }, collectClaim.ok ? collectClaim.fence : -1)
    TaskPlan.milestone(created.planId, "collected")
    // B15: the model-facing path needs host-recorded evidence for every
    // verified step, not only side-effect ones.
    ;(await import("../../src/runtime/evidence")).Evidence.record({
      planId: created.planId,
      stepId: "collect",
      fence: collectClaim.ok ? collectClaim.fence : 0,
      tool: "bash",
      command: "collect",
      exitCode: 0,
      output: "collected",
    })
    TaskPlan.complete(
      created.planId,
      "collect",
      {
        result: { files: 3 },
        verification: { passed: true, kind: "command", command: "collect", detail: "collect ok" },
        ...(collectClaim.ok ? { fence: collectClaim.fence } : {}),
      },
      { requireEvidence: true },
    )
    expect(TaskPlan.status(created.planId).steps.find((step) => step.stepId === "collect")?.checkpoints).toHaveLength(1)

    const applyClaim = TaskPlan.claim(created.planId, "apply")
    expect(applyClaim.ok).toBe(true)
    // D-099: the tool path requires host-recorded execution evidence for
    // side-effect steps; this test stands in for the executor.
    ;(await import("../../src/runtime/evidence")).Evidence.record({
      planId: created.planId,
      stepId: "apply",
      fence: applyClaim.ok ? applyClaim.fence : 0,
      tool: "bash",
      command: "apply",
      exitCode: 0,
      output: "applied",
    })
    TaskPlan.complete(
      created.planId,
      "apply",
      {
        result: { applied: true },
        verification: { passed: true, kind: "command", command: "apply", detail: "apply ok" },
        ...(applyClaim.ok ? { fence: applyClaim.fence } : {}),
      },
      { requireEvidence: true },
    )
    expect(TaskPlan.status(created.planId).acceptance).toBe("accepted")

    // A caller without a product session is refused instead of guessed.
    expect(authorizePlanAccess(created.planId, {}).ok).toBe(false)
    expect(authorizePlanAccess(created.planId, { octoSessionID: "ses_plan_tools_octo" }).ok).toBe(true)
  }, 120_000)

  test("registers OctoAgent agents as DSH agent presets for delegation", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()

    let presets: Array<{ id: string; broken?: string }> = []
    for (let attempt = 0; attempt < 20; attempt++) {
      presets = (await runtime.control.agentPresets()).presets
      if (presets.length > 0) break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }

    expect(presets.map((preset) => preset.id)).toContain("octo_make")
    // A preset that failed to mount is reported as `broken`; delegation to it
    // would silently fall back to the harness persona.
    expect(presets.filter((preset) => preset.broken !== undefined)).toEqual([])

    // R-44: the profile's delegation allowlist must cover the live catalog; a
    // newly added agent shows up as `missing` until the runtime restarts.
    const drift = await runtime.control.agentPresetDrift()
    expect(drift?.missing).toEqual([])
    expect(drift?.catalog).toContain("octo_make")
  }, 120_000)

  test("registers OctoAgent MCP servers into DSH's mcp-manager", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()

    // The bridge plugin polls every 5s; give it one cycle.
    let servers: Array<{ name: string }> = []
    for (let attempt = 0; attempt < 20; attempt++) {
      servers = (await runtime.control.mcpServers()).servers as Array<{ name: string }>
      if (servers.some((server) => server.name === "octo-test-mcp")) break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    expect(servers.some((server) => server.name === "octo-test-mcp")).toBe(true)

    const state = await runtime.control.mcpAuthState("octo-test-mcp")
    expect(state).toMatchObject({ name: "octo-test-mcp", hasTokens: false })
  }, 240_000)

  test("M10-C-1: the four composition plugins are active and their projections are readable", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { isDsh03, readDshVersion } = await import("../../src/runtime/profile")
    const runtime = await getRuntime()
    const dsh03 = isDsh03(await readDshVersion(process.env.OCTO_DSH_BIN!))

    // A pending plugin is silent, so the profile row alone proves nothing.
    const composition = await runtime.control.composition()
    expect(composition.sessionProjections).toBe(true)
    expect(composition.workspaceChanges).toBe(true)
    expect(composition.connection).toBe(true)
    expect(composition.logExport).toBe("mounted")
    // M11-0-15: on 0.3 the settings-controller is active after startup; the
    // earlier "not activated" reading came from probing too early. 0.2.2 never
    // mounts it (the row is 0.3-only).
    expect(composition.settingsController).toBe(dsh03)

    const sessionId = `ses_c1_${Date.now().toString(36)}`
    await runtime.submit(sessionId, [{ type: "text", text: "composition probe" }])
    await runtime.wait(sessionId)
    await new Promise((resolve) => setTimeout(resolve, 500))

    const projection = await runtime.control.projection(sessionId)
    expect(projection.live).toBe(true)
    expect(projection.units).toContain("sessionStats")
    expect(projection.units).toContain("turnOutline")

    const stats = projection.values.sessionStats as { turns: number; steps: number }
    expect(stats.turns).toBeGreaterThan(0)
    expect(stats.steps).toBeGreaterThan(0)

    const outline = projection.values.turnOutline as Array<{ turn: number; prompt: string }>
    expect(outline.length).toBeGreaterThan(0)
    expect(outline[0]!.prompt).toContain("composition probe")

    // The export is the plugin's own route, dispatched through the Connection
    // fetch registry; it must carry this session's transcript.
    const markdown = await runtime.control.logExport(sessionId, "markdown")
    expect(markdown.markdown ?? "").toContain("composition probe")
  }, 240_000)

  test("M10-C-1: session.diff answers with the files the turn really changed", async () => {
    const { createRuntimeSession, getRuntimeSessionDiff, getRuntimeSessionMessages, getRuntimeSessionWorkspaceChanges, promptRuntimeSession } = await import("../../src/runtime/session-view")
    const { rm } = await import("node:fs/promises")

    // `dsh-workspace-changes` summarizes git working-tree snapshots of the
    // session directory, so the workspace has to be a repository with a
    // committed baseline before the probed turn starts. It is removed again
    // afterwards, so the remaining tests still see the plain workspace.
    const git = (args: string[]) =>
      new Promise<void>((resolve, reject) => {
        const child = spawn("git", args, { cwd: workspace, stdio: "ignore" })
        child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`git ${args.join(" ")} exited ${code}`))))
        child.on("error", reject)
      })
    await git(["init", "-q"])
    await git(["config", "user.email", "probe@example.com"])
    await git(["config", "user.name", "probe"])
    await git(["add", "."])
    await git(["commit", "-q", "-m", "baseline"])

    try {
      // Prompted through the product so the runtime that owns the session is
      // the one the diff read resolves to.
      const sessionId = (await createRuntimeSession({ directory: workspace, title: "workspace changes" })).id
      changeTarget = path.join(workspace, "changed.txt")

      // The announcement reaches the host as an unknown DSH event type, which
      // the adapter preserves as `raw`; the bridge maps it to the product's
      // `session.diff` event.
      const { runtimeForSession } = await import("../../src/runtime/service")
      const owner = await runtimeForSession(sessionId, workspace)
      const announced: string[] = []
      const unsubscribe = owner.onAnyEvent((event) => {
        if (event.type === "raw") announced.push(event.eventType)
      })

      await promptRuntimeSession(sessionId, [{ type: "text", text: "workspace-change-probe" }])
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      unsubscribe()
      changeTarget = undefined
      expect(announced).toContain("workspace/changes")

      // The product endpoint answers from DSH's `workspace/changes` summary and
      // the per-file comparison the plugin serves.
      const diffs = await getRuntimeSessionDiff(sessionId)
      const changed = diffs?.find((diff) => diff.file === "changed.txt")
      expect(changed).toBeDefined()
      expect(changed!.additions).toBeGreaterThan(0)
      expect(changed!.patch).toContain("changed by the probe turn")
      expect(changed!.status).toBe("added")
      const user = (await getRuntimeSessionMessages(sessionId))?.find((row) => row.info.role === "user")
      expect(user).toBeDefined()
      const changes = await getRuntimeSessionWorkspaceChanges(sessionId)
      expect(changes?.changes.find((item) => item.summary?.files.some((file) => file.path === "changed.txt"))?.messageID)
        .toBe(user!.info.id)
      expect(changes?.changes.flatMap((item) => item.summary?.files ?? []))
        .toContainEqual(expect.objectContaining({ path: "changed.txt", present: true }))
      await promptRuntimeSession(sessionId, [{ type: "text", text: "unchanged followup" }])
      const later = await getRuntimeSessionWorkspaceChanges(sessionId)
      expect(later?.changes.filter((item) => item.summary?.files.some((file) => file.path === "changed.txt"))
        .map((item) => item.messageID)).toEqual([user!.info.id])
    } finally {
      changeTarget = undefined
      await rm(path.join(workspace, ".git"), { recursive: true, force: true }).catch(() => {})
      await rm(path.join(workspace, "changed.txt"), { force: true }).catch(() => {})
    }
  }, 240_000)

  test("a turn's workspace summary names the user message it belongs to", async () => {
    const { createRuntimeSession, promptRuntimeSession, getRuntimeSessionWorkspaceChanges, getRuntimeSessionMessages } =
      await import("../../src/runtime/session-view")
    const { spawn } = await import("node:child_process")
    const { rm } = await import("node:fs/promises")

    // The product renders a changed file as a card of the turn that wrote it,
    // and DSH merges every queued prompt into one turn, so the summary has to
    // say which user message it belongs to.
    const git = (args: string[]) =>
      new Promise<void>((resolve, reject) => {
        const child = spawn("git", args, { cwd: workspace, stdio: "ignore" })
        child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`git ${args.join(" ")} exited ${code}`))))
        child.on("error", reject)
      })
    await git(["init", "-q"])
    await git(["config", "user.email", "probe@example.com"])
    await git(["config", "user.name", "probe"])
    await git(["add", "."])
    await git(["commit", "-q", "-m", "baseline"])

    try {
      // The stub writes the file only once per run; the earlier workspace-change
      // probe may already have spent it.
      changed = false
      const sessionId = (await createRuntimeSession({ directory: workspace, title: "workspace message" })).id
      changeTarget = path.join(workspace, "changed.txt")
      await promptRuntimeSession(sessionId, [{ type: "text", text: "workspace-change-probe" }])
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      changeTarget = undefined

      const payload = (await getRuntimeSessionWorkspaceChanges(sessionId)) as
        | { changes?: Array<{ messageID?: string; summary: { files: Array<{ path: string }> } | null }> }
        | undefined
      const changes = payload?.changes ?? []
      expect(changes.length).toBeGreaterThan(0)
      expect(changes[0]!.summary?.files.map((file) => file.path)).toContain("changed.txt")

      const rows = (await getRuntimeSessionMessages(sessionId)) ?? []
      const userIDs = rows.filter((row) => row.info.role === "user").map((row) => String(row.info.id))
      expect(changes[0]!.messageID).toBeDefined()
      expect(userIDs).toContain(changes[0]!.messageID!)
    } finally {
      changeTarget = undefined
      await rm(path.join(workspace, ".git"), { recursive: true, force: true }).catch(() => {})
      await rm(path.join(workspace, "changed.txt"), { force: true }).catch(() => {})
    }
  }, 240_000)

  test("M10-C-4 S1: the native task board, goal, jobs and subagent tree are readable", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()

    // Composition evidence (a probe, not a capability): which native services
    // this base + sdk-app profile really mounted.
    const capabilities = await runtime.control.capabilities()
    expect(capabilities.agentTeams).toBe(true)
    expect(capabilities.jobs).toBe(true)
    expect(capabilities.subagents).toBe(true)

    const sessionId = `ses_c4_${Date.now().toString(36)}`
    await runtime.submit(sessionId, [{ type: "text", text: "c4 bridge probe" }])
    await runtime.wait(sessionId)
    await new Promise((resolve) => setTimeout(resolve, 500))

    // The board is read from the `agentTeam` projection of the root session,
    // which this session is (no subagent was delegated).
    const projection = await runtime.control.projection(sessionId)
    expect(projection.units).toContain("agentTeam")
    expect(projection.units).toContain("goal")

    const team = await runtime.control.teamTasks(sessionId)
    expect(team.live).toBe(true)
    expect(team.source).toBe("projection")
    expect(typeof team.enabled).toBe("boolean")
    expect(Array.isArray(team.tasks)).toBe(true)
    expect(team.failure).toBeUndefined()

    // A live session without a goal answers `null`, not a missing session.
    const goal = await runtime.control.goal(sessionId)
    expect(goal.live).toBe(true)
    expect(goal.goal).toBeNull()

    const jobs = await runtime.control.jobs(sessionId)
    expect(jobs.live).toBe(true)
    expect(Array.isArray(jobs.jobs)).toBe(true)

    const tree = await runtime.control.subagentTree(sessionId)
    expect(tree.live).toBe(true)
    expect(tree.root).toEqual({ sessionId, isSelf: true })
    // 0.3 reports the tree capacity; 0.2.2's SubagentRuntime has no
    // `capacityOf`, and an absent capacity must stay null instead of 0.
    expect(tree.capacity === null || typeof tree.capacity?.limit === "number").toBe(true)

    // A session the child holds no Agent for is cold: `live: false` and nothing
    // that could be read as an empty board, a missing goal or zero capacity.
    const cold = `ses_c4_cold_${Date.now().toString(36)}`
    expect(await runtime.control.teamTasks(cold)).toEqual({ live: false })
    expect(await runtime.control.goal(cold)).toEqual({ live: false })
    expect(await runtime.control.jobs(cold)).toEqual({ live: false })
    expect(await runtime.control.subagentTree(cold)).toEqual({ live: false })
  }, 240_000)

  test("M11-0-10: the preset is read from the persistence header's snapshot shape", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { ensureSessionMapping } = await import("../../src/runtime/session-resolve")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { isDsh03, readDshVersion } = await import("../../src/runtime/profile")
    const runtime = await getRuntime()
    const dsh03 = isDsh03(await readDshVersion(process.env.OCTO_DSH_BIN!))

    const sessionId = `ses_m11_0_10_${Date.now().toString(36)}`
    await runtime.submit(sessionId, [{ type: "text", text: "preset header probe" }])
    await runtime.wait(sessionId)

    // DSH lists `SessionPersistenceSnapshot` (`{ header, revision }`); the preset
    // is a header field, one level below the entry (M11-0-10).
    const persistence = await runtime.control.persistence()
    const snapshot = persistence.sessions
      .map((entry) => entry as Record<string, unknown>)
      .find((entry) => (entry.header as Record<string, unknown> | undefined)?.id === sessionId)
    expect(snapshot).toBeDefined()
    const header = (snapshot as { header: Record<string, unknown> }).header
    expect(header.id).toBe(sessionId)
    if (dsh03) expect(typeof header.agentPreset).toBe("string")
    else expect(header.agentPreset).toBeUndefined()

    // A raw DSH session has no product mapping yet; resolving it on demand must
    // read the preset from the nested header, not from the flat entry.
    expect(RuntimeSessionMap.get(sessionId)).toBeUndefined()
    const mapping = await ensureSessionMapping(runtime, sessionId, workspace)
    expect(mapping?.agentPreset).toBe(header.agentPreset as string | undefined)
  }, 240_000)

  test("M11-B-3: task-board writes reach DSH and keep the CAS revision", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()
    const sessionId = `ses_c4_write_${Date.now().toString(36)}`
    await runtime.submit(sessionId, [{ type: "text", text: "c4 write probe" }])
    await runtime.wait(sessionId)

    await runtime.control.setTeamTasksEnabled(sessionId, true)
    const created = await runtime.control.createTeamTask(sessionId, {
      subject: "write bridge",
      description: "product task",
    })
    expect(created.live).toBe(true)
    expect(created.task.subject).toBe("write bridge")
    expect(created.task.revision).toBe(1)

    const claimed = await runtime.control.updateTeamTask(sessionId, {
      taskId: created.task.id,
      expectedRevision: created.task.revision,
      action: "claim",
    })
    expect(claimed.task.revision).toBe(created.task.revision + 1)

    // The stale revision is refused with DSH's CAS code; the product can
    // re-read and retry instead of silently overwriting.
    const stale = await runtime.control
      .updateTeamTask(sessionId, {
        taskId: created.task.id,
        expectedRevision: created.task.revision,
        action: "complete",
      })
      .catch((error: unknown) => error)
    expect(stale).toMatchObject({ code: "TEAM_TASK_STALE_REVISION" })
    // The product re-read the authoritative board and hands the moved task to
    // the caller: a CAS conflict is resolved with the fresh revision, never by
    // overwriting it.
    expect((stale as { current?: unknown }).current).toMatchObject({
      id: created.task.id,
      revision: claimed.task.revision,
    })

    // A cold session never accepts a write as if it had an Agent.
    await expect(runtime.control.setTeamTasksEnabled(`ses_c4_cold_${Date.now().toString(36)}`, true)).rejects.toMatchObject({
      code: "SESSION_NOT_LIVE",
    })

    // Goals are Agent-scoped and revisioned by DSH; the bridge forwards each
    // transition with the exact ref it was given.
    const createdGoal = await runtime.control.goalAction(sessionId, {
      action: "create",
      objective: "write bridge goal",
    })
    expect(createdGoal.live).toBe(true)
    expect(createdGoal.goal).toMatchObject({ objective: "write bridge goal", phase: "active" })
    const goal = createdGoal.goal as { id: string; revision: number }
    const paused = await runtime.control.goalAction(sessionId, {
      action: "pause",
      ref: { id: goal.id, revision: goal.revision },
    })
    expect(paused.goal).toMatchObject({ phase: "paused" })
    const pausedGoal = paused.goal as { id: string; revision: number }
    const completed = await runtime.control.goalAction(sessionId, {
      action: "complete",
      ref: { id: pausedGoal.id, revision: pausedGoal.revision },
    })
    expect(completed.goal).toMatchObject({ phase: "complete" })
  }, 240_000)

  test("M11-B-3: the product enables Agent Teams before its first native task write", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime()
    const sessionId = `ses_c4_auto_${Date.now().toString(36)}`
    await runtime.submit(sessionId, [{ type: "text", text: "c4 auto enable probe" }])
    await runtime.wait(sessionId)

    const before = await runtime.control.teamTasks(sessionId)
    expect(before).toMatchObject({ live: true, enabled: false })

    const created = await runtime.control.createTeamTask(sessionId, {
      subject: "auto enable",
      description: "product write",
    })
    expect(created.task.subject).toBe("auto enable")

    const after = await runtime.control.teamTasks(sessionId)
    expect(after.enabled).toBe(true)
    expect(after.tasks?.some((task) => task.id === created.task.id)).toBe(true)
  }, 240_000)

  test("M11-B-3: a board-backed plan creates, claims and completes DSH tasks", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, promptRuntimeSession, getRuntimeAgentInstances, getRuntimeTeamTasks, updateRuntimeTeamTask } =
      await import("../../src/runtime/session-view")
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { claimBoardStep, completeBoardStep, createBoardPlan, statusBoardPlan } = await import(
      "../../src/runtime/plan-board"
    )
    const { TaskPlan } = await import("../../src/runtime/task-plan")
    const runtime = await getRuntime()
    const created = await createRuntimeSession({ directory: workspace, title: "m11 b3 board plan" })
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!
    await promptRuntimeSession(created.id, [{ type: "text", text: "board plan probe" }], {
      route: { provider: "octo-service", model: "service-model" },
    })
    for (let attempt = 0; attempt < 40; attempt++) {
      const view = await getRuntimeAgentInstances(created.id)
      const instance = view?.instances.find((item) => item.dshSessionID === mapping.dshSessionID)
      if (instance?.status === "idle") break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }

    const plan = await createBoardPlan({
      title: "board plan",
      sessionID: created.id,
      steps: [{ id: "build", title: "Build", verify: false }],
    })
    expect(plan.source).toBe("board")
    expect(plan.boardSyncState).toBe("linked")
    expect(plan.steps[0].dshTaskId).toBeString()

    const claimed = await claimBoardStep(plan.planId, "build", { workerSessionID: created.id })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) throw new Error("claim failed")
    const claimedBoard = await getRuntimeTeamTasks(created.id)
    expect(claimedBoard?.tasks?.find((task) => task.id === plan.steps[0].dshTaskId)?.status).toBe("in_progress")
    const completed = await completeBoardStep(plan.planId, "build", { fence: claimed.fence })
    expect(completed.steps[0].status).toBe("succeeded")

    let boardTask: { status?: string } | undefined
    for (let attempt = 0; attempt < 20; attempt++) {
      const board = await getRuntimeTeamTasks(created.id)
      boardTask = board?.tasks?.find((task) => task.id === plan.steps[0].dshTaskId)
      if (boardTask?.status === "completed") break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(boardTask?.status).toBe("completed")

    // A native DSH board write (not through PlanBoard) must be visible on the
    // read view without the product cache being rewritten by the read.
    const nativePlan = await createBoardPlan({
      title: "native board read",
      sessionID: created.id,
      steps: [{ id: "native", title: "Native", verify: false }],
    })
    const nativeId = nativePlan.steps[0].dshTaskId!
    const nativeBoard = await getRuntimeTeamTasks(created.id)
    const nativeTask = nativeBoard?.tasks?.find((task) => task.id === nativeId)
    if (!nativeTask) throw new Error("native board task missing")
    const nativeClaim = await updateRuntimeTeamTask(created.id, {
      taskId: nativeTask.id,
      expectedRevision: nativeTask.revision,
      action: "claim",
    })
    if (!nativeClaim) throw new Error("native claim failed")
    const nativeComplete = await updateRuntimeTeamTask(created.id, {
      taskId: nativeTask.id,
      expectedRevision: nativeClaim.task.revision,
      action: "complete",
    })
    if (!nativeComplete) throw new Error("native complete failed")
    const merged = await statusBoardPlan(nativePlan.planId)
    expect(merged.boardRead).toBe("live")
    expect(merged.steps[0].status).toBe("succeeded")
    expect(TaskPlan.status(nativePlan.planId).steps[0].status).toBe("queued")
  }, 240_000)

  test("M11-B-3: board plan dependencies and fail transitions stay on the DSH board", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, promptRuntimeSession, getRuntimeAgentInstances, getRuntimeTeamTasks } = await import(
      "../../src/runtime/session-view"
    )
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const {
      cancelBoardPlan,
      claimBoardStep,
      createBoardPlan,
      disposeBoardStep,
      failBoardStep,
      interruptBoardPlan,
      resumeBoardPlan,
    } = await import("../../src/runtime/plan-board")
    const runtime = await getRuntime()
    const created = await createRuntimeSession({ directory: workspace, title: "m11 b3 board fail" })
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!
    await promptRuntimeSession(created.id, [{ type: "text", text: "board fail probe" }], {
      route: { provider: "octo-service", model: "service-model" },
    })
    for (let attempt = 0; attempt < 40; attempt++) {
      const view = await getRuntimeAgentInstances(created.id)
      const instance = view?.instances.find((item) => item.dshSessionID === mapping.dshSessionID)
      if (instance?.status === "idle") break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }

    const plan = await createBoardPlan({
      title: "board fail plan",
      sessionID: created.id,
      steps: [
        { id: "build", title: "Build", maxAttempts: 2, verify: false },
        { id: "test", title: "Test", dependsOn: ["build"], verify: false },
      ],
    })
    const buildId = plan.steps.find((step) => step.stepId === "build")!.dshTaskId!
    const testId = plan.steps.find((step) => step.stepId === "test")!.dshTaskId!
    let board = await getRuntimeTeamTasks(created.id)
    expect(board?.tasks?.find((task) => task.id === testId)?.blockedBy).toContain(buildId)

    const first = await claimBoardStep(plan.planId, "build", { workerSessionID: created.id })
    if (!first.ok) throw new Error("first claim failed")
    await failBoardStep(plan.planId, "build", "first failure", undefined, first.fence)
    let buildTask: { status?: string } | undefined
    for (let attempt = 0; attempt < 20; attempt++) {
      board = await getRuntimeTeamTasks(created.id)
      buildTask = board?.tasks?.find((task) => task.id === buildId)
      if (buildTask?.status === "pending") break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(buildTask?.status).toBe("pending")

    const second = await claimBoardStep(plan.planId, "build", { workerSessionID: created.id })
    if (!second.ok) throw new Error("second claim failed")
    const failed = await failBoardStep(plan.planId, "build", "second failure", undefined, second.fence)
    expect(failed.steps.find((step) => step.stepId === "build")?.status).toBe("failed")
    expect(failed.steps.find((step) => step.stepId === "test")?.blocked).toBe(true)
    let terminalTask: { status?: string } | undefined
    for (let attempt = 0; attempt < 20; attempt++) {
      board = await getRuntimeTeamTasks(created.id)
      terminalTask = board?.tasks?.find((task) => task.id === buildId)
      if (terminalTask?.status === "pending") break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(terminalTask?.status).toBe("pending")

    const cancelPlan = await createBoardPlan({
      title: "cancel board plan",
      sessionID: created.id,
      steps: [
        { id: "a", title: "A", verify: false },
        { id: "b", title: "B", dependsOn: ["a"], verify: false },
      ],
    })
    const cancelIds = cancelPlan.steps.map((step) => step.dshTaskId!)
    const cancelled = await cancelBoardPlan(cancelPlan.planId)
    expect(cancelled.steps.every((step) => step.status === "cancelled")).toBe(true)
    let remaining: Array<{ id: string; status: string }> = []
    for (let attempt = 0; attempt < 20; attempt++) {
      const board = await getRuntimeTeamTasks(created.id)
      remaining = (board?.tasks ?? []).filter((task) => cancelIds.includes(task.id) && task.status !== "deleted")
      if (remaining.length === 0) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(remaining).toHaveLength(0)

    const pausePlan = await createBoardPlan({
      title: "pause board plan",
      sessionID: created.id,
      steps: [{ id: "pause", title: "Pause", verify: false }],
    })
    const pauseTaskId = pausePlan.steps[0].dshTaskId!
    const pauseClaim = await claimBoardStep(pausePlan.planId, "pause", { workerSessionID: created.id })
    if (!pauseClaim.ok) throw new Error("pause claim failed")
    const interrupted = await interruptBoardPlan(pausePlan.planId)
    expect(interrupted.phase).toBe("paused")
    expect(interrupted.steps[0].status).toBe("queued")
    let pauseBoardTask: { status?: string } | undefined
    for (let attempt = 0; attempt < 20; attempt++) {
      const board = await getRuntimeTeamTasks(created.id)
      pauseBoardTask = board?.tasks?.find((task) => task.id === pauseTaskId)
      if (pauseBoardTask?.status === "pending") break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(pauseBoardTask?.status).toBe("pending")
    const resumed = await resumeBoardPlan(pausePlan.planId)
    expect(resumed.phase).toBe("running")

    const disposePlan = await createBoardPlan({
      title: "dispose board plan",
      sessionID: created.id,
      steps: [{ id: "deploy", title: "Deploy", sideEffect: true, verify: true }],
    })
    const disposeClaim = await claimBoardStep(disposePlan.planId, "deploy", { workerSessionID: created.id })
    if (!disposeClaim.ok) throw new Error("dispose claim failed")
    const disposeFailed = await failBoardStep(
      disposePlan.planId,
      "deploy",
      "unknown effect",
      undefined,
      disposeClaim.fence,
      { effectOutcome: "unknown" },
    )
    expect(disposeFailed.steps[0].state).toBe("awaiting_disposition")
    const disposed = await disposeBoardStep(disposePlan.planId, "deploy", {
      action: "completed",
      approver: "operator",
      detail: "attested",
    })
    expect(disposed.steps[0].status).toBe("succeeded")
  }, 240_000)

  test("M11-B-3: task-bridge creates and drives a board-backed plan", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { createRuntimeSession, promptRuntimeSession, getRuntimeAgentInstances, getRuntimeTeamTasks } = await import(
      "../../src/runtime/session-view"
    )
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { startTaskBridge } = await import("../../src/runtime/task-bridge")
    const runtime = await getRuntime()
    const previousNativeAgent = process.env.OPENCODE_RUNTIME_NATIVE_AGENT
    process.env.OPENCODE_RUNTIME_NATIVE_AGENT = "0"
    const created = await createRuntimeSession({ directory: workspace, title: "m11 b3 task bridge" })
    process.env.OPENCODE_RUNTIME_NATIVE_AGENT = previousNativeAgent
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!
    await promptRuntimeSession(created.id, [{ type: "text", text: "task bridge probe" }], {
      route: { provider: "octo-service", model: "service-model" },
    })
    for (let attempt = 0; attempt < 40; attempt++) {
      const view = await getRuntimeAgentInstances(created.id)
      const instance = view?.instances.find((item) => item.dshSessionID === mapping.dshSessionID)
      if (instance?.status === "idle") break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }

    const previous = process.env.OPENCODE_RUNTIME_TASK_BOARD
    process.env.OPENCODE_RUNTIME_TASK_BOARD = "write"
    const bridge = await startTaskBridge({ token: "board-plan-test" })
    try {
      const call = async (path: string, body: Record<string, unknown>) => {
        const response = await fetch(`${bridge.url}${path}`, {
          method: "POST",
          headers: { authorization: "Bearer board-plan-test", "content-type": "application/json" },
          body: JSON.stringify({ sessionId: mapping.dshSessionID, ...body }),
        })
        const payload = (await response.json()) as Record<string, unknown>
        if (!response.ok) throw new Error(`task-bridge ${path} failed: ${JSON.stringify(payload)}`)
        return payload
      }
      const plan = await call("/runtime/task/plan/create", {
        title: "bridge board plan",
        steps: [
          { id: "build", title: "Build", verify: false },
          { id: "test", title: "Test", verify: false },
        ],
      })
      expect(plan.source).toBe("board")
      const planId = String(plan.planId)
      const buildId = (plan.steps as Array<{ stepId: string; dshTaskId?: string }>).find(
        (step) => step.stepId === "build",
      )?.dshTaskId
      expect(buildId).toBeString()

      const claimed = await call("/runtime/task/plan/claim", { planId, stepId: "build" })
      expect(claimed.ok).toBe(true)
      const fence = claimed.fence as number
      const completed = await call("/runtime/task/plan/complete", {
        planId,
        stepId: "build",
        fence,
        result: {},
        verification: { passed: true, kind: "manual", detail: "bridge attested", approver: "operator" },
      })
      expect((completed.steps as Array<{ stepId: string; status: string }>).find((step) => step.stepId === "build")?.status).toBe(
        "succeeded",
      )
      const testClaim = await call("/runtime/task/plan/claim", { planId, stepId: "test" })
      expect(testClaim.ok).toBe(true)
      const failed = await call("/runtime/task/plan/fail", {
        planId,
        stepId: "test",
        error: "bridge failure",
        fence: testClaim.fence,
      })
      expect((failed.steps as Array<{ stepId: string; status: string }>).find((step) => step.stepId === "test")?.status).toBe(
        "failed",
      )

      let buildTask: { status?: string } | undefined
      for (let attempt = 0; attempt < 20; attempt++) {
        const board = await getRuntimeTeamTasks(created.id)
        buildTask = board?.tasks?.find((task) => task.id === buildId)
        if (buildTask?.status === "completed") break
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      expect(buildTask?.status).toBe("completed")
    } finally {
      await bridge.close()
      if (previous === undefined) delete process.env.OPENCODE_RUNTIME_TASK_BOARD
      else process.env.OPENCODE_RUNTIME_TASK_BOARD = previous
    }
  }, 240_000)

  test("M11-B-5: agent instances carry DSH identity, route and live state; a cold instance stays unknown", async () => {
    const { createRuntimeSession, promptRuntimeSession, getRuntimeAgentInstances } = await import(
      "../../src/runtime/session-view"
    )
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const { isDsh03, readDshVersion } = await import("../../src/runtime/profile")
    const dsh03 = isDsh03(await readDshVersion(process.env.OCTO_DSH_BIN!))

    const created = await createRuntimeSession({ directory: workspace, title: "m11 b5 instance" })
    const mapping = RuntimeSessionMap.byOctoSession(created.id)!
    await promptRuntimeSession(created.id, [{ type: "text", text: "instance probe" }], {
      route: { provider: "octo-service", model: "service-model" },
    })

    let instance: RuntimeAgentInstance | undefined
    for (let attempt = 0; attempt < 40; attempt++) {
      const view = await getRuntimeAgentInstances(created.id)
      instance = view?.instances.find((item) => item.dshSessionID === mapping.dshSessionID)
      if (instance?.status === "idle") break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    expect(instance).toMatchObject({
      id: `dsh:${mapping.dshSessionID}`,
      dshSessionID: mapping.dshSessionID,
      productSessionID: created.id,
      provider: "octo-service",
      model: "service-model",
      status: "idle",
      live: true,
      running: false,
    })
    // DSH canonicalizes the session's cwd (the temp dir may be a symlink).
    expect(await realpath(instance!.cwd!)).toBe(await realpath(workspace))
    expect(instance?.startedAt).toBeGreaterThan(0)
    if (dsh03) expect(instance?.preset).toBeString()
    else expect(instance?.preset).toBeUndefined()

    // E-4: the durable identity survives without a live agent; it must never
    // be presented as an idle, live instance.
    const cold = await createRuntimeSession({ directory: workspace, title: "m11 b5 cold" })
    const coldView = await getRuntimeAgentInstances(cold.id)
    const coldInstance = coldView?.instances.find((item) => item.productSessionID === cold.id)
    expect(coldInstance).toMatchObject({
      id: `dsh:${RuntimeSessionMap.byOctoSession(cold.id)!.dshSessionID}`,
      status: "unknown",
    })
    expect(coldInstance?.live).not.toBe(true)
  }, 240_000)

  test("fires the session-idle hook and runs memory extraction for the DSH session", async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const { extractForRuntimeSession } = await import("../../src/runtime/memory")
    const runtime = await getRuntime()

    const sessionId = `ses_idle_${Date.now().toString(36)}`
    const idle: string[] = []
    const unsubscribe = runtime.onSessionIdle((id) => idle.push(id))

    await runtime.submit(sessionId, [{ type: "text", text: "idle probe" }])
    await runtime.wait(sessionId)
    await new Promise((resolve) => setTimeout(resolve, 500))
    unsubscribe()
    expect(idle).toContain(sessionId)

    const result = await extractForRuntimeSession({
      control: runtime.control,
      dshSessionID: sessionId,
      directory: workspace,
    })
    // The extractor always terminates with a classified outcome; which one
    // depends on the configured memory agent/model.
    expect(typeof (result as { outcome?: string }).outcome).toBe("string")
  }, 240_000)
})
