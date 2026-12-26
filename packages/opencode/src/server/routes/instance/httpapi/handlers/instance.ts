import { Agent } from "@/agent/agent"
import { Command } from "@/command"
import * as InstanceState from "@/effect/instance-state"
import { Format } from "@/format"
import { Global } from "@opencode-ai/core/global"
import { LSP } from "@/lsp/lsp"
import type { MemoryItem } from "@/memory/item"
import { MemoryStore } from "@/memory/store"
import { Vcs } from "@/project/vcs"
import { Skill } from "@/skill"
import { Session } from "@/session/session"
import { NotFoundError } from "@/storage/storage"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { ApiMemoryBadRequestError, notFound } from "../errors"
import { ApiVcsApplyError } from "../groups/instance"
import { markInstanceForDisposal } from "../lifecycle"

export const instanceHandlers = HttpApiBuilder.group(InstanceHttpApi, "instance", (handlers) =>
  Effect.gen(function* () {
    const agent = yield* Agent.Service
    const command = yield* Command.Service
    const format = yield* Format.Service
    const lsp = yield* LSP.Service
    const skill = yield* Skill.Service
    const session = yield* Session.Service
    const vcs = yield* Vcs.Service

    const dispose = Effect.fn("InstanceHttpApi.dispose")(function* () {
      yield* markInstanceForDisposal(yield* InstanceState.context)
      return true
    })

    const getPath = Effect.fn("InstanceHttpApi.path")(function* () {
      const ctx = yield* InstanceState.context
      return {
        home: Global.Path.home,
        state: Global.Path.state,
        config: Global.Path.config,
        worktree: ctx.worktree,
        directory: ctx.directory,
      }
    })

    const getVcs = Effect.fn("InstanceHttpApi.vcs")(function* () {
      const [branch, default_branch] = yield* Effect.all([vcs.branch(), vcs.defaultBranch()], { concurrency: 2 })
      return { branch, default_branch }
    })

    const getVcsStatus = Effect.fn("InstanceHttpApi.vcsStatus")(function* () {
      return yield* vcs.status()
    })

    const getVcsDiff = Effect.fn("InstanceHttpApi.vcsDiff")(function* (ctx: { query: { mode: Vcs.Mode } }) {
      return yield* vcs.diff(ctx.query.mode)
    })

    const getVcsDiffRaw = Effect.fn("InstanceHttpApi.vcsDiffRaw")(function* () {
      return yield* vcs.diffRaw()
    })

    const applyVcs = Effect.fn("InstanceHttpApi.vcsApply")(function* (ctx: { payload: Vcs.ApplyInput }) {
      return yield* vcs.apply(ctx.payload).pipe(
        Effect.mapError(
          (error) =>
            new ApiVcsApplyError({
              name: "VcsApplyError",
              data: {
                message: error.message,
                reason: error.reason,
              },
            }),
        ),
      )
    })

    const getCommand = Effect.fn("InstanceHttpApi.command")(function* () {
      return yield* command.list()
    })

    const getAgent = Effect.fn("InstanceHttpApi.agent")(function* () {
      return yield* agent.list()
    })

    const getSkill = Effect.fn("InstanceHttpApi.skill")(function* () {
      return yield* skill.all()
    })

    const refreshSkill = Effect.fn("InstanceHttpApi.skillRefresh")(function* () {
      yield* skill.refresh()
      // Command.state 派生自 skill.all()(每个 skill 也注册为 slash command),
      // skill 变化后必须同步刷新,否则旧 skill 命令残留 / 新 skill 命令缺失。
      yield* command.refresh()
      return { success: true }
    })

    const getSkillAvailable = Effect.fn("InstanceHttpApi.skillAvailable")(function* (ctx: {
      query: { agent: string }
    }) {
      const info = yield* agent.get(ctx.query.agent)
      if (!info) return yield* Effect.fail(notFound(`Agent not found: ${ctx.query.agent}`))
      return yield* skill.available(info)
    })

    const getLsp = Effect.fn("InstanceHttpApi.lsp")(function* () {
      return yield* lsp.status()
    })

    const getFormatter = Effect.fn("InstanceHttpApi.formatter")(function* () {
      return yield* format.status()
    })

    // 记忆管理作用域解析:缺省 project(当前实例目录派生)| personal(全局个人记忆)
    const memoryScope = Effect.fn("InstanceHttpApi.memory.scope")(function* (scope?: "project" | "personal") {
      if (scope === "personal") return MemoryStore.PERSONAL_SCOPE_ID
      const ctx = yield* InstanceState.context
      return MemoryStore.scopeID(ctx.directory)
    })

    const listMemory = Effect.fn("InstanceHttpApi.memory.list")(function* (ctx: {
      query: { scope?: "project" | "personal" | "all" }
    }) {
      return MemoryStore.listScoped(ctx.query.scope ?? "project", yield* memoryScope("project"))
    })

    // 表格分页:每次只返回一页(按更新时间倒序)与搜索过滤后的总数
    const pageMemory = Effect.fn("InstanceHttpApi.memory.page")(function* (ctx: {
      query: { scope?: "project" | "personal" | "all"; q?: string; limit?: number; offset?: number }
    }) {
      return MemoryStore.pageScoped(ctx.query.scope ?? "project", yield* memoryScope("project"), ctx.query)
    })

    // 关联对话的标题快照由服务端解析(不信任客户端传入);会话不存在则 400
    // 只有明确的 NotFoundError 才视为"会话不存在";数据库/磁盘等服务异常原样传播,不得伪装
    const linkedTitle = (sessionID: string | undefined) =>
      Effect.gen(function* () {
        if (!sessionID) return ""
        const info = yield* session
          .get(sessionID as never)
          .pipe(Effect.catchIf(NotFoundError.isInstance, () => Effect.succeed(undefined)))
        if (!info) return yield* new ApiMemoryBadRequestError({ message: `Session not found: ${sessionID}`, reason: "session-not-found" })
        return info.title ?? ""
      })

    const saveInput = (body: MemoryItem.Input, sessionTitle: string): MemoryStore.SaveInput => ({
      title: body.title,
      content: body.content,
      type: body.type,
      source: body.source ?? "",
      sessionId: body.session_id || undefined,
      sessionTitle,
    })

    const createMemory = Effect.fn("InstanceHttpApi.memory.create")(function* (ctx: { payload: MemoryItem.Input }) {
      const sessionTitle = yield* linkedTitle(ctx.payload.session_id)
      const scope = yield* memoryScope(ctx.payload.scope)
      const result = yield* Effect.promise(() => MemoryStore.create(scope, saveInput(ctx.payload, sessionTitle)))
      if (!result.ok) {
        return yield* new ApiMemoryBadRequestError({ message: MemoryStore.REASON_MESSAGES[result.reason] ?? result.reason, reason: result.reason })
      }
      return result.item
    })

    const updateMemory = Effect.fn("InstanceHttpApi.memory.update")(function* (ctx: {
      params: { topic: string }
      query: { scope?: "project" | "personal" }
      payload: MemoryItem.Input
    }) {
      const sessionTitle = yield* linkedTitle(ctx.payload.session_id)
      const current = yield* memoryScope(ctx.query.scope)
      const target = yield* memoryScope(ctx.payload.scope ?? ctx.query.scope)
      const result = yield* Effect.promise(() =>
        MemoryStore.update({ scopeID: current, topic: ctx.params.topic }, target, saveInput(ctx.payload, sessionTitle)),
      )
      if (result.ok) return result.item
      if (result.reason === "not-found") return yield* notFound(`Memory topic not found: ${ctx.params.topic}`)
      return yield* new ApiMemoryBadRequestError({ message: MemoryStore.REASON_MESSAGES[result.reason] ?? result.reason, reason: result.reason })
    })

    const removeMemory = Effect.fn("InstanceHttpApi.memory.remove")(function* (ctx: {
      params: { topic: string }
      query: { scope?: "project" | "personal" }
    }) {
      const scope = yield* memoryScope(ctx.query.scope)
      const result = yield* Effect.promise(() => MemoryStore.remove(scope, ctx.params.topic))
      if (result.applied === 0) {
        const reason = result.rejections[0]?.reason
        return yield* Effect.fail(
          notFound(
            reason === "invalid-topic"
              ? `Invalid memory topic: ${ctx.params.topic}`
              : `Memory topic not found: ${ctx.params.topic}`,
          ),
        )
      }
      return true
    })

    const clearMemory = Effect.fn("InstanceHttpApi.memory.clear")(function* (ctx: { query: { scope?: "project" | "personal" } }) {
      // 异步锁:锁竞争期间等待不阻塞事件循环;超时/写入失败返回 false
      const scope = yield* memoryScope(ctx.query.scope)
      return yield* Effect.promise(() => MemoryStore.clear(scope))
    })

    return handlers
      .handle("dispose", dispose)
      .handle("path", getPath)
      .handle("vcs", getVcs)
      .handle("vcsStatus", getVcsStatus)
      .handle("vcsDiff", getVcsDiff)
      .handle("vcsDiffRaw", getVcsDiffRaw)
      .handle("vcsApply", applyVcs)
      .handle("command", getCommand)
      .handle("agent", getAgent)
      .handle("skill", getSkill)
      .handle("skillRefresh", refreshSkill)
      .handle("skillAvailable", getSkillAvailable)
      .handle("lsp", getLsp)
      .handle("formatter", getFormatter)
      .handle("memoryList", listMemory)
      .handle("memoryPage", pageMemory)
      .handle("memoryCreate", createMemory)
      .handle("memoryUpdate", updateMemory)
      .handle("memoryRemove", removeMemory)
      .handle("memoryClear", clearMemory)
  }),
)
