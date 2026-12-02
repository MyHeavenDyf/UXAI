import { afterEach, describe, expect } from "bun:test"
import { Deferred, Effect, Exit, Fiber, Layer } from "effect"
import { Agent } from "../../src/agent/agent"
import { Config } from "@/config/config"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Session } from "@/session/session"
import { MessageV2 } from "../../src/session/message-v2"
import type { SessionPrompt } from "../../src/session/prompt"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { TaskTool, type TaskPromptOps } from "../../src/tool/task"
import { CollabNoteTool } from "../../src/tool/collab_note"
import { Truncate } from "@/tool/truncate"
import { ToolRegistry } from "@/tool/registry"
import { Collab } from "../../src/collab"
import { Bus } from "@/bus"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import path from "node:path"

afterEach(async () => {
  await disposeAllInstances()
})

const ref = {
  providerID: ProviderID.make("test"),
  modelID: ModelID.make("test-model"),
}

// Collab.layer 的 Session/Bus/AppFileSystem 由外层 provideMerge 注入 —— 测试与
// collab service 共享同一 Bus(事件断言)、同一文件系统(读 shared/ 断言)、
// 同一 Session(会话树 seeding)
const it = testEffect(
  Layer.provideMerge(
    Layer.mergeAll(
      Agent.defaultLayer,
      Config.defaultLayer,
      CrossSpawnSpawner.defaultLayer,
      Truncate.defaultLayer,
      ToolRegistry.defaultLayer,
      Collab.layer,
    ),
    Layer.mergeAll(Session.defaultLayer, Bus.layer, AppFileSystem.defaultLayer),
  ),
)

function defer<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const seed = Effect.fn("TaskToolTest.seed")(function* (title = "Pinned") {
  const session = yield* Session.Service
  const chat = yield* session.create({ title })
  const user = yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "user",
    sessionID: chat.id,
    agent: "build",
    model: ref,
    time: { created: Date.now() },
  })
  const assistant: MessageV2.Assistant = {
    id: MessageID.ascending(),
    role: "assistant",
    parentID: user.id,
    sessionID: chat.id,
    mode: "build",
    agent: "build",
    cost: 0,
    path: { cwd: "/tmp", root: "/tmp" },
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: ref.modelID,
    providerID: ref.providerID,
    time: { created: Date.now() },
  }
  yield* session.updateMessage(assistant)
  return { chat, assistant }
})

function stubOps(opts?: { onPrompt?: (input: SessionPrompt.PromptInput) => void; text?: string }): TaskPromptOps {
  return {
    cancel: () => Effect.void,
    resolvePromptParts: (template) => Effect.succeed([{ type: "text" as const, text: template }]),
    prompt: (input) =>
      Effect.sync(() => {
        opts?.onPrompt?.(input)
        return reply(input, opts?.text ?? "done")
      }),
  }
}

function reply(input: SessionPrompt.PromptInput, text: string): MessageV2.WithParts {
  const id = MessageID.ascending()
  return {
    info: {
      id,
      role: "assistant",
      parentID: input.messageID ?? MessageID.ascending(),
      sessionID: input.sessionID,
      mode: input.agent ?? "general",
      agent: input.agent ?? "general",
      cost: 0,
      path: { cwd: "/tmp", root: "/tmp" },
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      modelID: input.model?.modelID ?? ref.modelID,
      providerID: input.model?.providerID ?? ref.providerID,
      time: { created: Date.now() },
      finish: "stop",
    },
    parts: [
      {
        id: PartID.ascending(),
        messageID: id,
        sessionID: input.sessionID,
        type: "text",
        text,
      },
    ],
  }
}

describe("tool.task", () => {
  it.instance(
    "description sorts subagents by name and is stable across calls",
    () =>
      Effect.gen(function* () {
        const agent = yield* Agent.Service
        const build = yield* agent.get("build")
        const registry = yield* ToolRegistry.Service
        const get = Effect.fnUntraced(function* () {
          const tools = yield* registry.tools({ ...ref, agent: build })
          return tools.find((tool) => tool.id === TaskTool.id)?.description ?? ""
        })
        const first = yield* get()
        const second = yield* get()

        expect(first).toBe(second)

        const alpha = first.indexOf("- alpha: Alpha agent")
        const explore = first.indexOf("- explore:")
        const general = first.indexOf("- general:")
        const zebra = first.indexOf("- zebra: Zebra agent")

        expect(alpha).toBeGreaterThan(-1)
        expect(explore).toBeGreaterThan(alpha)
        expect(general).toBeGreaterThan(explore)
        expect(zebra).toBeGreaterThan(general)
      }),
    {
      config: {
        agent: {
          zebra: {
            description: "Zebra agent",
            mode: "subagent",
          },
          alpha: {
            description: "Alpha agent",
            mode: "subagent",
          },
        },
      },
    },
  )

  it.instance(
    "description hides denied subagents for the caller",
    () =>
      Effect.gen(function* () {
        const agent = yield* Agent.Service
        const build = yield* agent.get("build")
        const registry = yield* ToolRegistry.Service
        const description =
          (yield* registry.tools({ ...ref, agent: build })).find((tool) => tool.id === TaskTool.id)?.description ?? ""

        expect(description).toContain("- alpha: Alpha agent")
        expect(description).not.toContain("- zebra: Zebra agent")
      }),
    {
      config: {
        permission: {
          task: {
            "*": "allow",
            zebra: "deny",
          },
        },
        agent: {
          zebra: {
            description: "Zebra agent",
            mode: "subagent",
          },
          alpha: {
            description: "Alpha agent",
            mode: "subagent",
          },
        },
      },
    },
  )

  it.instance("execute resumes an existing task session from task_id", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const { chat, assistant } = yield* seed()
      const child = yield* sessions.create({ parentID: chat.id, title: "Existing child" })
      const tool = yield* TaskTool
      const def = yield* tool.init()
      let seen: SessionPrompt.PromptInput | undefined
      const promptOps = stubOps({ text: "resumed", onPrompt: (input) => (seen = input) })

      const result = yield* def.execute(
        {
          description: "inspect bug",
          prompt: "look into the cache key path",
          subagent_type: "general",
          task_id: child.id,
        },
        {
          sessionID: chat.id,
          messageID: assistant.id,
          agent: "build",
          abort: new AbortController().signal,
          extra: { promptOps },
          messages: [],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        },
      )

      const kids = yield* sessions.children(chat.id)
      expect(kids).toHaveLength(1)
      expect(kids[0]?.id).toBe(child.id)
      expect(result.metadata.sessionId).toBe(child.id)
      expect(result.output).toContain(`task_id: ${child.id}`)
      expect(seen?.sessionID).toBe(child.id)
    }),
  )

  it.instance("execute asks by default and skips checks when bypassed", () =>
    Effect.gen(function* () {
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()
      const calls: unknown[] = []
      const promptOps = stubOps()

      const exec = (extra?: Record<string, any>) =>
        def.execute(
          {
            description: "inspect bug",
            prompt: "look into the cache key path",
            subagent_type: "general",
          },
          {
            sessionID: chat.id,
            messageID: assistant.id,
            agent: "build",
            abort: new AbortController().signal,
            extra: { promptOps, ...extra },
            messages: [],
            metadata: () => Effect.void,
            ask: (input) =>
              Effect.sync(() => {
                calls.push(input)
              }),
          },
        )

      yield* exec()
      yield* exec({ bypassAgentCheck: true })

      expect(calls).toHaveLength(1)
      expect(calls[0]).toEqual({
        permission: "task",
        patterns: ["general"],
        always: ["*"],
        metadata: {
          description: "inspect bug",
          subagent_type: "general",
        },
      })
    }),
  )

  it.instance("execute cancels child session when abort signal fires", () =>
    Effect.gen(function* () {
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()
      const ready = defer<SessionPrompt.PromptInput>()
      const cancelled = defer<SessionID>()
      const abort = new AbortController()
      const promptOps: TaskPromptOps = {
        cancel: (sessionID) =>
          Effect.sync(() => {
            cancelled.resolve(sessionID)
          }),
        resolvePromptParts: (template) => Effect.succeed([{ type: "text" as const, text: template }]),
        prompt: (input) =>
          Effect.promise(() => {
            ready.resolve(input)
            return cancelled.promise
          }).pipe(Effect.as(reply(input, "cancelled"))),
      }

      const fiber = yield* def
        .execute(
          {
            description: "inspect bug",
            prompt: "look into the cache key path",
            subagent_type: "general",
          },
          {
            sessionID: chat.id,
            messageID: assistant.id,
            agent: "build",
            abort: abort.signal,
            extra: { promptOps },
            messages: [],
            metadata: () => Effect.void,
            ask: () => Effect.void,
          },
        )
        .pipe(Effect.forkChild)

      const input = yield* Effect.promise(() => ready.promise)
      abort.abort()
      expect(yield* Effect.promise(() => cancelled.promise)).toBe(input.sessionID)

      const exit = yield* Fiber.await(fiber)
      expect(Exit.isSuccess(exit)).toBe(true)
    }),
  )

  it.instance("execute creates a child when task_id does not exist", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()
      let seen: SessionPrompt.PromptInput | undefined
      const promptOps = stubOps({ text: "created", onPrompt: (input) => (seen = input) })

      const result = yield* def.execute(
        {
          description: "inspect bug",
          prompt: "look into the cache key path",
          subagent_type: "general",
          task_id: "ses_missing",
        },
        {
          sessionID: chat.id,
          messageID: assistant.id,
          agent: "build",
          abort: new AbortController().signal,
          extra: { promptOps },
          messages: [],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        },
      )

      const kids = yield* sessions.children(chat.id)
      expect(kids).toHaveLength(1)
      expect(kids[0]?.id).toBe(result.metadata.sessionId)
      expect(result.metadata.sessionId).not.toBe("ses_missing")
      expect(result.output).toContain(`task_id: ${result.metadata.sessionId}`)
      expect(seen?.sessionID).toBe(result.metadata.sessionId)
    }),
  )

  it.instance(
    "execute shapes child permissions for task, todowrite, and primary tools",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()
        let seen: SessionPrompt.PromptInput | undefined
        const promptOps = stubOps({ onPrompt: (input) => (seen = input) })

        const result = yield* def.execute(
          {
            description: "inspect bug",
            prompt: "look into the cache key path",
            subagent_type: "reviewer",
          },
          {
            sessionID: chat.id,
            messageID: assistant.id,
            agent: "build",
            abort: new AbortController().signal,
            extra: { promptOps },
            messages: [],
            metadata: () => Effect.void,
            ask: () => Effect.void,
          },
        )

        const child = yield* sessions.get(result.metadata.sessionId)
        expect(child.parentID).toBe(chat.id)
        expect(child.permission).toEqual([
          {
            permission: "todowrite",
            pattern: "*",
            action: "deny",
          },
          {
            permission: "bash",
            pattern: "*",
            action: "allow",
          },
          {
            permission: "read",
            pattern: "*",
            action: "allow",
          },
        ])
        expect(seen?.tools).toEqual({
          todowrite: false,
          bash: false,
          read: false,
        })
      }),
    {
      config: {
        agent: {
          reviewer: {
            mode: "subagent",
            permission: {
              task: "allow",
            },
          },
        },
        experimental: {
          primary_tools: ["bash", "read"],
        },
      },
    },
  )
})

// ── agent 协作层(OCTO_COLLAB flag,默认关)──────────────────────────────────

const withCollab = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const previous = process.env["OCTO_COLLAB"]
    process.env["OCTO_COLLAB"] = "1"
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (previous === undefined) delete process.env["OCTO_COLLAB"]
        else process.env["OCTO_COLLAB"] = previous
      }),
    )
    return yield* self
  })

const withoutCollab = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const previous = process.env["OCTO_COLLAB"]
    delete process.env["OCTO_COLLAB"]
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (previous === undefined) delete process.env["OCTO_COLLAB"]
        else process.env["OCTO_COLLAB"] = previous
      }),
    )
    return yield* self
  })

function toolCtx(sessionID: SessionID, messageID: MessageID, promptOps: TaskPromptOps) {
  return {
    sessionID,
    messageID,
    agent: "build",
    abort: new AbortController().signal,
    extra: { promptOps },
    messages: [],
    metadata: () => Effect.void,
    ask: () => Effect.void,
  }
}

describe("tool.task collab", () => {
  it.instance("flag off keeps behavior unchanged: no injection, no shared dir", () =>
    withoutCollab(
      Effect.gen(function* () {
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()
        let seen: SessionPrompt.PromptInput | undefined
        const test = yield* TestInstance

        const result = yield* def.execute(
          { description: "需求分析", prompt: "原始需求", subagent_type: "general" },
          toolCtx(chat.id, assistant.id, stubOps({ onPrompt: (input) => (seen = input) })),
        )

        expect(seen?.parts).toEqual([{ type: "text", text: "原始需求" }])
        expect(result.output).not.toContain("task_validation")
        expect(
          yield* (yield* AppFileSystem.Service).existsSafe(path.join(test.directory, ".octo", chat.id, "shared")),
        ).toBe(false)
      }),
    ),
  )

  it.instance(
    "flag on appends the shared-context part and grants the shared edit permission",
    () =>
      withCollab(
        Effect.gen(function* () {
          const sessions = yield* Session.Service
          const { chat, assistant } = yield* seed()
          const tool = yield* TaskTool
          const def = yield* tool.init()
          let seen: SessionPrompt.PromptInput | undefined
          let template: string | undefined
          const promptOps: TaskPromptOps = {
            cancel: () => Effect.void,
            resolvePromptParts: (t) =>
              Effect.sync(() => {
                template = t
                return [{ type: "text" as const, text: t }]
              }),
            prompt: (input) =>
              Effect.sync(() => {
                seen = input
                return reply(input, "done")
              }),
          }

          yield* def.execute(
            { description: "需求分析", prompt: "原始需求", subagent_type: "general" },
            toolCtx(chat.id, assistant.id, promptOps),
          )

          // prompt 原样进解析器(注入不走 @-mention 通道)
          expect(template).toBe("原始需求")
          expect(seen?.parts).toHaveLength(2)
          expect(seen?.parts[0]).toEqual({ type: "text", text: "原始需求" })
          const injectedText = seen?.parts[1]?.type === "text" ? seen.parts[1].text : ""
          expect(injectedText).toContain("<shared_context>")
          expect(injectedText).toContain(".octo")
          expect(injectedText).toContain("原始需求")

          const child = yield* sessions.get(seen!.sessionID)
          expect(
            child.permission?.some(
              (rule) =>
                rule.permission === "edit" &&
                rule.action === "allow" &&
                rule.pattern === `.octo/${chat.id}/shared/**`,
            ),
          ).toBe(true)
        }),
      ),
    { git: true },
  )

  it.instance("flag on records dispatch and outcome; unmapped agents stay silent", () =>
    withCollab(
      Effect.gen(function* () {
        const test = yield* TestInstance
        const fs = yield* AppFileSystem.Service
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()

        const result = yield* def.execute(
          { description: "需求分析", prompt: "原始需求", subagent_type: "general" },
          toolCtx(chat.id, assistant.id, stubOps()),
        )

        const shared = path.join(test.directory, ".octo", chat.id, "shared")
        const tasks = JSON.parse((yield* fs.readFileStringSafe(path.join(shared, "tasks.json"))) ?? "{}")
        expect(tasks.tasks).toHaveLength(1)
        expect(tasks.tasks[0]).toMatchObject({ agent: "general", status: "completed", attempts: 1 })
        const journal = yield* fs.readFileStringSafe(path.join(shared, "journal.jsonl"))
        expect(journal?.split("\n").filter((line) => line.trim().length > 0)).toHaveLength(2)
        // general 不在产物映射里:无校验段、输出契约不变
        expect(result.output).not.toContain("task_validation")
      }),
    ),
  )

  it.instance("flag on surfaces artifact validation failure to the lead", () =>
    withCollab(
      Effect.gen(function* () {
        const test = yield* TestInstance
        const fs = yield* AppFileSystem.Service
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()

        const result = yield* def.execute(
          { description: "需求分析", prompt: "原始需求", subagent_type: "collab_requirement" },
          toolCtx(chat.id, assistant.id, stubOps()),
        )

        expect(result.output).toContain('<task_validation status="failed">')
        expect(result.output).toContain("文件不存在")
        const tasks = JSON.parse(
          (yield* fs.readFileStringSafe(path.join(test.directory, ".octo", chat.id, "shared", "tasks.json"))) ?? "{}",
        )
        expect(tasks.tasks[0].artifact.valid).toBe(false)
      }),
    ),
  )

  it.instance("flag on resume reuses the child session and increments attempts", () =>
    withCollab(
      Effect.gen(function* () {
        const test = yield* TestInstance
        const fs = yield* AppFileSystem.Service
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()

        const first = yield* def.execute(
          { description: "需求分析", prompt: "原始需求", subagent_type: "collab_requirement" },
          toolCtx(chat.id, assistant.id, stubOps()),
        )
        yield* def.execute(
          { description: "需求分析重试", prompt: "补充:目标用户是企业", subagent_type: "collab_requirement", task_id: first.metadata.sessionId },
          toolCtx(chat.id, assistant.id, stubOps()),
        )

        const tasks = JSON.parse(
          (yield* fs.readFileStringSafe(path.join(test.directory, ".octo", chat.id, "shared", "tasks.json"))) ?? "{}",
        )
        expect(tasks.tasks).toHaveLength(1)
        expect(tasks.tasks[0].attempts).toBe(2)
        const journal = yield* fs.readFileStringSafe(path.join(test.directory, ".octo", chat.id, "shared", "journal.jsonl"))
        expect(journal?.split("\n").filter((line) => line.trim().length > 0)).toHaveLength(4)
      }),
    ),
  )

  it.instance("flag on records failure in the journal", () =>
    withCollab(
      Effect.gen(function* () {
        const test = yield* TestInstance
        const fs = yield* AppFileSystem.Service
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()
        const promptOps: TaskPromptOps = {
          cancel: () => Effect.void,
          resolvePromptParts: (t) => Effect.succeed([{ type: "text" as const, text: t }]),
          prompt: () => Effect.die(new Error("LLM provider error")),
        }

        const exit = yield* def.execute(
          { description: "需求分析", prompt: "原始需求", subagent_type: "general" },
          toolCtx(chat.id, assistant.id, promptOps),
        ).pipe(Effect.exit)

        expect(Exit.isFailure(exit)).toBe(true)
        const journal = yield* fs.readFileStringSafe(path.join(test.directory, ".octo", chat.id, "shared", "journal.jsonl"))
        expect(journal).toContain('"type":"failed"')
        expect(journal).toContain("LLM provider error")
        const tasks = JSON.parse(
          (yield* fs.readFileStringSafe(path.join(test.directory, ".octo", chat.id, "shared", "tasks.json"))) ?? "{}",
        )
        expect(tasks.tasks[0].status).toBe("failed")
      }),
    ),
  )

  it.instance("flag on records interruption in the journal", () =>
    withCollab(
      Effect.gen(function* () {
        const test = yield* TestInstance
        const fs = yield* AppFileSystem.Service
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()
        const ready = defer<void>()
        const promptOps: TaskPromptOps = {
          cancel: () => Effect.void,
          resolvePromptParts: (t) => Effect.succeed([{ type: "text" as const, text: t }]),
          prompt: (input) => Effect.promise(() => ready.promise).pipe(Effect.as(reply(input, "never"))),
        }

        const fiber = yield* def
          .execute(
            { description: "需求分析", prompt: "原始需求", subagent_type: "general" },
            toolCtx(chat.id, assistant.id, promptOps),
          )
          .pipe(Effect.forkChild)
        // 等 beginDispatch 落盘后再中断(中断发生在 use 的 prompt 挂起处)
        yield* Effect.sleep(200)
        yield* Fiber.interrupt(fiber)

        const journal = yield* fs.readFileStringSafe(path.join(test.directory, ".octo", chat.id, "shared", "journal.jsonl"))
        expect(journal).toContain('"type":"interrupted"')
        expect(journal).not.toContain('"type":"failed"')
      }),
    ),
  )

  it.instance("collab gate caps concurrent dispatches at four", () =>
    withCollab(
      Effect.gen(function* () {
        const test = yield* TestInstance
        const fs = yield* AppFileSystem.Service
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()

        let inflight = 0
        let peak = 0
        const promptOps: TaskPromptOps = {
          cancel: () => Effect.void,
          resolvePromptParts: (t) => Effect.succeed([{ type: "text" as const, text: t }]),
          prompt: (input) =>
            Effect.gen(function* () {
              inflight += 1
              peak = Math.max(peak, inflight)
              yield* Effect.sleep(150)
              inflight -= 1
              return reply(input, "done")
            }),
        }

        const results = yield* Effect.forEach(
          Array.from({ length: 5 }, (_, index) => index),
          (index) =>
            def.execute(
              { description: `并发 ${index}`, prompt: "原始需求", subagent_type: "general" },
              toolCtx(chat.id, assistant.id, promptOps),
            ),
          { concurrency: "unbounded" },
        )

        expect(results).toHaveLength(5)
        expect(peak).toBeLessThanOrEqual(4)
        expect(peak).toBeGreaterThan(1)
        const tasks = JSON.parse(
          (yield* fs.readFileStringSafe(path.join(test.directory, ".octo", chat.id, "shared", "tasks.json"))) ?? "{}",
        )
        expect(tasks.tasks).toHaveLength(5)
        expect(tasks.tasks.filter((task: { status: string }) => task.status === "completed")).toHaveLength(5)
      }),
    ),
  )

  it.instance("flag off leaves dispatch concurrency untouched", () =>
    withoutCollab(
      Effect.gen(function* () {
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()

        let peak = 0
        let inflight = 0
        const promptOps: TaskPromptOps = {
          cancel: () => Effect.void,
          resolvePromptParts: (t) => Effect.succeed([{ type: "text" as const, text: t }]),
          prompt: (input) =>
            Effect.gen(function* () {
              inflight += 1
              peak = Math.max(peak, inflight)
              yield* Effect.sleep(150)
              inflight -= 1
              return reply(input, "done")
            }),
        }

        yield* Effect.forEach(
          Array.from({ length: 5 }, (_, index) => index),
          (index) =>
            def.execute(
              { description: `并发 ${index}`, prompt: "原始需求", subagent_type: "general" },
              toolCtx(chat.id, assistant.id, promptOps),
            ),
          { concurrency: "unbounded" },
        )

        expect(peak).toBe(5)
      }),
    ),
  )

  it.instance("interrupting a queued dispatch does not leak a gate slot", () =>
    withCollab(
      Effect.gen(function* () {
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()
        const release = yield* Deferred.make<void>()
        const started = yield* Deferred.make<number>()
        let entered = 0
        const promptOps: TaskPromptOps = {
          cancel: () => Effect.void,
          resolvePromptParts: (t) => Effect.succeed([{ type: "text" as const, text: t }]),
          prompt: (input) =>
            Effect.gen(function* () {
              entered += 1
              yield* Deferred.succeed(started, entered)
              yield* Deferred.await(release)
              return reply(input, "unblocked")
            }),
        }

        const occupied = yield* Effect.forEach(
          Array.from({ length: 4 }, (_, index) => index),
          (index) =>
            def
              .execute(
                { description: `占位 ${index}`, prompt: "原始需求", subagent_type: "general" },
                toolCtx(chat.id, assistant.id, promptOps),
              )
              .pipe(Effect.forkScoped),
          { concurrency: "unbounded" },
        )
        yield* Deferred.await(started)
        const queued = yield* def
          .execute(
            { description: "排队", prompt: "原始需求", subagent_type: "general" },
            toolCtx(chat.id, assistant.id, promptOps),
          )
          .pipe(Effect.forkScoped)
        yield* Effect.sleep(50)
        yield* Fiber.interrupt(queued)
        yield* Deferred.succeed(release, undefined)
        yield* Effect.forEach(occupied, (fiber) => Fiber.join(fiber))

        // 排队者未进入 prompt;名额无泄漏:新派发立即完成(泄漏则因闸满挂起超时)
        expect(entered).toBe(4)
        const result = yield* def.execute(
          { description: "闸后", prompt: "原始需求", subagent_type: "general" },
          toolCtx(chat.id, assistant.id, stubOps()),
        )
        expect(result.output).toContain("<task_result>")
      }),
    ),
  )

  it.instance("octo_collab task description lists exactly the six collab roles", () =>
    withCollab(
      Effect.gen(function* () {
        const agent = yield* Agent.Service
        const lead = yield* agent.get("octo_collab")
        const registry = yield* ToolRegistry.Service
        const description =
          (yield* registry.tools({ ...ref, agent: lead })).find((tool) => tool.id === TaskTool.id)?.description ?? ""

        for (const name of [
          "collab_requirement",
          "collab_design_spec",
          "collab_page_design",
          "collab_interaction",
          "collab_integration",
          "collab_check",
        ]) {
          expect(description).toContain(name)
        }
        expect(description).not.toContain("insight_reader")
      }),
    ),
  )

  it.instance("dispatch with an already-aborted parent skips execution", () =>
    withCollab(
      Effect.gen(function* () {
        const test = yield* TestInstance
        const fs = yield* AppFileSystem.Service
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()
        const abort = new AbortController()
        abort.abort()

        const result = yield* def.execute(
          { description: "过期派发", prompt: "原始需求", subagent_type: "general" },
          {
            sessionID: chat.id,
            messageID: assistant.id,
            agent: "build",
            abort: abort.signal,
            extra: { promptOps: stubOps() },
            messages: [],
            metadata: () => Effect.void,
            ask: () => Effect.void,
          },
        )

        expect(result.output).toContain("task skipped")
        expect(yield* fs.readFileStringSafe(path.join(test.directory, ".octo", chat.id, "shared", "tasks.json"))).toBeUndefined()
        expect(yield* fs.readFileStringSafe(path.join(test.directory, ".octo", chat.id, "shared", "journal.jsonl"))).toBeUndefined()
      }),
    ),
  )

  it.instance("flag on records tokens from the assistant reply", () =>
    withCollab(
      Effect.gen(function* () {
        const test = yield* TestInstance
        const fs = yield* AppFileSystem.Service
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()
        const promptOps: TaskPromptOps = {
          cancel: () => Effect.void,
          resolvePromptParts: (t) => Effect.succeed([{ type: "text" as const, text: t }]),
          prompt: (input) =>
            Effect.sync(() => {
              const base = reply(input, "done")
              return {
                ...base,
                info: { ...base.info, tokens: { input: 321, output: 111, reasoning: 0, cache: { read: 2, write: 1 } } },
              }
            }),
        }

        yield* def.execute(
          { description: "需求分析", prompt: "原始需求", subagent_type: "general" },
          toolCtx(chat.id, assistant.id, promptOps),
        )

        const tasks = JSON.parse(
          (yield* fs.readFileStringSafe(path.join(test.directory, ".octo", chat.id, "shared", "tasks.json"))) ?? "{}",
        )
        expect(tasks.tasks[0].tokens).toMatchObject({ input: 321, output: 111, reasoning: 0, cache: { read: 2, write: 1 } })
      }),
    ),
  )

  it.instance("page-design dispatch validates the expected slug from the prompt marker", () =>
    withCollab(
      Effect.gen(function* () {
        const test = yield* TestInstance
        const fs = yield* AppFileSystem.Service
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()

        // pages 目录已存在(并行页产物),但 home.html 缺失 → expected 命中给出精确反馈
        yield* fs.writeWithDirs(
          path.join(test.directory, ".octo", chat.id, "shared", "artifacts", "pages", "other.html"),
          "<html></html>",
        )
        const result = yield* def.execute(
          {
            description: "首页设计",
            prompt: "【本页信息】\npage-slug: home\n页面名: 首页\n页面职责: 落地页",
            subagent_type: "collab_page_design",
          },
          toolCtx(chat.id, assistant.id, stubOps()),
        )
        expect(result.output).toContain('<task_validation status="failed">')
        expect(result.output).toContain("期望的页面文件缺失: home.html")

        // 无标记 → 回退目录级校验(other.html 非空 → valid,输出契约不变)
        const fallback = yield* def.execute(
          { description: "页面设计", prompt: "设计另一个页面,无标记", subagent_type: "collab_page_design" },
          toolCtx(chat.id, assistant.id, stubOps()),
        )
        expect(fallback.output).not.toContain("task_validation")
      }),
    ),
  )

  it.instance("collab_note tool appends; next dispatch injects and consumes", () =>
    withCollab(
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const { chat, assistant } = yield* seed()
        const noteTool = yield* CollabNoteTool
        const noteDef = yield* noteTool.init()

        // 子会话(collab_requirement)作为发送方:ctx.agent 即角色名
        const child = yield* sessions.create({ parentID: chat.id, agent: "collab_requirement", title: "发送方" })
        const result = yield* noteDef.execute(
          { to: "collab_check", text: "home 页依赖 settings API" },
          {
            sessionID: child.id,
            messageID: assistant.id,
            agent: "collab_requirement",
            abort: new AbortController().signal,
            extra: {},
            messages: [],
            metadata: () => Effect.void,
            ask: () => Effect.void,
          },
        )
        expect(result.output).toContain("已投递给 collab_check")

        const tool = yield* TaskTool
        const def = yield* tool.init()
        let seen: SessionPrompt.PromptInput | undefined
        yield* def.execute(
          { description: "检查", prompt: "检查全部产物", subagent_type: "collab_check" },
          toolCtx(chat.id, assistant.id, stubOps({ onPrompt: (input) => (seen = input) })),
        )
        const injectedText = seen?.parts[1]?.type === "text" ? seen.parts[1].text : ""
        expect(injectedText).toContain("给你的留言")
        expect(injectedText).toContain("home 页依赖 settings API")

        // 消费即清:再派(新子会话)不再含留言
        let seen2: SessionPrompt.PromptInput | undefined
        yield* def.execute(
          { description: "再检查", prompt: "再次检查", subagent_type: "collab_check" },
          toolCtx(chat.id, assistant.id, stubOps({ onPrompt: (input) => (seen2 = input) })),
        )
        const second = seen2?.parts[1]?.type === "text" ? seen2.parts[1].text : ""
        expect(second).not.toContain("给你的留言")
      }),
    ),
  )

  it.instance("registry registers collab_note only when OCTO_COLLAB is on", () =>
    withCollab(
      Effect.gen(function* () {
        const registry = yield* ToolRegistry.Service
        const ids = (yield* registry.all()).map((item) => item.id)
        expect(ids).toContain("collab_note")
      }),
    ),
  )

  it.instance("registry omits collab_note when OCTO_COLLAB is off", () =>
    withoutCollab(
      Effect.gen(function* () {
        const registry = yield* ToolRegistry.Service
        const ids = (yield* registry.all()).map((item) => item.id)
        expect(ids).not.toContain("collab_note")
      }),
    ),
  )
})
