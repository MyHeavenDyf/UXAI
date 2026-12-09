import { Agent } from "@/agent/agent"
import { Command } from "@/command"
import * as InstanceState from "@/effect/instance-state"
import { Format } from "@/format"
import { Global } from "@opencode-ai/core/global"
import { LSP } from "@/lsp/lsp"
import { MemoryStore } from "@/memory/store"
import { Vcs } from "@/project/vcs"
import { Skill } from "@/skill"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { notFound } from "../errors"
import { ApiVcsApplyError } from "../groups/instance"
import { markInstanceForDisposal } from "../lifecycle"

export const instanceHandlers = HttpApiBuilder.group(InstanceHttpApi, "instance", (handlers) =>
  Effect.gen(function* () {
    const agent = yield* Agent.Service
    const command = yield* Command.Service
    const format = yield* Format.Service
    const lsp = yield* LSP.Service
    const skill = yield* Skill.Service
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

    // 记忆管理作用域解析:缺省 project(当前实例目录派生)| global(全局记忆)
    const memoryScope = Effect.fn("InstanceHttpApi.memory.scope")(function* (scope?: "project" | "global") {
      if (scope === "global") return MemoryStore.GLOBAL_SCOPE_ID
      const ctx = yield* InstanceState.context
      return MemoryStore.scopeID(ctx.directory)
    })

    const listMemory = Effect.fn("InstanceHttpApi.memory.list")(function* (ctx: {
      query: { scope?: "project" | "global" }
    }) {
      return MemoryStore.list(yield* memoryScope(ctx.query.scope))
    })

    const removeMemory = Effect.fn("InstanceHttpApi.memory.remove")(function* (ctx: {
      params: { topic: string }
      query: { scope?: "project" | "global" }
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

    const clearMemory = Effect.fn("InstanceHttpApi.memory.clear")(function* (ctx: {
      query: { scope?: "project" | "global" }
    }) {
      return MemoryStore.clear(yield* memoryScope(ctx.query.scope))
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
      .handle("memoryRemove", removeMemory)
      .handle("memoryClear", clearMemory)
  }),
)
