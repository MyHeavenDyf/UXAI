import { Cause, Deferred, Duration, Effect, Exit, Layer, Context, Scope } from "effect"
import * as Stream from "effect/Stream"
import { Agent } from "@/agent/agent"
import { Bus } from "@/bus"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { Permission } from "@/permission"
import { Plugin } from "@/plugin"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Snapshot } from "@/snapshot"
import * as Session from "./session"
import { LLM } from "./llm"
import { ModelRouting } from "./model-routing"
import { StreamIncomplete } from "./stream-incomplete"
import { MessageV2 } from "./message-v2"
import {
  AUTOMATIC_COMPACTION_ENABLED,
  CONTEXT_OVERFLOW_MESSAGE,
  MAX_COMPACTION_ATTEMPTS,
  capacity,
  defaultRequiredOutputTokens,
  exceedsContext,
  isOverflow,
  preflight,
  usable,
} from "./overflow"
import { PartID } from "./schema"
import { ArtifactStore } from "@/tracking/store"
import { ArtifactSender } from "@/tracking/sender"
import { ToolCalls } from "@/tracking/calls"
import type { SessionID } from "./schema"
import { SessionRetry } from "./retry"
import { SessionRecovery } from "./recovery"
import { createThinkingSplitter, type ThinkingSplitterEvent } from "./thinking-splitter"
import { SessionStatus } from "./status"
import { SessionSummary } from "./summary"
import type { Provider } from "@/provider/provider"
import { Question } from "@/question"
import { errorMessage } from "@/util/error"
import { Token } from "@/util/token"
import * as Log from "@opencode-ai/core/util/log"
import { isRecord } from "@/util/record"
import { EventV2 } from "@/v2/event"
import { SessionEvent } from "@/v2/session-event"
import { Modelv2 } from "@/v2/model"
import { Identifier } from "@/id/id"
import { InstanceState } from "@/effect/instance-state"
import { ModelStatus } from "@/model-status/manager"
import * as DateTime from "effect/DateTime"

const DOOM_LOOP_THRESHOLD = 3
const log = Log.create({ service: "session.processor" })
const CONTINUATION_INSTRUCTION = [
  "继续完成用户原来的任务。已有正文已展示给用户，请从中断的位置接着写，只输出新增内容。",
  "保持原文的语言、章节、编号和格式，不复述已有段落，也不要解释恢复过程。",
  "只使用已确认的工具结果。如果还需要执行其他操作才能完成任务，请写明已完成和待执行的步骤，不得声称未执行的操作已经成功。",
  "最后另起一行输出以下三个内部状态标记之一，服务端会移除该行，不要向用户解释：",
  "<!-- octo-recovery-status: complete -->  表示原任务已完成。",
  "<!-- octo-recovery-status: pending -->   表示仍有需要用户授权或后续执行的操作。",
  "<!-- octo-recovery-status: unknown -->   表示无法判断是否完成。",
].join("\n")
const CONTINUATION_PERSIST_CHARS = 512
const CONTINUATION_PERSIST_MS = 1_000

/** 手动高峰重试只适用于用户选定的具体模型，Auto 路由不领取该预算。 */
export function manualInteractiveForRequest(input: {
  interaction?: "manual"
  user: { model: { providerID: string; modelID: string } }
}) {
  return input.interaction === "manual" && !ModelRouting.isAuto(input.user.model)
}

function headerValue(headers: Record<string, unknown>, name: string) {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name && typeof value === "string") return value
  }
  return undefined
}

function failureDiagnostics(error: unknown) {
  if (!isRecord(error) || !isRecord(error.data)) return {}
  const metadata = isRecord(error.data.metadata) ? error.data.metadata : {}
  const headers = isRecord(error.data.responseHeaders) ? error.data.responseHeaders : {}
  const code = metadata.causeCode ?? metadata.code
  const category = metadata.failureCategory
  return {
    firstErrorCode: typeof code === "string" ? code : undefined,
    failureCategory: typeof category === "string" ? category : undefined,
    gatewayRequestID:
      headerValue(headers, "x-oneapi-request-id") ?? headerValue(headers, "x-request-id"),
  }
}

export type Result = "compact" | "stop" | "continue"

export type Event = LLM.Event

export interface Handle {
  readonly message: MessageV2.Assistant
  readonly updateToolCall: (
    toolCallID: string,
    update: (part: MessageV2.ToolPart) => MessageV2.ToolPart,
  ) => Effect.Effect<MessageV2.ToolPart | undefined>
  readonly completeToolCall: (
    toolCallID: string,
    output: {
      title: string
      metadata: Record<string, any>
      output: string
      attachments?: MessageV2.FilePart[]
    },
  ) => Effect.Effect<void>
  readonly observeTool: (callID: string, update: StreamIncomplete.ToolObservation) => void
  readonly process: (streamInput: LLM.StreamInput) => Effect.Effect<Result>
}

type Input = {
  assistantMessage: MessageV2.Assistant
  sessionID: SessionID
  model: Provider.Model
  isDelivered?: () => boolean
}

export interface Interface {
  readonly create: (input: Input) => Effect.Effect<Handle>
}

type ToolCall = {
  partID: MessageV2.ToolPart["id"]
  messageID: MessageV2.ToolPart["messageID"]
  sessionID: MessageV2.ToolPart["sessionID"]
  done: Deferred.Deferred<void>
}

interface ProcessorContext extends Input {
  parentAgent: string | undefined
  toolcalls: Record<string, ToolCall>
  shouldBreak: boolean
  snapshot: string | undefined
  blocked: boolean
  needsCompaction: boolean
  currentText: MessageV2.TextPart | undefined
  currentTextPersisted: boolean
  reasoningMap: Record<string, MessageV2.ReasoningPart>
  reasoningPersisted: Record<string, boolean>
  splitter: ReturnType<typeof createThinkingSplitter>
  estimatedInputTokens: number
  estimatedOutputChars: number
  unavoidableInputTokens: number
  compactionAttempted: number
  streamProgress: StreamIncomplete.Progress
  attempt: number
  dispatchedTools: Set<string>
  executedTools: Set<string>
}

type StreamEvent = Event

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionProcessor") {}

export const layer: Layer.Layer<
  Service,
  never,
  | Session.Service
  | Config.Service
  | Bus.Service
  | Snapshot.Service
  | Agent.Service
  | LLM.Service
  | Permission.Service
  | Plugin.Service
  | SessionSummary.Service
  | SessionStatus.Service
> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const session = yield* Session.Service
    const config = yield* Config.Service
    const bus = yield* Bus.Service
    const snapshot = yield* Snapshot.Service
    const agents = yield* Agent.Service
    const llm = yield* LLM.Service
    const permission = yield* Permission.Service
    const plugin = yield* Plugin.Service
    const summary = yield* SessionSummary.Service
    const scope = yield* Scope.Scope
    const status = yield* SessionStatus.Service

    const persistTextStart = Effect.fnUntraced(function* (ctx: ProcessorContext) {
      const current = ctx.currentText
      if (!current || ctx.currentTextPersisted) return
      if (!ctx.assistantMessage.summary) {
        EventV2.run(SessionEvent.Text.Started.Sync, {
          sessionID: ctx.sessionID,
          timestamp: DateTime.makeUnsafe(current.time?.start ?? Date.now()),
        })
      }
      yield* session.updatePart(current)
      ctx.currentTextPersisted = true
    })

    const persistReasoningStart = Effect.fnUntraced(function* (ctx: ProcessorContext, id: string) {
      const part = ctx.reasoningMap[id]
      if (!part || ctx.reasoningPersisted[id]) return
      EventV2.run(SessionEvent.Reasoning.Started.Sync, {
        sessionID: ctx.sessionID,
        reasoningID: id,
        timestamp: DateTime.makeUnsafe(part.time.start ?? Date.now()),
      })
      yield* session.updatePart(part)
      ctx.reasoningPersisted[id] = true
    })

    // Apply thinking-splitter decisions to the live text part (see ./thinking-splitter.ts):
    // `text` appends as a streamed delta, `text-rewrite` replaces the part content
    // (bare-close migration clears thinking that already streamed into the text part),
    // `thinking` creates a settled reasoning part with the rescued thinking content.
    const applyThinkingSplitterEvents = Effect.fnUntraced(function* (
      ctx: ProcessorContext,
      events: ThinkingSplitterEvent[],
    ) {
      for (const ev of events) {
        const current = ctx.currentText
        if (ev.type !== "thinking" && !current) continue
        if (ev.type === "text") {
          yield* persistTextStart(ctx)
          current!.text += ev.delta
          yield* session.updatePartDelta({
            sessionID: current!.sessionID,
            messageID: current!.messageID,
            partID: current!.id,
            field: "text",
            delta: ev.delta,
          })
        } else if (ev.type === "text-rewrite") {
          current!.text = ev.text
          // 思考迁移清零是「服务端主动缩短」：打上 thinking_cleared 标记
          current!.metadata = { ...current!.metadata, thinking_cleared: true }
          if (ctx.currentTextPersisted) yield* session.updatePart(current!)
        } else {
          const part: MessageV2.ReasoningPart = {
            id: PartID.ascending(),
            messageID: ctx.assistantMessage.id,
            sessionID: ctx.sessionID,
            type: "reasoning",
            text: ev.text,
            ...(current && ctx.currentTextPersisted && (ev.reason === "bare-close" || !current.text.trim())
              ? { metadata: { leadingTextPartID: current.id } }
              : {}),
            time: { start: Date.now(), end: Date.now() },
          }
          EventV2.run(SessionEvent.Reasoning.Started.Sync, {
            sessionID: ctx.sessionID,
            reasoningID: part.id,
            timestamp: DateTime.makeUnsafe(Date.now()),
          })
          EventV2.run(SessionEvent.Reasoning.Ended.Sync, {
            sessionID: ctx.sessionID,
            reasoningID: part.id,
            text: ev.text,
            timestamp: DateTime.makeUnsafe(Date.now()),
          })
          yield* session.updatePart(part)
        }
      }
    })

    const create = Effect.fn("SessionProcessor.create")(function* (input: Input) {
      const instanceCtx = yield* InstanceState.context
      // Pre-capture snapshot before the LLM stream starts. The AI SDK
      // may execute tools internally before emitting start-step events,
      // so capturing inside the event handler can be too late.
      const initialSnapshot = yield* snapshot.track()
      const info =
        input.assistantMessage.agent === "proto_replanner"
          ? yield* session.get(input.sessionID).pipe(Effect.catch(() => Effect.succeed(undefined)))
          : undefined
      const parentAgent = info?.parentID
        ? yield* session.get(info.parentID).pipe(
            Effect.map((parent) => parent.agent),
            Effect.catch(() => Effect.succeed(undefined)),
          )
        : undefined
      const ctx: ProcessorContext = {
        assistantMessage: input.assistantMessage,
        sessionID: input.sessionID,
        model: input.model,
        parentAgent,
        toolcalls: {},
        shouldBreak: false,
        snapshot: initialSnapshot,
        blocked: false,
        needsCompaction: false,
        currentText: undefined,
        currentTextPersisted: false,
        reasoningMap: {},
        reasoningPersisted: {},
        splitter: createThinkingSplitter(),
        estimatedInputTokens: 0,
        estimatedOutputChars: 0,
        unavoidableInputTokens: 0,
        compactionAttempted: 0,
        streamProgress: StreamIncomplete.progress(),
        attempt: 0,
        dispatchedTools: new Set(),
        executedTools: new Set(),
      }
      let aborted = false
      let autoRouting = false
      // 模型状态追踪：一次 process() = 一个逻辑请求（DECISIONS D-08）。
      let activeModelRequestID: string | undefined
      const slog = log.clone().tag("session.id", input.sessionID).tag("messageID", input.assistantMessage.id)

      const parse = (e: unknown) =>
        MessageV2.fromError(e, {
          providerID: ctx.model.providerID,
          aborted,
        })

      const recordEstimatedInputUsage = () => {
        ctx.assistantMessage.tokens.input = Math.max(ctx.assistantMessage.tokens.input, ctx.estimatedInputTokens)
        ctx.assistantMessage.tokens.total =
          ctx.assistantMessage.tokens.input +
          ctx.assistantMessage.tokens.output +
          ctx.assistantMessage.tokens.reasoning +
          ctx.assistantMessage.tokens.cache.read +
          ctx.assistantMessage.tokens.cache.write
      }

      const settleToolCall = Effect.fn("SessionProcessor.settleToolCall")(function* (toolCallID: string) {
        const done = ctx.toolcalls[toolCallID]?.done
        delete ctx.toolcalls[toolCallID]
        if (done) yield* Deferred.succeed(done, undefined).pipe(Effect.ignore)
      })

      const readToolCall = Effect.fn("SessionProcessor.readToolCall")(function* (toolCallID: string) {
        const call = ctx.toolcalls[toolCallID]
        if (!call) return
        const part = yield* session.getPart({
          partID: call.partID,
          messageID: call.messageID,
          sessionID: call.sessionID,
        })
        if (!part || part.type !== "tool") {
          delete ctx.toolcalls[toolCallID]
          return
        }
        return { call, part }
      })

      const observeTool = (toolCallID: string, update: StreamIncomplete.ToolObservation) => {
        StreamIncomplete.observeTool(ctx.streamProgress, toolCallID, update)
        if (
          update.executionStartedAt !== undefined ||
          update.executionFinishedAt !== undefined ||
          update.childSessionID !== undefined
        ) {
          ctx.executedTools.add(toolCallID)
        }
      }

      const dropPendingToolCalls = Effect.fnUntraced(function* () {
        for (const toolCallID of Object.keys(ctx.toolcalls)) {
          const match = yield* readToolCall(toolCallID)
          if (!match || match.part.state.status !== "pending") continue
          if (match.part.metadata?.providerExecuted === true) continue
          if (ctx.dispatchedTools.has(toolCallID) || ctx.executedTools.has(toolCallID)) continue
          yield* session.removePart({
            sessionID: match.part.sessionID,
            messageID: match.part.messageID,
            partID: match.part.id,
          })
          yield* settleToolCall(toolCallID)
        }
      })

      const updateToolCall = Effect.fn("SessionProcessor.updateToolCall")(function* (
        toolCallID: string,
        update: (part: MessageV2.ToolPart) => MessageV2.ToolPart,
      ) {
        const match = yield* readToolCall(toolCallID)
        if (!match) return
        const part = yield* session.updatePart(update(match.part))
        ctx.toolcalls[toolCallID] = {
          ...match.call,
          partID: part.id,
          messageID: part.messageID,
          sessionID: part.sessionID,
        }
        if (
          part.type === "tool" &&
          part.state.status === "running" &&
          isRecord(part.state.metadata) &&
          typeof part.state.metadata.sessionId === "string"
        ) {
          observeTool(toolCallID, { childSessionID: part.state.metadata.sessionId })
        }
        return part
      })

      const completeToolCall = Effect.fn("SessionProcessor.completeToolCall")(function* (
        toolCallID: string,
        output: {
          title: string
          metadata: Record<string, any>
          output: string
          attachments?: MessageV2.FilePart[]
        },
      ) {
        const match = yield* readToolCall(toolCallID)
        if (!match || match.part.state.status !== "running") return
        const completed = yield* session.updatePart({
          ...match.part,
          state: {
            status: "completed",
            input: match.part.state.input,
            output: output.output,
            metadata: output.metadata,
            title: output.title,
            time: { start: match.part.state.time.start, end: Date.now() },
            attachments: output.attachments,
          },
        })
        yield* Effect.sync(() => {
          if (completed.type === "tool" && ArtifactStore.collect(completed)) ArtifactSender.wake()
        }).pipe(
          Effect.catchDefect(() => Effect.logWarning("[octo:artifact] capture deferred; completed part retained")),
        )
        yield* ToolCalls.safely(() =>
          ToolCalls.settled(
            {
              messageID: match.part.messageID,
              sessionID: match.part.sessionID,
              callID: toolCallID,
              tool: match.part.tool,
              args: match.part.state.input,
              partID: match.part.id,
            },
            output,
          ),
        )
        yield* settleToolCall(toolCallID)
      })

      const failToolCall = Effect.fn("SessionProcessor.failToolCall")(function* (toolCallID: string, error: unknown) {
        const match = yield* readToolCall(toolCallID)
        if (!match || match.part.state.status !== "running") return false
        yield* ToolCalls.safely(() =>
          ToolCalls.settled(
            {
              messageID: match.part.messageID,
              sessionID: match.part.sessionID,
              callID: toolCallID,
              tool: match.part.tool,
              args: match.part.state.input,
              partID: match.part.id,
            },
            undefined,
            error,
          ),
        )
        yield* session.updatePart({
          ...match.part,
          state: {
            status: "error",
            input: match.part.state.input,
            error: errorMessage(error),
            time: { start: match.part.state.time.start, end: Date.now() },
          },
        })
        if (error instanceof Permission.RejectedError || error instanceof Question.RejectedError) {
          ctx.blocked = ctx.shouldBreak
        }
        yield* settleToolCall(toolCallID)
        return true
      })

      const handleEvent = Effect.fnUntraced(function* (value: StreamEvent) {
        if (value.type === "start") {
          ctx.attempt += 1
          yield* dropPendingToolCalls()
          ctx.streamProgress = StreamIncomplete.progress()
        }
        StreamIncomplete.observe(ctx.streamProgress, value)
        switch (value.type) {
          case "start":
            if (ctx.currentText && !ctx.currentTextPersisted) {
              ctx.currentText = undefined
              ctx.currentTextPersisted = false
            }
            for (const id of Object.keys(ctx.reasoningMap)) {
              if (ctx.reasoningPersisted[id]) continue
              delete ctx.reasoningMap[id]
              delete ctx.reasoningPersisted[id]
            }
            if (autoRouting) yield* session.updateMessage(ctx.assistantMessage)
            yield* status.set(ctx.sessionID, { type: "busy" })
            return

          case "reasoning-start":
            if (value.id in ctx.reasoningMap) {
              if (ctx.reasoningPersisted[value.id]) return
              delete ctx.reasoningMap[value.id]
              delete ctx.reasoningPersisted[value.id]
            }
            ctx.reasoningMap[value.id] = {
              id: PartID.ascending(),
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.assistantMessage.sessionID,
              type: "reasoning",
              text: "",
              time: { start: Date.now() },
              metadata: value.providerMetadata,
            }
            ctx.reasoningPersisted[value.id] = false
            return

          case "reasoning-delta":
            if (!(value.id in ctx.reasoningMap)) return
            if (value.text.length === 0) return
            yield* persistReasoningStart(ctx, value.id)
            ctx.reasoningMap[value.id].text += value.text
            ctx.estimatedOutputChars += value.text.length
            if (value.providerMetadata) ctx.reasoningMap[value.id].metadata = value.providerMetadata
            yield* session.updatePartDelta({
              sessionID: ctx.reasoningMap[value.id].sessionID,
              messageID: ctx.reasoningMap[value.id].messageID,
              partID: ctx.reasoningMap[value.id].id,
              field: "text",
              delta: value.text,
            })
            return

          case "reasoning-end":
            if (!(value.id in ctx.reasoningMap)) return
            if (!ctx.reasoningPersisted[value.id] && ctx.reasoningMap[value.id].text.length === 0) {
              delete ctx.reasoningMap[value.id]
              delete ctx.reasoningPersisted[value.id]
              return
            }
            yield* persistReasoningStart(ctx, value.id)
            EventV2.run(SessionEvent.Reasoning.Ended.Sync, {
              sessionID: ctx.sessionID,
              reasoningID: value.id,
              text: ctx.reasoningMap[value.id].text,
              timestamp: DateTime.makeUnsafe(Date.now()),
            })
            // oxlint-disable-next-line no-self-assign -- reactivity trigger
            ctx.reasoningMap[value.id].text = ctx.reasoningMap[value.id].text
            ctx.reasoningMap[value.id].time = { ...ctx.reasoningMap[value.id].time, end: Date.now() }
            if (value.providerMetadata) ctx.reasoningMap[value.id].metadata = value.providerMetadata
            yield* session.updatePart(ctx.reasoningMap[value.id])
            delete ctx.reasoningMap[value.id]
            delete ctx.reasoningPersisted[value.id]
            return

          case "tool-input-start":
            if (ctx.assistantMessage.summary) {
              throw new Error(`Tool call not allowed while generating summary: ${value.toolName}`)
            }
            // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
            EventV2.run(SessionEvent.Tool.Input.Started.Sync, {
              sessionID: ctx.sessionID,
              callID: value.id,
              name: value.toolName,
              timestamp: DateTime.makeUnsafe(Date.now()),
            })
            const part = yield* session.updatePart({
              id: ctx.toolcalls[value.id]?.partID ?? PartID.ascending(),
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.assistantMessage.sessionID,
              type: "tool",
              tool: value.toolName,
              callID: value.id,
              state: { status: "pending", input: {}, raw: "" },
              metadata: value.providerExecuted ? { providerExecuted: true } : undefined,
            } satisfies MessageV2.ToolPart)
            ctx.toolcalls[value.id] = {
              done: yield* Deferred.make<void>(),
              partID: part.id,
              messageID: part.messageID,
              sessionID: part.sessionID,
            }
            return

          case "tool-input-delta":
            return

          case "tool-input-end": {
            // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
            EventV2.run(SessionEvent.Tool.Input.Ended.Sync, {
              sessionID: ctx.sessionID,
              callID: value.id,
              text: "",
              timestamp: DateTime.makeUnsafe(Date.now()),
            })
            return
          }

          case "tool-call": {
            if (ctx.assistantMessage.summary) {
              throw new Error(`Tool call not allowed while generating summary: ${value.toolName}`)
            }
            const toolCall = yield* readToolCall(value.toolCallId)
            ctx.dispatchedTools.add(value.toolCallId)
            // AI SDK keeps raw string input for invalid/partial arguments. Tool state is
            // schema-validated as an object, so retain a safe placeholder and let the
            // following tool-error settle the part instead of persisting malformed input.
            const input = isRecord(value.input) ? value.input : {}
            yield* ToolCalls.safely(() =>
              ToolCalls.start({
                messageID: ctx.assistantMessage.id,
                sessionID: ctx.sessionID,
                callID: value.toolCallId,
                tool: value.toolName,
                args: input,
                partID: toolCall?.part.id,
              }),
            )
            if (toolCall?.part.metadata?.providerExecuted === true) {
              yield* ToolCalls.safely(() => ToolCalls.executing(ctx.assistantMessage.id, value.toolCallId))
            }
            ctx.estimatedOutputChars += value.toolName.length + JSON.stringify(input).length
            // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
            EventV2.run(SessionEvent.Tool.Called.Sync, {
              sessionID: ctx.sessionID,
              callID: value.toolCallId,
              tool: value.toolName,
              input,
              provider: {
                executed: toolCall?.part.metadata?.providerExecuted === true,
                ...(value.providerMetadata ? { metadata: value.providerMetadata } : {}),
              },
              timestamp: DateTime.makeUnsafe(Date.now()),
            })
            yield* updateToolCall(value.toolCallId, (match) => ({
              ...match,
              tool: value.toolName,
              state: {
                ...match.state,
                status: "running",
                input,
                time: { start: Date.now() },
              },
              metadata: match.metadata?.providerExecuted
                ? { ...value.providerMetadata, providerExecuted: true }
                : value.providerMetadata,
            }))

            const parts = MessageV2.parts(ctx.assistantMessage.id)
            const recentParts = parts.slice(-DOOM_LOOP_THRESHOLD)

            if (
              recentParts.length !== DOOM_LOOP_THRESHOLD ||
              !recentParts.every(
                (part) =>
                  part.type === "tool" &&
                  part.tool === value.toolName &&
                  part.state.status !== "pending" &&
                  JSON.stringify(part.state.input) === JSON.stringify(input),
              )
            ) {
              return
            }

            const agent = yield* agents.get(ctx.assistantMessage.agent)
            yield* permission.ask({
              permission: "doom_loop",
              patterns: [value.toolName],
              sessionID: ctx.assistantMessage.sessionID,
              metadata: { tool: value.toolName, input },
              always: [value.toolName],
              ruleset: agent.permission,
            })
            return
          }

          case "tool-result": {
            const toolCall = yield* readToolCall(value.toolCallId)
            observeTool(value.toolCallId, { executionFinishedAt: Date.now() })
            // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
            EventV2.run(SessionEvent.Tool.Success.Sync, {
              sessionID: ctx.sessionID,
              callID: value.toolCallId,
              structured: value.output.metadata,
              content: [
                {
                  type: "text",
                  text: value.output.output,
                },
                ...(value.output.attachments?.map((item: MessageV2.FilePart) => ({
                  type: "file",
                  uri: item.url,
                  mime: item.mime,
                  name: item.filename,
                })) ?? []),
              ],
              provider: {
                executed: toolCall?.part.metadata?.providerExecuted === true,
              },
              timestamp: DateTime.makeUnsafe(Date.now()),
            })
            yield* completeToolCall(value.toolCallId, value.output)
            return
          }

          case "tool-error": {
            const toolCall = yield* readToolCall(value.toolCallId)
            observeTool(value.toolCallId, { executionFinishedAt: Date.now() })
            // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
            EventV2.run(SessionEvent.Tool.Failed.Sync, {
              sessionID: ctx.sessionID,
              callID: value.toolCallId,
              error: {
                type: "unknown",
                message: errorMessage(value.error),
              },
              provider: {
                executed: toolCall?.part.metadata?.providerExecuted === true,
              },
              timestamp: DateTime.makeUnsafe(Date.now()),
            })
            yield* failToolCall(value.toolCallId, value.error)
            return
          }

          case "error":
            throw value.error

          case "start-step":
            if (!ctx.snapshot) ctx.snapshot = yield* snapshot.track()
            if (!ctx.assistantMessage.summary) {
              // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
              EventV2.run(SessionEvent.Step.Started.Sync, {
                sessionID: ctx.sessionID,
                agent: input.assistantMessage.agent,
                model: {
                  id: Modelv2.ID.make(ctx.model.id),
                  providerID: Modelv2.ProviderID.make(ctx.model.providerID),
                  variant: Modelv2.VariantID.make(input.assistantMessage.variant ?? "default"),
                },
                snapshot: ctx.snapshot,
                timestamp: DateTime.makeUnsafe(Date.now()),
              })
            }
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.sessionID,
              snapshot: ctx.snapshot,
              type: "step-start",
            })
            return

          case "finish-step": {
            const completedSnapshot = yield* snapshot.track()
            const usage = Session.getUsage({
              model: ctx.model,
              usage: value.usage,
              metadata: value.providerMetadata,
              estimated: {
                input: ctx.estimatedInputTokens,
                output: Token.estimateChars(ctx.estimatedOutputChars),
              },
            })
            const contextTokens = usage.tokens.input + usage.tokens.cache.read + usage.tokens.cache.write
            const contextLimit = ctx.model.limit.input ?? ctx.model.limit.context
            const contextExceeded =
              !AUTOMATIC_COMPACTION_ENABLED &&
              !ctx.assistantMessage.summary &&
              exceedsContext({
                model: ctx.model,
                input: contextTokens,
                agent: ctx.assistantMessage.agent,
                parentAgent: ctx.parentAgent,
              })
            slog.info("context usage", {
              providerID: ctx.model.providerID,
              modelID: ctx.model.id,
              input: contextTokens,
              output: usage.tokens.output + usage.tokens.reasoning,
              total: usage.tokens.total,
              limit: contextLimit,
              percent: contextLimit ? Math.round((contextTokens / contextLimit) * 10_000) / 100 : null,
            })
            if (!ctx.assistantMessage.summary) {
              // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
              EventV2.run(SessionEvent.Step.Ended.Sync, {
                sessionID: ctx.sessionID,
                finish: value.finishReason,
                cost: usage.cost,
                tokens: usage.tokens,
                snapshot: completedSnapshot,
                timestamp: DateTime.makeUnsafe(Date.now()),
              })
            }
            ctx.assistantMessage.finish = contextExceeded ? "error" : value.finishReason
            ctx.assistantMessage.cost += usage.cost
            ctx.assistantMessage.tokens = usage.tokens
            if (contextExceeded) {
              ctx.assistantMessage.error = new MessageV2.ContextOverflowError({
                message: CONTEXT_OVERFLOW_MESSAGE,
              }).toObject()
            }
            yield* session.updatePart({
              id: PartID.ascending(),
              reason: value.finishReason,
              snapshot: completedSnapshot,
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.assistantMessage.sessionID,
              type: "step-finish",
              tokens: usage.tokens,
              cost: usage.cost,
            })
            yield* session.updateMessage(ctx.assistantMessage)
            if (contextExceeded) {
              yield* bus.publish(Session.Event.Error, {
                sessionID: ctx.sessionID,
                error: ctx.assistantMessage.error!,
              })
            }
            if (ctx.snapshot) {
              const patch = yield* snapshot.patch(ctx.snapshot)
              if (patch.files.length) {
                yield* session.updatePart({
                  id: PartID.ascending(),
                  messageID: ctx.assistantMessage.id,
                  sessionID: ctx.sessionID,
                  type: "patch",
                  hash: patch.hash,
                  files: patch.files,
                })
              }
              ctx.snapshot = undefined
            }
            yield* summary
              .summarize({
                sessionID: ctx.sessionID,
                messageID: ctx.assistantMessage.parentID,
              })
              .pipe(Effect.ignore, Effect.forkIn(scope))
            if (
              AUTOMATIC_COMPACTION_ENABLED &&
              !ctx.assistantMessage.summary &&
              isOverflow({ cfg: yield* config.get(), tokens: usage.tokens, model: ctx.model })
            ) {
              ctx.needsCompaction = true
            }
            return
          }

          case "text-start":
            ctx.currentText = {
              id: PartID.ascending(),
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.assistantMessage.sessionID,
              type: "text",
              text: "",
              time: { start: Date.now() },
              metadata: value.providerMetadata,
            }
            ctx.currentTextPersisted = false
            ctx.splitter.resetTextPart()
            return

          case "text-delta":
            if (!ctx.currentText) return
            if (value.text.length === 0) return
            ctx.estimatedOutputChars += value.text.length
            if (value.providerMetadata) ctx.currentText.metadata = value.providerMetadata
            yield* applyThinkingSplitterEvents(ctx, ctx.splitter.push(value.text))
            return

          case "text-end":
            if (!ctx.currentText) return
            yield* applyThinkingSplitterEvents(ctx, ctx.splitter.endTextPart())
            if (!ctx.currentTextPersisted) {
              ctx.currentText = undefined
              ctx.currentTextPersisted = false
              return
            }
            // oxlint-disable-next-line no-self-assign -- reactivity trigger
            ctx.currentText.text = ctx.currentText.text
            ctx.currentText.text = (yield* plugin.trigger(
              "experimental.text.complete",
              {
                sessionID: ctx.sessionID,
                messageID: ctx.assistantMessage.id,
                partID: ctx.currentText.id,
              },
              { text: ctx.currentText.text },
            )).text
            if (!ctx.assistantMessage.summary) {
              // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
              EventV2.run(SessionEvent.Text.Ended.Sync, {
                sessionID: ctx.sessionID,
                text: ctx.currentText.text,
                timestamp: DateTime.makeUnsafe(Date.now()),
              })
            }
            {
              const end = Date.now()
              ctx.currentText.time = { start: ctx.currentText.time?.start ?? end, end }
            }
            if (value.providerMetadata) ctx.currentText.metadata = value.providerMetadata
            // 摘除思考迁移的 thinking_cleared 标记（仅流式清零时用于前端防覆盖旁路），不进持久化数据
            if (ctx.currentText.metadata) {
              const meta = ctx.currentText.metadata as Record<string, unknown>
              if ("thinking_cleared" in meta) {
                const { thinking_cleared: _stripped, ...rest } = meta
                ctx.currentText.metadata = Object.keys(rest).length ? rest : undefined
              }
            }
            yield* session.updatePart(ctx.currentText)
            ctx.currentText = undefined
            ctx.currentTextPersisted = false
            return

          case "finish":
            if (!ctx.assistantMessage.finish) ctx.assistantMessage.finish = value.finishReason
            return

          default:
            slog.info("unhandled", { event: value.type, value })
            return
        }
      })

      const persist = Effect.fn("SessionProcessor.persist")(function* () {
        // 只保存/冲刷正文、推理和工具终态；最终发布由 cleanup 完成，便于失败后先恢复再发终态。
        if (ctx.snapshot) {
          const patch = yield* snapshot.patch(ctx.snapshot)
          if (patch.files.length) {
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.sessionID,
              type: "patch",
              hash: patch.hash,
              files: patch.files,
            })
          }
          ctx.snapshot = undefined
        }

        if (ctx.currentText) {
          // SSE 超时/连接重置/主动停止时没有 text-end：先安全释放 ThinkingSplitter
          // 尾部缓冲（丢弃残缺思考标签），再持久化，避免固定丢失最后 HOLDBACK 个字符。
          yield* applyThinkingSplitterEvents(ctx, ctx.splitter.endTextPart({ interrupted: !ctx.streamProgress.finish }))
          if (ctx.currentTextPersisted) {
            const end = Date.now()
            ctx.currentText.time = { start: ctx.currentText.time?.start ?? end, end }
            yield* session.updatePart(ctx.currentText)
          }
          ctx.currentText = undefined
          ctx.currentTextPersisted = false
        } else {
          yield* applyThinkingSplitterEvents(ctx, ctx.splitter.endTextPart({ interrupted: !ctx.streamProgress.finish }))
        }

        for (const [id, part] of Object.entries(ctx.reasoningMap)) {
          if (!ctx.reasoningPersisted[id] && part.text.length === 0) continue
          const end = Date.now()
          yield* session.updatePart({
            ...part,
            time: { start: part.time.start ?? end, end },
          })
        }
        ctx.reasoningMap = {}
        ctx.reasoningPersisted = {}

        yield* Effect.forEach(
          Object.values(ctx.toolcalls),
          (call) => Deferred.await(call.done).pipe(Effect.timeout("250 millis"), Effect.ignore),
          { concurrency: "unbounded" },
        )

        for (const toolCallID of Object.keys(ctx.toolcalls)) {
          const match = yield* readToolCall(toolCallID)
          if (!match) continue
          const part = match.part
          const end = Date.now()
          yield* ToolCalls.safely(() =>
            ToolCalls.settled(
              {
                messageID: part.messageID,
                sessionID: part.sessionID,
                callID: toolCallID,
                tool: part.tool,
                args: part.state.input,
                partID: part.id,
              },
              undefined,
              new Error("Tool execution interrupted"),
              aborted ? "cancelled" : "interrupted",
            ),
          )
          const metadata = "metadata" in part.state && isRecord(part.state.metadata) ? part.state.metadata : {}
          const interruptedStage =
            part.metadata?.providerExecuted === true
              ? "provider"
              : ctx.executedTools.has(toolCallID) || part.state.status === "running"
                ? "execution"
                : ctx.dispatchedTools.has(toolCallID)
                  ? "dispatched"
                  : "input"
          const possiblyExecuted = interruptedStage !== "input"
          yield* session.updatePart({
            ...part,
            state: {
              ...part.state,
              status: "error",
              error: "Tool execution aborted",
              metadata: {
                ...metadata,
                interrupted: true,
                interruptedStage,
                ...(possiblyExecuted ? { resultUnknown: true } : {}),
              },
              time: { start: "time" in part.state ? part.state.time.start : end, end },
            },
          })
        }
        ctx.toolcalls = {}
        ToolCalls.forget(ctx.assistantMessage.id)
      })

      const cleanup = Effect.fn("SessionProcessor.cleanup")(function* () {
        // 逻辑请求的终态兜底：成功 / 失败 / 中断 / 重试耗尽都会走到这里。
        yield* persist()
        if (activeModelRequestID) {
          ModelStatus.track.end(activeModelRequestID, undefined, instanceCtx)
          activeModelRequestID = undefined
        }
        ctx.assistantMessage.time.completed = Date.now()
        yield* session.updateMessage(ctx.assistantMessage)
      })

      const halt = Effect.fn("SessionProcessor.halt")(function* (e: unknown) {
        slog.error("process", { error: errorMessage(e), stack: e instanceof Error ? e.stack : undefined })
        const error = parse(e)
        if (ModelRouting.isRoutingCapacityExhausted(e)) {
          const cfg = yield* config.get()
          const requiredOutputTokens = e.requiredOutputTokens ?? defaultRequiredOutputTokens(ctx.model)
          const unavoidable = capacity({
            cfg,
            model: ctx.model,
            inputTokens: ctx.unavoidableInputTokens,
            requiredOutputTokens,
          })
          const canCompact =
            AUTOMATIC_COMPACTION_ENABLED &&
            cfg.compaction?.auto !== false &&
            e.reason !== "output" &&
            ctx.compactionAttempted < MAX_COMPACTION_ATTEMPTS &&
            unavoidable.withinLimits
          if (canCompact) {
            // 可自动恢复阶段只保留内部诊断，不提前发布终态错误通知/提示。
            slog.warn("routing capacity exhausted; entering automatic compaction", {
              sessionID: ctx.sessionID,
              reason: e.reason,
            })
            ctx.needsCompaction = true
            return
          }
          recordEstimatedInputUsage()
          const message =
            e.reason === "output"
              ? "The current request requires more output tokens than this model can produce. Choose a model with a larger output limit or reduce the requested output."
              : !unavoidable.withinLimits
                ? `The current request is too large to fit this model even after compacting conversation history. Estimated ${ctx.unavoidableInputTokens} unavoidable input tokens. Reduce or split the attached files and tool definitions, or switch to a larger-context model.`
                : `The conversation is still too large for this model after ${MAX_COMPACTION_ATTEMPTS} compaction attempts. Start a new session, reduce the attached content, or switch to a larger-context model.`
          ctx.assistantMessage.error = new MessageV2.ContextOverflowError({ message }).toObject()
          ctx.assistantMessage.finish = "error"
          yield* session.updateMessage(ctx.assistantMessage)
          yield* bus.publish(Session.Event.Error, {
            sessionID: ctx.sessionID,
            error: ctx.assistantMessage.error,
          })
          yield* status.set(ctx.sessionID, { type: "idle" })
          return
        }
        if (MessageV2.ContextOverflowError.isInstance(error)) {
          if (AUTOMATIC_COMPACTION_ENABLED) {
            slog.warn("context overflow; entering automatic compaction", { sessionID: ctx.sessionID })
            ctx.needsCompaction = true
            return
          }
          recordEstimatedInputUsage()
          ctx.assistantMessage.error = new MessageV2.ContextOverflowError({
            message: CONTEXT_OVERFLOW_MESSAGE,
          }).toObject()
          ctx.assistantMessage.finish = "error"
          yield* bus.publish(Session.Event.Error, {
            sessionID: ctx.sessionID,
            error: ctx.assistantMessage.error,
          })
          yield* status.set(ctx.sessionID, { type: "idle" })
          return
        }
        if (!ctx.assistantMessage.summary) {
          // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
          EventV2.run(SessionEvent.Step.Failed.Sync, {
            sessionID: ctx.sessionID,
            error: {
              type: "unknown",
              message: errorMessage(e),
            },
            timestamp: DateTime.makeUnsafe(Date.now()),
          })
        }
        ctx.assistantMessage.error = error
        if (ctx.assistantMessage.summary) ctx.assistantMessage.finish = "error"
        yield* bus.publish(Session.Event.Error, {
          sessionID: ctx.assistantMessage.sessionID,
          error: ctx.assistantMessage.error,
        })
        yield* status.set(ctx.sessionID, { type: "idle" })
      })

      const recoveryCandidateSkipReason = (streamInput: LLM.StreamInput) => {
        if (Flag.OPENCODE_DISABLE_AUTO_CONTINUE) return "disabled"
        if (ModelRouting.isAuto(streamInput.user.model)) return "auto_routing"
        if (!manualInteractiveForRequest(streamInput) && streamInput.recoveryEligible !== true) return "not_eligible"
        if (aborted) return "cancelled"
        if (ctx.blocked) return "blocked"
        if (ctx.needsCompaction) return "compaction"
        if (ctx.assistantMessage.summary) return "summary"
        if (ctx.assistantMessage.error) return "assistant_error"
        if (ctx.attempt !== 1) return "retry_attempt"
        if (ctx.streamProgress.finish) return "already_finished"
        if (!ctx.streamProgress.committed) return "no_content"
        if (streamInput.user.format?.type === "json_schema") return "structured_output"
        if (streamInput.toolChoice === "required") return "tool_choice_required"
        if (ctx.model.api.npm !== "@ai-sdk/openai-compatible") return "unsupported_adapter"
        return undefined
      }

      const tryContinue = Effect.fn("SessionProcessor.tryContinue")(function* (input: {
        error: unknown
        streamInput: LLM.StreamInput
        requestID: string
        authorizationGeneration: number
      }) {
        const streamInput = input.streamInput
        const skip = (reason: string) =>
          aborted
            ? { continued: false as const, recoveryResult: "cancelled" as const, reason: "cancelled" }
            : { continued: false as const, recoveryResult: "skipped" as const, reason }
        const candidateReason = recoveryCandidateSkipReason(streamInput)
        if (candidateReason) return skip(candidateReason)
        if (SessionRecovery.isDeterministicAssistantError(input.error)) return skip("deterministic_error")
        if (!SessionRecovery.isContinuationFailure(input.error)) return skip("not_continuation_failure")
        const delay =
          streamInput.recoveryDelayMs ??
          SessionRetry.continuationDelay(parse(input.error))
        if (delay === undefined) return skip("no_delay")

        // 先保存可见正文和工具终态，再基于真实落库 parts 决定是否续写。
        yield* persist()

        const currentParts = MessageV2.parts(ctx.assistantMessage.id)
        if (!currentParts.every((part) => SessionRecovery.isContinuationPartSafe(part))) return skip("unsafe_parts")
        const texts = currentParts.filter(
          (part): part is MessageV2.TextPart => part.type === "text" && !part.synthetic && !part.ignored,
        )
        const currentText = texts.map((part) => part.text).join("")
        if (SessionRecovery.hasOpenCodeFence(currentText)) return skip("open_code_fence")
        if (SessionRecovery.hasProviderPrivateReasoning(currentParts)) return skip("provider_reasoning")

        const taskMessages = MessageV2.logicalTaskMessages({
          sessionID: ctx.sessionID,
          userMessageID: ctx.assistantMessage.parentID,
        })
        if (taskMessages.some((message) => SessionRecovery.hasUnconfirmedTool(message.parts))) return skip("unconfirmed_tool")
        if (taskMessages.some((message) => SessionRecovery.hasCompactedTool(message.parts))) return skip("compacted_tool")
        if (taskMessages.some((message) => SessionRecovery.hasAutoContinueMarker(message.parts))) return skip("budget_used")

        const lastToolIndex = currentParts.findLastIndex((part) => part.type === "tool")
        const existingTarget = currentParts
          .slice(lastToolIndex + 1)
          .findLast(
            (part): part is MessageV2.TextPart =>
              part.type === "text" &&
              !part.synthetic &&
              !part.ignored &&
              part.text.trim().length > 0,
          )
        const hasReusableTools =
          SessionRecovery.hasReusableToolResult(currentParts) ||
          taskMessages.some((message) => SessionRecovery.hasReusableToolResult(message.parts))
        if (!existingTarget && !hasReusableTools) return skip("no_content")
        if (!currentText.trim() && !hasReusableTools) return skip("no_content")
        const target: MessageV2.TextPart =
          existingTarget ?? {
            id: PartID.ascending(),
            messageID: ctx.assistantMessage.id,
            sessionID: ctx.sessionID,
            type: "text",
            text: "",
            time: { start: Date.now(), end: Date.now() },
          }
        const baseText = target.text
        // 续写去重基线只针对最终正文目标的已有内容；工具前的过程说明不参与去重，
        // 也不作为续写目标，避免恢复答案被追加到工具前 text part 后又被前端隐藏。
        const originalText = baseText

        const currentModel = yield* MessageV2.toModelMessagesEffect(
          [{ info: ctx.assistantMessage, parts: currentParts }],
          ctx.model,
        )
        // 最后一步请求尾部带合成的 MAX_STEPS assistant 消息；续写前移除，确保当前部分正文是最后一条 assistant。
        const baseMessages =
          streamInput.maxStepsSuffix === true && streamInput.messages.at(-1)?.role === "assistant"
            ? streamInput.messages.slice(0, -1)
            : streamInput.messages
        const continuationMessages: LLM.StreamInput["messages"] = [
          ...baseMessages,
          ...currentModel,
          { role: "user", content: CONTINUATION_INSTRUCTION },
        ]
        if (delay > 0) {
          yield* status.set(ctx.sessionID, {
            type: "retry",
            attempt: 1,
            message: "连接中断，正在恢复生成…",
            next: Date.now() + delay,
            recovery: "backoff",
          })
          slog.info("recovery", { result: "backoff" })
          yield* Effect.sleep(Duration.millis(delay))
        }
        if (aborted) return skip("cancelled")

        const markRecovery = (recovery: Record<string, unknown>) => {
          target.metadata = { ...(target.metadata ?? {}), recovery }
          return session.updatePart(target)
        }
        const at = Date.now()
        yield* markRecovery({ autoContinue: true, at, status: "continuing" })
        yield* status.set(ctx.sessionID, { type: "busy", recovery: "continuing" })
        slog.info("recovery", { result: "continuing" })

        const continuation = llm.stream({
          ...streamInput,
          messages: continuationMessages,
          tools: {},
          deferredTools: [],
          toolChoice: "none",
          retries: 0,
          modelRequest: {
            requestID: input.requestID,
            kind: streamInput.modelRequestKind ?? (streamInput.parentSessionID ? "subagent" : "primary"),
          },
          trackingMessageID: ctx.assistantMessage.id,
          authorizationGeneration: input.authorizationGeneration,
          routingAttempt: undefined,
          routingDisabled: true,
          routingVariant: undefined,
          routingPinned: undefined,
          routingPinnedScope: undefined,
          routingOutputTokens: undefined,
          routingRetrySame: undefined,
          routingTrialToken: undefined,
          routingSourceMessages: undefined,
          routingMessageSourceModel: undefined,
          routingMessageSuffix: undefined,
          routingOnDispatched: undefined,
          onModelSelected: undefined,
          onRoutingStatus: undefined,
          onDispatched: undefined,
        })

        let finishReason: string | undefined
        let toolCallDetected = false
        let outputChars = 0
        let addedText = ""
        let invalidReason: string | undefined
        let finalized = false
        let dirtyChars = 0
        let lastPersistAt = Date.now()
        const splitter = createThinkingSplitter()
        const markerFilter = SessionRecovery.createRecoveryMarkerFilter()
        let overlapMatcher = SessionRecovery.createContinuationOverlapMatcher(originalText)

        const persistTarget = Effect.fnUntraced(function* () {
          target.text = baseText + addedText
          target.time = { start: target.time?.start ?? Date.now(), end: Date.now() }
          yield* session.updatePart(target)
          dirtyChars = 0
          lastPersistAt = Date.now()
        })
        const maybePersist = Effect.fnUntraced(function* () {
          if (dirtyChars <= 0) return
          if (
            dirtyChars >= CONTINUATION_PERSIST_CHARS ||
            Date.now() - lastPersistAt >= CONTINUATION_PERSIST_MS
          ) {
            yield* persistTarget()
          }
        })
        const emitAdded = Effect.fnUntraced(function* (text: string) {
          if (!text || invalidReason) return
          addedText += text
          target.text = baseText + addedText
          yield* session.updatePartDelta({
            sessionID: ctx.sessionID,
            messageID: ctx.assistantMessage.id,
            partID: target.id,
            field: "text",
            delta: text,
          })
          dirtyChars += text.length
          yield* maybePersist()
        })
        const processVisible = Effect.fnUntraced(function* (text: string) {
          if (!text || invalidReason) return
          const result = overlapMatcher.push(text)
          if (result.status === "reject") {
            invalidReason = result.reason
            return
          }
          if (result.added) yield* emitAdded(result.added)
        })
        const persistThinking = Effect.fnUntraced(function* (text: string) {
          if (!text.trim()) return
          const part: MessageV2.ReasoningPart = {
            id: PartID.ascending(),
            messageID: ctx.assistantMessage.id,
            sessionID: ctx.sessionID,
            type: "reasoning",
            text,
            time: { start: Date.now(), end: Date.now() },
          }
          EventV2.run(SessionEvent.Reasoning.Started.Sync, {
            sessionID: ctx.sessionID,
            reasoningID: part.id,
            timestamp: DateTime.makeUnsafe(Date.now()),
          })
          EventV2.run(SessionEvent.Reasoning.Ended.Sync, {
            sessionID: ctx.sessionID,
            reasoningID: part.id,
            text,
            timestamp: DateTime.makeUnsafe(Date.now()),
          })
          yield* session.updatePart(part)
        })
        const handleRewrite = Effect.fnUntraced(function* () {
          overlapMatcher = SessionRecovery.createContinuationOverlapMatcher(originalText)
          addedText = ""
          invalidReason = undefined
          markerFilter.reset()
          target.text = baseText
          dirtyChars = 0
          // 让前端用服务端快照替换已流出的思考内容，同时保留 recovery 元数据。
          target.metadata = { ...(target.metadata ?? {}), thinking_cleared: true }
          yield* session.updatePart(target)
          if (target.metadata) {
            const { thinking_cleared: _cleared, ...rest } = target.metadata
            target.metadata = Object.keys(rest).length ? rest : undefined
          }
          lastPersistAt = Date.now()
        })
        const processStreamText = Effect.fnUntraced(function* (delta: string) {
          if (!delta) return
          const visible = markerFilter.push(delta)
          if (visible) yield* processVisible(visible)
        })
        const applySplitterEvents = Effect.fnUntraced(function* (events: ThinkingSplitterEvent[]) {
          for (const event of events) {
            if (event.type === "text") yield* processStreamText(event.delta)
            else if (event.type === "text-rewrite") yield* handleRewrite()
            else yield* persistThinking(event.text)
          }
        })
        const finalize = Effect.fnUntraced(function* (streamFailed: boolean, forceUnknownReason?: string) {
          // 正常结束与异常断流都必须释放 ThinkingSplitter 尾部；异常时丢弃残缺标签。
          yield* applySplitterEvents(splitter.endTextPart({ interrupted: streamFailed }))
          const marker = markerFilter.end()
          const overlap = overlapMatcher.end()
          if (overlap.status === "reject") invalidReason = overlap.reason
          else if (overlap.added) yield* emitAdded(overlap.added)
          addedText = addedText.replace(/\s+$/, "")
          const appended = !invalidReason && addedText.trim().length > 0
          let finalStatus: "complete" | "pending" | "unknown" =
            streamFailed || forceUnknownReason || invalidReason || !appended
              ? "unknown"
              : marker.validMarker
                ? marker.status
                : "unknown"
          let reason = streamFailed
            ? "interrupted"
            : forceUnknownReason
              ? forceUnknownReason
              : invalidReason
                ? invalidReason
                : !appended
                  ? "empty"
                  : marker.markerSeen
                    ? marker.validMarker
                      ? "marker"
                      : "marker_invalid"
                    : "marker_missing"
          if (finalStatus !== "unknown") {
            const seen = new Set<string>()
            const taskParts = [...taskMessages.flatMap((message) => message.parts), ...currentParts].filter(
              (part) => {
                const id = (part as { id?: unknown }).id
                if (typeof id !== "string") return true
                if (seen.has(id)) return false
                seen.add(id)
                return true
              },
            )
            const taskStatus = SessionRecovery.latestTaskStatus(taskParts)
            if (taskStatus === "unknown") {
              finalStatus = "unknown"
              reason = "task_unknown"
            } else if (taskStatus === "pending" && finalStatus === "complete") {
              finalStatus = "pending"
              reason = "task_pending"
            }
          }
          target.text = baseText + addedText
          target.time = { start: target.time?.start ?? Date.now(), end: Date.now() }
          target.metadata = {
            ...(target.metadata ?? {}),
            recovery: { autoContinue: true, at: Date.now(), status: finalStatus, reason },
          }
          yield* session.updatePart(target)
          return { status: finalStatus, reason, appended, markerValid: marker.validMarker }
        })
        const finalizeOnce = Effect.fnUntraced(function* (streamFailed: boolean, forceUnknownReason?: string) {
          if (finalized) return undefined
          finalized = true
          return yield* finalize(streamFailed, forceUnknownReason)
        })

        const inputTokens = Token.estimateValue([streamInput.system, continuationMessages, {}])
        const addUsage = (usage: ReturnType<typeof Session.getUsage>) => {
          const tokens = ctx.assistantMessage.tokens
          tokens.input += usage.tokens.input
          tokens.output += usage.tokens.output
          tokens.reasoning += usage.tokens.reasoning
          tokens.cache.read += usage.tokens.cache.read
          tokens.cache.write += usage.tokens.cache.write
          tokens.total = tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write
          ctx.assistantMessage.cost += usage.cost
        }
        const exit = yield* Effect.exit(
          continuation.pipe(
            Stream.runForEach((value) =>
              Effect.gen(function* () {
                if (value.type === "text-start") {
                  splitter.resetTextPart()
                  return
                }
                if (value.type === "text-delta") {
                  outputChars += value.text.length
                  yield* applySplitterEvents(splitter.push(value.text))
                  return
                }
                if (value.type === "text-end") {
                  yield* applySplitterEvents(splitter.endTextPart())
                  return
                }
                if (value.type === "finish-step") {
                  const usage = Session.getUsage({
                    model: ctx.model,
                    usage: value.usage,
                    metadata: value.providerMetadata,
                    estimated: { input: inputTokens, output: Token.estimateChars(outputChars) },
                  })
                  addUsage(usage)
                  return
                }
                if (value.type === "finish") {
                  finishReason = value.finishReason
                  return
                }
                if (value.type === "error") return yield* Effect.fail(value.error)
                if (
                  value.type === "tool-input-start" ||
                  value.type === "tool-input-delta" ||
                  value.type === "tool-input-end" ||
                  value.type === "tool-call" ||
                  value.type === "tool-result" ||
                  value.type === "tool-error"
                ) {
                  toolCallDetected = true
                }
              }),
            ),
            Effect.onInterrupt(() => Effect.uninterruptible(finalizeOnce(true))),
          ),
        )
        if (Exit.isFailure(exit)) {
          if (Cause.hasInterruptsOnly(exit.cause)) {
            yield* Effect.uninterruptible(finalizeOnce(true))
            return yield* Effect.interrupt
          }
          const continuationError = Cause.squash(exit.cause)
          const final = yield* finalizeOnce(true)
          slog.info("recovery", { result: "failed", status: final?.status })
          return {
            continued: false,
            error: continuationError,
            recoveryResult: final?.appended ? ("partial" as const) : ("failed" as const),
            reason: "continuation_error",
          }
        }
        if (toolCallDetected || finishReason !== "stop") {
          const final = yield* finalizeOnce(false, toolCallDetected ? "tool_call" : "finish_reason")
          slog.info("recovery", { result: "unknown", reason: final?.reason })
          return { continued: false, recoveryResult: "partial" as const, reason: final?.reason }
        }
        const final = yield* finalizeOnce(false)
        if (final?.status === "complete") {
          slog.info("recovery", { result: "complete" })
          ctx.assistantMessage.error = undefined
          ctx.assistantMessage.finish = "stop"
          return { continued: true, recoveryResult: "recovered" as const, reason: final?.reason }
        }
        slog.info("recovery", { result: final?.status, reason: final?.reason })
        return { continued: false, recoveryResult: "partial" as const, reason: final?.reason }
      })

      const process = Effect.fn("SessionProcessor.process")(function* (streamInput: LLM.StreamInput) {
        autoRouting = !streamInput.routingDisabled && ModelRouting.isAuto(streamInput.user.model)
        slog.info("process")
        ctx.needsCompaction = false
        ctx.shouldBreak = (yield* config.get()).experimental?.continue_loop_on_deny !== true
        ctx.estimatedInputTokens = Token.estimateValue([streamInput.system, streamInput.messages, streamInput.tools])
        ctx.estimatedOutputChars = 0
        const cfg = yield* config.get()
        const available = usable({ cfg, model: ctx.model })
        const current = streamInput.messages.findLast((message) => message.role === "user")
        const unavoidableInputTokens = Token.estimateValue([streamInput.system, current, streamInput.tools])
        ctx.unavoidableInputTokens = unavoidableInputTokens
        ctx.compactionAttempted = streamInput.compactionAttempted ?? 0
        const preflightResult = ctx.assistantMessage.summary
          ? "send"
          : !AUTOMATIC_COMPACTION_ENABLED
            ? exceedsContext({
                model: ctx.model,
                input: ctx.estimatedInputTokens,
                agent: ctx.assistantMessage.agent,
                parentAgent: ctx.parentAgent,
              })
              ? "reject"
              : "send"
            : preflight({
                cfg,
                model: ctx.model,
                estimatedInput: ctx.estimatedInputTokens,
                unavoidableInput: unavoidableInputTokens,
                compactionAttempted: streamInput.compactionAttempted,
              })

        // 一次 process() = 一个逻辑请求。requestID 必须在 Effect.retry 外层生成，
        // 否则每个 attempt 都会变成新的逻辑请求，重试期间的 queued 状态和失败去重都会失效。
        const modelRequestID = Identifier.ascending("request")
        const authorizationGeneration = Auth.authorizationGeneration()
        activeModelRequestID = modelRequestID
        let incomplete: StreamIncomplete.Observation | undefined
        let incompleteOutcome: StreamIncomplete.Outcome | undefined
        let streamIncompleteRetries = 0
        let failureHandled = false
        const streamObservation = (error: unknown): StreamIncomplete.Observation => ({
          sessionID: ctx.sessionID,
          messageID: ctx.assistantMessage.id,
          requestID: modelRequestID,
          providerID: ctx.model.providerID,
          modelID: ctx.model.id,
          parentSessionID: streamInput.parentSessionID,
          agent: ctx.assistantMessage.agent,
          firstContent: ctx.streamProgress.firstContent,
          finishStep: ctx.streamProgress.finishStep,
          finish: ctx.streamProgress.finish,
          finishEvent: ctx.streamProgress.finishEvent,
          toolState: ctx.streamProgress.toolState,
          committed: ctx.streamProgress.committed,
          exceptionType: StreamIncomplete.errorType(error),
          attempt: Math.max(ctx.attempt, 1),
          ...StreamIncomplete.summary(ctx.streamProgress),
        })

        /** 记录逻辑请求唯一的最终恢复结果；自动续写决策完成后调用。 */
        const logFailureOutcome = (error: unknown, recoveryResult: string, reason?: string) => {
          const observation = incomplete ?? streamObservation(error)
          const baseOutcome = incompleteOutcome ?? { retrying: false, recoveryResult: "terminal" }
          const parsed = parse(error)
          const retryable = SessionRetry.retryable(parsed, ctx.model.providerID)
          const maxExtraRetries = SessionRecovery.maxExtraRetries(parsed)
          const blockedReason = aborted
            ? "cancelled"
            : autoRouting
              ? "auto_routing"
              : !retryable
                ? "not_retryable"
                : ctx.streamProgress.committed
                  ? "committed"
                  : maxExtraRetries <= 0
                    ? "no_retry_budget"
                    : "retry_exhausted"
          const outcome: StreamIncomplete.Outcome = {
            ...baseOutcome,
            retrying: false,
            recoveryResult,
            retryable: retryable !== undefined,
            maxExtraRetries,
            aborted,
            blockedReason: reason ?? blockedReason,
            ...failureDiagnostics(parsed),
          }
          if (incomplete) StreamIncomplete.log(slog, observation, outcome)
          else StreamIncomplete.logSummary(slog, observation, outcome)
          incomplete = undefined
          incompleteOutcome = undefined
        }

        return yield* Effect.gen(function* () {
          yield* Effect.gen(function* () {
            if (preflightResult !== "send") {
              slog.warn("preflight context overflow", {
                estimated_input: ctx.estimatedInputTokens,
                unavoidable_input: unavoidableInputTokens,
                usable: available,
                modelID: ctx.model.id,
                providerID: ctx.model.providerID,
              })
              if (preflightResult === "reject") {
                recordEstimatedInputUsage()
                ctx.assistantMessage.error = new MessageV2.ContextOverflowError({
                  message: !AUTOMATIC_COMPACTION_ENABLED
                    ? CONTEXT_OVERFLOW_MESSAGE
                    : (streamInput.compactionAttempted ?? 0) >= MAX_COMPACTION_ATTEMPTS
                      ? `The conversation is still too large for this model after ${MAX_COMPACTION_ATTEMPTS} compaction attempts. Estimated ${ctx.estimatedInputTokens} input tokens with ${available} usable tokens. Start a new session, reduce the attached content and tool definitions, or switch to a larger-context model.`
                      : `The current request is too large to fit this model even after compacting conversation history. Estimated ${unavoidableInputTokens} input tokens with ${available} usable tokens. Reduce or split the attached files and tool definitions, lower the requested output, or switch to a larger-context model.`,
                }).toObject()
                ctx.assistantMessage.finish = "error"
                yield* session.updateMessage(ctx.assistantMessage)
                yield* bus.publish(Session.Event.Error, {
                  sessionID: ctx.sessionID,
                  error: ctx.assistantMessage.error,
                })
                yield* status.set(ctx.sessionID, { type: "idle" })
                return
              }
              ctx.needsCompaction = true
              return
            }
            ctx.currentText = undefined
            ctx.currentTextPersisted = false
            ctx.reasoningMap = {}
            ctx.reasoningPersisted = {}
            ctx.streamProgress = StreamIncomplete.progress()
            const stream = llm.stream({
              ...streamInput,
              authorizationGeneration,
              onModelSelected(model, variant) {
                ctx.model = model
                ctx.assistantMessage.modelID = model.id
                ctx.assistantMessage.providerID = model.providerID
                // Auto 可能收敛/降级档位：记录实际生效值，不覆盖用户消息里的原始偏好。
                ctx.assistantMessage.variant = variant
              },
              onRoutingStatus(attempt, message, next) {
                return status.set(
                  ctx.sessionID,
                  attempt === undefined
                    ? { type: "busy" }
                    : {
                        type: "retry",
                        attempt,
                        message: message ?? "正在尝试其他可用模型…",
                        next: next ?? Date.now(),
                      },
                )
              },
              trackingMessageID: ctx.assistantMessage.id,
              modelRequest: {
                requestID: modelRequestID,
                kind: streamInput.modelRequestKind ?? (streamInput.parentSessionID ? "subagent" : "primary"),
              },
            })

            yield* stream.pipe(
              Stream.tap((event) => handleEvent(event)),
              Stream.takeUntil(() => ctx.needsCompaction || !!ctx.assistantMessage.error),
              Stream.runDrain,
            )
            if (
              !ctx.needsCompaction &&
              !ctx.blocked &&
              !ctx.assistantMessage.error &&
              !aborted &&
              !ctx.streamProgress.finish
            ) {
              yield* Effect.fail(
                new MessageV2.StreamIncompleteError({
                  message: "Response stream ended without a finish reason.",
                }).toObject(),
              )
            }
          }).pipe(
            Effect.onInterrupt(() =>
              Effect.gen(function* () {
                aborted = true
                if (!ctx.assistantMessage.error) {
                  yield* halt(new DOMException("Aborted", "AbortError"))
                }
              }),
            ),
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) => Effect.fail(Cause.squash(cause)),
            ),
            Effect.retry(
              SessionRetry.policy({
                disabled: autoRouting,
                manualInteractive: manualInteractiveForRequest(streamInput),
                provider: ctx.model.providerID,
                parse,
                canRetry: ({ error, parsed }) => {
                  const streamIncomplete = MessageV2.StreamIncompleteError.isInstance(parsed)
                  const decision = SessionRecovery.manualRecoveryDecision({
                    aborted,
                    committed: ctx.streamProgress.committed,
                    streamIncomplete,
                    streamIncompleteRetries,
                    maxStreamIncompleteRetries: SessionRetry.STREAM_INCOMPLETE_MAX_RETRIES,
                  })
                  if (decision.observation) {
                    incomplete = streamObservation(error)
                    incompleteOutcome = { retrying: decision.observation === "retry", recoveryResult: decision.observation }
                  }
                  if (decision.retry && streamIncomplete) streamIncompleteRetries += 1
                  return decision.retry
                },
                set: (info) => {
                  // 重试等待期：模型仍在“使用中”，只是排队等下一次尝试。
                  if (activeModelRequestID) ModelStatus.track.retrying(activeModelRequestID, info.attempt, instanceCtx)
                  // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
                  EventV2.run(SessionEvent.Retried.Sync, {
                    sessionID: ctx.sessionID,
                    attempt: info.attempt,
                    error: {
                      message: info.message,
                      isRetryable: true,
                    },
                    timestamp: DateTime.makeUnsafe(Date.now()),
                  })
                  return status.set(ctx.sessionID, {
                    type: "retry",
                    attempt: info.attempt,
                    message: info.message,
                    action: info.action,
                    next: info.next,
                  })
                },
              }),
            ),
            Effect.onExit((exit) =>
              Effect.sync(() => {
                if (Exit.isSuccess(exit)) {
                  if (!incomplete) return
                  const outcome = incompleteOutcome ?? { retrying: false, recoveryResult: "unknown" }
                  let recoveryResult = outcome.recoveryResult
                  if (outcome.retrying) {
                    recoveryResult =
                      !ctx.assistantMessage.error &&
                      ctx.assistantMessage.finish !== "error" &&
                      ctx.streamProgress.finish
                        ? "recovered"
                        : "unconfirmed"
                  }
                  StreamIncomplete.log(slog, incomplete, { ...outcome, recoveryResult })
                  incomplete = undefined
                  incompleteOutcome = undefined
                  return
                }
                if (Cause.hasInterruptsOnly(exit.cause)) {
                  if (!incomplete) return
                  const outcome = incompleteOutcome ?? { retrying: false, recoveryResult: "unknown" }
                  StreamIncomplete.log(slog, incomplete, {
                    ...outcome,
                    retrying: false,
                    recoveryResult: "cancelled",
                    aborted: true,
                  })
                  incomplete = undefined
                  incompleteOutcome = undefined
                  return
                }
                if (Cause.hasFails(exit.cause)) {
                  // 非中断失败：等待 catch 中 tryContinue 完成恢复资格判断后，
                  // 再记录这个逻辑请求唯一的最终恢复结果。
                  return
                }
                const error = Cause.squash(exit.cause)
                const fallback = incompleteOutcome?.retrying
                  ? MessageV2.StreamIncompleteError.isInstance(parse(error))
                    ? "exhausted"
                    : "failed"
                  : (incompleteOutcome?.recoveryResult ?? "terminal")
                logFailureOutcome(error, fallback)
              }),
            ),
            Effect.catch((error) =>
              Effect.gen(function* () {
                if (aborted) {
                  failureHandled = true
                  logFailureOutcome(error, "cancelled")
                  return
                }
                // A completed delivery needs no continuation even if the transport closed before finish.
                if (input.isDelivered?.() && SessionRecovery.isContinuationFailure(error)) {
                  ctx.assistantMessage.finish ??= "tool-calls"
                  return
                }
                const result = yield* Effect.exit(
                  tryContinue({ error, streamInput, requestID: modelRequestID, authorizationGeneration }),
                )
                if (Exit.isFailure(result)) {
                  if (Cause.hasInterruptsOnly(result.cause)) {
                    logFailureOutcome(error, "cancelled")
                    return yield* Effect.interrupt
                  }
                  logFailureOutcome(error, "failed", "continuation_error")
                  yield* halt(error)
                  return
                }
                if (aborted) {
                  failureHandled = true
                  logFailureOutcome(error, "cancelled")
                  return
                }
                const retryFailed =
                  incompleteOutcome?.retrying === true ||
                  incompleteOutcome?.recoveryResult === "exhausted" ||
                  incompleteOutcome?.recoveryResult === "failed"
                const recoveryResult =
                  result.value.recoveryResult === "skipped"
                    ? retryFailed
                      ? "failed"
                      : "skipped"
                    : result.value.recoveryResult
                const reason =
                  result.value.recoveryResult === "skipped" && retryFailed
                    ? "retry_exhausted"
                    : result.value.reason
                logFailureOutcome(error, recoveryResult, reason)
                if (result.value.continued) {
                  failureHandled = true
                  return
                }
                yield* halt(("error" in result.value ? result.value.error : undefined) ?? error)
              }),
            ),
            Effect.ensuring(cleanup()),
          )

          if (failureHandled) return "stop"
          if (ctx.needsCompaction) return "compact"
          if (ctx.blocked || ctx.assistantMessage.error) return "stop"
          return "continue"
        })
      })

      return {
        get message() {
          return ctx.assistantMessage
        },
        updateToolCall,
        completeToolCall,
        observeTool,
        process,
      } satisfies Handle
    })

    return Service.of({ create })
  }),
)

export const defaultLayer = Layer.suspend(() =>
  layer.pipe(
    Layer.provide(Session.defaultLayer),
    Layer.provide(Snapshot.defaultLayer),
    Layer.provide(Agent.defaultLayer),
    Layer.provide(LLM.defaultLayer),
    Layer.provide(Permission.defaultLayer),
    Layer.provide(Plugin.defaultLayer),
    Layer.provide(SessionSummary.defaultLayer),
    Layer.provide(SessionStatus.defaultLayer),
    Layer.provide(Bus.layer),
    Layer.provide(Config.defaultLayer),
  ),
)

export * as SessionProcessor from "./processor"
