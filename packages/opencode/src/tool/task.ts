import * as Tool from "./tool"
import { ArtifactStore } from "@/tracking/store"
import { ToolCalls } from "@/tracking/calls"
import DESCRIPTION from "./task.txt"
import { Session } from "@/session/session"
import { SessionID, MessageID } from "../session/schema"
import { MessageV2 } from "../session/message-v2"
import { Agent } from "../agent/agent"
import type { SessionPrompt } from "../session/prompt"
import { Config } from "@/config/config"
import { Effect, Exit, Schema, Semaphore } from "effect"
import { Cause } from "effect"
import path from "node:path"
import { Collab } from "@/collab"
import { Flag } from "@opencode-ai/core/flag/flag"
import { EffectBridge } from "@/effect/bridge"
import { insertCategory } from "@/session/session-category-query"

export interface TaskPromptOps {
  cancel(sessionID: SessionID): Effect.Effect<void>
  resolvePromptParts(template: string): Effect.Effect<SessionPrompt.PromptInput["parts"]>
  prompt(input: SessionPrompt.PromptInput): Effect.Effect<MessageV2.WithParts>
}

const id = "task"

// task 全局并发闸:4 路子会话并行上限(内网模型网关并发是全局资源,单用户 4 路
// 是公平份额;与 octo_collab SOP「一次消息 ≤4 个 task」对齐,SOP 内零排队)。
const TASK_GATE = Semaphore.makeUnsafe(4)

// collab sidecar 失败降级:只告警、返回 undefined,绝不阻断派发主路径
// (照 octo-session-workdir 的降级哲学;flag 关时根本不会走到这里)
const collabSafe = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A | undefined, never, R> =>
  effect.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("[octo:collab] 协作上下文操作失败,降级为无共享上下文", { cause }).pipe(Effect.as(undefined)),
    ),
  )

export const Parameters = Schema.Struct({
  description: Schema.String.annotate({ description: "A short (3-5 words) description of the task" }),
  prompt: Schema.String.annotate({ description: "The task for the agent to perform" }),
  subagent_type: Schema.String.annotate({ description: "The type of specialized agent to use for this task" }),
  task_id: Schema.optional(Schema.String).annotate({
    description:
      "This should only be set if you mean to resume a previous task (you can pass a prior task_id and the task will continue the same subagent session as before instead of creating a fresh one)",
  }),
  command: Schema.optional(Schema.String).annotate({ description: "The command that triggered this task" }),
})

export const TaskTool = Tool.define(
  id,
  Effect.gen(function* () {
    const agent = yield* Agent.Service
    const config = yield* Config.Service
    const sessions = yield* Session.Service
    const collab = yield* Collab.Service

    const run = Effect.fn("TaskTool.execute")(function* (
      params: Schema.Schema.Type<typeof Parameters>,
      ctx: Tool.Context,
    ) {
      const cfg = yield* config.get()

      if (!ctx.extra?.bypassAgentCheck) {
        yield* ctx.ask({
          permission: id,
          patterns: [params.subagent_type],
          always: ["*"],
          metadata: {
            description: params.description,
            subagent_type: params.subagent_type,
          },
        })
      }

      const next = yield* agent.get(params.subagent_type)
      if (!next) {
        return yield* Effect.fail(new Error(`Unknown agent type: ${params.subagent_type} is not a valid agent type`))
      }

      const canTask = next.permission.some((rule) => rule.permission === id)
      const canTodo = next.permission.some((rule) => rule.permission === "todowrite")

      const taskID = params.task_id
      const session = taskID
        ? yield* sessions.get(SessionID.make(taskID)).pipe(Effect.catchCause(() => Effect.succeed(undefined)))
        : undefined
      const parent = yield* sessions.get(ctx.sessionID)

      // 协作层(OCTO_COLLAB flag 闸门,默认关):解析本会话所属协作域(会话树根)。
      // flag 关 = undefined,以下全部 collab 分支短路,行为与现状一致。
      const workspace = Flag.OCTO_COLLAB
        ? yield* collabSafe(collab.prepare({ sessionID: ctx.sessionID }))
        : undefined
      const nextSession =
        session ??
        (yield* sessions.create({
          parentID: ctx.sessionID,
          title: params.description + ` (@${next.name} subagent)`,
          agent: next.name,
          permission: [
            ...(parent.permission ?? []).filter(
              (rule) => rule.permission === "external_directory" || rule.action === "deny",
            ),
            ...(canTodo
              ? []
              : [
                  {
                    permission: "todowrite" as const,
                    pattern: "*" as const,
                    action: "deny" as const,
                  },
                ]),
            ...(canTask
              ? []
              : [
                  {
                    permission: id,
                    pattern: "*" as const,
                    action: "deny" as const,
                  },
                ]),
            ...(cfg.experimental?.primary_tools?.map((item) => ({
              pattern: "*",
              action: "allow" as const,
              permission: item,
            })) ?? []),
            // 协作域 shared 目录写权限(write 工具 ask 的 pattern 是相对 worktree 的路径,
            // editPattern 与其精确对齐,见 collab/index.ts prepare)
            ...(workspace
              ? [{ permission: "edit" as const, pattern: workspace.editPattern, action: "allow" as const }]
              : []),
          ],
        }))

      if (!session) {
        insertCategory(nextSession.id, "subagent")
      }

      // resume 补齐:旧会话建于 flag 关时期、后来 flag 开了再 resume 时,补上 shared 写权限
      if (session && workspace && !(session.permission ?? []).some((rule) => rule.permission === "edit" && rule.pattern === workspace.editPattern)) {
        yield* sessions.setPermission({
          sessionID: session.id,
          permission: [
            ...(session.permission ?? []),
            { permission: "edit" as const, pattern: workspace.editPattern, action: "allow" as const },
          ],
        })
      }

      const msg = yield* Effect.sync(() => MessageV2.get({ sessionID: ctx.sessionID, messageID: ctx.messageID }))
      if (msg.info.role !== "assistant") return yield* Effect.fail(new Error("Not an assistant message"))

      const model = next.model ?? {
        modelID: msg.info.modelID,
        providerID: msg.info.providerID,
      }

      yield* ctx.metadata({
        title: params.description,
        metadata: {
          sessionId: nextSession.id,
          model,
        },
      })

      const ops = ctx.extra?.promptOps as TaskPromptOps
      if (!ops) return yield* Effect.fail(new Error("TaskTool requires promptOps in ctx.extra"))
      const runCancel = yield* EffectBridge.make()

      const messageID = MessageID.ascending()
      yield* ToolCalls.safely(() => ToolCalls.inherit(ctx.messageID, ctx.callID, messageID))
      yield* Effect.sync(() => ArtifactStore.inherit(ctx.messageID, messageID, nextSession.id, nextSession.directory))
        .pipe(Effect.catchDefect(() => Effect.logWarning("[octo:artifact] child attribution failed")))
      const cancel = ops.cancel(nextSession.id)

      function onAbort() {
        runCancel.fork(cancel)
      }

      // 全局并发闸(仅 collab 域即 OCTO_COLLAB 开启时生效):4 路子会话并发,
      // 排队不拒绝(照 octo-task-serialize 的排队哲学:拒绝会把「重不重派」交回
      // 给模型,实测模型会放弃)。用 withPermits 包整个 acquireUseRelease——
      // 不能放进 acquire 阶段(该阶段默认不可中断,排队会变成不可中断等待);
      // withPermits 在所有出口(成功/失败/中断/缺陷)自动释放名额。锁序恒为
      // 本闸 → collab 域锁,无反向,无死锁面。
      const dispatch = Effect.acquireUseRelease(
        Effect.sync(() => {
          ctx.abort.addEventListener("abort", onAbort)
        }),
        () =>
          Effect.gen(function* () {
            // 过期派发守卫:全局闸排队期间父消息可能已 abort——run-state 的 cancel
            // 对「未启动」的子会话是 no-op,不守卫就是僵尸子会话完整跑一轮。此时
            // 未 beginDispatch(无悬挂 running 条目),返回 skipped 让 lead 知情。
            if (ctx.abort.aborted) {
              return {
                title: params.description,
                metadata: { sessionId: nextSession.id, model },
                output: "task skipped: parent message aborted",
              }
            }
            // 派发登记 + 共享上下文快照注入:登记(tasks.json/journal/brief)先行,
            // 快照里因此含本次任务自身;注入追加为 parts 末尾的独立 text part,
            // 不走 resolvePromptParts 的 @-mention 解析器(避免快照里的路径被意外展开)
            const injected = workspace
              ? yield* collabSafe(
                  collab.beginDispatch({
                    workspace,
                    sessionID: ctx.sessionID,
                    taskID: nextSession.id,
                    agent: next.name,
                    description: params.description,
                  }),
                )
              : undefined
            // 检查不变量硬闸(协作域距上次检查超预算未派 collab_check):本 task
            // 拒绝执行,子会话已创建但不运行(与上方 abort-skip 同形态);lead 读
            // <task_refusal> 后应派检查或经 question 升级,不登记不重试。
            if (injected?.refusal) {
              return {
                title: params.description,
                metadata: { sessionId: nextSession.id, model },
                output: ["<task_refusal>", injected.refusal, "</task_refusal>"].join("\n"),
              }
            }
            // 派发时刻:产物校验的「本轮产出」判定基准——产物 mtime 必须晚于此,
            // 否则判为上一轮残留(2026-12-07 E2E:设计规范子代理三连零产出,旧文件
            // 骗过存在性校验报 valid:true)。重试派发会重新捕获,基准始终是当前轮。
            const dispatchedAt = Date.now()
            const parts = yield* ops.resolvePromptParts(params.prompt)
            const result = yield* ops.prompt({
              messageID,
              sessionID: nextSession.id,
              model: {
                modelID: model.modelID,
                providerID: model.providerID,
              },
              agent: next.name,
              tools: {
                ...(canTodo ? {} : { todowrite: false }),
                ...(canTask ? {} : { task: false }),
                ...Object.fromEntries((cfg.experimental?.primary_tools ?? []).map((item) => [item, false])),
              },
              parts: injected ? [...parts, { type: "text" as const, text: injected.injection }] : parts,
            })

            // 产物校验(只有登记了期望产物的角色会做);expected 为 page-slug 标记提取
            // (漏命中回退目录级校验);dispatchedAt 判「本轮产出」防陈旧产物假阳性;
            // 结果进输出与 journal 两处
            const validation = workspace
              ? yield* collabSafe(
                  collab.validateArtifact({
                    workspace,
                    agent: next.name,
                    expected: Collab.extractPageSlugs(params.prompt),
                    dispatchedAt,
                  }),
                )
              : undefined
            const lastText = result.parts.findLast((item) => item.type === "text")?.text ?? ""
            // 判别窄化(不 cast):ops.prompt 不传 noReply 时运行时恒为 assistant;
            // 万一未来走 user 分支,取 undefined 而非类型谎言
            const tokens = result.info.role === "assistant" ? result.info.tokens : undefined

            if (workspace) {
              yield* collabSafe(
                collab.recordOutcome({
                  workspace,
                  sessionID: ctx.sessionID,
                  taskID: nextSession.id,
                  agent: next.name,
                  description: params.description,
                  status: "completed",
                  summary: lastText,
                  validation,
                  tokens,
                }),
              )
            }

            // Level 1 信箱:task 返回时 lead 立即消费子代理给自己的留言(消费即清),
            // 而非等下次 dispatch——子代理的反馈实时到达 lead 上下文
            const leadNotes = workspace ? yield* collabSafe(collab.claimLeadNotes({ workspace })) : undefined

            return {
              title: params.description,
              metadata: {
                sessionId: nextSession.id,
                model,
              },
              // 校验反馈追加在 </task_result> 之后且仅失败时出现:
              // flag 关 / 校验通过时输出与现状逐字节一致,lead 仍能读到完整原文
              output: [
                `task_id: ${nextSession.id} (for resuming to continue this task if needed)`,
                "",
                "<task_result>",
                lastText,
                "</task_result>",
                ...(injected?.warning
                  ? ["", "<collab_warning>", injected.warning, "</collab_warning>"]
                  : []),
                ...(workspace && validation && !validation.valid
                  ? [
                      "",
                      '<task_validation status="failed">',
                      `产物 ${path.relative(workspace.artifactsDir, validation.path) || validation.path} 校验未通过(可传 task_id 复用该子会话重试):`,
                      ...validation.issues.map((issue) => `- ${issue}`),
                      "</task_validation>",
                    ]
                  : []),
                ...(leadNotes && leadNotes.length > 0
                  ? [
                      "",
                      "<subagent_notes>",
                      "子代理在执行中给你留了以下留言(阅后即焚,已从信箱清除):",
                      ...leadNotes.map((note) => `- [${note.from}] ${note.text}`),
                      "</subagent_notes>",
                    ]
                  : []),
              ].join("\n"),
            }
          }),
        (_, exit) =>
          Effect.gen(function* () {
            // 中断:取消子会话 + 记 interrupted(早返回,避免与 isFailure 谓词交叠窄化)
            if (Exit.hasInterrupts(exit)) {
              yield* cancel
              if (workspace) {
                yield* collabSafe(
                  collab.recordOutcome({
                    workspace,
                    sessionID: ctx.sessionID,
                    taskID: nextSession.id,
                    agent: next.name,
                    description: params.description,
                    status: "interrupted",
                  }),
                )
              }
              return
            }
            // 失败回写:成功路径已在 use 内回写完毕(Success exit 在这里跳过,不短路会
            // 记出重复条目)。TaskPromptOps 接口声明 E=never,但运行时 ops.prompt 可能
            // 以失败/缺陷收场(LLM 错误等)——放宽 exit 类型才能取到 cause;release 在
            // 外层 orDie 之前,看到的是原始 exit。
            if (!workspace) return
            const failure = exit as Exit.Exit<unknown, unknown>
            if (!Exit.isFailure(failure)) return
            const squashed = Cause.squash(failure.cause)
            yield* collabSafe(
              collab.recordOutcome({
                workspace,
                sessionID: ctx.sessionID,
                taskID: nextSession.id,
                agent: next.name,
                description: params.description,
                status: "failed",
                error: squashed instanceof Error ? squashed.message : String(squashed),
              }),
            )
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                ctx.abort.removeEventListener("abort", onAbort)
              }),
            ),
          ),
      )
      // flag 关 = workspace undefined = 三元短路,闸零接触,行为与现状一致
      return yield* workspace ? TASK_GATE.withPermits(1)(dispatch) : dispatch
    })

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        run(params, ctx).pipe(Effect.orDie),
    }
  }),
)
