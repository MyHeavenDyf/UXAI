import { afterEach, describe, expect, spyOn } from "bun:test"
import { Cause, Effect, Exit, Fiber, Layer } from "effect"
import { Agent } from "../../src/agent/agent"
import { Config } from "@/config/config"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Session } from "@/session/session"
import { MessageV2 } from "../../src/session/message-v2"
import { SessionRecovery } from "../../src/session/recovery"
import type { SessionPrompt } from "../../src/session/prompt"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { TaskTool, type TaskPromptOps } from "../../src/tool/task"
import { Truncate } from "@/tool/truncate"
import { ToolRegistry } from "@/tool/registry"
import { disposeAllInstances } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

afterEach(async () => {
  await disposeAllInstances()
})

const ref = {
  providerID: ProviderID.make("test"),
  modelID: ModelID.make("test-model"),
}

const it = testEffect(
  Layer.mergeAll(
    Agent.defaultLayer,
    Config.defaultLayer,
    CrossSpawnSpawner.defaultLayer,
    Session.defaultLayer,
    Truncate.defaultLayer,
    ToolRegistry.defaultLayer,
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

function taskToolPart(
  input: { description: string; prompt: string; subagent_type: string },
  state: MessageV2.ToolPart["state"],
  sessionID: SessionID,
  messageID: MessageID,
  callID = "call_prior",
): MessageV2.ToolPart {
  return {
    id: PartID.ascending(),
    messageID,
    sessionID,
    type: "tool",
    tool: "task",
    callID,
    state,
  }
}

function stubOps(opts?: {
  onPrompt?: (input: SessionPrompt.PromptInput) => void
  text?: string
  texts?: string[]
  failure?: { message: string; text?: string }
  recovery?: "pending" | "unknown" | "complete"
}): TaskPromptOps {
  return {
    cancel: () => Effect.void,
    resolvePromptParts: (template) => Effect.succeed([{ type: "text" as const, text: template }]),
    autoCandidates: () => Effect.succeed(undefined),
    prompt: (input) =>
      Effect.sync(() => {
        opts?.onPrompt?.(input)
        if (opts?.failure) return failedReply(input, opts.failure, opts.recovery)
        return reply(input, opts?.texts ?? opts?.text ?? "done", opts?.recovery)
      }),
  }
}

/** 事故形态:processor 终态失败只写 info.error、不产文本(finish 可能未落)。 */
function failedReply(
  input: SessionPrompt.PromptInput,
  failure: { message: string; text?: string },
  recovery?: "pending" | "unknown" | "complete",
): MessageV2.WithParts {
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
      error: { name: "UnknownError", data: { message: failure.message } },
    },
    parts: failure.text
      ? [
          {
            id: PartID.ascending(),
            messageID: id,
            sessionID: input.sessionID,
            type: "text" as const,
            text: failure.text,
            ...(recovery ? { metadata: { recovery: { autoContinue: true, status: recovery } } } : {}),
          },
        ]
      : [],
  }
}

function reply(
  input: SessionPrompt.PromptInput,
  text: string | string[],
  recovery?: "pending" | "unknown" | "complete",
): MessageV2.WithParts {
  const id = MessageID.ascending()
  const texts = Array.isArray(text) ? text : [text]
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
    parts: texts.map((value, index, array) => ({
      id: PartID.ascending(),
      messageID: id,
      sessionID: input.sessionID,
      type: "text" as const,
      text: value,
      ...(recovery && index === array.length - 1
        ? { metadata: { recovery: { autoContinue: true, status: recovery } } }
        : {}),
    })),
  }
}

/** 子代理推理/工具耗尽输出上限、最终没有正文的形态。 */
function lengthReply(input: SessionPrompt.PromptInput): MessageV2.WithParts {
  const base = reply(input, "")
  return {
    ...base,
    info: { ...(base.info as MessageV2.Assistant), finish: "length" },
    parts: [],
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

  it.instance(
    "execute passes inherited Auto candidates to child prompts without history lookup",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()
        const seen: SessionPrompt.PromptInput[] = []
        let historyCalls = 0
        const promptOps = {
          ...stubOps({ onPrompt: (input) => seen.push(input) }),
          autoCandidates: () => {
            historyCalls++
            return Effect.succeed(["history/model"])
          },
        } satisfies TaskPromptOps

        const exec = (subagent_type: string, extra?: Record<string, unknown>) =>
          def.execute(
            {
              description: "inspect",
              prompt: "look into the cache key path",
              subagent_type,
            },
            {
              sessionID: chat.id,
              messageID: assistant.id,
              agent: "build",
              abort: new AbortController().signal,
              extra: { promptOps, bypassAgentCheck: true, ...extra },
              messages: [],
              metadata: () => Effect.void,
              ask: () => Effect.void,
            },
          )

        yield* exec("auto_agent", { autoCandidates: ["test/test-model"] })
        yield* exec("manual_agent", { autoCandidates: ["test/test-model"] })
        yield* exec("auto_agent", { autoCandidates: [] })
        expect(historyCalls).toBe(0)
        expect(seen[0]?.model).toEqual({
          providerID: ProviderID.make("auto"),
          modelID: ModelID.make("auto"),
          candidates: ["test/test-model"],
        })
        expect(seen[0]?.autoCandidates).toEqual(["test/test-model"])
        expect(seen[1]?.model).toEqual({
          providerID: ProviderID.make("test"),
          modelID: ModelID.make("test-model-2"),
        })
        expect(seen[1]?.autoCandidates).toEqual(["test/test-model"])
        expect(seen[2]?.model).toEqual({
          providerID: ProviderID.make("auto"),
          modelID: ModelID.make("auto"),
          candidates: [],
        })
        expect(seen[2]?.autoCandidates).toEqual([])

        yield* exec("manual_agent")
        expect(historyCalls).toBe(0)
        expect(seen[3]?.autoCandidates).toBeUndefined()

        yield* exec("auto_agent")
        expect(historyCalls).toBe(1)
        expect(seen[4]?.model).toMatchObject({ candidates: ["history/model"] })
        expect(seen[4]?.autoCandidates).toEqual(["history/model"])
      }),
    {
      config: {
        agent: {
          auto_agent: { model: "auto/auto", mode: "subagent" },
          manual_agent: { model: "test/test-model-2", mode: "subagent" },
        },
      },
    },
  )

  it.instance(
    "concurrent child executions keep independent inherited Auto candidate snapshots",
    () =>
      Effect.gen(function* () {
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()
        const seen = new Map<string, SessionPrompt.PromptInput>()
        let historyCalls = 0
        const promptOps = {
          ...stubOps({
            onPrompt: (input) => {
              const part = input.parts[0]
              if (part?.type === "text") seen.set(part.text, input)
            },
          }),
          autoCandidates: () => {
            historyCalls++
            return Effect.succeed(["history/model"])
          },
        } satisfies TaskPromptOps

        const exec = (prompt: string, autoCandidates: string[]) =>
          def.execute(
            {
              description: prompt,
              prompt,
              subagent_type: "auto_agent",
            },
            {
              sessionID: chat.id,
              messageID: assistant.id,
              agent: "build",
              abort: new AbortController().signal,
              extra: { promptOps, bypassAgentCheck: true, autoCandidates },
              messages: [],
              metadata: () => Effect.void,
              ask: () => Effect.void,
            },
          )

        yield* Effect.all(
          [exec("first", ["test/test-model"]), exec("second", ["test/test-model-2"])],
          { concurrency: "unbounded" },
        )
        expect(historyCalls).toBe(0)
        expect(seen.get("first")?.autoCandidates).toEqual(["test/test-model"])
        expect(seen.get("first")?.model).toEqual({
          providerID: ProviderID.make("auto"),
          modelID: ModelID.make("auto"),
          candidates: ["test/test-model"],
        })
        expect(seen.get("second")?.autoCandidates).toEqual(["test/test-model-2"])
        expect(seen.get("second")?.model).toEqual({
          providerID: ProviderID.make("auto"),
          modelID: ModelID.make("auto"),
          candidates: ["test/test-model-2"],
        })
      }),
    {
      config: {
        agent: {
          auto_agent: { model: "auto/auto", mode: "subagent" },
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

  it.instance("execute task_id resume returns the latest complete report after a changed recovery prompt", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const { chat, assistant } = yield* seed()
      const child = yield* sessions.create({ parentID: chat.id, title: "Existing child" })
      const tool = yield* TaskTool
      const def = yield* tool.init()
      let calls = 0
      const promptOps: TaskPromptOps = {
        cancel: () => Effect.void,
        resolvePromptParts: (template) => Effect.succeed([{ type: "text" as const, text: template }]),
        autoCandidates: () => Effect.succeed(undefined),
        prompt: (input) =>
          Effect.sync(() => {
            calls += 1
            return calls === 1 ? reply(input, "partial report", "pending") : reply(input, "full report", "complete")
          }),
      }
      const exec = (prompt: string) =>
        def.execute(
          {
            description: "write report",
            prompt,
            subagent_type: "general",
            task_id: child.id,
          },
          {
            sessionID: chat.id,
            messageID: assistant.id,
            agent: "build",
            abort: new AbortController().signal,
            extra: { promptOps, bypassAgentCheck: true },
            messages: [],
            metadata: () => Effect.void,
            ask: () => Effect.void,
          },
        )

      const first = yield* exec("generate the full report")
      expect(first.output).toContain("partial report")
      expect(first.metadata.recoveryStatus).toBe("pending")

      const second = yield* exec("continue the remaining chapters")
      expect(second.output).toContain("full report")
      expect(second.output).not.toContain("partial report")
      expect(second.metadata.recoveryStatus).toBe("complete")
      expect(calls).toBe(2)
      expect(yield* sessions.children(chat.id)).toHaveLength(1)
    }),
  )

  it.instance(
    "execute marks a child that ends at length without final text as partial and preserves earlier text",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()
        let seen: SessionPrompt.PromptInput | undefined
        const promptOps: TaskPromptOps = {
          cancel: () => Effect.void,
          resolvePromptParts: (template) => Effect.succeed([{ type: "text" as const, text: template }]),
          autoCandidates: () => Effect.succeed(undefined),
          prompt: (input) =>
            Effect.gen(function* () {
              seen = input
              const userID = input.messageID ?? MessageID.ascending()
              yield* sessions.updateMessage({
                id: userID,
                role: "user",
                sessionID: input.sessionID,
                agent: input.agent ?? "general",
                model: input.model
                  ? { providerID: input.model.providerID, modelID: input.model.modelID }
                  : ref,
                time: { created: Date.now() },
              })
              const earlierID = MessageID.ascending()
              yield* sessions.updateMessage({
                id: earlierID,
                role: "assistant",
                parentID: userID,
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
              })
              yield* sessions.updatePart({
                id: PartID.ascending(),
                messageID: earlierID,
                sessionID: input.sessionID,
                type: "text",
                text: "earlier report",
              })
              return lengthReply(input)
            }),
        }
        const result = yield* def.execute(
          { description: "write report", prompt: "write the full report", subagent_type: "general" },
          {
            sessionID: chat.id,
            messageID: assistant.id,
            agent: "build",
            abort: new AbortController().signal,
            extra: { promptOps, bypassAgentCheck: true },
            messages: [],
            metadata: () => Effect.void,
            ask: () => Effect.void,
          },
        )
        expect(result.output).toContain(`<task_result status="partial">`)
        expect(result.output).toContain("earlier report")
        expect(result.metadata.taskStatus).toBe("pending")
        expect(result.metadata.recoveryStatus).toBe("pending")
        expect(result.metadata.childMessageID).toBe(seen!.messageID!)
        const marker = seen?.parts[0]
        expect(marker?.type).toBe("text")
        if (marker?.type === "text") {
          expect(marker.metadata?.task_call_id).toBeTypeOf("string")
          expect(marker.metadata?.task_child_message_id).toBe(seen!.messageID!)
        }
      }),
  )

  it.instance("execute marks an empty final response as partial instead of complete", () =>
    Effect.gen(function* () {
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()
      const promptOps: TaskPromptOps = {
        cancel: () => Effect.void,
        resolvePromptParts: (template) => Effect.succeed([{ type: "text" as const, text: template }]),
        autoCandidates: () => Effect.succeed(undefined),
        prompt: (input) => Effect.succeed(lengthReply(input)),
      }
      const result = yield* def.execute(
        { description: "write report", prompt: "write the full report", subagent_type: "general" },
        {
          sessionID: chat.id,
          messageID: assistant.id,
          agent: "build",
          abort: new AbortController().signal,
          extra: { promptOps, bypassAgentCheck: true },
          messages: [],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        },
      )
      expect(result.output).toContain(`<task_result status="partial">`)
      expect(result.output).toContain("未返回最终文本")
      expect(result.metadata.taskStatus).toBe("pending")
    }),
  )

  it.instance(
    "execute runs the same task_id again within the same parent turn instead of reusing history",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const { chat, assistant } = yield* seed()
        const child = yield* sessions.create({ parentID: chat.id, title: "Existing child" })
        const tool = yield* TaskTool
        const def = yield* tool.init()
        let calls = 0
        const promptOps = stubOps({
          onPrompt: () => {
            calls += 1
          },
          text: "done",
        })
        const input = { description: "inspect", prompt: "inspect the code", subagent_type: "general" }
        const previousID = MessageID.ascending()
        const previous: MessageV2.WithParts = {
          info: { ...assistant, id: previousID, time: { created: Date.now() - 1000 } },
          parts: [
            taskToolPart(
              input,
              {
                status: "completed",
                input,
                output: "<task_result>\ndone\n</task_result>",
                title: input.description,
                metadata: {
                  sessionId: child.id,
                  userMessageID: assistant.parentID,
                  recoveryStatus: "complete",
                  taskStatus: "complete",
                },
                time: { start: 1, end: 2 },
              },
              chat.id,
              previousID,
              "call_previous",
            ),
          ],
        }
        const result = yield* def.execute(
          { ...input, task_id: child.id },
          {
            sessionID: chat.id,
            messageID: assistant.id,
            agent: "build",
            abort: new AbortController().signal,
            extra: { promptOps, bypassAgentCheck: true },
            messages: [previous],
            metadata: () => Effect.void,
            ask: () => Effect.void,
          },
        )
        expect(result.output).toContain("done")
        expect(result.metadata.sessionId).toBe(child.id)
        expect(result.metadata.taskStatus).toBe("complete")
        expect(result.metadata.reused).toBe(false)
        expect(calls).toBe(1)
      }),
  )

  it.instance(
    "execute runs two different subtasks on the same task_id within one parent turn",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const { chat, assistant } = yield* seed()
        const child = yield* sessions.create({ parentID: chat.id, title: "Existing child" })
        const tool = yield* TaskTool
        const def = yield* tool.init()
        const prompts: string[] = []
        const promptOps: TaskPromptOps = {
          cancel: () => Effect.void,
          resolvePromptParts: (template) => Effect.succeed([{ type: "text" as const, text: template }]),
          autoCandidates: () => Effect.succeed(undefined),
          prompt: (input) =>
            Effect.sync(() => {
              const prompt = input.parts[0]?.type === "text" ? input.parts[0].text : ""
              prompts.push(prompt)
              return reply(input, prompt === "generate the outline" ? "outline report" : "full report", "complete")
            }),
        }
        const exec = (prompt: string) =>
          def.execute(
            { description: "write report", prompt, subagent_type: "general", task_id: child.id },
            {
              sessionID: chat.id,
              messageID: assistant.id,
              agent: "build",
              abort: new AbortController().signal,
              extra: { promptOps, bypassAgentCheck: true },
              messages: [],
              metadata: () => Effect.void,
              ask: () => Effect.void,
            },
          )

        const outline = yield* exec("generate the outline")
        const report = yield* exec("generate the full report from the outline")
        expect(outline.output).toContain("outline report")
        expect(report.output).toContain("full report")
        expect(report.metadata.reused).toBe(false)
        expect(prompts).toEqual(["generate the outline", "generate the full report from the outline"])
        expect(yield* sessions.children(chat.id)).toHaveLength(1)
      }),
  )

  it.instance(
    "does not scan the full assistant history when task_id is reused",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const { chat, assistant } = yield* seed()
        const child = yield* sessions.create({ parentID: chat.id, title: "Existing child" })
        const tool = yield* TaskTool
        const def = yield* tool.init()
        const history = Array.from({ length: 1000 }, () => ({
          info: {
            ...assistant,
            id: MessageID.ascending(),
            time: { created: Date.now() },
          },
          parts: [] as MessageV2.Part[],
        }))
        const spy = spyOn(MessageV2, "recoveryRootUserMessageID")
        try {
          const result = yield* def.execute(
            { description: "inspect", prompt: "inspect the code", subagent_type: "general", task_id: child.id },
            {
              sessionID: chat.id,
              messageID: assistant.id,
              agent: "build",
              abort: new AbortController().signal,
              extra: { promptOps: stubOps(), bypassAgentCheck: true },
              messages: history,
              metadata: () => Effect.void,
              ask: () => Effect.void,
            },
          )
          expect(result.output).toContain("done")
          // 仅解析当前父用户消息与子任务链各一次；不再对 1000 条历史 assistant 逐条查询。
          expect(spy.mock.calls.length).toBe(2)
        } finally {
          spy.mockRestore()
        }
      }),
  )

  it.instance(
    "execute still resumes a completed task_id in a new parent user turn",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const { chat, assistant } = yield* seed()
        const child = yield* sessions.create({ parentID: chat.id, title: "Existing child" })
        const tool = yield* TaskTool
        const def = yield* tool.init()
        let calls = 0
        const promptOps = stubOps({
          onPrompt: () => {
            calls += 1
          },
          text: "done again",
        })
        const input = { description: "inspect", prompt: "inspect the code", subagent_type: "general" }
        const previousID = MessageID.ascending()
        const previous: MessageV2.WithParts = {
          info: {
            ...assistant,
            id: previousID,
            parentID: MessageID.ascending(),
            time: { created: Date.now() - 1000 },
          },
          parts: [
            taskToolPart(
              input,
              {
                status: "completed",
                input,
                output: "<task_result>\ndone\n</task_result>",
                title: input.description,
                metadata: {
                  sessionId: child.id,
                  userMessageID: MessageID.ascending(),
                  recoveryStatus: "complete",
                  taskStatus: "complete",
                },
                time: { start: 1, end: 2 },
              },
              chat.id,
              previousID,
              "call_previous",
            ),
          ],
        }
        const result = yield* def.execute(
          { ...input, task_id: child.id },
          {
            sessionID: chat.id,
            messageID: assistant.id,
            agent: "build",
            abort: new AbortController().signal,
            extra: { promptOps, bypassAgentCheck: true },
            messages: [previous],
            metadata: () => Effect.void,
            ask: () => Effect.void,
          },
        )
        expect(result.output).toContain("done again")
        expect(calls).toBe(1)
      }),
  )

  it.instance(
    "execute propagates recovery eligibility to child tasks only for non-auto models",
    () =>
      Effect.gen(function* () {
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()
        const seen: SessionPrompt.PromptInput[] = []
        const promptOps = stubOps({ onPrompt: (input) => seen.push(input) })
        const exec = (subagent_type: string, recoveryPropagate: boolean) =>
          def.execute(
            {
              description: "inspect",
              prompt: "inspect the code",
              subagent_type,
            },
            {
              sessionID: chat.id,
              messageID: assistant.id,
              agent: "build",
              abort: new AbortController().signal,
              extra: {
                promptOps,
                bypassAgentCheck: true,
                recoveryPropagate,
                ...(subagent_type === "auto_agent" ? { autoCandidates: ["test/test-model"] } : {}),
              },
              messages: [],
              metadata: () => Effect.void,
              ask: () => Effect.void,
            },
          )

        yield* exec("general", true)
        yield* exec("general", false)
        yield* exec("auto_agent", true)

        expect(seen).toHaveLength(3)
        expect(seen[0]?.extra?.octoRecovery).toBe("manual-task")
        expect(seen[1]?.extra?.octoRecovery).toBeUndefined()
        expect(seen[2]?.extra?.octoRecovery).toBeUndefined()
      }),
    {
      config: {
        agent: {
          auto_agent: { model: "auto/auto", mode: "subagent" },
        },
      },
    },
  )

  it.instance(
    "execute surfaces a subagent failure instead of an empty task_result",
    () =>
      Effect.gen(function* () {
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()
        const promptOps = stubOps({ failure: { message: "body timeout after connection resets" } })

        const result = yield* def.execute(
          {
            description: "checkin page",
            prompt: "build the checkin page",
            subagent_type: "general",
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

        // 内网事故回归:失败轮次无文本,task 工具此前返回空 <task_result>,父代理
        // 无法区分「失败」与「空结果」而误报任务失败并盲目重试
        expect(result.output).toContain(`<task_result status="error">`)
        expect(result.output).toContain("子代理执行失败:body timeout after connection resets")
        expect(result.output).toContain(`task_id: ${result.metadata.sessionId}`)
      }),
  )

  it.instance("execute marks an explicit subagent failure as failed in structured metadata", () =>
    Effect.gen(function* () {
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()
      const promptOps = stubOps({ failure: { message: "SSE read timed out", text: "partial report" } })

      const result = yield* def.execute(
        {
          description: "checkin page",
          prompt: "build the checkin page",
          subagent_type: "general",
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

      expect(result.output).toContain(`<task_result status="error">`)
      expect(result.metadata.recoveryStatus).toBe("unknown")
      expect(result.metadata.taskStatus).toBe("failed")
      const parentTask = taskToolPart(
        {
          description: "checkin page",
          prompt: "build the checkin page",
          subagent_type: "general",
        },
        {
          status: "completed",
          input: {
            description: "checkin page",
            prompt: "build the checkin page",
            subagent_type: "general",
          },
          title: "checkin page",
          output: result.output,
          metadata: result.metadata,
          time: { start: 1, end: 2 },
        },
        chat.id,
        assistant.id,
        "call_failed_task",
      )
      expect(SessionRecovery.taskRecoveryStatus(parentTask)).toBe("unknown")
    }),
  )

  it.instance("execute includes earlier unconfirmed tools from the same child task", () =>
    Effect.gen(function* () {
      const { chat, assistant } = yield* seed()
      const sessions = yield* Session.Service
      const child = yield* sessions.create({ parentID: chat.id, title: "Existing child" })
      const tool = yield* TaskTool
      const def = yield* tool.init()
      const promptOps: TaskPromptOps = {
        cancel: () => Effect.void,
        resolvePromptParts: (template) => Effect.succeed([{ type: "text" as const, text: template }]),
        autoCandidates: () => Effect.succeed(undefined),
        prompt: (input) =>
          Effect.gen(function* () {
            const userID = input.messageID ?? MessageID.ascending()
            const agentName = input.agent ?? "general"
            const modelID = input.model?.modelID ?? ref.modelID
            const providerID = input.model?.providerID ?? ref.providerID
            const user = yield* sessions.updateMessage({
              id: userID,
              role: "user",
              sessionID: input.sessionID,
              time: { created: Date.now() },
              agent: agentName,
              model: { providerID, modelID },
            })
            const first = yield* sessions.updateMessage({
              id: MessageID.ascending(),
              role: "assistant",
              parentID: user.id,
              sessionID: input.sessionID,
              mode: agentName,
              agent: agentName,
              cost: 0,
              path: { cwd: "/tmp", root: "/tmp" },
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              modelID,
              providerID,
              time: { created: Date.now() },
              finish: "tool-calls",
            } satisfies MessageV2.Assistant)
            yield* sessions.updatePart({
              id: PartID.ascending(),
              messageID: first.id,
              sessionID: input.sessionID,
              type: "tool",
              tool: "bash",
              callID: "call_unconfirmed",
              state: { status: "running", input: { command: "touch file" }, time: { start: Date.now() } },
            })
            const final = yield* sessions.updateMessage({
              id: MessageID.ascending(),
              role: "assistant",
              parentID: user.id,
              sessionID: input.sessionID,
              mode: agentName,
              agent: agentName,
              cost: 0,
              path: { cwd: "/tmp", root: "/tmp" },
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              modelID,
              providerID,
              time: { created: Date.now() + 1 },
              finish: "stop",
            } satisfies MessageV2.Assistant)
            const finalPart: MessageV2.TextPart = {
              id: PartID.ascending(),
              messageID: final.id,
              sessionID: input.sessionID,
              type: "text",
              text: "final success",
              time: { start: Date.now(), end: Date.now() },
            }
            yield* sessions.updatePart(finalPart)
            return { info: final, parts: [finalPart] }
          }),
      }

      const result = yield* def.execute(
        {
          description: "resume child",
          prompt: "finish the task",
          subagent_type: "general",
          task_id: child.id,
        },
        {
          sessionID: chat.id,
          messageID: assistant.id,
          agent: "build",
          abort: new AbortController().signal,
          extra: { promptOps, bypassAgentCheck: true },
          messages: [],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        },
      )

      expect(result.output).toContain(`<task_result status="partial">`)
      expect(result.metadata.recoveryStatus).toBe("unknown")
      expect(result.metadata.taskStatus).toBe("unknown")
    }),
  )

  it.instance("execute keeps partial text alongside a subagent failure", () =>
    Effect.gen(function* () {
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()
      const promptOps = stubOps({ failure: { message: "connection reset mid stream", text: "partial draft" } })

      const result = yield* def.execute(
        {
          description: "checkin page",
          prompt: "build the checkin page",
          subagent_type: "general",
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

      expect(result.output).toContain(`<task_result status="error">`)
      expect(result.output).toContain("子代理执行失败:connection reset mid stream")
      expect(result.output).toContain("partial draft")
    }),
  )

  it.instance("execute marks pending recovery as partial and joins all final text", () =>
    Effect.gen(function* () {
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()
      const promptOps = stubOps({ texts: ["first part ", "second part"], recovery: "pending" })

      const result = yield* def.execute(
        {
          description: "checkin page",
          prompt: "build the checkin page",
          subagent_type: "general",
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

      expect(result.output).toContain(`<task_result status="partial">`)
      expect(result.output).toContain("子代理尚未确认完成")
      expect(result.output).toContain("first part second part")
      expect(result.output).toContain(`task_id: ${result.metadata.sessionId}`)
      expect(result.metadata.recoveryStatus).toBe("pending")
    }),
  )

  it.instance("execute keeps partial recovery status ahead of a child failure", () =>
    Effect.gen(function* () {
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()
      const promptOps = stubOps({
        failure: { message: "connection reset", text: "partial" },
        recovery: "unknown",
      })

      const result = yield* def.execute(
        {
          description: "checkin page",
          prompt: "build the checkin page",
          subagent_type: "general",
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

      expect(result.output).toContain(`<task_result status="partial">`)
      expect(result.output).toContain("子代理尚未确认完成: connection reset")
      expect(result.output).toContain("partial")
      expect(result.output).not.toContain(`<task_result status="error">`)
    }),
  )

  it.instance("execute dispatches a new task instead of reusing a prior partial result", () =>
    Effect.gen(function* () {
      const { chat, assistant } = yield* seed()
      const sessions = yield* Session.Service
      const tool = yield* TaskTool
      const def = yield* tool.init()
      const previousMessage: MessageV2.WithParts = {
        info: { ...assistant, id: MessageID.ascending(), time: { created: Date.now() - 1000 } },
        parts: [
          {
            id: PartID.ascending(),
            messageID: MessageID.ascending(),
            sessionID: chat.id,
            type: "tool",
            tool: "task",
            callID: "call_prior",
            state: {
              status: "completed",
              input: {
                description: "checkin page",
                prompt: "build the checkin page",
                subagent_type: "general",
              },
              output: `<task_result status="partial">\npartial report\n</task_result>\n\ntask_id: ses_prior`,
              title: "checkin page",
              metadata: {
                sessionId: "ses_prior",
                model: { providerID: ref.providerID, modelID: ref.modelID },
              },
              time: { start: 1, end: 2 },
            },
          },
        ],
      }

      const result = yield* def.execute(
        {
          description: "checkin page",
          prompt: "build the checkin page",
          subagent_type: "general",
        },
        {
          sessionID: chat.id,
          messageID: assistant.id,
          agent: "build",
          abort: new AbortController().signal,
          extra: { promptOps: stubOps() },
          messages: [previousMessage],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        },
      )

      expect(result.output).toContain("done")
      expect(result.output).not.toContain("partial report")
      expect(result.metadata.sessionId).not.toBe(SessionID.make("ses_prior"))
      expect(yield* sessions.children(chat.id)).toHaveLength(1)
    }),
  )

  it.instance("execute dispatches a new task instead of reusing completed history", () =>
    Effect.gen(function* () {
      const { chat, assistant } = yield* seed()
      const sessions = yield* Session.Service
      const tool = yield* TaskTool
      const def = yield* tool.init()
      const input = { description: "checkin page", prompt: "build the checkin page", subagent_type: "general" }
      const messageID = MessageID.ascending()
      const previousMessage: MessageV2.WithParts = {
        info: { ...assistant, id: messageID, time: { created: Date.now() - 1000 } },
        parts: [
          taskToolPart(
            input,
            {
              status: "completed",
              input,
              output: `<task_result status="partial">\npartial report\n</task_result>\n\ntask_id: ses_old`,
              title: "checkin page",
              metadata: {
                sessionId: "ses_old",
                model: { providerID: ref.providerID, modelID: ref.modelID },
                userMessageID: assistant.parentID,
              },
              time: { start: 1, end: 2 },
            },
            chat.id,
            messageID,
            "call_old",
          ),
          taskToolPart(
            input,
            {
              status: "completed",
              input,
              output: `<task_result>\nfull report\n</task_result>\n\ntask_id: ses_new`,
              title: "checkin page",
              metadata: {
                sessionId: "ses_new",
                model: { providerID: ref.providerID, modelID: ref.modelID },
                recoveryStatus: "complete",
                userMessageID: assistant.parentID,
              },
              time: { start: 3, end: 4 },
            },
            chat.id,
            messageID,
            "call_new",
          ),
        ],
      }

      const result = yield* def.execute(input, {
        sessionID: chat.id,
        messageID: assistant.id,
        agent: "build",
        abort: new AbortController().signal,
        extra: { promptOps: stubOps() },
        messages: [previousMessage],
        metadata: () => Effect.void,
        ask: () => Effect.void,
      })

      expect(result.output).toContain("done")
      expect(result.output).not.toContain("full report")
      expect(result.output).not.toContain("partial report")
      expect(result.metadata.sessionId).not.toBe(SessionID.make("ses_new"))
      expect(yield* sessions.children(chat.id)).toHaveLength(1)
    }),
  )

  it.instance("execute does not reuse a task from a different user message", () =>
    Effect.gen(function* () {
      const { chat, assistant } = yield* seed()
      const sessions = yield* Session.Service
      const tool = yield* TaskTool
      const def = yield* tool.init()
      const input = { description: "checkin page", prompt: "build the checkin page", subagent_type: "general" }
      const messageID = MessageID.ascending()
      const previousMessage: MessageV2.WithParts = {
        info: {
          ...assistant,
          id: messageID,
          parentID: MessageID.ascending(),
          time: { created: Date.now() - 1000 },
        },
        parts: [
          taskToolPart(
            input,
            {
              status: "completed",
              input,
              output: `<task_result status="partial">\npartial report\n</task_result>\n\ntask_id: ses_other`,
              title: "checkin page",
              metadata: {
                sessionId: "ses_other",
                model: { providerID: ref.providerID, modelID: ref.modelID },
              },
              time: { start: 1, end: 2 },
            },
            chat.id,
            messageID,
          ),
        ],
      }

      const result = yield* def.execute(input, {
        sessionID: chat.id,
        messageID: assistant.id,
        agent: "build",
        abort: new AbortController().signal,
        extra: { promptOps: stubOps() },
        messages: [previousMessage],
        metadata: () => Effect.void,
        ask: () => Effect.void,
      })

      expect(result.output).toContain("done")
      expect(result.output).not.toContain("partial report")
      expect(yield* sessions.children(chat.id)).toHaveLength(1)
    }),
  )

  it.instance("execute does not block a new dispatch on an unrelated running history entry", () =>
    Effect.gen(function* () {
      const { chat, assistant } = yield* seed()
      const sessions = yield* Session.Service
      const tool = yield* TaskTool
      const def = yield* tool.init()
      const input = { description: "checkin page", prompt: "build the checkin page", subagent_type: "general" }
      const messageID = MessageID.ascending()
      const previousMessage: MessageV2.WithParts = {
        info: { ...assistant, id: messageID, time: { created: Date.now() - 1000 } },
        parts: [
          taskToolPart(
            input,
            {
              status: "running",
              input,
              title: "checkin page",
              metadata: {
                sessionId: "ses_running",
                model: { providerID: ref.providerID, modelID: ref.modelID },
                userMessageID: assistant.parentID,
              },
              time: { start: 1 },
            },
            chat.id,
            messageID,
          ),
        ],
      }

      const result = yield* def.execute(input, {
        sessionID: chat.id,
        messageID: assistant.id,
        agent: "build",
        abort: new AbortController().signal,
        extra: { promptOps: stubOps() },
        messages: [previousMessage],
        metadata: () => Effect.void,
        ask: () => Effect.void,
      })

      expect(result.output).toContain("done")
      expect(result.output).not.toContain(`task_id: ses_running`)
      expect(result.output).not.toContain("子代理仍在执行")
      expect(yield* sessions.children(chat.id)).toHaveLength(1)
    }),
  )

  it.instance("execute dispatches the same task parameters again for a later normal request", () =>
    Effect.gen(function* () {
      const { chat, assistant } = yield* seed()
      const sessions = yield* Session.Service
      const tool = yield* TaskTool
      const def = yield* tool.init()
      let calls = 0
      const promptOps = stubOps({ onPrompt: () => void (calls += 1) })
      const exec = () =>
        def.execute(
          {
            description: "recheck files",
            prompt: "inspect the project files",
            subagent_type: "general",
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

      yield* exec()
      yield* exec()

      expect(calls).toBe(2)
      expect(yield* sessions.children(chat.id)).toHaveLength(2)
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
        autoCandidates: () => Effect.succeed(undefined),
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

  it.instance("rejects task_id pointing at another session's child", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const { chat, assistant } = yield* seed()
      const other = yield* sessions.create({ title: "Other chat" })
      // 带非默认 permission,验证失败路径不会触碰目标会话的权限
      const foreignChild = yield* sessions.create({
        parentID: other.id,
        title: "Foreign child",
        permission: [{ permission: "bash", pattern: "git/*", action: "allow" }],
      })
      const tool = yield* TaskTool
      const def = yield* tool.init()
      let prompted = false
      const promptOps = stubOps({ onPrompt: () => (prompted = true) })

      const exit = yield* def.execute(
        {
          description: "resume foreign",
          prompt: "continue the work",
          subagent_type: "general",
          task_id: foreignChild.id,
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
      ).pipe(Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
      expect((Cause.squash(Exit.isFailure(exit) ? exit.cause : Cause.empty) as Error).message).toContain(
        "is not a child of this session",
      )
      // 目标会话未被写入消息、permission 未被覆盖、子会话 prompt 未被调用
      expect(prompted).toBe(false)
      expect(yield* sessions.messages({ sessionID: foreignChild.id })).toHaveLength(0)
      expect((yield* sessions.get(foreignChild.id)).permission).toEqual([
        { permission: "bash", pattern: "git/*", action: "allow" },
      ])
      // 当前会话下不应出现新子会话(报错而非静默新建)
      expect(yield* sessions.children(chat.id)).toHaveLength(0)
    }),
  )

  it.instance("rejects task_id pointing at the parent session itself", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()
      let prompted = false
      const promptOps = stubOps({ onPrompt: () => (prompted = true) })

      const exit = yield* def.execute(
        {
          description: "resume self",
          prompt: "continue the work",
          subagent_type: "general",
          task_id: chat.id,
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
      ).pipe(Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
      expect((Cause.squash(Exit.isFailure(exit) ? exit.cause : Cause.empty) as Error).message).toContain(
        "is not a child of this session",
      )
      expect(prompted).toBe(false)
      // 主会话(父)自身未被写入子代理 prompt、未被改写 permission
      expect(yield* sessions.messages({ sessionID: chat.id })).toHaveLength(2)
      expect((yield* sessions.get(chat.id)).permission).toBeUndefined()
    }),
  )

  it.instance("unknown subagent_type failure lists available agents", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()
      let prompted = false
      const promptOps = stubOps({ onPrompt: () => (prompted = true) })

      const exit = yield* def.execute(
        {
          description: "typo agent",
          prompt: "do the thing",
          subagent_type: "no_such_agent",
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
      ).pipe(Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
      const message = (Cause.squash(Exit.isFailure(exit) ? exit.cause : Cause.empty) as Error).message
      expect(message).toContain("Unknown agent type: no_such_agent")
      // 报错自带可用列表,模型无需瞎猜即可修正参数
      expect(message).toContain("Available agents:")
      expect(prompted).toBe(false)
      expect(yield* sessions.children(chat.id)).toHaveLength(0)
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
