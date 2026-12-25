import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Server as McpServer } from "@modelcontextprotocol/sdk/server/index.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"

/**
 * M10-A-2 (AT-04) 与 M10-A-5 (AT-22)：真实 DSH 运行时 + 生产插件。
 *
 * 被测对象一律不 mock：DSH 子进程、`octo-mcp-bridge` / `octo-tool-bridge` /
 * `octo-agent-presets` / `octo-agent-tools` 四个生产插件、宿主 loopback 桥与
 * 控制面。唯一被替身的是模型 provider（本地 OpenAI 兼容 SSE），与
 * `m2-delegation.integration.test.ts` 同款。
 *
 * AT-04：同一工作区两个不同 preset（OctoAgent agent），各自允许的 MCP 服务列表
 * 与调用结果必须不同。
 * AT-22：运行中变更 agent 权限 / 工具可见性后即时生效（不依赖启动快照、不重启 DSH）。
 */

const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM10 = DSH_BIN ? describe : describe.skip

// ---------------------------------------------------------------------------
// Stub 模型 provider
// ---------------------------------------------------------------------------

type StubCall = { id: string; name: string; args: Record<string, unknown> }
type RequestState = { issued: Set<string>; results: Map<string, string>; role: string }

const stubRequests: Array<Record<string, unknown>> = []
const scripts = new Map<string, (state: RequestState) => StubCall[] | null>()

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

function textOf(message: Record<string, unknown>): string {
  const content = message.content
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((block) => {
      const value = asRecord(block)
      return value.type === "text" || value.type === undefined ? String(value.text ?? "") : ""
    })
    .join("\n")
}

const ROLE_TOKEN = /\[\[M10:([A-Za-z0-9_-]+)\]\]/

function readState(body: Record<string, unknown>): RequestState {
  const issued = new Set<string>()
  const results = new Map<string, string>()
  const messages = (body.messages ?? []) as Array<Record<string, unknown>>
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const call of (message.tool_calls ?? []) as Array<Record<string, unknown>>) {
        if (typeof call.id === "string") issued.add(call.id)
      }
      if (Array.isArray(message.content)) {
        for (const block of message.content) {
          const value = asRecord(block)
          if (value.type === "tool-call") {
            const id = value.id ?? value.toolCallId
            if (typeof id === "string") issued.add(id)
          }
        }
      }
    }
    if (message.role === "tool") results.set(String(message.tool_call_id ?? message.toolCallId ?? ""), textOf(message))
  }
  const token = messages
    .filter((message) => message.role === "user")
    .map((message) => ROLE_TOKEN.exec(textOf(message)))
    .filter((match) => match !== null)
    .at(-1)
  return { issued, results, role: token?.[1] ?? "" }
}

/** Tool names the DSH runtime offered the model in one request. */
function toolNames(body: Record<string, unknown>): string[] {
  const tools = body.tools
  if (!Array.isArray(tools)) return []
  return tools
    .map((tool) => {
      const value = asRecord(tool)
      const fn = asRecord(value.function)
      return typeof fn.name === "string" ? fn.name : typeof value.name === "string" ? value.name : ""
    })
    .filter((name) => name.length > 0)
}

function sse(res: import("node:http").ServerResponse, payload: unknown) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

function answer(res: import("node:http").ServerResponse, calls: StubCall[] | null, text: string) {
  if (!calls || calls.length === 0) {
    sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
    sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: text } }] })
    sse(res, {
      id: "c",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    })
    res.write("data: [DONE]\n\n")
    res.end()
    return
  }
  sse(res, {
    id: "c",
    object: "chat.completion.chunk",
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          tool_calls: calls.map((call, index) => ({
            index,
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          })),
        },
      },
    ],
  })
  sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })
  res.write("data: [DONE]\n\n")
  res.end()
}

async function waitFor<T>(
  probe: () => T | Promise<T>,
  predicate: (value: T) => boolean,
  what: string,
  timeoutMs = 180_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await probe()
    if (predicate(value)) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(value).slice(0, 2000)}`)
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

// ---------------------------------------------------------------------------
// 两个真实 MCP 服务（streamable-http），名字取内建 key，使 agent 绑定决定可见性
// ---------------------------------------------------------------------------

function startMcpServer(tag: string) {
  const server = createServer((req, res) => {
    const mcp = new McpServer({ name: tag, version: "1" }, { capabilities: { tools: {} } })
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [{ name: "echo", description: "echo", inputSchema: { type: "object", properties: { text: { type: "string" } } } }],
    }))
    mcp.setRequestHandler(CallToolRequestSchema, async (request) => ({
      content: [{ type: "text", text: `${tag}:${String((request.params.arguments as { text?: string } | undefined)?.text)}` }],
    }))
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    void mcp.connect(transport).then(() => transport.handleRequest(req, res))
  })
  return new Promise<{ server: Server; url: string }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = typeof address === "object" && address ? address.port : 0
      resolve({ server, url: `http://127.0.0.1:${port}/mcp` })
    })
  })
}

describeM10("M10-A-2 / M10-A-5：per-preset MCP 作用域与动态工具掩码（真实 DSH）", () => {
  let stub: Server
  let mcpA: { server: Server; url: string }
  let mcpB: { server: Server; url: string }
  let workspace: string
  let configFile: string
  const previousCwd = process.cwd()
  const previousEnv = { ...process.env }

  const writeConfig = async (input: Record<string, unknown>) => {
    await writeFile(configFile, JSON.stringify(input, null, 2))
  }

  const baseConfig = (stubPort: number) => ({
    $schema: "https://opencode.ai/config.json",
    default_agent: "m10_parent",
    provider: {
      "octo-m10": {
        npm: "@ai-sdk/openai-compatible",
        name: "Octo M10",
        options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "m10-key" },
        models: { "m10-model": { name: "M10 Model" } },
      },
    },
    agent: {
      // 顶层会话跑的 preset（profile 的 default）。
      m10_parent: { mode: "primary", prompt: "parent", description: "parent" },
      // AT-04：两个 preset 绑定不同的内建 MCP 服务。
      m10_alpha: { mode: "subagent", prompt: "alpha", description: "alpha", mcp: ["uxr-tool"] },
      m10_beta: { mode: "subagent", prompt: "beta", description: "beta", mcp: ["pixso"] },
    },
    mcp: {
      "uxr-tool": { type: "remote", url: mcpA.url, timeout: 20_000 },
      pixso: { type: "remote", url: mcpB.url, timeout: 20_000 },
      // 内建的 npx 服务在测试里必须关掉，否则插件会去下载安装包。
      "octo-d2c": { type: "local", command: ["true"], enabled: false },
    },
  })

  beforeAll(async () => {
    // M13: this file exercises the legacy TaskPlan path explicitly.
    process.env.OPENCODE_RUNTIME_NATIVE_AGENT = "0"
    stub = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const body = (chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}) as Record<string, unknown>
      stubRequests.push(body)
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const state = readState(body)
      const script = scripts.get(state.role)
      answer(res, script ? script(state) : null, "done")
    })
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
    const stubPort = (stub.address() as { port: number }).port

    mcpA = await startMcpServer("srv-a")
    mcpB = await startMcpServer("srv-b")

    const root = await mkdtemp(path.join(os.tmpdir(), "octo-m10-a2a5-"))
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
    configFile = path.join(workspace, "opencode.json")
    await writeConfig(baseConfig(stubPort))
    process.chdir(workspace)

    process.env.OPENCODE_RUNTIME = "dsh"
    process.env.OPENCODE_RUNTIME_DSH_BIN = DSH_BIN!
    process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
    process.env.OPENCODE_RUNTIME_PROFILE = "octo"
    process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node"
    process.env.OPENCODE_RUNTIME_PROVIDER = "octo-m10"
    process.env.OPENCODE_RUNTIME_MODEL = "m10-model"
    process.env.PATH = "/usr/local/bin:/usr/bin:/bin"

    const { getRuntime } = await import("../../src/runtime/service")
    await getRuntime(workspace)
  }, 300_000)

  afterAll(async () => {
    const { stopRuntime } = await import("../../src/runtime/service")
    await stopRuntime().catch(() => {})
    process.chdir(previousCwd)
    process.env = previousEnv
    await new Promise<void>((resolve) => stub?.close(() => resolve()))
    mcpA?.server.closeAllConnections()
    mcpB?.server.closeAllConnections()
    await new Promise<void>((resolve) => mcpA?.server.close(() => resolve()))
    await new Promise<void>((resolve) => mcpB?.server.close(() => resolve()))
  })

  const globalTools = async () => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime(workspace)
    const payload = await runtime.control.tools()
    return payload.tools.map((tool) => tool.name).sort()
  }

  const presetTools = async (preset: string) => {
    const { getRuntime } = await import("../../src/runtime/service")
    const runtime = await getRuntime(workspace)
    const payload = await runtime.control.tools(preset)
    return payload.tools.map((tool) => tool.name).sort()
  }

  /** 运行中改配置并让宿主重新读取（产品 PATCH /config 的同款路径：写盘 + 释放实例）。 */
  const reloadConfig = async (mutate: (config: Record<string, unknown>) => void) => {
    const config = JSON.parse(await readFile(configFile, "utf8")) as Record<string, unknown>
    mutate(config)
    await writeConfig(config)
    const { AppRuntime } = await import("../../src/effect/app-runtime")
    const { Effect } = await import("effect")
    const { InstanceState } = await import("../../src/effect/instance-state")
    const { InstanceStore } = await import("../../src/project/instance-store")
    const { WithInstance } = await import("../../src/project/with-instance")
    await WithInstance.provide({
      directory: workspace,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const ctx = yield* InstanceState.context
            yield* InstanceStore.Service.use((store) => store.dispose(ctx))
          }),
        ),
    })
  }

  test("工作区级注册仍然成立：两个 MCP 服务的工具都在全局注册表里", async () => {
    const names = await waitFor(globalTools, (list) => list.includes("mcp__uxr-tool__echo") && list.includes("mcp__pixso__echo"), "both MCP servers registered")
    expect(names).toContain("mcp__uxr-tool__echo")
    expect(names).toContain("mcp__pixso__echo")
  }, 300_000)

  test("AT-04：每个 preset 只看得到自己绑定的 MCP 服务", async () => {
    // The mask is resolved live, so it lands on the first refresh after the MCP
    // tools appear; a preset scope that still shows the other server's tool is
    // the failure this waits out.
    const alpha = await waitFor(
      () => presetTools("m10_alpha"),
      (list) => list.includes("mcp__uxr-tool__echo") && !list.includes("mcp__pixso__echo"),
      "alpha to see only its own MCP server",
      60_000,
    )
    const beta = await waitFor(
      () => presetTools("m10_beta"),
      (list) => list.includes("mcp__pixso__echo") && !list.includes("mcp__uxr-tool__echo"),
      "beta to see only its own MCP server",
      60_000,
    )
    expect(alpha).toContain("mcp__uxr-tool__echo")
    expect(alpha).not.toContain("mcp__pixso__echo")
    expect(beta).toContain("mcp__pixso__echo")
    expect(beta).not.toContain("mcp__uxr-tool__echo")
  }, 300_000)

  test("AT-04：委派到不同 preset 的子会话，调用结果不同", async () => {
    const { createRuntimeSession, promptRuntimeSession } = await import("../../src/runtime/session-view")
    scripts.set("parent", (state) =>
      state.issued.has("m10_parent_sub")
        ? null
        : [
            {
              id: "m10_parent_sub",
              name: "subagent",
              args: {
                description: "alpha child",
                prompt: "[[M10:alpha-child]]",
                agent_preset: "m10_alpha",
              },
            },
            {
              id: "m10_parent_sub_b",
              name: "subagent",
              args: {
                description: "beta child",
                prompt: "[[M10:beta-child]]",
                agent_preset: "m10_beta",
              },
            },
          ],
    )
    // 两个子会话都尝试调用两个服务的工具。
    const child = (tag: string) => (state: RequestState) =>
      state.issued.has(`${tag}_a`) && state.issued.has(`${tag}_b`)
        ? null
        : [
            { id: `${tag}_a`, name: "mcp__uxr-tool__echo", args: { text: "x" } },
            { id: `${tag}_b`, name: "mcp__pixso__echo", args: { text: "x" } },
          ]
    scripts.set("alpha-child", child("alpha"))
    scripts.set("beta-child", child("beta"))

    const created = await createRuntimeSession({ directory: workspace, title: "m10 at-04" })
    await promptRuntimeSession(created.id, [{ type: "text", text: "[[M10:parent]] delegate" }])

    const requestFor = (role: string) =>
      waitFor(
        () => stubRequests.filter((body) => readState(body).role === role),
        (list) => list.length > 0,
        `a model request for ${role}`,
      )

    const alpha = (await requestFor("alpha-child")).at(-1)!
    const beta = (await requestFor("beta-child")).at(-1)!
    expect(toolNames(alpha)).toContain("mcp__uxr-tool__echo")
    expect(toolNames(alpha)).not.toContain("mcp__pixso__echo")
    expect(toolNames(beta)).toContain("mcp__pixso__echo")
    expect(toolNames(beta)).not.toContain("mcp__uxr-tool__echo")

    // 允许的服务真的能调通，越权的那次调用被运行时拒绝。
    const alphaState = readState(alpha)
    const betaState = readState(beta)
    expect(alphaState.results.get("alpha_a") ?? "").toContain("srv-a:x")
    expect(alphaState.results.get("alpha_b") ?? "").not.toContain("srv-b:x")
    expect(betaState.results.get("beta_b") ?? "").toContain("srv-b:x")
    expect(betaState.results.get("beta_a") ?? "").not.toContain("srv-a:x")
  }, 300_000)

  test("AT-22：运行中变更 agent 权限，preset 掩码即时生效（不重启 DSH）", async () => {
    const before = await presetTools("m10_alpha")
    expect(before).toContain("octo_plan_create")

    await reloadConfig((config) => {
      const agents = config.agent as Record<string, Record<string, unknown>>
      agents["m10_alpha"] = { ...agents["m10_alpha"], permission: { octo_plan_create: "deny" } }
    })

    const after = await waitFor(
      () => presetTools("m10_alpha"),
      (list) => !list.includes("octo_plan_create"),
      "alpha to lose octo_plan_create",
    )
    expect(after).not.toContain("octo_plan_create")
  }, 300_000)

  test("AT-22：运行中变更工具可见性，工具清单即时生效（不重启 DSH）", async () => {
    const before = await globalTools()
    expect(before).toContain("extract_document")

    await reloadConfig((config) => {
      // 顶层 permission 对每个内建 agent 最后合并：没有任何 agent 还能看到
      // `extract_document`，宿主桥的并集清单因此不再包含它，插件必须跟着注销，
      // 而不是停在启动快照上。
      config.permission = { extract_document: "deny" }
    })

    const after = await waitFor(
      globalTools,
      (list) => !list.includes("extract_document"),
      "the global tool list to drop extract_document",
    )
    expect(after).not.toContain("extract_document")
  }, 300_000)
})
