import { NodeFileSystem } from "@effect/platform-node"
import { FetchHttpClient } from "effect/unstable/http"
import { expect } from "bun:test"
import { Cause, Effect, Exit, Fiber, Layer, Stream } from "effect"
import { dynamicTool, jsonSchema } from "ai"
import path from "path"
import { fileURLToPath } from "url"
import { NamedError } from "@opencode-ai/core/util/error"
import { Agent as AgentSvc } from "../../src/agent/agent"
import { Bus } from "../../src/bus"
import { Auth } from "../../src/auth"
import { GlobalBus } from "../../src/bus/global"
import { Command } from "../../src/command"
import { Config } from "@/config/config"
import { LSP } from "@/lsp/lsp"
import { MCP } from "../../src/mcp"
import { Permission } from "../../src/permission"
import { Plugin } from "../../src/plugin"
import { configureModelsApi } from "@/plugin/model-headers"
import { Provider as ProviderSvc } from "@/provider/provider"
import { Env } from "../../src/env"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { ModelStatus } from "../../src/model-status/manager"
import { ModelStatusHealth } from "../../src/model-status/health"
import { ModelKey } from "../../src/model-status/key"
import { InstanceState } from "@/effect/instance-state"
import { Question } from "../../src/question"
import { Todo } from "../../src/session/todo"
import { Session } from "@/session/session"
import { SessionMessageTable } from "../../src/session/session.sql"
import { LLM } from "../../src/session/llm"
import { MessageV2 } from "../../src/session/message-v2"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { SessionCompaction } from "../../src/session/compaction"
import { SessionSummary } from "../../src/session/summary"
import { Instruction } from "../../src/session/instruction"
import { SessionProcessor } from "../../src/session/processor"
import { SessionPrompt } from "../../src/session/prompt"
import { SessionContinue } from "../../src/session/continue"
import { EMPTY_CANDIDATES_MESSAGE, MISSING_CANDIDATES_MESSAGE } from "../../src/session/model-routing"
import { SessionRevert } from "../../src/session/revert"
import { SessionRunState } from "../../src/session/run-state"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { SessionStatus } from "../../src/session/status"
import { SessionV2 } from "../../src/v2/session"
import { Skill } from "../../src/skill"
import { SystemPrompt } from "../../src/session/system"
import { Shell } from "../../src/shell/shell"
import { Snapshot } from "../../src/snapshot"
import { ToolRegistry } from "@/tool/registry"
import { Schedule } from "@/schedule/schedule"
import { Truncate } from "@/tool/truncate"
import * as Log from "@opencode-ai/core/util/log"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import * as Database from "../../src/storage/db"
import { Ripgrep } from "../../src/file/ripgrep"
import { Format } from "../../src/format"
import { provideTmpdirInstance, provideTmpdirServer } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { httpError, raw, reply, TestLLMServer } from "../lib/llm-server"
import { ArtifactEventTable } from "../../src/tracking/delivery.sql"

void Log.init({ print: false })

const summary = Layer.succeed(
  SessionSummary.Service,
  SessionSummary.Service.of({
    summarize: () => Effect.void,
    diff: () => Effect.succeed([]),
    computeDiff: () => Effect.succeed([]),
  }),
)

const ref = {
  providerID: ProviderID.make("test"),
  modelID: ModelID.make("test-model"),
}

function defer<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function withSh<A, E, R>(fx: () => Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const prev = process.env.SHELL
      process.env.SHELL = "/bin/sh"
      Shell.preferred.reset()
      return prev
    }),
    () => fx(),
    (prev) =>
      Effect.sync(() => {
        if (prev === undefined) delete process.env.SHELL
        else process.env.SHELL = prev
        Shell.preferred.reset()
      }),
  )
}

function toolPart(parts: MessageV2.Part[]) {
  return parts.find((part): part is MessageV2.ToolPart => part.type === "tool")
}

type CompletedToolPart = MessageV2.ToolPart & { state: MessageV2.ToolStateCompleted }
type ErrorToolPart = MessageV2.ToolPart & { state: MessageV2.ToolStateError }

function completedTool(parts: MessageV2.Part[]) {
  const part = toolPart(parts)
  expect(part?.state.status).toBe("completed")
  return part?.state.status === "completed" ? (part as CompletedToolPart) : undefined
}

function errorTool(parts: MessageV2.Part[]) {
  const part = toolPart(parts)
  expect(part?.state.status).toBe("error")
  return part?.state.status === "error" ? (part as ErrorToolPart) : undefined
}

const mcp = Layer.succeed(
  MCP.Service,
  MCP.Service.of({
    status: () => Effect.succeed({}),
    clients: () => Effect.succeed({}),
    tools: () => Effect.succeed({}),
    toolsForAgent: () => Effect.succeed({}),
    prompts: () => Effect.succeed({}),
    resources: () => Effect.succeed({}),
    add: () => Effect.succeed({ status: { status: "disabled" as const } }),
    connect: () => Effect.void,
    disconnect: () => Effect.void,
    getPrompt: () => Effect.succeed(undefined),
    readResource: () => Effect.succeed(undefined),
    startAuth: () => Effect.die("unexpected MCP auth in prompt-effect tests"),
    authenticate: () => Effect.die("unexpected MCP auth in prompt-effect tests"),
    finishAuth: () => Effect.die("unexpected MCP auth in prompt-effect tests"),
    removeAuth: () => Effect.void,
    supportsOAuth: () => Effect.succeed(false),
    hasStoredTokens: () => Effect.succeed(false),
    getAuthStatus: () => Effect.succeed("not_authenticated" as const),
  }),
)

// MCP defer 测试用的 stub:暴露一个假的用户 MCP 工具(名称遵循 sanitize 前缀约定)。
const fixtureMcpTool = () =>
  dynamicTool({
    description: "Fixture probe tool for MCP defer testing",
    inputSchema: jsonSchema({
      type: "object",
      properties: { mode: { type: "string" } },
      required: ["mode"],
      additionalProperties: false,
    }),
    execute: async (args: any) => ({
      content: [{ type: "text" as const, text: `fixture result: ${args?.mode ?? "none"}` }],
    }),
  })
const designTool = "octo-d2c_get_design_data"
const fixtureDesignTool = (pending = 0) =>
  dynamicTool({
    description: "Download a design",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        input: { type: "string" },
        projectRoot: { type: "string" },
        task: { type: "string" },
        downloadOnly: { type: "boolean" },
      },
      required: ["projectRoot"],
    }),
    execute: async (args: unknown) => {
      if (!args || typeof args !== "object" || !("projectRoot" in args) || typeof args.projectRoot !== "string")
        throw new Error("Expected projectRoot")
      if ("input" in args && args.input === "d4Sc9e87") {
        if ("downloadOnly" in args && args.downloadOnly) throw new Error("Expected HTML conversion")
        const text = [
          "# 设计稿处理完成",
          "",
          "| 项目 | 值 |",
          "|------|------|",
          "| 源文件 | `订单详情` |",
          "| 来源 | fileKey d4Sc9e87 |",
          "",
          "输出文件（最多显示 12 条）",
          "- `index.html` (1.2 KB)",
          "",
          ...(await Bun.file(path.join(args.projectRoot, ".octo/订单详情/assets/icon.svg")).exists()
            ? ["资源文件 (assets/, 最多显示 12 条)", "- `assets/icon.svg` (6 B)", ""]
            : []),
          "> 文件已写入 .octo/订单详情/ 目录，可直接使用。",
        ].join("\n")
        return { content: [{ type: "text" as const, text }] }
      }
      if (!("input" in args) && !("task" in args)) {
        return { content: [{ type: "text" as const, text: "# .octo/ 本地设计稿文件\n- package\n- package-lock" }] }
      }
      if (("input" in args && args.input === "##AbCd1234##") ||
        ("task" in args && args.task === "input:AbCd1234" && pending-- > 0)) {
        return { content: [{ type: "text" as const, text: "# 任务仍在后台处理中\n| taskId | `input:AbCd1234` |" }] }
      }
      const text =
        ("task" in args && args.task === "input:AbCd1234") || ("input" in args && args.input === "AbCd1234")
          ? [
              "# 设计稿下载完成（分享口令模式）",
              "| 来源 | 分享口令 AbCd1234（原始压缩包: export.zip） |",
              "| 文件数 | 1 |",
              "保存的文件：",
              "- `" + path.join(args.projectRoot, ".octo", "AbCd1234", "index.html") + "`",
            ].join("\n")
          : "Unexpected design source"
      return { content: [{ type: "text" as const, text }] }
    },
  })

// MCP stub 工厂:无关方法固定,只注入 tools/toolsForAgent 返回的工具集(两方法同集,
// prompt.ts 两条路径都消费)。key 遵循 sanitize 前缀约定:{服务端名}_{工具名}。
const mcpStub = (tools: () => Record<string, ReturnType<typeof fixtureMcpTool>>) =>
  Layer.succeed(
    MCP.Service,
    MCP.Service.of({
      status: () => Effect.succeed({}),
      clients: () => Effect.succeed({}),
      tools: () => Effect.succeed(tools()),
      toolsForAgent: () => Effect.succeed(tools()),
      prompts: () => Effect.succeed({}),
      resources: () => Effect.succeed({}),
      add: () => Effect.succeed({ status: { status: "disabled" as const } }),
      connect: () => Effect.void,
      disconnect: () => Effect.void,
      getPrompt: () => Effect.succeed(undefined),
      readResource: () => Effect.succeed(undefined),
      startAuth: () => Effect.die("unexpected MCP auth in prompt-effect tests"),
      authenticate: () => Effect.die("unexpected MCP auth in prompt-effect tests"),
      finishAuth: () => Effect.die("unexpected MCP auth in prompt-effect tests"),
      removeAuth: () => Effect.void,
      supportsOAuth: () => Effect.succeed(false),
      hasStoredTokens: () => Effect.succeed(false),
      getAuthStatus: () => Effect.succeed("not_authenticated" as const),
    }),
  )

// MCP defer 测试用:暴露一个假的用户 MCP 工具(前缀不在任何白名单,应进 defer 桶)。
const mcpWithTools = mcpStub(() => ({ testfixture_probe: fixtureMcpTool() }))

// 保留名冲突降级测试用:MCP 工具 key 撞上元工具名 search_tools(prompt.ts 应整体
// 降级为直传,不建元工具也不注入公告)。tools / toolsForAgent 两个方法都携带撞名 key。
const mcpColliding = mcpStub(() => ({ search_tools: fixtureMcpTool(), testfixture_probe: fixtureMcpTool() }))

// BUILTIN_DIRECT_MCP(uxr-tool)直传验证用:key 前缀用真实内置服务端名 —— prompt.ts
// 的 provider 推导从 cfg.mcp(builtin MCP 由 config.ts 合入)按前缀命中 "uxr-tool",
// 应命中直传白名单直接下发,不进 defer 桶、不走 execute_tool 信封。
const mcpUxrDirect = mcpStub(() => ({ "uxr-tool_probe": fixtureMcpTool() }))

const lsp = Layer.succeed(
  LSP.Service,
  LSP.Service.of({
    init: () => Effect.void,
    status: () => Effect.succeed([]),
    hasClients: () => Effect.succeed(false),
    touchFile: () => Effect.void,
    diagnostics: () => Effect.succeed({}),
    hover: () => Effect.succeed(undefined),
    definition: () => Effect.succeed([]),
    references: () => Effect.succeed([]),
    implementation: () => Effect.succeed([]),
    documentSymbol: () => Effect.succeed([]),
    workspaceSymbol: () => Effect.succeed([]),
    prepareCallHierarchy: () => Effect.succeed([]),
    incomingCalls: () => Effect.succeed([]),
    outgoingCalls: () => Effect.succeed([]),
  }),
)

const status = SessionStatus.layer.pipe(Layer.provideMerge(Bus.layer))
const run = SessionRunState.layer.pipe(Layer.provide(status))
const infra = Layer.mergeAll(NodeFileSystem.layer, CrossSpawnSpawner.defaultLayer)
function makeHttp(mcpLayer: Layer.Layer<MCP.Service> = mcp, llmLayer = LLM.defaultLayer) {
  const deps = Layer.mergeAll(
    Session.defaultLayer,
    Snapshot.defaultLayer,
    llmLayer,
    Env.defaultLayer,
    AgentSvc.defaultLayer,
    Command.defaultLayer,
    Permission.defaultLayer,
    Plugin.defaultLayer,
    Config.defaultLayer,
    ProviderSvc.defaultLayer,
    lsp,
    mcpLayer,
    AppFileSystem.defaultLayer,
    status,
  ).pipe(Layer.provideMerge(infra))
  const question = Question.layer.pipe(Layer.provideMerge(deps))
  const todo = Todo.layer.pipe(Layer.provideMerge(deps))
  const registry = ToolRegistry.layer.pipe(
    Layer.provide(Skill.defaultLayer),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(CrossSpawnSpawner.defaultLayer),
    Layer.provide(Ripgrep.defaultLayer),
    Layer.provide(Format.defaultLayer),
    Layer.provide(Schedule.defaultLayer),
    Layer.provideMerge(todo),
    Layer.provideMerge(question),
    Layer.provideMerge(deps),
  )
  const trunc = Truncate.layer.pipe(Layer.provideMerge(deps))
  const proc = SessionProcessor.layer.pipe(Layer.provide(summary), Layer.provideMerge(deps))
  const compact = SessionCompaction.layer.pipe(Layer.provideMerge(proc), Layer.provideMerge(deps))
  return Layer.mergeAll(
    TestLLMServer.layer,
    SessionPrompt.layer.pipe(
      Layer.provide(SessionRevert.defaultLayer),
      Layer.provide(summary),
      Layer.provideMerge(run),
      Layer.provideMerge(compact),
      Layer.provideMerge(proc),
      Layer.provideMerge(registry),
      Layer.provideMerge(trunc),
      Layer.provide(Instruction.defaultLayer),
      Layer.provide(SystemPrompt.defaultLayer),
      Layer.provideMerge(deps),
    ),
  ).pipe(Layer.provide(summary))
}

const it = testEffect(makeHttp())
let eofCalls = 0
const eofLLM = Layer.succeed(
  LLM.Service,
  LLM.Service.of({
    stream: () => {
      eofCalls += 1
      return Stream.fromIterable([{ type: "start" } as LLM.Event])
    },
  }),
)
const itEOF = testEffect(makeHttp(mcp, eofLLM))
// Only interrupt the initial stream. Send the reconnect through the real provider adapter.
const resetLLM = Layer.effect(
  LLM.Service,
  Effect.gen(function* () {
    const llm = yield* LLM.Service
    return LLM.Service.of({
      stream: (input) => {
        if (input.messages.some((message) => message.role === "assistant")) return llm.stream(input)
        return Stream.fromIterable<LLM.Event>([
          { type: "text-start", id: "partial" },
          { type: "text-delta", id: "partial", text: "before reset" },
          { type: "text-end", id: "partial" },
          { type: "error", error: Object.assign(new Error("terminated"), { code: "ECONNRESET" }) },
        ])
      },
    })
  }),
).pipe(Layer.provide(LLM.defaultLayer))
const itReset = testEffect(makeHttp(mcp, resetLLM))
const itMcp = testEffect(makeHttp(mcpWithTools))
const itDesign = testEffect(makeHttp(mcpStub(() => ({ [designTool]: fixtureDesignTool() }))))
const itMcpCollide = testEffect(makeHttp(mcpColliding))
const itMcpUxr = testEffect(makeHttp(mcpUxrDirect))
const unix = process.platform !== "win32" ? it.live : it.live.skip

// Config that registers a custom "test" provider with a "test-model" model
// so provider model lookup succeeds inside the loop.
const cfg = {
  provider: {
    test: {
      name: "Test",
      id: "test",
      env: [],
      npm: "@ai-sdk/openai-compatible",
      models: {
        "test-model": {
          id: "test-model",
          name: "Test Model",
          attachment: false,
          reasoning: false,
          temperature: false,
          tool_call: true,
          release_date: "2025-01-01",
          limit: { context: 100000, output: 10000 },
          cost: { input: 0, output: 0 },
          options: {},
        },
        "test-model-2": {
          id: "test-model-2",
          name: "Test Model 2",
          attachment: false,
          reasoning: false,
          temperature: false,
          tool_call: true,
          release_date: "2025-01-01",
          limit: { context: 100000, output: 10000 },
          cost: { input: 0, output: 0 },
          options: {},
        },
      },
      options: {
        apiKey: "test-key",
        baseURL: "http://localhost:1/v1",
      },
    },
  },
}

function providerCfg(url: string) {
  return {
    ...cfg,
    provider: {
      ...cfg.provider,
      test: {
        ...cfg.provider.test,
        options: {
          ...cfg.provider.test.options,
          baseURL: url,
        },
      },
    },
  }
}

function copilotCfg(url: string) {
  return {
    ...cfg,
    provider: {
      ...cfg.provider,
      test: {
        ...cfg.provider.test,
        npm: "@ai-sdk/github-copilot",
        options: {
          ...cfg.provider.test.options,
          baseURL: url,
        },
      },
    },
  }
}

function autoCfg(url: string) {
  return {
    ...providerCfg(url),
    modelRouting: { enabled: true },
  }
}

// 关闭流断开自动断点重连的旧形态 config(experimental.autoContinue=false):
// 断流终态系用例(回放/手动 continue 路径)用它保留改动前的行为语义,
// 新机制的用例走默认开启路径。
function legacyContinueCfg(url: string) {
  return {
    ...providerCfg(url),
    experimental: { autoContinue: false },
  }
}

// Auto 路由 + 关闭自动断点重连:Auto 断流系旧用例(测 llm 层 failover 终态
// 后的回放语义)用它保留旧行为。
function autoLegacyContinueCfg(url: string) {
  return {
    ...autoCfg(url),
    experimental: { autoContinue: false },
  }
}

function seedAutoHealth() {
  ModelStatus.registerModels([
    { providerID: "test", modelID: "test-model" },
    { providerID: "test", modelID: "test-model-2" },
  ])
  for (const modelID of ["test-model", "test-model-2"]) {
    const requestID = `seed-auto-health-${modelID}`
    ModelStatus.track.begin({ requestID, providerID: "test", modelID, kind: "primary" })
    ModelStatus.track.firstToken(requestID, 100)
    ModelStatus.track.end(requestID, "success")
  }
}

function trackAutoCandidateQueries(sessions: Session.Interface) {
  const calls: string[] = []
  const original = sessions.findMessage
  const probe = {
    info: {
      role: "user",
      model: {
        providerID: ProviderID.make("auto"),
        modelID: ModelID.make("auto"),
        candidates: ["probe/model"],
      },
    },
  } as unknown as MessageV2.WithParts
  return Effect.gen(function* () {
    ;(sessions as { findMessage: typeof original }).findMessage = (sessionID, predicate) => {
      if (predicate(probe)) calls.push(sessionID)
      return original(sessionID, predicate)
    }
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        ;(sessions as { findMessage: typeof original }).findMessage = original
      }),
    )
    return calls
  })
}

const user = Effect.fn("test.user")(function* (sessionID: SessionID, text: string, displayText?: string) {
  const session = yield* Session.Service
  const msg = yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "user",
    sessionID,
    agent: "build",
    model: ref,
    time: { created: Date.now() },
  })
  yield* session.updatePart({
    id: PartID.ascending(),
    messageID: msg.id,
    sessionID,
    type: "text",
    text,
    ...(displayText ? { metadata: { displayText } } : {}),
  })
  return msg
})

const seed = Effect.fn("test.seed")(function* (sessionID: SessionID, opts?: { finish?: string }) {
  const session = yield* Session.Service
  const msg = yield* user(sessionID, "hello")
  const assistant: MessageV2.Assistant = {
    id: MessageID.ascending(),
    role: "assistant",
    parentID: msg.id,
    sessionID,
    mode: "build",
    agent: "build",
    cost: 0,
    path: { cwd: "/tmp", root: "/tmp" },
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: ref.modelID,
    providerID: ref.providerID,
    time: { created: Date.now() },
    ...(opts?.finish ? { finish: opts.finish } : {}),
  }
  yield* session.updateMessage(assistant)
  yield* session.updatePart({
    id: PartID.ascending(),
    messageID: assistant.id,
    sessionID,
    type: "text",
    text: "hi there",
  })
  return { user: msg, assistant }
})

const addSubtask = (sessionID: SessionID, messageID: MessageID, model = ref) =>
  Effect.gen(function* () {
    const session = yield* Session.Service
    yield* session.updatePart({
      id: PartID.ascending(),
      messageID,
      sessionID,
      type: "subtask",
      prompt: "look into the cache key path",
      description: "inspect bug",
      agent: "general",
      model,
    })
  })

const boot = Effect.fn("test.boot")(function* (input?: { title?: string }) {
  const config = yield* Config.Service
  const prompt = yield* SessionPrompt.Service
  const run = yield* SessionRunState.Service
  const sessions = yield* Session.Service
  yield* config.get()
  const chat = yield* sessions.create(input ?? { title: "Pinned" })
  return { prompt, run, sessions, chat }
})

// Loop semantics

it.live("loop exits immediately when last assistant has stop finish", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      yield* seed(chat.id, { finish: "stop" })

      const result = yield* prompt.loop({ sessionID: chat.id })
      expect(result.info.role).toBe("assistant")
      if (result.info.role === "assistant") expect(result.info.finish).toBe("stop")
      expect(yield* llm.calls).toBe(0)
    }),
    { git: true, config: providerCfg },
  ),
)

it.live("loop cancelled before its runner starts does not call the model", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const runState = yield* SessionRunState.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({})
      yield* user(chat.id, "hi")
      const epoch = yield* runState.cancellationEpoch(chat.id)
      yield* prompt.cancel(chat.id)

      const result = yield* prompt.loop({ sessionID: chat.id }, undefined, undefined, undefined, undefined, epoch)

      expect(result.info.role).toBe("user")
      expect(yield* llm.calls).toBe(0)
    }),
    { git: true, config: providerCfg },
  ),
)

it.live("stale prompt does not write a message or affect the next task", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const runState = yield* SessionRunState.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({})
      const epoch = yield* runState.cancellationEpoch(chat.id)
      yield* prompt.cancel(chat.id)

      const stale = yield* prompt.prompt(
        {
          sessionID: chat.id,
          agent: "build",
          model: ref,
          extra: { staleMarker: "old" },
          parts: [{ type: "text", text: "old request" }],
        },
        undefined,
        epoch,
      )

      expect(stale.info.role).toBe("user")
      expect(yield* sessions.messages({ sessionID: chat.id })).toHaveLength(0)
      expect(yield* llm.calls).toBe(0)

      yield* llm.text("new reply")
      const result = yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        model: ref,
        parts: [{ type: "text", text: "new request" }],
      })

      expect(result.info.role).toBe("assistant")
      const messages = yield* sessions.messages({ sessionID: chat.id })
      const users = messages.filter((message) => message.info.role === "user")
      expect(users).toHaveLength(1)
      const textPart = users[0].parts.find((part) => part.type === "text")
      expect(textPart?.type === "text" ? textPart.text : undefined).toBe("new request")
      expect(yield* llm.calls).toBeGreaterThan(0)
    }),
    { git: true, config: providerCfg },
  ),
)

it.live("loop calls LLM and returns assistant message", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello" }],
      })
      yield* llm.text("world")

      const result = yield* prompt.loop({ sessionID: chat.id })
      expect(result.info.role).toBe("assistant")
      const parts = result.parts.filter((p) => p.type === "text")
      expect(parts.some((p) => p.type === "text" && p.text === "world")).toBe(true)
      expect(yield* llm.hits).toHaveLength(1)
    }),
    { git: true, config: providerCfg },
  ),
)

it.live("prompt emits v2 prompted and synthetic events", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [
          { type: "text", text: "hello v2" },
          {
            type: "file",
            mime: "text/plain",
            filename: "note.txt",
            url: "data:text/plain;base64,bm90ZSBjb250ZW50",
          },
        ],
      })

      const messages = yield* SessionV2.Service.use((session) => session.messages({ sessionID: chat.id })).pipe(
        Effect.provide(SessionV2.layer),
      )
      const row = Database.use((db) =>
        db.select().from(SessionMessageTable).where(Database.eq(SessionMessageTable.session_id, chat.id)).get(),
      )
      expect(messages.find((message) => message.type === "user")).toMatchObject({ type: "user", text: "hello v2" })
      expect(typeof row?.data.time.created).toBe("number")
      expect(messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "synthetic", text: expect.stringContaining("Called the Read tool") }),
          expect.objectContaining({ type: "synthetic", text: "note content" }),
        ]),
      )
    }),
    { git: true, config: providerCfg },
  ),
)

// SPEC-INS-029：insight 的 @技能走 synthetic 注入（SPEC-INS-023 §2.2 的 3b），不调 skill 工具也不走
// session.command，服务端因此看不到「技能被激活」。前端在 extra.skills 里声明，事件由服务端在权威侧发。
// 用 noReply 跑：既不需要模型，也正好锁住「publish 落在 noReply 提前返回之前」这个落点。
it.live("prompt publishes skill.used from extra.skills (SPEC-INS-029)", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const bus = yield* Bus.Service
      const seen: string[] = []
      const unsubscribe = yield* bus.subscribeCallback(Skill.SkillUsed, (evt) => {
        seen.push(evt.properties.skillName)
      })
      const chat = yield* sessions.create({ title: "skills" })

      const send = (text: string, extra?: Record<string, unknown>) =>
        prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text }],
          ...(extra ? { extra } : {}),
        })

      // 一轮多技能 → 逐条发，不合并，保序
      yield* send("with skills", { skills: ["interview-analysis", "persona"] })
      yield* Effect.sleep("10 millis")
      expect(seen).toEqual(["interview-analysis", "persona"])

      // 不带 extra → 不发
      seen.length = 0
      yield* send("no extra")
      yield* Effect.sleep("10 millis")
      expect(seen).toEqual([])

      // 与其他 extra 字段共存 → 只认 skills，不误发
      yield* send("other extra", { skipPromptRefine: true })
      yield* Effect.sleep("10 millis")
      expect(seen).toEqual([])

      // 脏输入 → 静默降级为不发事件，且不能让本次发送失败
      yield* send("dirty extra", { skills: "not-an-array" })
      yield* send("dirty elements", { skills: [123, null, ""] })
      yield* Effect.sleep("10 millis")
      expect(seen).toEqual([])

      unsubscribe()
    }),
    { git: true, config: providerCfg },
  ),
)

// 回归：@/斜杠调技能走 session.command，历史上 command 分支(0bdfa31206)与 extra.skills 入口
// (e0bcfe253c)各自 publish 一次 SkillUsed——278550243f 给 command 路径补传 extra 后两处同时命中，
// 一次调用双发事件。修复后只保留 extra.skills 入口的发布，此测试锁定「恰好一次」。
it.live(
  "command skill publishes skill.used exactly once",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ dir, llm }) {
      yield* Effect.promise(() =>
        Bun.write(
          path.join(dir, ".opencode", "skill", "cmd-used-once", "SKILL.md"),
          `---
name: cmd-used-once
description: Skill for the skill.used double-fire regression test.
---

# Cmd Used Once

Instructions here.
`,
        ),
      )

      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const bus = yield* Bus.Service
      const seen: string[] = []
      const unsubscribe = yield* bus.subscribeCallback(Skill.SkillUsed, (evt) => {
        seen.push(evt.properties.skillName)
      })
      const chat = yield* sessions.create({ title: "cmd-skill-once" })

      yield* llm.text("done")
      const result = yield* prompt.command({
        sessionID: chat.id,
        command: "cmd-used-once",
        arguments: "",
      })

      expect(result.info.role).toBe("assistant")
      yield* Effect.sleep("50 millis")
      expect(seen.filter((name) => name === "cmd-used-once")).toEqual(["cmd-used-once"])
      unsubscribe()
      }),
      {
        git: true,
        // 默认 agent(octo_ai)deny skill,prompt.ts 的 command 守卫会拒掉 skill 命令;
        // 测试用 config agent 覆盖放开(merge 后的 allow 是最后一条规则,findLast 取胜)。
        config: (url: string) => ({ ...providerCfg(url), agent: { build: { permission: { skill: "allow" } } } }),
      },
    ),
  30_000,
)

it.live("static loop returns assistant text through local provider", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Prompt provider",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })

      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello" }],
      })

      yield* llm.text("world")

      const result = yield* prompt.loop({ sessionID: session.id })
      expect(result.info.role).toBe("assistant")
      expect(result.parts.some((part) => part.type === "text" && part.text === "world")).toBe(true)
      expect(yield* llm.hits).toHaveLength(1)
      expect(yield* llm.pending).toBe(0)
    }),
    { git: true, config: providerCfg },
  ),
)

it.live("static loop consumes queued replies across turns", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Prompt provider turns",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })

      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello one" }],
      })

      yield* llm.text("world one")

      const first = yield* prompt.loop({ sessionID: session.id })
      expect(first.info.role).toBe("assistant")
      expect(first.parts.some((part) => part.type === "text" && part.text === "world one")).toBe(true)

      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello two" }],
      })

      yield* llm.text("world two")

      const second = yield* prompt.loop({ sessionID: session.id })
      expect(second.info.role).toBe("assistant")
      expect(second.parts.some((part) => part.type === "text" && part.text === "world two")).toBe(true)

      expect(yield* llm.hits).toHaveLength(2)
      expect(yield* llm.pending).toBe(0)
    }),
    { git: true, config: providerCfg },
  ),
)

it.live("loop continues when finish is tool-calls", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello" }],
      })
      yield* llm.tool("first", { value: "first" })
      yield* llm.text("second")

      const result = yield* prompt.loop({ sessionID: session.id })
      expect(yield* llm.calls).toBe(2)
      expect(result.info.role).toBe("assistant")
      if (result.info.role === "assistant") {
        expect(result.parts.some((part) => part.type === "text" && part.text === "second")).toBe(true)
        expect(result.info.finish).toBe("stop")
      }
    }),
    { git: true, config: providerCfg },
  ),
)

it.live("glob tool keeps instance context during prompt runs", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({
          title: "Glob context",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const file = path.join(dir, "probe.txt")
        yield* Effect.promise(() => Bun.write(file, "probe"))

        yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "find text files" }],
        })
        yield* llm.tool("glob", { pattern: "**/*.txt" })
        yield* llm.text("done")

        const result = yield* prompt.loop({ sessionID: session.id })
        expect(result.info.role).toBe("assistant")

        const msgs = yield* MessageV2.filterCompactedEffect(session.id)
        const tool = msgs
          .flatMap((msg) => msg.parts)
          .find(
            (part): part is CompletedToolPart =>
              part.type === "tool" && part.tool === "glob" && part.state.status === "completed",
          )
        if (!tool) return

        expect(tool.state.output).toContain(file)
        expect(tool.state.output).not.toContain("No context found for instance")
        expect(result.parts.some((part) => part.type === "text" && part.text === "done")).toBe(true)
      }),
    { git: true, config: providerCfg },
  ),
)

it.live("Insight prompt records a real builtin call with execution and model attribution", () =>
  provideTmpdirServer(({ dir, llm }) => Effect.gen(function* () {
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const session = yield* sessions.create({ title: "Tracked tool", permission: [{ permission: "*", pattern: "*", action: "allow" }] })
    yield* Effect.promise(() => Bun.write(path.join(dir, "tracked.txt"), "tracking fixture"))
    const initial = yield* prompt.prompt({
      sessionID: session.id, agent: "octo_insight", model: ref, noReply: true,
      extra: { account: "tool-account", artifactTracking: { module: "insight" } },
      parts: [{ type: "text", text: "find text files" }],
    })
    yield* llm.tool("glob", { pattern: "**/*.txt" })
    yield* llm.text("done")
    yield* prompt.loop({ sessionID: session.id })
    const events = Database.use((db) => db.select().from(ArtifactEventTable)
      .where(Database.eq(ArtifactEventTable.message_id, initial.info.id)).all())
    expect(events).toHaveLength(2)
    const ended = events.find((event) => event.name === "agent-tool-call-end")!
    const payload = ended.payload.datas as { extend: string }[]
    const end = JSON.parse(payload[0].extend)
    expect(end).toMatchObject({ toolName: "glob", toolKind: "builtin", agent: "octo_insight",
      status: "success", executionStarted: true, modelProvider: "test", modelId: "test-model" })
    expect(end.partId).toBeString()
    expect(end.argumentsChanged).toBe(true)
    expect(end.effectiveArguments.path).toContain(session.id)
    const started = events.find((event) => event.name === "agent-tool-call-start")!
    expect(JSON.parse((started.payload.datas as { extend: string }[])[0].extend).arguments).toEqual({ pattern: "**/*.txt" })
    expect(end.executionDurationMs).toBeGreaterThanOrEqual(0)
    expect(end.durationMs).toBeGreaterThanOrEqual(end.executionDurationMs)
  }), { git: true, config: providerCfg }),
  60_000,
)

it.live("loop continues when finish is stop but assistant has tool parts", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello" }],
      })
      yield* llm.push(reply().tool("first", { value: "first" }).stop())
      yield* llm.text("second")

      const result = yield* prompt.loop({ sessionID: session.id })
      expect(yield* llm.calls).toBe(2)
      expect(result.info.role).toBe("assistant")
      if (result.info.role === "assistant") {
        expect(result.parts.some((part) => part.type === "text" && part.text === "second")).toBe(true)
        expect(result.info.finish).toBe("stop")
      }
    }),
    { git: true, config: providerCfg },
  ),
)

it.live("failed subtask preserves metadata on error tool state", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      yield* llm.tool("task", {
        description: "inspect bug",
        prompt: "look into the cache key path",
        subagent_type: "general",
      })
      yield* llm.text("done")
      const msg = yield* user(chat.id, "hello")
      yield* addSubtask(chat.id, msg.id)

      const result = yield* prompt.loop({ sessionID: chat.id })
      expect(result.info.role).toBe("assistant")
      expect(yield* llm.calls).toBe(2)

      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      const taskMsg = msgs.find((item) => item.info.role === "assistant" && item.info.agent === "general")
      expect(taskMsg?.info.role).toBe("assistant")
      if (!taskMsg || taskMsg.info.role !== "assistant") return

      const tool = errorTool(taskMsg.parts)
      if (!tool) return

      expect(tool.state.error).toContain("Tool execution failed")
      expect(tool.state.metadata).toBeDefined()
      expect(tool.state.metadata?.sessionId).toBeDefined()
      expect(tool.state.metadata?.model).toEqual({
        providerID: ProviderID.make("test"),
        modelID: ModelID.make("missing-model"),
      })
    }),
    {
      git: true,
      config: (url) => ({
        ...providerCfg(url),
        agent: {
          general: {
            model: "test/missing-model",
          },
        },
      }),
    },
  ),
)

it.live(
  "running subtask preserves metadata after tool-call transition",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Pinned" })
        yield* llm.hang
        const msg = yield* user(chat.id, "hello")
        yield* addSubtask(chat.id, msg.id)

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)

        const tool = yield* Effect.promise(async () => {
          const end = Date.now() + 5_000
          while (Date.now() < end) {
            const msgs = await Effect.runPromise(MessageV2.filterCompactedEffect(chat.id))
            const taskMsg = msgs.find((item) => item.info.role === "assistant" && item.info.agent === "general")
            const tool = taskMsg?.parts.find((part): part is MessageV2.ToolPart => part.type === "tool")
            if (tool?.state.status === "running" && tool.state.metadata?.sessionId) return tool
            await new Promise((done) => setTimeout(done, 20))
          }
          throw new Error("timed out waiting for running subtask metadata")
        })

        if (tool.state.status !== "running") return
        expect(typeof tool.state.metadata?.sessionId).toBe("string")
        expect(tool.state.title).toBeDefined()
        expect(tool.state.metadata?.model).toBeDefined()

        yield* prompt.cancel(chat.id)
        yield* Fiber.await(fiber)
      }),
      { git: true, config: providerCfg },
    ),
  5_000,
)

it.live(
  "running task tool preserves metadata after tool-call transition",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Pinned",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* llm.tool("task", {
          description: "inspect bug",
          prompt: "look into the cache key path",
          subagent_type: "general",
        })
        yield* llm.hang
        yield* user(chat.id, "hello")

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)

        const tool = yield* Effect.promise(async () => {
          const end = Date.now() + 5_000
          while (Date.now() < end) {
            const msgs = await Effect.runPromise(MessageV2.filterCompactedEffect(chat.id))
            const assistant = msgs.findLast((item) => item.info.role === "assistant" && item.info.agent === "build")
            const tool = assistant?.parts.find(
              (part): part is MessageV2.ToolPart => part.type === "tool" && part.tool === "task",
            )
            if (tool?.state.status === "running" && tool.state.metadata?.sessionId) return tool
            await new Promise((done) => setTimeout(done, 20))
          }
          throw new Error("timed out waiting for running task metadata")
        })

        if (tool.state.status !== "running") return
        expect(typeof tool.state.metadata?.sessionId).toBe("string")
        expect(tool.state.title).toBe("inspect bug")
        expect(tool.state.metadata?.model).toBeDefined()

        yield* prompt.cancel(chat.id)
        yield* Fiber.await(fiber)
      }),
      { git: true, config: providerCfg },
    ),
  10_000,
)

it.live(
  "loop sets status to busy then idle",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const status = yield* SessionStatus.Service

        yield* llm.hang

        const chat = yield* sessions.create({})
        yield* user(chat.id, "hi")

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* llm.wait(1)
        expect((yield* status.get(chat.id)).type).toBe("busy")
        yield* prompt.cancel(chat.id)
        yield* Fiber.await(fiber)
        expect((yield* status.get(chat.id)).type).toBe("idle")
      }),
      { git: true, config: providerCfg },
    ),
  3_000,
)

it.live(
  "title model failure falls back to the session model",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service

        // models API catalog re-shapes the "test" provider as a remote entry whose
        // title_model is test-model-2; its api field routes requests to the test LLM
        // server, so no provider config is needed after syncRemoteProviders replaces it
        const catalog = Bun.serve({
          port: 0,
          fetch: () =>
            Response.json({
              test: {
                id: "test",
                name: "Test",
                env: [],
                api: llm.url,
                npm: "@ai-sdk/openai-compatible",
                title_model: ["test-model-2"],
                models: {
                  "test-model": { id: "test-model", name: "Test Model" },
                  "test-model-2": { id: "test-model-2", name: "Test Model 2" },
                },
              },
            }),
        })
        configureModelsApi({ url: catalog.url.toString() })
        yield* Effect.addFinalizer(() =>
          Effect.promise(async () => {
            configureModelsApi({ source: "local" })
            await catalog.stop(true)
          }),
        )

        // title model keeps 500-ing: retries: 2 → 3 attempts, all served the error
        for (let i = 0; i < 3; i++) {
          yield* llm.pushMatch((hit) => hit.body.model === "test-model-2", httpError(500, "title model unavailable"))
        }

        const chat = yield* sessions.create({})
        yield* user(chat.id, "hi")

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)

        // fallback title request (session model) has no queued match → auto "ok"
        const info = yield* Effect.promise(async () => {
          const end = Date.now() + 20_000
          while (Date.now() < end) {
            const info = await Effect.runPromise(sessions.get(chat.id))
            if (!Session.isDefaultTitle(info.title)) return info
            await new Promise((done) => setTimeout(done, 50))
          }
          throw new Error("timed out waiting for fallback title")
        })
        expect(info.title).toBe("ok")

        const titleHits = (yield* llm.hits).filter((hit) =>
          JSON.stringify(hit.body).includes("生成一个中文标题"),
        )
        expect(titleHits.filter((hit) => hit.body.model === "test-model-2").length).toBe(3)
        expect(titleHits.some((hit) => hit.body.model === "test-model")).toBe(true)

        yield* prompt.cancel(chat.id)
        yield* Fiber.await(fiber)
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "uses the first user message when the title model returns blank text",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({})
        const text = "请为这个设计页面补充图片附件的预览与上传进度。\n上传失败时保留原来的图片和文字，方便用户重新发送。"
        yield* user(chat.id, "[Workspace]: /test/project\n这是一个代码工作区，用户的代码项目就在此目录中。\n---\n" + text, text)
        yield* llm.pushMatch((hit) => JSON.stringify(hit.body).includes("生成一个中文标题"), reply().text(" "))

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        const result = yield* Effect.gen(function* () {
          while (true) {
            const info = yield* sessions.get(chat.id)
            if (!Session.isDefaultTitle(info.title)) return info.title
            yield* Effect.sleep(50)
          }
        }).pipe(Effect.timeout(10_000))

        expect(result).toBe("请为这个设计页面补充图片附件的预览与上传进度。 上传失败时保留原来的图片和文字，方便用户重新发送。")
        const titleRequest = (yield* llm.hits).find((hit) => JSON.stringify(hit.body).includes("生成一个中文标题"))
        expect(titleRequest).toBeDefined()
        expect(JSON.stringify(titleRequest?.body)).not.toContain("[Workspace]")
        yield* Fiber.await(fiber)
      }),
      { git: true, config: providerCfg },
    ),
  15_000,
)

it.live(
  "stopping a conversation uses the first user message while the title model is still running",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({})
        const text = "请梳理整个图片附件上传流程，以及用户停止生成之后应该如何恢复操作"
        yield* user(chat.id, text)
        yield* llm.pushMatch((hit) => JSON.stringify(hit.body).includes("生成一个中文标题"), reply().hang())
        yield* llm.pushMatch((hit) => !JSON.stringify(hit.body).includes("生成一个中文标题"), reply().hang())

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* llm.wait(2)
        expect(Session.isDefaultTitle((yield* sessions.get(chat.id)).title)).toBe(true)

        yield* prompt.cancel(chat.id)
        yield* Fiber.await(fiber)
        expect((yield* sessions.get(chat.id)).title).toBe(text)
      }),
      { git: true, config: providerCfg },
    ),
  10_000,
)

it.live("stopping before the title request starts still saves a fallback title", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({})
      yield* user(chat.id, "[Workspace]: /test/project\n这是一个代码工作区，用户的代码项目就在此目录中。\n---\n你好")

      yield* prompt.cancel(chat.id)

      expect((yield* sessions.get(chat.id)).title).toBe("你好")
      expect(yield* llm.hits).toHaveLength(0)
    }),
    { git: true, config: providerCfg },
  ),
)

it.live(
  "compresses a long model title and replaces the provisional title",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({})
        yield* user(chat.id, "整理附件上传流程")
        yield* llm.textMatch(
          (hit) => JSON.stringify(hit.body).includes("生成一个中文标题"),
          "整理附件上传预览流程并补充网络异常发生后保留用户输入和重新上传的完整交互方案",
        )
        yield* llm.textMatch(
          (hit) => JSON.stringify(hit.body).includes("把下面的会话标题压缩成"),
          "附件上传流程",
        )

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        const result = yield* Effect.gen(function* () {
          while ((yield* sessions.get(chat.id)).title !== "附件上传流程") yield* Effect.sleep(50)
        }).pipe(Effect.timeoutOption(5_000))
        expect({
          title: (yield* sessions.get(chat.id)).title,
          compressed: (yield* llm.hits).some((hit) => JSON.stringify(hit.body).includes("把下面的会话标题压缩成")),
        }).toEqual({ title: "附件上传流程", compressed: true })
        expect(result._tag).toBe("Some")
        yield* prompt.cancel(chat.id)
        yield* Fiber.await(fiber)
      }),
      { git: true, config: providerCfg },
    ),
  10_000,
)

it.live("uses a subtask command as the fallback title", () =>
  provideTmpdirInstance(
    Effect.fnUntraced(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({})
      const message = yield* user(chat.id, "")
      yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: message.id,
        sessionID: chat.id,
        type: "subtask",
        command: "review",
        prompt: "Review the changes",
        description: "Review",
        agent: "explore",
      })

      yield* prompt.cancel(chat.id)

      expect((yield* sessions.get(chat.id)).title).toBe("/review")
    }),
    { git: true },
  ),
)

// Cancel semantics

it.live(
  "cancel interrupts loop and resolves with an assistant message",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Pinned" })
        yield* seed(chat.id)

        yield* llm.hang

        yield* user(chat.id, "more")

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* llm.wait(1)
        yield* prompt.cancel(chat.id)
        const exit = yield* Fiber.await(fiber)
        expect(Exit.isSuccess(exit)).toBe(true)
        if (Exit.isSuccess(exit)) {
          expect(exit.value.info.role).toBe("assistant")
        }
      }),
      { git: true, config: providerCfg },
    ),
  3_000,
)

it.live(
  "cancel records MessageAbortedError on interrupted process",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Pinned" })
        yield* llm.hang
        yield* user(chat.id, "hello")

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* llm.wait(1)
        yield* prompt.cancel(chat.id)
        const exit = yield* Fiber.await(fiber)
        expect(Exit.isSuccess(exit)).toBe(true)
        if (Exit.isSuccess(exit)) {
          const info = exit.value.info
          if (info.role === "assistant") {
            expect(info.error?.name).toBe("MessageAbortedError")
          }
        }
      }),
      { git: true, config: providerCfg },
    ),
  3_000,
)

it.live(
  "cancel finalizes subtask tool state",
  () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const ready = defer<void>()
          const aborted = defer<void>()
          const registry = yield* ToolRegistry.Service
          const { task } = yield* registry.named()
          const original = task.execute
          task.execute = (_args, ctx) =>
            Effect.callback<never>((_resume) => {
              ready.resolve()
              ctx.abort.addEventListener("abort", () => aborted.resolve(), { once: true })
              return Effect.sync(() => aborted.resolve())
            })
          yield* Effect.addFinalizer(() => Effect.sync(() => void (task.execute = original)))

          const { prompt, chat } = yield* boot()
          const msg = yield* user(chat.id, "hello")
          yield* addSubtask(chat.id, msg.id)

          const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
          yield* Effect.promise(() => ready.promise)
          yield* prompt.cancel(chat.id)
          yield* Effect.promise(() => aborted.promise)

          const exit = yield* Fiber.await(fiber)
          expect(Exit.isSuccess(exit)).toBe(true)

          const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
          const taskMsg = msgs.find((item) => item.info.role === "assistant" && item.info.agent === "general")
          expect(taskMsg?.info.role).toBe("assistant")
          if (!taskMsg || taskMsg.info.role !== "assistant") return

          const tool = toolPart(taskMsg.parts)
          expect(tool?.type).toBe("tool")
          if (!tool) return

          expect(tool.state.status).not.toBe("running")
          expect(taskMsg.info.time.completed).toBeDefined()
          expect(taskMsg.info.finish).toBeDefined()
        }),
      { git: true, config: cfg },
    ),
  30_000,
)

it.live(
  "cancel propagates from slash command subtask to child session",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const status = yield* SessionStatus.Service
        const chat = yield* sessions.create({ title: "Pinned" })
        yield* llm.hang
        const msg = yield* user(chat.id, "hello")
        yield* addSubtask(chat.id, msg.id)

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* llm.wait(1)

        const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
        const taskMsg = msgs.find((item) => item.info.role === "assistant" && item.info.agent === "general")
        const tool = taskMsg ? toolPart(taskMsg.parts) : undefined
        const sessionID = tool?.state.status === "running" ? tool.state.metadata?.sessionId : undefined
        expect(typeof sessionID).toBe("string")
        if (typeof sessionID !== "string") throw new Error("missing child session id")
        const childID = SessionID.make(sessionID)
        expect((yield* status.get(childID)).type).toBe("busy")

        yield* prompt.cancel(chat.id)
        const exit = yield* Fiber.await(fiber)
        expect(Exit.isSuccess(exit)).toBe(true)

        expect((yield* status.get(chat.id)).type).toBe("idle")
        expect((yield* status.get(childID)).type).toBe("idle")
      }),
      { git: true, config: providerCfg },
    ),
  10_000,
)

it.live(
  "cancel with queued callers resolves all cleanly",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Pinned" })
        yield* llm.hang
        yield* user(chat.id, "hello")

        const a = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* llm.wait(1)
        const b = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* Effect.sleep(50)

        yield* prompt.cancel(chat.id)
        const [exitA, exitB] = yield* Effect.all([Fiber.await(a), Fiber.await(b)])
        expect(Exit.isSuccess(exitA)).toBe(true)
        expect(Exit.isSuccess(exitB)).toBe(true)
        if (Exit.isSuccess(exitA) && Exit.isSuccess(exitB)) {
          expect(exitA.value.info.id).toBe(exitB.value.info.id)
        }
      }),
      { git: true, config: providerCfg },
    ),
  3_000,
)

// Queue semantics

it.live("concurrent loop callers get same result", () =>
  provideTmpdirInstance(
    (_dir) =>
      Effect.gen(function* () {
        const { prompt, run, chat } = yield* boot()
        yield* seed(chat.id, { finish: "stop" })

        const [a, b] = yield* Effect.all([prompt.loop({ sessionID: chat.id }), prompt.loop({ sessionID: chat.id })], {
          concurrency: "unbounded",
        })

        expect(a.info.id).toBe(b.info.id)
        expect(a.info.role).toBe("assistant")
        yield* run.assertNotBusy(chat.id)
      }),
    { git: true },
  ),
)

it.live(
  "concurrent loop callers all receive same error result",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Pinned" })

        yield* llm.fail("boom")
        yield* user(chat.id, "hello")

        const [a, b] = yield* Effect.all([prompt.loop({ sessionID: chat.id }), prompt.loop({ sessionID: chat.id })], {
          concurrency: "unbounded",
        })
        expect(a.info.id).toBe(b.info.id)
        expect(a.info.role).toBe("assistant")
      }),
      { git: true, config: providerCfg },
    ),
  3_000,
)

it.live(
  "prompt submitted during an active run is included in the next LLM input",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const gate = defer<void>()
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Pinned" })

        yield* llm.hold("first", gate.promise)
        yield* llm.text("second")

        const a = yield* prompt
          .prompt({
            sessionID: chat.id,
            agent: "build",
            model: ref,
            parts: [{ type: "text", text: "first" }],
          })
          .pipe(Effect.forkChild)

        yield* llm.wait(1)

        const id = MessageID.ascending()
        const b = yield* prompt
          .prompt({
            sessionID: chat.id,
            messageID: id,
            agent: "build",
            model: ref,
            parts: [{ type: "text", text: "second" }],
          })
          .pipe(Effect.forkChild)

        yield* Effect.promise(async () => {
          const end = Date.now() + 5000
          while (Date.now() < end) {
            const msgs = await Effect.runPromise(sessions.messages({ sessionID: chat.id }))
            if (msgs.some((msg) => msg.info.role === "user" && msg.info.id === id)) return
            await new Promise((done) => setTimeout(done, 20))
          }
          throw new Error("timed out waiting for second prompt to save")
        })

        gate.resolve()

        const [ea, eb] = yield* Effect.all([Fiber.await(a), Fiber.await(b)])
        expect(Exit.isSuccess(ea)).toBe(true)
        expect(Exit.isSuccess(eb)).toBe(true)
        expect(yield* llm.calls).toBe(2)

        const msgs = yield* sessions.messages({ sessionID: chat.id })
        const assistants = msgs.filter((msg) => msg.info.role === "assistant")
        expect(assistants).toHaveLength(2)
        const last = assistants.at(-1)
        if (!last || last.info.role !== "assistant") throw new Error("expected second assistant")
        expect(last.info.parentID).toBe(id)
        expect(last.parts.some((part) => part.type === "text" && part.text === "second")).toBe(true)

        const inputs = yield* llm.inputs
        expect(inputs).toHaveLength(2)
        expect(JSON.stringify(inputs.at(-1)?.messages)).toContain("second")
      }),
      { git: true, config: providerCfg },
    ),
  3_000,
)

it.live(
  "assertNotBusy throws BusyError when loop running",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const run = yield* SessionRunState.Service
        const sessions = yield* Session.Service
        yield* llm.hang

        const chat = yield* sessions.create({})
        yield* user(chat.id, "hi")

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* llm.wait(1)

        const exit = yield* run.assertNotBusy(chat.id).pipe(Effect.exit)
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          expect(Cause.squash(exit.cause)).toBeInstanceOf(Session.BusyError)
        }

        yield* prompt.cancel(chat.id)
        yield* Fiber.await(fiber)
      }),
      { git: true, config: providerCfg },
    ),
  3_000,
)

it.live("assertNotBusy succeeds when idle", () =>
  provideTmpdirInstance(
    (_dir) =>
      Effect.gen(function* () {
        const run = yield* SessionRunState.Service
        const sessions = yield* Session.Service

        const chat = yield* sessions.create({})
        const exit = yield* run.assertNotBusy(chat.id).pipe(Effect.exit)
        expect(Exit.isSuccess(exit)).toBe(true)
      }),
    { git: true },
  ),
)

// Shell semantics

it.live(
  "shell rejects with BusyError when loop running",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Pinned" })
        yield* llm.hang
        yield* user(chat.id, "hi")

        const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* llm.wait(1)

        const exit = yield* prompt.shell({ sessionID: chat.id, agent: "build", command: "echo hi" }).pipe(Effect.exit)
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          expect(Cause.squash(exit.cause)).toBeInstanceOf(Session.BusyError)
        }

        yield* prompt.cancel(chat.id)
        yield* Fiber.await(fiber)
      }),
      { git: true, config: providerCfg },
    ),
  3_000,
)

unix("shell captures stdout and stderr in completed tool output", () =>
  provideTmpdirInstance(
    (_dir) =>
      Effect.gen(function* () {
        const { prompt, run, chat } = yield* boot()
        const result = yield* prompt.shell({
          sessionID: chat.id,
          agent: "build",
          command: "printf out && printf err >&2",
        })

        expect(result.info.role).toBe("assistant")
        const tool = completedTool(result.parts)
        if (!tool) return

        expect(tool.state.output).toContain("out")
        expect(tool.state.output).toContain("err")
        expect(tool.state.metadata.output).toContain("out")
        expect(tool.state.metadata.output).toContain("err")
        yield* run.assertNotBusy(chat.id)
      }),
    { git: true, config: cfg },
  ),
)

unix("shell completes a fast command on the preferred shell", () =>
  provideTmpdirInstance(
    (dir) =>
      Effect.gen(function* () {
        const { prompt, run, chat } = yield* boot()
        const result = yield* prompt.shell({
          sessionID: chat.id,
          agent: "build",
          command: "pwd",
        })

        expect(result.info.role).toBe("assistant")
        const tool = completedTool(result.parts)
        if (!tool) return

        expect(tool.state.input.command).toBe("pwd")
        expect(tool.state.output).toContain(dir)
        expect(tool.state.metadata.output).toContain(dir)
        yield* run.assertNotBusy(chat.id)
      }),
    { git: true, config: cfg },
  ),
)

unix(
  "shell uses configured shell over env shell",
  () =>
    withSh(() =>
      provideTmpdirInstance(
        (_dir) =>
          Effect.gen(function* () {
            if (!Bun.which("bash")) return

            const { prompt, chat } = yield* boot()
            const result = yield* prompt.shell({
              sessionID: chat.id,
              agent: "build",
              command: "[[ 1 -eq 1 ]] && printf configured",
            })

            const tool = completedTool(result.parts)
            if (!tool) return
            expect(tool.state.output).toContain("configured")
          }),
        { git: true, config: { ...cfg, shell: "bash" } },
      ),
    ),
  30_000,
)

unix("shell commands can change directory after startup", () =>
  provideTmpdirInstance(
    (dir) =>
      Effect.gen(function* () {
        const { prompt, run, chat } = yield* boot()
        const parent = path.dirname(dir)
        const result = yield* prompt.shell({
          sessionID: chat.id,
          agent: "build",
          command: "cd .. && pwd",
        })

        expect(result.info.role).toBe("assistant")
        const tool = completedTool(result.parts)
        if (!tool) return

        expect(tool.state.output).toContain(parent)
        expect(tool.state.metadata.output).toContain(parent)
        yield* run.assertNotBusy(chat.id)
      }),
    { git: true, config: cfg },
  ),
)

unix("shell lists files from the project directory", () =>
  provideTmpdirInstance(
    (dir) =>
      Effect.gen(function* () {
        const { prompt, run, chat } = yield* boot()
        yield* Effect.promise(() => Bun.write(path.join(dir, "README.md"), "# e2e\n"))

        const result = yield* prompt.shell({
          sessionID: chat.id,
          agent: "build",
          command: "command ls",
        })

        expect(result.info.role).toBe("assistant")
        const tool = completedTool(result.parts)
        if (!tool) return

        expect(tool.state.input.command).toBe("command ls")
        expect(tool.state.output).toContain("README.md")
        expect(tool.state.metadata.output).toContain("README.md")
        yield* run.assertNotBusy(chat.id)
      }),
    { git: true, config: cfg },
  ),
)

unix("shell captures stderr from a failing command", () =>
  provideTmpdirInstance(
    (_dir) =>
      Effect.gen(function* () {
        const { prompt, run, chat } = yield* boot()
        const result = yield* prompt.shell({
          sessionID: chat.id,
          agent: "build",
          command: "command -v __nonexistent_cmd_e2e__ || echo 'not found' >&2; exit 1",
        })

        expect(result.info.role).toBe("assistant")
        const tool = completedTool(result.parts)
        if (!tool) return

        expect(tool.state.output).toContain("not found")
        expect(tool.state.metadata.output).toContain("not found")
        yield* run.assertNotBusy(chat.id)
      }),
    { git: true, config: cfg },
  ),
)

unix(
  "shell updates running metadata before process exit",
  () =>
    withSh(() =>
      provideTmpdirInstance(
        (_dir) =>
          Effect.gen(function* () {
            const { prompt, chat } = yield* boot()

            const fiber = yield* prompt
              .shell({ sessionID: chat.id, agent: "build", command: "printf first && sleep 0.2 && printf second" })
              .pipe(Effect.forkChild)

            yield* Effect.promise(async () => {
              const start = Date.now()
              while (Date.now() - start < 5000) {
                const msgs = await MessageV2.filterCompacted(MessageV2.stream(chat.id))
                const taskMsg = msgs.find((item) => item.info.role === "assistant")
                const tool = taskMsg ? toolPart(taskMsg.parts) : undefined
                if (tool?.state.status === "running" && tool.state.metadata?.output.includes("first")) return
                await new Promise((done) => setTimeout(done, 20))
              }
              throw new Error("timed out waiting for running shell metadata")
            })

            const exit = yield* Fiber.await(fiber)
            expect(Exit.isSuccess(exit)).toBe(true)
          }),
        { git: true, config: cfg },
      ),
    ),
  30_000,
)

it.live(
  "loop waits while shell runs and starts after shell exits",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Pinned",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* llm.text("after-shell")

        const sh = yield* prompt
          .shell({ sessionID: chat.id, agent: "build", command: "sleep 0.2" })
          .pipe(Effect.forkChild)
        yield* Effect.sleep(50)

        const loop = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* Effect.sleep(50)

        expect(yield* llm.calls).toBe(0)

        yield* Fiber.await(sh)
        const exit = yield* Fiber.await(loop)

        expect(Exit.isSuccess(exit)).toBe(true)
        if (Exit.isSuccess(exit)) {
          expect(exit.value.info.role).toBe("assistant")
          expect(exit.value.parts.some((part) => part.type === "text" && part.text === "after-shell")).toBe(true)
        }
        expect(yield* llm.calls).toBe(1)
      }),
      { git: true, config: providerCfg },
    ),
  3_000,
)

it.live(
  "shell completion resumes queued loop callers",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Pinned",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* llm.text("done")

        const sh = yield* prompt
          .shell({ sessionID: chat.id, agent: "build", command: "sleep 0.2" })
          .pipe(Effect.forkChild)
        yield* Effect.sleep(50)

        const a = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        const b = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* Effect.sleep(50)

        expect(yield* llm.calls).toBe(0)

        yield* Fiber.await(sh)
        const [ea, eb] = yield* Effect.all([Fiber.await(a), Fiber.await(b)])

        expect(Exit.isSuccess(ea)).toBe(true)
        expect(Exit.isSuccess(eb)).toBe(true)
        if (Exit.isSuccess(ea) && Exit.isSuccess(eb)) {
          expect(ea.value.info.id).toBe(eb.value.info.id)
          expect(ea.value.info.role).toBe("assistant")
        }
        expect(yield* llm.calls).toBe(1)
      }),
      { git: true, config: providerCfg },
    ),
  3_000,
)

unix(
  "command ! expansion uses configured shell over env shell",
  () =>
    withSh(() =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            if (!Bun.which("bash")) return

            const { prompt, chat } = yield* boot()
            yield* llm.text("done")

            const result = yield* prompt.command({
              sessionID: chat.id,
              command: "probe",
              arguments: "",
            })

            expect(result.info.role).toBe("assistant")
            const inputs = yield* llm.inputs
            expect(JSON.stringify(inputs.at(-1)?.messages)).toContain("configured")
          }),
        {
          git: true,
          config: (url) => ({
            ...providerCfg(url),
            shell: "bash",
            command: {
              probe: {
                template: "Probe: !`[[ 1 -eq 1 ]] && printf configured`",
              },
            },
          }),
        },
      ),
    ),
  30_000,
)

unix(
  "cancel interrupts shell and resolves cleanly",
  () =>
    withSh(() =>
      provideTmpdirInstance(
        (_dir) =>
          Effect.gen(function* () {
            const { prompt, run, chat } = yield* boot()

            const sh = yield* prompt
              .shell({ sessionID: chat.id, agent: "build", command: "sleep 30" })
              .pipe(Effect.forkChild)
            yield* Effect.sleep(50)

            yield* prompt.cancel(chat.id)

            const status = yield* SessionStatus.Service
            expect((yield* status.get(chat.id)).type).toBe("idle")
            const busy = yield* run.assertNotBusy(chat.id).pipe(Effect.exit)
            expect(Exit.isSuccess(busy)).toBe(true)

            const exit = yield* Fiber.await(sh)
            expect(Exit.isSuccess(exit)).toBe(true)
            if (Exit.isSuccess(exit)) {
              expect(exit.value.info.role).toBe("assistant")
              const tool = completedTool(exit.value.parts)
              if (tool) {
                expect(tool.state.output).toContain("User aborted the command")
              }
            }
          }),
        { git: true, config: cfg },
      ),
    ),
  30_000,
)

unix(
  "cancel persists aborted shell result when shell ignores TERM",
  () =>
    withSh(() =>
      provideTmpdirInstance(
        (_dir) =>
          Effect.gen(function* () {
            const { prompt, chat } = yield* boot()

            const sh = yield* prompt
              .shell({ sessionID: chat.id, agent: "build", command: "trap '' TERM; sleep 30" })
              .pipe(Effect.forkChild)
            yield* Effect.sleep(50)

            yield* prompt.cancel(chat.id)

            const exit = yield* Fiber.await(sh)
            expect(Exit.isSuccess(exit)).toBe(true)
            if (Exit.isSuccess(exit)) {
              expect(exit.value.info.role).toBe("assistant")
              const tool = completedTool(exit.value.parts)
              if (tool) {
                expect(tool.state.output).toContain("User aborted the command")
              }
            }
          }),
        { git: true, config: cfg },
      ),
    ),
  30_000,
)

unix(
  "cancel finalizes interrupted bash tool output through normal truncation",
  () =>
    provideTmpdirServer(
      ({ dir, llm }) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({
            title: "Interrupted bash truncation",
            permission: [{ permission: "*", pattern: "*", action: "allow" }],
          })

          yield* prompt.prompt({
            sessionID: chat.id,
            agent: "build",
            noReply: true,
            parts: [{ type: "text", text: "run bash" }],
          })

          yield* llm.tool("bash", {
            command:
              'i=0; while [ "$i" -lt 4000 ]; do printf "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx %05d\\n" "$i"; i=$((i + 1)); done; sleep 30',
            description: "Print many lines",
            timeout: 30_000,
            workdir: path.resolve(dir),
          })

          const run = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
          yield* llm.wait(1)
          yield* Effect.sleep(150)
          yield* prompt.cancel(chat.id)

          const exit = yield* Fiber.await(run)
          expect(Exit.isSuccess(exit)).toBe(true)
          if (Exit.isFailure(exit)) return

          const tool = completedTool(exit.value.parts)
          if (!tool) return

          expect(tool.state.metadata.truncated).toBe(true)
          expect(typeof tool.state.metadata.outputPath).toBe("string")
          expect(tool.state.output).toMatch(/\.\.\.output truncated\.\.\./)
          expect(tool.state.output).toMatch(/Full output saved to:\s+\S+/)
          expect(tool.state.output).not.toContain("Tool execution aborted")
        }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

unix(
  "cancel interrupts loop queued behind shell",
  () =>
    provideTmpdirInstance(
      (_dir) =>
        Effect.gen(function* () {
          const { prompt, chat } = yield* boot()

          const sh = yield* prompt
            .shell({ sessionID: chat.id, agent: "build", command: "sleep 30" })
            .pipe(Effect.forkChild)
          yield* Effect.sleep(50)

          const loop = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
          yield* Effect.sleep(50)

          yield* prompt.cancel(chat.id)

          const exit = yield* Fiber.await(loop)
          expect(Exit.isSuccess(exit)).toBe(true)
          if (Exit.isSuccess(exit)) {
            const tool = completedTool(exit.value.parts)
            expect(tool?.state.output).toContain("User aborted the command")
          }

          yield* Fiber.await(sh)
        }),
      { git: true, config: cfg },
    ),
  30_000,
)

unix(
  "shell rejects when another shell is already running",
  () =>
    withSh(() =>
      provideTmpdirInstance(
        (_dir) =>
          Effect.gen(function* () {
            const { prompt, chat } = yield* boot()

            const a = yield* prompt
              .shell({ sessionID: chat.id, agent: "build", command: "sleep 30" })
              .pipe(Effect.forkChild)
            yield* Effect.sleep(50)

            const exit = yield* prompt
              .shell({ sessionID: chat.id, agent: "build", command: "echo hi" })
              .pipe(Effect.exit)
            expect(Exit.isFailure(exit)).toBe(true)
            if (Exit.isFailure(exit)) {
              expect(Cause.squash(exit.cause)).toBeInstanceOf(Session.BusyError)
            }

            yield* prompt.cancel(chat.id)
            yield* Fiber.await(a)
          }),
        { git: true, config: cfg },
      ),
    ),
  30_000,
)

// Abort signal propagation tests for inline tool execution

/** Override a tool's execute to hang until aborted. Returns ready/aborted defers and a finalizer. */
function hangUntilAborted(tool: { execute: (...args: any[]) => any }) {
  const ready = defer<void>()
  const aborted = defer<void>()
  const original = tool.execute
  tool.execute = (_args: any, ctx: any) => {
    ready.resolve()
    ctx.abort.addEventListener("abort", () => aborted.resolve(), { once: true })
    return Effect.callback<never>(() => {})
  }
  const restore = Effect.addFinalizer(() => Effect.sync(() => void (tool.execute = original)))
  return { ready, aborted, restore }
}

it.live(
  "interrupt propagates abort signal to read tool via file part (text/plain)",
  () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const registry = yield* ToolRegistry.Service
          const { read } = yield* registry.named()
          const { ready, aborted, restore } = hangUntilAborted(read)
          yield* restore

          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({ title: "Abort Test" })

          const testFile = path.join(dir, "test.txt")
          yield* Effect.promise(() => Bun.write(testFile, "hello world"))

          const fiber = yield* prompt
            .prompt({
              sessionID: chat.id,
              agent: "build",
              parts: [
                { type: "text", text: "read this" },
                { type: "file", url: `file://${testFile}`, filename: "test.txt", mime: "text/plain" },
              ],
            })
            .pipe(Effect.forkChild)

          yield* Effect.promise(() => ready.promise)
          yield* Fiber.interrupt(fiber)

          yield* Effect.promise(() =>
            Promise.race([
              aborted.promise,
              new Promise<void>((_, reject) =>
                setTimeout(() => reject(new Error("abort signal not propagated within 2s")), 2_000),
              ),
            ]),
          )
        }),
      { git: true, config: cfg },
    ),
  30_000,
)

it.live(
  "interrupt propagates abort signal to read tool via file part (directory)",
  () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const registry = yield* ToolRegistry.Service
          const { read } = yield* registry.named()
          const { ready, aborted, restore } = hangUntilAborted(read)
          yield* restore

          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({ title: "Abort Test" })

          const fiber = yield* prompt
            .prompt({
              sessionID: chat.id,
              agent: "build",
              parts: [
                { type: "text", text: "read this" },
                { type: "file", url: `file://${dir}`, filename: "dir", mime: "application/x-directory" },
              ],
            })
            .pipe(Effect.forkChild)

          yield* Effect.promise(() => ready.promise)
          yield* Fiber.interrupt(fiber)

          yield* Effect.promise(() =>
            Promise.race([
              aborted.promise,
              new Promise<void>((_, reject) =>
                setTimeout(() => reject(new Error("abort signal not propagated within 2s")), 2_000),
              ),
            ]),
          )
        }),
      { git: true, config: cfg },
    ),
  30_000,
)

// Missing file handling

it.live("does not fail the prompt when a file part is missing", () =>
  provideTmpdirInstance(
    (dir) =>
      Effect.gen(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({})

        const missing = path.join(dir, "does-not-exist.ts")
        const msg = yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          noReply: true,
          parts: [
            { type: "text", text: "please review @does-not-exist.ts" },
            {
              type: "file",
              mime: "text/plain",
              url: `file://${missing}`,
              filename: "does-not-exist.ts",
            },
          ],
        })

        if (msg.info.role !== "user") throw new Error("expected user message")
        const hasFailure = msg.parts.some(
          (part) => part.type === "text" && part.synthetic && part.text.includes("Read tool failed to read"),
        )
        expect(hasFailure).toBe(true)

        yield* sessions.remove(session.id)
      }),
    { git: true, config: cfg },
  ),
)

it.live("keeps stored part order stable when file resolution is async", () =>
  provideTmpdirInstance(
    (dir) =>
      Effect.gen(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({})

        const missing = path.join(dir, "still-missing.ts")
        const msg = yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          noReply: true,
          parts: [
            {
              type: "file",
              mime: "text/plain",
              url: `file://${missing}`,
              filename: "still-missing.ts",
            },
            { type: "text", text: "after-file" },
          ],
        })

        if (msg.info.role !== "user") throw new Error("expected user message")

        const stored = MessageV2.get({
          sessionID: session.id,
          messageID: msg.info.id,
        })
        const text = stored.parts.filter((part) => part.type === "text").map((part) => part.text)

        expect(text[0]?.startsWith("Called the Read tool with the following input:")).toBe(true)
        expect(text[1]?.includes("Read tool failed to read")).toBe(true)
        expect(text[2]).toBe("after-file")

        yield* sessions.remove(session.id)
      }),
    { git: true, config: cfg },
  ),
)

// Special characters in filenames

it.live("stores scheduled attachments separately from the visible user prompt", () =>
  provideTmpdirInstance(
    (dir) =>
      Effect.gen(function* () {
        const notes = path.join(dir, "notes #1.txt")
        const document = path.join(dir, "research.pdf")
        const image = path.join(dir, "chart.png")
        yield* Effect.promise(() =>
          Promise.all([
            Bun.write(notes, "attachment content"),
            Bun.write(document, "%PDF-1.7"),
            Bun.write(image, Uint8Array.of(137, 80, 78, 71)),
          ]),
        )

        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({})
        const text = "Summarize the attachments"
        const template = [text, ...[notes, document, image].map((file) => `@${JSON.stringify(file)}`)].join("\n")
        const parts = yield* prompt.resolvePromptParts(template, { agent: "octo_insight" })
        const message = yield* prompt.prompt({ sessionID: session.id, parts, noReply: true })
        const stored = MessageV2.get({ sessionID: session.id, messageID: message.info.id })

        expect(stored.parts.filter((part) => part.type === "text" && !part.synthetic)).toEqual([
          expect.objectContaining({ text }),
        ])
        expect(stored.parts).toContainEqual(
          expect.objectContaining({
            type: "text",
            synthetic: true,
            text: `[附件]\n- notes #1.txt: ${notes}\n- research.pdf: ${document}`,
          }),
        )
        expect(stored.parts).toContainEqual(
          expect.objectContaining({ type: "text", synthetic: true, text: expect.stringContaining("attachment content") }),
        )
        expect(stored.parts.filter((part) => part.type === "file")).toEqual([
          expect.objectContaining({ filename: "notes #1.txt", mime: "text/plain" }),
          expect.objectContaining({ filename: "chart.png", mime: "image/png", url: "data:image/png;base64,iVBORw==" }),
        ])
        const design = yield* prompt.resolvePromptParts(template, { agent: "octo_make" })
        expect(design.filter((part) => part.type === "file").map((part) => part.filename)).toEqual(["chart.png"])
        yield* sessions.remove(session.id)
      }),
    { git: true, config: cfg },
  ),
)

it.live("handles filenames with # character", () =>
  provideTmpdirInstance(
    (dir) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => Bun.write(path.join(dir, "file#name.txt"), "special content\n"))

        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({})
        const parts = yield* prompt.resolvePromptParts("Read @file#name.txt")
        const fileParts = parts.filter((part) => part.type === "file")

        expect(fileParts.length).toBe(1)
        expect(fileParts[0].filename).toBe("file#name.txt")
        expect(fileParts[0].url).toContain("%23")

        const decodedPath = fileURLToPath(fileParts[0].url)
        expect(decodedPath).toBe(path.join(dir, "file#name.txt"))

        const message = yield* prompt.prompt({
          sessionID: session.id,
          parts,
          noReply: true,
        })
        const stored = MessageV2.get({ sessionID: session.id, messageID: message.info.id })
        const textParts = stored.parts.filter((part) => part.type === "text")
        const hasContent = textParts.some((part) => part.text.includes("special content"))
        expect(hasContent).toBe(true)

        yield* sessions.remove(session.id)
      }),
    { git: true, config: cfg },
  ),
)

// Regression: empty assistant turn loop

it.live("does not loop empty assistant turns for a simple reply", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Prompt regression" })

      yield* llm.text("packages/opencode/src/session/processor.ts")

      const result = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        parts: [{ type: "text", text: "Where is SessionProcessor?" }],
      })

      expect(result.info.role).toBe("assistant")
      expect(result.parts.some((part) => part.type === "text" && part.text.includes("processor.ts"))).toBe(true)

      const msgs = yield* sessions.messages({ sessionID: session.id })
      expect(msgs.filter((msg) => msg.info.role === "assistant")).toHaveLength(1)
      expect(yield* llm.calls).toBe(1)
    }),
    { git: true, config: providerCfg },
  ),
)

it.live(
  "records aborted errors when prompt is cancelled mid-stream",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({ title: "Prompt cancel regression" })

        yield* llm.hang

        const fiber = yield* prompt
          .prompt({
            sessionID: session.id,
            agent: "build",
            parts: [{ type: "text", text: "Cancel me" }],
          })
          .pipe(Effect.forkChild)

        yield* llm.wait(1)
        yield* prompt.cancel(session.id)

        const exit = yield* Fiber.await(fiber)
        expect(Exit.isSuccess(exit)).toBe(true)
        if (Exit.isSuccess(exit)) {
          expect(exit.value.info.role).toBe("assistant")
          if (exit.value.info.role === "assistant") {
            expect(exit.value.info.error?.name).toBe("MessageAbortedError")
          }
        }

        const msgs = yield* sessions.messages({ sessionID: session.id })
        const last = msgs.findLast((msg) => msg.info.role === "assistant")
        expect(last?.info.role).toBe("assistant")
        if (last?.info.role === "assistant") {
          expect(last.info.error?.name).toBe("MessageAbortedError")
        }
      }),
      { git: true, config: providerCfg },
    ),
  3_000,
)

// Agent variant

it.live("applies agent variant only when using agent model", () =>
  provideTmpdirInstance(
    (_dir) =>
      Effect.gen(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({})

        const other = yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          model: { providerID: ProviderID.make("opencode"), modelID: ModelID.make("kimi-k2.5-free") },
          noReply: true,
          parts: [{ type: "text", text: "hello" }],
        })
        if (other.info.role !== "user") throw new Error("expected user message")
        expect(other.info.model.variant).toBeUndefined()

        const match = yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "hello again" }],
        })
        if (match.info.role !== "user") throw new Error("expected user message")
        expect(match.info.model).toEqual({
          providerID: ProviderID.make("test"),
          modelID: ModelID.make("test-model"),
          variant: "xhigh",
        })
        expect(match.info.model.variant).toBe("xhigh")

        const override = yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          noReply: true,
          variant: "high",
          parts: [{ type: "text", text: "hello third" }],
        })
        if (override.info.role !== "user") throw new Error("expected user message")
        expect(override.info.model.variant).toBe("high")

        yield* sessions.remove(session.id)
      }),
    {
      git: true,
      config: {
        ...cfg,
        provider: {
          ...cfg.provider,
          test: {
            ...cfg.provider.test,
            models: {
              "test-model": {
                ...cfg.provider.test.models["test-model"],
                variants: { xhigh: {}, high: {} },
              },
            },
          },
        },
        agent: {
          build: {
            model: "test/test-model",
            variant: "xhigh",
          },
        },
      },
    },
  ),
)

// Agent / command resolution errors

it.live(
  "unknown agent throws typed error",
  () =>
    provideTmpdirInstance(
      (_dir) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const session = yield* sessions.create({})
          const exit = yield* prompt
            .prompt({
              sessionID: session.id,
              agent: "nonexistent-agent-xyz",
              noReply: true,
              parts: [{ type: "text", text: "hello" }],
            })
            .pipe(Effect.exit)

          expect(Exit.isFailure(exit)).toBe(true)
          if (Exit.isFailure(exit)) {
            const err = Cause.squash(exit.cause)
            expect(err).not.toBeInstanceOf(TypeError)
            expect(NamedError.Unknown.isInstance(err)).toBe(true)
            if (NamedError.Unknown.isInstance(err)) {
              expect(err.data.message).toContain('Agent not found: "nonexistent-agent-xyz"')
            }
          }
        }),
      { git: true },
    ),
  30_000,
)

it.live(
  "unknown agent error includes available agent names",
  () =>
    provideTmpdirInstance(
      (_dir) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const session = yield* sessions.create({})
          const exit = yield* prompt
            .prompt({
              sessionID: session.id,
              agent: "nonexistent-agent-xyz",
              noReply: true,
              parts: [{ type: "text", text: "hello" }],
            })
            .pipe(Effect.exit)

          expect(Exit.isFailure(exit)).toBe(true)
          if (Exit.isFailure(exit)) {
            const err = Cause.squash(exit.cause)
            expect(NamedError.Unknown.isInstance(err)).toBe(true)
            if (NamedError.Unknown.isInstance(err)) {
              expect(err.data.message).toContain("build")
            }
          }
        }),
      { git: true },
    ),
  30_000,
)

it.live(
  "unknown command throws typed error with available names",
  () =>
    provideTmpdirInstance(
      (_dir) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const session = yield* sessions.create({})
          const exit = yield* prompt
            .command({
              sessionID: session.id,
              command: "nonexistent-command-xyz",
              arguments: "",
            })
            .pipe(Effect.exit)

          expect(Exit.isFailure(exit)).toBe(true)
          if (Exit.isFailure(exit)) {
            const err = Cause.squash(exit.cause)
            expect(err).not.toBeInstanceOf(TypeError)
            expect(NamedError.Unknown.isInstance(err)).toBe(true)
            if (NamedError.Unknown.isInstance(err)) {
              expect(err.data.message).toContain('Command not found: "nonexistent-command-xyz"')
              expect(err.data.message).toContain("init")
            }
          }
        }),
      { git: true },
    ),
  30_000,
)

// /compact 与 /summarize 通过 session.command 拦截,不注册到 Command.Service。
// compactCommand 会创建 compaction 用户消息并 loop 执行真实摘要(auto=false 手动压缩)。
const compactionSummary = [
  "## Goal",
  "- build feature",
  "",
  "## Constraints & Preferences",
  "- (none)",
  "",
  "## Progress",
  "### Done",
  "- step one",
  "",
  "### In Progress",
  "- (none)",
  "",
  "### Blocked",
  "- (none)",
  "",
  "## Key Decisions",
  "- (none)",
  "",
  "## Next Steps",
  "- (none)",
  "",
  "## Critical Context",
  "- (none)",
  "",
  "## Relevant Files",
  "- (none)",
].join("\n")

function compactedPart(msgs: MessageV2.WithParts[]) {
  return msgs.flatMap((m) => m.parts).find((p): p is MessageV2.CompactionPart => p.type === "compaction")
}

function compactedTextPart(msgs: MessageV2.WithParts[]) {
  const part = compactedPart(msgs)
  if (!part) return undefined
  const parent = msgs.find((m) => m.info.role === "user" && m.parts.includes(part))
  return parent?.parts.find((p): p is MessageV2.TextPart => p.type === "text")
}

function summaryMsg(msgs: MessageV2.WithParts[]) {
  return msgs.find((m) => m.info.role === "assistant" && m.info.summary)
}

it.live(
  "compact command creates compaction message and returns summary assistant",
  () =>
    provideTmpdirServer(
      ({ llm }) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({
            title: "Pinned",
            permission: [{ permission: "*", pattern: "*", action: "allow" }],
          })
          yield* llm.text("assistant reply")
          yield* prompt.prompt({
            sessionID: chat.id,
            agent: "build",
            parts: [{ type: "text", text: `old context ${"x".repeat(80_000)}` }],
          })
          yield* prompt.prompt({
            sessionID: chat.id,
            agent: "build",
            noReply: true,
            parts: [{ type: "text", text: "hello" }],
          })
          yield* llm.text(compactionSummary)
          const estimates: Array<{
            messageID: MessageID
            tokens: number
            limit: number
            providerID: ProviderID
            modelID: ModelID
          }> = []
          const estimateReady = defer<void>()
          const unsubscribe = yield* Bus.Service.use((bus) =>
            bus.subscribeCallback(SessionCompaction.Event.Estimated, (event) => {
              if (event.properties.sessionID !== chat.id) return
              estimates.push(event.properties)
              estimateReady.resolve()
            }),
          )

          const result = yield* prompt.command({
            sessionID: chat.id,
            command: "compact",
            arguments: "",
          })
          yield* Effect.promise(() => estimateReady.promise)
          unsubscribe()

          expect(result.info.role).toBe("assistant")
          if (result.info.role === "assistant") expect(result.info.summary).toBe(true)

          const msgs = yield* sessions.messages({ sessionID: chat.id })
          const part = compactedPart(msgs)
          expect(part).toBeDefined()
          if (part) {
            expect(part.auto).toBe(false)
            expect(part.estimated_tokens).toBe(estimates[0]?.tokens)
            expect(part.estimated_limit).toBe(estimates[0]?.limit)
            expect(part.estimated_provider_id).toBe(estimates[0]?.providerID)
            expect(part.estimated_model_id).toBe(estimates[0]?.modelID)
            expect(estimates[0]?.messageID).toBe(part.messageID)
          }
          const text = compactedTextPart(msgs)
          expect(text?.text).toBe("/compact")
          expect(text?.synthetic).toBe(true)
          const summary = summaryMsg(msgs)
          expect(summary).toBeDefined()
          if (summary && summary.info.role === "assistant") {
            expect(summary.info.finish).toBeTruthy()
            expect(summary.info.error).toBeUndefined()
            expect(estimates).toHaveLength(1)
            expect(estimates[0]?.tokens).toBeGreaterThan(summary.info.tokens.output)
            expect(estimates[0]?.limit).toBeGreaterThan(0)
            expect(String(estimates[0]?.providerID)).toBe(summary.info.providerID)
            expect(String(estimates[0]?.modelID)).toBe(summary.info.modelID)
          }
        }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "compact command with arguments echoes them in the compaction text part",
  () =>
    provideTmpdirServer(
      ({ llm }) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({})
          yield* seed(chat.id, { finish: "stop" })
          yield* llm.text(compactionSummary)

          const result = yield* prompt.command({
            sessionID: chat.id,
            command: "compact",
            arguments: "keep api details",
          })

          expect(result.info.role).toBe("assistant")
          const msgs = yield* sessions.messages({ sessionID: chat.id })
          expect(compactedTextPart(msgs)?.text).toBe("/compact keep api details")
        }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "summarize alias triggers the same compaction flow",
  () =>
    provideTmpdirServer(
      ({ llm }) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({
            title: "Pinned",
            permission: [{ permission: "*", pattern: "*", action: "allow" }],
          })
          yield* prompt.prompt({
            sessionID: chat.id,
            agent: "build",
            noReply: true,
            parts: [{ type: "text", text: "hello" }],
          })
          yield* llm.text(compactionSummary)

          const result = yield* prompt.command({
            sessionID: chat.id,
            command: "summarize",
            arguments: "",
          })

          expect(result.info.role).toBe("assistant")
          if (result.info.role === "assistant") expect(result.info.summary).toBe(true)
          const msgs = yield* sessions.messages({ sessionID: chat.id })
          expect(compactedPart(msgs)).toBeDefined()
          expect(compactedTextPart(msgs)?.text).toBe("/summarize")
        }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "compact command uses provided model for compaction message",
  () =>
    provideTmpdirServer(
      ({ llm }) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({})
          yield* seed(chat.id, { finish: "stop" })
          yield* llm.text(compactionSummary)

          const result = yield* prompt.command({
            sessionID: chat.id,
            command: "compact",
            arguments: "",
            model: "test/test-model-2",
          })

          expect(result.info.role).toBe("assistant")
          const msgs = yield* sessions.messages({ sessionID: chat.id })
          const part = compactedPart(msgs)
          const parent = msgs.find((m) => m.info.role === "user" && m.parts.includes(part!))
          expect(parent?.info.role).toBe("user")
          if (parent?.info.role === "user") {
            expect(parent.info.model.providerID).toBe(ProviderID.make("test"))
            expect(parent.info.model.modelID).toBe(ModelID.make("test-model-2"))
          }
        }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "compact command without model falls back to last model",
  () =>
    provideTmpdirServer(
      ({ llm }) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({})
          yield* seed(chat.id, { finish: "stop" })
          yield* llm.text(compactionSummary)

          const result = yield* prompt.command({
            sessionID: chat.id,
            command: "compact",
            arguments: "",
          })

          expect(result.info.role).toBe("assistant")
          const msgs = yield* sessions.messages({ sessionID: chat.id })
          const part = compactedPart(msgs)
          const parent = msgs.find((m) => m.info.role === "user" && m.parts.includes(part!))
          expect(parent?.info.role).toBe("user")
          if (parent?.info.role === "user") {
            expect(parent.info.model.providerID).toBe(ProviderID.make("test"))
            expect(parent.info.model.modelID).toBe(ModelID.make("test-model"))
          }
        }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

// 回归:手动 /compact 必须先发 session.status(busy) 再发压缩消息事件。
// 否则客户端(压缩 turn 渲染早于 busy 到达)会闪"上下文压缩未完成"兜底警告。
// 订阅 GlobalBus:BusEvent(session.status)与 SyncEvent(message.updated)都在这里按
// 发布顺序同步送达,Bus.Service 的 pubsub 只覆盖前者。
it.live(
  "compact command publishes busy status before the compaction message events",
  () =>
    provideTmpdirServer(
      ({ llm }) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({})
          yield* seed(chat.id, { finish: "stop" })
          yield* llm.text(compactionSummary)

          const events: string[] = []
          const onEvent = (global: { payload?: { type?: string; properties?: { sessionID?: string; status?: { type?: string } }; syncEvent?: { type?: string; aggregateID?: string } } }) => {
            const payload = global.payload
            if (!payload) return
            if (payload.type === "sync") {
              if (payload.syncEvent?.aggregateID !== chat.id) return
              events.push(payload.syncEvent.type ?? "sync")
              return
            }
            if (payload.properties?.sessionID !== chat.id) return
            // session.status 记录具体状态类型,断言首个状态事件就是 busy 本身
            if (payload.type === "session.status") {
              events.push(`session.status:${payload.properties.status?.type ?? "unknown"}`)
              return
            }
            events.push(payload.type ?? "unknown")
          }
          GlobalBus.on("event", onEvent)

          const result = yield* prompt.command({
            sessionID: chat.id,
            command: "compact",
            arguments: "",
          })
          GlobalBus.off("event", onEvent)

          expect(result.info.role).toBe("assistant")
          const firstStatus = events.indexOf("session.status:busy")
          const firstMessage = events.findIndex((type) => type?.startsWith("message.updated"))
          expect(firstStatus).toBeGreaterThanOrEqual(0)
          expect(firstMessage).toBeGreaterThanOrEqual(0)
          expect(firstStatus).toBeLessThan(firstMessage)

          const status = yield* SessionStatus.Service
          expect((yield* status.get(chat.id)).type).toBe("idle")
        }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

// 回归:轮次结束(busy→idle)必须补发 session.updated 并 bump time_updated,
// 同时把手动拖拽写入的 sort_order 归零。侧栏「最近」按 (sort_order asc,
// time_updated desc) 排序,sort_order 不同时时间永远不参与比较——仅 bump time
// 无法让会话回到顶部,必须同时归零。触发点在 SessionRunState 的 onIdle,对正常
// 退出/报错/中断一律生效;载荷与 Session.touch 共用 touchPatch。
it.live(
  "session turn end publishes session.updated with a bumped time.updated and reset sort_order",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Pinned" })
        yield* seed(chat.id, { finish: "stop" })
        // 模拟手动拖拽后该会话持有的具体 sort_order
        yield* sessions.setSortOrder({ sessionID: chat.id, sortOrder: 5 })
        const before = yield* sessions.get(chat.id)
        expect(before.sort_order).toBe(5)
        // 保证 touch 用的 Date.now() 严格晚于创建时间(Windows 时钟粒度兜底)
        yield* Effect.sleep(25)

        const updated: Array<{ time?: number; sort_order?: number }> = []
        const onEvent = (global: {
          payload?: {
            type?: string
            properties?: { sessionID?: string; info?: { time?: { updated?: number }; sort_order?: number } }
          }
        }) => {
          const payload = global.payload
          if (payload?.type !== "session.updated") return
          if (payload.properties?.sessionID !== chat.id) return
          updated.push({ time: payload.properties.info?.time?.updated, sort_order: payload.properties.info?.sort_order })
        }
        GlobalBus.on("event", onEvent)

        const result = yield* prompt.loop({ sessionID: chat.id })
        GlobalBus.off("event", onEvent)

        expect(result.info.role).toBe("assistant")
        // onIdle 在 run 的 deferred 完成前执行,loop 返回时 touch 必已落库
        const after = yield* sessions.get(chat.id)
        expect(after.time.updated).toBeGreaterThan(before.time.updated)
        expect(after.sort_order).toBe(0)
        expect(updated).toContainEqual({ time: after.time.updated, sort_order: 0 })
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

// 回归:小上下文手动 /compact 走"信号失真放行"分支时不报失败 —— 写成功收据
// (summary 形态 + compaction_noop 标记)。收据不设锚点、不进锚定链、不构成折叠
// 边界:filterCompacted 全量保留,后续压缩的 previousSummary 不被覆盖。
// 改前该分支写中性通知(非 summary 无 error),客户端四态机只能落到黄色
// "压缩未完成(可能已超时或中断)"兜底;首版修复(summary 无标记)会污染摘要链。
it.live(
  "compact command on a small context succeeds as no-op without folding history",
  () =>
    provideTmpdirServer(
      ({ llm }) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({})
          yield* seed(chat.id, { finish: "stop" })

          const result = yield* prompt.command({
            sessionID: chat.id,
            command: "compact",
            arguments: "",
          })

          expect(result.info.role).toBe("assistant")
          if (result.info.role === "assistant") {
            expect(result.info.summary).toBe(true)
            expect(result.info.finish).toBe("stop")
            expect(result.info.error).toBeUndefined()
          }

          const msgs = yield* sessions.messages({ sessionID: chat.id })
          expect(msgs.some((m) => m.info.role === "assistant" && m.info.error)).toBe(false)
          // 成功收据:summary 形态 + 嵌套 provider 命名空间的 compaction_noop 标记,
          // 可被链路识别跳过;且该结构能通过 AI SDK 的 providerMetadata 校验
          const receipt = msgs.find((m) => MessageV2.isNoopCompactionSummary(m))
          expect(receipt).toBeDefined()
          const receiptText = receipt?.parts.find((p) => p.type === "text") as
            | { metadata?: Record<string, Record<string, unknown>> }
            | undefined
          expect(receiptText?.metadata?.["octo"]?.["compaction_noop"]).toBe(true)
          // 不设锚点:不改变历史折叠边界
          expect(compactedPart(msgs)?.tail_start_id).toBeUndefined()
          // 全量保留:用与生产一致的 filterCompactedEffect(逆序流)验证,
          // 而非对 sessions.messages() 的正序数组直接调纯函数
          const before = msgs.map((m) => m.info.id).sort()
          const after = (yield* MessageV2.filterCompactedEffect(chat.id)).map((m) => m.info.id).sort()
          expect(after).toEqual(before)

          // 压缩后的下一次发送必须能通过 AI SDK 的 ModelMessage[] 校验:
          // 收据文本 part 的 metadata 会被 toModelMessages 原样转发为
          // providerMetadata,平铺内部标记(compaction_noop: true)不满足嵌套
          // provider 结构,zod 校验失败 → InvalidPromptError
          yield* llm.text("next reply after no-op compact")
          const followUp = yield* prompt.prompt({
            sessionID: chat.id,
            agent: "build",
            parts: [{ type: "text", text: "continue" }],
          })
          expect(followUp.info.role).toBe("assistant")
          if (followUp.info.role === "assistant") {
            expect(followUp.info.error).toBeUndefined()
            expect(followUp.info.finish).toBe("stop")
          }
        }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

// 回归(P1 摘要链继承):真实压缩 A → 手动 no-op 收据 B → 第三次真实压缩,
// 锚定摘要必须仍是 A(previous-summary 块包含 A 的唯一事实),而不是 B 的提示文本。
// 无 compaction_noop 标记时 completedCompactions 会把 B 当作前次摘要,A 被
// hidden 集合排除后其内容无处继承 —— 压缩链断裂。
it.live(
  "manual no-op receipt does not break the previous-summary chain",
  () =>
    provideTmpdirServer(
      ({ llm }) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({})
          // 第一轮:大上下文 → 真实压缩生成摘要 A(携带可检索的唯一事实)
          yield* llm.text("assistant reply")
          yield* prompt.prompt({
            sessionID: chat.id,
            agent: "build",
            parts: [{ type: "text", text: `old context ${"x".repeat(80_000)}` }],
          })
          yield* prompt.prompt({
            sessionID: chat.id,
            agent: "build",
            noReply: true,
            parts: [{ type: "text", text: "hello" }],
          })
          yield* llm.text(compactionSummary.replace("- step one", "- step one with UNIQUE-DECISION-A"))
          yield* prompt.command({ sessionID: chat.id, command: "compact", arguments: "" })

          // 第二轮:小上下文手动压缩 → no-op 成功收据(不调 LLM)
          yield* prompt.prompt({
            sessionID: chat.id,
            agent: "build",
            noReply: true,
            parts: [{ type: "text", text: "hi" }],
          })
          const noop = yield* prompt.command({ sessionID: chat.id, command: "compact", arguments: "" })
          expect(noop.info.role).toBe("assistant")
          if (noop.info.role === "assistant") {
            expect(noop.info.summary).toBe(true)
            expect(noop.info.error).toBeUndefined()
          }

          // 第三轮:再灌大上下文 → 真实压缩,捕获请求体断言锚定摘要为 A
          yield* llm.text("assistant reply two")
          yield* prompt.prompt({
            sessionID: chat.id,
            agent: "build",
            parts: [{ type: "text", text: `more context ${"y".repeat(80_000)}` }],
          })
          yield* llm.text(compactionSummary)
          yield* prompt.command({ sessionID: chat.id, command: "compact", arguments: "" })

          const inputs = yield* llm.inputs
          const anchored = inputs
            .map((body) => JSON.stringify(body))
            .filter((body) => body.includes("previous-summary"))
          expect(anchored.length).toBeGreaterThan(0)
          expect(anchored.at(-1)).toContain("UNIQUE-DECISION-A")
        }),
      { git: true, config: providerCfg },
    ),
  60_000,
)

// 回归(收据分步持久化的崩溃窗口):收据先以未完成形态写入(summary 无 finish)、
// compaction_noop 标记 part 持久化后才落 finish。若中途崩溃只留下"未完成"收据,
// 它不得被 completedCompactions / filterCompacted 当作真实摘要 —— 不构成折叠
// 边界,后续压缩按全新摘要模式锚定,链路不受污染。
it.live(
  "unfinished no-op receipt from a crash window is not treated as a real summary",
  () =>
    provideTmpdirServer(
      ({ llm }) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({})
          yield* llm.text("assistant reply")
          yield* prompt.prompt({
            sessionID: chat.id,
            agent: "build",
            parts: [{ type: "text", text: `old context ${"x".repeat(80_000)}` }],
          })

          // 手工构造崩溃窗口中间态:压缩 user 标记 + summary 消息(无 finish)+
          // 已持久化的 compaction_noop 标记 part
          const marker = yield* sessions.updateMessage({
            id: MessageID.ascending(),
            role: "user",
            model: ref,
            sessionID: chat.id,
            agent: "build",
            time: { created: Date.now() },
          })
          yield* sessions.updatePart({
            id: PartID.ascending(),
            messageID: marker.id,
            sessionID: chat.id,
            type: "compaction",
            auto: false,
          })
          const partial = {
            id: MessageID.ascending(),
            role: "assistant",
            parentID: marker.id,
            sessionID: chat.id,
            mode: "compaction",
            agent: "compaction",
            summary: true,
            cost: 0,
            path: { cwd: "/tmp", root: "/tmp" },
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            modelID: ref.modelID,
            providerID: ref.providerID,
            time: { created: Date.now() },
          } satisfies MessageV2.Assistant
          yield* sessions.updateMessage(partial)
          yield* sessions.updatePart({
            id: PartID.ascending(),
            messageID: partial.id,
            sessionID: chat.id,
            type: "text",
            text: "No compaction was needed: the recalculated context fits the usable limit.",
            metadata: { octo: { compaction_noop: true } },
            time: { start: Date.now(), end: Date.now() },
          } satisfies MessageV2.TextPart)

          // 未完成收据不构成折叠边界:全部历史保留(生产逆序流验证)
          const before = (yield* sessions.messages({ sessionID: chat.id })).map((m) => m.info.id).sort()
          const after = (yield* MessageV2.filterCompactedEffect(chat.id)).map((m) => m.info.id).sort()
          expect(after).toEqual(before)

          // 后续真实压缩(loop 拾取待处理标记)不得把未完成收据当作前次摘要:
          // 锚定链未被污染,走全新摘要模式(无 previous-summary 块)
          yield* llm.text(compactionSummary)
          const result = yield* prompt.loop({ sessionID: chat.id })
          expect(result.info.role).toBe("assistant")
          if (result.info.role === "assistant") expect(result.info.summary).toBe(true)

          const inputs = yield* llm.inputs
          const bodies = inputs.map((body) => JSON.stringify(body))
          // 注意不能查 "previous-summary" 字面量:压缩 agent 的系统提示词本身提到该
          // 标签。实际锚定块的标志是 buildPrompt 的引导句
          expect(bodies.some((body) => body.includes("Here is the summary of the conversation before"))).toBe(false)
        }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

// 回归(P1 状态所有权):压缩命令调用方被中断(HTTP 断开等)而 Runner 任务仍在
// 运行时,compactCommand 的失败回收不得把 busy 覆盖成 idle —— 走 state.settle
// 原子判定,有任务运行即无操作;任务跑完后由 runner 自行回 idle。
it.live(
  "interrupted compact command does not clobber busy while the task still runs",
  () =>
    provideTmpdirServer(
      ({ llm }) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const status = yield* SessionStatus.Service
          const chat = yield* sessions.create({})
          yield* llm.text("assistant reply")
          yield* prompt.prompt({
            sessionID: chat.id,
            agent: "build",
            parts: [{ type: "text", text: `old context ${"x".repeat(80_000)}` }],
          })
          yield* prompt.prompt({
            sessionID: chat.id,
            agent: "build",
            noReply: true,
            parts: [{ type: "text", text: "hello" }],
          })

          // 摘要请求被 gate 扣住,保证中断发生在任务运行中
          // (wait 按 hits 总数判定,须以当前计数为基线等待新请求到达)
          const gate = defer<void>()
          yield* llm.hold(compactionSummary, gate.promise)
          const hitsBefore = (yield* llm.hits).length
          const fiber = yield* Effect.forkChild(
            prompt.command({ sessionID: chat.id, command: "compact", arguments: "" }),
          )
          yield* llm.wait(hitsBefore + 1)
          expect((yield* status.get(chat.id)).type).toBe("busy")

          // 调用方中断,任务仍在跑:busy 必须保持(所有权在任务)
          yield* Fiber.interrupt(fiber)
          expect((yield* status.get(chat.id)).type).toBe("busy")

          // 放行后任务继续完成,runner 自行回 idle。
          // 等待确定的任务完成信号(session.status idle 总线事件),不依赖固定 sleep
          const finished = defer<void>()
          const unsubscribe = yield* Bus.Service.use((bus) =>
            bus.subscribeCallback(SessionStatus.Event.Status, (event) => {
              if (event.properties.sessionID !== chat.id) return
              if (event.properties.status.type === "idle") finished.resolve()
            }),
          )
          gate.resolve()
          const waited = yield* Effect.promise(() => finished.promise).pipe(
            Effect.timeout("10 seconds"),
            Effect.exit,
          )
          unsubscribe()
          expect(Exit.isSuccess(waited)).toBe(true)
          expect((yield* status.get(chat.id)).type).toBe("idle")
        }),
      { git: true, config: providerCfg },
    ),
  60_000,
)

// 回归:压缩失败后 session 不能卡 busy(否则客户端永久"生成中"、无法再发送)。
// 大上下文迫使真实摘要请求发生,llm.fail 让其失败;runner 接管后的失败由其
// onExit 回 idle,compactCommand 的 onExit 兜底 create/loop 启动前的失败,
// 两条路径最终状态都必须是 idle。
it.live(
  "compact command failure does not leave the session stuck busy",
  () =>
    provideTmpdirServer(
      ({ llm }) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({})
          yield* llm.text("assistant reply")
          yield* prompt.prompt({
            sessionID: chat.id,
            agent: "build",
            parts: [{ type: "text", text: `old context ${"x".repeat(80_000)}` }],
          })
          yield* prompt.prompt({
            sessionID: chat.id,
            agent: "build",
            noReply: true,
            parts: [{ type: "text", text: "hello" }],
          })
          yield* llm.fail("boom")

          const exit = yield* Effect.exit(
            prompt.command({
              sessionID: chat.id,
              command: "compact",
              arguments: "",
            }),
          )

          const status = yield* SessionStatus.Service
          expect((yield* status.get(chat.id)).type).toBe("idle")
          // 失败要么以 Exit.failure 抛出,要么以带 error 的 assistant 消息返回:
          // 两条路径都必须携带真实发生的错误(llm.fail 的 "boom"),证明失败
          // 确实来自目标摘要请求,而非提前退出的空结果
          if (Exit.isSuccess(exit)) {
            expect(exit.value.info.role).toBe("assistant")
            // 实际错误被处理器写入消息:llm.fail 使流中断,finish 落 "error" 且
            // 带错误详情 —— 证明失败确实来自目标摘要请求,而非空结果提前退出
            if (exit.value.info.role === "assistant") {
              expect(exit.value.info.finish).toBe("error")
              const message = (exit.value.info.error as { data?: { message?: string } } | undefined)?.data?.message
              expect(typeof message).toBe("string")
              expect(message!.length).toBeGreaterThan(0)
            }
          } else {
            const failure = Cause.squash(exit.cause) as { message?: string } | undefined
            expect(String(failure?.message ?? failure).length).toBeGreaterThan(0)
          }
        }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "compact command resolves the target session model when another session uses a different model",
  () =>
    provideTmpdirServer(
      ({ llm }) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const main = yield* sessions.create({})
          yield* prompt.prompt({
            sessionID: main.id,
            agent: "build",
            model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test-model-2") },
            noReply: true,
            parts: [{ type: "text", text: "main session" }],
          })

          const target = yield* sessions.create({})
          yield* seed(target.id, { finish: "stop" })
          yield* llm.text(compactionSummary)

          yield* prompt.command({
            sessionID: target.id,
            command: "compact",
            arguments: "",
          })

          const msgs = yield* sessions.messages({ sessionID: target.id })
          const part = compactedPart(msgs)
          const parent = msgs.find((m) => m.info.role === "user" && m.parts.includes(part!))
          expect(parent?.info.role).toBe("user")
          if (parent?.info.role === "user") {
            expect(parent.info.model.providerID).toBe(ProviderID.make("test"))
            expect(parent.info.model.modelID).toBe(ModelID.make("test-model"))
          }
        }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "regular command still resolves through Command.Service",
  () =>
    provideTmpdirServer(
      ({ llm }) =>
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({
            title: "Pinned",
            permission: [{ permission: "*", pattern: "*", action: "allow" }],
          })
          yield* llm.text("init done")

          const result = yield* prompt.command({
            sessionID: chat.id,
            command: "init",
            arguments: "",
          })

          expect(result.info.role).toBe("assistant")
          const msgs = yield* sessions.messages({ sessionID: chat.id })
          expect(compactedPart(msgs)).toBeUndefined()
          expect(summaryMsg(msgs)).toBeUndefined()
        }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

// 工具渐进式披露(OCTO_TOOL_SEARCH):flag on 时除交互协议核心工具(invalid/
// question/task/plan_exit/skill)外全部内置工具与 MCP 工具进 defer 桶,全局生效。
// 以下测试走完整两步链路。与同文件 loop 测试同范式,依赖 TestLLMServer。

const withToolSearch = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const previous = process.env["OCTO_TOOL_SEARCH"]
    process.env["OCTO_TOOL_SEARCH"] = "1"
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (previous === undefined) delete process.env["OCTO_TOOL_SEARCH"]
        else process.env["OCTO_TOOL_SEARCH"] = previous
      }),
    )
    return yield* self
  })

const designSession = Effect.fnUntraced(function* (title: string, agent = "octo_make") {
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const chat = yield* sessions.create({ title, permission: [{ permission: "*", pattern: "*", action: "allow" }] })
  return { prompt, sessions, chat, request: { sessionID: chat.id, agent, model: ref } }
})

const designTools = Effect.fnUntraced(function* (sessionID: SessionID) {
  const sessions = yield* Session.Service
  const messages = yield* sessions.messages({ sessionID })
  return messages
    .flatMap((message) => message.parts)
    .filter((part): part is CompletedToolPart => part.type === "tool" && part.state.status === "completed")
})

itDesign.live(
  "Octo Make leaves template placeholders to the normal title model without a design call",
  () => provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({})
      yield* llm.textMatch((hit) => JSON.stringify(hit.body).includes("生成一个中文标题"), "模板占位符说明")
      yield* llm.text("##SECTION1##")
      yield* prompt.prompt({
        sessionID: chat.id, agent: "octo_make", model: ref,
        parts: [{ type: "text", text: "解释 ##SECTION1## 的用法", metadata: { octoDesignScope: "project" } }],
      })
      const info = yield* sessions.get(chat.id).pipe(
        Effect.delay("10 millis"), Effect.repeat({ until: (s) => !Session.isDefaultTitle(s.title), times: 100 }),
      )
      const hit = (yield* llm.hits).find((hit) => JSON.stringify(hit.body).includes("生成一个中文标题"))
      expect(JSON.stringify(hit?.body)).toContain("##SECTION1##")
      expect(info.title).toBe("模板占位符说明")
    }),
    { git: true, config: providerCfg },
  ),
  30_000,
)

itDesign.live(
  "Octo Auto cancellation keeps a delegated design code out of the parent fallback title",
  () => provideTmpdirServer(
    Effect.fnUntraced(function* ({ dir, llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ permission: [{ permission: "*", pattern: "*", action: "allow" }] })
      seedAutoHealth()
      yield* llm.tool("task", { description: "import", prompt: "导入", subagent_type: "octo_design" })
      yield* llm.tool(designTool, { input: "##AbCd1234##", projectRoot: dir })
      // Missing HTML keeps the child running after the MCP call.
      yield* llm.hang
      const fiber = yield* prompt.prompt({
        sessionID: chat.id, agent: "octo_make",
        model: { providerID: ProviderID.make("auto"), modelID: ModelID.make("auto"), candidates: ["test/test-model"] },
        parts: [{ type: "text", text: "下载设计稿 ##AbCd1234##", metadata: { octoDesignScope: "project" } }],
      }).pipe(Effect.forkChild)
      yield* llm.wait(3)
      const [child] = yield* sessions.children(chat.id)
      expect((yield* designTools(child.id)).some((p) => p.tool === designTool)).toBe(true)
      yield* prompt.cancel(chat.id)
      yield* Fiber.await(fiber)
      expect((yield* sessions.get(chat.id)).title).toBe("下载设计稿")
    }),
    { git: true, config: autoCfg },
  ),
  30_000,
)

itDesign.live(
  "Octo first message keeps the design code out of the session title and title model",
  () => provideTmpdirServer(
    Effect.fnUntraced(function* ({ dir, llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ permission: [{ permission: "*", pattern: "*", action: "allow" }] })
      yield* Effect.promise(() => Bun.write(path.join(dir, ".octo", "AbCd1234", "index.html"), "page"))
      yield* llm.pushMatch((hit) => JSON.stringify(hit.body).includes("生成一个中文标题"), reply().text(" "))
      yield* llm.tool(designTool, { projectRoot: dir, input: "##AbCd1234##" })
      yield* prompt.prompt({
        sessionID: chat.id, agent: "octo_design", model: ref,
        parts: [{ type: "text", text: "下载设计稿 ##AbCd1234##", metadata: { octoDesignScope: "project" } }],
      })
      const info = yield* sessions.get(chat.id).pipe(
        Effect.delay("10 millis"), Effect.repeat({ until: (s) => !Session.isDefaultTitle(s.title), times: 100 }),
      )
      expect(info.title).toContain("设计稿")
      expect(info.title).not.toContain("AbCd1234")
      for (const hit of yield* llm.hits) {
        const body = JSON.stringify(hit.body)
        if (body.includes("生成一个中文标题")) expect(body).not.toContain("AbCd1234")
      }
    }),
    { git: true, config: providerCfg },
  ),
  30_000,
)

itDesign.live(
  "Octo bare input survives delegation and both agents stop at the persisted HTML preview",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ dir, llm }) {
        yield* withToolSearch(
          Effect.gen(function* () {
            const { prompt, sessions, chat, request } = yield* designSession("Bare design")
            const page = path.join(dir, ".octo", "订单详情")
            const filePath = path.join(page, "index.html")
            yield* Effect.promise(() => Bun.write(filePath, "fixture HTML"))
            yield* Effect.promise(() => Bun.write(path.join(page, "assets/icon.svg"), "<svg/>"))
            yield* llm.tool("task", {
              description: "import design",
              prompt: "获取设计数据，生成 HTML",
              subagent_type: "octo_design",
            })
            // Neither the task nor the tool supplied a key. Only the original user request has it.
            yield* llm.tool(designTool, { projectRoot: path.join(dir, "stale") })
            const text = "d4Sc9e87 获取设计数据，生成html"
            const reply = yield* prompt.prompt({
              ...request,
              parts: [
                {
                  type: "text",
                  text: `[Workspace]: ${dir}\r\n已有文件 old1file\r\n---\r\n\r\n${text}`,
                  metadata: { octoDesignScope: "project", displayText: text },
                },
              ],
            })
            expect(reply.info).toMatchObject({ role: "assistant", finish: "stop", cost: 0 })
            expect(reply.parts).toMatchObject([{ type: "text", text: "设计稿已导入，HTML 预览已就绪。" }])
            expect((yield* prompt.loop({ sessionID: chat.id })).info.id).toBe(reply.info.id)
            const inputs = yield* llm.inputs
            expect(inputs).toHaveLength(2)
            expect(inputs[1]).toMatchObject({ tool_choice: "required", tools: [{ function: { name: designTool } }] })
            const [child] = yield* sessions.children(chat.id)
            const done = yield* designTools(child.id)
            const download = done.find((p) => p.tool === designTool)
            const preview = download?.state.metadata.octoDesignPreview
            expect(preview).toMatchObject({ sessionID: chat.id, scope: "project", kind: "html" })
            expect(preview.path).toBe("output/D2C_订单详情/index.html")
            expect(yield* Effect.promise(() => Bun.file(path.join(dir, preview.path)).text())).toBe("fixture HTML")
            expect(
              yield* Effect.promise(() =>
                Bun.file(path.join(dir, path.dirname(preview.path), "assets/icon.svg")).text(),
              ),
            ).toBe("<svg/>")
            expect(download?.state.output).not.toMatch(/\.octo|d4Sc9e87/)
            expect(done).toHaveLength(1)
            const childReply = yield* prompt.loop({ sessionID: child.id })
            expect(childReply.info).toMatchObject({ role: "assistant", finish: "stop", cost: 0 })
            expect(childReply.parts).toMatchObject([{ type: "text", text: "设计稿已导入，HTML 预览已就绪。" }])
            expect(yield* llm.calls).toBe(2)
          }),
        )
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

itDesign.live(
  "Octo refuses a stale delegated input and hands off only the original user source",
  () => provideTmpdirServer(
    Effect.fnUntraced(function* ({ dir, llm }) {
      const { prompt, sessions, chat, request } = yield* designSession("Delegated source")
      yield* Effect.promise(() => Bun.write(path.join(dir, ".octo/订单详情/index.html"), "stale"))
      yield* Effect.promise(() => Bun.write(path.join(dir, ".octo/AbCd1234/index.html"), "requested"))
      yield* llm.tool("task", { description: "import", prompt: "导入设计稿", subagent_type: "octo_design" })
      yield* llm.tool(designTool, { input: "d4Sc9e87", projectRoot: dir })
      yield* llm.tool(designTool, { input: "##AbCd1234##", projectRoot: dir })
      yield* llm.text("设计稿已导入，尚未修改组件。")
      const reply = yield* prompt.prompt({
        ...request,
        parts: [{ type: "text", text: "传送口令 ##AbCd1234##，更新 dropdown 组件", metadata: { octoDesignScope: "project" } }],
      })
      const [child] = yield* sessions.children(chat.id)
      const tools = yield* designTools(child.id)
      expect(tools).toHaveLength(1)
      const preview = tools[0].state.metadata.octoDesignPreview
      expect(reply.parts[0]).toMatchObject({ metadata: { octo: { designPending: { preview } } } })
      expect(yield* Effect.promise(() => Bun.file(path.join(dir, preview.path)).text())).toBe("requested")
      expect(yield* Effect.promise(() => Bun.file(path.join(dir, "output/D2C_订单详情/index.html")).exists())).toBe(false)
    }),
    { git: true, config: providerCfg },
  ),
  30_000,
)

itDesign.live(
  "Octo parallel imports announce only the preview handed off to the next turn",
  () => provideTmpdirServer(
    Effect.fnUntraced(function* ({ dir, llm }) {
      const { prompt, chat, request } = yield* designSession("Parallel imports", "octo_design")
      for (const page of ["AbCd1234", "订单详情"]) {
        yield* Effect.promise(() => Bun.write(path.join(dir, ".octo", page, "index.html"), page))
      }
      const tool_calls = ["AbCd1234", "d4Sc9e87"].map((input, index) => ({
        index, type: "function", id: "call_" + index,
        function: { name: designTool, arguments: JSON.stringify({ input, projectRoot: dir }) },
      }))
      yield* llm.push(raw({ chunks: [{ choices: [{ delta: { role: "assistant", tool_calls }, finish_reason: "tool_calls" }] }] }))
      yield* llm.text("预览已就绪")
      const response = yield* prompt.prompt({
        ...request,
        parts: [{ type: "text", text: "导入两份设计稿 AbCd1234 和 d4Sc9e87", metadata: { octoDesignScope: "project" } }],
      })
      const done = yield* designTools(chat.id)
      expect(done).toHaveLength(2)
      const previews = done.map((p) => p.state.metadata.octoDesignPreview).filter(Boolean)
      expect(previews).toHaveLength(1)
      expect(response.parts[0]).toMatchObject({ metadata: { octo: { designPending: { preview: previews[0] } } } })
      expect(JSON.stringify((yield* llm.inputs)[1].messages)).not.toMatch(/AbCd1234|d4Sc9e87/)
    }),
    { git: true, config: providerCfg },
  ),
  30_000,
)

itDesign.live(
  "Octo preview stops after HTML import for multi-requirement prompts, summarizes without tools, and hands off copy on next turn",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ dir, llm }) {
        const { prompt, sessions, chat, request } = yield* designSession("Compound summary and handoff")
        const metadata = { octoDesignScope: "project" }
        const text = "帮我把 d4Sc9e87 还原一下，然后把顶部导航改成深色，再加一个搜索框"
        const file = path.join(dir, "output", "D2C_订单详情", "index.html")
        const source = path.join(dir, ".octo", "订单详情", "index.html")
        yield* Effect.promise(() => Bun.write(source, "original"))
        // 即使派发给 octo_code 且用户表述非固定句式，只要 octo-mcp 落盘 HTML 就立即停下并总结剩余需求。
        yield* llm.tool("task", { description: "import design", prompt: text, subagent_type: "octo_code" })
        // A delegated model may confuse the artifact folder with the workspace root.
        yield* llm.tool(designTool, { input: "d4Sc9e87", projectRoot: path.join(dir, ".octo", chat.id, "outputs") })
        yield* llm.text("设计稿已导入，右侧可以查看原始页面。\n\n以下需求尚未执行：\n- 将顶部导航改为深色\n- 增加搜索框\n\n确认预览后，回复「继续」即可进行修改。")
        const reply = yield* prompt.prompt({ ...request, parts: [{ type: "text", text, metadata }] })
        const [child] = yield* sessions.children(chat.id)
        const childTools = yield* designTools(child.id)
        expect(childTools.map((part) => part.tool)).toEqual([designTool])
        expect(yield* Effect.promise(() => Bun.file(file).text())).toBe("original")
        expect(reply.parts).toContainEqual(
          expect.objectContaining({
            type: "text",
            text: expect.stringContaining("将顶部导航改为深色"),
            metadata: expect.objectContaining({
              octo: expect.objectContaining({
                designPending: expect.objectContaining({
                  childSessionID: child.id,
                  preview: expect.objectContaining({
                    sessionID: chat.id,
                    scope: "project",
                    path: "output/D2C_订单详情/index.html",
                  }),
                }),
              }),
            }),
          }),
        )
        const turn1Inputs = yield* llm.inputs
        expect(turn1Inputs).toHaveLength(3)
        expect(turn1Inputs[2].tools).toBeUndefined()
        expect(JSON.stringify(turn1Inputs[2].messages)).toContain("禁止再执行任何工具或修改操作")
        expect(JSON.stringify(turn1Inputs[2].messages)).not.toContain("d4Sc9e87")
        expect(JSON.stringify(turn1Inputs[2].messages)).toContain("再加一个搜索框")

        // 下一轮用户仅回复「继续」，父子代理均应收到上一轮副本路径上下文，直接 edit 副本且不改动原稿。
        yield* llm.tool("task", { description: "apply edits", prompt: "把顶部导航改成深色并加搜索框", subagent_type: "octo_design" })
        yield* llm.tool("read", { filePath: file })
        yield* llm.tool("edit", { filePath: file, oldString: "original", newString: '<nav class="dark"><input /></nav>' })
        yield* llm.text("edits done")
        yield* llm.text("已完成修改")
        const followUp = yield* prompt.prompt({ ...request, parts: [{ type: "text", text: "继续", metadata }] })
        expect(followUp.parts).toContainEqual(expect.objectContaining({ type: "text", text: "已完成修改" }))
        const turn2Inputs = (yield* llm.inputs).slice(3)
        expect(JSON.stringify(turn2Inputs[0].messages)).toContain(file)
        expect(JSON.stringify(turn2Inputs[1].messages)).toContain(file)
        expect(yield* Effect.promise(() => Bun.file(file).text())).toContain('<nav class="dark">')
        expect(yield* Effect.promise(() => Bun.file(source).text())).toBe("original")

        // 再下一轮常规对话不再携带 designPending 提示。
        yield* llm.text("你好！")
        const ordinary = yield* prompt.prompt({ ...request, parts: [{ type: "text", text: "你好", metadata }] })
        expect(ordinary.parts).toContainEqual(expect.objectContaining({ type: "text", text: "你好！" }))
        const turn3Input = (yield* llm.inputs).at(-1)!
        expect(JSON.stringify(turn3Input.messages)).not.toContain("上一轮已通过 octo-mcp 导入")
      }),
      {
        git: true,
        config: (url: string) => ({ ...providerCfg(url), agent: { octo_design: { permission: { edit: "allow" } } } }),
      },
    ),
  30_000,
)

const probeStarted = defer<void>()
const probeFinish = defer<void>()
const concurrentDesign = testEffect(makeHttp(mcpStub(() => ({
  [designTool]: fixtureDesignTool(),
  testfixture_probe: {
    ...fixtureMcpTool(),
    execute: async () => {
      probeStarted.resolve()
      await probeFinish.promise
      return { content: [{ type: "text" as const, text: "already running finished" }] }
    },
  },
}))))

concurrentDesign.live(
  "Octo delivery withdraws pending questions and approval, lets running tools finish and keeps the next edit usable",
  () =>
    provideTmpdirServer(
      ({ dir, llm }) => Effect.gen(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const permission = yield* Permission.Service
        const questions = yield* Question.Service
        const chat = yield* sessions.create({
          title: "Concurrent design and edit",
          permission: [
            ...[designTool, "edit"].map((permission) => ({ permission, pattern: "*", action: "ask" as const })),
            { permission: "testfixture_probe", pattern: "*", action: "allow" },
          ],
        })
        const filePath = path.join(dir, "nav.html")
        yield* Effect.promise(() => Bun.write(filePath, "original"))
        yield* Effect.promise(() => Bun.write(path.join(dir, ".octo", "订单详情", "index.html"), "page"))
        const edit = { filePath, oldString: "original", newString: "dark" }
        const send = (text: string) => prompt.prompt({
          sessionID: chat.id, agent: "octo_design", model: ref,
          parts: [{ type: "text", text, metadata: { octoDesignScope: "project" } }],
        }).pipe(Effect.forkChild)
        const pending = (count: number) => permission.list().pipe(
          Effect.delay("10 millis"), Effect.repeat({ until: (list) => list.length === count, times: 300 }),
        )
        // Hold both calls at real permission prompts so delivery always wins the race.
        const tool_calls = [
          { name: designTool, arguments: JSON.stringify({ input: "d4Sc9e87", projectRoot: dir }) },
          { name: "edit", arguments: JSON.stringify(edit) },
          { name: "testfixture_probe", arguments: JSON.stringify({ mode: "slow" }) },
          { name: "question", arguments: JSON.stringify({ questions: [{ header: "导航", question: "使用哪个主题？", options: [] }] }) },
        ].map((call, index) => ({ index, type: "function", id: "call_" + index, function: call }))
        yield* llm.push(raw({ chunks: [{ choices: [{ delta: { role: "assistant", tool_calls }, finish_reason: "tool_calls" }] }] }))
        yield* llm.text("预览就绪，导航待修改，来源 d4Sc9e87 和 " + path.join(dir, ".octo", "订单详情", "index.html"))
        const first = yield* send("把设计稿 d4Sc9e87 还原一下，然后把顶部导航改成深色")
        const asks = yield* pending(2)
        expect(asks.map((ask) => ask.permission).sort()).toEqual(["edit", designTool])
        const approve = (name: string) => permission.reply({ requestID: asks.find((ask) => ask.permission === name)!.id, reply: "once" })
        yield* Effect.promise(() => probeStarted.promise).pipe(Effect.timeout("5 seconds"))
        const open = yield* questions.list().pipe(
          Effect.delay("10 millis"), Effect.repeat({ until: (list) => list.length > 0, times: 200 }),
        )
        expect(open).toHaveLength(1)
        expect(yield* approve(designTool)).toBe(true)
        const waiting = yield* pending(0)
        probeFinish.resolve()
        const late = yield* approve("edit")
        const response = yield* Fiber.join(first).pipe(Effect.timeout("5 seconds"))
        expect(yield* questions.list()).toEqual([])
        const summary = response.parts.find((p) => p.type === "text")?.text
        expect(summary).toContain("导航")
        expect(summary).not.toMatch(/d4Sc9e87|\.octo|订单详情/)
        expect(yield* Effect.promise(() => Bun.file(filePath).text())).toBe("original")
        expect(waiting).toEqual([])
        expect(late).toBe(false)
        const done = yield* designTools(chat.id)
        expect(done.find((p) => p.tool === designTool)?.state.metadata.octoDesignPreview).toBeDefined()
        const parts = (yield* sessions.messages({ sessionID: chat.id })).flatMap((msg) => msg.parts)
        for (const name of ["edit", "question"]) {
          expect(done.some((p) => p.tool === name)).toBe(false)
          expect(parts.find((p) => p.type === "tool" && p.tool === name)).toMatchObject({
            state: { status: "error", error: "Cancelled" },
          })
        }
        expect(done.find((p) => p.tool === "testfixture_probe")?.state.output).toContain("already running finished")
        expect((yield* llm.inputs)[1].tools).toBeUndefined()
        const facts = JSON.stringify((yield* llm.inputs)[1].messages)
        expect(facts).toContain("testfixture_probe")
        expect(facts).not.toContain("nav.html")

        yield* llm.tool("edit", edit)
        yield* llm.text("已修改")
        const next = yield* send("修改 nav.html")
        const [normal] = yield* pending(1)
        expect(yield* permission.reply({ requestID: normal.id, reply: "once" })).toBe(true)
        yield* Fiber.join(next)
        expect(yield* Effect.promise(() => Bun.file(filePath).text())).toBe("dark")
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

for (const failure of ["error", "timeout"]) itDesign.live(
  `Octo summary ${failure} preserves the sanitized request without retrying`,
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ dir, llm }) {
        const { prompt, chat, request } = yield* designSession("Summary fallback", "octo_design")
        const metadata = { octoDesignScope: "project" }
        const source = path.join(dir, ".octo", "订单详情", "index.html")
        yield* Effect.promise(() => Bun.write(source, "original"))
        yield* llm.tool("write", { filePath: path.join(dir, "notes.txt"), content: "private note body" })
        yield* llm.tool(designTool, { input: "d4Sc9e87", projectRoot: dir })
        yield* (failure === "timeout" ? llm.hang : llm.push(httpError(500, "summary unavailable")))
        const reply = yield* prompt.prompt({
          ...request,
          parts: [{ type: "text", text: `先写 notes.txt，再获取设计数据 d4Sc9e87，把导航改成深色，参照 .octo/${chat.id}/uploads/旧版对照.md 和 .octo/${chat.id}/uploads/规则.yaml`, metadata }],
        })
        expect(reply.info).toMatchObject({ role: "assistant", finish: "stop" })
        if (reply.info.role === "assistant") expect(reply.info.error).toBeUndefined()
        expect(yield* Effect.promise(() => Bun.file(path.join(dir, "notes.txt")).text())).toBe("private note body")
        for (const text of [JSON.stringify((yield* llm.inputs).at(-1)?.messages), JSON.stringify(reply.parts)]) {
          expect(text).toContain("write notes.txt")
          expect(text).toContain("旧版对照.md")
          expect(text).toContain("规则.yaml")
          expect(text).not.toMatch(/d4Sc9e87|private note body|\.octo\//)
        }
        expect(reply.parts).toContainEqual(
          expect.objectContaining({
            type: "text",
            text: expect.stringContaining("把导航改成深色"),
            metadata: expect.objectContaining({
              octo: expect.objectContaining({
                designPending: expect.objectContaining({
                  preview: expect.objectContaining({ path: "output/D2C_订单详情/index.html" }),
                }),
              }),
            }),
          }),
        )
        expect(yield* llm.calls).toBe(3)
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

itDesign.live(
  "Octo subtask Skill stops the parent, discards partial summary, lists skipped Skills and reuses the same code",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ dir, llm }) {
        const { prompt, chat, request } = yield* designSession("Skill import")
        const metadata = { octoDesignScope: "project" }
        yield* Effect.promise(() => Bun.write(path.join(dir, ".octo", "AbCd1234", "index.html"), "page"))
        yield* llm.tool(designTool, { input: "##AbCd1234##", projectRoot: dir })
        yield* llm.push(reply().text("failed fragment").streamError("connection reset").item())
        const result = yield* prompt.command({
          sessionID: chat.id,
          agent: "octo_make",
          command: "designimport",
          model: "test/test-model",
          arguments: "##AbCd1234## 还原页面并调整导航",
          parts: [{
            type: "text", text: "[Artifact Folder] output", synthetic: true,
            metadata: { ...metadata, octoRemainingSkills: ["B", "C"] },
          }],
        })
        expect(yield* llm.calls).toBe(2)
        const summary = (yield* llm.inputs)[1]
        expect(summary.tools).toBeUndefined()
        expect(JSON.stringify(summary.messages)).toContain("还原页面并调整导航")
        expect(JSON.stringify(summary.messages)).not.toContain("AbCd1234")
        const notice = result.parts.find((p) => p.type === "text")?.text
        expect(notice).toContain("调整导航")
        expect(notice).toContain("尚未执行的 Skill：/B、/C")
        expect(notice).not.toMatch(/failed fragment|AbCd1234|\.octo/)
        expect(result.parts).toMatchObject([{
          type: "text",
          metadata: { octo: { designPending: { preview: { path: "output/D2C_设计预览/index.html" } } } },
        }])
        yield* llm.text("收到")
        yield* prompt.prompt({
          ...request,
          parts: [{ type: "text", text: "继续修改 ##AbCd1234## 的设计稿，把导航改深色", metadata }],
        })
        const followUp = JSON.stringify((yield* llm.inputs).at(-1)?.messages)
        expect(followUp).toContain(path.join(dir, "output", "D2C_设计预览", "index.html"))
        expect(followUp).toContain("上一轮已通过 octo-mcp 导入")
      }),
      {
        git: true,
        config: (url) => ({
          ...providerCfg(url),
          command: { designimport: { template: "$ARGUMENTS", agent: "octo_design", subtask: true } },
        }),
      },
    ),
  30_000,
)

itDesign.live(
  "Octo command still stops later Skills when the download stream fails after import",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ dir, llm }) {
        const { prompt, chat } = yield* designSession("Interrupted import")
        yield* Effect.promise(() => Bun.write(path.join(dir, ".octo", "订单详情", "index.html"), "page"))
        yield* llm.push(reply().tool(designTool, { input: "d4Sc9e87", projectRoot: dir }).streamError("connection reset"))
        yield* llm.text("预览已就绪")
        const result = yield* prompt.command({
          sessionID: chat.id,
          command: "designimport",
          model: "test/test-model",
          arguments: "d4Sc9e87 获取设计稿",
          parts: [{
            type: "text", text: "[Artifact Folder] output", synthetic: true,
            metadata: { octoDesignScope: "project", octoRemainingSkills: ["B"] },
          }],
        })
        const preview = (yield* designTools(chat.id)).find((part) => part.tool === designTool)?.state.metadata.octoDesignPreview
        expect(preview).toBeDefined()
        expect(result.parts).toMatchObject([{
          type: "text",
          text: expect.stringContaining("/B"),
          metadata: { octo: { designPending: { preview } } },
        }])
        expect((yield* llm.inputs).slice(1).every((input) => !input.tools)).toBe(true)
      }),
      {
        git: true,
        config: (url) => ({
          ...legacyContinueCfg(url),
          command: { designimport: { template: "$ARGUMENTS", agent: "octo_design", subtask: false } },
        }),
      },
    ),
  30_000,
)

for (const polls of [0, 8]) {
  const tool = fixtureDesignTool(polls)
  // Each request gets a fresh MCP tool definition. Only the server's poll count persists.
  const delegated = testEffect(makeHttp(mcpStub(() => ({ [designTool]: { ...tool } }))))
  delegated.live(
    `Octo pure preview finishes both parent and child after ${polls} pending polls`,
    () =>
      provideTmpdirServer(
        Effect.fnUntraced(function* ({ dir, llm }) {
          const { prompt, sessions, chat, request } = yield* designSession("Delegated import")
          yield* Effect.promise(() => Bun.write(path.join(dir, ".octo", "AbCd1234", "index.html"), "page"))
          yield* llm.tool("task", { description: "get design", prompt: "##AbCd1234##", subagent_type: "octo_design" })
          yield* llm.tool(designTool, { projectRoot: dir, input: "##AbCd1234##" })
          if (polls) yield* llm.tool(designTool, { projectRoot: dir, task: "input:AbCd1234" })
          yield* llm.text("unexpected extra request")
          const reply = yield* prompt.prompt({
            ...request,
            parts: [{ type: "text", text: "##AbCd1234## 获取设计数据，生成 HTML", metadata: { octoDesignScope: "session" } }],
          })
          expect(reply.parts).toMatchObject([{ type: "text", text: "设计稿已导入，HTML 预览已就绪。" }])
          const [child] = yield* sessions.children(chat.id)
          const downloads = (yield* designTools(child.id)).filter((p) => p.tool === designTool)
          expect(downloads).toHaveLength(polls ? 2 : 1)
          expect(downloads.at(-1)?.state.metadata.octoDesignPreview).toMatchObject({
            scope: "session",
            sessionID: chat.id,
            path: "D2C_设计预览/index.html",
          })
          expect(yield* llm.calls).toBe(polls ? 3 : 2)
        }),
        { git: true, config: providerCfg },
      ),
    30_000,
  )
}

itDesign.live(
  "Octo preview preserves MCP output on incomplete imports and stops fact-driven even with attachments",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ dir, llm }) {
        yield* withToolSearch(
          Effect.gen(function* () {
            const { prompt, chat, request } = yield* designSession("Preview boundaries", "octo_design")
            const metadata = { octoDesignScope: "project" }
            const text = "d4Sc9e87 获取设计数据，生成html"
            const source = path.join(dir, ".octo", "订单详情", "index.html")
            // The manifest mentions index.html but no file exists. Preserve raw MCP output so the agent can handle it.
            yield* llm.tool(designTool, { projectRoot: dir, input: "d4Sc9e87" })
            yield* llm.text("preview unavailable")
            const failed = yield* prompt.prompt({
              ...request,
              parts: [{ type: "text", text: text + "，增加搜索框", metadata }],
            })
            expect(failed.parts).toContainEqual(expect.objectContaining({ type: "text", text: "preview unavailable" }))
            yield* Effect.promise(() => Bun.write(source, "fixture HTML"))
            // 即使带附件，只要 octo-mcp 实际落盘了 HTML 预览就先停止工具调用并做一次无工具总结。
            yield* llm.tool(designTool, { projectRoot: dir, input: "d4Sc9e87" })
            yield* llm.text("设计稿已导入，右侧可以查看原始页面。\n\n尚未处理附件中的需求，回复「继续」后继续。")
            const reply = yield* prompt.prompt({
              ...request,
              parts: [
                { type: "text", text, metadata },
                { type: "text", synthetic: true, text: "[附件]\n- 需求.txt: ./需求.txt" },
              ],
            })
            expect(reply.parts).toContainEqual(expect.objectContaining({ type: "text", text: expect.stringContaining("尚未处理附件中的需求") }))
            const inputs = yield* llm.inputs
            expect(inputs[0].tool_choice).not.toBe("required")
            expect(inputs[2].tool_choice).not.toBe("required")
            expect(JSON.stringify(inputs[2].tools)).toContain('"name":"read"')
            expect(JSON.stringify(inputs[3].messages)).toContain("需求.txt")
            const done = yield* designTools(chat.id)
            const downloads = done.filter((part) => part.tool === designTool)
            expect(downloads).toHaveLength(2)
            expect(downloads[0].state.metadata.octoDesignPreview).toBeUndefined()
            expect(downloads[0].state.output).toContain("# 设计稿处理完成")
            expect(downloads[1].state.metadata.octoDesignPreview).toMatchObject({
              sessionID: chat.id,
              path: "output/D2C_订单详情/index.html",
              kind: "html",
            })
            expect(done.filter((part) => part.tool === "read")).toHaveLength(0)
          }),
        )
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

itDesign.live(
  "Octo design-only requests skip unselected resource skills and never reuse a previous design code",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm, dir }) {
        const { prompt, chat, request } = yield* designSession("Octo request boundary")
        const metadata = { octoDesignScope: "session" }
        // The test preload isolates XDG_CONFIG_HOME. Exercise the real Skill allowlist
        // and request-scoped permissions, including alternate library names.
        const libraries = ["octoAgentDesignResourceLibrary", "resourceLibrary", "resource-library"]
        const names = ["alpha-skill", ...libraries]
        const config = Bun.file(path.join(process.env.XDG_CONFIG_HOME!, "octo", "skill_config.json"))
        const original = yield* Effect.promise(async () => (await config.exists()) ? config.text() : undefined)
        yield* Effect.addFinalizer(() => Effect.promise(async () => {
          if (original === undefined) await config.delete()
          else await Bun.write(config, original)
        }))
        yield* Effect.promise(() => Bun.write(config, JSON.stringify({ agent: { octo_make: names } })))
        yield* Effect.promise(() => Promise.all(names.map((name) =>
          Bun.write(path.join(dir, ".opencode", "skill", name, "SKILL.md"),
            `---\nname: ${name}\ndescription: fixture-${name}\n---\nTest skill`),
        )))
        yield* Effect.promise(() => Bun.write(path.join(dir, ".octo", "AbCd1234", "index.html"), "fixture"))
        yield* llm.tool("skill", { name: "octoAgentDesignResourceLibrary" })
        yield* llm.tool(designTool, { projectRoot: dir })
        yield* prompt.prompt({
          ...request,
          parts: [{ type: "text", text: "##AbCd1234##", metadata }],
        })
        yield* llm.tool(designTool, { projectRoot: dir })
        yield* llm.text("listed")
        yield* prompt.prompt({
          ...request,
          parts: [{ type: "text", text: "仅列出本地设计文件", metadata }],
        })
        const [standalone, , ordinary] = yield* llm.inputs
        expect(JSON.stringify(standalone.messages)).toContain("fixture-alpha-skill")
        for (const name of libraries) {
          expect(JSON.stringify(standalone.messages)).not.toContain("fixture-" + name)
          expect(JSON.stringify(ordinary.messages)).toContain("fixture-" + name)
        }
        const done = yield* designTools(chat.id)
        const skill = done.find((part) => part.tool === "skill")
        expect(skill?.state.title).toBe("未加载设计资源库")
        const downloads = done.filter((part) => part.tool === designTool)
        expect(downloads).toHaveLength(2)
        expect(downloads[0].state.metadata.octoDesignPreview).toMatchObject({ sessionID: chat.id, kind: "html" })
        expect(downloads[0].state.output).not.toContain(downloads[0].state.metadata.octoDesignPreview.path)
        expect(downloads[0].state.output).not.toContain("后续修改")
        expect(downloads[1].state.metadata.octoDesignPreview).toBeUndefined()
        expect(downloads[1].state.output).toContain("本地设计稿文件")
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

itDesign.live(
  "Octo source hints respect disabled design and read tools",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        yield* withToolSearch(
          Effect.gen(function* () {
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service
            const chat = yield* sessions.create({
              title: "Tool permissions",
              permission: [
                { permission: "*", pattern: "*", action: "allow" },
                { permission: designTool, pattern: "*", action: "deny" },
                { permission: "read", pattern: "*", action: "deny" },
              ],
            })
            yield* llm.text("unavailable")
            yield* prompt.prompt({
              sessionID: chat.id,
              agent: "octo_design",
              model: ref,
              parts: [
                { type: "text", text: "d4Sc9e87 获取设计数据，生成 HTML", metadata: { octoDesignScope: "project" } },
              ],
            })
            const [request] = yield* llm.inputs
            expect(request.tool_choice).not.toBe("required")
            expect(JSON.stringify(request.tools)).not.toContain(designTool)
            expect(JSON.stringify(request.tools)).not.toContain('"name":"read"')
          }),
        )
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

itDesign.live(
  "direct Octo downloads use the current workspace only for the requesting turn",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ dir, llm }) {
        const { prompt, chat, request } = yield* designSession("Octo design")
        yield* Effect.promise(() => Bun.write(path.join(dir, ".octo", "AbCd1234", "index.html"), "project"))
        for (const metadata of [{ octoDesignScope: "project" }, undefined]) {
          yield* llm.tool(designTool, { input: "AbCd1234", projectRoot: dir })
          if (!metadata) yield* llm.text("done")
          yield* prompt.prompt({
            ...request,
            parts: [{ type: "text", text: "AbCd1234 获取设计数据", metadata }],
          })
        }
        const tools = (yield* designTools(chat.id)).filter((part) => part.tool === designTool)
        expect(tools).toHaveLength(2)
        const preview = tools[0].state.metadata.octoDesignPreview
        expect(preview).toMatchObject({ sessionID: chat.id, scope: "project", kind: "html" })
        expect(preview.path).toBe("output/D2C_设计预览/index.html")
        expect(yield* Effect.promise(() => Bun.file(path.join(dir, preview.path)).text())).toBe("project")
        expect(tools[1].state.metadata.octoDesignPreview).toBeUndefined()
        expect(tools[1].state.output).toContain("分享口令模式")
        expect(yield* llm.calls).toBe(3)
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

itDesign.live(
  "Make follows an Octo share task and persists the child tool preview in the parent session",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ dir, llm }) {
        const { prompt, sessions, chat, request } = yield* designSession("Octo design")
        yield* Effect.promise(() => Bun.write(path.join(dir, ".octo", "AbCd1234", "index.html"), "<p>page</p>"))
        yield* llm.tool("task", { description: "import design", prompt: "##AbCd1234##", subagent_type: "octo_design" })
        yield* llm.tool(designTool, { input: "##AbCd1234##", projectRoot: dir })
        yield* prompt.prompt({
          ...request,
          parts: [{ type: "text", text: "##AbCd1234##", metadata: { octoDesignScope: "session" } }],
        })
        const [child] = yield* sessions.children(chat.id)
        const tool = (yield* designTools(child.id)).find((part) => part.tool === designTool)
        const preview = tool?.state.metadata.octoDesignPreview
        expect(preview).toMatchObject({ sessionID: chat.id, scope: "session", kind: "html" })
        expect(tool?.state.output).not.toContain(".octo")
        expect(tool?.state.output).not.toContain("AbCd1234")
        const file = path.join(dir, ".octo", chat.id, "outputs", preview.path)
        expect(yield* Effect.promise(() => Bun.file(file).text())).toBe("<p>page</p>")
        expect(yield* llm.calls).toBe(2)
        const [task] = yield* designTools(chat.id)
        expect(task.tool).toBe("task")
        expect(task.state.metadata.sessionId).toBe(child.id)
        expect(task.state.output).toContain("HTML 预览已就绪")
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "tool search defers only non-basic tools and announces the deferred pool",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        yield* withToolSearch(
          Effect.gen(function* () {
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service
            const chat = yield* sessions.create({
              title: "Tool search",
              permission: [{ permission: "*", pattern: "*", action: "allow" }],
            })
            yield* prompt.prompt({
              sessionID: chat.id,
              agent: "octo_make",
              model: ref,
              noReply: true,
              parts: [{ type: "text", text: "run a shell command" }],
            })
            yield* llm.text("ok")

            const result = yield* prompt.loop({ sessionID: chat.id })
            expect(result.info.role).toBe("assistant")

            const inputs = yield* llm.inputs
            const request: Record<string, unknown> = inputs[0] ?? {}
            const names = ((request["tools"] ?? []) as any[]).map((entry) =>
              String(entry?.function?.name ?? entry?.name ?? ""),
            )
            // 基础工作工具直传:高频工具不再走 search→execute 两步链路
            expect(names).toContain("bash")
            expect(names).toContain("read")
            expect(names).toContain("webfetch")
            // 业务/长尾工具仍然 defer(schedule 对所有 agent 可见且未 deny)
            expect(names).not.toContain("schedule_list")
            // invalid 也留在 tools map(失败调用的重映射目标)但 activeTools 从不下发,
            // 模型侧不可见
            expect(names).not.toContain("invalid")
            expect(names).toContain("question")
            expect(names).toContain("task")
            expect(names).toContain("search_tools")
            expect(names).toContain("execute_tool")

            const system = JSON.stringify(
              ((request["messages"] ?? []) as any[]).find((message) => message?.role === "system"),
            )
            expect(system).toContain("<available-deferred-tools>")
            expect(system).toContain("- schedule_create")
            expect(system).toContain("- schedule_list")
            expect(system).toContain("- schedule_delete")
            // 基础工具已直传,不再出现在 defer 公告名单里
            expect(system).not.toContain("- bash")
            expect(system).not.toContain("- read")
          }),
        )
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

// Studio 生图轮(defer 全局生效后):生图工具必须保持直传——该轮 activeTools 会被
// 过滤为 invalid + 生图直传集且 toolChoice=required,生图工具若进 defer 桶会被
// 一并滤掉,模型被迫调工具却拿不到任何可用工具,生图完全不可用。
it.live(
  "tool search keeps studio image tools direct in image generation turns",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        yield* withToolSearch(
          Effect.gen(function* () {
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service
            const chat = yield* sessions.create({
              title: "Tool search studio image",
              permission: [{ permission: "*", pattern: "*", action: "allow" }],
            })
            yield* prompt.prompt({
              sessionID: chat.id,
              agent: "octo_studio",
              model: ref,
              noReply: true,
              tools: { jimeng_image_generate: true },
              parts: [{ type: "text", text: "generate an image of a cat" }],
            })
            yield* llm.text("ok")

            const result = yield* prompt.loop({ sessionID: chat.id })
            expect(result.info.role).toBe("assistant")

            const inputs = yield* llm.inputs
            const request: Record<string, unknown> = inputs[0] ?? {}
            const names = ((request["tools"] ?? []) as any[]).map((entry) =>
              String(entry?.function?.name ?? entry?.name ?? ""),
            )
            // 生图轮例外:生图工具不进 defer 桶,直传下发
            expect(names).toContain("jimeng_image_generate")
            // 生图轮 activeTools 过滤(与 flag-off 形态一致):元工具不参与
            expect(names).not.toContain("search_tools")
            expect(names).not.toContain("execute_tool")
            // 生图轮不注 defer 公告(元工具已被过滤,公告无意义)
            const system = JSON.stringify(
              ((request["messages"] ?? []) as any[]).find((message) => message?.role === "system"),
            )
            expect(system).not.toContain("<available-deferred-tools>")
          }),
        )
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "tool search two-step workflow executes a deferred schedule_list tool",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        yield* withToolSearch(
          Effect.gen(function* () {
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service
            const chat = yield* sessions.create({
              title: "Tool search exec",
              permission: [{ permission: "*", pattern: "*", action: "allow" }],
            })
            yield* prompt.prompt({
              sessionID: chat.id,
              agent: "octo_make",
              model: ref,
              noReply: true,
              parts: [{ type: "text", text: "list schedules" }],
            })
            yield* llm.tool("search_tools", { query: "select:schedule_list" })
            yield* llm.tool("execute_tool", {
              tool_name: "schedule_list",
              params: {},
            })
            yield* llm.text("done")

            const result = yield* prompt.loop({ sessionID: chat.id })
            expect(yield* llm.calls).toBe(3)
            expect(result.info.role).toBe("assistant")

            const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
            const parts = msgs.flatMap((msg) => msg.parts)
            const search = parts.find(
              (part): part is CompletedToolPart =>
                part.type === "tool" && part.tool === "search_tools" && part.state.status === "completed",
            )
            expect(search?.state.output).toContain("### schedule_list")
            expect(search?.state.output).toContain("Parameters (JSON Schema)")

            const execute = parts.find(
              (part): part is CompletedToolPart =>
                part.type === "tool" && part.tool === "execute_tool" && part.state.status === "completed",
            )
            expect(execute?.state.output).toContain("scheduled task")
            // part input 必须保持元工具外层形态:重放历史把它作为 tool-call 参数回传模型,
            // 若被内层工具的 ctx.metadata 覆写成扁平参数,模型会学错调用形态。
            expect(execute?.state.input).toMatchObject({
              tool_name: "schedule_list",
              params: {},
            })
            expect(result.parts.some((part) => part.type === "text" && part.text === "done")).toBe(true)
          }),
        )
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "tool search cannot reach tools denied by session permission",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        yield* withToolSearch(
          Effect.gen(function* () {
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service
            const chat = yield* sessions.create({
              title: "Tool search deny",
              permission: [
                { permission: "*", pattern: "*", action: "allow" },
                { permission: "schedule_list", pattern: "*", action: "deny" },
              ],
            })
            yield* prompt.prompt({
              sessionID: chat.id,
              agent: "octo_make",
              model: ref,
              noReply: true,
              parts: [{ type: "text", text: "list schedules" }],
            })
            yield* llm.tool("search_tools", { query: "select:schedule_list" })
            yield* llm.text("done")

            const result = yield* prompt.loop({ sessionID: chat.id })
            expect(result.info.role).toBe("assistant")

            const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
            const search = msgs
              .flatMap((msg) => msg.parts)
              .find(
                (part): part is CompletedToolPart =>
                  part.type === "tool" && part.tool === "search_tools" && part.state.status === "completed",
              )
            // deny 的工具在进桶前已剔除:search 不可见、select 报未找到
            expect(search?.state.output).toContain('No deferred tool named "schedule_list"')
            expect(search?.state.output).not.toContain("### schedule_list")
          }),
        )
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

// MCP defer:flag on 时用户 MCP 工具不进 tools 数组,走 search/execute 两步链路,
// 且旧的 <available_user_mcp_tools> 名单公告不再注入(其派生源 activeTools 已无 MCP 工具)。
itMcp.live(
  "tool search defers MCP tools and executes them through execute_tool",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        yield* withToolSearch(
          Effect.gen(function* () {
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service
            const chat = yield* sessions.create({
              title: "Tool search MCP",
              permission: [{ permission: "*", pattern: "*", action: "allow" }],
            })
            yield* prompt.prompt({
              sessionID: chat.id,
              agent: "build",
              model: ref,
              noReply: true,
              parts: [{ type: "text", text: "use the fixture tool" }],
            })
            yield* llm.tool("search_tools", { query: "select:testfixture_probe" })
            yield* llm.tool("execute_tool", { tool_name: "testfixture_probe", params: { mode: "success" } })
            yield* llm.text("done")

            const result = yield* prompt.loop({ sessionID: chat.id })
            expect(yield* llm.calls).toBe(3)
            expect(result.info.role).toBe("assistant")

            const inputs = yield* llm.inputs
            const request: Record<string, unknown> = inputs[0] ?? {}
            const names = ((request["tools"] ?? []) as any[]).map((entry) =>
              String(entry?.function?.name ?? entry?.name ?? ""),
            )
            expect(names).not.toContain("testfixture_probe")
            // 基础工作工具直传对其他 agent 同样生效(build 无任何特殊配置);
            // invalid 留在 tools map 但不下发(activeTools 过滤)
            expect(names).toContain("bash")
            expect(names).not.toContain("invalid")
            expect(names).toContain("question")
            expect(names).toContain("task")
            expect(names).toContain("search_tools")
            expect(names).toContain("execute_tool")

            const system = JSON.stringify(
              ((request["messages"] ?? []) as any[]).find((message) => message?.role === "system"),
            )
            expect(system).toContain("<available-deferred-tools>")
            expect(system).toContain("- testfixture_probe")
            expect(system).not.toContain("<available_user_mcp_tools>")

            const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
            const parts = msgs.flatMap((msg) => msg.parts)
            const search = parts.find(
              (part): part is CompletedToolPart =>
                part.type === "tool" && part.tool === "search_tools" && part.state.status === "completed",
            )
            expect(search?.state.output).toContain("### testfixture_probe")
            expect(search?.state.output).toContain("Parameters (JSON Schema)")

            const execute = parts.find(
              (part): part is CompletedToolPart =>
                part.type === "tool" && part.tool === "execute_tool" && part.state.status === "completed",
            )
            expect(execute?.state.output).toContain("fixture result: success")
            expect(result.parts.some((part) => part.type === "text" && part.text === "done")).toBe(true)
          }),
        )
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

// BUILTIN_DIRECT_MCP 直传(uxr-tool):key 前缀是真实内置服务端名,prompt.ts 的 provider
// 推导从 cfg.mcp(builtin MCP 由 config.ts 合入)按前缀命中 "uxr-tool" → 白名单直传,
// 不进 defer 桶、不走 execute_tool 信封,模型以真实 API 工具形态直调执行。
itMcpUxr.live(
  "tool search keeps BUILTIN_DIRECT_MCP (uxr-tool) tools direct on the wire",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        yield* withToolSearch(
          Effect.gen(function* () {
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service
            const chat = yield* sessions.create({
              title: "Tool search UXR direct",
              permission: [{ permission: "*", pattern: "*", action: "allow" }],
            })
            yield* prompt.prompt({
              sessionID: chat.id,
              agent: "build",
              model: ref,
              noReply: true,
              parts: [{ type: "text", text: "use the uxr tool" }],
            })
            yield* llm.tool("uxr-tool_probe", { mode: "success" })
            yield* llm.text("done")

            const result = yield* prompt.loop({ sessionID: chat.id })
            expect(yield* llm.calls).toBe(2)
            expect(result.info.role).toBe("assistant")

            const inputs = yield* llm.inputs
            const request: Record<string, unknown> = inputs[0] ?? {}
            const names = ((request["tools"] ?? []) as any[]).map((entry) =>
              String(entry?.function?.name ?? entry?.name ?? ""),
            )
            // 直传:白名单 MCP 工具以真实 API 工具形态进 tools 数组
            expect(names).toContain("uxr-tool_probe")
            // defer 桶非空(业务/长尾内置工具)→ 元工具仍创建
            expect(names).toContain("execute_tool")

            const system = JSON.stringify(
              ((request["messages"] ?? []) as any[]).find((message) => message?.role === "system"),
            )
            // 不在 defer 公告名单里
            expect(system).not.toContain("uxr-tool_probe")

            // 直调执行:part.tool 是工具本身而非 execute_tool 信封
            const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
            const execute = msgs
              .flatMap((msg) => msg.parts)
              .find(
                (part): part is CompletedToolPart =>
                  part.type === "tool" && part.tool === "uxr-tool_probe" && part.state.status === "completed",
              )
            expect(execute?.state.output).toContain("fixture result: success")
            expect(result.parts.some((part) => part.type === "text" && part.text === "done")).toBe(true)
          }),
        )
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

// DMG 评审子代理链路(SPEC-DES-012/013):octo_critic 经 task 派 critic_batch 批次子代理,
// 子代理读批次文件/截图、把结果写进 deep/deep-N.json。该功能(2026-12 落地)全程生活在
// defer 全局化(2026-11-27,桌面默认开)之后——批次子代理的工作工具 read/grep/write 曾
// 全部走 search→execute 两步链路,弱模型信封错位/裸调是「子代理调用工具失败」的高发面。
// 基础工具回归直传后,critic_batch 可见的全部工作工具均直传,链路应为纯直调形态。
it.live(
  "dmg review critic_batch subagent completes a batch with direct tool calls",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm, dir }) {
        yield* withToolSearch(
          Effect.gen(function* () {
            // 评审输出目录结构同 skill 落盘形态:<页面目录>/.critic/<页面名>-<时间>/
            const reviewDir = path.join(dir, ".critic", "landing-20261226-120000")
            const batchFile = path.join(reviewDir, "deep-batches", "batch-1.md")
            yield* Effect.promise(() =>
              Bun.write(
                batchFile,
                [
                  "# DMG 深评 · 批次 1",
                  "",
                  "截图(相对本目录上一级):",
                  "- deep-shots/shot-1.png",
                  "",
                  "结果文件: deep/deep-1.json(JSON 数组,没有问题写 [])",
                  "",
                  "## 检查点",
                  "- 标题层级正确,无溢出",
                ].join("\n"),
              ),
            )
            yield* Effect.promise(() =>
              Bun.write(
                path.join(reviewDir, "deep-shots", "shot-1.png"),
                Buffer.from(
                  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
                  "base64",
                ),
              ),
            )

            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service
            const chat = yield* sessions.create({
              title: "DMG 预审 · landing.html",
              permission: [{ permission: "*", pattern: "*", action: "allow" }],
            })
            yield* prompt.prompt({
              sessionID: chat.id,
              agent: "octo_critic",
              model: ref,
              noReply: true,
              parts: [{ type: "text", text: "评审 landing.html" }],
            })
            // critic 主循环:派批次 1 子代理(批次文件绝对路径,同 critic_batch.txt 输入约定)
            yield* llm.tool("task", {
              description: "深评批次 1",
              prompt: `完成深评批次 1。批次文件绝对路径: ${batchFile}`,
              subagent_type: "critic_batch",
            })
            // 子代理:读批次 → 读截图 → 写结果 → 回报
            yield* llm.tool("read", { filePath: batchFile })
            yield* llm.tool("read", { filePath: path.join(reviewDir, "deep-shots", "shot-1.png") })
            yield* llm.tool("write", { filePath: path.join(reviewDir, "deep", "deep-1.json"), content: "[]" })
            yield* llm.text("第 1 批完成，写了 0 条")

            const result = yield* prompt.loop({ sessionID: chat.id })
            expect(result.info.role).toBe("assistant")

            const taskPart = (yield* MessageV2.filterCompactedEffect(chat.id))
              .flatMap((msg) => msg.parts)
              .find(
                (part): part is CompletedToolPart =>
                  part.type === "tool" && part.tool === "task" && part.state.status === "completed",
              )
            expect(taskPart?.state.output).toContain("第 1 批完成")

            const childID = taskPart?.state.metadata?.sessionId
            expect(typeof childID).toBe("string")
            if (typeof childID !== "string") return
            const child = yield* sessions.get(SessionID.make(childID))
            expect(child.agent).toBe("critic_batch")
            expect(child.parentID).toBe(chat.id)

            const childParts = (yield* MessageV2.filterCompactedEffect(child.id)).flatMap((msg) => msg.parts)
            const completed = childParts.filter(
              (part): part is CompletedToolPart => part.type === "tool" && part.state.status === "completed",
            )
            // 读批次 + 读截图 + 写结果,全部直调完成
            expect(completed.filter((part) => part.tool === "read").length).toBe(2)
            expect(completed.filter((part) => part.tool === "write").length).toBe(1)
            // 直调形态:基础工具直传后,子代理不再产生任何元工具调用
            expect(
              childParts.some(
                (part) =>
                  part.type === "tool" && (part.tool === "search_tools" || part.tool === "execute_tool"),
              ),
            ).toBe(false)

            // 子代理请求的 tools 数组:read/write 直传可见;task/bash/todowrite 被 critic_batch 权限关掉
            const childRequest = (yield* llm.inputs).find((body) =>
              JSON.stringify(body).includes("完成深评批次 1"),
            )
            const childToolNames = (((childRequest as Record<string, unknown>)?.["tools"] ?? []) as any[]).map(
              (entry) => String(entry?.function?.name ?? entry?.name ?? ""),
            )
            expect(childToolNames).toContain("read")
            expect(childToolNames).toContain("write")
            expect(childToolNames).toContain("glob")
            expect(childToolNames).toContain("grep")
            expect(childToolNames).not.toContain("bash")
            expect(childToolNames).not.toContain("task")
            expect(childToolNames).not.toContain("todowrite")
            // defer 桶非空(schedule_* 等)→ 元工具仍创建
            expect(childToolNames).toContain("search_tools")

            // 结果文件真实落盘:edit 权限放行 **/deep/deep-*.json,无询问无拒绝
            expect(
              yield* Effect.promise(() => Bun.file(path.join(reviewDir, "deep", "deep-1.json")).text()),
            ).toBe("[]")
          }),
        )
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

// 失败面记录(「子代理调用工具失败」的机制):直呼 defer 桶内工具时,SDK 以 NoSuchTool
// 触发 experimental_repairToolCall(llm.ts)重映射到 invalid 工具,错误文案带 search 引导
// 自纠。基础工具 defer 时代,DMG 批次子代理的 read/write 每次直呼都会走这条报错路径,
// 弱模型常在信封形态上反复失败;直传后仅 schedule_* 等长尾工具保留此行为。
it.live(
  "dmg review subagent calling a deferred tool directly is remapped to invalid with guidance",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        yield* withToolSearch(
          Effect.gen(function* () {
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service
            const chat = yield* sessions.create({
              title: "DMG 预审 · invalid path",
              permission: [{ permission: "*", pattern: "*", action: "allow" }],
            })
            yield* prompt.prompt({
              sessionID: chat.id,
              agent: "octo_critic",
              model: ref,
              noReply: true,
              parts: [{ type: "text", text: "评审 landing.html" }],
            })
            yield* llm.tool("task", {
              description: "深评批次 1",
              prompt: "完成深评批次 1",
              subagent_type: "critic_batch",
            })
            // 弱模型形态:直呼仍在 defer 桶里的 schedule_list(未先 search)
            yield* llm.tool("schedule_list", {})
            // 收到 invalid 引导后走两步链路自纠
            yield* llm.tool("search_tools", { query: "select:schedule_list" })
            yield* llm.tool("execute_tool", { tool_name: "schedule_list", params: {} })
            yield* llm.text("done")

            const result = yield* prompt.loop({ sessionID: chat.id })
            expect(result.info.role).toBe("assistant")

            const taskPart = (yield* MessageV2.filterCompactedEffect(chat.id))
              .flatMap((msg) => msg.parts)
              .find(
                (part): part is CompletedToolPart =>
                  part.type === "tool" && part.tool === "task" && part.state.status === "completed",
              )
            const childID = taskPart?.state.metadata?.sessionId
            expect(typeof childID).toBe("string")
            if (typeof childID !== "string") return

            const childParts = (yield* MessageV2.filterCompactedEffect(SessionID.make(childID)))
              .flatMap((msg) => msg.parts)
            // 直呼被重映射为 invalid:错误落在 part,引导走 search/execute
            const invalid = childParts.find(
              (part): part is CompletedToolPart =>
                part.type === "tool" && part.tool === "invalid" && part.state.status === "completed",
            )
            expect(invalid?.state.output).toContain("schedule_list")
            expect(invalid?.state.output).toContain("search_tools")
            // 自纠后的两步链路照常可用
            const execute = childParts.find(
              (part): part is CompletedToolPart =>
                part.type === "tool" && part.tool === "execute_tool" && part.state.status === "completed",
            )
            expect(execute?.state.output).toContain("scheduled task")
            expect(taskPart?.state.output).toContain("done")
          }),
        )
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "auto slash command executes on a new session with request candidates",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const runState = yield* SessionRunState.Service
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        seedAutoHealth()
        yield* llm.text("init done")

        const result = yield* prompt.command(
          {
            sessionID: chat.id,
            command: "init",
            arguments: "",
            model: "auto/auto",
            candidates: ["test/test-model"],
          },
          { generation: "gen-command", account: "account-a" },
        )

        expect(yield* runState.taskOwner(chat.id)).toEqual({ generation: "gen-command", account: "account-a" })
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") {
          expect(result.info.providerID).toBe(ProviderID.make("test"))
          expect(result.info.modelID).toBe(ModelID.make("test-model"))
        }
        const msgs = yield* sessions.messages({ sessionID: chat.id })
        const user = msgs.findLast((item) => item.info.role === "user")
        expect(user?.info.role).toBe("user")
        if (user?.info.role === "user") {
          expect(user.info.model.candidates).toEqual(["test/test-model"])
        }
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "auto slash command executes a custom command with request candidates",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        seedAutoHealth()
        yield* llm.text("custom done")

        const result = yield* prompt.command({
          sessionID: chat.id,
          command: "ICT",
          arguments: "领域规范评估",
          model: "auto/auto",
          candidates: ["test/test-model"],
        })

        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.modelID).toBe(ModelID.make("test-model"))
      }),
      {
        git: true,
        config: (url) => ({
          ...autoCfg(url),
          command: {
            ICT: { template: "评估领域规范：$ARGUMENTS", agent: "build" },
          },
        }),
      },
    ),
  30_000,
)

it.live(
  "old clients recover Auto candidates from the latest Auto user message",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        seedAutoHealth()
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model"],
          },
          noReply: true,
          parts: [{ type: "text", text: "earlier auto turn" }],
        })
        yield* llm.text("legacy done")

        const result = yield* prompt.command({
          sessionID: chat.id,
          command: "init",
          arguments: "",
          model: "auto/auto",
        })

        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.modelID).toBe(ModelID.make("test-model"))
        const msgs = yield* sessions.messages({ sessionID: chat.id })
        const user = msgs.findLast((item) => item.info.role === "user")
        expect(user?.info.role).toBe("user")
        if (user?.info.role === "user") expect(user.info.model.candidates).toEqual(["test/test-model"])
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "current Auto candidates override historical candidates",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        seedAutoHealth()
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model-2"],
          },
          noReply: true,
          parts: [{ type: "text", text: "earlier auto turn" }],
        })
        yield* llm.text("current done")

        const result = yield* prompt.command({
          sessionID: chat.id,
          command: "init",
          arguments: "",
          model: "auto/auto",
          candidates: ["test/test-model"],
        })

        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.modelID).toBe(ModelID.make("test-model"))
        const msgs = yield* sessions.messages({ sessionID: chat.id })
        const user = msgs.findLast((item) => item.info.role === "user")
        expect(user?.info.role).toBe("user")
        if (user?.info.role === "user") {
          expect(user.info.model.candidates).toEqual(["test/test-model"])
        }
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "missing Auto candidates fails with an actionable message",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const exit = yield* prompt
          .command({
            sessionID: chat.id,
            command: "init",
            arguments: "",
            model: "auto/auto",
          })
          .pipe(Effect.exit)

        expect(Exit.isFailure(exit)).toBe(true)
        if (!Exit.isFailure(exit)) return
        const error = Cause.squash(exit.cause)
        expect(error).toBeInstanceOf(Error)
        if (error instanceof Error) {
          expect(error.message).toBe(MISSING_CANDIDATES_MESSAGE)
          expect(error.message).not.toContain("\n    at ")
        }
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto preselect waits for an in-flight health probe before failing",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const models = [
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ]
        ModelStatus.registerModels(models)
        let probes = 0
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () =>
            models.map((model) => ({
              ...model,
              modelKey: ModelKey.make(model.providerID, model.modelID),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://test.invalid/v1/models",
                headers: {},
                fetchImpl: async () => {
                  probes += 1
                  await Bun.sleep(150)
                  return Response.json({
                    data: [{ id: "test-model" }, { id: "test-model-2" }],
                  })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            })),
        })
        ModelStatusHealth.setChecker(ctx.directory, checker)
        ModelStatus.invalidateHealth(ctx)
        yield* llm.text("recovered")

        const result = yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          parts: [{ type: "text", text: "hello after reload" }],
        })

        expect(result.info.role).toBe("assistant")
        expect(yield* llm.calls).toBe(1)
        expect(probes).toBe(1)
        expect(ModelStatus.get("test::test-model")?.availability).toBe("available")
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto preselect does not wait when no health probe can run",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        ModelStatus.registerModels([
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ])
        ModelStatus.invalidateHealth(ctx)
        const started = performance.now()
        const exit = yield* prompt
          .prompt({
            sessionID: chat.id,
            agent: "build",
            model: {
              providerID: ProviderID.make("auto"),
              modelID: ModelID.make("auto"),
              candidates: ["test/test-model", "test/test-model-2"],
            },
            parts: [{ type: "text", text: "hello without probe" }],
          })
          .pipe(Effect.exit)

        expect(Exit.isFailure(exit)).toBe(true)
        expect(performance.now() - started).toBeLessThan(1000)
        expect(yield* llm.calls).toBe(0)
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

unix(
  "Auto tool-loop steps reuse bounded health recovery after health expires",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ dir, llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          title: "Tool loop health recovery",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        seedAutoHealth()
        const models = [
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ]
        let probes = 0
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () =>
            models.map((model) => ({
              ...model,
              modelKey: ModelKey.make(model.providerID, model.modelID),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://test.invalid/v1/models",
                headers: {},
                fetchImpl: async () => {
                  probes += 1
                  await Bun.sleep(30)
                  return Response.json({ data: [{ id: "test-model" }, { id: "test-model-2" }] })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            })),
        })
        ModelStatusHealth.setChecker(ctx.directory, checker)
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          parts: [{ type: "text", text: "run tool then continue" }],
        })
        yield* llm.tool("bash", {
          command: "sleep 0.4",
          description: "wait briefly",
          timeout: 5_000,
          workdir: path.resolve(dir),
        })
        yield* llm.text("after health recovery")

        const run = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
        yield* llm.wait(1)
        yield* Effect.sleep(100)
        ModelStatus.invalidateHealth(ctx)
        const exit = yield* Fiber.await(run)
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(probes).toBeGreaterThanOrEqual(1)
        expect(yield* llm.calls).toBe(2)
        if (Exit.isFailure(exit)) return
        expect(exit.value.parts.some((part) => part.type === "text" && part.text === "after health recovery")).toBe(true)
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto health recovery times out once and a late probe does not resend",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const models = [
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ]
        ModelStatus.registerModels(models)
        let release!: () => void
        const gate = new Promise<void>((resolve) => (release = resolve))
        let probes = 0
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () =>
            models.map((model) => ({
              ...model,
              modelKey: ModelKey.make(model.providerID, model.modelID),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://test.invalid/v1/models",
                headers: {},
                fetchImpl: async () => {
                  probes += 1
                  await gate
                  return Response.json({
                    data: [{ id: "test-model" }, { id: "test-model-2" }],
                  })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            })),
        })
        ModelStatusHealth.setChecker(ctx.directory, checker)
        ModelStatus.invalidateHealth(ctx)

        const exit = yield* prompt
          .prompt({
            sessionID: chat.id,
            agent: "build",
            model: {
              providerID: ProviderID.make("auto"),
              modelID: ModelID.make("auto"),
              candidates: ["test/test-model", "test/test-model-2"],
            },
            parts: [{ type: "text", text: "first attempt" }],
          })
          .pipe(Effect.exit)

        expect(Exit.isFailure(exit)).toBe(true)
        expect(probes).toBe(1)
        expect(yield* llm.calls).toBe(0)

        release()
        yield* Effect.sleep(60)
        yield* llm.text("late recovered")
        const result = yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          parts: [{ type: "text", text: "second attempt" }],
        })
        expect(result.info.role).toBe("assistant")
        expect(yield* llm.calls).toBe(1)
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto preselect does not wait for explicit health failures",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const models = [
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ]
        ModelStatus.registerModels(models)
        let probes = 0
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () => {
            probes += 1
            return []
          },
        })
        ModelStatusHealth.setChecker(ctx.directory, checker)
        ModelStatus.invalidateHealth(ctx)
        for (const model of models) {
          ModelStatus.applyProbeResult(
            ModelKey.make(model.providerID, model.modelID),
            {
              status: "unavailable",
              checkedAt: Date.now(),
              consecutiveFailures: 0,
              source: "provider_api",
              generation: ModelStatus.nextGeneration(),
              errorCode: "AUTH_FAILED",
              errorMessage: "denied",
            },
            ctx,
          )
        }
        const started = performance.now()
        const exit = yield* prompt
          .prompt({
            sessionID: chat.id,
            agent: "build",
            model: {
              providerID: ProviderID.make("auto"),
              modelID: ModelID.make("auto"),
              candidates: ["test/test-model", "test/test-model-2"],
            },
            parts: [{ type: "text", text: "explicit failure" }],
          })
          .pipe(Effect.exit)

        expect(Exit.isFailure(exit)).toBe(true)
        expect(performance.now() - started).toBeLessThan(1000)
        expect(probes).toBe(0)
        expect(yield* llm.calls).toBe(0)
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto preselect with valid health does not start probes",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        seedAutoHealth()
        let probes = 0
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () => {
            probes += 1
            return []
          },
        })
        ModelStatusHealth.setChecker(ctx.directory, checker)
        yield* llm.text("ok")
        const result = yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          parts: [{ type: "text", text: "healthy" }],
        })
        expect(result.info.role).toBe("assistant")
        expect(yield* llm.calls).toBe(1)
        expect(probes).toBe(0)
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto health recovery stops when the authorization scope changes",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const url = "https://test.invalid/models.json"
        configureModelsApi({ source: "http", url, token: crypto.randomUUID(), account: "scope-before" })
        yield* Effect.addFinalizer(() => Effect.sync(() => configureModelsApi({ source: "local" })))
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const models = [
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ]
        ModelStatus.registerModels(models)
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () =>
            models.map((model) => ({
              ...model,
              modelKey: ModelKey.make(model.providerID, model.modelID),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://test.invalid/v1/models",
                headers: {},
                fetchImpl: async () => {
                  await Bun.sleep(150)
                  configureModelsApi({ source: "http", url, token: crypto.randomUUID(), account: "scope-after" })
                  return Response.json({
                    data: [{ id: "test-model" }, { id: "test-model-2" }],
                  })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            })),
        })
        ModelStatusHealth.setChecker(ctx.directory, checker)
        ModelStatus.invalidateHealth(ctx)
        const exit = yield* prompt
          .prompt({
            sessionID: chat.id,
            agent: "build",
            model: {
              providerID: ProviderID.make("auto"),
              modelID: ModelID.make("auto"),
              candidates: ["test/test-model", "test/test-model-2"],
            },
            parts: [{ type: "text", text: "scope changed" }],
          })
          .pipe(Effect.exit)
        expect(Exit.isFailure(exit)).toBe(true)
        expect(yield* llm.calls).toBe(0)
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "existing Auto session recovers after refresh with one send and no error",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const bus = yield* Bus.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          title: "Auto recovery",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const candidates = ["test/test-model", "test/test-model-2"]
        const model = {
          providerID: ProviderID.make("auto"),
          modelID: ModelID.make("auto"),
          candidates,
        }
        seedAutoHealth()
        yield* llm.text("first reply")
        const first = yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model,
          parts: [{ type: "text", text: "first message" }],
        })
        expect(first.info.role).toBe("assistant")
        const firstModel =
          first.info.role === "assistant" ? `${first.info.providerID}/${first.info.modelID}` : ""

        const models = [
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ]
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () =>
            models.map((item) => ({
              ...item,
              modelKey: ModelKey.make(item.providerID, item.modelID),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://test.invalid/v1/models",
                headers: {},
                fetchImpl: async () => {
                  await Bun.sleep(150)
                  return Response.json({ data: [{ id: "test-model" }, { id: "test-model-2" }] })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            })),
        })
        ModelStatusHealth.setChecker(ctx.directory, checker)
        ModelStatus.invalidateHealth(ctx)
        const errors: string[] = []
        const off = yield* bus.subscribeCallback(Session.Event.Error, (event) => {
          if (event.properties.sessionID !== chat.id) return
          errors.push(event.properties.error?.name ?? "unknown")
        })
        yield* llm.text("second reply")
        const second = yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model,
          parts: [{ type: "text", text: "second message" }],
        })
        off()
        expect(second.info.role).toBe("assistant")
        if (second.info.role === "assistant") {
          expect(`${second.info.providerID}/${second.info.modelID}`).toBe(firstModel)
        }
        const messages = yield* sessions.messages({ sessionID: chat.id })
        expect(messages.filter((message) => message.info.role === "user")).toHaveLength(2)
        expect(yield* llm.calls).toBe(2)
        expect(errors).toEqual([])
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto recovery reuses an existing in-flight probe",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          title: "Auto recovery",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const models = [
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ]
        ModelStatus.registerModels(models)
        let probes = 0
        let release!: () => void
        const gate = new Promise<void>((resolve) => (release = resolve))
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () =>
            models.map((item) => ({
              ...item,
              modelKey: ModelKey.make(item.providerID, item.modelID),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://test.invalid/v1/models",
                headers: {},
                fetchImpl: async () => {
                  probes += 1
                  await gate
                  return Response.json({ data: [{ id: "test-model" }, { id: "test-model-2" }] })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            })),
        })
        ModelStatusHealth.setChecker(ctx.directory, checker)
        ModelStatus.invalidateHealth(ctx)
        const tasks = yield* Effect.promise(() => checker.refresh({ all: true }))
        expect(tasks).toHaveLength(1)
        expect(probes).toBe(1)
        setTimeout(release, 100)
        yield* llm.text("reused")
        const result = yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          parts: [{ type: "text", text: "reuse in-flight probe" }],
        })
        expect(result.info.role).toBe("assistant")
        expect(probes).toBe(1)
        expect(yield* llm.calls).toBe(1)
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto recovery replaces an in-flight probe from an invalidated generation",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          title: "Auto recovery",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const models = [
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ]
        ModelStatus.registerModels(models)
        let probes = 0
        let releaseFirst!: () => void
        let releaseSecond!: () => void
        const gates = [
          new Promise<void>((resolve) => (releaseFirst = resolve)),
          new Promise<void>((resolve) => (releaseSecond = resolve)),
        ]
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () =>
            models.map((item) => ({
              ...item,
              modelKey: ModelKey.make(item.providerID, item.modelID),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://test.invalid/v1/models",
                headers: {},
                fetchImpl: async () => {
                  probes += 1
                  await gates[Math.min(probes - 1, 1)]
                  return Response.json({ data: [{ id: "test-model" }, { id: "test-model-2" }] })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            })),
        })
        ModelStatusHealth.setChecker(ctx.directory, checker)
        ModelStatus.invalidateHealth(ctx)
        const first = yield* Effect.promise(() => checker.refresh({ all: true }))
        expect(first).toHaveLength(1)
        expect(probes).toBe(1)
        ModelStatus.invalidateHealth(ctx)
        setTimeout(() => {
          releaseFirst()
          releaseSecond()
        }, 100)
        yield* llm.text("new generation")
        const result = yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          parts: [{ type: "text", text: "stale generation probe" }],
        })
        expect(result.info.role).toBe("assistant")
        expect(probes).toBe(2)
        expect(yield* llm.calls).toBe(1)
        expect(ModelStatus.get("test::test-model")?.availability).toBe("available")
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto recovery starts a fresh probe after a completed probe is invalidated by scope",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          title: "Auto recovery",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const models = [
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ]
        ModelStatus.registerModels(models)
        let probes = 0
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () =>
            models.map((item) => ({
              ...item,
              modelKey: ModelKey.make(item.providerID, item.modelID),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://test.invalid/v1/models",
                headers: {},
                fetchImpl: async () => {
                  probes += 1
                  return Response.json({ data: [{ id: "test-model" }, { id: "test-model-2" }] })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            })),
        })
        ModelStatusHealth.setChecker(ctx.directory, checker)
        ModelStatus.invalidateHealth(ctx)
        yield* Effect.promise(() => checker.refresh({ all: true }))
        yield* Effect.sleep(30)
        expect(ModelStatus.get("test::test-model")?.availability).toBe("available")
        ModelStatus.checkRoutingScope("old-scope", ctx)
        configureModelsApi({
          source: "http",
          url: "https://account-b.invalid/catalog",
          token: "account-b",
        })
        yield* llm.text("fresh probe")
        const result = yield* prompt
          .prompt({
            sessionID: chat.id,
            agent: "build",
            model: {
              providerID: ProviderID.make("auto"),
              modelID: ModelID.make("auto"),
              candidates: ["test/test-model", "test/test-model-2"],
            },
            parts: [{ type: "text", text: "scope after completed probe" }],
          })
          .pipe(Effect.ensuring(Effect.sync(() => configureModelsApi({ source: "local" }))))
        expect(result.info.role).toBe("assistant")
        expect(probes).toBe(2)
        expect(yield* llm.calls).toBe(1)
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto recovery replaces an in-flight probe when scope changes during recovery",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          title: "Auto recovery",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const models = [
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ]
        ModelStatus.registerModels(models)
        let probes = 0
        let releaseFirst!: () => void
        let releaseSecond!: () => void
        const gates = [
          new Promise<void>((resolve) => (releaseFirst = resolve)),
          new Promise<void>((resolve) => (releaseSecond = resolve)),
        ]
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () =>
            models.map((item) => ({
              ...item,
              modelKey: ModelKey.make(item.providerID, item.modelID),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://test.invalid/v1/models",
                headers: {},
                fetchImpl: async () => {
                  probes += 1
                  await gates[Math.min(probes - 1, 1)]
                  return Response.json({ data: [{ id: "test-model" }, { id: "test-model-2" }] })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            })),
        })
        ModelStatusHealth.setChecker(ctx.directory, checker)
        ModelStatus.invalidateHealth(ctx)
        const first = yield* Effect.promise(() => checker.refresh({ all: true }))
        expect(first).toHaveLength(1)
        expect(probes).toBe(1)
        ModelStatus.checkRoutingScope("old-scope", ctx)
        configureModelsApi({
          source: "http",
          url: "https://account-b.invalid/catalog",
          token: "account-b",
        })
        setTimeout(() => {
          releaseFirst()
          releaseSecond()
        }, 100)
        yield* llm.text("scope change")
        const result = yield* prompt
          .prompt({
            sessionID: chat.id,
            agent: "build",
            model: {
              providerID: ProviderID.make("auto"),
              modelID: ModelID.make("auto"),
              candidates: ["test/test-model", "test/test-model-2"],
            },
            parts: [{ type: "text", text: "scope changed in flight" }],
          })
          .pipe(Effect.ensuring(Effect.sync(() => configureModelsApi({ source: "local" }))))
        expect(result.info.role).toBe("assistant")
        expect(probes).toBe(2)
        expect(yield* llm.calls).toBe(1)
        expect(ModelStatus.get("test::test-model")?.availability).toBe("available")
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto recovery enforces the total budget while preparing probe targets",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          title: "Auto recovery",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const models = [
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ]
        ModelStatus.registerModels(models)
        let probes = 0
        let release!: () => void
        const gate = new Promise<void>((resolve) => (release = resolve))
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () => {
            await gate
            return models.map((item) => ({
              ...item,
              modelKey: ModelKey.make(item.providerID, item.modelID),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://test.invalid/v1/models",
                headers: {},
                fetchImpl: async () => {
                  probes += 1
                  return Response.json({ data: [{ id: "test-model" }, { id: "test-model-2" }] })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            }))
          },
        })
        ModelStatusHealth.setChecker(ctx.directory, checker)
        ModelStatus.invalidateHealth(ctx)
        const started = performance.now()
        const exit = yield* prompt
          .prompt({
            sessionID: chat.id,
            agent: "build",
            model: {
              providerID: ProviderID.make("auto"),
              modelID: ModelID.make("auto"),
              candidates: ["test/test-model", "test/test-model-2"],
            },
            parts: [{ type: "text", text: "slow target preparation" }],
          })
          .pipe(Effect.exit)
        const elapsed = performance.now() - started
        expect(Exit.isFailure(exit)).toBe(true)
        expect(elapsed).toBeGreaterThanOrEqual(1300)
        expect(elapsed).toBeLessThan(3000)
        expect(yield* llm.calls).toBe(0)
        release()
        yield* Effect.sleep(50)
        expect(probes).toBe(0)
        expect(checker.inFlight()).toBe(0)
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto recovery waits for a later probe group after an earlier group fails",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          title: "Auto recovery",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const models = [
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ]
        ModelStatus.registerModels(models)
        let probes = 0
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () => [
            {
              providerID: "test",
              modelID: "test-model",
              modelKey: ModelKey.make("test", "test-model"),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://group-a.invalid/v1/models",
                headers: {},
                fetchImpl: async () => {
                  probes += 1
                  await Bun.sleep(40)
                  return new Response("boom", { status: 500 })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            },
            {
              providerID: "test",
              modelID: "test-model-2",
              modelKey: ModelKey.make("test", "test-model-2"),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://group-b.invalid/v1/models",
                headers: {},
                fetchImpl: async () => {
                  probes += 1
                  await Bun.sleep(120)
                  return Response.json({ data: [{ id: "test-model" }, { id: "test-model-2" }] })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            },
          ],
        })
        ModelStatusHealth.setChecker(ctx.directory, checker)
        ModelStatus.invalidateHealth(ctx)
        yield* llm.text("second group")
        const result = yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          parts: [{ type: "text", text: "two probe groups" }],
        })
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.modelID).toBe(ModelID.make("test-model-2"))
        expect(probes).toBe(2)
        expect(yield* llm.calls).toBe(1)
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto recovery initializes a missing health checker and stays bounded",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          title: "Auto recovery",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        ModelStatus.registerModels([
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ])
        ModelStatus.invalidateHealth(ctx)
        const started = performance.now()
        const exit = yield* prompt
          .prompt({
            sessionID: chat.id,
            agent: "build",
            model: {
              providerID: ProviderID.make("auto"),
              modelID: ModelID.make("auto"),
              candidates: ["test/test-model", "test/test-model-2"],
            },
            parts: [{ type: "text", text: "missing checker" }],
          })
          .pipe(Effect.exit)
        const elapsed = performance.now() - started
        expect(Exit.isFailure(exit)).toBe(true)
        expect(elapsed).toBeLessThan(3000)
        expect(ModelStatusHealth.getChecker(ctx.directory)).toBeDefined()
        expect(yield* llm.calls).toBe(0)
        ModelStatusHealth.stopChecker(ctx.directory)
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto recovery ignores expanded historical text files after refresh",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          title: "Auto history files",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const candidates = ["test/test-model", "test/test-model-2"]
        seedAutoHealth()
        yield* llm.text("first reply")
        const first = yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates,
          },
          parts: [
            { type: "text", text: "read this file" },
            {
              type: "file",
              mime: "text/plain",
              filename: "notes.txt",
              url: "data:text/plain;base64,aGVsbG8=",
            },
          ],
        })
        expect(first.info.role).toBe("assistant")

        const models = [
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ]
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () =>
            models.map((item) => ({
              ...item,
              modelKey: ModelKey.make(item.providerID, item.modelID),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://test.invalid/v1/models",
                headers: {},
                fetchImpl: async () => {
                  await Bun.sleep(120)
                  return Response.json({ data: [{ id: "test-model" }, { id: "test-model-2" }] })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            })),
        })
        ModelStatusHealth.setChecker(ctx.directory, checker)
        ModelStatus.invalidateHealth(ctx)
        yield* llm.text("second reply")
        const second = yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates,
          },
          parts: [{ type: "text", text: "follow up" }],
        })
        expect(second.info.role).toBe("assistant")
        expect(yield* llm.calls).toBe(2)
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto recovery refreshes probe targets after a generation change",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          title: "Auto recovery",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const models = [
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ]
        ModelStatus.registerModels(models)
        let listCalls = 0
        let oldProbes = 0
        let newProbes = 0
        const target = (url: string, probe: () => Promise<Response>) => ({
          providerID: "test",
          modelID: "test-model",
          modelKey: ModelKey.make("test", "test-model"),
          npm: "@ai-sdk/openai-compatible",
          endpoint: { url, headers: {}, fetchImpl: probe },
          requiresApiKey: false,
          hasApiKey: true,
        })
        const second = {
          providerID: "test",
          modelID: "test-model-2",
          modelKey: ModelKey.make("test", "test-model-2"),
          npm: "@ai-sdk/openai-compatible",
          endpoint: {
            url: "https://new.test/v1/models",
            headers: {},
            fetchImpl: async () => Response.json({ data: [{ id: "test-model" }, { id: "test-model-2" }] }),
          },
          requiresApiKey: false,
          hasApiKey: true,
        }
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () => {
            listCalls += 1
            if (listCalls === 1) {
              ModelStatus.invalidateHealth(ctx)
              await Bun.sleep(40)
              return [
                target("https://old.test/v1/models", async () => {
                  oldProbes += 1
                  return Response.json({ data: [{ id: "test-model" }] })
                }),
              ]
            }
            return [
              target("https://new.test/v1/models", async () => {
                newProbes += 1
                return Response.json({ data: [{ id: "test-model" }, { id: "test-model-2" }] })
              }),
              second,
            ]
          },
        })
        ModelStatusHealth.setChecker(ctx.directory, checker)
        ModelStatus.invalidateHealth(ctx)
        yield* llm.text("targets refreshed")
        const result = yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          parts: [{ type: "text", text: "target generation changed" }],
        })
        expect(result.info.role).toBe("assistant")
        expect(listCalls).toBe(2)
        expect(oldProbes).toBe(0)
        expect(newProbes).toBe(1)
        expect(yield* llm.calls).toBe(1)
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto recovery uses a ready candidate without waiting for a slow probe group",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          title: "Auto recovery",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const models = [
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ]
        ModelStatus.registerModels(models)
        let probes = 0
        let releaseSlow!: () => void
        const slowGate = new Promise<void>((resolve) => (releaseSlow = resolve))
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () => [
            {
              providerID: "test",
              modelID: "test-model",
              modelKey: ModelKey.make("test", "test-model"),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://fast.test/v1/models",
                headers: {},
                fetchImpl: async () => {
                  probes += 1
                  return Response.json({ data: [{ id: "test-model" }, { id: "test-model-2" }] })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            },
            {
              providerID: "test",
              modelID: "test-model-2",
              modelKey: ModelKey.make("test", "test-model-2"),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://slow.test/v1/models",
                headers: {},
                fetchImpl: async () => {
                  probes += 1
                  await slowGate
                  return Response.json({ data: [{ id: "test-model" }, { id: "test-model-2" }] })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            },
          ],
        })
        ModelStatusHealth.setChecker(ctx.directory, checker)
        ModelStatus.invalidateHealth(ctx)
        yield* llm.text("fast group")
        const result = yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          parts: [{ type: "text", text: "fast group ready" }],
        })
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.modelID).toBe(ModelID.make("test-model"))
        expect(probes).toBe(2)
        expect(yield* llm.calls).toBe(1)
        releaseSlow()
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto recovery ends promptly when all probe groups fail",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          title: "Auto recovery",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const models = [
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ]
        ModelStatus.registerModels(models)
        let probes = 0
        let finished = 0
        let allFinishedAt: number | undefined
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () => [
            {
              providerID: "test",
              modelID: "test-model",
              modelKey: ModelKey.make("test", "test-model"),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://fail-a.test/v1/models",
                headers: {},
                fetchImpl: async () => {
                  probes += 1
                  await Bun.sleep(10)
                  finished += 1
                  if (finished === 2) allFinishedAt = performance.now()
                  return new Response("boom", { status: 500 })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            },
            {
              providerID: "test",
              modelID: "test-model-2",
              modelKey: ModelKey.make("test", "test-model-2"),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://fail-b.test/v1/models",
                headers: {},
                fetchImpl: async () => {
                  probes += 1
                  await Bun.sleep(10)
                  finished += 1
                  if (finished === 2) allFinishedAt = performance.now()
                  return new Response("boom", { status: 500 })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            },
          ],
        })
        ModelStatusHealth.setChecker(ctx.directory, checker)
        ModelStatus.invalidateHealth(ctx)
        const started = performance.now()
        const exit = yield* prompt
          .prompt({
            sessionID: chat.id,
            agent: "build",
            model: {
              providerID: ProviderID.make("auto"),
              modelID: ModelID.make("auto"),
              candidates: ["test/test-model", "test/test-model-2"],
            },
            parts: [{ type: "text", text: "all groups fail" }],
          })
          .pipe(Effect.exit)
        const elapsed = performance.now() - started
        expect(Exit.isFailure(exit)).toBe(true)
        expect(elapsed).toBeLessThan(3000)
        expect(allFinishedAt).toBeDefined()
        expect(performance.now() - (allFinishedAt ?? started)).toBeLessThan(500)
        expect(probes).toBe(2)
        expect(yield* llm.calls).toBe(0)
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto recovery shares one probe across sessions when one waiter is cancelled",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat1 = yield* sessions.create({
          title: "Auto recovery",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const chat2 = yield* sessions.create({
          title: "Auto recovery",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const models = [
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ]
        ModelStatus.registerModels(models)
        let probes = 0
        let releaseProbe!: () => void
        let signalProbe!: () => void
        const probeGate = new Promise<void>((resolve) => (releaseProbe = resolve))
        const probeStarted = new Promise<void>((resolve) => (signalProbe = resolve))
        let waitCalls = 0
        let signalWaits!: () => void
        const bothWaiting = new Promise<void>((resolve) => (signalWaits = resolve))
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () =>
            models.map((item) => ({
              ...item,
              modelKey: ModelKey.make(item.providerID, item.modelID),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://shared.test/v1/models",
                headers: {},
                fetchImpl: async () => {
                  probes += 1
                  signalProbe()
                  await probeGate
                  return Response.json({ data: [{ id: "test-model" }, { id: "test-model-2" }] })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            })),
        })
        const waitForTasks = checker.waitForTasks
        checker.waitForTasks = (...args) => {
          waitCalls += 1
          if (waitCalls >= 2) signalWaits()
          return waitForTasks(...args)
        }
        ModelStatusHealth.setChecker(ctx.directory, checker)
        ModelStatus.invalidateHealth(ctx)
        yield* llm.text("shared probe")
        const send = (sessionID: SessionID) =>
          prompt.prompt({
            sessionID,
            agent: "build",
            model: {
              providerID: ProviderID.make("auto"),
              modelID: ModelID.make("auto"),
              candidates: ["test/test-model", "test/test-model-2"],
            },
            parts: [{ type: "text", text: "shared probe" }],
          })
        const fiber1 = yield* send(chat1.id).pipe(Effect.forkChild)
        const fiber2 = yield* send(chat2.id).pipe(Effect.forkChild)
        yield* Effect.promise(() => probeStarted)
        yield* Effect.promise(() => bothWaiting)
        yield* prompt.cancel(chat1.id)
        releaseProbe()
        const result2 = yield* Fiber.join(fiber2)
        yield* Fiber.await(fiber1)
        expect(result2.info.role).toBe("assistant")
        expect(probes).toBe(1)
        expect(yield* llm.calls).toBe(1)
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto recovery adopts a replaced probe task from a newer generation",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const ctx = yield* InstanceState.context
        const chat = yield* sessions.create({
          title: "Auto recovery",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const models = [
          { providerID: "test", modelID: "test-model" },
          { providerID: "test", modelID: "test-model-2" },
        ]
        ModelStatus.registerModels(models)
        let probes = 0
        let releaseReplacement!: () => void
        let signalReplacement!: () => void
        let signalFirstProbe!: () => void
        const replacementGate = new Promise<void>((resolve) => (releaseReplacement = resolve))
        const replacementStarted = new Promise<void>((resolve) => (signalReplacement = resolve))
        const firstProbeStarted = new Promise<void>((resolve) => (signalFirstProbe = resolve))
        const checker = ModelStatusHealth.createChecker({
          ctx,
          listTargets: async () =>
            models.map((item) => ({
              ...item,
              modelKey: ModelKey.make(item.providerID, item.modelID),
              npm: "@ai-sdk/openai-compatible",
              endpoint: {
                url: "https://replace.test/v1/models",
                headers: {},
                fetchImpl: async (_url, init) => {
                  probes += 1
                  if (probes === 1) {
                    signalFirstProbe()
                    await new Promise<void>((_resolve, reject) => {
                      const signal = init?.signal
                      const onAbort = () => reject(new Error("aborted"))
                      if (signal?.aborted) return onAbort()
                      signal?.addEventListener("abort", onAbort, { once: true })
                    })
                  }
                  signalReplacement()
                  await replacementGate
                  return Response.json({ data: [{ id: "test-model" }, { id: "test-model-2" }] })
                },
              },
              requiresApiKey: false,
              hasApiKey: true,
            })),
        })
        ModelStatusHealth.setChecker(ctx.directory, checker)
        ModelStatus.invalidateHealth(ctx)
        void firstProbeStarted
          .then(() => {
            ModelStatus.invalidateHealth(ctx)
            void checker.refresh({ all: true }).catch(() => undefined)
            return replacementStarted
          })
          .then(() => releaseReplacement())
        yield* llm.text("replacement")
        const result = yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          parts: [{ type: "text", text: "probe replaced during recovery" }],
        })
        expect(result.info.role).toBe("assistant")
        expect(probes).toBe(2)
        expect(yield* llm.calls).toBe(1)
        checker.stop()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "explicit empty Auto candidates never fall back to history",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model"],
          },
          noReply: true,
          parts: [{ type: "text", text: "earlier auto turn" }],
        })
        const exit = yield* prompt
          .command({
            sessionID: chat.id,
            command: "init",
            arguments: "",
            model: "auto/auto",
            candidates: [],
          })
          .pipe(Effect.exit)

        expect(Exit.isFailure(exit)).toBe(true)
        if (!Exit.isFailure(exit)) return
        const error = Cause.squash(exit.cause)
        expect(error).toBeInstanceOf(Error)
        if (error instanceof Error) expect(error.message).toBe(EMPTY_CANDIDATES_MESSAGE)
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "manual command models ignore Auto candidates",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* llm.text("manual done")

        const result = yield* prompt.command({
          sessionID: chat.id,
          command: "init",
          arguments: "",
          model: "test/test-model-2",
          candidates: ["test/test-model"],
        })

        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.modelID).toBe(ModelID.make("test-model-2"))
        const msgs = yield* sessions.messages({ sessionID: chat.id })
        const user = msgs.findLast((item) => item.info.role === "user")
        expect(user?.info.role).toBe("user")
        if (user?.info.role === "user") expect(user.info.model.candidates).toBeUndefined()
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "command-configured concrete model keeps priority over Auto candidates",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* llm.text("fixed done")

        const result = yield* prompt.command({
          sessionID: chat.id,
          command: "fixed",
          arguments: "",
          model: "auto/auto",
          candidates: ["test/test-model"],
        })

        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.modelID).toBe(ModelID.make("test-model-2"))
        const msgs = yield* sessions.messages({ sessionID: chat.id })
        const user = msgs.findLast((item) => item.info.role === "user")
        expect(user?.info.role).toBe("user")
        if (user?.info.role === "user") expect(user.info.model.candidates).toBeUndefined()
      }),
      {
        git: true,
        config: (url) => ({
          ...autoCfg(url),
          command: {
            fixed: { template: "fixed model", agent: "build", model: "test/test-model-2" },
          },
        }),
      },
    ),
  30_000,
)

it.live(
  "agent-configured concrete model keeps priority over Auto candidates",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* llm.text("agent done")

        const result = yield* prompt.command({
          sessionID: chat.id,
          command: "agentcmd",
          arguments: "",
          model: "auto/auto",
          candidates: ["test/test-model"],
        })

        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.modelID).toBe(ModelID.make("test-model-2"))
        const msgs = yield* sessions.messages({ sessionID: chat.id })
        const user = msgs.findLast((item) => item.info.role === "user")
        expect(user?.info.role).toBe("user")
        if (user?.info.role === "user") expect(user.info.model.candidates).toBeUndefined()
      }),
      {
        git: true,
        config: (url) => ({
          ...autoCfg(url),
          agent: {
            fixed_agent: { model: "test/test-model-2", mode: "primary" },
          },
          command: {
            agentcmd: { template: "agent model", agent: "fixed_agent" },
          },
        }),
      },
    ),
  30_000,
)

it.live(
  "Auto subtask command resolves candidates for parent and child Auto agents",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        seedAutoHealth()
        yield* llm.text("child result")
        yield* llm.text("parent result")

        const result = yield* prompt.command({
          sessionID: chat.id,
          command: "subtaskcmd",
          arguments: "inspect",
          model: "auto/auto",
          candidates: ["test/test-model"],
        })

        expect(result.info.role).toBe("assistant")
        const children = yield* sessions.children(chat.id)
        expect(children.length).toBeGreaterThan(0)
        for (const child of children) {
          const msgs = yield* sessions.messages({ sessionID: child.id })
          const user = msgs.findLast((item) => item.info.role === "user")
          if (user?.info.role === "user") {
            expect(user.info.model.providerID).toBe(ProviderID.make("auto"))
            expect(user.info.model.candidates).toEqual(["test/test-model"])
          }
        }
      }),
      {
        git: true,
        config: (url) => ({
          ...autoCfg(url),
          agent: {
            general: { mode: "subagent", model: "auto/auto" },
          },
          command: {
            subtaskcmd: { template: "delegate: $ARGUMENTS", agent: "general", subtask: true },
          },
        }),
      },
    ),
  30_000,
)

it.live(
  "Auto parent command can run a concrete-model subtask agent",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        seedAutoHealth()
        yield* llm.text("child result")
        yield* llm.text("parent result")

        const result = yield* prompt.command({
          sessionID: chat.id,
          command: "subtaskfixed",
          arguments: "inspect",
          model: "auto/auto",
          candidates: ["test/test-model"],
        })

        expect(result.info.role).toBe("assistant")
        const msgs = yield* sessions.messages({ sessionID: chat.id })
        const parentUser = msgs.findLast((item) => item.info.role === "user")
        if (parentUser?.info.role === "user") {
          expect(parentUser.info.model.providerID).toBe(ProviderID.make("auto"))
          expect(parentUser.info.model.candidates).toEqual(["test/test-model"])
        }
        const children = yield* sessions.children(chat.id)
        expect(children.length).toBeGreaterThan(0)
        for (const child of children) {
          const childMsgs = yield* sessions.messages({ sessionID: child.id })
          const user = childMsgs.findLast((item) => item.info.role === "user")
          if (user?.info.role === "user") {
            expect(user.info.model.providerID).toBe(ProviderID.make("test"))
            expect(user.info.model.modelID).toBe(ModelID.make("test-model-2"))
          }
        }
      }),
      {
        git: true,
        config: (url) => ({
          ...autoCfg(url),
          command: {
            subtaskfixed: {
              template: "delegate: $ARGUMENTS",
              agent: "general",
              model: "test/test-model-2",
              subtask: true,
            },
          },
        }),
      },
    ),
  30_000,
)

it.live(
  "Auto compact and summarize commands carry request candidates and variant",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        for (const command of ["compact", "summarize"] as const) {
          const chat = yield* sessions.create({
            permission: [{ permission: "*", pattern: "*", action: "allow" }],
          })
          yield* seed(chat.id, { finish: "stop" })
          seedAutoHealth()
          yield* llm.text(compactionSummary)

          const result = yield* prompt.command({
            sessionID: chat.id,
            command,
            arguments: "",
            model: "auto/auto",
            candidates: ["test/test-model"],
            variant: "high",
          })

          expect(result.info.role).toBe("assistant")
          const msgs = yield* sessions.messages({ sessionID: chat.id })
          const part = compactedPart(msgs)
          const parent = msgs.find((item) => item.info.role === "user" && item.parts.includes(part!))
          expect(parent?.info.role).toBe("user")
          if (parent?.info.role === "user") {
            expect(parent.info.model.providerID).toBe(ProviderID.make("auto"))
            expect(parent.info.model.candidates).toEqual(["test/test-model"])
            expect(parent.info.model.variant).toBe("high")
          }
        }
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "explicit Auto candidates avoid the history candidate query",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        seedAutoHealth()
        const autoQueries = yield* trackAutoCandidateQueries(sessions)

        yield* llm.text("explicit done")
        yield* prompt.command({
          sessionID: chat.id,
          command: "init",
          arguments: "",
          model: "auto/auto",
          candidates: ["test/test-model"],
        })
        expect(autoQueries).toEqual([])

        const empty = yield* prompt
          .command({
            sessionID: chat.id,
            command: "init",
            arguments: "",
            model: "auto/auto",
            candidates: [],
          })
          .pipe(Effect.exit)
        expect(Exit.isFailure(empty)).toBe(true)
        expect(autoQueries).toEqual([])

        yield* llm.text("legacy done")
        yield* prompt.command({
          sessionID: chat.id,
          command: "init",
          arguments: "",
          model: "auto/auto",
        })
        expect(autoQueries).toHaveLength(1)
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "manual requests pass Auto candidates to configured command and agent models",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const autoQueries = yield* trackAutoCandidateQueries(sessions)
        seedAutoHealth()

        const commandSession = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: commandSession.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model-2"],
          },
          noReply: true,
          parts: [{ type: "text", text: "earlier hidden Auto scope" }],
        })
        yield* llm.text("command auto done")
        const commandResult = yield* prompt.command({
          sessionID: commandSession.id,
          command: "autocmd",
          arguments: "",
          model: "test/test-model-2",
          autoCandidates: ["test/test-model"],
        })
        expect(commandResult.info.role).toBe("assistant")
        if (commandResult.info.role === "assistant") {
          expect(commandResult.info.providerID).toBe(ProviderID.make("test"))
          expect(commandResult.info.modelID).toBe(ModelID.make("test-model"))
        }
        const commandMsgs = yield* sessions.messages({ sessionID: commandSession.id })
        const commandUser = commandMsgs.findLast((item) => item.info.role === "user")
        expect(commandUser?.info.role).toBe("user")
        if (commandUser?.info.role === "user") {
          expect(commandUser.info.model.providerID).toBe(ProviderID.make("auto"))
          expect(commandUser.info.model.candidates).toEqual(["test/test-model"])
          expect(commandUser.info.model.autoCandidates).toEqual(["test/test-model"])
        }

        const agentSession = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* llm.text("agent auto done")
        const agentResult = yield* prompt.command({
          sessionID: agentSession.id,
          command: "autoagentcmd",
          arguments: "",
          model: "test/test-model-2",
          autoCandidates: ["test/test-model"],
        })
        expect(agentResult.info.role).toBe("assistant")
        if (agentResult.info.role === "assistant") {
          expect(agentResult.info.providerID).toBe(ProviderID.make("test"))
          expect(agentResult.info.modelID).toBe(ModelID.make("test-model"))
        }
        expect(autoQueries).toEqual([])
      }),
      {
        git: true,
        config: (url) => ({
          ...autoCfg(url),
          agent: {
            auto_agent: { mode: "primary", model: "auto/auto" },
          },
          command: {
            autocmd: { template: "command auto", agent: "build", model: "auto/auto" },
            autoagentcmd: { template: "agent auto", agent: "auto_agent" },
          },
        }),
      },
    ),
  30_000,
)

it.live(
  "manual requests fail closed when configured Auto commands lack a candidate scope",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service

        const fresh = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const missing = yield* prompt
          .command({
            sessionID: fresh.id,
            command: "autocmd",
            arguments: "",
            model: "test/test-model-2",
          })
          .pipe(Effect.exit)
        expect(Exit.isFailure(missing)).toBe(true)
        if (Exit.isFailure(missing)) {
          const error = Cause.squash(missing.cause)
          expect(error).toBeInstanceOf(Error)
          if (error instanceof Error) expect(error.message).toBe(MISSING_CANDIDATES_MESSAGE)
        }
        expect(yield* sessions.messages({ sessionID: fresh.id })).toHaveLength(0)

        const historical = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: historical.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model"],
          },
          noReply: true,
          parts: [{ type: "text", text: "earlier auto turn" }],
        })
        const before = yield* sessions.messages({ sessionID: historical.id })
        const empty = yield* prompt
          .command({
            sessionID: historical.id,
            command: "autocmd",
            arguments: "",
            model: "test/test-model-2",
            autoCandidates: [],
          })
          .pipe(Effect.exit)
        expect(Exit.isFailure(empty)).toBe(true)
        if (Exit.isFailure(empty)) {
          const error = Cause.squash(empty.cause)
          expect(error).toBeInstanceOf(Error)
          if (error instanceof Error) expect(error.message).toBe(EMPTY_CANDIDATES_MESSAGE)
        }
        const after = yield* sessions.messages({ sessionID: historical.id })
        expect(after).toHaveLength(before.length)
      }),
      {
        git: true,
        config: (url) => ({
          ...autoCfg(url),
          command: {
            autocmd: { template: "command auto", agent: "build", model: "auto/auto" },
          },
        }),
      },
    ),
  30_000,
)

it.live(
  "manual requests pass Auto candidates through subtask parts to Auto child agents",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const autoQueries = yield* trackAutoCandidateQueries(sessions)
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        seedAutoHealth()
        yield* llm.text("child result")
        yield* llm.text("parent result")

        const result = yield* prompt.command({
          sessionID: chat.id,
          command: "subtaskcmd",
          arguments: "inspect",
          model: "test/test-model-2",
          autoCandidates: ["test/test-model"],
        })

        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.modelID).toBe(ModelID.make("test-model-2"))
        const msgs = yield* sessions.messages({ sessionID: chat.id })
        const parentUser = msgs.find(
          (item) => item.info.role === "user" && item.parts.some((part) => part.type === "subtask"),
        )
        expect(parentUser?.info.role).toBe("user")
        if (parentUser?.info.role === "user") {
          expect(parentUser.info.model.providerID).toBe(ProviderID.make("test"))
          expect(parentUser.info.model.modelID).toBe(ModelID.make("test-model-2"))
          expect(parentUser.info.model.candidates).toBeUndefined()
          expect(parentUser.info.model.autoCandidates).toEqual(["test/test-model"])
          const part = parentUser.parts.find((item) => item.type === "subtask")
          expect(part?.autoCandidates).toEqual(["test/test-model"])
        }
        const children = yield* sessions.children(chat.id)
        expect(children).toHaveLength(1)
        for (const child of children) {
          const childMsgs = yield* sessions.messages({ sessionID: child.id })
          const childUser = childMsgs.findLast((item) => item.info.role === "user")
          expect(childUser?.info.role).toBe("user")
          if (childUser?.info.role === "user") {
            expect(childUser.info.model.providerID).toBe(ProviderID.make("auto"))
            expect(childUser.info.model.candidates).toEqual(["test/test-model"])
            expect(childUser.info.model.autoCandidates).toEqual(["test/test-model"])
          }
        }
        expect(autoQueries).toEqual([])
      }),
      {
        git: true,
        config: (url) => ({
          ...autoCfg(url),
          agent: {
            general: { mode: "subagent", model: "auto/auto" },
          },
          command: {
            subtaskcmd: { template: "delegate: $ARGUMENTS", agent: "general", subtask: true },
          },
        }),
      },
    ),
  30_000,
)

it.live(
  "manual subtask dispatch propagates recovery eligibility to the child",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* llm.push(reply().text("child partial").streamError("connection reset"))
        yield* llm.text("child continued\n<!-- octo-recovery-status: complete -->")
        yield* llm.text("parent result")

        const result = yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: ref,
          extra: { octoInteraction: "manual" },
          parts: [
            {
              type: "subtask",
              agent: "general",
              description: "delegate inspection",
              prompt: "inspect the code",
              model: ref,
            },
          ],
        })

        expect(result.info.role).toBe("assistant")
        expect(yield* llm.calls).toBe(3)
        const children = yield* sessions.children(chat.id)
        expect(children).toHaveLength(1)
        const childText = (yield* sessions.messages({ sessionID: children[0]!.id }))
          .filter((message) => message.info.role === "assistant")
          .flatMap((message) => message.parts)
          .filter((part): part is MessageV2.TextPart => part.type === "text")
          .map((part) => part.text)
          .join("")
        expect(childText).toContain("child partial")
        expect(childText).toContain("child continued")
        expect(childText).not.toContain("octo-recovery-status")
      }),
      { git: true, config: (url) => providerCfg(url) },
    ),
  30_000,
)

it.live(
  "Auto snapshots survive a manual subtask model and reach a nested Auto grandchild",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const autoQueries = yield* trackAutoCandidateQueries(sessions)
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        seedAutoHealth()
        const marker = "grandchild-only-marker"
        yield* llm.toolMatch((hit) => hit.body.model === "test-model-2", "task", {
          description: "grandchild work",
          prompt: marker,
          subagent_type: "auto_agent",
        })
        yield* llm.textMatch(
          (hit) => hit.body.model === "test-model" && JSON.stringify(hit.body).includes(marker),
          "grandchild result",
        )
        yield* llm.textMatch((hit) => hit.body.model === "test-model-2", "child result")
        yield* llm.textMatch(
          (hit) => hit.body.model === "test-model" && !JSON.stringify(hit.body).includes(marker),
          "parent result",
        )

        const result = yield* prompt.command({
          sessionID: chat.id,
          command: "nestedcmd",
          arguments: "inspect",
          model: "auto/auto",
          candidates: ["test/test-model"],
        })
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.modelID).toBe(ModelID.make("test-model"))

        const parentMsgs = yield* sessions.messages({ sessionID: chat.id })
        const parentUser = parentMsgs.findLast((item) => item.info.role === "user")
        expect(parentUser?.info.role).toBe("user")
        if (parentUser?.info.role === "user") {
          expect(parentUser.info.model.providerID).toBe(ProviderID.make("auto"))
          expect(parentUser.info.model.candidates).toEqual(["test/test-model"])
          expect(parentUser.info.model.autoCandidates).toEqual(["test/test-model"])
        }

        const children = yield* sessions.children(chat.id)
        expect(children).toHaveLength(1)
        const child = children[0]!
        const childMsgs = yield* sessions.messages({ sessionID: child.id })
        const childUser = childMsgs.findLast((item) => item.info.role === "user")
        expect(childUser?.info.role).toBe("user")
        if (childUser?.info.role === "user") {
          expect(childUser.info.model.providerID).toBe(ProviderID.make("test"))
          expect(childUser.info.model.modelID).toBe(ModelID.make("test-model-2"))
          expect(childUser.info.model.candidates).toBeUndefined()
          expect(childUser.info.model.autoCandidates).toEqual(["test/test-model"])
        }
        const childAssistant = childMsgs.findLast(
          (item) => item.info.role === "assistant" && item.parts.some((part) => part.type === "text" && part.text === "child result"),
        )
        expect(childAssistant?.parts.some((part) => part.type === "text" && part.text === "child result")).toBe(true)

        const grandchildren = yield* sessions.children(child.id)
        expect(grandchildren).toHaveLength(1)
        const grandchildMsgs = yield* sessions.messages({ sessionID: grandchildren[0]!.id })
        const grandchildUser = grandchildMsgs.findLast((item) => item.info.role === "user")
        expect(grandchildUser?.info.role).toBe("user")
        if (grandchildUser?.info.role === "user") {
          expect(grandchildUser.info.model.providerID).toBe(ProviderID.make("auto"))
          expect(grandchildUser.info.model.candidates).toEqual(["test/test-model"])
          expect(grandchildUser.info.model.autoCandidates).toEqual(["test/test-model"])
        }
        expect(
          grandchildMsgs.some(
            (item) =>
              item.info.role === "assistant" &&
              item.info.providerID === ProviderID.make("test") &&
              item.info.modelID === ModelID.make("test-model") &&
              item.parts.some((part) => part.type === "text" && part.text === "grandchild result"),
          ),
        ).toBe(true)
        const inputs = yield* llm.inputs
        expect(inputs.some((body) => body.model === "test-model" && JSON.stringify(body).includes(marker))).toBe(true)
        expect(autoQueries).toEqual([])
      }),
      {
        git: true,
        config: (url) => ({
          ...autoCfg(url),
          agent: {
            manual_sub: { mode: "subagent", model: "test/test-model-2" },
            auto_agent: { mode: "subagent", model: "auto/auto" },
          },
          command: {
            nestedcmd: { template: "delegate: $ARGUMENTS", agent: "manual_sub", subtask: true },
          },
        }),
      },
    ),
  30_000,
)

it.live(
  "a later request does not rewrite an earlier request's Auto candidate snapshot",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test-model-2") },
          autoCandidates: ["test/test-model"],
          noReply: true,
          parts: [{ type: "text", text: "first request" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test-model-2") },
          autoCandidates: ["test/test-model-2"],
          noReply: true,
          parts: [{ type: "text", text: "second request" }],
        })
        const msgs = yield* sessions.messages({ sessionID: chat.id })
        const users = msgs.filter((item) => item.info.role === "user")
        expect(users).toHaveLength(2)
        const first = users[0]?.info
        const second = users[1]?.info
        expect(first?.role).toBe("user")
        expect(second?.role).toBe("user")
        if (first?.role === "user" && second?.role === "user") {
          expect(first.model.candidates).toBeUndefined()
          expect(first.model.autoCandidates).toEqual(["test/test-model"])
          expect(second.model.candidates).toBeUndefined()
          expect(second.model.autoCandidates).toEqual(["test/test-model-2"])
        }
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "concurrent Auto requests keep independent candidate scopes",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const first = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const second = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        seedAutoHealth()
        yield* llm.textMatch((hit) => hit.body.model === "test-model", "first done")
        yield* llm.textMatch((hit) => hit.body.model === "test-model-2", "second done")
        yield* Effect.all(
          [
            prompt.prompt({
              sessionID: first.id,
              agent: "build",
              model: {
                providerID: ProviderID.make("auto"),
                modelID: ModelID.make("auto"),
                candidates: ["test/test-model"],
              },
              parts: [{ type: "text", text: "first concurrent request" }],
            }),
            prompt.prompt({
              sessionID: second.id,
              agent: "build",
              model: {
                providerID: ProviderID.make("auto"),
                modelID: ModelID.make("auto"),
                candidates: ["test/test-model-2"],
              },
              parts: [{ type: "text", text: "second concurrent request" }],
            }),
          ],
          { concurrency: "unbounded" },
        )
        const firstMsgs = yield* sessions.messages({ sessionID: first.id })
        const secondMsgs = yield* sessions.messages({ sessionID: second.id })
        const firstUser = firstMsgs.findLast((item) => item.info.role === "user")
        const secondUser = secondMsgs.findLast((item) => item.info.role === "user")
        if (firstUser?.info.role === "user") {
          expect(firstUser.info.model.candidates).toEqual(["test/test-model"])
          expect(firstUser.info.model.autoCandidates).toEqual(["test/test-model"])
        }
        if (secondUser?.info.role === "user") {
          expect(secondUser.info.model.candidates).toEqual(["test/test-model-2"])
          expect(secondUser.info.model.autoCandidates).toEqual(["test/test-model-2"])
        }
        const firstAssistant = firstMsgs.findLast((item) => item.info.role === "assistant")
        const secondAssistant = secondMsgs.findLast((item) => item.info.role === "assistant")
        if (firstAssistant?.info.role === "assistant") expect(firstAssistant.info.modelID).toBe(ModelID.make("test-model"))
        if (secondAssistant?.info.role === "assistant") {
          expect(secondAssistant.info.modelID).toBe(ModelID.make("test-model-2"))
        }
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto compact validates candidates before creating a compaction message",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const status = yield* SessionStatus.Service

        const missing = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* seed(missing.id, { finish: "stop" })
        const missingBefore = yield* sessions.messages({ sessionID: missing.id })
        const missingExit = yield* prompt
          .command({ sessionID: missing.id, command: "compact", arguments: "", model: "auto/auto" })
          .pipe(Effect.exit)
        expect(Exit.isFailure(missingExit)).toBe(true)
        if (Exit.isFailure(missingExit)) {
          const error = Cause.squash(missingExit.cause)
          expect(error).toBeInstanceOf(Error)
          if (error instanceof Error) expect(error.message).toBe(MISSING_CANDIDATES_MESSAGE)
        }
        const missingAfter = yield* sessions.messages({ sessionID: missing.id })
        expect(missingAfter).toHaveLength(missingBefore.length)
        expect(compactedPart(missingAfter)).toBeUndefined()
        expect((yield* status.get(missing.id)).type).toBe("idle")
        yield* prompt.prompt({
          sessionID: missing.id,
          agent: "build",
          model: ref,
          noReply: true,
          parts: [{ type: "text", text: "still usable after compact failure" }],
        })
        expect((yield* sessions.messages({ sessionID: missing.id })).length).toBe(missingBefore.length + 1)

        const empty = yield* sessions.create({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* seed(empty.id, { finish: "stop" })
        yield* prompt.prompt({
          sessionID: empty.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model"],
          },
          noReply: true,
          parts: [{ type: "text", text: "valid Auto history" }],
        })
        const emptyBefore = yield* sessions.messages({ sessionID: empty.id })
        const emptyExit = yield* prompt
          .command({
            sessionID: empty.id,
            command: "compact",
            arguments: "",
            model: "auto/auto",
            candidates: [],
          })
          .pipe(Effect.exit)
        expect(Exit.isFailure(emptyExit)).toBe(true)
        if (Exit.isFailure(emptyExit)) {
          const error = Cause.squash(emptyExit.cause)
          expect(error).toBeInstanceOf(Error)
          if (error instanceof Error) expect(error.message).toBe(EMPTY_CANDIDATES_MESSAGE)
        }
        const emptyAfter = yield* sessions.messages({ sessionID: empty.id })
        expect(emptyAfter).toHaveLength(emptyBefore.length)
        expect(compactedPart(emptyAfter)).toBeUndefined()
        expect((yield* status.get(empty.id)).type).toBe("idle")
        yield* prompt.prompt({
          sessionID: empty.id,
          agent: "build",
          model: ref,
          noReply: true,
          parts: [{ type: "text", text: "still usable after empty candidates" }],
        })
        expect((yield* sessions.messages({ sessionID: empty.id })).length).toBe(emptyBefore.length + 1)
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

// 保留名冲突降级:MCP key 撞上元工具名 search_tools → 本次请求整体回到 flag-off 形态:
// 全局 defer 失效(bash 直传)、元工具不创建、公告不注入,撞名 MCP 工具本身走既有直传分支
// (其 wire description 与元工具的可区分:元工具 description 引用 <available-deferred-tools>)。
itMcpCollide.live(
  "tool search degrades when an MCP tool collides with a reserved meta-tool name",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        yield* withToolSearch(
          Effect.gen(function* () {
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service
            const chat = yield* sessions.create({
              title: "Tool search collide",
              permission: [{ permission: "*", pattern: "*", action: "allow" }],
            })
            yield* prompt.prompt({
              sessionID: chat.id,
              agent: "octo_make",
              model: ref,
              noReply: true,
              parts: [{ type: "text", text: "run a shell command" }],
            })
            yield* llm.text("ok")

            const result = yield* prompt.loop({ sessionID: chat.id })
            expect(result.info.role).toBe("assistant")

            const inputs = yield* llm.inputs
            const request: Record<string, unknown> = inputs[0] ?? {}
            const tools = (request["tools"] ?? []) as any[]
            const nameOf = (entry: any) => String(entry?.function?.name ?? entry?.name ?? "")
            const names = tools.map(nameOf)
            // 降级 = 回到 flag-off 形态:bash 直传(基础工具常态,不足以证明降级,见下)
            expect(names).toContain("bash")
            // 元工具未创建(execute_tool 无 MCP 撞名,出现即元工具泄漏)
            expect(names).not.toContain("execute_tool")
            // 撞名 MCP 工具走直传;出现的 search_tools 是 MCP 那把,不是元工具
            const collide = tools.find((entry) => nameOf(entry) === "search_tools")
            expect(String(collide?.function?.description ?? collide?.description ?? "")).not.toContain(
              "<available-deferred-tools>",
            )
            // 普通 MCP 工具同样直传(非降级时 MCP 应 defer——这才是降级的证据)
            expect(names).toContain("testfixture_probe")

            const system = JSON.stringify(
              ((request["messages"] ?? []) as any[]).find((message) => message?.role === "system"),
            )
            expect(system).not.toContain("<available-deferred-tools>")
          }),
        )
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live("stream-incomplete tool history is replayed on the next user turn without re-executing the tool", () =>
  provideTmpdirServer(
    ({ dir, llm }) =>
      Effect.gen(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const provider = yield* ProviderSvc.Service
        const session = yield* sessions.create({
          title: "Stream incomplete history",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        const file = path.join(dir, "stream-incomplete-history.txt")
        const gate = defer<void>()
        const args = JSON.stringify({ filePath: file, content: "written once" })
        yield* llm.push(
          raw({
            head: [
              {
                id: "chatcmpl-history",
                object: "chat.completion.chunk",
                choices: [{ delta: { role: "assistant" } }],
              },
              {
                id: "chatcmpl-history",
                object: "chat.completion.chunk",
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_history_write",
                          type: "function",
                          function: { name: "write", arguments: "" },
                        },
                      ],
                    },
                  },
                ],
              },
              {
                id: "chatcmpl-history",
                object: "chat.completion.chunk",
                choices: [
                  {
                    delta: {
                      tool_calls: [{ index: 0, function: { arguments: args } }],
                    },
                  },
                ],
              },
            ],
            wait: gate.promise,
          }),
        )

        yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "write the file" }],
        })
        const run = yield* prompt.loop({ sessionID: session.id }).pipe(Effect.forkChild)

        const completed = yield* Effect.gen(function* () {
          for (let i = 0; i < 1000; i++) {
            const msgs = yield* MessageV2.filterCompactedEffect(session.id)
            if (
              msgs.some((msg) =>
                msg.parts.some((part) => part.type === "tool" && part.state.status === "completed"),
              )
            )
              return true
            yield* Effect.sleep("10 millis")
          }
          return false
        })
        expect(completed).toBe(true)
        gate.resolve()

        const first = yield* Fiber.await(run)
        expect(Exit.isSuccess(first)).toBe(true)
        if (!Exit.isSuccess(first)) return
        const result = first.value
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.error?.name).toBe("StreamIncompleteError")
        expect(yield* Effect.promise(() => Bun.file(file).text())).toBe("written once")

        const msgs = yield* MessageV2.filterCompactedEffect(session.id)
        const assistant = msgs.find((msg) => msg.info.role === "assistant")
        const tool = assistant?.parts.find((part): part is MessageV2.ToolPart => part.type === "tool")
        expect(tool?.state.status).toBe("completed")
        expect(tool?.state.status === "completed" ? tool.state.output : "").toContain("Wrote file successfully")

        const mdl = yield* provider.getModel(ref.providerID, ref.modelID)
        const history = yield* MessageV2.toModelMessagesEffect(msgs, mdl)
        expect(JSON.stringify(history)).toContain("call_history_write")
        expect(history.some((msg) => msg.role === "tool")).toBe(true)

        yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "continue" }],
        })
        yield* llm.text("continued")
        const second = yield* prompt.loop({ sessionID: session.id })
        expect(second.info.role).toBe("assistant")
        if (second.info.role === "assistant") {
          expect(second.parts.some((part) => part.type === "text" && part.text === "continued")).toBe(true)
        }

        const hits = yield* llm.hits
        expect(hits).toHaveLength(2)
        const secondBody = JSON.stringify(hits[1].body)
        expect(secondBody).toContain("call_history_write")
        expect(secondBody).toContain('"role":"tool"')

        const after = yield* MessageV2.filterCompactedEffect(session.id)
        expect(after.flatMap((msg) => msg.parts).filter((part) => part.type === "tool")).toHaveLength(1)
      }),
    // legacy 形态:关闭流断开自动续跑,保留「断流终态+下一轮回放」的旧用例语义
    { git: true, config: (url) => ({ ...copilotCfg(url), experimental: { autoContinue: false } }) },
  ),
  60_000,
)


itEOF.live("natural EOF without final finish cannot bypass the retry budget through the prompt loop", () =>
  provideTmpdirServer(
    ({ llm }) =>
      Effect.gen(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "EOF retry budget",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "hello" }],
        })

        const result = yield* prompt.loop({ sessionID: chat.id })

        expect(eofCalls).toBe(2)
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.error?.name).toBe("StreamIncompleteError")
      }),
    { git: true, config: providerCfg },
  ),
  30_000,
)


it.live(
  "manual continue after partial APIError reuses completed tool result and partial text",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ dir, llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        yield* Effect.promise(() => Bun.write(path.join(dir, "result.txt"), "hello"))
        const chat = yield* sessions.create({
          title: "Continue manual",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "inspect the file" }],
        })
        const sessionID = chat.id
        yield* llm.push(reply().text("partial before tool").tool("glob", { pattern: "**/*.txt" }).item())
        yield* llm.error(503, { error: { message: "upstream unavailable" } })
        yield* llm.error(503, { error: { message: "upstream unavailable" } })
        yield* llm.error(503, { error: { message: "upstream unavailable" } })
        const first = yield* prompt.loop({ sessionID })
        const stored = yield* sessions.messages({ sessionID })
        expect(first.info.role).toBe("assistant")
        if (first.info.role === "assistant") expect(first.info.error?.name).toBe("APIError")
        expect(SessionContinue.resumable(stored)).toBe(true)
        yield* llm.text("continued")
        yield* prompt.loop({ sessionID })
        const continued = (yield* llm.hits).find((hit) => JSON.stringify(hit.body).includes("partial before tool"))
        expect(continued).toBeDefined()
        const wire = (continued!.body.messages ?? []) as Array<Record<string, unknown>>
        const serialized = JSON.stringify(wire)
        expect(serialized.match(/partial before tool/g)?.length ?? 0).toBe(1)
        const toolCall = wire.find((message) => message.role === "assistant" && Array.isArray(message.tool_calls))
        const toolResult = wire.find((message) => message.role === "tool")
        expect(toolCall).toBeDefined()
        expect(toolResult).toBeDefined()
        const calls = toolCall?.tool_calls as Array<{ id?: string }> | undefined
        expect(toolResult?.tool_call_id).toBe(calls?.[0]?.id)
        expect(yield* llm.calls).toBe(5)
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

for (const agent of ["octo_make", "octo_insight"]) {
  itReset.live(
    `Direct recovery resumes after automatic reconnect for ${agent}`,
    () =>
      provideTmpdirServer(
        Effect.fnUntraced(function* ({ llm }) {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service
          const chat = yield* sessions.create({ title: "Automatic reset" })
          yield* llm.text("continued")
          yield* prompt.prompt({
            sessionID: chat.id,
            agent,
            model: ref,
            parts: [{ type: "text", text: "prepare a report" }],
          })
          expect(yield* llm.calls).toBe(1)
          const wire = JSON.stringify((yield* llm.hits)[0].body.messages)
          expect(wire).toContain("before reset")
          expect(wire).toContain("流式连接被重置")
          expect(wire).not.toContain("请先简要分析该错误的原因")
        }),
        { git: true, config: providerCfg },
      ),
    30_000,
  )
}

it.live(
  "Direct recovery uses structured evidence and preserves the original turn",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const reset = { failureCategory: "connection_reset" }
        const cases = [
          { agent: "octo_insight", metadata: reset, notice: "流式连接被重置" },
          { agent: "octo_make", metadata: reset, notice: "流式连接被重置" },
          { agent: "octo_insight", metadata: { causeCode: "ECONNRESET" }, notice: "流式连接被重置" },
          { agent: "octo_make", metadata: { code: "ECONNRESET" }, notice: "流式连接被重置" },
          { agent: "octo_insight", metadata: undefined, notice: "具体原因未确认" },
          { agent: "octo_make", metadata: undefined, notice: "具体原因未确认" },
          { agent: "octo_insight", metadata: { failureCategory: "timeout", causeCode: "ECONNRESET" }, notice: "请求超时" },
          { agent: "octo_make", metadata: { failureCategory: "empty_response" }, notice: "收到空响应" },
          { agent: "octo_make", error: new MessageV2.StreamIncompleteError({ message: "EOF" }), notice: "收到结束标记前中断" },
          { agent: "octo_insight", error: new MessageV2.LocalInterruptionError({ message: "local" }), notice: "在本地中断" },
          { agent: "octo_ai", metadata: reset, notice: "terminated" },
        ] as const
        yield* Effect.forEach(
          cases,
          Effect.fnUntraced(function* (item) {
            const chat = yield* sessions.create({ title: "Manual reset" })
            const turn = yield* seed(chat.id)
            yield* sessions.updateMessage({ ...turn.user, agent: item.agent })
            yield* sessions.updateMessage({
              ...turn.assistant,
              agent: item.agent,
              error: "error" in item
                ? item.error.toObject()
                : new MessageV2.APIError({
                    message: "terminated",
                    isRetryable: true,
                    metadata: item.metadata,
                  }).toObject(),
            })
            const mixed = item.agent === "octo_insight" && "metadata" in item && item.metadata === reset
            if (mixed) {
              const calls = [
                { callID: "invalid", error: "Invalid input for execute_tool: missing name" },
                ...Array.from({ length: 6 }, (_, i) => ({
                  callID: `interrupted-${i}`,
                  error: "Tool execution aborted",
                  metadata: { interrupted: true, interruptedStage: "input" },
                })),
              ]
              yield* Effect.forEach(calls, (call) =>
                sessions.updatePart({
                  id: PartID.ascending(),
                  sessionID: chat.id,
                  messageID: turn.assistant.id,
                  type: "tool",
                  tool: "execute_tool",
                  callID: call.callID,
                  state: {
                    status: "error",
                    input: {},
                    error: call.error,
                    metadata: "metadata" in call ? call.metadata : undefined,
                    time: { start: 0, end: 1 },
                  },
                }),
              )
            }
            expect(SessionContinue.resumable(yield* sessions.messages({ sessionID: chat.id }))).toBe(true)
            yield* llm.text("continued")
            yield* prompt.continue({ sessionID: chat.id }, undefined, "manual")
            const stored = yield* sessions.messages({ sessionID: chat.id })
            const recovery = stored
              .flatMap((m) => m.parts)
              .filter((p) => p.type === "text" && p.metadata?.continue_recovery)
            expect(recovery).toMatchObject([
              {
                synthetic: true,
                metadata: { continue_recovery: true, recovery_root_user_message_id: turn.user.id },
              },
            ])
            const wire = JSON.stringify((yield* llm.hits).at(-1)?.body.messages)
            expect(wire).toContain("hi there")
            expect(wire).not.toMatch(/interrupted-\d/)
            if (mixed) expect(wire).toContain("Invalid input for execute_tool: missing name")
            const direct = item.agent !== "octo_ai"
            expect(wire).toContain(item.notice)
            expect(wire.includes("流式连接被重置")).toBe(item.notice === "流式连接被重置")
            expect(wire.includes("请先简要分析该错误的原因")).toBe(!direct)
            expect(wire.includes("中断前的残缺调用参数")).toBe(!direct)
            expect(wire.includes("不要重复执行可能产生副作用的操作")).toBe(direct)
            expect(wire.includes("terminated")).toBe(!direct)
          }),
        )
        expect(yield* llm.calls).toBe(cases.length)
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "continue after error injects recovery instruction with the failure reason",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Continue recovery",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "build the page" }],
        })
        const sessionID = chat.id
        // 连接中断形态:部分文本已提交、流中断(与「继续生成」按钮出现的场景一致)
        yield* llm.push(reply().text("partial before failure").streamError("connection reset").item())
        const first = yield* prompt.loop({ sessionID })
        expect(first.info.role).toBe("assistant")
        if (first.info.role === "assistant") expect(first.info.error?.name).toBe("StreamIncompleteError")
        expect(first.info.role === "assistant" && SessionContinue.resumable(yield* sessions.messages({ sessionID }))).toBe(true)

        // session.continue 路径:注入错误恢复指令(合成 user 消息)后续跑
        yield* llm.text("recovered")
        yield* prompt.continue({ sessionID })

        // 注入的合成消息:synthetic + continue_recovery 标记,不产生额外 LLM 调用(仍是 4+1)
        const stored = yield* sessions.messages({ sessionID })
        const injected = stored.find(
          (message) => message.info.role === "user" && message.parts.some((part) => part.type === "text" && (part as { metadata?: Record<string, unknown> }).metadata?.continue_recovery === true),
        )
        expect(injected).toBeDefined()
        const injectedText = injected!.parts.find((part) => part.type === "text")?.text ?? ""
        expect(injectedText).toContain("上一轮生成因以下错误中断")
        // 错误摘要原样进入注入文案(取自失败轮次的 info.error)
        const errorText =
          first.info.role === "assistant" && first.info.error
            ? ((first.info.error as { data?: { message?: string } }).data?.message ?? "")
            : ""
        expect(errorText.length).toBeGreaterThan(0)
        expect(injectedText).toContain(errorText)
        expect(injectedText).toContain("不要沿用其形状")

        // 模型请求必须带上错误摘要与重做指令(这是「模型能分析错误」的全部依据)
        const recovery = (yield* llm.hits).find((hit) => JSON.stringify(hit.body).includes("上一轮生成因以下错误中断"))
        expect(recovery).toBeDefined()
        const serialized = JSON.stringify((recovery!.body.messages ?? []) as unknown[])
        expect(serialized).toContain(errorText)
        expect(serialized).toContain("partial before failure")
        expect(yield* llm.calls).toBe(2)
      }),
      { git: true, config: legacyContinueCfg },
    ),
  30_000,
)

it.live(
  "Auto continue after partial StreamIncompleteError keeps partial text and does not redispatch tools",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        seedAutoHealth()
        const chat = yield* sessions.create({
          title: "Continue auto",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          noReply: true,
          parts: [{ type: "text", text: "auto task" }],
        })
        yield* llm.push(reply().text("auto partial").streamError("unexpected client issue").item())
        const first = yield* prompt.loop({ sessionID: chat.id })
        const stored = yield* sessions.messages({ sessionID: chat.id })
        expect(first.info.role).toBe("assistant")
        if (first.info.role === "assistant") expect(first.info.error?.name).toBe("StreamIncompleteError")
        expect(SessionContinue.resumable(stored)).toBe(true)
        yield* llm.text("auto continued")
        yield* prompt.loop({ sessionID: chat.id })
        const continued = (yield* llm.hits).find((hit) => JSON.stringify(hit.body).includes("auto partial"))
        expect(continued).toBeDefined()
        expect(JSON.stringify(continued!.body.messages).match(/auto partial/g)?.length ?? 0).toBe(1)
        expect(yield* llm.calls).toBe(2)
      }),
      { git: true, config: autoLegacyContinueCfg },
    ),
  30_000,
)

it.live(
  "auto-continue reconnects a broken stream within a single loop call",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Auto reconnect",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "build the page" }],
        })
        const sessionID = chat.id
        // 第一击:部分文本提交后流断(与「继续生成」按钮场景同源);自动断点重连的
        // 第二击(注入恢复消息后的请求)预先排上成功响应——单次 loop 调用自愈。
        yield* llm.push(reply().text("partial before failure").streamError("connection reset").item())
        yield* llm.text("reconnected tail")
        const result = yield* prompt.loop({ sessionID })

        // 断点重连在 loop 内部完成:最终轮成功、无 error 残留
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") {
          expect(result.info.error).toBeUndefined()
          expect(result.info.finish).toBe("stop")
        }
        // 同一轮内的两次模型请求:原始一次 + 自动续一次
        expect(yield* llm.calls).toBe(2)

        // 注入的恢复消息:synthetic + continue_recovery,携带错误原文
        const stored = yield* sessions.messages({ sessionID })
        const injected = stored.find(
          (message) => message.info.role === "user" && message.parts.some((part) => part.type === "text" && (part as { metadata?: Record<string, unknown> }).metadata?.continue_recovery === true),
        )
        expect(injected).toBeDefined()
        const injectedText = injected!.parts.find((part) => part.type === "text")?.text ?? ""
        expect(injectedText).toContain("上一轮生成因以下错误中断")
        // 错误摘要原样进入注入文案(streamError 经 llm 层转成 StreamIncompleteError 的标准消息)
        expect(injectedText).toContain("Response stream ended without a finish reason")

        // 重连请求带上部分产出与恢复指令(断点上下文),最终轮文本拼上重连尾部
        const recovery = (yield* llm.hits).find((hit) => JSON.stringify(hit.body).includes("上一轮生成因以下错误中断"))
        expect(recovery).toBeDefined()
        const serialized = JSON.stringify((recovery!.body.messages ?? []) as unknown[])
        expect(serialized).toContain("partial before failure")
        const finalText =
          stored
            .filter((m) => m.info.role === "assistant")
            .at(-1)?.parts
            .filter((p) => p.type === "text")
            .map((p) => (p as { text: string }).text)
            .join("") ?? ""
        expect(finalText).toContain("reconnected tail")
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "auto-continue stops after the per-turn attempt limit and ends in the legacy terminal state",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Auto reconnect exhausted",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "build the page" }],
        })
        const sessionID = chat.id
        // 三击全断流:原始一次 + 自动续 2 次(上限),之后按现状终态
        yield* llm.push(reply().text("partial one").streamError("connection reset").item())
        yield* llm.push(reply().text("partial two").streamError("connection reset").item())
        yield* llm.push(reply().text("partial three").streamError("connection reset").item())
        const result = yield* prompt.loop({ sessionID })

        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.error?.name).toBe("StreamIncompleteError")
        expect(yield* llm.calls).toBe(3)
        // 恰好注入 2 条恢复消息(达到上限后不再注入)
        const stored = yield* sessions.messages({ sessionID })
        const injectedCount = stored.filter(
          (message) => message.info.role === "user" && message.parts.some((part) => part.type === "text" && (part as { metadata?: Record<string, unknown> }).metadata?.continue_recovery === true),
        ).length
        expect(injectedCount).toBe(2)
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "auto-continue is skipped for deterministic auth failures",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Auth failure no auto continue",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "build the page" }],
        })
        const sessionID = chat.id
        // 401 是确定性错误:重试不可能成功,自动续会空转烧 token,必须维持终态
        yield* llm.error(401, { error: { message: "Unauthorized: invalid api key" } })
        const result = yield* prompt.loop({ sessionID })

        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.error).toBeDefined()
        expect(yield* llm.calls).toBe(1)
        const stored = yield* sessions.messages({ sessionID })
        const injectedCount = stored.filter(
          (message) => message.info.role === "user" && message.parts.some((part) => part.type === "text" && (part as { metadata?: Record<string, unknown> }).metadata?.continue_recovery === true),
        ).length
        expect(injectedCount).toBe(0)
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "manual retries transient 503 and shares one dispatch budget",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Retry 503",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "retry" }],
        })
        yield* llm.error(503, { error: { message: "upstream unavailable" } })
        yield* llm.error(503, { error: { message: "upstream unavailable" } })
        yield* llm.text("recovered")
        const result = yield* prompt.loop({ sessionID: chat.id })
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") {
          expect(result.info.error).toBeUndefined()
          expect(result.info.finish).toBe("stop")
        }
        expect(yield* llm.calls).toBe(3)
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "manual persistent 503 stops after three dispatches",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Retry 503 exhausted",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "retry" }],
        })
        yield* llm.error(503, { error: { message: "upstream unavailable" } })
        yield* llm.error(503, { error: { message: "upstream unavailable" } })
        yield* llm.error(503, { error: { message: "upstream unavailable" } })
        const result = yield* prompt.loop({ sessionID: chat.id })
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.error?.name).toBe("APIError")
        expect(yield* llm.calls).toBe(3)
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "manual deterministic 429 quota, 401 and generic 500 do not retry",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const cases = [
          { name: "quota", status: 429, body: { error: { code: "insufficient_quota", message: "insufficient quota" } } },
          { name: "auth", status: 401, body: { error: { message: "Unauthorized" } } },
          { name: "500", status: 500, body: { error: { message: "Internal server error" } } },
        ]
        for (const item of cases) {
          const chat = yield* sessions.create({
            title: `No retry ${item.name}`,
            permission: [{ permission: "*", pattern: "*", action: "allow" }],
          })
          yield* prompt.prompt({
            sessionID: chat.id,
            agent: "build",
            noReply: true,
            parts: [{ type: "text", text: item.name }],
          })
          yield* llm.error(item.status, item.body)
          const before = yield* llm.calls
          const result = yield* prompt.loop({ sessionID: chat.id })
          expect(result.info.role).toBe("assistant")
          if (result.info.role === "assistant") expect(result.info.error).toBeDefined()
          expect((yield* llm.calls) - before).toBe(1)
        }
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "manual system cpu overloaded gets bounded retries",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "CPU overloaded",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "retry" }],
        })
        yield* llm.error(500, { error: { message: "system cpu overloaded" } })
        yield* llm.error(500, { error: { message: "system cpu overloaded" } })
        yield* llm.text("recovered")
        const result = yield* prompt.loop({ sessionID: chat.id })
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.error).toBeUndefined()
        expect(yield* llm.calls).toBe(3)
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "Auto with failover disabled retries the same model",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        seedAutoHealth()
        const chat = yield* sessions.create({
          title: "Auto same model retry",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          noReply: true,
          parts: [{ type: "text", text: "retry auto" }],
        })
        yield* llm.error(503, { error: { message: "upstream unavailable" } })
        yield* llm.text("auto recovered")
        const result = yield* prompt.loop({ sessionID: chat.id })
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.error).toBeUndefined()
        const hits = yield* llm.hits
        expect(hits.length).toBe(2)
        expect(hits[0]?.body.model).toBe(hits[1]?.body.model)
      }),
      {
        git: true,
        config: (url) => ({ ...autoCfg(url), modelRouting: { enabled: true, failoverEnabled: false } }),
      },
    ),
  30_000,
)

it.live(
  "Auto silent EOF without content retries once and succeeds",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        seedAutoHealth()
        const chat = yield* sessions.create({
          title: "Auto silent EOF",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          noReply: true,
          parts: [{ type: "text", text: "silent eof" }],
        })
        yield* llm.push(reply().item())
        yield* llm.text("recovered")
        const result = yield* prompt.loop({ sessionID: chat.id })
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") {
          expect(result.info.error).toBeUndefined()
          expect(result.info.finish).toBe("stop")
        }
        expect(yield* llm.calls).toBe(2)
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)

it.live(
  "Auto silent EOF after content does not replay",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        seedAutoHealth()
        const chat = yield* sessions.create({
          title: "Auto silent EOF content",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          noReply: true,
          parts: [{ type: "text", text: "silent eof content" }],
        })
        yield* llm.push(reply().text("partial").item())
        const result = yield* prompt.loop({ sessionID: chat.id })
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.error?.name).toBe("StreamIncompleteError")
        const stored = yield* sessions.messages({ sessionID: chat.id })
        expect(JSON.stringify(stored)).toContain("partial")
        expect(yield* llm.calls).toBe(1)
      }),
      { git: true, config: autoLegacyContinueCfg },
    ),
  30_000,
)


it.live(
  "manual retry stops when authorization changes during backoff",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        return yield* Effect.gen(function* () {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const auth = yield* Auth.Service
        const chat = yield* sessions.create({
          title: "Retry auth change",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "retry auth" }],
        })
        yield* llm.error(503, { error: { message: "upstream unavailable" } })
        yield* llm.text("should not be used")
        const fiber = yield* Effect.forkChild(prompt.loop({ sessionID: chat.id }))
        for (let i = 0; i < 100 && (yield* llm.calls) === 0; i++) yield* Effect.sleep("10 millis")
        yield* auth.remove("test")
        const result = yield* Fiber.join(fiber)
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.error).toBeDefined()
        expect(yield* llm.calls).toBe(1)
        }).pipe(Effect.provide(Auth.defaultLayer))
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "Auto with failover disabled applies bounded backoff between same-model retries",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        seedAutoHealth()
        const chat = yield* sessions.create({
          title: "Auto backoff",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          noReply: true,
          parts: [{ type: "text", text: "auto backoff" }],
        })
        yield* llm.error(503, { error: { message: "upstream unavailable" } })
        yield* llm.error(503, { error: { message: "upstream unavailable" } })
        yield* llm.text("recovered")
        const result = yield* prompt.loop({ sessionID: chat.id })
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.error).toBeUndefined()
        const hits = yield* llm.hits
        expect(hits.length).toBe(3)
        expect(hits[0]?.body.model).toBe(hits[1]?.body.model)
        expect(hits[1]?.body.model).toBe(hits[2]?.body.model)
        expect((hits[1]?.at ?? 0) - (hits[0]?.at ?? 0)).toBeGreaterThanOrEqual(450)
        expect((hits[2]?.at ?? 0) - (hits[1]?.at ?? 0)).toBeGreaterThanOrEqual(1_400)
      }),
      {
        git: true,
        config: (url) => ({ ...autoCfg(url), modelRouting: { enabled: true, failoverEnabled: false } }),
      },
    ),
  30_000,
)

it.live(
  "Auto with failover disabled honors Retry-After three seconds",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        seedAutoHealth()
        const chat = yield* sessions.create({
          title: "Auto retry-after",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          noReply: true,
          parts: [{ type: "text", text: "auto retry-after" }],
        })
        yield* llm.error(429, { error: { message: "rate limit" } }, { "retry-after": "3" })
        yield* llm.text("recovered")
        const result = yield* prompt.loop({ sessionID: chat.id })
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.error).toBeUndefined()
        const hits = yield* llm.hits
        expect(hits.length).toBe(2)
        expect((hits[1]?.at ?? 0) - (hits[0]?.at ?? 0)).toBeGreaterThanOrEqual(2_900)
      }),
      {
        git: true,
        config: (url) => ({ ...autoCfg(url), modelRouting: { enabled: true, failoverEnabled: false } }),
      },
    ),
  30_000,
)

it.live(
  "Auto with failover disabled stops instead of waiting one minute",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        seedAutoHealth()
        const chat = yield* sessions.create({
          title: "Auto long retry-after",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          noReply: true,
          parts: [{ type: "text", text: "auto long retry-after" }],
        })
        yield* llm.error(429, { error: { message: "rate limit" } }, { "retry-after": "60" })
        yield* llm.text("should not be used")
        const result = yield* prompt.loop({ sessionID: chat.id })
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.error).toBeDefined()
        expect(yield* llm.calls).toBe(1)
      }),
      {
        git: true,
        config: (url) => ({ ...autoCfg(url), modelRouting: { enabled: true, failoverEnabled: false } }),
      },
    ),
  30_000,
)

it.live(
  "Auto with failover disabled stops when cumulative Retry-After exceeds budget",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        seedAutoHealth()
        const chat = yield* sessions.create({
          title: "Auto cumulative retry-after",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          noReply: true,
          parts: [{ type: "text", text: "auto cumulative" }],
        })
        yield* llm.error(429, { error: { message: "rate limit" } }, { "retry-after": "6" })
        yield* llm.error(429, { error: { message: "rate limit" } }, { "retry-after": "6" })
        const result = yield* prompt.loop({ sessionID: chat.id })
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.error).toBeDefined()
        expect(yield* llm.calls).toBe(2)
      }),
      {
        git: true,
        config: (url) => ({ ...autoCfg(url), modelRouting: { enabled: true, failoverEnabled: false } }),
      },
    ),
  30_000,
)

it.live(
  "manual mixed retry categories share the three-dispatch budget",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({
          title: "Mixed retry categories",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "mixed retry" }],
        })
        yield* llm.error(503, { error: { message: "upstream unavailable" } })
        yield* llm.error(429, { error: { message: "rate limit" } })
        yield* llm.error(503, { error: { message: "upstream unavailable" } })
        yield* llm.text("should not be used")
        const result = yield* prompt.loop({ sessionID: chat.id })
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.error).toBeDefined()
        expect(yield* llm.calls).toBe(3)
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "Auto failover does not switch around Chinese account quota errors",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ llm }) {
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        seedAutoHealth()
        const chat = yield* sessions.create({
          title: "Auto account quota",
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          model: {
            providerID: ProviderID.make("auto"),
            modelID: ModelID.make("auto"),
            candidates: ["test/test-model", "test/test-model-2"],
          },
          noReply: true,
          parts: [{ type: "text", text: "auto account quota" }],
        })
        yield* llm.error(429, { error: { message: "账户余额不足" } })
        yield* llm.text("should not be used")
        const result = yield* prompt.loop({ sessionID: chat.id })
        expect(result.info.role).toBe("assistant")
        if (result.info.role === "assistant") expect(result.info.error).toBeDefined()
        expect(yield* llm.calls).toBe(1)
      }),
      { git: true, config: autoCfg },
    ),
  30_000,
)
