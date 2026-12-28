import * as Tool from "./tool"
import { ArtifactStore } from "@/tracking/store"
import { ToolCalls } from "@/tracking/calls"
import DESCRIPTION from "./task.txt"
import { Session } from "@/session/session"
import { SessionID, MessageID } from "../session/schema"
import { MessageV2 } from "../session/message-v2"
import { Agent } from "../agent/agent"
import type { SessionPrompt } from "../session/prompt"
import { ModelRouting } from "../session/model-routing"
import { SessionRecovery } from "../session/recovery"
import { Config } from "@/config/config"
import { errorMessage } from "@/util/error"
import { NotFoundError } from "@/storage/storage"
import { Effect, Exit, Schema } from "effect"
import { EffectBridge } from "@/effect/bridge"
import { insertCategory } from "@/session/session-category-query"

export interface TaskPromptOps {
  cancel(sessionID: SessionID): Effect.Effect<void>
  resolvePromptParts(template: string): Effect.Effect<SessionPrompt.PromptInput["parts"]>
  prompt(input: SessionPrompt.PromptInput): Effect.Effect<MessageV2.WithParts>
  autoCandidates(sessionID: SessionID): Effect.Effect<string[] | undefined>
}

const id = "task"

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
        // 报错附上可用列表,模型一次失败即可自我修正而不是瞎猜重试
        // (octoagent 派发路径已有同款 hint,见 SessionPrompt 的 subtask 派发)。
        const available = (yield* agent.list())
          .filter((a) => a.mode !== "primary" && !a.hidden)
          .map((a) => a.name)
        return yield* Effect.fail(
          new Error(
            `Unknown agent type: ${params.subagent_type} is not a valid agent type.` +
              (available.length ? ` Available agents: ${available.join(", ")}` : ""),
          ),
        )
      }

      const canTask = next.permission.some((rule) => rule.permission === id)
      const canTodo = next.permission.some((rule) => rule.permission === "todowrite")

      const msg = yield* Effect.sync(() => MessageV2.get({ sessionID: ctx.sessionID, messageID: ctx.messageID }))
      if (msg.info.role !== "assistant") return yield* Effect.fail(new Error("Not an assistant message"))
      const parentUserMessageID = MessageV2.recoveryRootUserMessageID({
        sessionID: ctx.sessionID,
        userMessageID: msg.info.parentID,
      })

      const model = next.model ?? {
        modelID: msg.info.modelID,
        providerID: msg.info.providerID,
      }

      // 同一父轮次内已经成功完成的同一个 task_id 直接复用结果。
      // 这里只按真实调用关系（父用户消息 + task_id）判断，不比较 prompt/description 文本，
      // 避免误伤同一用户请求下合法的多个不同子任务；换一个用户轮次仍可正常继续该子会话。
      if (params.task_id) {
        const currentParts = MessageV2.parts(ctx.messageID)
        const historyParts = ctx.messages
          .filter(
            (message) =>
              message.info.role === "assistant" &&
              MessageV2.recoveryRootUserMessageID({
                sessionID: ctx.sessionID,
                userMessageID: message.info.parentID,
              }) === parentUserMessageID,
          )
          .flatMap((message) => message.parts)
        const previous = [...historyParts, ...currentParts].findLast((part) => {
          if (part.type !== "tool" || part.tool !== id || part.callID === ctx.callID) return false
          if (part.state.status !== "completed") return false
          const metadata: Record<string, unknown> =
            "metadata" in part.state && part.state.metadata ? part.state.metadata : {}
          if (metadata.sessionId !== params.task_id) return false
          if (SessionRecovery.taskRecoveryStatus(part) !== "complete") return false
          const output = "output" in part.state ? part.state.output : undefined
          const result =
            typeof output === "string"
              ? output.match(/<task_result(?:\s+status="([^"]+)")?>([\s\S]*?)<\/task_result>/)
              : undefined
          const resultStatus = result?.[1]?.toLowerCase()
          if (resultStatus === "partial" || resultStatus === "error" || resultStatus === "failed") return false
          const content = result?.[2]?.trim()
          return metadata.taskStatus === "complete" || (content?.length ?? 0) > 0
        })
        if (previous?.type === "tool" && previous.state.status === "completed") {
          const previousMetadata = previous.state.metadata ?? {}
          return {
            title: previous.state.title ?? params.description,
            metadata: {
              ...previousMetadata,
              sessionId: SessionID.make(params.task_id),
              childMessageID:
                typeof previousMetadata.childMessageID === "string"
                  ? previousMetadata.childMessageID
                  : undefined,
              model: previousMetadata.model,
              userMessageID: parentUserMessageID,
              recoveryStatus: "complete",
              taskStatus: "complete",
              reused: true,
            },
            output: previous.state.output,
          }
        }
      }

      // resume 必须锁定本会话的子会话:task_id 命中其它会话(主会话/别家的子会话)时,
      // ops.prompt 会向那个会话写入用户消息并无条件覆盖其 permission(setPermission),
      // 模型幻觉或提示注入拿到任意 sessionID 即可越权改写。归属不符时显式报错,
      // 让模型改为新建任务;会话不存在仍走静默新建的既有语义(模型可能持有过期 task_id)。
      const taskID = params.task_id
      const session = taskID
        ? yield* sessions.get(SessionID.make(taskID)).pipe(
            Effect.flatMap((info) =>
              info.parentID === ctx.sessionID
                ? Effect.succeed(info)
                : Effect.fail(
                    new Error(
                      `task_id ${taskID} is not a child of this session and cannot be resumed here. Start a new task instead.`,
                    ),
                  ),
            ),
            Effect.catchIf(NotFoundError.isInstance, () => Effect.void),
          )
        : undefined
      const parent = yield* sessions.get(ctx.sessionID)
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
          ],
        }))

      if (!session) {
        insertCategory(nextSession.id, "subagent")
      }

      const messageID = MessageID.ascending()
      yield* ctx.metadata({
        title: params.description,
        metadata: {
          sessionId: nextSession.id,
          childMessageID: messageID,
          model,
          userMessageID: parentUserMessageID,
        },
      })

      const ops = ctx.extra?.promptOps as TaskPromptOps
      if (!ops) return yield* Effect.fail(new Error("TaskTool requires promptOps in ctx.extra"))
      const runCancel = yield* EffectBridge.make()

      yield* ToolCalls.safely(() => ToolCalls.inherit(ctx.messageID, ctx.callID, messageID))
      yield* Effect.sync(() => ArtifactStore.inherit(ctx.messageID, messageID, nextSession.id, nextSession.directory))
        .pipe(Effect.catchDefect(() => Effect.logWarning("[octo:artifact] child attribution failed")))
      const cancel = ops.cancel(nextSession.id)

      function onAbort() {
        runCancel.fork(cancel)
      }

      return yield* Effect.acquireUseRelease(
        Effect.sync(() => {
          ctx.abort.addEventListener("abort", onAbort)
        }),
        () =>
          Effect.gen(function* () {
            const parts = (yield* ops.resolvePromptParts(params.prompt)).map((part) =>
              part.type === "text"
                ? {
                    ...part,
                    metadata: {
                      ...(part.metadata ?? {}),
                      task_call_id: ctx.callID ?? messageID,
                      task_parent_session_id: ctx.sessionID,
                      task_parent_message_id: ctx.messageID,
                      task_parent_user_message_id: parentUserMessageID,
                      task_child_message_id: messageID,
                    },
                  }
                : part,
            )
            const rawAutoCandidates = ctx.extra?.autoCandidates
            const inheritedAutoCandidates = Array.isArray(rawAutoCandidates)
              ? rawAutoCandidates.filter((item): item is string => typeof item === "string")
              : undefined
            const candidates =
              inheritedAutoCandidates ??
              (ModelRouting.isAuto(model) ? yield* ops.autoCandidates(ctx.sessionID) : undefined)
            const childAutoCandidates = inheritedAutoCandidates ?? candidates
            const result = yield* ops.prompt({
              messageID,
              sessionID: nextSession.id,
              model: {
                modelID: model.modelID,
                providerID: model.providerID,
                ...(ModelRouting.isAuto(model) && candidates !== undefined ? { candidates } : {}),
              },
              ...(childAutoCandidates !== undefined ? { autoCandidates: childAutoCandidates } : {}),
              ...(ctx.extra?.recoveryPropagate === true && !ModelRouting.isAuto(model)
                ? { extra: { octoRecovery: "manual-task" } }
                : {}),
              agent: next.name,
              tools: {
                ...(canTodo ? {} : { todowrite: false }),
                ...(canTask ? {} : { task: false }),
                ...Object.fromEntries((cfg.experimental?.primary_tools ?? []).map((item) => [item, false])),
              },
              parts,
            })

            // 失败轮次必须对父代理可见:processor 对非 summary 的终态错误只写 info.error、
            // 不产文本(错误轮次刻意不落 finish,是恢复子系统「错误后可续跑」语义的一部分,
            // 不可改)。只取 text 会得到空 <task_result> —— 父代理无法区分「失败」与「空
            // 结果」(内网事故:主代理据此误报任务失败并盲目重试,而子会话实际仍在自动
            // 续跑)。这里显式透出错误摘要,子代理已产出的部分文本(流中断前已落盘的
            // 部分)也一并带回,父代理「如实转述」才有输入。
            const failure =
              result.info.role === "assistant" && result.info.error
                ? errorMessage(result.info.error)
                : undefined
            // 检查当前逻辑任务链中的全部 assistant 消息，避免前序未确认工具被最终正文掩盖；
            // 扫描有界，且正文恢复标记仍只取最终 assistant 消息。
            const childMessages = MessageV2.logicalTaskMessages({
              sessionID: nextSession.id,
              userMessageID: messageID,
            })
            const seenParts = new Set<string>()
            const taskParts = [...childMessages.flatMap((message) => message.parts), ...result.parts].filter(
              (part) => {
                const id = (part as { id?: unknown }).id
                if (typeof id !== "string") return true
                if (seenParts.has(id)) return false
                seenParts.add(id)
                return true
              },
            )
            const visibleText = (parts: readonly MessageV2.Part[]) =>
              parts
                .filter(
                  (item): item is MessageV2.TextPart =>
                    item.type === "text" && !item.synthetic && !item.ignored,
                )
                .map((item) => item.text)
                .join("")
            const finalText = visibleText(result.parts)
            // 最终 assistant 没有正文时，回退到同一逻辑任务链中最后一条有正文的 assistant，
            // 避免子代理把正文留在前一步、最后一步只剩 reasoning/工具调用时父代理拿到空结果。
            const earlierText =
              finalText.trim().length > 0
                ? undefined
                : [...childMessages]
                    .reverse()
                    .find(
                      (message) =>
                        message.info.id !== result.info.id && visibleText(message.parts).trim().length > 0,
                    )
            const text = finalText.trim().length > 0 ? finalText : earlierText ? visibleText(earlierText.parts) : ""
            const finish = result.info.role === "assistant" ? result.info.finish : undefined
            const finishedNormally = finish === "stop" || finish === "end_turn"
            const incomplete = finalText.trim().length === 0 || !finishedNormally
            const businessStatus = SessionRecovery.effectiveTaskRecoveryStatus({
              finalParts: result.parts,
              taskParts,
            })
            const recoveryStatus = SessionRecovery.effectiveTaskRecoveryStatus({
              finalParts: result.parts,
              taskParts,
              failed: failure !== undefined,
            })
            const businessFinal =
              incomplete && failure === undefined && businessStatus !== "unknown"
                ? "pending"
                : businessStatus
            const recoveryFinal =
              incomplete && failure === undefined && recoveryStatus !== "unknown"
                ? "pending"
                : recoveryStatus
            const partial = businessFinal === "pending" || businessFinal === "unknown"
            // 明确失败必须进入结构化 metadata，不能被外层 completed 状态掩盖；
            // finish=length / 最终无正文属于部分完成，不能默认 complete。
            const taskStatus = failure !== undefined ? "failed" : (recoveryFinal ?? "complete")
            const partialReason = failure
              ? `: ${failure}`
              : !finalText.trim()
                ? ": 未返回最终文本"
                : finish === "length"
                  ? ": 输出达到长度上限"
                  : ""
            return {
              title: params.description,
              metadata: {
                sessionId: nextSession.id,
                childMessageID: messageID,
                model,
                userMessageID: parentUserMessageID,
                recoveryStatus: recoveryFinal ?? "complete",
                taskStatus,
                reused: false,
              },
              output: [
                `task_id: ${nextSession.id} (for resuming to continue this task if needed)`,
                "",
                partial
                  ? [
                      `<task_result status="partial">`,
                      `子代理尚未确认完成${partialReason}`,
                      ...(text ? ["", text] : []),
                      "</task_result>",
                    ].join("\n")
                  : failure === undefined
                    ? ["<task_result>", text, "</task_result>"].join("\n")
                    : [
                        `<task_result status="error">`,
                        `子代理执行失败:${failure}`,
                        ...(text ? ["", text] : []),
                        "</task_result>",
                      ].join("\n"),
              ].join("\n"),
            }
          }),
        (_, exit) =>
          Effect.gen(function* () {
            if (Exit.hasInterrupts(exit)) yield* cancel
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                ctx.abort.removeEventListener("abort", onAbort)
              }),
            ),
          ),
      )
    })

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        run(params, ctx).pipe(Effect.orDie),
    }
  }),
)
