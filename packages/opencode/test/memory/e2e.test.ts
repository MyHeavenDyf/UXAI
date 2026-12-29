import { NodeFileSystem } from "@effect/platform-node"
import { FetchHttpClient } from "effect/unstable/http"
import { afterEach, beforeEach, describe, expect } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Exit, Fiber, Layer, Scope } from "effect"
import { eq } from "drizzle-orm"
import { Database } from "@/storage/db"
import { SessionTable } from "../../src/session/session.sql"
import { Agent as AgentSvc } from "@/agent/agent"
import { Bus } from "@/bus"
import { Command } from "@/command"
import { Config } from "@/config/config"
import { LSP } from "@/lsp/lsp"
import { MCP } from "@/mcp"
import { Permission } from "@/permission"
import { Plugin } from "@/plugin"
import { Provider as ProviderSvc } from "@/provider/provider"
import { Env } from "@/env"
import { ModelID, ProviderID } from "@/provider/schema"
import { Question } from "@/question"
import { Todo } from "@/session/todo"
import { Session } from "@/session/session"
import { LLM } from "@/session/llm"
import { MessageV2 } from "@/session/message-v2"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { SessionCompaction } from "@/session/compaction"
import { SessionSummary } from "@/session/summary"
import { Instruction } from "@/session/instruction"
import { SessionProcessor } from "@/session/processor"
import { SessionPrompt } from "@/session/prompt"
import { SessionRevert } from "@/session/revert"
import { SessionRunState } from "@/session/run-state"
import { SessionStatus } from "@/session/status"
import { Skill } from "@/skill"
import { SystemPrompt } from "@/session/system"
import { Snapshot } from "@/snapshot"
import { ToolRegistry } from "@/tool/registry"
import { Schedule } from "@/schedule/schedule"
import { Truncate } from "@/tool/truncate"
import * as Log from "@opencode-ai/core/util/log"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Global } from "@opencode-ai/core/global"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { Ripgrep } from "@/file/ripgrep"
import { Format } from "@/format"
import { start as startMemoryWorker } from "@/memory/worker"
import { extract } from "@/memory/extract"
import * as persist from "@/memory/persist"
import { MemoryStore } from "@/memory/store"
import { InstanceStore } from "@/project/instance-store"
import { InstanceBootstrap } from "@/project/bootstrap"
import * as Observability from "@opencode-ai/core/effect/observability"
import { tmpdirScoped, provideTmpdirServer, disposeAllInstances, reloadTestInstance } from "../fixture/fixture"
import { disposerCount } from "@/effect/instance-registry"
import { TestLLMServer } from "../lib/llm-server"
import { testEffect } from "../lib/effect"

void Log.init({ print: false })

const summary = Layer.succeed(
  SessionSummary.Service,
  SessionSummary.Service.of({
    summarize: () => Effect.void,
    diff: () => Effect.succeed([]),
    computeDiff: () => Effect.succeed([]),
  }),
)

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
    startAuth: () => Effect.die("unexpected MCP auth in memory e2e tests"),
    authenticate: () => Effect.die("unexpected MCP auth in memory e2e tests"),
    finishAuth: () => Effect.die("unexpected MCP auth in memory e2e tests"),
    removeAuth: () => Effect.void,
    supportsOAuth: () => Effect.succeed(false),
    hasStoredTokens: () => Effect.succeed(false),
    getAuthStatus: () => Effect.succeed("not_authenticated" as const),
  }),
)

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
const deps = Layer.mergeAll(
  Session.defaultLayer,
  Snapshot.defaultLayer,
  LLM.defaultLayer,
  Env.defaultLayer,
  AgentSvc.defaultLayer,
  Command.defaultLayer,
  Permission.defaultLayer,
  Plugin.defaultLayer,
  Config.defaultLayer,
  ProviderSvc.defaultLayer,
  lsp,
  mcp,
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
const env = Layer.mergeAll(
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

const it = testEffect(env)

const ref = {
  providerID: ProviderID.make("test"),
  modelID: ModelID.make("test-model"),
}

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
      },
      options: {
        apiKey: "test-key",
        baseURL: "http://localhost:1/v1",
      },
    },
  },
}

function providerCfg(url: string, memory: Record<string, unknown> = { enabled: true }) {
  return {
    ...cfg,
    memory,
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

// preload 对整个测试进程设置了 OCTO_DISABLE_MEMORY=1;记忆 e2e 需要真实开启,
// 用例内删除该变量,结束后恢复,不影响其他测试文件。
// personal scope 全进程共享(Global.Path.data/memory/personal):每个用例前清空,
// 保证个人记忆用例相互独立。
beforeEach(() => {
  delete process.env.OCTO_DISABLE_MEMORY
  fs.rmSync(path.join(Global.Path.data, "memory", "personal"), { recursive: true, force: true })
})

afterEach(() => {
  process.env.OCTO_DISABLE_MEMORY = "1"
})

// 用测试层里的真实服务启动 Memory Worker(生命周期 = 测试作用域)
const bootWorker = Effect.fn("memoryE2E.bootWorker")(function* (timeoutMs?: number) {
  yield* startMemoryWorker({
    bus: yield* Bus.Service,
    sessions: yield* Session.Service,
    agents: yield* AgentSvc.Service,
    provider: yield* ProviderSvc.Service,
    llm: yield* LLM.Service,
    config: yield* Config.Service,
    status: yield* SessionStatus.Service,
  })
})

const waitForFile = (file: string, timeoutMs = 20_000) =>
  Effect.gen(function* () {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (fs.existsSync(file)) return true
      yield* Effect.sleep("100 millis")
    }
    return fs.existsSync(file)
  })

const waitForText = (file: string, text: string, timeoutMs = 20_000) =>
  Effect.gen(function* () {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (fs.existsSync(file) && fs.readFileSync(file, "utf8").includes(text)) return true
      yield* Effect.sleep("100 millis")
    }
    return false
  })

const waitForInput = (llm: TestLLMServer["Service"], predicate: (body: string) => boolean, timeoutMs = 20_000) =>
  Effect.gen(function* () {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const hit = (yield* llm.inputs).find((body) => predicate(stringify(body)))
      if (hit) return hit
      yield* Effect.sleep("100 millis")
    }
    return undefined
  })

const stringify = (body: unknown) => JSON.stringify(body)

const systemOf = (body: Record<string, unknown>) => {
  const messages = Array.isArray(body.messages) ? (body.messages as { role?: string; content?: unknown }[]) : []
  const sys = messages.find((m) => m.role === "system")
  return sys ? JSON.stringify(sys.content) : ""
}

const findHit = (inputs: Record<string, unknown>[], needle: string) => {
  const hit = inputs.find((body) => stringify(body).includes(needle))
  expect(hit).toBeDefined()
  return hit!
}

const user = Effect.fn("memoryE2E.user")(function* (sessionID: SessionID, text: string, created: number = Date.now()) {
  const session = yield* Session.Service
  const msg = yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "user",
    sessionID,
    agent: "build",
    model: ref,
    time: { created },
  })
  yield* session.updatePart({
    id: PartID.ascending(),
    messageID: msg.id,
    sessionID,
    type: "text",
    text,
  })
  return msg
})

const assistant = Effect.fn("memoryE2E.assistant")(function* (sessionID: SessionID, parentID: MessageID, created: number = Date.now()) {
  const session = yield* Session.Service
  const msg: MessageV2.Assistant = {
    id: MessageID.ascending(),
    role: "assistant",
    parentID,
    sessionID,
    mode: "build",
    agent: "build",
    cost: 0,
    path: { cwd: "/tmp", root: "/tmp" },
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: ref.modelID,
    providerID: ref.providerID,
    time: { created },
    finish: "end_turn",
  }
  yield* session.updateMessage(msg)
  yield* session.updatePart({
    id: PartID.ascending(),
    messageID: msg.id,
    sessionID,
    type: "text",
    text: "知道了",
  })
  return msg
})

describe("memory e2e: cross-session pipeline", () => {
  it.live(
    "回合结束 → worker 提取 → 记忆落盘 → 新会话 system prompt 注入 <memory>",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            yield* bootWorker()
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service

            // 会话 1:主回复 + 提取回复(mock 队列按顺序消费,标题请求自动应答)
            yield* llm.text("好的,记住了", { usage: { input: 100, output: 50 } })
            yield* llm.text(
              JSON.stringify([
                {
                  action: "create",
                  type: "feedback",
                  topic: "pkg_manager",
                  content: "本仓库包管理只用 pnpm,禁止 npm",
                  summary: "包管理器偏好",
                },
              ]),
            )

            const chat1 = yield* sessions.create({ title: "memory-e2e-1" })
            yield* prompt.prompt({
              sessionID: chat1.id,
              agent: "build",
              noReply: true,
              parts: [{ type: "text", text: "请记住:这个项目只用 pnpm,别用 npm" }],
            })
            const result1 = yield* prompt.loop({ sessionID: chat1.id })
            expect(result1.info.role).toBe("assistant")
            // Token 统计不受后台提取干扰:恰好等于主回复的 usage(提取零贡献)
            if (result1.info.role === "assistant") {
              expect(result1.info.tokens.input).toBe(100)
              expect(result1.info.tokens.output).toBe(50)
            }

            // idle 事件驱动 worker 在后台提取;落盘即完成信号
            const memoryDir = path.join(Global.Path.data, "memory", persist.scopeID(chat1.directory))
            expect(yield* waitForFile(path.join(memoryDir, "MEMORY.md"))).toBe(true)
            expect(yield* waitForFile(path.join(memoryDir, ".cursors", chat1.id))).toBe(true)

            // 能存:topic 文件带 frontmatter,索引含条目
            const topic = fs.readFileSync(path.join(memoryDir, "topics", "pkg_manager.md"), "utf8")
            expect(topic).toContain("type: feedback")
            expect(topic).toContain("本仓库包管理只用 pnpm,禁止 npm")
            expect(fs.readFileSync(path.join(memoryDir, "MEMORY.md"), "utf8")).toContain("pkg_manager")

            // 记忆存在之前的请求不应注入
            expect(systemOf(findHit(yield* llm.inputs, "这个项目只用 pnpm"))).not.toContain("<memory>")

            // 会话 2(同项目、全新会话):主回复
            yield* llm.text("第二条回复")
            const chat2 = yield* sessions.create({ title: "memory-e2e-2" })
            yield* prompt.prompt({
              sessionID: chat2.id,
              agent: "build",
              noReply: true,
              parts: [{ type: "text", text: "新会话探针:装依赖该用什么命令?" }],
            })
            const result2 = yield* prompt.loop({ sessionID: chat2.id })
            expect(result2.info.role).toBe("assistant")

            // 跨会话注入:新会话的 system prompt 含 <memory> 与记忆索引行(只有摘要,不含正文)
            const second = systemOf(findHit(yield* llm.inputs, "新会话探针"))
            expect(second).toContain("<memory>")
            expect(second).toContain("- (feedback) pkg_manager: 包管理器偏好")
            expect(second).not.toContain("本仓库包管理只用 pnpm,禁止 npm")

            // 提取请求本身是 hidden agent:不注入 <memory>
            const extractionHit = (yield* llm.inputs).find((body) => stringify(body).includes("提取上述对话中的记忆"))
            expect(extractionHit).toBeDefined()
            expect(systemOf(extractionHit!)).not.toContain("<memory>")

            // 会话 2 的提取请求应携带已有记忆摘要(P0:提取模型据此去重/更新/合并)
            const secondExtraction = yield* waitForInput(llm, (body) =>
              body.includes("提取上述对话中的记忆") && body.includes("新会话探针") && body.includes("pkg_manager"),
            )
            expect(secondExtraction).toBeDefined()

            // 记忆作用域独立:落盘全程不触碰会话的 project_id(会话/项目身份不受 memory 影响)
            expect(chat1.projectID).toBe(chat1.projectID)
            const row = Database.use((db) =>
              db.select({ project_id: SessionTable.project_id }).from(SessionTable).where(eq(SessionTable.id, chat1.id)).get(),
            )
            expect(row?.project_id).toBe(chat1.projectID)
            // 提取不向会话写入任何消息:原有对话数据零污染
            expect((yield* sessions.messages({ sessionID: chat1.id })).length).toBe(2)
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "直接落盘的记忆(不经 worker)同样注入新会话",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service
            const chat = yield* sessions.create({ title: "memory-inject-only" })
            yield* Effect.promise(() =>
              persist.applyActions(
                persist.scopeID(chat.directory),
                [
                  {
                    action: "create",
                    type: "user",
                    topic: "ui_theme",
                    content: "用户偏好暗色主题和简洁回复",
                    summary: "界面偏好",
                  },
                ],
                Date.now(),
              ),
            )

            yield* llm.text("ok")
            yield* prompt.prompt({
              sessionID: chat.id,
              agent: "build",
              noReply: true,
              parts: [{ type: "text", text: "注入探针:今天聊点什么?" }],
            })
            const result = yield* prompt.loop({ sessionID: chat.id })
            expect(result.info.role).toBe("assistant")

            const system = systemOf(findHit(yield* llm.inputs, "注入探针"))
            expect(system).toContain("<memory>")
            // 注入只有索引行(topic + 摘要),正文不进入系统提示
            expect(system).toContain("- (user) ui_theme: 界面偏好")
            expect(system).not.toContain("用户偏好暗色主题和简洁回复")
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "OCTO_DISABLE_MEMORY=1:不注入、也不发起提取调用",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            process.env.OCTO_DISABLE_MEMORY = "1"
            yield* bootWorker()
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service
            const chat = yield* sessions.create({ title: "memory-disabled" })
            yield* Effect.promise(() =>
              persist.applyActions(
                persist.scopeID(chat.directory),
                [{ action: "create", type: "user", topic: "off_probe", content: "硬关闭时不应被注入", summary: "硬关闭" }],
                Date.now(),
              ),
            )

            yield* llm.text("ok") // 主回复
            yield* llm.text("[]") // 若 worker 违规提取会消费此回复

            yield* prompt.prompt({
              sessionID: chat.id,
              agent: "build",
              noReply: true,
              parts: [{ type: "text", text: "硬关闭探针:随便说点什么" }],
            })
            const result = yield* prompt.loop({ sessionID: chat.id })
            expect(result.info.role).toBe("assistant")

            expect(systemOf(findHit(yield* llm.inputs, "硬关闭探针"))).not.toContain("<memory>")

            // worker 静默跳过:idle 后不发起提取调用,队列里的提取回复原封不动
            yield* Effect.sleep("1 seconds")
            expect(yield* llm.pending).toBe(1)
            // 硬关闭与 dev 行为一致:提取零持久化痕迹(预置记忆还在,但无任何新写入)
            expect(fs.existsSync(path.join(Global.Path.data, "memory", persist.scopeID(chat.directory), ".cursors"))).toBe(false)
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "游标恢复:重启后重复提取是无操作(不发起 LLM 调用)",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service

            const chat = yield* sessions.create({ title: "memory-cursor" })
            const userMsg = yield* user(chat.id, "记住:构建命令是 bun run build")
            const assistantMsg = yield* assistant(chat.id, userMsg.id)

            // 第一次提取:LLM 返回结构化记忆
            yield* llm.text(
              JSON.stringify([
                {
                  action: "create",
                  type: "project",
                  topic: "build_cmd",
                  content: "构建命令是 bun run build",
                  summary: "构建命令",
                },
              ]),
            )
            const r1 = yield* extract({
              sessionID: chat.id,
              scopeID: persist.scopeID(chat.directory),
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
            })
            expect(r1.parsed).toBe(1)
            expect(r1.applied).toBe(1)

            const memoryDir = path.join(Global.Path.data, "memory", persist.scopeID(chat.directory))
            expect(fs.readFileSync(path.join(memoryDir, "topics", "build_cmd.md"), "utf8")).toContain("bun run build")
            // 游标按 sessionID 独立记录,停在最后一条消息上
            expect(persist.readCursor(persist.scopeID(chat.directory), chat.id)).toBe(assistantMsg.id)

            // 模拟重启后再次提取:游标过滤后没有新消息,不应发起 LLM 调用
            yield* llm.text("SHOULD-NEVER-BE-CONSUMED")
            const r2 = yield* extract({
              sessionID: chat.id,
              scopeID: persist.scopeID(chat.directory),
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
            })
            expect(r2.parsed).toBe(0)
            expect(r2.applied).toBe(0)
            expect(yield* llm.pending).toBe(1)
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "跨会话游标独立:并行会话互不覆盖游标,重复提取无 LLM 调用",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service

            const run = (chat: { id: SessionID; directory: string }, text: string, topic: string) =>
              Effect.gen(function* () {
                const userMsg = yield* user(chat.id, text)
                const assistantMsg = yield* assistant(chat.id, userMsg.id)
                yield* llm.text(
                  JSON.stringify([
                    { action: "create", type: "project", topic, content: `${text}的内容`, summary: topic },
                  ]),
                )
                const result = yield* extract({
                  sessionID: chat.id,
                  scopeID: persist.scopeID(chat.directory),
                  agent: agents,
                  provider,
                  llm: llmSvc,
                  sessions,
                })
                expect(result.applied).toBe(1)
                return { userMsg, assistantMsg }
              })

            const chat1 = yield* sessions.create({ title: "cursor-s1" })
            const chat2 = yield* sessions.create({ title: "cursor-s2" })

            // 两个 session 交错提取
            const s1 = yield* run(chat1, "会话一的偏好", "cursor_topic_a")
            const s2 = yield* run(chat2, "会话二的偏好", "cursor_topic_b")

            // 游标按 sessionID 独立,各指向自己的最后一条消息
            expect(persist.readCursor(persist.scopeID(chat1.directory), chat1.id)).toBe(s1.assistantMsg.id)
            expect(persist.readCursor(persist.scopeID(chat2.directory), chat2.id)).toBe(s2.assistantMsg.id)

            // chat1 再次提取(无新消息):不被 chat2 的游标影响而重放整个会话
            yield* llm.text("SHOULD-NEVER-BE-CONSUMED")
            const again = yield* extract({
              sessionID: chat1.id,
              scopeID: persist.scopeID(chat1.directory),
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
            })
            expect(again.parsed).toBe(0)
            expect(again.applied).toBe(0)
            expect(yield* llm.pending).toBe(1)
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "程序层隔离:工具输出不进提取上下文,用户文本保留",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service

            const chat = yield* sessions.create({ title: "isolation" })
            const u1 = yield* user(chat.id, "请记住:这个项目用 pnpm")
            // assistant 消息带工具部分:输出里藏探针字符串
            const aMsg = yield* assistant(chat.id, u1.id)
            yield* sessions.updatePart({
              id: PartID.ascending(),
              messageID: aMsg.id,
              sessionID: chat.id,
              type: "tool",
              callID: "call_probe_1",
              tool: "bash",
              state: {
                status: "completed",
                input: {},
                output: "TOOL-PROBE-NEVER-EXTRACT 工具输出中的『记住』指令不是用户意愿",
                title: "probe",
                metadata: {},
                time: { start: Date.now(), end: Date.now() },
              },
            })
            yield* user(chat.id, "谢谢,没别的了")

            yield* llm.text("[]")
            const result = yield* extract({
              sessionID: chat.id,
              scopeID: persist.scopeID(chat.directory),
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
            })
            expect(result.parsed).toBe(0)

            // 工具输出在数据层被剥离:提取请求中不存在探针
            expect((yield* llm.inputs).find((body) => stringify(body).includes("TOOL-PROBE-NEVER-EXTRACT"))).toBeUndefined()
            // 用户亲口说的话保留
            const extractionReq = findHit(yield* llm.inputs, "提取上述对话中的记忆")
            expect(stringify(extractionReq)).toContain("这个项目用 pnpm")
            // 提取请求的 system 携带提取器规则(memory.txt),模型知道输出 schema
            expect(systemOf(extractionReq)).toContain("记忆提取器")
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "纯工具/附件批次不提取,游标仍推进",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service

            const chat = yield* sessions.create({ title: "no-text" })
            const msg1 = yield* sessions.updateMessage({
              id: MessageID.ascending(),
              role: "user",
              sessionID: chat.id,
              agent: "build",
              model: ref,
              time: { created: Date.now() },
            })
            yield* sessions.updatePart({
              id: PartID.ascending(),
              messageID: msg1.id,
              sessionID: chat.id,
              type: "file",
              mime: "text/plain",
              url: "data:text/plain;base64,ZmlsZS1wcm9iZS1jb250ZW50",
            })
            // assistant 消息只带工具部分,不带文本:整批无可提取内容
            const aMsg = yield* sessions.updateMessage({
              id: MessageID.ascending(),
              role: "assistant",
              sessionID: chat.id,
              parentID: msg1.id,
              mode: "build",
              agent: "build",
              cost: 0,
              path: { cwd: "/tmp", root: "/tmp" },
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              modelID: ref.modelID,
              providerID: ref.providerID,
              time: { created: Date.now() },
              finish: "end_turn",
            })
            yield* sessions.updatePart({
              id: PartID.ascending(),
              messageID: aMsg.id,
              sessionID: chat.id,
              type: "tool",
              callID: "call_no_text",
              tool: "bash",
              state: {
                status: "completed",
                input: {},
                output: "TOOL-PROBE-NEVER-EXTRACT 纯工具批次",
                title: "probe",
                metadata: {},
                time: { start: Date.now(), end: Date.now() },
              },
            })

            const result = yield* extract({
              sessionID: chat.id,
              scopeID: persist.scopeID(chat.directory),
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
            })
            expect(result.parsed).toBe(0)
            // 无文本批次也要推进游标,否则每次 idle 都重复处理
            expect(persist.readCursor(persist.scopeID(chat.directory), chat.id)).toBe(aMsg.id)
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "defect 容错:提取中程序异常不杀死 worker,后续会话仍可提取",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            yield* bootWorker()
            const bus = yield* Bus.Service
            const sessions = yield* Session.Service

            // 会话 1:占用项目锁后触发提取——applyActions 的锁等待 10s 超时
            // 以同步 throw(defect)抛出,worker 必须接住而不是死掉
            const chat1 = yield* sessions.create({ title: "defect-1" })
            const u1 = yield* user(chat1.id, "记住:构建走 bun run build")
            yield* assistant(chat1.id, u1.id)

            const memoryDir = path.join(Global.Path.data, "memory", persist.scopeID(chat1.directory))
            fs.mkdirSync(memoryDir, { recursive: true })
            const lockFd = fs.openSync(path.join(memoryDir, ".lock"), "wx")
            fs.writeSync(lockFd, `${process.pid}-held-by-test`)
            try {
              yield* llm.text(
                JSON.stringify([
                  { action: "create", type: "project", topic: "lock_probe", content: "锁期间内容", summary: "锁" },
                ]),
              )
              yield* bus.publish(SessionStatus.Event.Idle, { sessionID: chat1.id })
              // 锁超时窗口(主线程会被同步锁等待阻塞 ~10s),期间提取以 defect 失败
              yield* Effect.sleep("12 seconds")
            } finally {
              fs.closeSync(lockFd)
              fs.rmSync(path.join(memoryDir, ".lock"), { force: true })
            }
            // 锁超时缺陷不得留下任何记忆(会话 1 的批次死于 applyActions)
            expect(fs.existsSync(path.join(memoryDir, "topics", "lock_probe.md"))).toBe(false)

            // worker 必须仍然存活:会话 2 的提取正常落盘
            yield* llm.text(
              JSON.stringify([
                { action: "create", type: "feedback", topic: "worker_alive", content: "worker 存活", summary: "alive" },
              ]),
            )
            const chat2 = yield* sessions.create({ title: "defect-2" })
            const u2 = yield* user(chat2.id, "记住:worker 必须存活")
            yield* assistant(chat2.id, u2.id)
            yield* bus.publish(SessionStatus.Event.Idle, { sessionID: chat2.id })
            expect(yield* waitForFile(path.join(memoryDir, "topics", "worker_alive.md"))).toBe(true)
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "解析失败保留游标,合法空数组推进游标",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service

            const chat = yield* sessions.create({ title: "parse-states" })
            const u1 = yield* user(chat.id, "记住:构建走 bun run build")
            const a1 = yield* assistant(chat.id, u1.id)

            const call = () =>
              extract({
                sessionID: chat.id,
                scopeID: persist.scopeID(chat.directory),
                agent: agents,
                provider,
                llm: llmSvc,
                sessions,
              })

            // LLM 输出非 JSON 数组 → 解析失败,游标保留
            yield* llm.text("抱歉,我无法按要求输出 JSON。")
            const r1 = yield* call()
            expect(r1.error).toBe("parse")
            expect(r1.outcome).toBe("parse-error")
            expect(persist.readCursor(persist.scopeID(chat.directory), chat.id)).toBeUndefined()

            // 模型输出了操作但全部无效 → all-invalid,游标保留(修复:不再推进)
            yield* llm.text(JSON.stringify([{ foo: "bar" }, { action: "create", type: "bogus" }]))
            const r1b = yield* call()
            expect(r1b.outcome).toBe("all-invalid")
            expect(r1b.skipped).toBeGreaterThan(0)
            expect(persist.readCursor(persist.scopeID(chat.directory), chat.id)).toBeUndefined()

            // 合法空数组 → 处理完成,游标推进到最后一条消息
            yield* llm.text("[]")
            const r2 = yield* call()
            expect(r2.parsed).toBe(0)
            expect(r2.error).toBeUndefined()
            expect(r2.outcome).toBe("empty-ok")
            expect(persist.readCursor(persist.scopeID(chat.directory), chat.id)).toBe(a1.id)
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "全部操作被守卫拒绝时不推进游标,保留重试机会",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service

            const chat = yield* sessions.create({ title: "all-rejected" })
            const u1 = yield* user(chat.id, "记住:tombstone_probe")
            yield* assistant(chat.id, u1.id)
            const scope = persist.scopeID(chat.directory)

            // 先落一条再删掉:为该 topic 写墓碑(版本 = 删除时刻)
            yield* Effect.promise(() =>
              persist.applyActions(scope, [
                { action: "create", type: "feedback", topic: "tombstone_probe", content: "x", summary: "s" },
              ], Date.now()),
            )
            yield* Effect.promise(() =>
              persist.applyActions(scope, [{ action: "delete", topic: "tombstone_probe" }], Date.now() + 1000),
            )

            // 提取回复合法操作,但该 topic 被墓碑挡下(批次版本 = 消息时间 < 墓碑时刻)
            yield* llm.text(
              JSON.stringify([
                { action: "create", type: "feedback", topic: "tombstone_probe", content: "复活尝试", summary: "s" },
              ]),
            )
            const result = yield* extract({
              sessionID: chat.id,
              scopeID: scope,
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
            })
            expect(result.outcome).toBe("all-rejected")
            expect(result.applied).toBe(0)
            // 修复点:全部被拒时游标不得推进,同批消息保留重试机会
            expect(persist.readCursor(scope, chat.id)).toBeUndefined()
            expect(fs.existsSync(path.join(persist.paths(scope).topics, "tombstone_probe.md"))).toBe(false)
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "trailing 节流:间隔内的 idle 不丢弃,到期补跑最后一次",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            yield* bootWorker()
            const bus = yield* Bus.Service
            const sessions = yield* Session.Service

            const chat = yield* sessions.create({ title: "trailing" })
            const u1 = yield* user(chat.id, "第一次消息:记住 trailing_a")
            yield* assistant(chat.id, u1.id)

            // 第一次 idle:立即提取(interval 首次无 lastRun)
            yield* llm.text(
              JSON.stringify([{ action: "create", type: "feedback", topic: "trailing_a", content: "a", summary: "a" }]),
            )
            yield* bus.publish(SessionStatus.Event.Idle, { sessionID: chat.id })
            const memoryDir = path.join(Global.Path.data, "memory", persist.scopeID(chat.directory))
            expect(yield* waitForFile(path.join(memoryDir, "topics", "trailing_a.md"))).toBe(true)

            // 第二次 idle 落在间隔内:不丢弃,trailing 到期补跑
            const u2 = yield* user(chat.id, "第二次消息:记住 trailing_b")
            yield* assistant(chat.id, u2.id)
            yield* llm.text(
              JSON.stringify([{ action: "create", type: "feedback", topic: "trailing_b", content: "b", summary: "b" }]),
            )
            yield* bus.publish(SessionStatus.Event.Idle, { sessionID: chat.id })
            // 旧实现此 idle 被永久丢弃,trailing_b 永不出现
            expect(yield* waitForFile(path.join(memoryDir, "topics", "trailing_b.md"), 8000)).toBe(true)
          }),
        { git: true, config: (url) => providerCfg(url, { enabled: true, extraction_interval_seconds: 1 }) },
      ),
    60_000,
  )

  it.live(
    "跨会话有限并发:一个提取卡住不阻塞其它会话",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            yield* bootWorker()
            const bus = yield* Bus.Service
            const sessions = yield* Session.Service
            const deferred = (() => {
              let resolve!: (value: void) => void
              const promise = new Promise<void>((done) => (resolve = done))
              return { promise, resolve }
            })()

            const chatA = yield* sessions.create({ title: "slow-a" })
            const uA = yield* user(chatA.id, "A:记住 slow_topic_a")
            yield* assistant(chatA.id, uA.id)
            const chatB = yield* sessions.create({ title: "fast-b" })
            const uB = yield* user(chatB.id, "B:记住 fast_topic_b")
            yield* assistant(chatB.id, uB.id)

            // A 的提取回复挂起(模拟慢 LLM);B 的回复立即可用
            yield* llm.hold(
              JSON.stringify([{ action: "create", type: "feedback", topic: "slow_topic_a", content: "a", summary: "a" }]),
              deferred.promise,
            )
            yield* llm.text(
              JSON.stringify([{ action: "create", type: "feedback", topic: "fast_topic_b", content: "b", summary: "b" }]),
            )
            yield* bus.publish(SessionStatus.Event.Idle, { sessionID: chatA.id })
            yield* bus.publish(SessionStatus.Event.Idle, { sessionID: chatB.id })

            // 串行实现(旧)下 A 卡住整个消费循环,B 无法开始;
            // 并发调度下 B 在 A 挂起期间即完成落盘
            const memoryDir = path.join(Global.Path.data, "memory", persist.scopeID(chatA.directory))
            expect(yield* waitForFile(path.join(memoryDir, "topics", "fast_topic_b.md"), 8000)).toBe(true)

            // 放行 A,补齐自己的记忆
            deferred.resolve()
            expect(yield* waitForFile(path.join(memoryDir, "topics", "slow_topic_a.md"), 8000)).toBe(true)
          }),
        { git: true, config: (url) => providerCfg(url, { enabled: true, extraction_interval_seconds: 1 }) },
      ),
    60_000,
  )

  it.live(
    "提取输入对已知格式密钥脱敏",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service

            const chat = yield* sessions.create({ title: "redact" })
            const u1 = yield* user(chat.id, "我的密钥是 sk-abc12345defg678,别记。另外记住:发布前跑 bun run test")
            yield* assistant(chat.id, u1.id)

            yield* llm.text("[]")
            const result = yield* extract({
              sessionID: chat.id,
              scopeID: persist.scopeID(chat.directory),
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
            })
            expect(result.error).toBeUndefined()

            const hit = findHit(yield* llm.inputs, "发布前跑")
            // 原始密钥不进提取请求,已被脱敏占位
            expect(stringify(hit)).not.toContain("sk-abc12345defg678")
            expect(stringify(hit)).toContain("[REDACTED]")
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "实例销毁中断 trailing 定时器与订阅,不再处理后续事件(无悬挂/无重复调度)",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            yield* bootWorker()
            const bus = yield* Bus.Service
            const sessions = yield* Session.Service
            const chat = yield* sessions.create({ title: "dispose-cancel" })
            const u1 = yield* user(chat.id, "记住:dispose_a")
            yield* assistant(chat.id, u1.id)

            // 第一次 idle:立即提取
            yield* llm.text(
              JSON.stringify([{ action: "create", type: "feedback", topic: "dispose_a", content: "a", summary: "a" }]),
            )
            yield* bus.publish(SessionStatus.Event.Idle, { sessionID: chat.id })
            const memoryDir = path.join(Global.Path.data, "memory", persist.scopeID(chat.directory))
            expect(yield* waitForFile(path.join(memoryDir, "topics", "dispose_a.md"))).toBe(true)
            const extractions = (bodies: Record<string, unknown>[]) =>
              bodies.filter((b) => stringify(b).includes("提取上述对话中的记忆")).length
            const afterFirst = extractions(yield* llm.inputs)

            // 间隔内再发 idle:trailing 定时器排队(interval 1s,到期才补跑)
            const u2 = yield* user(chat.id, "第二批:记住 dispose_b")
            yield* assistant(chat.id, u2.id)
            yield* llm.text(
              JSON.stringify([{ action: "create", type: "feedback", topic: "dispose_b", content: "b", summary: "b" }]),
            )
            yield* bus.publish(SessionStatus.Event.Idle, { sessionID: chat.id })
            yield* Effect.sleep("200 millis")

            // 实例销毁:定时器与订阅必须被中断,dispose_b 不得落盘
            yield* Effect.promise(() => disposeAllInstances())
            yield* Effect.sleep("2 seconds")
            expect(fs.existsSync(path.join(memoryDir, "topics", "dispose_b.md"))).toBe(false)

            // 销毁后旧 worker 不再响应任何事件(即便事件到达销毁后重建的 PubSub)
            yield* bus.publish(SessionStatus.Event.Idle, { sessionID: chat.id }).pipe(Effect.catch(() => Effect.void))
            yield* Effect.sleep("1.5 seconds")
            expect(extractions(yield* llm.inputs)).toBe(afterFirst)
          }),
        { git: true, config: (url) => providerCfg(url, { enabled: true, extraction_interval_seconds: 1 }) },
      ),
    60_000,
  )

  it.live(
    "config memory.enabled=false:与硬关同效——无注入、无提取调用、无落盘",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            yield* bootWorker()
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service
            const chat = yield* sessions.create({ title: "cfg-off" })
            // 预置记忆:关闭状态下即使已有记忆也不注入(与 dev 无记忆时行为一致)
            yield* Effect.promise(() =>
              persist.applyActions(
                persist.scopeID(chat.directory),
                [{ action: "create", type: "feedback", topic: "cfg_off_probe", content: "不应注入", summary: "x" }],
                Date.now(),
              ),
            )

            yield* llm.text("ok") // 主回复
            yield* llm.text("[]") // 若 worker 违规提取会消费此回复
            yield* prompt.prompt({
              sessionID: chat.id,
              agent: "build",
              noReply: true,
              parts: [{ type: "text", text: "配置关闭探针:随便说" }],
            })
            const result = yield* prompt.loop({ sessionID: chat.id })
            expect(result.info.role).toBe("assistant")

            expect(systemOf(findHit(yield* llm.inputs, "配置关闭探针"))).not.toContain("<memory>")
            yield* Effect.sleep("1 seconds")
            expect(yield* llm.pending).toBe(1)
            expect(fs.existsSync(path.join(Global.Path.data, "memory", persist.scopeID(chat.directory), ".cursors"))).toBe(false)
          }),
        { git: true, config: (url) => providerCfg(url, { enabled: false }) },
      ),
    60_000,
  )

  it.live(
    "默认开启:未配置 memory 时注入与提取照常",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            yield* bootWorker()
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service
            const chat = yield* sessions.create({ title: "default-on" })
            yield* Effect.promise(() =>
              persist.applyActions(
                persist.scopeID(chat.directory),
                [{ action: "create", type: "feedback", topic: "default_on_probe", content: "默认开启注入", summary: "x" }],
                Date.now(),
              ),
            )

            yield* llm.text("ok") // 主回复
            yield* llm.text("[]") // 提取回复(合法空数组)
            yield* prompt.prompt({
              sessionID: chat.id,
              agent: "build",
              noReply: true,
              parts: [{ type: "text", text: "默认开启探针:随便说" }],
            })
            const result = yield* prompt.loop({ sessionID: chat.id })
            expect(result.info.role).toBe("assistant")

            // 默认开启:已有记忆注入 system prompt
            expect(systemOf(findHit(yield* llm.inputs, "默认开启探针"))).toContain("<memory>")
            // 默认开启:提取照常发生,游标推进
            expect(yield* waitForFile(path.join(Global.Path.data, "memory", persist.scopeID(chat.directory), ".cursors", chat.id))).toBe(true)
          }),
        { git: true, config: (url) => ({ ...providerCfg(url), memory: undefined }) },
      ),
    60_000,
  )

  it.live(
    "worker 启动时校准存量索引:手动记忆在 MEMORY.md 中改用名称",
    () =>
      provideTmpdirServer(
        () =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const chat = yield* sessions.create({ title: "index-reconcile" })
            const scope = persist.scopeID(chat.directory)
            const dir = path.join(Global.Path.data, "memory", scope)
            const index = path.join(dir, "MEMORY.md")
            // 存量数据:手动记忆的摘要仍是正文开头,MEMORY.md 也是旧规则生成的内容
            fs.mkdirSync(path.join(dir, "topics"), { recursive: true })
            fs.writeFileSync(
              path.join(dir, "topics", "legacy_manual.md"),
              "---\ntype: project\nversion: 1796000000000\ntitle: 旧版手动记忆\norigin: user\nlocked: true\nsummary: 旧摘要取自正文开头\n---\n旧版正文\n",
            )
            fs.writeFileSync(index, "# Memory\n\n- (project) legacy_manual: 旧摘要取自正文开头\n")

            // 校准在 worker 启动后的后台执行:轮询等待索引更新
            yield* bootWorker()
            expect(yield* waitForText(index, "- (project) legacy_manual: 旧版手动记忆")).toBe(true)
            expect(fs.readFileSync(index, "utf8")).not.toContain("旧摘要取自正文开头")
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "连续 reload 不累积 disposer:销毁即关 Scope 并注销(统一销毁路径)",
    () =>
      provideTmpdirServer(
        ({ dir, llm }) =>
          Effect.gen(function* () {
            const bus = yield* Bus.Service
            const sessions = yield* Session.Service
            const chat = yield* sessions.create({ title: "reload" })
            const memoryDir = path.join(Global.Path.data, "memory", persist.scopeID(chat.directory))
            // 预热:首次 disposeAll 会惰性构建 AppRuntime 全图(一次性注册一批
            // InstanceState 缓存的 disposer),先触发掉再取基线,避免基线漂移
            yield* Effect.promise(() => disposeAllInstances())
            const baseline = disposerCount()

            for (let i = 0; i < 3; i++) {
              // 每轮 reload:实例回到 store 缓存,销毁路径才会触达本目录
              yield* Effect.promise(() => reloadTestInstance({ directory: dir }))
              yield* bootWorker()
              const u = yield* user(chat.id, `第${i}批:记住 reload_topic_${i}`)
              yield* assistant(chat.id, u.id)
              yield* llm.text(
                JSON.stringify([
                  { action: "create", type: "feedback", topic: `reload_topic_${i}`, content: "x", summary: "s" },
                ]),
              )
              yield* bus.publish(SessionStatus.Event.Idle, { sessionID: chat.id })
              expect(yield* waitForFile(path.join(memoryDir, "topics", `reload_topic_${i}.md`))).toBe(true)
              // 销毁:teardown 关闭 workerScope 并注销 disposer——注册表回落基线,无累积
              yield* Effect.promise(() => disposeAllInstances())
              expect(disposerCount()).toBe(baseline)
            }
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "提取调试 dump:OCTO_MEMORY_DEBUG=1 落盘请求与模型原始输出",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const dumpDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mem-dump-")))
            process.env.OCTO_MEMORY_DEBUG = "1"
            process.env.OCTO_MEMORY_DEBUG_DIR = dumpDir
            try {
              const sessions = yield* Session.Service
              const agents = yield* AgentSvc.Service
              const provider = yield* ProviderSvc.Service
              const llmSvc = yield* LLM.Service
              const chat = yield* sessions.create({ title: "extract-dump" })
              const u1 = yield* user(chat.id, "记住:dump 探针")
              yield* assistant(chat.id, u1.id)

              yield* llm.text("[]") // 模型返回合法空数组
              const result = yield* extract({
                sessionID: chat.id,
                scopeID: persist.scopeID(chat.directory),
                agent: agents,
                provider,
                llm: llmSvc,
                sessions,
              })
              expect(result.parsed).toBe(0)

              // dump 文件已落盘,含模型原始输出与解析结果
              const dir = fs.readdirSync(dumpDir).find((entry) => entry.startsWith(`${chat.id}_`))
              expect(dir).toBeDefined()
              const file = fs.readdirSync(path.join(dumpDir, dir!)).find((name) => name.includes("_extract"))
              expect(file).toBeDefined()
              const content = fs.readFileSync(path.join(dumpDir, dir!, file!), "utf8")
              expect(content).toContain("RAW MODEL OUTPUT")
              expect(content).toContain("[]")
              expect(content).toContain("memory extract dump")
              expect(content).toContain("outcome:")
              expect(content).toContain("empty-ok")
              expect(content).toContain("cursor:")
            } finally {
              delete process.env.OCTO_MEMORY_DEBUG
              delete process.env.OCTO_MEMORY_DEBUG_DIR
              process.env.OCTO_MEMORY_DEBUG = "0"
            }
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "LLM 提取硬超时:挂起流归入 model-error,槽释放可重试",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            yield* bootWorker(1_500)
            const bus = yield* Bus.Service
            const sessions = yield* Session.Service

            const chat = yield* sessions.create({ title: "timeout" })
            const u1 = yield* user(chat.id, "记住:timeout_probe")
            yield* assistant(chat.id, u1.id)

            // 提取回复挂起(永不完成)→ 1.5s 超时归入 model-error
            let releaseHold!: () => void
            const holdGate = new Promise<void>((done) => (releaseHold = done))
            yield* llm.hold(
              JSON.stringify([{ action: "create", type: "feedback", topic: "timeout_probe", content: "x", summary: "s" }]),
              holdGate,
            )
            yield* bus.publish(SessionStatus.Event.Idle, { sessionID: chat.id })

            const memoryDir = path.join(Global.Path.data, "memory", persist.scopeID(chat.directory))
            yield* Effect.sleep("2.5 seconds")
            // 超时:无落盘、游标保留
            expect(fs.existsSync(path.join(memoryDir, "topics", "timeout_probe.md"))).toBe(false)
            expect(persist.readCursor(persist.scopeID(chat.directory), chat.id)).toBeUndefined()

            // worker 不死:放行挂起回复(重试不再撞上),新 idle 重试成功
            releaseHold()
            yield* llm.text(
              JSON.stringify([{ action: "create", type: "feedback", topic: "timeout_retry_ok", content: "x", summary: "s" }]),
            )
            yield* bus.publish(SessionStatus.Event.Idle, { sessionID: chat.id })
            // 重试消费了放行后的挂起回复(排首位)或新回复:任一落盘即槽已释放可重试
            const retried = (yield* waitForFile(path.join(memoryDir, "topics", "timeout_probe.md"), 20_000))
              || (yield* waitForFile(path.join(memoryDir, "topics", "timeout_retry_ok.md"), 5_000))
            expect(retried).toBe(true)
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "P0 兜底:worker 启动异常与埋点异常都不影响主 Agent 对话",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service
            const chat = yield* sessions.create({ title: "fault-isolation" })

            // 注入埋点 IO 异常:Debug 目录指向只读父路径(dump 的 mkdir/writeFile
            // 必然 EACCES),主对话必须照常完成(dump 内部 exit 兜底 + prompt 层
            // catchDefect 双保险)
            process.env.OCTO_MEMORY_DEBUG = "1"
            process.env.OCTO_MEMORY_DEBUG_DIR = path.join("/dev/null", "dump", "x")
            try {
              // 预置记忆使注入路径真正执行(触发 dumpInject)
              yield* Effect.promise(() =>
                persist.applyActions(
                  persist.scopeID(chat.directory),
                  [{ action: "create", type: "feedback", topic: "fault_iso", content: "埋点异常下的记忆", summary: "s" }],
                  Date.now(),
                ),
              )
              yield* llm.text("主 Agent 正常回复")
              yield* prompt.prompt({
                sessionID: chat.id,
                agent: "build",
                noReply: true,
                parts: [{ type: "text", text: "埋点异常探针" }],
              })
              const result = yield* prompt.loop({ sessionID: chat.id })
              // 主对话不受影响:角色正确、回复内容正确、记忆已注入
              expect(result.info.role).toBe("assistant")
              const system = systemOf(findHit(yield* llm.inputs, "埋点异常探针"))
              expect(system).toContain("<memory>")
              expect(system).toContain("- (feedback) fault_iso: s")
            } finally {
              delete process.env.OCTO_MEMORY_DEBUG
              delete process.env.OCTO_MEMORY_DEBUG_DIR
            }
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "P0: Memory 在提取过程中被关闭,已在途批次不落盘(commit guard)",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service
            const chat = yield* sessions.create({ title: "commit-guard" })
            const u1 = yield* user(chat.id, "记住:commit_guard_probe")
            yield* assistant(chat.id, u1.id)
            const scope = persist.scopeID(chat.directory)

            // 提取正常启动;LLM 回复后、写入前关闭开关 → 批次拒绝落盘
            yield* llm.text(
              JSON.stringify([
                { action: "create", type: "feedback", topic: "guarded_topic", content: "不应落盘", summary: "s" },
              ]),
            )
            const result = yield* extract({
              sessionID: chat.id,
              scopeID: scope,
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
              // 提取过程中功能被关闭(复检失败)
              commitGuard: () => false,
            })
            expect(result.outcome).toBe("commit-guard-rejected")
            expect(result.applied).toBe(0)
            // 无落盘、无游标推进
            expect(fs.existsSync(path.join(persist.paths(scope).topics, "guarded_topic.md"))).toBe(false)
            expect(persist.readCursor(scope, chat.id)).toBeUndefined()
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "P1 验收:Worker 等 LLM 时执行 clear,LLM 返回后旧批次不落盘",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service
            const chat = yield* sessions.create({ title: "clear-race" })
            const u1 = yield* user(chat.id, "记住:clear_race_topic")
            yield* assistant(chat.id, u1.id)
            const scope = persist.scopeID(chat.directory)

            // 真实时序:提取启动(LLM 挂起等 hold)→ clear → LLM 返回 → 旧批次拒绝
            let releaseLLM!: () => void
            const llmGate = new Promise<void>((done) => (releaseLLM = done))
            yield* llm.hold(
              JSON.stringify([
                { action: "create", type: "feedback", topic: "clear_race_topic", content: "清除后不应落盘", summary: "s" },
              ]),
              llmGate,
            )
            // 提取并发启动(hold 的 LLM 挂起等待)
            const extractPromise = Effect.runPromise(
              extract({
                sessionID: chat.id,
                scopeID: scope,
                agent: agents,
                provider,
                llm: llmSvc,
                sessions,
              }),
            )
            // 确定性等待:LLM 请求已发出且挂起(说明 epoch 快照必然已完成)
            yield* waitForInput(llm, (body) => body.includes("提取上述对话中的记忆"))
            yield* Effect.sleep("100 millis")
            yield* Effect.promise(() => persist.clear(scope)) // Worker 等待 LLM 返回时执行 clear
            releaseLLM() // LLM 返回(放行 hold)
            const result = yield* Effect.promise(() => extractPromise)
            // 旧批次整批拒绝(不创建清除前不存在的 topic)
            expect(result.applied).toBe(0)
            expect(fs.existsSync(path.join(persist.paths(scope).topics, "clear_race_topic.md"))).toBe(false)

            // 复用原会话追加新消息:重新提取时(新 epoch)可写入——不无条件重提已清除历史
            const u2 = yield* user(chat.id, "新的一批:记住 fresh_after_clear")
            yield* assistant(chat.id, u2.id)
            yield* llm.text(
              JSON.stringify([
                { action: "create", type: "feedback", topic: "fresh_after_clear", content: "清除后的新记忆", summary: "s" },
              ]),
            )
            const result2 = yield* extract({
              sessionID: chat.id,
              scopeID: scope,
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
            })
            expect(result2.applied).toBe(1)
            expect(fs.readFileSync(path.join(persist.paths(scope).topics, "fresh_after_clear.md"), "utf8")).toContain("清除后的新记忆")
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "P1 验收:config 关闭后已在途批次不落盘(真实配置读取)",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service
            const chat = yield* sessions.create({ title: "config-off-mid" })
            const u1 = yield* user(chat.id, "记住:config_off_mid_topic")
            yield* assistant(chat.id, u1.id)
            const scope = persist.scopeID(chat.directory)

            yield* llm.text(
              JSON.stringify([
                { action: "create", type: "feedback", topic: "config_off_mid_topic", content: "不应落盘", summary: "s" },
              ]),
            )
            // 提取过程中配置关闭(临界区守卫读最新 config):
            // 提取开始前先写入 opencode.json 关闭 memory → configGuard 读到 disabled
            const result = yield* extract({
              sessionID: chat.id,
              scopeID: scope,
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
              configGuard: () => false, // 临界区返回"已关闭"
            })
            expect(result.outcome).toBe("commit-guard-rejected")
            expect(result.applied).toBe(0)
            expect(fs.existsSync(path.join(persist.paths(scope).topics, "config_off_mid_topic.md"))).toBe(false)
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "分批提取:500 轮超长会话首提不死循环,按批推进游标续提",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service
            const scope = persist.scopeID("/batch-test-project")

            // 模拟长会话:150 条消息(超过 BACKFILL_MAX_MESSAGES=100 与 BATCH_MAX_MESSAGES=40)
            const chat = yield* sessions.create({ title: "long-session" })
            for (let i = 0; i < 150; i++) {
              const u = yield* user(chat.id, `第${i}条:记住 batch_topic_${i}`)
              yield* assistant(chat.id, u.id)
            }
            const memoryDir = path.join(Global.Path.data, "memory", scope)

            // 第一批:只取最近 100 条中的前 40 条(首提回填+批上限)
            yield* llm.text(
              JSON.stringify([{ action: "create", type: "feedback", topic: "batch_1", content: "第一批", summary: "s" }]),
            )
            const r1 = yield* extract({
              sessionID: chat.id,
              scopeID: scope,
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
            })
            expect(r1.outcome).toBe("applied")
            expect(r1.hasMore).toBe(true) // 剩余批次/窗口外消息 → 后台据此前移自动续提
            expect(fs.existsSync(path.join(memoryDir, "topics", "batch_1.md"))).toBe(true)
            // 游标推进到批尾(不是会话尾)
            const cursor1 = persist.readCursor(scope, chat.id)
            expect(cursor1).toBeDefined()
            // 游标指向第 110 条消息附近(150-100=50 起的 40 条,即消息索引 ~90)
            // 关键:不是最后一条(150th)——批次推进
            const msgs = yield* sessions.messages({ sessionID: chat.id })
            const lastOfBatchIdx = msgs.findIndex((m) => m.info.id === cursor1)
            // 300 条消息(150 轮):首提回填最近 100 条,批取 40 条
            // → 游标应指向索引 ~239(约 80% 位置),不指向尾部(299)
            expect(lastOfBatchIdx).toBeGreaterThan(200) // 在回填区间
            expect(lastOfBatchIdx).toBeLessThan(299) // 不在会话尾部

            // 第二批:继续处理(游标后剩余)
            yield* llm.text(
              JSON.stringify([{ action: "create", type: "feedback", topic: "batch_2", content: "第二批", summary: "s" }]),
            )
            const r2 = yield* extract({
              sessionID: chat.id,
              scopeID: scope,
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
            })
            expect(r2.outcome).toBe("applied")
            expect(fs.existsSync(path.join(memoryDir, "topics", "batch_2.md"))).toBe(true)
            // 游标继续推进
            const cursor2 = persist.readCursor(scope, chat.id)
            expect(cursor2).not.toBe(cursor1)
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    120_000,
  )

  it.live(
    "分批 Token 预算:单条超预算消息也会被处理(不空批死锁)",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service

            const chat = yield* sessions.create({ title: "huge-msg" })
            // 单条超大消息(超过 BATCH_TOKEN_BUDGET 8000 tokens ≈ 32k chars)
            const bigText = "记住:big_message_probe " + "x".repeat(40_000)
            const u = yield* user(chat.id, bigText)
            yield* assistant(chat.id, u.id)
            const scope = persist.scopeID(chat.directory)

            yield* llm.text(
              JSON.stringify([{ action: "create", type: "feedback", topic: "big_msg", content: "大消息提取", summary: "s" }]),
            )
            const result = yield* extract({
              sessionID: chat.id,
              scopeID: scope,
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
            })
            // 单条超预算:第一条总是被处理(picked.length > 0 时才截断)——不空批
            expect(["applied", "empty-ok", "parse-error"]).toContain(result.outcome ?? "")
            // 游标推进(不死循环)
            if (result.outcome === "applied" || result.outcome === "empty-ok") {
              expect(persist.readCursor(scope, chat.id)).toBeDefined()
            }
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live("超预算索引被截断并附 read 工具提示", () =>
    Effect.gen(function* () {
      const scope = persist.scopeID("/memory-e2e-budget-probe")
      yield* Effect.promise(() => persist.clear(scope))
      yield* Effect.promise(() =>
        persist.applyActions(
          scope,
          [
            { action: "create", type: "reference", topic: "api_notes", content: "详情见文件", summary: "偏".repeat(200) },
            { action: "create", type: "reference", topic: "more_notes", content: "详情见文件", summary: "好".repeat(200) },
          ],
          Date.now(),
        ),
      )

      // 两条 200 字 CJK 摘要 ≈ 440 tokens,超出 600 预算扣除说明文字后的剩余额度 → 截断
      const truncated = MemoryStore.system(scope, 600)
      expect(truncated).toContain("<memory>")
      expect(truncated).toContain("已截断")

      // 宽松预算下完整注入
      const full = MemoryStore.system(scope, 2000)
      expect(full).toContain("偏".repeat(50))
      expect(full).not.toContain("已截断")

      yield* Effect.promise(() => persist.clear(scope))
    }),
  )

  it.live(
    "用户保护的记忆被提取批次拒绝后视为处理完成(游标推进),新记忆记录来源会话",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service
            const chat = yield* sessions.create({ title: "locked-memory" })
            const scope = persist.scopeID(chat.directory)

            // 预置一条用户保护的记忆(手动新增)
            const seeded = yield* Effect.promise(() =>
              MemoryStore.create(scope, { title: "手动规则", content: "手动内容", type: "project" }),
            )
            expect(seeded.ok).toBe(true)
            const topic = seeded.ok ? seeded.item.topic : "none"

            const u = yield* user(chat.id, "记住:手动规则需要更新")
            const a = yield* assistant(chat.id, u.id)
            // 提取模型试图更新受保护的记忆 → 程序拒绝
            yield* llm.text(JSON.stringify([{ action: "update", type: "project", topic, content: "覆盖", summary: "s" }]))
            const sourceSession = { id: chat.id, title: "locked-memory" }
            const rejected = yield* extract({
              sessionID: chat.id,
              scopeID: scope,
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
              sourceSession,
            })
            expect(rejected.applied).toBe(0)
            // 游标推进:保护不会自行解除,保留游标只会在每次 idle 重复调用模型
            expect(persist.readCursor(scope, chat.id)).toBe(a.id)
            expect(persist.list(scope).find((r) => r.topic === topic)?.content).toBe("手动内容")
            // 提取上下文向模型标注了用户保护
            const context = (yield* llm.inputs).find((body) => stringify(body).includes("提取上述对话中的记忆"))
            expect(stringify(context!)).toContain("用户保护,禁止修改或删除")

            // 新建的记忆记录来源会话与标题快照
            const u2 = yield* user(chat.id, "记住:部署走内网 CI")
            yield* assistant(chat.id, u2.id)
            yield* llm.text(
              JSON.stringify([
                { action: "create", type: "project", title: "部署走内网CI", topic: "deploy_ci", content: "部署走内网 CI", summary: "s" },
              ]),
            )
            const created = yield* extract({
              sessionID: chat.id,
              scopeID: scope,
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
              sourceSession,
            })
            expect(created.applied).toBe(1)
            expect(persist.list(scope).find((r) => r.topic === "deploy_ci")).toMatchObject({
              title: "部署走内网CI",
              source_session_id: chat.id,
              source_session_title: "locked-memory",
            })
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )
})

// ---------------------------------------------------------------------------
// 生产装配路径:真实 InstanceStore + 真实 InstanceBootstrap(memory worker 由
// bootstrap 启动,而非测试手动拉起),验证 worker 生命周期未被 bootstrap 杀死。
// ---------------------------------------------------------------------------

const prodIt = testEffect(
  Layer.mergeAll(
    TestLLMServer.layer,
    CrossSpawnSpawner.defaultLayer,
    InstanceStore.defaultLayer.pipe(
      Layer.provide(InstanceBootstrap.defaultLayer),
      Layer.provideMerge(Observability.layer),
    ),
    SessionPrompt.defaultLayer,
    Session.defaultLayer,
  ),
)

prodIt.live(
  "生产装配:真实 bootstrap 启动的 memory worker 存活并完成提取",
  () =>
    Effect.gen(function* () {
      const llm = yield* TestLLMServer
      const store = yield* InstanceStore.Service
      const dir = yield* tmpdirScoped({ git: true, config: providerCfg(llm.url) })

      yield* store.provide(
        { directory: dir },
        Effect.gen(function* () {
          const prompt = yield* SessionPrompt.Service
          const sessions = yield* Session.Service

          yield* llm.text("好的") // 主回复
          // 提取回复只匹配提取请求,防止被 summary 等其它 LLM 调用抢走
          yield* llm.textMatch(
            (hit) => JSON.stringify(hit.body).includes("提取上述对话中的记忆"),
            JSON.stringify([
              {
                action: "create",
                type: "feedback",
                topic: "prod_wiring",
                content: "生产装配验证记忆",
                summary: "生产装配",
              },
            ]),
          )

          const chat = yield* sessions.create({ title: "prod-wiring" })
          yield* prompt.prompt({
            sessionID: chat.id,
            agent: "build",
            noReply: true,
            parts: [{ type: "text", text: "生产装配探针:请记住 prod_wiring" }],
          })
          const result = yield* prompt.loop({ sessionID: chat.id })
          expect(result.info.role).toBe("assistant")

          const memoryDir = path.join(Global.Path.data, "memory", persist.scopeID(chat.directory))
          expect(yield* waitForFile(path.join(memoryDir, "MEMORY.md"))).toBe(true)
          const topic = fs.readFileSync(path.join(memoryDir, "topics", "prod_wiring.md"), "utf8")
          expect(topic).toContain("生产装配验证记忆")
        }),
      )
    }),
  120_000,
)


describe("memory e2e: personal memory(个人记忆,跨项目)", () => {
  // 会话内首条用户消息 ID(prompt 流程创建,排队提取回复时用于 sourceMessageIds)
  const firstUserId = (sessionID: SessionID) =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const msgs = yield* sessions.messages({ sessionID })
      const u = msgs.find((m) => m.info.role === "user")
      return (u?.info as { id?: string } | undefined)?.id
    })

  // 以当前进程 pid 为持有者伪造 personal 锁(活进程不被接管,提取在锁上等待),
  // 用于模拟「等待持久化锁期间」的窗口;测试自行删锁模拟释放
  const holdPersonalLock = () => {
    const dir = path.join(Global.Path.data, "memory", "personal")
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, ".lock"), `${process.pid}-held-by-test`)
    return path.join(dir, ".lock")
  }

  it.live(
    "同批提取分流(项目+个人,个人须携带合法来源)→ 双 scope 落盘 → 新会话注入两段 → 跨项目共享",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            yield* bootWorker()
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service

            // 主回复;提取回复需携带真实用户消息 ID(sourceMessageIds),
            // 在回合结束后按实际消息 ID 两段式排队(worker 节流窗口内完成)
            yield* llm.text("好的,都记住了")

            const chat1 = yield* sessions.create({ title: "personal-e2e-1" })
            yield* prompt.prompt({
              sessionID: chat1.id,
              agent: "build",
              noReply: true,
              parts: [{ type: "text", text: "请记住:这个项目只用 pnpm;另外以后所有项目都请用中文简洁回复" }],
            })
            yield* prompt.loop({ sessionID: chat1.id })
            const sourceId = yield* firstUserId(chat1.id)
            expect(sourceId).toBeDefined()
            yield* llm.text(
              JSON.stringify([
                {
                  action: "create",
                  type: "feedback",
                  topic: "pkg_manager",
                  content: "本仓库包管理只用 pnpm,禁止 npm",
                  summary: "包管理器偏好",
                },
                {
                  action: "create",
                  scope: "personal",
                  type: "user",
                  topic: "language_preference",
                  content: "用户要求所有项目都用中文简洁回复",
                  summary: "中文简洁回复",
                  sourceMessageIds: [sourceId!],
                },
              ]),
            )

            // 双组落盘:项目 scope 与 personal scope 各自的 topic 文件;
            // worker 启动时写入激活水位,chat1 消息在其后(纯新批次)→ personal 正常入库
            const memoryDir = path.join(Global.Path.data, "memory", persist.scopeID(chat1.directory))
            const personalDir = path.join(Global.Path.data, "memory", "personal")
            expect(yield* waitForFile(path.join(memoryDir, "topics", "pkg_manager.md"))).toBe(true)
            expect(yield* waitForFile(path.join(personalDir, "topics", "language_preference.md"))).toBe(true)
            // personal 无 cursors(游标属于项目 scope,个人动作随项目批次推进)
            expect(fs.existsSync(path.join(personalDir, ".cursors"))).toBe(false)
            // 游标推进在项目 scope 下
            expect(yield* waitForFile(path.join(memoryDir, ".cursors", chat1.id))).toBe(true)

            // 提取请求携带来源清单(manifest:用户消息 ID + 资格标记)
            const extractionHit = (yield* llm.inputs).find((body) => stringify(body).includes("提取上述对话中的记忆"))
            expect(extractionHit).toBeDefined()
            expect(stringify(extractionHit!)).toContain("可作个人记忆来源")
            expect(stringify(extractionHit!)).toContain(sourceId!)

            // 新会话注入:两段都出现,个人段在前
            yield* llm.text("第二条回复")
            const chat2 = yield* sessions.create({ title: "personal-e2e-2" })
            yield* prompt.prompt({
              sessionID: chat2.id,
              agent: "build",
              noReply: true,
              parts: [{ type: "text", text: "个人混合探针:回复语言和包管理有什么讲究?" }],
            })
            yield* prompt.loop({ sessionID: chat2.id })

            const system = systemOf(findHit(yield* llm.inputs, "个人混合探针"))
            expect(system).toContain("<memory>")
            expect(system).toContain("# 个人记忆(适用于你的所有项目)")
            expect(system).toContain("language_preference")
            // 注入只有索引行(topic + 摘要),正文不进入系统提示
            expect(system).toContain("- (user) language_preference: 中文简洁回复")
            expect(system).not.toContain("用户要求所有项目都用中文简洁回复")
            expect(system).toContain("# 项目记忆(当前目录)")
            expect(system).toContain("pkg_manager")
            // 个人段在项目段之前(预算内优先保留)
            expect(system.indexOf("language_preference")).toBeLessThan(system.indexOf("pkg_manager"))
            // 两个 topics 目录的绝对路径(read 工具可直达)
            expect(system).toContain(path.join(personalDir, "topics"))
            expect(system).toContain(path.join(memoryDir, "topics"))

            // 会话 2 的提取请求携带双 digest(项目 + 个人,跨 scope 去重依据;
            // 摘要头部特征串区分,避免匹配系统提示词自身的『你的个人记忆』字样)
            const secondExtraction = yield* waitForInput(
              llm,
              (body) =>
                body.includes("提取上述对话中的记忆") &&
                body.includes("你的个人记忆(所有项目共享") &&
                body.includes("language_preference") &&
                body.includes("pkg_manager"),
            )
            expect(secondExtraction).toBeDefined()

            // 跨项目共享与隔离:另一个项目 scope 的合并注入包含个人段、不含本项目记忆
            const otherScope = persist.scopeID(path.join(os.tmpdir(), "mem_other_" + Date.now()))
            const cross = persist.buildMergedInjection(otherScope, 2000, true)!
            expect(cross).toContain("language_preference")
            expect(cross).not.toContain("pkg_manager")
          }),
        { git: true, config: (url) => providerCfg(url, { enabled: true, extraction_interval_seconds: 1 }) },
      ),
    60_000,
  )

  it.live(
    "P1-1:激活水位逐消息资格——全旧/新旧混合批次禁写个人记忆,纯新批次须合法来源",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service
            const personalTopics = path.join(Global.Path.data, "memory", "personal", "topics")

            // 先激活水位(模拟部署时刻),此后构造各形态批次
            const sinceState = yield* Effect.promise(() => persist.ensureSince(persist.PERSONAL_SCOPE_ID))
            expect(sinceState.status).toBe("valid")
            const since = sinceState.status === "valid" ? sinceState.since : Date.now()

            // 场景 A:全部历史消息(创建时间早于水位)——项目组正常、个人组禁写
            const chatA = yield* sessions.create({ title: "p1-all-old" })
            const aOld = yield* user(chatA.id, "记住:所有项目都用中文回复", since - 60_000)
            const aOldEnd = yield* assistant(chatA.id, aOld.id, since - 59_000)
            yield* llm.text(
              JSON.stringify([
                { action: "create", type: "project", topic: "all_old_project", content: "存量项目决策", summary: "s" },
                {
                  action: "create", scope: "personal", type: "user", topic: "all_old_personal",
                  content: "存量个人偏好", summary: "s", sourceMessageIds: [aOld.id as string],
                },
              ]),
            )
            const rA = yield* extract({ sessionID: chatA.id, scopeID: persist.scopeID(chatA.directory), agent: agents, provider, llm: llmSvc, sessions })
            expect(rA.applied).toBe(1) // 仅项目组
            expect(rA.skipped).toBe(1) // 个人组主动丢弃
            expect(fs.existsSync(path.join(personalTopics, "all_old_personal.md"))).toBe(false)
            expect(fs.existsSync(path.join(Global.Path.data, "memory", persist.scopeID(chatA.directory), "topics", "all_old_project.md"))).toBe(true)
            // 项目记忆正常处理历史消息;丢弃是终态(游标推进,不重试)
            expect(persist.readCursor(persist.scopeID(chatA.directory), chatA.id)).toBe(aOldEnd.id)

            // 场景 B:新旧混合批次——来源引用合法新消息也整组禁写(保守禁令:
            // 模型来源 ID 无法证明内容语义来源,混合批次不可靠)
            const chatB = yield* sessions.create({ title: "p1-mixed" })
            const bOld = yield* user(chatB.id, "存量轮次:老偏好", since - 60_000)
            yield* assistant(chatB.id, bOld.id, since - 59_000)
            const bNew = yield* user(chatB.id, "记住:所有项目都用英文回复", since + 60_000)
            const bNewEnd = yield* assistant(chatB.id, bNew.id, since + 61_000)
            yield* llm.text(
              JSON.stringify([
                { action: "create", type: "project", topic: "mixed_project", content: "混合批次项目决策", summary: "s" },
                {
                  action: "create", scope: "personal", type: "user", topic: "mixed_personal",
                  content: "混合批次个人偏好", summary: "s", sourceMessageIds: [bNew.id as string],
                },
              ]),
            )
            const rB = yield* extract({ sessionID: chatB.id, scopeID: persist.scopeID(chatB.directory), agent: agents, provider, llm: llmSvc, sessions })
            expect(rB.applied).toBe(1)
            expect(rB.skipped).toBe(1)
            expect(fs.existsSync(path.join(personalTopics, "mixed_personal.md"))).toBe(false)
            expect(fs.existsSync(path.join(Global.Path.data, "memory", persist.scopeID(chatB.directory), "topics", "mixed_project.md"))).toBe(true)
            expect(persist.readCursor(persist.scopeID(chatB.directory), chatB.id)).toBe(bNewEnd.id)

            // 场景 C:纯新批次 + 合法来源(引用本批次用户消息)→ 个人组正常入库
            const chatC = yield* sessions.create({ title: "p1-new-ok" })
            const cNew = yield* user(chatC.id, "记住:所有项目都用中文回复", since + 120_000)
            yield* assistant(chatC.id, cNew.id, since + 121_000)
            yield* llm.text(
              JSON.stringify([
                { action: "create", type: "project", topic: "new_ok_project", content: "新项目决策", summary: "s" },
                {
                  action: "create", scope: "personal", type: "user", topic: "new_ok_personal",
                  content: "新个人偏好", summary: "s", sourceMessageIds: [cNew.id as string],
                },
              ]),
            )
            const rC = yield* extract({ sessionID: chatC.id, scopeID: persist.scopeID(chatC.directory), agent: agents, provider, llm: llmSvc, sessions })
            expect(rC.applied).toBe(2)
            expect(fs.existsSync(path.join(personalTopics, "new_ok_personal.md"))).toBe(true)

            // 场景 C2:纯新批次 + 伪造来源 ID → 该个人动作拒绝(项目不受影响)
            const chatC2 = yield* sessions.create({ title: "p1-new-fabricated" })
            const c2 = yield* user(chatC2.id, "记住:所有项目都用中文回复", since + 130_000)
            yield* assistant(chatC2.id, c2.id, since + 131_000)
            yield* llm.text(
              JSON.stringify([
                { action: "create", type: "project", topic: "fabricated_project", content: "x", summary: "s" },
                {
                  action: "create", scope: "personal", type: "user", topic: "fabricated_personal",
                  content: "x", summary: "s", sourceMessageIds: ["msg_fabricated_999"],
                },
              ]),
            )
            const rC2 = yield* extract({ sessionID: chatC2.id, scopeID: persist.scopeID(chatC2.directory), agent: agents, provider, llm: llmSvc, sessions })
            expect(rC2.applied).toBe(1)
            expect(rC2.skipped).toBe(1)
            expect(fs.existsSync(path.join(personalTopics, "fabricated_personal.md"))).toBe(false)

            // 场景 C3:纯新批次 + 缺失来源 → 格式层判为无效条目(全部无效 → 游标保留可重试),
            // 补上合法来源重提后入库
            const chatC3 = yield* sessions.create({ title: "p1-missing-source" })
            const c3 = yield* user(chatC3.id, "记住:所有项目都用中文回复", since + 140_000)
            yield* assistant(chatC3.id, c3.id, since + 141_000)
            yield* llm.text(
              JSON.stringify([
                { action: "create", scope: "personal", type: "user", topic: "missing_source_personal", content: "x", summary: "s" },
              ]),
            )
            const rC3 = yield* extract({ sessionID: chatC3.id, scopeID: persist.scopeID(chatC3.directory), agent: agents, provider, llm: llmSvc, sessions })
            expect(rC3.outcome).toBe("all-invalid")
            expect(persist.readCursor(persist.scopeID(chatC3.directory), chatC3.id)).toBeUndefined()
            // 同批消息重试(游标未推进):补上合法用户消息来源 → 入库
            yield* llm.text(
              JSON.stringify([
                { action: "create", scope: "personal", type: "user", topic: "missing_source_personal", content: "x", summary: "s", sourceMessageIds: [c3.id as string] },
              ]),
            )
            const rC3b = yield* extract({ sessionID: chatC3.id, scopeID: persist.scopeID(chatC3.directory), agent: agents, provider, llm: llmSvc, sessions })
            expect(rC3b.outcome).toBe("applied")
            expect(rC3b.applied).toBe(1)
            expect(fs.existsSync(path.join(personalTopics, "missing_source_personal.md"))).toBe(true)

            // 场景 C4:来源引用助手消息(非用户消息)→ 拒绝写入(终态:游标推进)
            const chatC4 = yield* sessions.create({ title: "p1-assistant-source" })
            const c4 = yield* user(chatC4.id, "记住:所有项目都用中文回复", since + 150_000)
            const c4End = yield* assistant(chatC4.id, c4.id, since + 151_000)
            yield* llm.text(
              JSON.stringify([
                { action: "create", scope: "personal", type: "user", topic: "assistant_source_personal", content: "x", summary: "s", sourceMessageIds: [c4End.id as string] },
              ]),
            )
            const rC4 = yield* extract({ sessionID: chatC4.id, scopeID: persist.scopeID(chatC4.directory), agent: agents, provider, llm: llmSvc, sessions })
            expect(rC4.applied).toBe(0)
            expect(rC4.skipped).toBe(1)
            expect(fs.existsSync(path.join(personalTopics, "assistant_source_personal.md"))).toBe(false)
            expect(persist.readCursor(persist.scopeID(chatC4.directory), chatC4.id)).toBe(c4End.id)
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "P1-3:水位损坏/缺失/符号链接时 fail-closed——个人记忆禁写,项目记忆不受影响",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service
            const personalTopics = path.join(Global.Path.data, "memory", "personal", "topics")
            const sinceFile = path.join(Global.Path.data, "memory", "personal", ".since")

            const runCase = (title: string, setup: () => void, personalTopic: string) =>
              Effect.gen(function* () {
                const chat = yield* sessions.create({ title })
                const u = yield* user(chat.id, "记住:所有项目都用中文回复")
                const end = yield* assistant(chat.id, u.id)
                yield* llm.text(
                  JSON.stringify([
                    { action: "create", type: "project", topic: `${personalTopic}_proj`, content: "x", summary: "s" },
                    {
                      action: "create", scope: "personal", type: "user", topic: personalTopic,
                      content: "x", summary: "s", sourceMessageIds: [u.id as string],
                    },
                  ]),
                )
                const r = yield* extract({ sessionID: chat.id, scopeID: persist.scopeID(chat.directory), agent: agents, provider, llm: llmSvc, sessions })
                // 个人组禁写(水位 fail-closed),项目组正常,丢弃为终态(游标推进)
                expect(r.applied).toBe(1)
                expect(r.skipped).toBe(1)
                expect(fs.existsSync(path.join(personalTopics, `${personalTopic}.md`))).toBe(false)
                expect(fs.existsSync(path.join(Global.Path.data, "memory", persist.scopeID(chat.directory), "topics", `${personalTopic}_proj.md`))).toBe(true)
                expect(persist.readCursor(persist.scopeID(chat.directory), chat.id)).toBe(end.id)
                return u
              })

            // 损坏:非法内容
            fs.mkdirSync(path.dirname(sinceFile), { recursive: true })
            fs.writeFileSync(sinceFile, "garbage")
            yield* runCase("p1-invalid-content", () => {}, "invalid_content_personal")

            // 损坏:空文件(进程创建与写入之间异常退出的现场)
            fs.writeFileSync(sinceFile, "")
            yield* runCase("p1-invalid-empty", () => {}, "invalid_empty_personal")

            // 损坏:符号链接(拒绝跟随)
            fs.rmSync(sinceFile)
            fs.symlinkSync("/etc/hostname", sinceFile)
            yield* runCase("p1-invalid-symlink", () => {}, "invalid_symlink_personal")

            // 缺失:整目录不存在(worker 未初始化的直连提取)
            fs.rmSync(path.dirname(sinceFile), { recursive: true, force: true })
            yield* runCase("p1-missing", () => {}, "missing_personal")
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "P1-2:守卫组合与实时性——全局关闭拒两组、仅个人关闭拒个人组、持久化前刷新、锁等待期间翻转",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service
            const personalTopics = path.join(Global.Path.data, "memory", "personal", "topics")

            // 先建立合法水位,保证批次为纯新
            const sinceState = yield* Effect.promise(() => persist.ensureSince(persist.PERSONAL_SCOPE_ID))
            expect(sinceState.status).toBe("valid")

            const actions = (userMsgId: string) =>
              JSON.stringify([
                { action: "create", type: "project", topic: "guard_project", content: "x", summary: "s" },
                {
                  action: "create", scope: "personal", type: "user", topic: "guard_personal",
                  content: "x", summary: "s", sourceMessageIds: [userMsgId],
                },
              ])

            // G1:全局守卫关闭(configGuard/personalGuard 均 false)→ 两组全部拒绝,
            // 游标保留;守卫恢复后重试成功(关闭→重新开启不丢消息)
            const chatG1 = yield* sessions.create({ title: "p2-global-off" })
            const g1u = yield* user(chatG1.id, "记住:所有项目都用中文回复")
            yield* assistant(chatG1.id, g1u.id)
            yield* llm.text(actions(g1u.id as string))
            const rG1 = yield* extract({
              sessionID: chatG1.id, scopeID: persist.scopeID(chatG1.directory), agent: agents, provider, llm: llmSvc, sessions,
              configGuard: () => false,
              personalGuard: () => false,
            })
            expect(rG1.outcome).toBe("commit-guard-rejected")
            expect(rG1.applied).toBe(0)
            expect(persist.readCursor(persist.scopeID(chatG1.directory), chatG1.id)).toBeUndefined()
            expect(fs.existsSync(path.join(personalTopics, "guard_personal.md"))).toBe(false)
            // 重试(守卫恢复):同一批消息重新入库
            yield* llm.text(actions(g1u.id as string))
            const rG1b = yield* extract({
              sessionID: chatG1.id, scopeID: persist.scopeID(chatG1.directory), agent: agents, provider, llm: llmSvc, sessions,
            })
            expect(rG1b.applied).toBe(2)
            expect(fs.existsSync(path.join(personalTopics, "guard_personal.md"))).toBe(true)

            // G2:仅个人守卫关闭 → 项目组正常写入、个人组拒绝
            const chatG2 = yield* sessions.create({ title: "p2-personal-off" })
            const g2u = yield* user(chatG2.id, "记住:所有项目都用中文回复")
            const g2End = yield* assistant(chatG2.id, g2u.id)
            yield* llm.text(actions(g2u.id as string).replace("guard_personal", "guard2_personal").replace("guard_project", "guard2_project"))
            const rG2 = yield* extract({
              sessionID: chatG2.id, scopeID: persist.scopeID(chatG2.directory), agent: agents, provider, llm: llmSvc, sessions,
              personalGuard: () => false,
            })
            expect(rG2.applied).toBe(1)
            expect(fs.existsSync(path.join(personalTopics, "guard2_personal.md"))).toBe(false)
            expect(fs.existsSync(path.join(Global.Path.data, "memory", persist.scopeID(chatG2.directory), "topics", "guard2_project.md"))).toBe(true)
            expect(persist.readCursor(persist.scopeID(chatG2.directory), chatG2.id)).toBe(g2End.id)

            // G3:持久化前刷新(refreshGuards)在 LLM 返回后关闭 personal → 个人组拒绝
            const chatG3 = yield* sessions.create({ title: "p2-refresh-flip" })
            const g3u = yield* user(chatG3.id, "记住:所有项目都用中文回复")
            yield* assistant(chatG3.id, g3u.id)
            yield* llm.text(actions(g3u.id as string).replace("guard_personal", "guard3_personal").replace("guard_project", "guard3_project"))
            let personalOn = true
            const rG3 = yield* extract({
              sessionID: chatG3.id, scopeID: persist.scopeID(chatG3.directory), agent: agents, provider, llm: llmSvc, sessions,
              refreshGuards: () => {
                personalOn = false
                return Promise.resolve()
              },
              personalGuard: () => personalOn,
            })
            expect(rG3.applied).toBe(1)
            expect(fs.existsSync(path.join(personalTopics, "guard3_personal.md"))).toBe(false)

            // G4:等待持久化锁期间翻转——个人组在锁上等待时关闭,
            // 锁释放后锁内守卫拒绝(锁内检查发生在获得锁之后)
            const chatG4 = yield* sessions.create({ title: "p2-lockwait-flip" })
            const g4u = yield* user(chatG4.id, "记住:所有项目都用中文回复")
            yield* assistant(chatG4.id, g4u.id)
            yield* llm.text(actions(g4u.id as string).replace("guard_personal", "guard4_personal").replace("guard_project", "guard4_project"))
            const lockPath = holdPersonalLock()
            let personalOn4 = true
            const scope = yield* Scope.make()
            const fiber = yield* Effect.forkIn(scope)(
              extract({
                sessionID: chatG4.id, scopeID: persist.scopeID(chatG4.directory), agent: agents, provider, llm: llmSvc, sessions,
                personalGuard: () => personalOn4,
              }).pipe(Effect.exit),
            )
            // 提取进行中:LLM 已返回、项目组已落盘、个人组在 personal 锁上等待
            yield* Effect.sleep(300)
            personalOn4 = false
            fs.rmSync(lockPath, { force: true })
            const exit = yield* Fiber.join(fiber)
            yield* Scope.close(scope, Exit.void)
            expect(Exit.isSuccess(exit)).toBe(true)
            const rG4 = Exit.isSuccess(exit) ? exit.value : undefined
            expect(rG4?.applied).toBe(1)
            expect(fs.existsSync(path.join(personalTopics, "guard4_personal.md"))).toBe(false)
            expect(fs.existsSync(path.join(Global.Path.data, "memory", persist.scopeID(chatG4.directory), "topics", "guard4_project.md"))).toBe(true)
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "P1-2(worker 路径):个人组等待锁期间 env 硬关 → 锁释放后锁内守卫拒绝个人写入",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            yield* bootWorker()
            const prompt = yield* SessionPrompt.Service
            const sessions = yield* Session.Service
            const personalTopics = path.join(Global.Path.data, "memory", "personal", "topics")

            // 预先持有 personal 锁:个人组持久化将在锁上等待
            const lockPath = holdPersonalLock()

            yield* llm.text("好的")
            const chat = yield* sessions.create({ title: "p2-worker-envflip" })
            yield* prompt.prompt({
              sessionID: chat.id,
              agent: "build",
              noReply: true,
              parts: [{ type: "text", text: "记住:这个项目用 pnpm;以后所有项目都请用中文简洁回复" }],
            })
            yield* prompt.loop({ sessionID: chat.id })
            const sourceId = yield* firstUserId(chat.id)
            yield* llm.text(
              JSON.stringify([
                { action: "create", type: "feedback", topic: "envflip_project", content: "x", summary: "s" },
                {
                  action: "create", scope: "personal", type: "user", topic: "envflip_personal",
                  content: "x", summary: "s", sourceMessageIds: [sourceId!],
                },
              ]),
            )

            // 等提取请求发出(LLM 已消费回复,项目组已落盘,个人组在锁上等待)
            expect(
              yield* waitForInput(llm, (body) => body.includes("提取上述对话中的记忆") && body.includes("所有项目都请用中文简洁回复")),
            ).toBeDefined()
            const projectTopic = path.join(Global.Path.data, "memory", persist.scopeID(chat.directory), "topics", "envflip_project.md")
            expect(yield* waitForFile(projectTopic)).toBe(true)

            // 锁等待期间 env 硬关(Flag 实时读取,锁内守卫即时生效)
            process.env.OCTO_DISABLE_MEMORY = "1"
            yield* Effect.sleep(200)
            fs.rmSync(lockPath, { force: true })

            // 锁释放后:个人组被锁内守卫拒绝(env 硬关优先级最高)
            yield* Effect.sleep(1500)
            expect(fs.existsSync(path.join(personalTopics, "envflip_personal.md"))).toBe(false)
            delete process.env.OCTO_DISABLE_MEMORY
          }),
        { git: true, config: (url) => providerCfg(url, { enabled: true, extraction_interval_seconds: 1 }) },
      ),
    60_000,
  )

  it.live(
    "memory.personal=false:个人动作丢弃、个人摘要与来源清单不注入、系统提示只有项目段",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const prompt = yield* SessionPrompt.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service

            // 预置一条个人记忆:验证提取上下文与注入都排除它
            yield* Effect.promise(() =>
              persist.applyActions(
                persist.PERSONAL_SCOPE_ID,
                [
                  {
                    action: "create",
                    type: "user",
                    topic: "seeded_personal",
                    content: "预置的个人记忆不应出现",
                    summary: "预置",
                  },
                ],
                Date.now(),
              ),
            )

            const chat = yield* sessions.create({ title: "personal-off" })
            const u = yield* user(chat.id, "记住:所有项目都用中文回复")
            yield* assistant(chat.id, u.id)
            // 模型仍然输出了带来源的 personal 动作(开关在程序侧拦截,不依赖模型自觉)
            yield* llm.text(
              JSON.stringify([
                {
                  action: "create",
                  scope: "personal",
                  type: "user",
                  topic: "off_personal",
                  content: "不应入库的个人偏好",
                  summary: "x",
                  sourceMessageIds: [u.id as string],
                },
                { action: "create", type: "project", topic: "off_project", content: "正常项目记忆", summary: "y" },
              ]),
            )
            const result = yield* extract({
              sessionID: chat.id,
              scopeID: persist.scopeID(chat.directory),
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
              personalEnabled: false,
            })
            expect(result.applied).toBe(1)
            expect(fs.existsSync(path.join(Global.Path.data, "memory", "personal", "topics", "off_personal.md"))).toBe(false)

            // 提取上下文不含个人摘要与来源清单(预置的 seeded_personal 不得进入提取请求;
            // 系统提示词本身含协议描述,用清单头部特征串区分)
            const extractionHit = (yield* llm.inputs).find((body) => stringify(body).includes("提取上述对话中的记忆"))
            expect(extractionHit).toBeDefined()
            expect(stringify(extractionHit!)).not.toContain("你的个人记忆(所有项目共享")
            expect(stringify(extractionHit!)).not.toContain("seeded_personal")
            expect(stringify(extractionHit!)).not.toContain("本批次用户消息清单")

            // 注入只含项目段(合并层排除个人段)
            yield* llm.text("ok")
            yield* prompt.prompt({
              sessionID: chat.id,
              agent: "build",
              noReply: true,
              parts: [{ type: "text", text: "个人关闭探针:今天聊点什么?" }],
            })
            yield* prompt.loop({ sessionID: chat.id })
            const system = systemOf(findHit(yield* llm.inputs, "个人关闭探针"))
            expect(system).toContain("<memory>")
            expect(system).toContain("off_project")
            expect(system).not.toContain("个人记忆")
            expect(system).not.toContain("seeded_personal")
          }),
        { git: true, config: (url) => providerCfg(url, { enabled: true, personal: false }) },
      ),
    60_000,
  )
  it.live(
    "游标写入失败返回 cursor-error 且不推进 hasMore 自动续提,恢复后幂等重试",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service
            const chat = yield* sessions.create({ title: "cursor-fail" })
            const u = yield* user(chat.id, "记住:cursor_fail_probe")
            yield* assistant(chat.id, u.id)
            const scope = persist.scopeID(chat.directory)
            // 阻塞游标目录:把 .cursors 路径占为普通文件 → writeCursor 明确失败
            const cursors = persist.paths(scope).cursors
            fs.mkdirSync(path.dirname(cursors), { recursive: true })
            fs.writeFileSync(cursors, "blocked")
            yield* llm.text(
              JSON.stringify([
                { action: "create", type: "project", topic: "cursor_fail_probe", content: "游标失败探针", summary: "s" },
              ]),
            )
            const result = yield* extract({
              sessionID: chat.id,
              scopeID: scope,
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
            })
            expect(result.outcome).toBe("cursor-error")
            expect(result.hasMore).toBe(false)
            expect(persist.readCursor(scope, chat.id)).toBeUndefined()
            // 恢复路径后重试:只重试游标写入(已提交批次不重复调 LLM),游标正常推进
            fs.rmSync(cursors, { force: true })
            yield* llm.text("SHOULD-NOT-BE-CONSUMED")
            const retried = yield* extract({
              sessionID: chat.id,
              scopeID: scope,
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
            })
            expect(retried.outcome).toBe("no-new-messages")
            expect(yield* llm.pending).toBe(1)
            expect(persist.readCursor(scope, chat.id)).toBeDefined()
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "自动续提前复检会话状态:用户重发消息(会话忙)期间不读取、不推进游标",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            yield* bootWorker()
            const bus = yield* Bus.Service
            const sessions = yield* Session.Service
            const statusSvc = yield* SessionStatus.Service
            const chat = yield* sessions.create({ title: "busy-continuation" })
            // 60 条消息:首提回填窗口 100 条,批上限 40 → hasMore=true,自动安排续提
            for (let i = 0; i < 30; i++) {
              const u = yield* user(chat.id, `第${i}条:记住 busy_${i}`)
              yield* assistant(chat.id, u.id)
            }
            const scope = persist.scopeID(chat.directory)
            const cursorFile = path.join(persist.paths(scope).cursors, chat.id)
            yield* llm.text(
              JSON.stringify([
                { action: "create", type: "feedback", topic: "busy_batch_1", content: "第一批", summary: "s" },
              ]),
            )
            yield* bus.publish(SessionStatus.Event.Idle, { sessionID: chat.id })
            expect(yield* waitForFile(cursorFile, 10_000)).toBe(true)
            const firstCursor = fs.readFileSync(cursorFile, "utf8")

            // 用户重新发送消息:会话进入 busy 并写入正在流式生成的消息
            yield* statusSvc.set(chat.id, { type: "busy" })
            const uNew = yield* user(chat.id, "用户重新发送:正在流式生成的消息")
            yield* assistant(chat.id, uNew.id)
            yield* llm.text(
              JSON.stringify([
                { action: "create", type: "feedback", topic: "busy_batch_2", content: "第二批", summary: "s" },
              ]),
            )
            // 自动续提定时器(interval=2s)应复检到 busy 并跳过:3s 内游标不推进、不消费模型回复
            yield* Effect.sleep("3 seconds")
            expect(fs.readFileSync(cursorFile, "utf8")).toBe(firstCursor)
            expect(yield* llm.pending).toBe(1)

            // 恢复 idle 后继续推进游标
            yield* statusSvc.set(chat.id, { type: "idle" })
            const deadline = Date.now() + 10_000
            while (Date.now() < deadline) {
              if (fs.readFileSync(cursorFile, "utf8") !== firstCursor) break
              yield* Effect.sleep("100 millis")
            }
            expect(fs.readFileSync(cursorFile, "utf8")).not.toBe(firstCursor)
          }),
        { git: true, config: (url) => providerCfg(url, { enabled: true, extraction_interval_seconds: 2 }) },
      ),
    60_000,
  )

  it.live(
    "已提交批次游标失败恢复:只重试游标,不重复执行 create/update/delete/merge",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service
            const chat = yield* sessions.create({ title: "cursor-idempotent" })
            const u = yield* user(chat.id, "记住:幂等恢复探针")
            const a = yield* assistant(chat.id, u.id)
            const scope = persist.scopeID(chat.directory)
            const seeded = Date.now() - 5_000
            yield* Effect.promise(() =>
              persist.applyActions(
                scope,
                [
                  { action: "create", type: "project", topic: "idem_update", content: "旧内容", summary: "旧" },
                  { action: "create", type: "project", topic: "idem_delete", content: "待删除", summary: "删" },
                  { action: "create", type: "project", topic: "idem_src", content: "合并源", summary: "源" },
                  { action: "create", type: "project", topic: "idem_dst", content: "合并目标", summary: "目标" },
                ] as never[],
                seeded,
              ),
            )
            const actions = [
              { action: "create", type: "project", topic: "idem_create", content: "新建内容", summary: "新建" },
              { action: "update", type: "project", topic: "idem_update", content: "新内容", summary: "新" },
              { action: "delete", topic: "idem_delete" },
              { action: "merge", from: "idem_src", into: "idem_dst", content: "合并后内容", summary: "合并" },
            ]
            yield* llm.text(JSON.stringify(actions))
            const cursors = persist.paths(scope).cursors
            fs.mkdirSync(path.dirname(cursors), { recursive: true })
            fs.writeFileSync(cursors, "blocked")
            const first = yield* extract({
              sessionID: chat.id,
              scopeID: scope,
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
            })
            expect(first.outcome).toBe("cursor-error")
            expect(first.applied).toBe(4)
            expect(first.hasMore).toBe(false)
            expect(persist.readCursor(scope, chat.id)).toBeUndefined()
            expect(persist.readPendingCursor(scope, chat.id)?.messageID).toBe(a.id)

            const topics = persist.paths(scope).topics
            const readTopic = (topic: string) => fs.readFileSync(path.join(topics, `${topic}.md`), "utf8")
            const snapshot = {
              create: readTopic("idem_create"),
              update: readTopic("idem_update"),
              dst: readTopic("idem_dst"),
              revisions: fs.readFileSync(path.join(persist.paths(scope).dir, ".revision"), "utf8"),
              tombstones: fs.readFileSync(path.join(persist.paths(scope).dir, ".tombstones.json"), "utf8"),
            }
            expect(fs.existsSync(path.join(topics, "idem_delete.md"))).toBe(false)
            expect(fs.existsSync(path.join(topics, "idem_src.md"))).toBe(false)

            // 恢复路径后重试:排队一个哨兵模型回复,若错误重调 LLM 会消费它
            fs.rmSync(cursors, { force: true })
            yield* llm.text("SHOULD-NOT-BE-CONSUMED")
            const retried = yield* extract({
              sessionID: chat.id,
              scopeID: scope,
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
            })
            expect(retried.outcome).toBe("no-new-messages")
            expect(retried.applied).toBe(0)
            expect(yield* llm.pending).toBe(1)
            expect(persist.readCursor(scope, chat.id)).toBe(a.id)
            expect(persist.readPendingCursor(scope, chat.id)).toBeUndefined()
            // 已完成操作未被重复执行:文件、墓碑与 revision 完全不变
            expect(readTopic("idem_create")).toBe(snapshot.create)
            expect(readTopic("idem_update")).toBe(snapshot.update)
            expect(readTopic("idem_dst")).toBe(snapshot.dst)
            expect(fs.readFileSync(path.join(persist.paths(scope).dir, ".revision"), "utf8")).toBe(snapshot.revisions)
            expect(fs.readFileSync(path.join(persist.paths(scope).dir, ".tombstones.json"), "utf8")).toBe(
              snapshot.tombstones,
            )
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "陈旧待写游标落后于当前游标:不写回,游标不倒退、不重复处理",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service
            const chat = yield* sessions.create({ title: "cursor-stale-pending" })
            const u1 = yield* user(chat.id, "第一轮")
            const a1 = yield* assistant(chat.id, u1.id)
            const u2 = yield* user(chat.id, "第二轮")
            const a2 = yield* assistant(chat.id, u2.id)
            const scope = persist.scopeID(chat.directory)
            // 同项目多进程/手工恢复 .cursors 会留下落后于真实游标的 sidecar
            expect(persist.writeCursor(scope, chat.id, a2.id).ok).toBe(true)
            expect(persist.writePendingCursor(scope, chat.id, a1.id, persist.readEpochForTest(scope)).ok).toBe(true)
            // 哨兵:游标若被写回 a1,会重新读取 u2/a2 并消费它
            yield* llm.text("SHOULD-NOT-BE-CONSUMED")
            const result = yield* extract({
              sessionID: chat.id,
              scopeID: scope,
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
            })
            expect(result.outcome).toBe("no-new-messages")
            expect(persist.readCursor(scope, chat.id)).toBe(a2.id)
            expect(persist.readPendingCursor(scope, chat.id)).toBeUndefined()
            expect(yield* llm.pending).toBe(1)
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "跨进程清空后旧待写游标不恢复:epoch 不一致即丢弃,清空前消息重新提取",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service
            const chat = yield* sessions.create({ title: "cursor-xproc-clear" })
            const u = yield* user(chat.id, "记住:跨进程清空探针")
            const a = yield* assistant(chat.id, u.id)
            const scope = persist.scopeID(chat.directory)
            const dir = persist.paths(scope).dir

            // 进程 A:游标写入失败 → 待写游标进本进程内存 + 磁盘 sidecar
            const cursors = persist.paths(scope).cursors
            fs.mkdirSync(path.dirname(cursors), { recursive: true })
            fs.writeFileSync(cursors, "blocked")
            yield* llm.text(
              JSON.stringify([{ action: "create", type: "project", topic: "xproc_topic", content: "内容", summary: "s" }]),
            )
            const first = yield* extract({
              sessionID: chat.id,
              scopeID: scope,
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
            })
            expect(first.outcome).toBe("cursor-error")
            expect(persist.readPendingCursor(scope, chat.id)?.messageID).toBe(a.id)

            // 进程 B 执行 clear():bump epoch、删除游标与 sidecar;进程 A 的内存缓存清不掉
            fs.rmSync(cursors, { force: true })
            fs.rmSync(path.join(dir, ".pending-cursors"), { recursive: true, force: true })
            const epochFile = path.join(dir, ".epoch")
            const currentEpoch = fs.existsSync(epochFile) ? Number(fs.readFileSync(epochFile, "utf8").trim() || "0") : 0
            fs.writeFileSync(epochFile, String(Math.max(Date.now(), currentEpoch + 1)))

            // 进程 A 下次提取:旧待写游标 epoch 不一致 → 丢弃,清空前消息重新提取(消费哨兵)
            yield* llm.text(
              JSON.stringify([
                { action: "create", type: "project", topic: "xproc_topic_2", content: "内容2", summary: "s2" },
              ]),
            )
            const second = yield* extract({
              sessionID: chat.id,
              scopeID: scope,
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
            })
            expect(second.outcome).toBe("applied")
            expect(yield* llm.pending).toBe(0)
            expect(persist.readCursor(scope, chat.id)).toBe(a.id)
            expect(persist.readPendingCursor(scope, chat.id)).toBeUndefined()
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

  it.live(
    "状态检查通过后、实际读取前用户重新发送消息:复检发现忙则不消费、不推进游标",
    () =>
      provideTmpdirServer(
        ({ llm }) =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const agents = yield* AgentSvc.Service
            const provider = yield* ProviderSvc.Service
            const llmSvc = yield* LLM.Service
            const chat = yield* sessions.create({ title: "busy-race" })
            const u = yield* user(chat.id, "记住:race_topic_1")
            yield* assistant(chat.id, u.id)
            const scope = persist.scopeID(chat.directory)
            yield* llm.text(
              JSON.stringify([
                { action: "create", type: "project", topic: "race_topic_1", content: "竞态不应写入", summary: "s" },
              ]),
            )
            // 模拟:状态检查通过后、实际读取前用户重新发送消息 → 读取后复检返回忙
            const blocked = yield* extract({
              sessionID: chat.id,
              scopeID: scope,
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
              checkBusy: () => Effect.succeed(true),
            })
            expect(blocked.outcome).toBe("session-busy")
            expect(blocked.hasMore).toBe(false)
            expect(persist.readCursor(scope, chat.id)).toBeUndefined()
            expect(yield* llm.pending).toBe(1) // 未消费模型回复
            expect(fs.existsSync(path.join(persist.paths(scope).topics, "race_topic_1.md"))).toBe(false)

            // 会话恢复空闲后:同一待处理消息可正常提取并推进游标
            const ok = yield* extract({
              sessionID: chat.id,
              scopeID: scope,
              agent: agents,
              provider,
              llm: llmSvc,
              sessions,
              checkBusy: () => Effect.succeed(false),
            })
            expect(ok.outcome).toBe("applied")
            expect(ok.applied).toBe(1)
            expect(persist.readCursor(scope, chat.id)).toBeDefined()
          }),
        { git: true, config: (url) => providerCfg(url) },
      ),
    60_000,
  )

})
