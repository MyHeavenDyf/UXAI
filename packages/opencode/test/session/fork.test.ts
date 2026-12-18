import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Session } from "@/session/session"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import * as Log from "@opencode-ai/core/util/log"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"

void Log.init({ print: false })

const it = testEffect(Layer.mergeAll(Session.defaultLayer, CrossSpawnSpawner.defaultLayer))

const user = Effect.fn("test.user")(function* (sessionID: SessionID, agent = "default") {
  const session = yield* Session.Service
  return yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "user" as const,
    sessionID,
    agent,
    model: { providerID: ProviderID.make("openai"), modelID: ModelID.make("gpt-4") },
    time: { created: Date.now() },
  })
})

const assistant = Effect.fn("test.assistant")(function* (
  sessionID: SessionID,
  parentID: MessageID,
  dir: string,
) {
  const session = yield* Session.Service
  return yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "assistant" as const,
    sessionID,
    mode: "default",
    agent: "octo_make",
    path: { cwd: dir, root: dir },
    cost: 0,
    tokens: { output: 0, input: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: ModelID.make("gpt-4"),
    providerID: ProviderID.make("openai"),
    parentID,
    time: { created: Date.now() },
    finish: "end_turn",
  })
})

describe("session fork (branch)", () => {
  it.live(
    "preserves agent, records forkedFrom, and applies the custom title",
    provideTmpdirInstance((dir) =>
      Effect.gen(function* () {
        const session = yield* Session.Service
        const info = yield* session.create({ agent: "octo_make", title: "运动健康App首页设计" })

        const forked = yield* session.fork({ sessionID: info.id, title: `分支·${info.title}` })
        expect(forked.id).not.toBe(info.id)
        expect(forked.agent).toBe("octo_make")
        expect(forked.forkedFrom).toBe(info.id)
        expect(forked.title).toBe("分支·运动健康App首页设计")
      }),
    ),
  )

  it.live(
    "defaults to the (fork #N) title when no title is passed",
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const session = yield* Session.Service
        const info = yield* session.create({ title: "original" })
        const forked = yield* session.fork({ sessionID: info.id })
        expect(forked.title).toBe("original (fork #1)")
        expect(forked.forkedFrom).toBe(info.id)
      }),
    ),
  )

  it.live(
    "copies messages up to the exclusive boundary messageID",
    provideTmpdirInstance((dir) =>
      Effect.gen(function* () {
        const session = yield* Session.Service
        const info = yield* session.create({ agent: "octo_make" })

        const user1 = yield* user(info.id)
        yield* assistant(info.id, user1.id, dir)
        const user2 = yield* user(info.id)
        yield* assistant(info.id, user2.id, dir)
        const user3 = yield* user(info.id)
        yield* assistant(info.id, user3.id, dir)

        // 分支点 = 第 2 轮回复之后 → 边界为第 3 轮的 user 消息 id(排他)
        const forked = yield* session.fork({ sessionID: info.id, messageID: user3.id })
        const msgs = yield* session.messages({ sessionID: forked.id })
        // 复制了第 1、2 轮的 user + assistant,共 4 条
        expect(msgs).toHaveLength(4)
        expect(msgs.map((m) => m.info.role)).toEqual(["user", "assistant", "user", "assistant"])
      }),
    ),
  )

  it.live(
    "copies the full history when no messageID is given (branch from the last turn)",
    provideTmpdirInstance((dir) =>
      Effect.gen(function* () {
        const session = yield* Session.Service
        const info = yield* session.create({ agent: "octo_make" })

        const user1 = yield* user(info.id)
        yield* assistant(info.id, user1.id, dir)
        const user2 = yield* user(info.id)
        yield* assistant(info.id, user2.id, dir)

        const forked = yield* session.fork({ sessionID: info.id })
        const msgs = yield* session.messages({ sessionID: forked.id })
        expect(msgs).toHaveLength(4)
      }),
    ),
  )

  it.live(
    "does not resurrect messages hidden by the source's revert pointer",
    provideTmpdirInstance((dir) =>
      Effect.gen(function* () {
        const session = yield* Session.Service
        const info = yield* session.create({ agent: "octo_make" })

        const user1 = yield* user(info.id)
        yield* assistant(info.id, user1.id, dir)
        const user2 = yield* user(info.id)
        yield* assistant(info.id, user2.id, dir)

        // 回退第 2 轮:指针之后的消息逻辑隐藏(物理删除在下一条 prompt 才发生)
        yield* session.setRevert({
          sessionID: info.id,
          revert: { messageID: user2.id },
          summary: null,
        })

        const forked = yield* session.fork({ sessionID: info.id })
        const msgs = yield* session.messages({ sessionID: forked.id })
        expect(msgs).toHaveLength(2)
        expect(msgs.map((m) => m.info.role)).toEqual(["user", "assistant"])
      }),
    ),
  )

  /** task 工具 part:内嵌子会话引用(metadata.sessionId 主源 / output task_id 兜底) */
  const taskPart = Effect.fn("test.taskPart")(function* (
    sessionID: SessionID,
    messageID: MessageID,
    childSessionID: string,
  ) {
    const session = yield* Session.Service
    return yield* session.updatePart({
      id: PartID.ascending(),
      messageID,
      sessionID,
      type: "tool" as const,
      tool: "task",
      callID: "call-task",
      state: {
        status: "completed" as const,
        input: {},
        output: `task_id: ${childSessionID}`,
        title: "",
        metadata: { sessionId: childSessionID },
        time: { start: 0, end: 1 },
      },
    })
  })

  it.live(
    "forks the child session tree and remaps task part references",
    provideTmpdirInstance((dir) =>
      Effect.gen(function* () {
        const session = yield* Session.Service
        const info = yield* session.create({ agent: "octo_make" })

        const user1 = yield* user(info.id)
        const asst1 = yield* assistant(info.id, user1.id, dir)
        // 子会话(octo_design 子代理):task prompt + 回复,时间线插在主会话两轮之间
        const child = yield* session.create({ parentID: info.id, agent: "octo_design" })
        const childUser = yield* user(child.id)
        yield* assistant(child.id, childUser.id, dir)
        yield* taskPart(info.id, asst1.id, child.id)

        const user2 = yield* user(info.id)
        yield* assistant(info.id, user2.id, dir)

        // 分支点 = 第 1 轮(主+子)之后 → 截止线 = 第 2 轮 user 消息
        const forked = yield* session.fork({ sessionID: info.id, messageID: user2.id })

        // 主会话截断到第 1 轮
        const msgs = yield* session.messages({ sessionID: forked.id })
        expect(msgs).toHaveLength(2)
        expect(msgs.map((m) => m.info.role)).toEqual(["user", "assistant"])

        // 子会话被 fork(parentID = 分支主会话,agent 保留,消息全量复制)
        const forkedKids = yield* session.children(forked.id)
        expect(forkedKids).toHaveLength(1)
        expect(forkedKids[0]!.agent).toBe("octo_design")
        const childMsgs = yield* session.messages({ sessionID: forkedKids[0]!.id })
        expect(childMsgs).toHaveLength(2)

        // task part 引用重写到新子会话(而非原子会话)
        const toolPart = msgs[1]!.parts.find((p) => p.type === "tool") as
          | { state: { metadata?: { sessionId?: string }; output?: string } }
          | undefined
        expect(toolPart).toBeDefined()
        expect(toolPart!.state.metadata?.sessionId).toBe(forkedKids[0]!.id)
        expect(toolPart!.state.output).toContain(forkedKids[0]!.id)
        expect(toolPart!.state.output).not.toContain(child.id)
      }),
    ),
  )

  it.live(
    "skips child sessions whose messages all fall after the cutoff",
    provideTmpdirInstance((dir) =>
      Effect.gen(function* () {
        const session = yield* Session.Service
        const info = yield* session.create({ agent: "octo_make" })

        const user1 = yield* user(info.id)
        yield* assistant(info.id, user1.id, dir)
        const user2 = yield* user(info.id)
        const asst2 = yield* assistant(info.id, user2.id, dir)
        // 子会话在第 2 轮才派生:全部消息落在截止线之后 → 整个子树跳过
        const child = yield* session.create({ parentID: info.id, agent: "octo_design" })
        const childUser = yield* user(child.id)
        yield* assistant(child.id, childUser.id, dir)
        yield* taskPart(info.id, asst2.id, child.id)

        const forked = yield* session.fork({ sessionID: info.id, messageID: user2.id })
        const msgs = yield* session.messages({ sessionID: forked.id })
        expect(msgs).toHaveLength(2)
        expect(yield* session.children(forked.id)).toHaveLength(0)
      }),
    ),
  )

  // SPEC-DES-013:octo_critic 评审会话与主对话并行。分支点之前发起的评审整体复制(不按截止线截断,
  // 否则跨越分支点的评审在分支里变成「中断」);分支点之后发起的不复制。
  it.live(
    "copies detached octo_critic sessions whole when started before the cutoff",
    provideTmpdirInstance((dir) =>
      Effect.gen(function* () {
        const session = yield* Session.Service
        const info = yield* session.create({ agent: "octo_make" })

        const user1 = yield* user(info.id)
        yield* assistant(info.id, user1.id, dir)
        const critic = yield* session.create({ parentID: info.id, agent: "octo_critic" })
        const criticPrompt = yield* user(critic.id, "octo_critic")
        yield* assistant(critic.id, criticPrompt.id, dir)
        // 评审派出的深评批次(孙会话),同样整体复制
        const batch = yield* session.create({ parentID: critic.id, agent: "critic_batch" })
        const batchPrompt = yield* user(batch.id, "critic_batch")

        const user2 = yield* user(info.id)
        yield* assistant(info.id, user2.id, dir)
        // 截止线之后评审仍在继续
        yield* assistant(critic.id, criticPrompt.id, dir)
        yield* assistant(batch.id, batchPrompt.id, dir)
        // 截止线之后才发起的评审
        const lateCritic = yield* session.create({ parentID: info.id, agent: "octo_critic" })
        yield* user(lateCritic.id, "octo_critic")

        const forked = yield* session.fork({ sessionID: info.id, messageID: user2.id })
        expect(yield* session.messages({ sessionID: forked.id })).toHaveLength(2)
        const kids = yield* session.children(forked.id)
        expect(kids).toHaveLength(1)
        expect(kids[0]!.agent).toBe("octo_critic")
        expect(yield* session.messages({ sessionID: kids[0]!.id })).toHaveLength(3)
        const grandKids = yield* session.children(kids[0]!.id)
        expect(grandKids).toHaveLength(1)
        expect(yield* session.messages({ sessionID: grandKids[0]!.id })).toHaveLength(2)
      }),
    ),
  )

  it.live(
    "forks the full tree (children included) when branching from the last turn",
    provideTmpdirInstance((dir) =>
      Effect.gen(function* () {
        const session = yield* Session.Service
        const info = yield* session.create({ agent: "octo_make" })

        const user1 = yield* user(info.id)
        const asst1 = yield* assistant(info.id, user1.id, dir)
        const child = yield* session.create({ parentID: info.id, agent: "octo_design" })
        const childUser = yield* user(child.id)
        yield* assistant(child.id, childUser.id, dir)
        yield* taskPart(info.id, asst1.id, child.id)

        const forked = yield* session.fork({ sessionID: info.id })
        expect(yield* session.children(forked.id)).toHaveLength(1)
        const childMsgs = yield* session.messages({ sessionID: (yield* session.children(forked.id))[0]!.id })
        expect(childMsgs).toHaveLength(2)
      }),
    ),
  )
})
