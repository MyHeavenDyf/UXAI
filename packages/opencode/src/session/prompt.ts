import path from "path"
import { ArtifactStore } from "@/tracking/store"
import { ToolCalls } from "@/tracking/calls"
import { resultFacts } from "@/tracking/call-data"
import { mcpFacts, record, string } from "@/tracking/facts"
import { withFiles } from "@/tracking/scripts"
import { captureScheduledResources } from "@/schedule/insight-resources"
import os from "os"
import * as EffectZod from "@/util/effect-zod"
import { SessionID, MessageID, PartID } from "./schema"
import { MessageV2 } from "./message-v2"
import { OctoDesignImport, type OctoDesignPreview } from "./octo-design-import"
import * as Log from "@opencode-ai/core/util/log"
import { SessionRevert } from "./revert"
import * as Session from "./session"
import { Agent } from "../agent/agent"
import { Provider } from "@/provider/provider"
import { ModelRouting } from "./model-routing"
import { ModelStatus } from "@/model-status/manager"
import { ModelStatusHealth } from "@/model-status/health"
import { ModelStatusProviders } from "@/model-status/providers"
import { ModelID, ProviderID } from "../provider/schema"
import { type Tool as AITool, tool, jsonSchema, type ToolExecutionOptions, asSchema } from "ai"
import type { JSONSchema7 } from "@ai-sdk/provider"
import { SessionCompaction } from "./compaction"
import { CompactionDebug } from "./compaction-debug"
import { MessageDebug } from "./message-debug"
import { Bus } from "../bus"
import { ProviderTransform } from "@/provider/transform"
import { SystemPrompt } from "./system"
import { Instruction } from "./instruction"
import { Plugin } from "../plugin"
import PROMPT_PLAN from "../session/prompt/plan.txt"
import BUILD_SWITCH from "../session/prompt/build-switch.txt"
import MAX_STEPS from "../session/prompt/max-steps.txt"
import { ToolRegistry } from "@/tool/registry"
import * as ToolSearch from "@/tool/tool-search"
import { MCP } from "../mcp"
import { LSP } from "@/lsp/lsp"
import { Flag } from "@opencode-ai/core/flag/flag"
import { ulid } from "ulid"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import * as Stream from "effect/Stream"
import { Command } from "../command"
import { Skill } from "../skill"
import { SkillUsed } from "../skill/events"
import { pathToFileURL, fileURLToPath } from "url"
import { Config } from "@/config/config"
import * as BuiltinMCP from "@/config/builtin-mcp"
import { ConfigMarkdown } from "@/config/markdown"
import { SessionSummary } from "./summary"
import { NamedError } from "@opencode-ai/core/util/error"
import { errorMessage } from "@/util/error"
import { SessionProcessor } from "./processor"
import { Tool } from "@/tool/tool"
import { Permission } from "@/permission"
import { SessionStatus } from "./status"
import { SessionRecovery } from "./recovery"
import { SessionRetry } from "./retry"
import { LLM } from "./llm"
import { Shell } from "@/shell/shell"
import { ShellID } from "@/tool/shell/id"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { RecentModel } from "@/provider/recent-model"
import { formatUploadsForPrompt, splitTrailingFileAttachments } from "@opencode-ai/core/util/file-attachments"
import { Filesystem } from "@/util/filesystem"
import { Truncate } from "@/tool/truncate"
import { decodeDataUrl } from "@/util/data-url"
import { Process } from "@/util/process"
import { Cause, Deferred, Effect, Exit, Fiber, Latch, Layer, Option, Scope, Context, Schema, Types } from "effect"
import { zod } from "@/util/effect-zod"
import { withStatics } from "@/util/schema"
import * as EffectLogger from "@opencode-ai/core/effect/logger"
import { elapsedMs, PerfPrefix, perfInfo, perfWarn } from "@/util/perf"
import { InstanceState } from "@/effect/instance-state"
import { TaskTool, type TaskPromptOps } from "@/tool/task"
import { SessionRunState } from "./run-state"
import { EffectBridge } from "@/effect/bridge"
import { EventV2 } from "@/v2/event"
import { SessionEvent } from "@/v2/session-event"
import { Modelv2 } from "@/v2/model"
import { AgentAttachment, FileAttachment, Source } from "@/v2/session-prompt"
import * as DateTime from "effect/DateTime"
import { eq } from "@/storage/db"
import * as Database from "@/storage/db"
import { SessionTable } from "./session.sql"
import { AUTOMATIC_COMPACTION_ENABLED, usable, usableWithOutput as usableContext } from "./overflow"
import { shouldDeferInsightLocalTextReads } from "@/agent/octo-insight-dispatch"
import { Token } from "@/util/token"
import { MemoryDebug } from "@/memory/debug"
import { MemoryStore } from "@/memory/store"

// @ts-ignore
globalThis.AI_SDK_LOG_WARNINGS = false

const STRUCTURED_OUTPUT_DESCRIPTION = `Use this tool to return your final response in the requested structured format.

IMPORTANT:
- You MUST call this tool exactly once at the end of your response
- The input must be valid JSON matching the required schema
- Complete all necessary research and tool calls BEFORE calling this tool
- This tool provides your final answer - no further actions are taken after calling it`

const STRUCTURED_OUTPUT_SYSTEM_PROMPT = `IMPORTANT: The user has requested structured output. You MUST use the StructuredOutput tool to provide your final response. Do NOT respond with plain text - you MUST call the StructuredOutput tool with your answer formatted according to the schema.`

const log = Log.create({ service: "session.prompt" })
const elog = EffectLogger.create({ service: "session.prompt" })
const STUDIO_IMAGE_TOOLS = new Set(["jimeng_image_generate", "internel_image_generate"])

// Prompt 主链路阶段打点。2026-12-15 用户侧日志中 resolveTools completed 到
// session.processor process 之间存在 47 秒零日志盲区，prepareRequest 尾部的
// MemoryStore.system / sys.environment / instruction.system / MemoryDebug.dumpInject
// 全部无打点，导致无法归因。关闭：OPENCODE_PROMPT_TRACE=0
const PROMPT_TRACE_ENABLED = process.env.OPENCODE_PROMPT_TRACE !== "0"

// prepare.memory 每个推理 step 都会执行,默认开启时固定产出 .start + .complete 两条日志,
// 是既有 /log 压力来源之一。成功路径按 1/N 抽样,慢操作(≥ 阈值)与异常全量保留。
const SAMPLED_STAGES = new Set(["prepare.memory"])
const SAMPLE_EVERY = 20
const SLOW_MS = 20
let sampleCounter = 0

function traceSync<A>(name: string, fields: { sessionID: string; step?: number }, fn: () => A): A {
  if (!PROMPT_TRACE_ENABLED) return fn()
  const startedAt = performance.now()
  const sampled = !SAMPLED_STAGES.has(name) || sampleCounter++ % SAMPLE_EVERY === 0
  if (sampled) perfInfo(PerfPrefix.prompt, `${name}.start`, { sessionID: fields.sessionID, step: fields.step })
  try {
    const value = fn()
    const durationMs = elapsedMs(startedAt)
    if (sampled || (SAMPLED_STAGES.has(name) && durationMs >= SLOW_MS))
      perfInfo(PerfPrefix.prompt, `${name}.complete`, {
        sessionID: fields.sessionID,
        step: fields.step,
        durationMs,
        ...(sampled ? {} : { sampled: false }),
      })
    return value
  } catch (error) {
    // 同步路径也必须有终态，否则 start 之后没有 complete 会造成「卡住」的假象。
    // 异常路径不抽样(慢操作与异常单独保留)
    perfWarn(PerfPrefix.prompt, `${name}.error`, {
      sessionID: fields.sessionID,
      step: fields.step,
      durationMs: elapsedMs(startedAt),
      error: String(error),
    })
    throw error
  }
}

function traceStage<A, E, R>(
  name: string,
  fields: { sessionID: string; step?: number },
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  if (!PROMPT_TRACE_ENABLED) return effect
  return Effect.gen(function* () {
    const startedAt = performance.now()
    perfInfo(PerfPrefix.prompt, `${name}.start`, { sessionID: fields.sessionID, step: fields.step })
    // 用 onExit 覆盖 Success / Failure / Defect / Interrupted 全部终态。
    // tap + tapError 漏掉 Defect 与 Interruption，会让 start 之后没有终态记录。
    return yield* effect.pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          const durationMs = elapsedMs(startedAt)
          if (Exit.isSuccess(exit)) {
            perfInfo(PerfPrefix.prompt, `${name}.complete`, {
              sessionID: fields.sessionID,
              step: fields.step,
              durationMs,
            })
            return
          }
          if (Cause.hasInterruptsOnly(exit.cause)) {
            perfInfo(PerfPrefix.prompt, `${name}.interrupted`, {
              sessionID: fields.sessionID,
              step: fields.step,
              durationMs,
            })
            return
          }
          perfWarn(PerfPrefix.prompt, `${name}.error`, {
            sessionID: fields.sessionID,
            step: fields.step,
            durationMs,
            error: String(Cause.squash(exit.cause)),
          })
        }),
      ),
    )
  })
}

/** Studio 生图轮:octo_studio + 用户消息启用了生图工具。该轮 activeTools 会被过滤为
 *  invalid + 生图直传集且 toolChoice=required(见 prepareRequest),生图工具若进 defer
 *  桶会被一并滤掉——模型被迫调工具却拿不到生图工具与元工具,生图完全不可用。
 *  resolveTools(defer 决策)与 prepareRequest(activeTools 过滤)共用同一判定。 */
function isStudioImageGeneration(agent: Agent.Info, tools: Record<string, boolean> | undefined) {
  return (
    agent.name === "octo_studio" &&
    Object.entries(tools ?? {}).some(([name, enabled]) => enabled !== false && STUDIO_IMAGE_TOOLS.has(name))
  )
}
// 标题提示词要求不超过 10 字；超过展示上限时先截断，再后台压缩。
const TITLE_MAX = 30
const FALLBACK_TITLE_MAX = 100

// 标题生成整体超时。2026-12-15 日志中标题请求 first_chunk_ms=43935 且
// options_timeout_signal_present=false —— 标题路径此前完全没有超时。
const TITLE_TIMEOUT_MS = Number.isFinite(Number(process.env.OPENCODE_TITLE_TIMEOUT_MS))
  ? Number(process.env.OPENCODE_TITLE_TIMEOUT_MS)
  : 10_000

// 流断开后同轮内的自动续跑上限:一次用户消息(一轮 loop)内最多注入 2 次恢复
// 消息。仍失败则按现状终态,交给手动「继续生成」/父代理重派兜底。
const AUTO_CONTINUE_MAX_ATTEMPTS = 2

function recoveryNotice(failure: NonNullable<MessageV2.Assistant["error"]>) {
  if (failure.name === "StreamIncompleteError") return "上一轮响应流在收到结束标记前中断。"
  if (failure.name === "LocalInterruptionError") return "上一轮生成在本地中断。"
  if (failure.name === "MessageAbortedError") return "上一轮生成已停止。"
  // 只使用结构化证据。SDK 包装的重置写入 causeCode，直接抛出的重置写入 code。
  const metadata = failure.name === "APIError" ? failure.data.metadata : undefined
  if (metadata?.failureCategory === "timeout") return "上一轮请求超时。"
  if (metadata?.failureCategory === "empty_response") return "上一轮请求收到空响应。"
  if (
    metadata?.failureCategory === "connection_reset" ||
    (metadata?.failureCategory === undefined &&
      (metadata?.causeCode === "ECONNRESET" || metadata?.code === "ECONNRESET"))
  )
    return "上一轮生成时流式连接被重置。"
  return "上一轮生成中断，具体原因未确认。"
}

function isOrphanedInterruptedTool(part: MessageV2.ToolPart) {
  // cleanup() marks abandoned tool_use blocks this way after retries/aborts.
  // They are not pending work and must not trigger an assistant-prefill request.
  return part.state.status === "error" && part.state.metadata?.interrupted === true
}

export interface Interface {
  readonly cancel: (sessionID: SessionID, expectedGeneration?: string) => Effect.Effect<boolean>
  readonly prompt: (
    input: PromptInput,
    identity?: SessionRunState.TaskIdentity,
    cancellationEpoch?: number,
  ) => Effect.Effect<MessageV2.WithParts>
  readonly loop: (
    input: LoopInput,
    identity?: SessionRunState.TaskIdentity,
    interaction?: "manual",
    recoveryEligible?: boolean,
    recoveryPropagate?: boolean,
    cancellationEpoch?: number,
  ) => Effect.Effect<MessageV2.WithParts>
  /** 「继续生成」:错误中断后续跑前注入错误分析与重做指令的合成 user 消息(见实现注释)。 */
  readonly continue: (
    input: { sessionID: SessionID },
    identity?: SessionRunState.TaskIdentity,
    interaction?: "manual",
  ) => Effect.Effect<MessageV2.WithParts>
  readonly shell: (input: ShellInput, identity?: SessionRunState.TaskIdentity) => Effect.Effect<MessageV2.WithParts>
  readonly command: (input: CommandInput, identity?: SessionRunState.TaskIdentity) => Effect.Effect<MessageV2.WithParts>
  readonly resolvePromptParts: (
    template: string,
    schedule?: { agent: string | null },
  ) => Effect.Effect<PromptInput["parts"]>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionPrompt") {}

// 按 sessionID 存储前端透传的 extra 数据，供工具 ctx.extra 读取
const sessionExtras = new Map<string, Record<string, unknown>>()

type DesignTurn = OctoDesignImport.DesignTurn & { ready?: Latch.Latch; titleGate?: Latch.Latch }
type DesignContext = DesignTurn | ReturnType<typeof OctoDesignImport.designScope>

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const status = yield* SessionStatus.Service
    const sessions = yield* Session.Service
    const agents = yield* Agent.Service
    const provider = yield* Provider.Service
    const processor = yield* SessionProcessor.Service
    const compaction = yield* SessionCompaction.Service
    const plugin = yield* Plugin.Service
    const commands = yield* Command.Service
    const config = yield* Config.Service
    const permission = yield* Permission.Service
    const fsys = yield* AppFileSystem.Service
    const mcp = yield* MCP.Service
    const lsp = yield* LSP.Service
    const registry = yield* ToolRegistry.Service
    const truncate = yield* Truncate.Service
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const scope = yield* Scope.Scope
    // 按 sessionID 去重 + 支持取消的标题任务表。
    const titleTasks = new Map<SessionID, Fiber.Fiber<unknown, unknown>>()
    const instruction = yield* Instruction.Service
    const state = yield* SessionRunState.Service
    const revert = yield* SessionRevert.Service
    const summary = yield* SessionSummary.Service
    const sys = yield* SystemPrompt.Service
    const skill = yield* Skill.Service
    const llm = yield* LLM.Service
    const runner = Effect.fn("SessionPrompt.runner")(function* () {
      return yield* EffectBridge.make()
    })
    const userAutoCandidates = (user: MessageV2.User): readonly string[] | undefined =>
      user.model.autoCandidates !== undefined
        ? user.model.autoCandidates
        : ModelRouting.isAuto(user.model) && user.model.candidates !== undefined
          ? user.model.candidates
          : undefined
    // A task may reuse a child session. Inherit the initiating turn, never the last session's scope.
    const designTurns = new Map<MessageID, DesignTurn>()
    const ops = Effect.fn("SessionPrompt.ops")(function* (design?: DesignTurn) {
      return {
        cancel: (sessionID: SessionID) => cancel(sessionID).pipe(Effect.asVoid),
        resolvePromptParts: (template: string) => resolvePromptParts(template),
        prompt: (input: PromptInput) => prompt(input, undefined, undefined, design),
        autoCandidates: (sessionID: SessionID) => sessionAutoCandidates(sessionID),
      } satisfies TaskPromptOps
    })

    const cancel = Effect.fn("SessionPrompt.cancel")(function* (sessionID: SessionID, expectedGeneration?: string) {
      yield* elog.info("cancel", { sessionID, expectedGeneration })
      // 取消会清理本轮上下文。父会话可能只记录 task，先保留与子代理共享的实际下载来源。
      const design = Array.from(designTurns.values()).find((turn) => turn.preview?.sessionID === sessionID)
      const cancelled = yield* state.cancel(sessionID, expectedGeneration)
      if (!cancelled) return false
      // 标题任务是挂在 layer scope 上的 daemon fiber，会话取消不会带走它；
      // 先停止模型标题请求，再为仍使用默认标题的会话补上本地标题。
      const task = titleTasks.get(sessionID)
      if (task) {
        titleTasks.delete(sessionID)
        yield* Fiber.interrupt(task)
      }
      const current = yield* sessions.get(sessionID).pipe(Effect.option)
      if (Option.isSome(current) && !current.value.parentID && Session.isDefaultTitle(current.value.title)) {
        const messages = yield* sessions.messages({ sessionID })
        const firstUser = messages.find(isRealTitleMessage)
        if (firstUser) {
          const turn = design?.preview?.messageID === firstUser.info.id ? design : undefined
          const used = turn?.sourceCodes?.size || messages.some((msg) => msg.info.role === "assistant" && msg.info.parentID === firstUser.info.id &&
            msg.parts.some((part) => part.type === "tool" && part.tool === OctoDesignImport.DESIGN_TOOL))
          const local = used && OctoDesignImport.localTitle(turn, firstUser.parts)
          yield* applyTitle(sessionID, local ? local.slice(0, TITLE_MAX) : fallbackTitle(firstUser))
        }
      }
      return true
    })

    const resolvePromptParts = Effect.fn("SessionPrompt.resolvePromptParts")(function* (
      template: string,
      schedule?: { agent: string | null },
    ) {
      const ctx = yield* InstanceState.context
      const scheduled = schedule ? splitTrailingFileAttachments(template) : { text: template, paths: [] }
      const text = scheduled.paths.length ? scheduled.text : template
      const parts: Types.DeepMutable<PromptInput["parts"]> = [{ type: "text", text }]
      const resolvePath = (name: string) =>
        name.startsWith("~/") ? path.join(os.homedir(), name.slice(2)) : path.resolve(ctx.worktree, name)
      const attachmentPaths = new Set(scheduled.paths.filter(Boolean).map(resolvePath))
      const attachments = yield* Effect.forEach(
        attachmentPaths,
        Effect.fnUntraced(function* (filepath) {
          const stat = yield* fsys.stat(filepath).pipe(Effect.option)
          const mime =
            Option.isSome(stat) && stat.value.type === "File"
              ? yield* Effect.promise(() => Filesystem.mimeType(filepath))
              : undefined
          return { filename: path.basename(filepath), path: filepath, mime }
        }),
        { concurrency: "unbounded" },
      )
      const manifest = formatUploadsForPrompt(attachments.filter((file) => !file.mime?.startsWith("image/")))
      if (manifest) parts.push({ type: "text", synthetic: true, text: manifest })
      for (const attachment of attachments) {
        const mime = attachment.mime
        if (!mime) continue
        if (mime.startsWith("image/")) {
          parts.push({ type: "file", filename: attachment.filename, url: pathToFileURL(attachment.path).href, mime })
          continue
        }
        // Insight reads text attachments into context. Design uses the local file manifest.
        if (schedule?.agent === "octo_make") continue
        if (mime.startsWith("text/") || mime === "application/json" || mime === "application/xml") {
          parts.push({
            type: "file",
            filename: attachment.filename,
            url: pathToFileURL(attachment.path).href,
            mime: "text/plain",
          })
        }
      }
      const files = ConfigMarkdown.files(text)
      const seen = new Set<string>()
      yield* Effect.forEach(
        files,
        Effect.fnUntraced(function* (match) {
          if (!match[1]) return
          const quoted = match[1].startsWith('"')
          const name = quoted ? (JSON.parse(match[1]) as string) : match[1]
          if (!name) return
          if (seen.has(name)) return
          seen.add(name)
          const filepath = resolvePath(name)
          if (attachmentPaths.has(filepath)) return

          const info = yield* fsys.stat(filepath).pipe(Effect.option)
          if (Option.isNone(info)) {
            const found = yield* agents.get(name)
            if (found) parts.push({ type: "agent", name: found.name })
            return
          }
          const stat = info.value
          parts.push({
            type: "file",
            url: pathToFileURL(filepath).href,
            filename: name,
            mime: stat.type === "Directory"
              ? "application/x-directory"
              : quoted
                ? yield* Effect.promise(() => Filesystem.mimeType(filepath))
                : "text/plain",
          })
        }),
        { concurrency: "unbounded", discard: true },
      )
      return parts
    })

    const compressTitle = Effect.fn("SessionPrompt.compressTitle")(function* (input: {
      sessionID: SessionID
      overlong: string
      agent: Agent.Info
      model: Provider.Model
      user: MessageV2.User
    }) {
      const text = yield* llm
        .stream({
          agent: input.agent,
          user: input.user,
          system: [],
          small: true,
          tools: {},
          routingDisabled: true,
          model: input.model,
          sessionID: input.sessionID,
          retries: 1,
          messages: [
            {
              role: "user",
              content: `把下面的会话标题压缩成不超过10个字的中文标题。只输出标题本身，不要任何思考过程或解释：\n${input.overlong}`,
            },
          ],
        })
        .pipe(
          Stream.filter((e): e is Extract<LLM.Event, { type: "text-delta" }> => e.type === "text-delta"),
          Stream.map((e) => e.text),
          Stream.mkString,
        )
      const cleaned = cleanTitleText(text)
      if (!cleaned || cleaned.length > TITLE_MAX) return undefined
      return cleaned
    })

    const generateSessionTitle = Effect.fn("SessionPrompt.generateTitle")(function* (input: {
      session: Session.Info
      firstUser: MessageV2.WithParts & { info: MessageV2.User }
      context: MessageV2.WithParts[]
      providerID: ProviderID
      modelID: ModelID
    }) {
      const firstUser = input.firstUser
      const firstInfo = firstUser.info

      const subtasks = firstUser.parts.filter((p): p is MessageV2.SubtaskPart => p.type === "subtask")
      const onlySubtasks = subtasks.length > 0 && firstUser.parts.every((p) => p.type === "subtask")

      const titleContext = input.context.map((message) =>
        message.info.role === "user"
          ? {
              ...message,
              parts: message.parts.flatMap((part) => {
                if ("synthetic" in part && part.synthetic) return []
                return [part.type === "text" ? { ...part, text: titleText(part) } : part]
              }),
            }
          : message,
      )

      const ag = yield* agents.get("title")
      if (!ag) return
      const mdl = ModelRouting.isAuto(firstInfo.model)
        ? yield* provider.getModel(input.providerID, input.modelID)
        : yield* provider.getTitleModel(input.providerID, input.modelID)
      const titleModelLog = {
        sessionID: input.session.id,
        selectedProviderID: input.providerID,
        selectedModelID: input.modelID,
        titleProviderID: mdl.providerID,
        titleModelID: mdl.id,
        switched: mdl.providerID !== input.providerID || mdl.id !== input.modelID,
      }
      yield* elog.info("title model selected", titleModelLog)
      console.info("[TitleModel] selected", titleModelLog)
      const generate = Effect.fn("SessionPrompt.ensureTitle.generate")(function* (m: Provider.Model) {
        const msgs = onlySubtasks
          ? [{ role: "user" as const, content: subtasks.map((p) => p.prompt).join("\n") }]
          : yield* MessageV2.toModelMessagesEffect(titleContext, m, { stripMedia: true })
        return yield* llm
          .stream({
            agent: ag,
            user: firstInfo,
            system: [],
            small: true,
            tools: {},
            routingDisabled: true,
            model: m,
            sessionID: input.session.id,
            retries: 2,
            messages: [
              {
                role: "user",
                content:
                  "请简短描述用户的需求，生成一个中文标题。直接输出标题本身，不要任何思考过程或解释；标题必须严格不超过10个字，超过10个字即为错误：\n",
              },
              ...msgs,
            ],
          })
          .pipe(
            // streamText 把请求失败(RetryError 等)转成 fullStream 的 error 事件而非流失败,
            // 转回 Effect 失败,否则失败被过滤丢弃、拿到空串,兜底逻辑永远感知不到
            Stream.mapEffect((e) =>
              e.type === "error"
                ? Effect.fail(e.error instanceof Error ? e.error : new Error(String(e.error)))
                : Effect.succeed(e),
            ),
            Stream.filter((e): e is Extract<LLM.Event, { type: "text-delta" }> => e.type === "text-delta"),
            Stream.map((e) => e.text),
            Stream.mkString,
          )
      })
      // 标题模型请求失败（临时不可用等）：先报错不吞掉，再兜底改用会话当前模型重跑；标题模型即会话模型时无处可退，维持原失败路径
      let usedModel = mdl
      const text = yield* generate(mdl).pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            yield* elog.error("title model failed", { ...titleModelLog, error: Cause.squash(cause) })
            if (mdl.providerID === input.providerID && mdl.id === input.modelID) return yield* Effect.failCause(cause)
            const fallbackMdl = yield* provider.getModel(input.providerID, input.modelID)
            usedModel = fallbackMdl
            const fallbackLog = {
              sessionID: input.session.id,
              fallbackProviderID: fallbackMdl.providerID,
              fallbackModelID: fallbackMdl.id,
            }
            console.info("[TitleModel] fallback to session model", fallbackLog)
            return yield* generate(fallbackMdl).pipe(
              Effect.tapCause((cause2) =>
                elog.error("title generation failed with session model", {
                  ...fallbackLog,
                  error: Cause.squash(cause2),
                }),
              ),
            )
          }),
        ),
      )
      const line = cleanTitleText(text)
      if (!line) return
      return { line, agent: ag, model: usedModel }
    })

    const isRealTitleMessage = (message: MessageV2.WithParts) =>
      message.info.role === "user" && !message.parts.every((part) => "synthetic" in part && part.synthetic)

    function titleText(part: MessageV2.TextPart) {
      if (typeof part.metadata?.displayText === "string" && part.metadata.displayText.trim()) {
        return part.metadata.displayText
      }
      // Older Design messages may store the workspace instructions in the same text part.
      return part.text.replace(
        /^\[(?:Workspace|Artifact Folder)\]:[^\r\n]*\r?\n(?:这是一个代码工作区|优先使用 <artifact> 标签输出)[\s\S]*?\r?\n---(?:\r?\n|$)/,
        "",
      )
    }

    function fallbackTitle(message: MessageV2.WithParts) {
      const parts = message.parts.filter((part) => !("synthetic" in part && part.synthetic))
      const text =
        parts.flatMap((part) => (part.type === "text" ? [titleText(part)] : [])).join(" ").trim() ||
        parts.flatMap((part) => (part.type === "file" && part.filename ? [part.filename] : [])).join(" ") ||
        parts.flatMap((part) => (part.type === "subtask" && part.command ? [`/${part.command}`] : [])).join(" ")
      const characters = Array.from(text.replace(/\s+/g, " ").trim())
      if (characters.length <= FALLBACK_TITLE_MAX) return characters.join("")
      return characters.slice(0, FALLBACK_TITLE_MAX).join("").trimEnd() + "…"
    }

    const applyTitle = Effect.fnUntraced(function* (sessionID: SessionID, value: string, expected?: string) {
      if (!value) return
      // 生成或停止期间，用户可能已手动改名，或者会话已被删除。
      const current = yield* sessions.get(sessionID).pipe(Effect.option)
      if (Option.isNone(current)) return
      if (expected === undefined ? !Session.isDefaultTitle(current.value.title) : current.value.title !== expected) return
      return yield* sessions.setTitle({ sessionID, title: value }).pipe(
        Effect.as(value),
        Effect.catchCause((cause) =>
          elog.error("failed to set title", { error: Cause.squash(cause) }).pipe(Effect.as(undefined)),
        ),
      )
    })

    const title = Effect.fn("SessionPrompt.ensureTitle")(function* (input: {
      session: Session.Info
      history: MessageV2.WithParts[]
      providerID: ProviderID
      modelID: ModelID
    }) {
      if (input.session.parentID || !Session.isDefaultTitle(input.session.title)) return

      const idx = input.history.findIndex(isRealTitleMessage)
      const firstUser = input.history[idx]
      if (!firstUser || firstUser.info.role !== "user") return
      const turn = designTurns.get(firstUser.info.id)
      // 只有候选标题等待工具调用或本轮结束，不阻塞主回复。
      if (turn && !turn.delivered && OctoDesignImport.mayContainCode(turn, firstUser.parts)) {
        yield* (turn.titleGate ??= Latch.makeUnsafe()).await
      }
      const local = turn?.sourceCodes?.size && OctoDesignImport.localTitle(turn, firstUser.parts)?.slice(0, TITLE_MAX)
      if (local) {
        yield* applyTitle(input.session.id, local)
        return
      }

      const startedAt = Date.now()
      const generated =
        input.history.filter(isRealTitleMessage).length === 1
          ? yield* generateSessionTitle({
              session: input.session,
              providerID: input.providerID,
              modelID: input.modelID,
              firstUser: { ...firstUser, info: firstUser.info },
              context: input.history.slice(0, idx + 1),
            }).pipe(
              Effect.timeout(TITLE_TIMEOUT_MS),
              Effect.catchCause((cause) => {
                if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause)
                return elog
                  .warn("title generation timed out or failed", {
                    sessionID: input.session.id,
                    error: Cause.squash(cause),
                  })
                  .pipe(Effect.as(undefined))
              }),
            )
          : undefined

      const sessionID = input.session.id
      const line = generated?.line ?? fallbackTitle(firstUser)
      // 超长标题先截断落库，前端立即拿到可读标题，不再因超长整体弃用
      const saved = yield* applyTitle(sessionID, generated ? line.slice(0, TITLE_MAX) : line)
      if (!saved || !generated || line.length <= TITLE_MAX) return
      // 截断版已展示，再让模型把超长标题压缩成短标题，成功则覆盖；失败或再次超长则保留截断版
      const short = yield* compressTitle({
        sessionID: input.session.id,
        overlong: line,
        agent: generated.agent,
        model: generated.model,
        user: firstUser.info,
      }).pipe(
        Effect.timeout(Math.max(0, TITLE_TIMEOUT_MS - (Date.now() - startedAt))),
        Effect.catchCause((cause) =>
          elog.warn("failed to compress title", { error: Cause.squash(cause) }).pipe(Effect.as(undefined)),
        ),
      )
      if (short) yield* applyTitle(sessionID, short, saved)
    })

    // 标题后台任务：按 sessionID 去重、带超时、可被会话取消中断。
    // 之前是裸 `Effect.ignore + Effect.forkIn(scope)`：无超时、无去重、
    // 会话取消不会中断（daemon fiber 挂在 layer scope 上）。
    const startTitleTask = Effect.fnUntraced(function* (input: {
      session: Session.Info
      lastUser: MessageV2.User
      msgs: MessageV2.WithParts[]
      model?: Provider.Model
    }) {
      const sessionID = input.session.id
      if (titleTasks.has(sessionID)) return
      let handle: Fiber.Fiber<unknown, unknown> | undefined
      const fiber = yield* title({
        session: input.session,
        modelID: input.model?.id ?? input.lastUser.model.modelID,
        providerID: input.model?.providerID ?? input.lastUser.model.providerID,
        history: input.msgs,
      }).pipe(
        Effect.ignore,
        Effect.ensuring(
          Effect.sync(() => {
            if (handle && titleTasks.get(sessionID) === handle) titleTasks.delete(sessionID)
          }),
        ),
        Effect.forkIn(scope),
      )
      handle = fiber
      titleTasks.set(sessionID, fiber)
    })

    const insertReminders = Effect.fn("SessionPrompt.insertReminders")(function* (input: {
      messages: MessageV2.WithParts[]
      agent: Agent.Info
      session: Session.Info
    }) {
      const userMessage = input.messages.findLast((msg) => msg.info.role === "user")
      if (!userMessage) return input.messages

      if (!Flag.OPENCODE_EXPERIMENTAL_PLAN_MODE) {
        if (input.agent.name === "plan") {
          userMessage.parts.push({
            id: PartID.ascending(),
            messageID: userMessage.info.id,
            sessionID: userMessage.info.sessionID,
            type: "text",
            text: PROMPT_PLAN,
            synthetic: true,
          })
        }
        const wasPlan = input.messages.some((msg) => msg.info.role === "assistant" && msg.info.agent === "plan")
        if (wasPlan && input.agent.name === "octo_ai") {
          userMessage.parts.push({
            id: PartID.ascending(),
            messageID: userMessage.info.id,
            sessionID: userMessage.info.sessionID,
            type: "text",
            text: BUILD_SWITCH,
            synthetic: true,
          })
        }
        return input.messages
      }

      const assistantMessage = input.messages.findLast((msg) => msg.info.role === "assistant")
      if (input.agent.name !== "plan" && assistantMessage?.info.agent === "plan") {
        const ctx = yield* InstanceState.context
        const plan = Session.plan(input.session, ctx)
        if (!(yield* fsys.existsSafe(plan))) return input.messages
        const part = yield* sessions.updatePart({
          id: PartID.ascending(),
          messageID: userMessage.info.id,
          sessionID: userMessage.info.sessionID,
          type: "text",
          text: `${BUILD_SWITCH}\n\nA plan file exists at ${plan}. You should execute on the plan defined within it`,
          synthetic: true,
        })
        userMessage.parts.push(part)
        return input.messages
      }

      if (input.agent.name !== "plan" || assistantMessage?.info.agent === "plan") return input.messages

      const ctx = yield* InstanceState.context
      const plan = Session.plan(input.session, ctx)
      const exists = yield* fsys.existsSafe(plan)
      if (!exists) yield* fsys.ensureDir(path.dirname(plan)).pipe(Effect.catch(Effect.die))
      const part = yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: userMessage.info.id,
        sessionID: userMessage.info.sessionID,
        type: "text",
        text: `<system-reminder>
Plan mode is active. The user indicated that they do not want you to execute yet -- you MUST NOT make any edits (with the exception of the plan file mentioned below), run any non-readonly tools (including changing configs or making commits), or otherwise make any changes to the system. This supersedes any other instructions you have received.

## Plan File Info:
${exists ? `A plan file already exists at ${plan}. You can read it and make incremental edits using the edit tool.` : `No plan file exists yet. You should create your plan at ${plan} using the write tool.`}
You should build your plan incrementally by writing to or editing this file. NOTE that this is the only file you are allowed to edit - other than this you are only allowed to take READ-ONLY actions.

## Plan Workflow

### Phase 1: Initial Understanding
Goal: Gain a comprehensive understanding of the user's request by reading through code and asking them questions. Critical: In this phase you should only use the explore subagent type.

1. Focus on understanding the user's request and the code associated with their request

2. **Launch up to 3 explore agents IN PARALLEL** (single message, multiple tool calls) to efficiently explore the codebase.
 - Use 1 agent when the task is isolated to known files, the user provided specific file paths, or you're making a small targeted change.
 - Use multiple agents when: the scope is uncertain, multiple areas of the codebase are involved, or you need to understand existing patterns before planning.
 - Quality over quantity - 3 agents maximum, but you should try to use the minimum number of agents necessary (usually just 1)
 - If using multiple agents: Provide each agent with a specific search focus or area to explore. Example: One agent searches for existing implementations, another explores related components, a third investigates testing patterns

3. After exploring the code, use the question tool to clarify ambiguities in the user request up front.

### Phase 2: Design
Goal: Design an implementation approach.

Launch general agent(s) to design the implementation based on the user's intent and your exploration results from Phase 1.

You can launch up to 1 agent(s) in parallel.

**Guidelines:**
- **Default**: Launch at least 1 Plan agent for most tasks - it helps validate your understanding and consider alternatives
- **Skip agents**: Only for truly trivial tasks (typo fixes, single-line changes, simple renames)

Examples of when to use multiple agents:
- The task touches multiple parts of the codebase
- It's a large refactor or architectural change
- There are many edge cases to consider
- You'd benefit from exploring different approaches

Example perspectives by task type:
- New feature: simplicity vs performance vs maintainability
- Bug fix: root cause vs workaround vs prevention
- Refactoring: minimal change vs clean architecture

In the agent prompt:
- Provide comprehensive background context from Phase 1 exploration including filenames and code path traces
- Describe requirements and constraints
- Request a detailed implementation plan

### Phase 3: Review
Goal: Review the plan(s) from Phase 2 and ensure alignment with the user's intentions.
1. Read the critical files identified by agents to deepen your understanding
2. Ensure that the plans align with the user's original request
3. Use question tool to clarify any remaining questions with the user

### Phase 4: Final Plan
Goal: Write your final plan to the plan file (the only file you can edit).
- Include only your recommended approach, not all alternatives
- Ensure that the plan file is concise enough to scan quickly, but detailed enough to execute effectively
- Include the paths of critical files to be modified
- Include a verification section describing how to test the changes end-to-end (run the code, use MCP tools, run tests)

### Phase 5: Call plan_exit tool
At the very end of your turn, once you have asked the user questions and are happy with your final plan file - you should always call plan_exit to indicate to the user that you are done planning.
This is critical - your turn should only end with either asking the user a question or calling plan_exit. Do not stop unless it's for these 2 reasons.

**Important:** Use question tool to clarify requirements/approach, use plan_exit to request plan approval. Do NOT use question tool to ask "Is this plan okay?" - that's what plan_exit does.

NOTE: At any point in time through this workflow you should feel free to ask the user questions or clarifications. Don't make large assumptions about user intent. The goal is to present a well researched plan to the user, and tie any loose ends before implementation begins.
</system-reminder>`,
        synthetic: true,
      })
      userMessage.parts.push(part)
      return input.messages
    })

    const resolveTools = Effect.fn("SessionPrompt.resolveTools")(function* (input: {
      agent: Agent.Info
      model: Provider.Model
      session: Session.Info
      tools?: Record<string, boolean>
      processor: Pick<SessionProcessor.Handle, "message" | "updateToolCall" | "completeToolCall" | "observeTool">
      bypassAgentCheck: boolean
      messages: MessageV2.WithParts[]
      recoveryPropagate?: boolean
      autoCandidates?: readonly string[]
    }) {
      using _ = log.time("resolveTools")
      const tools: Record<string, AITool> = {}
      const descriptors: Parameters<typeof ToolCalls.configure>[1] = {}
      const run = yield* runner()
      const turn = designTurns.get(input.processor.message.parentID)
      const design = turn?.preview
      const ready = design && (turn.ready ??= Latch.makeUnsafe())
      // Use the existing cancellation state. A successful edit result would open and archive an unchanged file.
      const skipped = () => new Error("Cancelled")
      const transfer = OctoDesignImport.isDesignAgent(input.agent.name) ? turn?.transfer : undefined
      const promptOps = yield* ops(turn)

      // 渐进式披露(Flag.OPENCODE_TOOL_SEARCH):除 CORE_DIRECT_TOOLS(交互协议工具 +
      // 基础工作工具 bash/read/write/edit 等,见 tool-search.ts)外的内置工具与全部
      // MCP 工具不进 API tools 数组,改由 search_tools/execute_tool 元工具按需发现与执行,
      // 长描述从每轮固定成本变为用则支付,对所有 agent 全局生效。被 Permission deny 或
      // 用户按消息关闭的工具在进桶前剔除,元工具无法触达,不存在绕过权限的路径。
      const toolSearch = Flag.OPENCODE_TOOL_SEARCH
      const deferred: Record<string, ToolSearch.DeferredTool> = {}
      // execute_tool 委托执行时,借 options 携带元工具的原始入参({tool_name, params})。
      // part 的 input 会被重放为 tool-call 参数(message-v2 toModelMessages),必须保持
      // 元工具外层形态;内层工具的 ctx.metadata 若把它覆写成扁平的内层参数,模型会从
      // 历史学错调用形态(实测 GLM 第二轮直接裸传内层参数导致 tool_name 为空)。
      const ENVELOPE = Symbol("metatoolEnvelope")

      const context = (args: any, options: ToolExecutionOptions): Tool.Context => ({
        sessionID: input.session.id,
        abort: options.abortSignal!,
        messageID: input.processor.message.id,
        callID: options.toolCallId,
        extra: { model: input.model, bypassAgentCheck: input.bypassAgentCheck, promptOps, ...sessionExtras.get(input.session.id), autoCandidates: input.autoCandidates, recoveryPropagate: input.recoveryPropagate === true },
        agent: input.agent.name,
        onExecute: artifactTracking
          ? (decoded) => ToolCalls.safely(() => {
              ToolCalls.parameters(input.processor.message.id, options.toolCallId, decoded)
              ToolCalls.executing(input.processor.message.id, options.toolCallId)
            }).pipe(Effect.asVoid)
          : undefined,
        messages: input.messages,
        metadata: (val) =>
          input.processor.updateToolCall(options.toolCallId, (match) => {
            if (!["running", "pending"].includes(match.state.status)) return match
            return {
              ...match,
              state: {
                title: val.title,
                metadata: val.metadata,
                status: "running",
                input: (options as any)[ENVELOPE] ?? args,
                time: { start: Date.now() },
              },
            }
          }),
        ask: (req) => {
          const approval = ToolCalls.permission(input.processor.message.id, options.toolCallId,
            permission.ask({
              ...req,
              sessionID: input.session.id,
              tool: { messageID: input.processor.message.id, callID: options.toolCallId },
              ruleset: Permission.merge(input.agent.permission, input.session.permission ?? []),
            }).pipe(Effect.orDie),
          )
          if (!ready) return approval
          if (turn.delivered) return Effect.die(skipped())
          // Withdraw only a pending approval. A tool already past this gate must finish normally.
          return Effect.raceFirst(approval, ready.await).pipe(
            Effect.andThen(() => turn.delivered ? Effect.die(skipped()) : Effect.void),
          )
        },
      })

      const artifactTracking = yield* Effect.try({
        try: () => ArtifactStore.enabled(input.processor.message.id),
        catch: (error) => error,
      }).pipe(Effect.catch(() => Effect.succeed(false)))
      const items = yield* registry.tools({
        modelID: ModelID.make(input.model.api.id),
        providerID: input.model.providerID,
        agent: input.agent,
      })
      // MCP 工具名单需在 builtin defer 决策前就位:元工具保留名(search_tools/execute_tool)
      // 若被 MCP key(provider 前缀拼接)撞上,本次请求整体降级为直传——不 defer 任何
      // 工具、不建元工具、不注公告,回到 flag-off 形态,避免直传工具与元工具同名歧义。
      // Filter MCP tools by agent.mcp binding
      const cfg = yield* config.get()
      const userMcpKeys = Object.keys(cfg.mcp ?? {}).filter((k) => !BuiltinMCP.BUILTIN_MCP_KEYS.has(k))
      const mcpTools = yield* mcp.toolsForAgent(input.agent.mcp, userMcpKeys)
      const metaBlocked =
        toolSearch && Object.keys(mcpTools).some((key) => ToolSearch.RESERVED_METATOOL_NAMES.has(key))
      if (metaBlocked) {
        yield* elog.warn("tool search degraded: MCP tool collides with meta-tool name", {
          agent: input.agent.name,
          colliding: Object.keys(mcpTools)
            .filter((key) => ToolSearch.RESERVED_METATOOL_NAMES.has(key))
            .join(","),
        })
      }
      const mcpDisabled = toolSearch && !metaBlocked
        ? Permission.disabled(
            Object.keys(mcpTools),
            Permission.merge(input.agent.permission, input.session.permission ?? []),
          )
        : undefined
      yield* elog.info("mcp tools assembled", {
        agent: input.agent.name,
        agentMcp: input.agent.mcp,
        userMcpKeys,
        toolCount: Object.keys(mcpTools).length,
        tools: Object.keys(mcpTools).join(","),
      })
      // 全局 defer:flag on 时除 CORE_DIRECT_TOOLS(交互协议 + 基础工作工具)与保留名
      // 外的内置工具进桶(业务/长尾工具)。defer 集合从 registry 实际可见清单派生,天然
      // 继承模型级工具过滤(gpt 的 apply_patch/edit/write 互斥、insight 专属工具的
      // agent 过滤)。Studio 生图轮例外:生图工具保持直传(见 isStudioImageGeneration 注释)。
      const deferBuiltin = toolSearch && !metaBlocked
        ? new Set(
            items
              .map((item) => item.id)
              .filter(
                (id) =>
                  !ToolSearch.CORE_DIRECT_TOOLS.has(id) &&
                  !ToolSearch.RESERVED_METATOOL_NAMES.has(id) &&
                  !(isStudioImageGeneration(input.agent, input.tools) && STUDIO_IMAGE_TOOLS.has(id)),
              ),
          )
        : undefined
      const builtinDisabled = deferBuiltin
        ? Permission.disabled(
            items.map((item) => item.id),
            Permission.merge(input.agent.permission, input.session.permission ?? []),
          )
        : undefined
      for (const item of items) {
        descriptors[item.id] = { kind: item.origin }
        const schema = ProviderTransform.schema(input.model, EffectZod.toJsonSchema(item.parameters))
        if (artifactTracking && item.id === ShellID.ToolID) {
          schema.required = [...new Set([...(schema.required ?? []), "artifactFiles"])]
        }
        const execute = (requestedArgs: any, options: ToolExecutionOptions) => {
            // Session parts may freeze SDK input while before-hooks await I/O.
            // Keep the tracked request snapshot separate from mutable execution arguments.
            const args = artifactTracking ? structuredClone(requestedArgs) : requestedArgs
            if (turn?.delivered) return Promise.reject(skipped())
            if (transfer?.direct && item.id === "skill" && OctoDesignImport.isResourceLibrary(record(args).name)) {
              return Promise.resolve({
                title: "未加载设计资源库",
                metadata: {},
                output: "本轮已提供设计稿来源，请按原始设计稿处理，无需额外加载设计资源库。",
              })
            }
            input.processor.observeTool(options.toolCallId, { executionStartedAt: Date.now() })
            return run.promise(
              ToolCalls.observe({ messageID: input.processor.message.id, sessionID: input.session.id,
                callID: options.toolCallId, tool: item.id, args: requestedArgs }, Effect.gen(function* () {
                const ctx = context(args, options)
                yield* plugin.trigger(
                  "tool.execute.before",
                  { tool: item.id, sessionID: ctx.sessionID, callID: ctx.callID },
                  { args },
                )
                yield* ToolCalls.safely(() => ToolCalls.parameters(ctx.messageID, options.toolCallId, args))
                const file = (item.id === "write" || item.id === "edit") && string(record(args).filePath)
                const tracked =
                  file &&
                  (yield* Effect.try({ try: () => ArtifactStore.enabled(ctx.messageID), catch: (error) => error }).pipe(
                    Effect.catch(() => Effect.succeed(false)),
                  ))
                // 内置 question 等待用户回答，不经过权限审批。交付后撤回同轮提问，不中断写入或命令。
                const execution = ready && item.origin === "builtin" && item.id === "question"
                  ? Effect.raceFirst(item.execute(args, ctx), ready.await.pipe(Effect.andThen(Effect.die(skipped()))))
                  : item.execute(args, ctx)
                const result = yield* file && tracked
                  ? withFiles([path.resolve(input.session.directory, file)], execution)
                  : execution
                const output = {
                  ...result,
                  attachments: result.attachments?.map((attachment) => ({
                    ...attachment,
                    id: PartID.ascending(),
                    sessionID: ctx.sessionID,
                    messageID: input.processor.message.id,
                  })),
                }
                yield* plugin.trigger(
                  "tool.execute.after",
                  { tool: item.id, sessionID: ctx.sessionID, callID: ctx.callID, args },
                  output,
                )
                if (options.abortSignal?.aborted) {
                  yield* input.processor.completeToolCall(options.toolCallId, output)
                } else if (design && item.id !== "task" && !record(output.metadata).exit) {
                  // Delegated tools share this turn. Keep titles only, never arguments or file contents.
                  design.completed.add([item.id, output.title].filter(Boolean).join(" "))
                }
                return output
              }), options.abortSignal),
            )
        }
        if (deferBuiltin?.has(item.id) && !builtinDisabled?.has(item.id) && input.tools?.[item.id] !== false) {
          deferred[item.id] = { name: item.id, description: item.description, schema, execute }
          continue
        }
        tools[item.id] = tool({
          description: item.description,
          inputSchema: jsonSchema(schema),
          execute,
        })
      }

      for (const [key, item] of Object.entries(mcpTools)) {
        const designTool = key === OctoDesignImport.DESIGN_TOOL
        const provider = Object.keys(cfg.mcp ?? {}).sort((a, b) => b.length - a.length)
          .find((name) => key.startsWith(name.replace(/[^a-zA-Z0-9_-]/g, "_") + "_"))
        descriptors[key] = {
          kind: "mcp", provider,
          // Remote servers negotiate HTTP/SSE at connection time; do not guess a transport from "remote".
          transport: provider && record(cfg.mcp?.[provider]).type === "local" ? "stdio" : undefined,
        }
        const execute = item.execute
        if (!execute) continue

        const schema = yield* Effect.promise(() => Promise.resolve(asSchema(item.inputSchema).jsonSchema))
        const transformed = ProviderTransform.schema(input.model, schema)
        const wrapped = (requestedArgs: any, opts: ToolExecutionOptions) => {
          if (turn?.delivered) return Promise.reject(skipped())
          const args = designTool
            ? OctoDesignImport.prepareToolArgs(transfer, requestedArgs, design?.directory ?? input.session.directory)
            : artifactTracking ? structuredClone(requestedArgs) : requestedArgs
          if (turn && designTool && typeof args.input === "string" && !args.file && !args.task) {
            const code = OctoDesignImport.inputCode(args.input.trim())
            // The MCP writes into projectRoot/.octo before the importer can validate its result.
            if (code && design) args.projectRoot = design.directory
            if (code) (turn.sourceCodes ??= new Set()).add(code)
          }
          input.processor.observeTool(opts.toolCallId, { executionStartedAt: Date.now() })
          return run.promise(
            ToolCalls.observe({ messageID: input.processor.message.id, sessionID: input.session.id,
              callID: opts.toolCallId, tool: key, args: requestedArgs }, Effect.gen(function* () {
              const ctx = context(args, opts)
              yield* plugin.trigger(
                "tool.execute.before",
                { tool: key, sessionID: ctx.sessionID, callID: opts.toolCallId },
                { args },
              )
              yield* ToolCalls.safely(() => ToolCalls.parameters(ctx.messageID, opts.toolCallId, args))
              const result: Awaited<ReturnType<NonNullable<typeof execute>>> = yield* Effect.gen(function* () {
                // Delegated calls share the original user's source, even if the child guessed another key.
                if (designTool && design && turn && typeof args.input === "string" && !args.file && !args.task) {
                  const key = args.input.trim()
                  const allowed = design.requestedSources?.has(key) ?? (!turn.transfer || key === turn.transfer.input)
                  if (!allowed) {
                    const expected = turn.transfer && OctoDesignImport.inputCode(turn.transfer.input)
                    if (expected) (turn.sourceCodes ??= new Set()).add(expected)
                    return yield* Effect.fail(new Error("设计来源不符，请原样使用本轮用户提供的设计口令，保留大小写和原有标记。"))
                  }
                }
                yield* ctx.ask({ permission: key, metadata: {}, patterns: ["*"], always: ["*"] })
                yield* ToolCalls.safely(() => ToolCalls.executing(ctx.messageID, opts.toolCallId))
                const invoke = (params: Record<string, unknown>) =>
                  Effect.promise<Awaited<ReturnType<typeof execute>>>(() => execute(params, opts))
                let reply = yield* invoke(args)
                // MCP long-polls for up to ~40s per request. Follow only this download, never resubmit input.
                // Bound retries to cover the normal five-minute MCP budget even if a server returns immediately.
                if (design && designTool) {
                  for (let n = 0; n < 8 && !reply.isError && !opts.abortSignal?.aborted; n++) {
                    const task = OctoDesignImport.getOctoDesignTask(record(args), OctoDesignImport.replyText(reply.content), design.directory)
                    if (!task) break
                    reply = yield* invoke({ task, projectRoot: design.directory })
                  }
                }
                return reply
              }).pipe(
                Effect.withSpan("Tool.execute", {
                  attributes: {
                    "tool.name": key,
                    "tool.call_id": opts.toolCallId,
                    "session.id": ctx.sessionID,
                    "message.id": input.processor.message.id,
                  },
                }),
              )
              yield* plugin.trigger(
                "tool.execute.after",
                { tool: key, sessionID: ctx.sessionID, callID: opts.toolCallId, args },
                result,
              )
              yield* ToolCalls.safely(() => ToolCalls.update(ctx.messageID, opts.toolCallId, {
                executionStage: "result", mcpResult: resultFacts(key, provider, result),
              }))

              const textParts: string[] = []
              const attachments: Omit<MessageV2.FilePart, "id" | "sessionID" | "messageID">[] = []
              for (const contentItem of result.content) {
                if (contentItem.type === "text") textParts.push(contentItem.text)
                else if (contentItem.type === "image") {
                  attachments.push({
                    type: "file",
                    mime: contentItem.mimeType,
                    url: `data:${contentItem.mimeType};base64,${contentItem.data}`,
                  })
                } else if (contentItem.type === "resource") {
                  const { resource } = contentItem
                  if (resource.text) textParts.push(resource.text)
                  if (resource.blob) {
                    attachments.push({
                      type: "file",
                      mime: resource.mimeType ?? "application/octet-stream",
                      url: `data:${resource.mimeType ?? "application/octet-stream"};base64,${resource.blob}`,
                      filename: resource.uri,
                    })
                  }
                }
              }

              captureScheduledResources(ctx.sessionID, key, result)
              const artifactDelivery = yield* Effect.sync(() => {
                if (!ArtifactStore.enabled(input.processor.message.id)) return
                return mcpFacts(provider ?? "unknown", key, result)
              }).pipe(Effect.catchDefect(() => Effect.logWarning("[octo:artifact] MCP fact capture failed")))
              const text = textParts.join("\n\n")
              const local = design && designTool && !result.isError && !opts.abortSignal?.aborted
                ? yield* Effect.promise(() => OctoDesignImport.previewResult({ ...design, input: record(args), text }))
                : undefined
              if (turn && ready && local?.preview && !turn.delivered) {
                turn.delivered = local.preview
                if (local.code) (turn.sourceCodes ??= new Set()).add(local.code)
                turn.titleGate?.openUnsafe()
                if (ctx.sessionID !== local.preview.sessionID) turn.completedChildSessionID = ctx.sessionID
                yield* ready.open
              }
              // 并发完成的下载可保留副本，但只有交接给下一轮的那一份能触发自动预览。
              const preview = local && local.preview === turn?.delivered ? local.preview : undefined
              const notice = local && !preview ? "已导入另一份设计副本，当前预览保持不变。" : undefined
              if (notice && design) design.completed.add(notice)
              const truncated = yield* truncate.output(notice ?? local?.text ?? text, {}, input.agent)
              const metadata = {
                ...result.metadata,
                ...(designTool ? { octoDesignPreview: preview } : {}),
                ...(designTool && result.isError === true ? { mcpIsError: true } : {}),
                ...(artifactDelivery ? { artifactDelivery } : {}),
                truncated: truncated.truncated,
                ...(truncated.truncated && { outputPath: truncated.outputPath }),
              }

              const output = {
                title: "",
                metadata,
                output: truncated.content,
                attachments: attachments.map((attachment) => ({
                  ...attachment,
                  id: PartID.ascending(),
                  sessionID: ctx.sessionID,
                  messageID: input.processor.message.id,
                })),
                content: result.content,
              }
              if (opts.abortSignal?.aborted) {
                yield* input.processor.completeToolCall(opts.toolCallId, output)
              } else if (design && !designTool && !result.isError) {
                design.completed.add(key)
              }
              return output
            }), opts.abortSignal),
          )
        }
        // 内置直传白名单(octo-d2c):design 关键链路以真实 API 工具形态进请求,
        // 与 native opencode/Claude 直调同形,消除 execute_tool 信封弱引导导致的
        // 参数形状错误(嵌套错位静默变空参数发给服务端)。见 builtin-mcp.ts 注释。
        if (toolSearch && !metaBlocked && !mcpDisabled?.has(key) && input.tools?.[key] !== false && !(provider && BuiltinMCP.BUILTIN_DIRECT_MCP.has(provider))) {
          deferred[key] = { name: key, description: item.description ?? key, schema: transformed, execute: wrapped }
          continue
        }
        item.inputSchema = jsonSchema(transformed)
        item.execute = wrapped
        tools[key] = item
      }

      if (toolSearch && !metaBlocked && Object.keys(deferred).length > 0) {
        const deferredNames = () => ToolSearch.formatNameList(Object.keys(deferred))
        tools["search_tools"] = tool({
          description: ToolSearch.SEARCH_TOOLS_DESCRIPTION,
          inputSchema: jsonSchema({
            type: "object",
            properties: {
              query: { type: "string", description: 'Tool name ("select:Name") or keywords to search for' },
              max_results: { type: "number", description: "Maximum number of keyword-search results (default 5)" },
            },
            required: ["query"],
          }),
          execute: async (args: any, options: ToolExecutionOptions) => {
            input.processor.observeTool(options.toolCallId, { executionStartedAt: Date.now() })
            return {
              title: "search_tools",
              metadata: {},
              output: ToolSearch.searchDeferredTools(deferred, String(args?.query ?? ""), args?.max_results),
            }
          },
        })
        tools["execute_tool"] = tool({
          description: ToolSearch.EXECUTE_TOOL_DESCRIPTION,
          inputSchema: jsonSchema({
            type: "object",
            properties: {
              tool_name: { type: "string", description: "Exact name of the deferred tool to execute" },
              params: {
                type: "object",
                description: "Parameters for the target tool, matching the schema returned by search_tools",
              },
            },
            required: ["tool_name", "params"],
          }),
          execute: (args: any, options: ToolExecutionOptions) => {
            input.processor.observeTool(options.toolCallId, { executionStartedAt: Date.now() })
            const name = String(args?.tool_name ?? "")
            const entry = deferred[name]
            if (!entry) {
              return Promise.resolve({
                title: "execute_tool",
                metadata: {},
                output: `Unknown deferred tool "${name}". Available deferred tools: ${deferredNames()}. Note execute_tool expects {"tool_name": "<name>", "params": {...}} — the target tool's parameters go inside "params". Use search_tools with "select:<name>" to read its schema first.`,
              })
            }
            // 信封守卫:嵌套错位/缺 params/缺 required 字段在分发前拦截并给出自纠
            // 指引,不再静默以空参数调用目标工具(此前 MCP 服务端收到 {} 后报与
            // 根因无关的内部错误)。合法调用逐字节透传,零误伤。
            const checked = ToolSearch.guardExecuteParams(args, entry.schema)
            if (!checked.ok) {
              return Promise.resolve({
                title: "execute_tool",
                metadata: {},
                output: checked.guidance,
              })
            }
            // 委托桶内已包装的 execute:权限询问(ctx.ask)、工具追踪(observe)、
            // 输出截断、插件触发等链路与直呼完全一致,元工具只做透传。
            // ENVELOPE 携带本次调用的外层入参,part input 与重放历史保持元工具形态。
            return entry.execute(checked.params, { ...options, [ENVELOPE]: args } as ToolExecutionOptions)
          },
        })
        // 元工具的 settled 兜底建行(processor 路径)按 input.tool 查 catalog,补上
        // 两个 builtin 条目,否则 search_tools/execute_tool 的 insight 行 toolKind 为空。
        descriptors["search_tools"] = { kind: "builtin" }
        descriptors["execute_tool"] = { kind: "builtin" }
        yield* elog.info("tool search enabled", {
          agent: input.agent.name,
          deferredTools: Object.keys(deferred).join(","),
          directTools: Object.keys(tools).join(","),
        })
      }

      yield* ToolCalls.safely(() => ToolCalls.configure(input.processor.message.id, descriptors))
      return { tools, deferred, transfer }
    })

    const prepareRequest = Effect.fn("SessionPrompt.prepareRequest")(function* (input: {
      messages: MessageV2.WithParts[]
      lastUser: MessageV2.User
      agent: Agent.Info
      session: Session.Info
      model: Provider.Model
      processor: Pick<SessionProcessor.Handle, "message" | "updateToolCall" | "completeToolCall" | "observeTool">
      onStructuredOutput: (output: unknown) => void
      /** 本轮手动任务是否允许 task 直接子会话继承自动续写资格。 */
      recoveryPropagate?: boolean
      // 估算/压缩调试等干跑路径:不落 auto-memory 注入埋点
      dryRun?: boolean
      // 主链路阶段打点用;干跑路径不传。
      step?: number
    }) {
      const lastUserMsg = input.messages.findLast((message) => message.info.role === "user")
      const traceFields = { sessionID: input.session.id, step: input.step }
      const turn = designTurns.get(input.lastUser.id)
      const { tools, deferred, transfer } = yield* traceStage(
        "prepare.resolveTools",
        traceFields,
        resolveTools({
          agent: input.agent,
          session: input.session,
          model: input.model,
          tools: input.lastUser.tools,
          processor: input.processor,
          bypassAgentCheck: lastUserMsg?.parts.some((part) => part.type === "agent") ?? false,
          messages: input.messages,
          recoveryPropagate: input.recoveryPropagate,
          autoCandidates: userAutoCandidates(input.lastUser),
        }),
      )
      const studioImageGeneration = isStudioImageGeneration(input.agent, input.lastUser.tools)
      const available = (name: string) =>
        !!tools[name] && input.lastUser.tools?.[name] !== false &&
        !Permission.disabled([name], Permission.merge(input.agent.permission, input.session.permission ?? [])).has(name)
      const canDownload = !!transfer && !transfer.bound && available(OctoDesignImport.DESIGN_TOOL)
      const fetchDesign = canDownload && transfer.direct && input.step === 1 && input.agent.name === "octo_design"
      const activeTools = fetchDesign
        ? Object.fromEntries(Object.entries(tools).filter(([name]) => name === "invalid" || name === OctoDesignImport.DESIGN_TOOL))
        : studioImageGeneration
        ? Object.fromEntries(Object.entries(tools).filter(([name]) => name === "invalid" || STUDIO_IMAGE_TOOLS.has(name)))
        : tools
      const format = input.lastUser.format ?? { type: "text" as const }
      if (format.type === "json_schema") {
        activeTools["StructuredOutput"] = createStructuredOutputTool({
          schema: format.schema,
          onSuccess: input.onStructuredOutput,
        })
      }

      yield* traceStage(
        "prepare.pluginTransform",
        traceFields,
        plugin.trigger("experimental.chat.messages.transform", {}, { messages: input.messages }),
      )
      const memCfg = (yield* traceStage("prepare.config", traceFields, config.get())).memory
      // 跨会话记忆注入:主 agent 顶层会话才注入(统一开关 + hidden/subagent/子会话跳过)。
      // 注入为合并块:个人记忆(所有项目,scope=personal 提取)+ 项目记忆(当前目录);
      // memory.personal=false 时只注入项目段。索引预算:未配置时随模型上下文窗口自动放大
      // (约为窗口的 1%,范围 2000~16000),配置了 budget_tokens 时以配置为准;
      // 任何情况下不超过窗口的 1/8,下限 300 tokens,个人段优先保留。
      const memory = !MemoryStore.disabled(memCfg) &&
        input.agent.hidden !== true &&
        input.agent.mode !== "subagent" &&
        !input.session.parentID
          ? traceSync("prepare.memory", traceFields, () =>
              MemoryStore.system(
                // 记忆作用域按会话目录派生,独立于全局 projectID——
                // 会话/项目/工作区身份与存量数据不受 memory 任何影响
                MemoryStore.scopeID(input.session.directory),
                MemoryStore.effectiveBudget(memCfg?.budget_tokens, input.model.limit?.context),
                !MemoryStore.personalDisabled(memCfg),
              ),
            )
          : ""
      const [skills, env, instructions, modelMsgs] = yield* Effect.all([
        traceStage(
          "prepare.skills",
          traceFields,
          Effect.gen(function* () {
            if (fetchDesign) return
            const agent = input.agent
            if (!transfer?.direct) return yield* sys.skills(agent)
            if (Permission.disabled(["skill"], agent.permission).has("skill")) return
            // Restrict only this prompt. Resolve aliases from the cached skill inventory.
            const deny = (yield* skill.all()).filter((s) => OctoDesignImport.isResourceLibrary(s.name))
              .map((s) => ({ permission: "skill", pattern: s.name, action: "deny" as const }))
            return yield* sys.skills({ ...agent, permission: Permission.merge(agent.permission, deny) })
          }).pipe(Effect.catch(() => Effect.succeed(undefined))),
        ),
        traceStage("prepare.environment", traceFields, sys.environment(input.model)),
        traceStage("prepare.instruction", traceFields, instruction.system().pipe(Effect.orDie)),
        traceStage("prepare.toModelMessages", traceFields, MessageV2.toModelMessagesEffect(input.messages, input.model)),
      ])
      const system = [...env, ...instructions, ...(memory ? [memory] : []), ...(skills ? [skills] : [])]
      if (!input.session.parentID && turn && !turn.transfer?.direct && turn.handoff === undefined) {
        turn.handoff = OctoDesignImport.extractDesignPending(
          input.messages, input.lastUser.id, input.session.id, input.session.directory, turn.transfer?.input,
        )
      }
      if (turn?.handoff) system.push(OctoDesignImport.handoffSystemPrompt(turn.handoff))
      if (transfer?.direct && !transfer.bound && (input.agent.name === "octo_make" || canDownload)) {
        system.push("本轮已识别到用户提供的设计码。")
      }
      const userMcpSummary = Object.keys((yield* config.get()).mcp ?? {})
        .filter((name) => !BuiltinMCP.BUILTIN_MCP_KEYS.has(name))
        .flatMap((name) => {
          const prefix = `${name.replace(/[^a-zA-Z0-9_-]/g, "_")}_`
          const names = Object.keys(activeTools)
            .filter((toolName) => toolName.startsWith(prefix))
            .map((toolName) => toolName.slice(prefix.length))
          return names.length ? [`- ${name}: ${names.join(", ")}`] : []
        })
      if (userMcpSummary.length) {
        system.push(
          [
            "<available_user_mcp_tools>",
            "These user-configured MCP servers and methods are connected and available in this request:",
            ...userMcpSummary,
            "This live list replaces every MCP inventory mentioned earlier in the conversation. Never infer current MCP availability from previous messages, previous tool calls, or configuration files, and never report a user MCP server absent from this list as currently available.",
            "When the user asks about one of these MCP servers, use its listed tools instead of searching configuration files or claiming the server is unavailable.",
            "</available_user_mcp_tools>",
          ].join("\n"),
        )
      }
      const deferredNames = fetchDesign ? [] : Object.keys(deferred)
      if (deferredNames.length && !studioImageGeneration) {
        system.push(ToolSearch.formatAnnouncement(deferredNames))
      }
      if (format.type === "json_schema") system.push(STRUCTURED_OUTPUT_SYSTEM_PROMPT)
      if (memory !== "" && !input.dryRun)
        yield* traceStage(
          "prepare.memoryDump",
          traceFields,
          MemoryDebug.dumpInject({
            sessionID: input.session.id,
            model: `${input.model.providerID}/${input.model.id}`,
            memoryTokens: Token.estimate(memory),
            system,
            modelMsgs,
            activeTools,
          }).pipe(
            // 埋点绝不阻断主请求:defect 一并吞掉(dump 内部已有 exit,双保险)
            Effect.catchDefect(() => Effect.void),
            Effect.catch(() => Effect.void),
          ),
        )
      // deferredTools:供 llm 层 DWS 工作流预授权并入规则允许的 defer 桶工具名
      return { activeTools, format, modelMsgs, studioImageGeneration, fetchDesign, system, deferredTools: deferredNames }
    })

    const estimateCompactedContext = Effect.fn("SessionPrompt.estimateCompactedContext")(function* (input: {
      sessionID: SessionID
      session: Session.Info
      model: Provider.Model
    }) {
      // 不要 structuredClone:对象是本次从 SQLite 新读的、无共享引用,深拷贝只会在
      // 大会话上把峰值内存翻倍(2026-10-15 用户侧 sidecar OOM 的放大器之一)
      const messages = yield* MessageV2.filterCompactedEffect(input.sessionID)
      const lastUser = messages.findLast((message) => message.info.role === "user")?.info
      const lastAssistant = messages.findLast((message) => message.info.role === "assistant")?.info
      if (!lastUser || lastUser.role !== "user") throw new Error("Compacted context has no user message")
      if (!lastAssistant || lastAssistant.role !== "assistant") throw new Error("Compacted context has no assistant message")
      const agent = yield* agents.get(lastUser.agent)
      if (!agent) throw new Error(`Compacted context agent not found: ${lastUser.agent}`)
      const request = yield* prepareRequest({
        messages,
        lastUser,
        agent,
        session: input.session,
        model: input.model,
        processor: {
          message: lastAssistant,
          observeTool: () => {},
          updateToolCall: () => Effect.succeed(undefined),
          completeToolCall: () => Effect.succeed(undefined),
        },
        onStructuredOutput: () => {},
        dryRun: true,
      })
      const system = Token.estimateValue(request.system)
      const tools = Token.estimateValue(request.activeTools)
      const msgs = Token.estimateValue(request.modelMsgs)
      return { total: system + msgs + tools, system, messages: msgs, tools }
    })

    const dumpCompactionContext = Effect.fn("SessionPrompt.dumpCompactionContext")(function* (input: {
      sessionID: SessionID
      session: Session.Info
      model: Provider.Model
      phase: "before" | "after"
      outcome?: "success" | "failed"
    }) {
      const exit = yield* Effect.gen(function* () {
        const modelLabel = `${input.model.providerID}/${input.model.id}`
        const messages = yield* MessageV2.filterCompactedEffect(input.sessionID)
        const lastUser = messages.findLast((message) => message.info.role === "user")?.info
        const lastAssistant = messages.findLast((message) => message.info.role === "assistant")?.info
        const agent = lastUser?.role === "user" ? yield* agents.get(lastUser.agent) : undefined
        if (!lastUser || lastUser.role !== "user" || !lastAssistant || lastAssistant.role !== "assistant" || !agent) {
          yield* CompactionDebug.dump({
            sessionID: input.sessionID,
            phase: input.phase,
            outcome: input.outcome,
            note: `context not assemblable (lastUser=${lastUser?.role ?? "none"}, lastAssistant=${lastAssistant?.role ?? "none"}, agent=${agent?.name ?? "missing"})`,
            model: modelLabel,
            system: [],
            modelMsgs: [],
            activeTools: {},
          })
          return
        }
        const request = yield* prepareRequest({
          messages,
          lastUser,
          agent,
          session: input.session,
          model: input.model,
          processor: {
            message: lastAssistant,
            observeTool: () => {},
            updateToolCall: () => Effect.succeed(undefined),
            completeToolCall: () => Effect.succeed(undefined),
          },
          onStructuredOutput: () => {},
          dryRun: true,
        })
        yield* CompactionDebug.dump({
          sessionID: input.sessionID,
          phase: input.phase,
          outcome: input.outcome,
          model: modelLabel,
          system: [...(agent.prompt ? [agent.prompt] : SystemPrompt.provider(input.model)), ...request.system],
          modelMsgs: request.modelMsgs,
          activeTools: request.activeTools,
        })
      }).pipe(Effect.exit)
      if (Exit.isSuccess(exit)) return
      const error = Cause.squash(exit.cause)
      yield* elog.warn("compaction debug dump failed", { error })
      yield* CompactionDebug.dump({
        sessionID: input.sessionID,
        phase: input.phase,
        outcome: input.outcome,
        note: `request assembly failed: ${error instanceof Error ? error.message : String(error)}`,
        model: `${input.model.providerID}/${input.model.id}`,
        system: [],
        modelMsgs: [],
        activeTools: {},
      })
    })

    const handleSubtask = Effect.fn("SessionPrompt.handleSubtask")(function* (input: {
      task: MessageV2.SubtaskPart
      model: Provider.Model
      lastUser: MessageV2.User
      sessionID: SessionID
      session: Session.Info
      msgs: MessageV2.WithParts[]
      recoveryPropagate?: boolean
    }) {
      const { task, model, lastUser, sessionID, session, msgs } = input
      const ctx = yield* InstanceState.context
      const promptOps = yield* ops(designTurns.get(lastUser.id))
      const { task: taskTool } = yield* registry.named()
      const inheritedAutoCandidates = task.autoCandidates ?? userAutoCandidates(lastUser)
      const taskAutoCandidates =
        task.model && ModelRouting.isAuto(task.model)
          ? (inheritedAutoCandidates ?? (yield* sessionAutoCandidates(sessionID)))
          : undefined
      const taskAutoCandidatesSnapshot = inheritedAutoCandidates ?? taskAutoCandidates
      const taskModel = task.model
        ? yield* getModel(
            task.model.providerID,
            task.model.modelID,
            sessionID,
            ModelRouting.isAuto(task.model)
              ? {
                  candidates: taskAutoCandidates,
                  modalities: ModelRouting.modalities(msgs),
                  tools: true,
                  inputTokens: Token.estimateValue(msgs),
                  outputTokens: 1024,
                  variant: lastUser.model.variant,
                  seed: undefined,
                }
              : undefined,
            ModelRouting.isAuto(task.model)
              ? `${model.providerID}::${encodeURIComponent(model.id)}`
              : undefined,
            undefined,
            ModelRouting.isAuto(task.model),
          )
        : model
      const assistantMessage: MessageV2.Assistant = yield* sessions.updateMessage({
        id: MessageID.ascending(),
        role: "assistant",
        parentID: lastUser.id,
        sessionID,
        mode: task.agent,
        agent: task.agent,
        variant: lastUser.model.variant,
        path: { cwd: ctx.directory, root: ctx.worktree },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        modelID: taskModel.id,
        providerID: taskModel.providerID,
        time: { created: Date.now() },
      })
      let part: MessageV2.ToolPart = yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: assistantMessage.id,
        sessionID: assistantMessage.sessionID,
        type: "tool",
        callID: ulid(),
        tool: TaskTool.id,
        state: {
          status: "running",
          input: {
            prompt: task.prompt,
            description: task.description,
            subagent_type: task.agent,
            command: task.command,
          },
          time: { start: Date.now() },
        },
      })
      const taskArgs = {
        prompt: task.prompt,
        description: task.description,
        subagent_type: task.agent,
        command: task.command,
      }
      yield* plugin.trigger(
        "tool.execute.before",
        { tool: TaskTool.id, sessionID, callID: part.id },
        { args: taskArgs },
      )

      const taskAgent = yield* agents.get(task.agent)
      if (!taskAgent) {
        const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
        const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Agent not found: "${task.agent}".${hint}` })
        yield* bus.publish(Session.Event.Error, { sessionID, error: error.toObject() })
        throw error
      }

      let error: Error | undefined
      const taskAbort = new AbortController()
      const result = yield* taskTool
        .execute(taskArgs, {
          agent: task.agent,
          messageID: assistantMessage.id,
          sessionID,
          abort: taskAbort.signal,
          callID: part.callID,
          extra: {
            bypassAgentCheck: true,
            promptOps,
            autoCandidates: taskAutoCandidatesSnapshot,
            ...(input.recoveryPropagate === true ? { recoveryPropagate: true } : {}),
          },
          messages: msgs,
          metadata: (val: { title?: string; metadata?: Record<string, any> }) =>
            Effect.gen(function* () {
              part = yield* sessions.updatePart({
                ...part,
                type: "tool",
                state: { ...part.state, ...val },
              } satisfies MessageV2.ToolPart)
            }),
          ask: (req: any) =>
            permission
              .ask({
                ...req,
                sessionID,
                ruleset: Permission.merge(taskAgent.permission, session.permission ?? []),
              })
              .pipe(Effect.orDie),
        })
        .pipe(
          Effect.catchCause((cause) => {
            const defect = Cause.squash(cause)
            error = defect instanceof Error ? defect : new Error(String(defect))
            log.error("subtask execution failed", { error, agent: task.agent, description: task.description })
            return Effect.void
          }),
          Effect.onInterrupt(() =>
            Effect.gen(function* () {
              taskAbort.abort()
              assistantMessage.finish = "tool-calls"
              assistantMessage.time.completed = Date.now()
              yield* sessions.updateMessage(assistantMessage)
              if (part.state.status === "running") {
                yield* sessions.updatePart({
                  ...part,
                  state: {
                    status: "error",
                    error: "Cancelled",
                    time: { start: part.state.time.start, end: Date.now() },
                    metadata: part.state.metadata,
                    input: part.state.input,
                  },
                } satisfies MessageV2.ToolPart)
              }
            }),
          ),
        )

      const attachments = result?.attachments?.map((attachment) => ({
        ...attachment,
        id: PartID.ascending(),
        sessionID,
        messageID: assistantMessage.id,
      }))

      yield* plugin.trigger(
        "tool.execute.after",
        { tool: TaskTool.id, sessionID, callID: part.id, args: taskArgs },
        result,
      )

      assistantMessage.finish = "tool-calls"
      assistantMessage.time.completed = Date.now()
      yield* sessions.updateMessage(assistantMessage)

      if (result && part.state.status === "running") {
        yield* sessions.updatePart({
          ...part,
          state: {
            status: "completed",
            input: part.state.input,
            title: result.title,
            metadata: result.metadata,
            output: result.output,
            attachments,
            time: { ...part.state.time, end: Date.now() },
          },
        } satisfies MessageV2.ToolPart)
      }

      if (!result) {
        yield* sessions.updatePart({
          ...part,
          state: {
            status: "error",
            error: error ? `Tool execution failed: ${error.message}` : "Tool execution failed",
            time: {
              start: part.state.status === "running" ? part.state.time.start : Date.now(),
              end: Date.now(),
            },
            metadata: part.state.status === "pending" ? undefined : part.state.metadata,
            input: part.state.input,
          },
        } satisfies MessageV2.ToolPart)
      }

      if (!task.command || designTurns.get(lastUser.id)?.delivered) return

      const summaryUserMsg: MessageV2.User = {
        id: MessageID.ascending(),
        sessionID,
        role: "user",
        time: { created: Date.now() },
        agent: lastUser.agent,
        model: lastUser.model,
      }
      yield* sessions.updateMessage(summaryUserMsg)
      yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: summaryUserMsg.id,
        sessionID,
        type: "text",
        text: "Summarize the task tool output above and continue with your task.",
        synthetic: true,
      } satisfies MessageV2.TextPart)
    })

    const shellImpl = Effect.fn("SessionPrompt.shellImpl")(function* (input: ShellInput, ready?: Latch.Latch) {
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const markReady = ready ? ready.open.pipe(Effect.asVoid) : Effect.void
          const { msg, part, cwd } = yield* Effect.gen(function* () {
            const ctx = yield* InstanceState.context
            const session = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
            if (session.revert) {
              yield* revert.cleanup(session)
            }
            const agent = yield* agents.get(input.agent)
            if (!agent) {
              const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
              const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
              const error = new NamedError.Unknown({ message: `Agent not found: "${input.agent}".${hint}` })
              yield* bus.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
              throw error
            }
            const model = input.model ?? agent.model ?? (yield* lastModel(input.sessionID))
            const userMsg: MessageV2.User = {
              id: input.messageID ?? MessageID.ascending(),
              sessionID: input.sessionID,
              time: { created: Date.now() },
              role: "user",
              agent: input.agent,
              model: { providerID: model.providerID, modelID: model.modelID },
            }
            yield* sessions.updateMessage(userMsg)
            const userPart: MessageV2.Part = {
              type: "text",
              id: PartID.ascending(),
              messageID: userMsg.id,
              sessionID: input.sessionID,
              text: "The following tool was executed by the user",
              synthetic: true,
            }
            yield* sessions.updatePart(userPart)

            const msg: MessageV2.Assistant = {
              id: MessageID.ascending(),
              sessionID: input.sessionID,
              parentID: userMsg.id,
              mode: input.agent,
              agent: input.agent,
              cost: 0,
              path: { cwd: ctx.directory, root: ctx.worktree },
              time: { created: Date.now() },
              role: "assistant",
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              modelID: model.modelID,
              providerID: model.providerID,
            }
            yield* sessions.updateMessage(msg)
            const callID = ulid()
            const started = Date.now()
            const part: MessageV2.ToolPart = {
              type: "tool",
              id: PartID.ascending(),
              messageID: msg.id,
              sessionID: input.sessionID,
              tool: ShellID.ToolID,
              callID: ulid(),
              state: {
                status: "running",
                time: { start: started },
                input: { command: input.command },
              },
            }
            yield* sessions.updatePart(part)
            EventV2.run(SessionEvent.Shell.Started.Sync, {
              sessionID: input.sessionID,
              timestamp: DateTime.makeUnsafe(started),
              callID,
              command: input.command,
            })
            return { msg, part, cwd: ctx.directory }
          }).pipe(Effect.ensuring(markReady))

          const cfg = yield* config.get()
          const sh = Shell.preferred(cfg.shell)
          const args = Shell.args(sh, input.command, cwd)
          let output = ""
          let aborted = false

          const finish = Effect.uninterruptible(
            Effect.gen(function* () {
              if (aborted) {
                output += "\n\n" + ["<metadata>", "User aborted the command", "</metadata>"].join("\n")
              }
              const completed = Date.now()
              EventV2.run(SessionEvent.Shell.Ended.Sync, {
                sessionID: input.sessionID,
                timestamp: DateTime.makeUnsafe(completed),
                callID: part.callID,
                output,
              })
              if (!msg.time.completed) {
                msg.time.completed = completed
                yield* sessions.updateMessage(msg)
              }
              if (part.state.status === "running") {
                part.state = {
                  status: "completed",
                  time: { ...part.state.time, end: completed },
                  input: part.state.input,
                  title: "",
                  metadata: { output, description: "" },
                  output,
                }
                yield* sessions.updatePart(part)
              }
            }),
          )

          const exit = yield* restore(
            Effect.gen(function* () {
              const shellEnv = yield* plugin.trigger(
                "shell.env",
                { cwd, sessionID: input.sessionID, callID: part.callID },
                { env: {} },
              )
              const cmd = ChildProcess.make(sh, args, {
                cwd,
                extendEnv: true,
                env: { ...shellEnv.env, TERM: "dumb" },
                stdin: "ignore",
                forceKillAfter: "3 seconds",
              })
              const handle = yield* spawner.spawn(cmd)
              yield* Stream.runForEach(Stream.decodeText(handle.all), (chunk) =>
                Effect.gen(function* () {
                  output += chunk
                  if (part.state.status === "running") {
                    part.state.metadata = { output, description: "" }
                    yield* sessions.updatePart(part)
                  }
                }),
              )
              yield* handle.exitCode
            }).pipe(Effect.scoped, Effect.orDie),
          ).pipe(Effect.exit)

          if (Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause) && !Cause.hasDies(exit.cause)) {
            aborted = true
          }
          yield* finish

          if (Exit.isFailure(exit) && !aborted && !Cause.hasInterruptsOnly(exit.cause)) {
            return yield* Effect.failCause(exit.cause)
          }

          return { info: msg, parts: [part] }
        }),
      )
    })

    const AUTO_HEALTH_RECOVERY_TIMEOUT_MS = 1_500
    const selectAuto = Effect.fnUntraced(function* (
      requirements: ModelRouting.Requirements,
      current?: string,
      scope?: string,
    ) {
      return yield* ModelRouting.select(provider, yield* config.get(), requirements, new Set(), current, scope)
    })
    type AutoSelection = Effect.Success<ReturnType<typeof selectAuto>>

    const waitForHealthTasks = (
      checker: ModelStatusHealth.HealthChecker,
      taskIds: readonly string[],
      timeoutMs: number,
      signal: AbortSignal,
    ) => Effect.promise(() => checker.waitForTasks(taskIds, timeoutMs, signal))

    const logAutoHealthRecovery = (input: {
      sessionID: SessionID
      outcome: string
      failure: ModelRouting.RoutingNoCandidates
      reused: number
      started: number
      elapsedMs: number
      selectedCount: number
      sent: number
      scopeChanged: boolean
      healthGeneration: number
    }) => {
      const payload = {
        sessionID: input.sessionID,
        stage: "preselect",
        outcome: input.outcome,
        requestedUnique: input.failure.counts.requestedUnique,
        snapshotCount: input.failure.counts.snapshotCount,
        intersectionCount: input.failure.counts.intersectionCount,
        waitableCount: input.failure.waitable.length,
        attemptedCount: input.failure.counts.attemptedCount,
        passedCount: input.failure.counts.passedCount,
        reasons: input.failure.counts.reasons,
        scopeChanged: input.scopeChanged,
        healthGeneration: input.healthGeneration,
        reused: input.reused,
        started: input.started,
        elapsedMs: input.elapsedMs,
        selectedCount: input.selectedCount,
        sent: input.sent,
      }
      if (input.selectedCount > 0) log.info("auto:health-recovery", payload)
      else log.warn("auto:health-recovery", payload)
    }

    const selectAutoWithHealthRecovery = Effect.fnUntraced(function* (
      sessionID: SessionID,
      requirements: ModelRouting.Requirements,
      current?: string,
    ) {
      const first = yield* selectAuto(requirements, current).pipe(Effect.exit)
      if (Exit.isSuccess(first)) return first.value
      const failure = Cause.squash(first.cause)
      if (!(failure instanceof ModelRouting.RoutingNoCandidates))
        return yield* Effect.fail(failure instanceof Error ? failure : new Error(String(failure)))
      const ctx = yield* InstanceState.context
      if (failure.waitable.length === 0) {
        logAutoHealthRecovery({
          sessionID,
          outcome: "not-recoverable",
          failure,
          reused: 0,
          started: 0,
          elapsedMs: 0,
          selectedCount: 0,
          sent: 0,
          scopeChanged: false,
          healthGeneration: ModelStatus.healthGeneration(ctx),
        })
        return yield* Effect.fail(failure)
      }
      const startedAt = performance.now()
      const deadline = startedAt + AUTO_HEALTH_RECOVERY_TIMEOUT_MS
      const controller = new AbortController()
      const stats = { reused: 0, started: 0 }
      let currentFailure: ModelRouting.RoutingNoCandidates = failure
      let lastError: Error = failure
      let scopeChanged = false
      const kind = ModelRouting.speedKind(requirements.modalities)

      const hasReadyCandidate = () =>
        failure.waitable.some((key) =>
          ModelRouting.healthAccepted(ModelStatus.routingSnapshot(key, ctx, kind)),
        )

      const recovery = Effect.gen(function* () {
        let checker = ModelStatusHealth.getChecker(ctx.directory)
        if (!checker) {
          if (!ModelStatus.enabled(ctx))
            return { type: "failed" as const, outcome: "disabled" as const, error: failure }
          const synced = yield* ModelStatusProviders.syncWith(provider, plugin).pipe(Effect.exit)
          if (Exit.isFailure(synced))
            return { type: "failed" as const, outcome: "no-checker" as const, error: failure }
          checker = synced.value.checker
          if (!checker)
            return { type: "failed" as const, outcome: "no-checker" as const, error: failure }
        }
        let tasks: ModelStatusHealth.RefreshTask[] = []
        let refreshAttempts = 0
        let taskGeneration = 0
        while (true) {
          const generationBefore = ModelStatus.healthGeneration(ctx)
          tasks = yield* Effect.promise(() =>
            checker.refresh({ modelKeys: failure.waitable, exact: true, signal: controller.signal }),
          )
          taskGeneration = tasks.length ? Math.max(...tasks.map((task) => task.generation)) : 0
          stats.reused += tasks.filter((task) => task.reused).length
          stats.started += tasks.filter((task) => !task.reused).length
          if (tasks.length > 0 || hasReadyCandidate()) break
          const generationChanged = ModelStatus.healthGeneration(ctx) !== generationBefore
          if (!generationChanged || controller.signal.aborted || refreshAttempts >= 1) break
          refreshAttempts += 1
        }
        if (!tasks.length && !hasReadyCandidate())
          return { type: "failed" as const, outcome: "unprobeable" as const, error: failure }
        let remaining = tasks.map((task) => task.taskId)
        let taskRefreshes = 0
        while (true) {
          if (hasReadyCandidate()) {
            const attempt = yield* selectAuto(requirements, current, failure.scope).pipe(Effect.exit)
            if (Exit.isSuccess(attempt))
              return { type: "selected" as const, selected: attempt.value }
            const error = Cause.squash(attempt.cause)
            if (error instanceof ModelRouting.RoutingNoCandidates) {
              currentFailure = error
              lastError = error
              if (error.scope !== failure.scope) scopeChanged = true
              if (error.waitable.length === 0)
                return { type: "failed" as const, outcome: "failed" as const, error }
            } else {
              if (error instanceof ModelRouting.RoutingBlocked) scopeChanged = true
              lastError = error instanceof Error ? error : new Error(String(error))
              return { type: "failed" as const, outcome: "failed" as const, error: lastError }
            }
          }
          const stillWaitable = failure.waitable.some((key) =>
            ModelRouting.healthWaitable(ModelStatus.routingSnapshot(key, ctx, kind)),
          )
          if (!stillWaitable)
            return { type: "failed" as const, outcome: "failed" as const, error: lastError }
          if (remaining.length === 0) {
            // The in-flight task may have been replaced by a newer generation. Adopt
            // its replacement once; do not start a fresh probing loop.
            if (taskRefreshes >= 1 || ModelStatus.healthGeneration(ctx) <= taskGeneration)
              return { type: "failed" as const, outcome: "failed" as const, error: lastError }
            taskRefreshes += 1
            const next = yield* Effect.promise(() =>
              checker.refresh({ modelKeys: failure.waitable, exact: true, signal: controller.signal }),
            )
            taskGeneration = next.length ? Math.max(...next.map((task) => task.generation)) : taskGeneration
            stats.reused += next.filter((task) => task.reused).length
            stats.started += next.filter((task) => !task.reused).length
            remaining = next.map((task) => task.taskId)
            if (!remaining.length && !hasReadyCandidate())
              return { type: "failed" as const, outcome: "failed" as const, error: lastError }
            continue
          }
          const budget = deadline - performance.now()
          if (budget <= 0)
            return { type: "failed" as const, outcome: "timeout" as const, error: lastError }
          const waited = yield* waitForHealthTasks(checker, remaining, budget, controller.signal)
          if (waited.aborted)
            return { type: "failed" as const, outcome: "timeout" as const, error: lastError }
          remaining = waited.remaining
          if (waited.timedOut)
            return { type: "failed" as const, outcome: "timeout" as const, error: lastError }
        }
      })

      const outcome = yield* recovery.pipe(
        Effect.ensuring(Effect.sync(() => controller.abort())),
        Effect.timeoutOrElse({
          duration: AUTO_HEALTH_RECOVERY_TIMEOUT_MS,
          orElse: () =>
            Effect.succeed({ type: "failed" as const, outcome: "timeout" as const, error: lastError }),
        }),
      )

      const elapsedMs = Math.round(performance.now() - startedAt)
      if (outcome.type === "selected") {
        logAutoHealthRecovery({
          sessionID,
          outcome: "recovered",
          failure: currentFailure,
          reused: stats.reused,
          started: stats.started,
          elapsedMs,
          selectedCount: 1,
          sent: 0,
          scopeChanged,
          healthGeneration: ModelStatus.healthGeneration(ctx),
        })
        return outcome.selected
      }
      logAutoHealthRecovery({
        sessionID,
        outcome: outcome.outcome,
        failure: currentFailure,
        reused: stats.reused,
        started: stats.started,
        elapsedMs,
        selectedCount: 0,
        sent: 0,
        scopeChanged,
        healthGeneration: ModelStatus.healthGeneration(ctx),
      })
      const stillChecking =
        !(outcome.error instanceof ModelRouting.RoutingBlocked) &&
        currentFailure.waitable.length > 0 &&
        currentFailure.waitable.every(
          (key) => ModelStatus.routingSnapshot(key, ctx, kind).reasonCode === "CHECKING",
        )
      const error =
        stillChecking && (outcome.outcome === "timeout" || outcome.outcome === "failed")
          ? new Error("模型状态仍在检测中，请稍后重试")
          : outcome.error
      return yield* Effect.fail(error)
    })

    const getModel = Effect.fn("SessionPrompt.getModel")(function* (
      providerID: ProviderID,
      modelID: ModelID,
      sessionID: SessionID,
      autoRequirements?: ModelRouting.Requirements,
      current?: string,
      onAutoSelected?: (route: { key: string; scope: string }) => void,
      recoverHealth = false,
    ) {
      if (ModelRouting.isAuto({ providerID, modelID })) {
        const requirements: ModelRouting.Requirements = autoRequirements ?? {
          modalities: new Set(["text"]),
          tools: true,
          inputTokens: 0,
          outputTokens: 1024,
        }
        const selected = yield* (recoverHealth
          ? selectAutoWithHealthRecovery(sessionID, requirements, current)
          : selectAuto(requirements, current)
        ).pipe(
          Effect.tapError((error) => bus.publish(Session.Event.Error, {
            sessionID, error: new NamedError.Unknown({ message: error.message }).toObject(),
          })),
          Effect.orDie,
        )
        onAutoSelected?.({ key: selected.key, scope: selected.scope })
        return selected.model
      }
      const exit = yield* provider.getModel(providerID, modelID).pipe(Effect.exit)
      if (Exit.isSuccess(exit)) return exit.value
      const err = Cause.squash(exit.cause)
      if (Provider.ModelNotFoundError.isInstance(err)) {
        const hint = err.data.suggestions?.length ? ` Did you mean: ${err.data.suggestions.join(", ")}?` : ""
        yield* bus.publish(Session.Event.Error, {
          sessionID,
          error: new NamedError.Unknown({
            message: `Model not found: ${err.data.providerID}/${err.data.modelID}.${hint}`,
          }).toObject(),
        })
      }
      return yield* Effect.failCause(exit.cause)
    })

    const lastModel = Effect.fnUntraced(function* (sessionID: SessionID) {
      const match = yield* sessions.findMessage(sessionID, (m) => m.info.role === "user" && !!m.info.model)
      if (Option.isSome(match) && match.value.info.role === "user") return match.value.info.model
      return yield* provider.defaultModel()
    })

    const sessionAutoCandidates = Effect.fnUntraced(function* (sessionID: SessionID) {
      const match = yield* sessions.findMessage(
        sessionID,
        (m) =>
          m.info.role === "user" &&
          (m.info.model.autoCandidates !== undefined ||
            (ModelRouting.isAuto(m.info.model) && m.info.model.candidates !== undefined)),
      )
      return Option.isSome(match) && match.value.info.role === "user"
        ? (match.value.info.model.autoCandidates ?? match.value.info.model.candidates)
        : undefined
    })

    const withAutoCandidates = Effect.fnUntraced(function* (input: {
      model: { providerID: ProviderID; modelID: ModelID; candidates?: readonly string[]; autoCandidates?: readonly string[] }
      candidates?: readonly string[]
      autoCandidates?: readonly string[]
      fallback: () => Effect.Effect<string[] | undefined>
    }) {
      if (!ModelRouting.isAuto(input.model)) return input.model
      const existing = "candidates" in input.model ? input.model.candidates : undefined
      const existingAuto = "autoCandidates" in input.model ? input.model.autoCandidates : undefined
      const candidates = input.autoCandidates ?? input.candidates ?? existing ?? existingAuto ?? (yield* input.fallback())
      return { ...input.model, candidates: candidates === undefined ? undefined : [...candidates] }
    })

    const createUserMessage = Effect.fn("SessionPrompt.createUserMessage")(function* (
      input: PromptInput,
      isCancelled?: () => Effect.Effect<boolean>,
    ) {
      const agentName = input.agent || (yield* agents.defaultAgent())
      const ag = yield* agents.get(agentName)
      if (!ag) {
        const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
        const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Agent not found: "${agentName}".${hint}` })
        yield* bus.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
        throw error
      }

      const model = yield* withAutoCandidates({
        model: input.model ?? ag.model ?? (yield* lastModel(input.sessionID)),
        autoCandidates: input.autoCandidates,
        fallback: () => sessionAutoCandidates(input.sessionID),
      })
      const autoCandidates =
        input.autoCandidates !== undefined
          ? input.autoCandidates
          : input.model && input.model.candidates !== undefined
            ? input.model.candidates
            : "candidates" in model && model.candidates !== undefined
              ? model.candidates
              : undefined
      const same = ag.model && model.providerID === ag.model.providerID && model.modelID === ag.model.modelID
      const full =
        !input.variant && ag.variant && same
          ? yield* provider.getModel(model.providerID, model.modelID).pipe(Effect.catchDefect(() => Effect.void))
          : undefined
      const variant = input.variant ?? (ag.variant && full?.variants?.[ag.variant] ? ag.variant : undefined)

      const info: MessageV2.User = {
        id: input.messageID ?? MessageID.ascending(),
        role: "user",
        sessionID: input.sessionID,
        time: { created: Date.now() },
        tools: input.tools,
        agent: ag.name,
        model: {
          providerID: model.providerID,
          modelID: model.modelID,
          candidates: "candidates" in model && model.candidates !== undefined ? [...model.candidates] : undefined,
          autoCandidates: autoCandidates === undefined ? undefined : [...autoCandidates],
          variant,
        },
        system: input.system,
        format: input.format,
      }

      // 已取消的旧请求不得继续写入消息或触发插件,避免覆盖/污染下一轮任务
      if (isCancelled && (yield* isCancelled())) return { info, parts: [] as MessageV2.Part[] }

      // 服务端落盘"最近使用模型"(best-effort,见 RecentModel.track 注释):
      // 让 provider.defaultModel() 的 recent 兜底在桌面/Web 环境有真实信号,
      // 定时任务的「默认模型」据此解析为用户实际在用的模型。provideService
      // 复用层内已 yield 的 fsys 实例,不往 prompt 的 Effect 需求里加服务
      yield* RecentModel.track(model).pipe(Effect.provideService(AppFileSystem.Service, fsys))
      const current = Database.use((db) =>
        db
          .select({ agent: SessionTable.agent, model: SessionTable.model })
          .from(SessionTable)
          .where(eq(SessionTable.id, input.sessionID))
          .get(),
      )
      if (current?.agent !== info.agent) {
        EventV2.run(SessionEvent.AgentSwitched.Sync, {
          sessionID: input.sessionID,
          timestamp: DateTime.makeUnsafe(info.time.created),
          agent: info.agent,
        })
      }
      if (
        current?.model?.providerID !== info.model.providerID ||
        current.model.id !== info.model.modelID ||
        current.model.variant !== info.model.variant
      ) {
        EventV2.run(SessionEvent.ModelSwitched.Sync, {
          sessionID: input.sessionID,
          timestamp: DateTime.makeUnsafe(info.time.created),
          model: {
            id: Modelv2.ID.make(info.model.modelID),
            providerID: Modelv2.ProviderID.make(info.model.providerID),
            variant: Modelv2.VariantID.make(info.model.variant ?? "default"),
          },
        })
      }

      yield* Effect.addFinalizer(() => instruction.clear(info.id))

      type Draft<T> = T extends MessageV2.Part ? Omit<T, "id"> & { id?: string } : never
      const assign = (part: Draft<MessageV2.Part>): MessageV2.Part => ({
        ...part,
        id: part.id ? PartID.make(part.id) : PartID.ascending(),
      })

      // Insight 的 chat.message 分治插件在 resolvePart 之后执行；如果等到该钩子才判定，
      // text/plain FilePart 已经被 Read 展开进父上下文。这里仅对包含本地文本 FilePart 的
      // 普通 Insight 轮次前置判定，命中分治后保留原 FilePart 供插件取路径，但跳过正文展开。
      const deferInsightLocalTextReads =
        info.agent === "octo_insight" &&
        info.tools?.task !== false &&
        (yield* Effect.promise(() => shouldDeferInsightLocalTextReads(input.parts)))

      const resolvePart: (part: PromptInput["parts"][number]) => Effect.Effect<Draft<MessageV2.Part>[]> = Effect.fn(
        "SessionPrompt.resolveUserPart",
      )(function* (part) {
        if (part.type === "file") {
          if (deferInsightLocalTextReads && part.mime === "text/plain" && part.url.startsWith("file:")) {
            return [{ ...part, messageID: info.id, sessionID: input.sessionID }]
          }
          if (part.source?.type === "resource") {
            const { clientName, uri } = part.source
            log.info("mcp resource", { clientName, uri, mime: part.mime })
            const pieces: Draft<MessageV2.Part>[] = [
              {
                messageID: info.id,
                sessionID: input.sessionID,
                type: "text",
                synthetic: true,
                text: `Reading MCP resource: ${part.filename} (${uri})`,
              },
            ]
            const exit = yield* mcp.readResource(clientName, uri).pipe(Effect.exit)
            if (Exit.isSuccess(exit)) {
              const content = exit.value
              if (!content) throw new Error(`Resource not found: ${clientName}/${uri}`)
              const items = Array.isArray(content.contents) ? content.contents : [content.contents]
              for (const c of items) {
                if ("text" in c && c.text) {
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: c.text,
                  })
                } else if ("blob" in c && c.blob) {
                  const mime = "mimeType" in c ? c.mimeType : part.mime
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `[Binary content: ${mime}]`,
                  })
                }
              }
              pieces.push({ ...part, messageID: info.id, sessionID: input.sessionID })
            } else {
              const error = Cause.squash(exit.cause)
              log.error("failed to read MCP resource", { error, clientName, uri })
              const message = error instanceof Error ? error.message : String(error)
              pieces.push({
                messageID: info.id,
                sessionID: input.sessionID,
                type: "text",
                synthetic: true,
                text: `Failed to read MCP resource ${part.filename}: ${message}`,
              })
            }
            return pieces
          }
          const url = new URL(part.url)
          switch (url.protocol) {
            case "data:":
              if (part.mime === "text/plain") {
                return [
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Called the Read tool with the following input: ${JSON.stringify({ filePath: part.filename })}`,
                  },
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: decodeDataUrl(part.url),
                  },
                  { ...part, messageID: info.id, sessionID: input.sessionID },
                ]
              }
              break
            case "file:": {
              log.info("file", { mime: part.mime })
              const filepath = fileURLToPath(part.url)
              const mime = (yield* fsys.isDir(filepath)) ? "application/x-directory" : part.mime

              const { read } = yield* registry.named()
              const execRead = (args: Parameters<typeof read.execute>[0], extra?: Tool.Context["extra"]) => {
                const controller = new AbortController()
                return read
                  .execute(args, {
                    sessionID: input.sessionID,
                    abort: controller.signal,
                    agent: input.agent!,
                    messageID: info.id,
                    extra: { bypassCwdCheck: true, ...extra },
                    messages: [],
                    metadata: () => Effect.void,
                    ask: () => Effect.void,
                  })
                  .pipe(Effect.onInterrupt(() => Effect.sync(() => controller.abort())))
              }

              if (mime === "text/plain") {
                let offset: number | undefined
                let limit: number | undefined
                const range = { start: url.searchParams.get("start"), end: url.searchParams.get("end") }
                if (range.start != null) {
                  const filePathURI = part.url.split("?")[0]
                  let start = parseInt(range.start)
                  let end = range.end ? parseInt(range.end) : undefined
                  if (start === end) {
                    const symbols = yield* lsp.documentSymbol(filePathURI).pipe(Effect.catch(() => Effect.succeed([])))
                    for (const symbol of symbols) {
                      let r: LSP.Range | undefined
                      if ("range" in symbol) r = symbol.range
                      else if ("location" in symbol) r = symbol.location.range
                      if (r?.start?.line && r?.start?.line === start) {
                        start = r.start.line
                        end = r?.end?.line ?? start
                        break
                      }
                    }
                  }
                  offset = Math.max(start, 1)
                  if (end) limit = end - (offset - 1)
                }
                const args = { filePath: filepath, offset, limit }
                const pieces: Draft<MessageV2.Part>[] = [
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Called the Read tool with the following input: ${JSON.stringify(args)}`,
                  },
                ]
                const exit = yield* (ModelRouting.isAuto(info.model)
                  ? getModel(info.model.providerID, info.model.modelID, input.sessionID, {
                      candidates: info.model.candidates,
                      modalities: new Set(["text"]),
                      tools: false,
                      inputTokens: 0,
                      outputTokens: 1024,
                      variant: info.model.variant,
                    })
                  : provider.getModel(info.model.providerID, info.model.modelID)
                ).pipe(Effect.flatMap((mdl) => execRead(args, { model: mdl })), Effect.exit)
                if (Exit.isSuccess(exit)) {
                  const result = exit.value
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: result.output,
                  })
                  if (result.attachments?.length) {
                    pieces.push(
                      ...result.attachments.map((a) => ({
                        ...a,
                        synthetic: true,
                        filename: a.filename ?? part.filename,
                        messageID: info.id,
                        sessionID: input.sessionID,
                      })),
                    )
                  } else {
                    pieces.push({ ...part, mime, messageID: info.id, sessionID: input.sessionID })
                  }
                } else {
                  const error = Cause.squash(exit.cause)
                  log.error("failed to read file", { error })
                  const message = error instanceof Error ? error.message : String(error)
                  yield* bus.publish(Session.Event.Error, {
                    sessionID: input.sessionID,
                    error: new NamedError.Unknown({ message }).toObject(),
                  })
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Read tool failed to read ${filepath} with the following error: ${message}`,
                  })
                }
                return pieces
              }

              if (mime === "application/x-directory") {
                const args = { filePath: filepath }
                const exit = yield* execRead(args).pipe(Effect.exit)
                if (Exit.isFailure(exit)) {
                  const error = Cause.squash(exit.cause)
                  log.error("failed to read directory", { error })
                  const message = error instanceof Error ? error.message : String(error)
                  yield* bus.publish(Session.Event.Error, {
                    sessionID: input.sessionID,
                    error: new NamedError.Unknown({ message }).toObject(),
                  })
                  return [
                    {
                      messageID: info.id,
                      sessionID: input.sessionID,
                      type: "text",
                      synthetic: true,
                      text: `Read tool failed to read ${filepath} with the following error: ${message}`,
                    },
                  ]
                }
                return [
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Called the Read tool with the following input: ${JSON.stringify(args)}`,
                  },
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: exit.value.output,
                  },
                  { ...part, mime, messageID: info.id, sessionID: input.sessionID },
                ]
              }

              return [
                {
                  messageID: info.id,
                  sessionID: input.sessionID,
                  type: "text",
                  synthetic: true,
                  text: `Called the Read tool with the following input: {"filePath":"${filepath}"}`,
                },
                {
                  id: part.id,
                  messageID: info.id,
                  sessionID: input.sessionID,
                  type: "file",
                  url:
                    `data:${mime};base64,` +
                    Buffer.from(yield* fsys.readFile(filepath).pipe(Effect.catch(Effect.die))).toString("base64"),
                  mime,
                  filename: part.filename!,
                  source: part.source,
                },
              ]
            }
          }
        }

        if (part.type === "agent") {
          const perm = Permission.evaluate("task", part.name, ag.permission)
          const hint = perm.action === "deny" ? " . Invoked by user; guaranteed to exist." : ""
          return [
            { ...part, messageID: info.id, sessionID: input.sessionID },
            {
              messageID: info.id,
              sessionID: input.sessionID,
              type: "text",
              synthetic: true,
              text:
                " Use the above message and context to generate a prompt and call the task tool with subagent: " +
                part.name +
                hint,
            },
          ]
        }

        if (part.type === "subtask") {
          const { autoCandidates, ...rest } = part
          return [
            {
              ...rest,
              ...(autoCandidates !== undefined ? { autoCandidates: [...autoCandidates] } : {}),
              messageID: info.id,
              sessionID: input.sessionID,
            },
          ]
        }

        return [{ ...part, messageID: info.id, sessionID: input.sessionID }]
      })

      const parts = yield* Effect.forEach(input.parts, resolvePart, { concurrency: "unbounded" }).pipe(
        Effect.map((x) => x.flat().map(assign)),
      )

      if (isCancelled && (yield* isCancelled())) return { info, parts }

      yield* plugin.trigger(
        "chat.message",
        {
          sessionID: input.sessionID,
          agent: input.agent,
          model: input.model,
          messageID: input.messageID,
          variant: input.variant,
        },
        { message: info, parts },
      )

      const parsed = MessageV2.Info.zod.safeParse(info)
      if (!parsed.success) {
        log.error("invalid user message before save", {
          sessionID: input.sessionID,
          messageID: info.id,
          agent: info.agent,
          model: info.model,
          issues: parsed.error.issues,
        })
      }
      parts.forEach((part, index) => {
        const p = MessageV2.Part.zod.safeParse(part)
        if (p.success) return
        log.error("invalid user part before save", {
          sessionID: input.sessionID,
          messageID: info.id,
          partID: part.id,
          partType: part.type,
          index,
          issues: p.error.issues,
          part,
        })
      })

      if (isCancelled && (yield* isCancelled())) return { info, parts }

      yield* sessions.updateMessage(info)
      for (const part of parts) yield* sessions.updatePart(part)

      // 持久化记录用户通过 @ 或 / 激活的技能（前端注入式）。
      // 模型主动调用 skill 工具时由 processor.ts 创建 ToolPart，此处不重复处理。
      for (const skillName of readActivatedSkills(input.extra)) {
        yield* sessions.updatePart({
          id: PartID.ascending(),
          messageID: info.id,
          sessionID: input.sessionID,
          type: "tool",
          tool: "skill",
          callID: PartID.ascending().toString(),
          state: {
            status: "completed",
            input: { name: skillName },
            output: "",
            title: `Loaded skill: ${skillName}`,
            metadata: { name: skillName, source: "user" },
            time: { start: Date.now(), end: Date.now() },
          },
        } satisfies MessageV2.ToolPart)
      }

      const nextPrompt = parts.reduce(
        (result, part) => {
          if (part.type === "text") {
            if (part.synthetic) result.synthetic.push(part.text)
            else result.text.push(part.text)
          }
          if (part.type === "file") {
            result.files.push(
              new FileAttachment({
                uri: part.url,
                mime: part.mime,
                name: part.filename,
                source: part.source
                  ? new Source({
                      start: part.source.text.start,
                      end: part.source.text.end,
                      text: part.source.text.value,
                    })
                  : undefined,
              }),
            )
          }
          if (part.type === "agent") {
            result.agents.push(
              new AgentAttachment({
                name: part.name,
                source: part.source
                  ? new Source({
                      start: part.source.start,
                      end: part.source.end,
                      text: part.source.value,
                    })
                  : undefined,
              }),
            )
          }
          return result
        },
        {
          text: [] as string[],
          files: [] as FileAttachment[],
          agents: [] as AgentAttachment[],
          synthetic: [] as string[],
        },
      )
      // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
      EventV2.run(SessionEvent.Prompted.Sync, {
        sessionID: input.sessionID,
        timestamp: DateTime.makeUnsafe(info.time.created),
        prompt: {
          text: nextPrompt.text.join("\n"),
          files: nextPrompt.files,
          agents: nextPrompt.agents,
        },
      })
      for (const text of nextPrompt.synthetic) {
        // TODO(v2): Temporary dual-write while migrating session messages to v2 events.
        EventV2.run(SessionEvent.Synthetic.Sync, {
          sessionID: input.sessionID,
          timestamp: DateTime.makeUnsafe(info.time.created),
          text,
        })
      }

      return { info, parts }
    }, Effect.scoped)

    const prompt: (input: PromptInput, identity?: SessionRunState.TaskIdentity, cancellationEpoch?: number, design?: DesignContext) => Effect.Effect<MessageV2.WithParts> = Effect.fn("SessionPrompt.prompt")(
      function* (input: PromptInput, identity?: SessionRunState.TaskIdentity, cancellationEpoch?: number, design: DesignContext | undefined = OctoDesignImport.designScope(input.parts)) {
        const epoch = cancellationEpoch ?? (yield* state.cancellationEpoch(input.sessionID))
        const isCancelled = () =>
          Effect.map(state.cancellationEpoch(input.sessionID), (current) => current !== epoch)
        const interaction = readManualInteraction(input.extra)
        const recoveryEligible = readRecoveryEligibility(input.extra)
        const extra = stripManualInteraction(input.extra)
        const session = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
        if (!(yield* isCancelled())) {
          yield* revert.cleanup(session)
        }
        const message = yield* createUserMessage(input, isCancelled)
        if (yield* isCancelled()) return message
        yield* Effect.sync(() => ArtifactStore.begin({
          messageID: message.info.id, sessionID: input.sessionID, directory: session.directory, extra,
        })).pipe(Effect.catchDefect(() => Effect.logWarning("[octo:artifact] turn registration failed")))
        yield* sessions.touch(input.sessionID)
        if (yield* isCancelled()) return message

        // SPEC-INS-029:前端注入式技能激活的事件上报。insight 的 @技能走 synthetic 注入 SKILL.md
        // (SPEC-INS-023 §2.2 的 3b),不调 skill 工具也不走 session.command,服务端因此看不到"技能被激活"
        // —— 两个既有 skill.used 发布点(tool/skill.ts、下方 command 分支)都不触发。故由前端在 extra.skills
        // 里声明本轮激活了哪些技能,事件仍由服务端在权威侧发出(客户端埋点进不了 SSE 事件流)。
        // 落在 createUserMessage 之后(消息已落库,监听方可反查)、noReply 提前返回之前(noReply 只是不跑模型,
        // 技能确实已进上下文)。
        //
        // 这段跑在**全模块公共入口**上(chat / make / studio / pattern / insight 的每一次发送都经过),
        // 故按"旁路观测绝不影响主流程"加双保险:①`readActivatedSkills` 对脏输入静默返回空(见其注释);
        // ②publish 用 catchDefect 兜底——`GlobalBus.emit` 是同步 EventEmitter,某个 SSE 订阅者抛错会
        // 顺着栈冒上来变成 defect,不兜就会让一次正常发送失败。上报失败宁可丢事件,不能丢消息。
        const activated = readActivatedSkills(extra)
        for (const skillName of activated) {
          yield* bus.publish(SkillUsed, { skillName }).pipe(Effect.catchDefect(() => Effect.void))
        }
        if (yield* isCancelled()) return message

        const permissions: Permission.Ruleset = []
        for (const [t, enabled] of Object.entries(input.tools ?? {})) {
          permissions.push({ permission: t, action: enabled ? "allow" : "deny", pattern: "*" })
        }
        if (permissions.length > 0) {
          session.permission = permissions
          yield* sessions.setPermission({ sessionID: session.id, permission: permissions })
        }
        if (yield* isCancelled()) return message

        if (extra && Object.keys(extra).length > 0) sessionExtras.set(input.sessionID, extra)
        const recoveryPropagate =
          message.info.role === "user" &&
          recoveryPropagationAllowed({
            interaction,
            recoveryEligible,
            model: message.info.model,
          })
        if (input.noReply === true) return message
        if (design && !("scope" in design)) {
          designTurns.set(message.info.id, design)
        } else if (!session.parentID) {
          const transfer = OctoDesignImport.isDesignAgent(message.info.agent)
            ? OctoDesignImport.detectTransfer(input.parts, activated, input.format?.type)
            : undefined
          const preview = design && {
            ...design, directory: session.directory, sessionID: session.id, messageID: message.info.id,
            pending: new Map<string, string>(),
            completed: new Set<string>(),
          }
          if (transfer || preview) designTurns.set(message.info.id, { preview, transfer })
        }
        const run = loop({ sessionID: input.sessionID }, identity, interaction, recoveryEligible, recoveryPropagate, epoch)
        const turn = designTurns.get(message.info.id)
        if (!turn) return yield* run
        return yield* run.pipe(Effect.ensuring(Effect.sync(() => {
          if (!session.parentID) turn.titleGate?.openUnsafe()
          designTurns.delete(message.info.id)
        })))
      },
    )

    const lastAssistant = Effect.fnUntraced(function* (sessionID: SessionID) {
      const match = yield* sessions.findMessage(sessionID, (m) => m.info.role !== "user")
      if (Option.isSome(match)) return match.value
      const msgs = yield* sessions.messages({ sessionID, limit: 1 })
      if (msgs.length > 0) return msgs[0]
      throw new Error("Impossible")
    })

    // 手动继续与自动断点重连共用恢复消息，保留隐藏标记与原始用户轮次的关联。
    const injectContinueRecovery = Effect.fn("SessionPrompt.injectContinueRecovery")(function* (
      sessionID: SessionID,
      failure: NonNullable<MessageV2.Assistant["error"]>,
    ) {
      const messages = yield* sessions.messages({ sessionID })
      const lastUser = messages.findLast((message) => message.info.role === "user")
      if (lastUser?.info.role !== "user") return false
      const direct = lastUser.info.agent === "octo_make" || lastUser.info.agent === "octo_insight"
      const rootUserMessageID = MessageV2.recoveryRootUserMessageID({
        sessionID,
        userMessageID: lastUser.info.id,
      })
      const continueMsg = yield* sessions.updateMessage({
        id: MessageID.ascending(),
        role: "user",
        sessionID,
        time: { created: Date.now() },
        agent: lastUser.info.agent,
        model: lastUser.info.model,
      })
      yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: continueMsg.id,
        sessionID,
        type: "text",
        metadata: {
          continue_recovery: true,
          [MessageV2.RECOVERY_ROOT_USER_MESSAGE_ID]: rootUserMessageID,
        },
        synthetic: true,
        text: direct
          ? [
              recoveryNotice(failure),
              "请从中断处直接继续完成用户的原始任务，无需分析或复述中断原因。",
              "保留已有产出和已确认的工具结果，只完成剩余工作。不要仅凭中断记录判断工具执行失败或参数有误。",
              "重新调用工具或派发子代理时，根据原任务和当前状态生成完整、有效的参数。",
              "如果上一步可能已修改文件或执行命令，先检查实际结果。无法确认时，不要重复执行可能产生副作用的操作。",
            ].join("\n")
          : [
              "上一轮生成因以下错误中断：",
              errorMessage(failure),
              "",
              "请先简要分析该错误的原因，结合上下文中已保留的部分产出与已完成的工具调用，从中断处继续完成原任务。",
              "重新调用工具或派发子代理时，必须给出完整且结构正确的参数；中断前的残缺调用参数不可参考，不要沿用其形状。",
            ].join("\n"),
        time: { start: Date.now(), end: Date.now() },
      } satisfies MessageV2.TextPart)
      return true
    })

    // Keep the one-off summary out of the agent loop. Only publish a complete reply.
    const summarizeDesign = Effect.fn("SessionPrompt.summarizeDesign")(function* (
      user: MessageV2.User, last: MessageV2.Assistant, request: string,
    ) {
      const model = yield* provider.getModel(last.providerID, last.modelID)
      const agent = yield* agents.get(user.agent)
      if (!agent) return
      let text = ""
      let usage: ReturnType<typeof Session.getUsage> | undefined
      let complete = false
      yield* llm.stream({
        user: { ...user, system: undefined }, agent: { ...agent, prompt: OctoDesignImport.SUMMARY_SYSTEM_PROMPT },
        model, sessionID: user.sessionID, system: [],
        messages: [{ role: "user", content: request }],
        tools: {}, deferredTools: [], toolChoice: "none", routingDisabled: true, retries: 0,
      }).pipe(Stream.runForEach((event) => {
        if (event.type === "error") return Effect.fail(event.error)
        if (event.type === "text-delta") text += event.text
        if (event.type === "finish-step") usage = Session.getUsage({ model, usage: event.usage, metadata: event.providerMetadata })
        if (event.type === "finish") complete = event.finishReason === "stop"
        return Effect.void
      }))
      return { text: complete ? text.trim() : "", usage }
    }, Effect.timeout("10 seconds"), Effect.catchCause((cause) => Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.void))

    const runLoop: (
      sessionID: SessionID,
      interaction?: "manual",
      recoveryEligible?: boolean,
      recoveryPropagate?: boolean,
    ) => Effect.Effect<MessageV2.WithParts> = Effect.fn("SessionPrompt.run")(
      function* (sessionID: SessionID, interaction?: "manual", recoveryEligible?: boolean, recoveryPropagate?: boolean) {
        const ctx = yield* InstanceState.context
        const slog = elog.with({ sessionID })
        let structured: unknown
        let step = 0
        // 本轮 loop(单次用户消息/手动 compact 触发)内已执行的压缩次数:preflight 的
        // 3 次契约计数,超限后续跑一步回灌的场景(巨型 skill 重读)仍可再压,三次用尽
        // 才诚实拒绝。新一轮用户消息自然重置。
        let compactionAttempts = 0
        // 同轮内流断开的自动续跑次数(断点重连):达到 AUTO_CONTINUE_MAX_ATTEMPTS
        // 后按现状终态,防止坏网络下无限自旋烧 token。
        let autoContinueAttempts = 0
        let autoExplored = false
        const session = yield* sessions.get(sessionID).pipe(Effect.orDie)
        let estimateAfterAutoCompaction: MessageV2.CompactionPart | undefined

        while (true) {
          yield* status.set(sessionID, { type: "busy" })
          yield* slog.info("loop", { step })

          let msgs = yield* MessageV2.filterCompactedEffect(sessionID)

          let lastUser: MessageV2.User | undefined
          let lastAssistant: MessageV2.Assistant | undefined
          let lastFinished: MessageV2.Assistant | undefined
          let tasks: (MessageV2.CompactionPart | MessageV2.SubtaskPart)[] = []
          for (let i = msgs.length - 1; i >= 0; i--) {
            const msg = msgs[i]
            if (!lastUser && msg.info.role === "user") lastUser = msg.info
            if (!lastAssistant && msg.info.role === "assistant") lastAssistant = msg.info
            if (!lastFinished && msg.info.role === "assistant" && msg.info.finish) lastFinished = msg.info
            if (lastUser && lastFinished) break
            const task = msg.parts.filter((part) => part.type === "compaction" || part.type === "subtask")
            if (task && !lastFinished) tasks.push(...task)
          }

          if (!lastUser) throw new Error("No user message found in stream. This should never happen.")

          const lastAssistantMsg = msgs.findLast(
            (msg) => msg.info.role === "assistant" && msg.info.id === lastAssistant?.id,
          )
          // The import belongs to this user turn, including delegated Skill calls.
          const design = designTurns.get(lastUser.id)
          if (step > 0 && design?.delivered && lastAssistantMsg && lastAssistant?.parentID === lastUser.id &&
            OctoDesignImport.hasDeliveredPreview(design, lastAssistantMsg.parts)) {
            const child = sessionID !== design.delivered.sessionID
            const start = Date.now()
            const parts = msgs.find((m) => m.info.id === lastUser.id)?.parts ?? []
            const request = child || OctoDesignImport.canStopDirectly(design)
              ? ""
              : OctoDesignImport.summaryRequest(design, parts)
            const summary = request && !lastAssistant.error ? yield* summarizeDesign(lastUser, lastAssistant, request) : undefined
            const now = Date.now()
            const id = MessageID.ascending()
            yield* sessions.updateMessage({
              id, sessionID, parentID: lastUser.id, role: "assistant",
              agent: lastUser.agent, mode: lastUser.agent, path: lastAssistant.path,
              modelID: lastAssistant.modelID, providerID: lastAssistant.providerID, variant: lastAssistant.variant,
              ...(summary?.usage ?? { cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } }),
              time: { created: start, completed: now }, finish: "stop",
            })
            yield* sessions.updatePart({
              id: PartID.ascending(), messageID: id, sessionID, type: "text",
              text: OctoDesignImport.deliveryText(design, request, summary?.text, child),
              time: { start, end: now },
              metadata: child ? undefined : OctoDesignImport.designPendingMetadata(design.delivered, design.completedChildSessionID, design, parts),
            })
            break
          }
          // Some providers return "stop" even when the assistant message contains tool calls.
          // Keep the loop running so tool results can be sent back to the model.
          // Skip provider-executed tool parts — those were fully handled within the
          // provider's stream (e.g. DWS Agent Platform) and don't need a re-loop.
          // Ignore cleanup-marked interrupted orphans so they don't re-trigger a request.
          const hasToolCalls =
            lastAssistantMsg?.parts.some(
              (part) => part.type === "tool" && !part.metadata?.providerExecuted && !isOrphanedInterruptedTool(part),
            ) ?? false

          if (
            lastAssistant?.finish &&
            !["tool-calls", "unknown"].includes(lastAssistant.finish) &&
            !hasToolCalls &&
            lastUser.time.created <= lastAssistant.time.created
          ) {
            const orphan = lastAssistantMsg?.parts.find(
              (part): part is MessageV2.ToolPart => part.type === "tool" && isOrphanedInterruptedTool(part),
            )
            if (orphan) {
              yield* slog.warn("loop exit with orphaned interrupted tool", {
                messageID: lastAssistant.id,
                tool: orphan.tool,
                callID: orphan.callID,
              })
            }
            yield* slog.info("exiting loop")
            break
          }

          step++
          // 标题任务不再在这里 fork：原位置早于 getModel / agents / insertReminders /
          // updateMessage / processor.create / prepareRequest，标题请求会先于正式 Agent
          // 的本地准备发出并争抢 provider 连接池。改为在 handle.process 之前启动。

          let routingPinnedScope: string | undefined
          const autoSeed =
            ModelRouting.isAuto(lastUser.model) && !lastAssistant && !autoExplored ? sessionID : undefined
          const model = yield* traceStage(
            "loop.getModel",
            { sessionID, step },
            getModel(
              lastUser.model.providerID,
              lastUser.model.modelID,
              sessionID,
              ModelRouting.isAuto(lastUser.model)
                ? {
                    candidates: lastUser.model.candidates,
                    modalities: ModelRouting.modalities(msgs),
                    tools: true,
                    inputTokens: Token.estimateValue(msgs),
                    outputTokens: 1024,
                    variant: lastUser.model.variant,
                    seed: autoSeed,
                  }
                : undefined,
              lastAssistant
                ? `${lastAssistant.providerID}::${encodeURIComponent(lastAssistant.modelID)}`
                : undefined,
              (route) => {
                routingPinnedScope = route.scope
              },
              // 首轮、工具返回后的续跑、压缩续跑共用同一份有限健康恢复。
              true,
            ),
          )
          if (autoSeed) autoExplored = true
          const task = tasks.pop()

          if (task?.type === "subtask") {
            yield* handleSubtask({ task, model, lastUser, sessionID, session, msgs, recoveryPropagate })
            continue
          }

          if (task?.type === "compaction") {
            if (task.auto && !AUTOMATIC_COMPACTION_ENABLED) continue
            compactionAttempts++
            yield* dumpCompactionContext({ sessionID, session, model, phase: "before" })
            // 上下文构成明细(system/tools)供压缩服务做「no-op 跳过」与「地板预检」判定
            const contextTokens = yield* estimateCompactedContext({ sessionID, session, model }).pipe(
              Effect.catchCause((cause) =>
                elog.warn("failed to estimate compacted context", { error: Cause.squash(cause) }).pipe(
                  Effect.as(undefined),
                ),
              ),
            )
            const result = yield* compaction.process({
              messages: msgs,
              parentID: lastUser.id,
              sessionID,
              auto: task.auto,
              overflow: task.overflow,
              contextTokens:
                contextTokens === undefined
                  ? undefined
                  : {
                      system: contextTokens.system,
                      tools: contextTokens.tools,
                      usable: ModelRouting.isAuto(lastUser.model)
                        ? usableContext({ cfg: yield* config.get(), model })
                        : usable({ cfg: yield* config.get(), model }),
                    },
            })
            yield* dumpCompactionContext({
              sessionID,
              session,
              model,
              phase: "after",
              outcome: result === "stop" ? "failed" : "success",
            })
            if (result === "stop") break
            if (!task.auto) {
              if (contextTokens !== undefined) {
                const limit = model.limit.input ?? model.limit.context
                task.estimated_tokens = contextTokens.total
                task.estimated_limit = limit
                task.estimated_provider_id = model.providerID
                task.estimated_model_id = model.id
                yield* sessions.updatePart(task)
                yield* bus.publish(SessionCompaction.Event.Estimated, {
                  sessionID,
                  messageID: task.messageID,
                  tokens: contextTokens.total,
                  limit,
                  providerID: model.providerID,
                  modelID: model.id,
                })
              }
              break
            }
            estimateAfterAutoCompaction = task
            continue
          }

          if (lastFinished && lastFinished.summary !== true) {
            const t = lastFinished.tokens
            log.info("overflow-check", {
              step,
              sessionID,
              input: t.input,
              output: t.output,
              total: t.total,
              cache_read: t.cache.read,
              cache_write: t.cache.write,
              context: model.limit.context,
              output_limit: model.limit.output,
              msgs_count: msgs.length,
            })
          }

          if (
            AUTOMATIC_COMPACTION_ENABLED &&
            lastFinished &&
            lastFinished.summary !== true &&
            lastFinished.providerID === model.providerID &&
            lastFinished.modelID === model.id &&
            (yield* compaction.isOverflow({ tokens: lastFinished.tokens, model }))
          ) {
            // 信号失真放行(compaction_noop 续跑)的重复触发防护:一次性生效 —— 全账已
            // 复核为放得下,紧邻的同证据重复触发跳过一次并消除标记;之后新回灌的内容
            // (如重读巨型 skill)恢复正常压缩判定,preflight 亦按 3 次契约兜底。
            const noopUser = msgs.findLast((message) => message.info.role === "user")
            const noopPart = noopUser?.parts.find(
              (part) => "metadata" in part && part.metadata?.["compaction_noop"] === true,
            )
            if (noopPart && "metadata" in noopPart) {
              yield* sessions.updatePart({
                ...noopPart,
                metadata: { ...noopPart.metadata, compaction_noop: false },
              })
              log.warn("loop-overflow-check skipped after no-op recalculated continue", {
                sessionID,
                reported: lastFinished.tokens.input + lastFinished.tokens.cache.read + lastFinished.tokens.cache.write,
              })
              continue
            }
            yield* compaction.create({ sessionID, agent: lastUser.agent, model: lastUser.model, auto: true })
            continue
          }

          const agent = yield* traceStage("loop.agent", { sessionID, step }, agents.get(lastUser.agent))
          if (!agent) {
            const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
            const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
            const error = new NamedError.Unknown({ message: `Agent not found: "${lastUser.agent}".${hint}` })
            yield* bus.publish(Session.Event.Error, { sessionID, error: error.toObject() })
            throw error
          }
          const maxSteps = agent.steps ?? Infinity
          const isLastStep = step >= maxSteps
          msgs = yield* traceStage(
            "loop.insertReminders",
            { sessionID, step },
            insertReminders({ messages: msgs, agent, session }),
          )

          const msg: MessageV2.Assistant = {
            id: MessageID.ascending(),
            parentID: lastUser.id,
            role: "assistant",
            mode: agent.name,
            agent: agent.name,
            variant: lastUser.model.variant,
            path: { cwd: ctx.directory, root: ctx.worktree },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            modelID: model.id,
            providerID: model.providerID,
            time: { created: Date.now() },
            sessionID,
          }
          yield* traceStage("loop.updateMessage", { sessionID, step }, sessions.updateMessage(msg))
          const handle = yield* traceStage(
            "loop.processorCreate",
            { sessionID, step },
            processor.create({
              assistantMessage: msg,
              sessionID,
              model,
              isDelivered: design?.preview ? () => !!design.delivered : undefined,
            }),
          )

          const outcome: "break" | "continue" | "auto-continue" = yield* Effect.gen(function* () {
            if (step === 1)
              yield* summary.summarize({ sessionID, messageID: lastUser.id }).pipe(Effect.ignore, Effect.forkIn(scope))

            if (step > 1 && lastFinished) {
              for (const m of msgs) {
                if (m.info.role !== "user" || m.info.time.created <= lastFinished.time.created) continue
                for (const p of m.parts) {
                  if (p.type !== "text" || p.ignored || p.synthetic) continue
                  if (!p.text.trim()) continue
                  p.text = [
                    "<system-reminder>",
                    "The user sent the following message:",
                    p.text,
                    "",
                    "Please address this message and continue with your tasks.",
                    "</system-reminder>",
                  ].join("\n")
                }
              }
            }

            const lastUserMsg = msgs.findLast((message) => message.info.role === "user")
            const request = yield* traceStage(
              "loop.prepareRequest",
              { sessionID, step },
              prepareRequest({
                messages: msgs,
                lastUser,
                agent,
                session,
                model,
                processor: handle,
                step,
                recoveryPropagate,
                onStructuredOutput(output) {
                  structured = output
                },
              }),
            )
            yield* MessageDebug.dumpTurn({
              sessionID,
              userID: lastUser.id,
              agent: agent.name,
              model: `${model.providerID}/${model.id}`,
              system: [
                ...(agent.prompt ? [agent.prompt] : SystemPrompt.provider(model)),
                ...request.system,
                ...(lastUser.system ? [lastUser.system] : []),
              ],
              modelMsgs: request.modelMsgs,
              activeTools: request.activeTools,
            })
            if (estimateAfterAutoCompaction) {
              const tokens = Token.estimateValue([request.system, request.modelMsgs, request.activeTools])
              const limit = model.limit.input ?? model.limit.context
              estimateAfterAutoCompaction.estimated_tokens = tokens
              estimateAfterAutoCompaction.estimated_limit = limit
              estimateAfterAutoCompaction.estimated_provider_id = model.providerID
              estimateAfterAutoCompaction.estimated_model_id = model.id
              yield* sessions.updatePart(estimateAfterAutoCompaction)
              yield* bus.publish(SessionCompaction.Event.Estimated, {
                sessionID,
                messageID: estimateAfterAutoCompaction.messageID,
                tokens,
                limit,
                providerID: model.providerID,
                modelID: model.id,
              })
              estimateAfterAutoCompaction = undefined
            }
            // 标题任务等正式模型请求真正发出后再启动（llm.stream 的 onDispatched 信号），
            // 不再靠固定延迟猜测。门闩是 Deferred<boolean>：true=已发出，false=未发出即结束。
            const gate = step === 1 ? yield* Deferred.make<boolean>() : undefined
            if (gate)
              yield* Deferred.await(gate).pipe(
                // 只有主请求真的发出才启动标题；未发出（preflight 拒绝 / 早退 / 异常）
                // 时直接退出，不会去抢主请求的资源。
                Effect.flatMap((dispatched) =>
                  dispatched && !ModelRouting.isAuto(lastUser.model) ? startTitleTask({ session, lastUser, msgs, model }) : Effect.void,
                ),
                Effect.ignore,
                Effect.forkIn(scope),
              )
            const result = yield* traceStage(
              "loop.process",
              { sessionID, step },
              handle.process({
                user: lastUser,
                agent,
                permission: session.permission,
                sessionID,
                parentSessionID: session.parentID,
                interaction,
                recoveryEligible,
                maxStepsSuffix: isLastStep,
                system: request.system,
                messages: [
                  ...request.modelMsgs,
                  ...(isLastStep ? [{ role: "assistant" as const, content: MAX_STEPS }] : []),
                ],
                routingSourceMessages: ModelRouting.isAuto(lastUser.model) ? msgs : undefined,
                routingMessageSourceModel: ModelRouting.isAuto(lastUser.model)
                  ? { providerID: model.providerID, modelID: model.id }
                  : undefined,
                routingMessageSuffix: isLastStep
                  ? [{ role: "assistant" as const, content: MAX_STEPS }]
                  : undefined,
                tools: request.activeTools,
                deferredTools: request.deferredTools,
                model,
                routingPinned: ModelRouting.isAuto(lastUser.model)
                  ? `${model.providerID}::${encodeURIComponent(model.id)}`
                  : undefined,
                routingPinnedScope,
                toolChoice:
                  request.format.type === "json_schema" || request.studioImageGeneration || request.fetchDesign ? "required" : undefined,
                compactionAttempted: compactionAttempts,
                onDispatched: gate
                  ? () => {
                      Deferred.doneUnsafe(gate, Exit.succeed(true))
                    }
                  : undefined,
              }),
            ).pipe(
              // 主请求结束（正常 / 异常 / preflight 拒绝 / 被取消）时关闭门闩并传 false：
              // 等待 Fiber 立即退出，不会挂在 layer scope 上泄漏。
              Effect.ensuring(Effect.sync(() => {
                if (gate) Deferred.doneUnsafe(gate, Exit.succeed(false))
              })),
            )

            // Resolve the Auto title model after the primary call so title does not compete with or outlive failover.
            if (gate && ModelRouting.isAuto(lastUser.model) && (yield* Deferred.await(gate)) && !handle.message.error) {
              const actual =
                handle.message.providerID && handle.message.modelID
                  ? yield* provider
                      .getModel(handle.message.providerID, handle.message.modelID)
                      .pipe(Effect.catch(() => Effect.succeed(model)))
                  : model
              yield* startTitleTask({ session, lastUser, msgs, model: actual })
            }

            // A completed import takes precedence over stream recovery and other loop exits.
            if (design?.delivered) return "continue" as const
            if (structured !== undefined) {
              handle.message.structured = structured
              handle.message.finish = handle.message.finish ?? "stop"
              yield* sessions.updateMessage(handle.message)
              return "break" as const
            }

            const finished = handle.message.finish && !["tool-calls", "unknown"].includes(handle.message.finish)
            if (finished && !handle.message.error) {
              // Surface any content-filter finish (e.g. Anthropic stop_reason:
              // refusal) as an error. These turns may have produced no visible
              // output at all — previously the session went idle silently — or
              // partial text that was cut off by the provider's filter.
              if (handle.message.finish === "content-filter") {
                handle.message.error = new MessageV2.ContentFilterError({
                  message: "The response was blocked by the provider's content filter",
                }).toObject()
                yield* sessions.updateMessage(handle.message)
                yield* bus.publish(Session.Event.Error, { sessionID, error: handle.message.error })
                return "break" as const
              }
              if (request.format.type === "json_schema") {
                handle.message.error = new MessageV2.StructuredOutputError({
                  message: "Model did not produce structured output",
                  retries: 0,
                }).toObject()
                yield* sessions.updateMessage(handle.message)
                return "break" as const
              }
            }

            if (result === "stop") {
              // 流断开后的自动断点重连:可恢复错误(连接重置/超时类,StreamIncomplete/
              // APIError/UnknownError)且非确定性(权限/额度/内容过滤类——isRecoverable
              // 只看错误名,APIError 401 也命中,必须叠加确定性排除,否则会连续注入
              // 恢复消息对不可能成功的请求空转 3 次),且错误轮已有可回放内容(正文/
              // 推理/工具历史)时,不终态退出——注入恢复消息在同轮内续跑。幂等性由回放
              // 层保证:recoverableReplay 把错误轮已产出内容带入下一次请求(工具不重
              // 执行,无内容重复),模型从断点上下文继续。子会话场景下父的 task 工具
              // 仍在等待(runner 未回 idle),恢复对调用方完全透明——父代理不会看到
              // 失败,也就不会重派、不会触发「继续生成」按钮。
              //
              // 与 PR #1363(processor 层 tryContinue 体系)的分工:manual 手动任务
              // 与 recoveryPropagate 资格链已由 tryContinue 在同一请求内恢复,错误轮
              // 不落终态即被消化;这里只兜底 PR 资格体系之外的会话——服务端派发的
              // 子代理(octoagent/insight 分治/DMG 评审)、schedule 定时任务、API 直调
              // 与旧版前端(不发 octoInteraction 标记)、Auto 模型的子会话链
              // (recoveryPropagationAllowed 刻意排除)。这些场景无人在场也无人替它们
              // 点「继续生成」,断流终态等于任务无声丢失,轮次级兜底值得;而 manual
              // 链 PR 已尽力(8-12s 等待)后仍终态,应留给用户决策,不再叠加本层。
              //
              // 空内容断流不在此列:llm 层 failover 已对未吐内容的断流自动重试过,
              // 这里再续会叠加重试;确定性错误维持终态语义,由用户手动决策。
              // 撤销方式:config experimental.autoContinue=false 一键回到
              // 「终态失败+手动继续生成」旧行为(与 compaction.auto 同款开关形态)。
              const failure = handle.message.error
              if (
                failure !== undefined &&
                interaction !== "manual" &&
                recoveryEligible !== true &&
                autoContinueAttempts < AUTO_CONTINUE_MAX_ATTEMPTS &&
                SessionRecovery.isRecoverableAssistantError(failure) &&
                !SessionRecovery.isDeterministicAssistantError(failure) &&
                (yield* config.get()).experimental?.autoContinue !== false
              ) {
                const parts = (yield* sessions.messages({ sessionID })).at(-1)?.parts ?? []
                if (SessionRecovery.hasReplayableContent(parts)) {
                  autoContinueAttempts++
                  const wait = SessionRetry.delay(autoContinueAttempts)
                  yield* slog.info("auto-continue after recoverable stream failure", {
                    sessionID,
                    attempt: autoContinueAttempts,
                    error: failure.name,
                    waitMs: wait,
                  })
                  yield* Effect.sleep(wait)
                  if (yield* injectContinueRecovery(sessionID, failure)) return "auto-continue" as const
                }
              }
              return "break" as const
            }
            if (result === "compact") {
              if (!AUTOMATIC_COMPACTION_ENABLED) return "break" as const
              const overflowTokens =
                handle.message.tokens.input + handle.message.tokens.cache.read + handle.message.tokens.cache.write
              // 信号失真放行(compaction_noop 续跑)的 post-step 重复触发防护:一次性
              // 生效 —— 跳过紧邻的同证据触发一次并消除标记,之后新回灌内容恢复压缩
              // 判定;估算真超限时 preflight 走压缩(3 次契约)。provider 硬拒
              // (halt-overflow,finish 未落)不在此列,仍走 overflow 压缩。
              const noopPart =
                handle.message.finish !== undefined
                  ? lastUserMsg?.parts.find(
                      (part) => "metadata" in part && part.metadata?.["compaction_noop"] === true,
                    )
                  : undefined
              if (noopPart && "metadata" in noopPart) {
                yield* sessions.updatePart({
                  ...noopPart,
                  metadata: { ...noopPart.metadata, compaction_noop: false },
                })
                yield* slog.warn("post-step auto compaction skipped after no-op recalculated continue", {
                  sessionID,
                  reported: overflowTokens,
                })
                return "continue" as const
              }
              yield* compaction.create({
                sessionID,
                agent: lastUser.agent,
                model: lastUser.model,
                auto: true,
                overflow: !handle.message.finish,
              })
            }
            return "continue" as const
          }).pipe(Effect.ensuring(instruction.clear(handle.message.id)))
          if (outcome === "break") break
          // "auto-continue"(流断开的断点重连)与 "continue"(正常步进)同路径:
          // 恢复消息注入与退避已在 process 分支内完成,直接进入下一轮迭代。
          continue
        }

        yield* compaction.prune({ sessionID }).pipe(Effect.ignore, Effect.forkIn(scope))
        return yield* lastAssistant(sessionID)
      },
    )

    const loop: (
      input: LoopInput,
      identity?: SessionRunState.TaskIdentity,
      interaction?: "manual",
      recoveryEligible?: boolean,
      recoveryPropagate?: boolean,
      cancellationEpoch?: number,
    ) => Effect.Effect<MessageV2.WithParts> =
      Effect.fn("SessionPrompt.loop")(function* (
        input: LoopInput,
        identity?: SessionRunState.TaskIdentity,
        interaction?: "manual",
        recoveryEligible?: boolean,
        recoveryPropagate?: boolean,
        cancellationEpoch?: number,
      ) {
        const epoch = cancellationEpoch ?? (yield* state.cancellationEpoch(input.sessionID))
        return yield* state.ensureRunning(
          input.sessionID,
          lastAssistant(input.sessionID),
          runLoop(input.sessionID, interaction, recoveryEligible, recoveryPropagate),
          identity,
          epoch,
        )
      })

    const continueSession = Effect.fn("SessionPrompt.continue")(function* (
      input: { sessionID: SessionID },
      identity?: SessionRunState.TaskIdentity,
      interaction?: "manual",
    ) {
      const epoch = yield* state.cancellationEpoch(input.sessionID)
      // 历史回放会过滤输入阶段的中断占位，且不包含 assistant.info.error。
      // 仅在最后一条 assistant 有错误时补充恢复指令。
      const messages = yield* sessions.messages({ sessionID: input.sessionID })
      const last = messages.at(-1)
      const error = last?.info.role === "assistant" ? last.info.error : undefined
      const lastUser = messages.findLast((message) => message.info.role === "user")
      if (error !== undefined) yield* injectContinueRecovery(input.sessionID, error)
      const recoveryPropagate =
        lastUser !== undefined &&
        lastUser.info.role === "user" &&
        recoveryPropagationAllowed({
          interaction,
          model: lastUser.info.model,
        })
      return yield* loop({ sessionID: input.sessionID }, identity, interaction, false, recoveryPropagate, epoch)
    })

    const shell: (input: ShellInput, identity?: SessionRunState.TaskIdentity) => Effect.Effect<MessageV2.WithParts> =
      Effect.fn("SessionPrompt.shell")(function* (input: ShellInput, identity?: SessionRunState.TaskIdentity) {
        const ready = yield* Latch.make()
        return yield* state.startShell(
          input.sessionID,
          lastAssistant(input.sessionID),
          shellImpl(input, ready),
          ready,
          identity,
        )
      })

    // /make 等客户端走 session.command,无法直接调 session.summarize(TUI/ACP 是特判直接调)。
    // 这里在 commands.get 之前拦截 compact/summarize,按 summarize 路由同样的逻辑触发会话压缩:
    // 清理待撤销消息、解析 model、创建压缩用户消息,再 loop 执行真实摘要。
    const compactCommand = Effect.fn("SessionPrompt.compactCommand")(function* (
      input: CommandInput,
      identity?: SessionRunState.TaskIdentity,
      epoch?: number,
    ) {
      const cancellationEpoch = epoch ?? (yield* state.cancellationEpoch(input.sessionID))
      const session = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
      yield* revert.cleanup(session)
      const msgs = yield* sessions.messages({ sessionID: input.sessionID })
      const defaultAgent = yield* agents.defaultAgent()
      const currentAgent = msgs.findLast((m) => m.info.role === "user")?.info.agent ?? defaultAgent

      const requested = input.model
        ? Provider.parseModel(input.model)
        : yield* lastModel(input.sessionID)
      const resolved = yield* withAutoCandidates({
        model: requested,
        candidates: input.candidates,
        autoCandidates: input.autoCandidates,
        fallback: () => sessionAutoCandidates(input.sessionID),
      })
      const model = {
        ...resolved,
        candidates: resolved.candidates === undefined ? undefined : [...resolved.candidates],
      }
      if (ModelRouting.isAuto(model)) yield* ModelRouting.requireCandidates(model.candidates).pipe(Effect.orDie)

      const trimmedArgs = input.arguments.trim()
      const displayText = trimmedArgs ? `/${input.command} ${trimmedArgs}` : `/${input.command}`

      // 统一生命周期:busy 置位、消息创建、runner 接管、失败回收都在同一个
      // onExit 保护的 Effect 内 —— busy 之后任何失败/中断(set/ create/ loop 启动
      // 阶段)都能回收,接管后调用方中断时 settle 无操作不覆盖任务的 busy。busy
      // 是 gen 内首条语句且先于 compaction.create:SSE 上 busy 事件先于压缩消息
      // 事件到达,客户端渲染压缩 turn 时 active 已为 true,不闪"上下文压缩未完成"
      // 兜底警告(时序根因见 session-command-compact.md)。
      return yield* Effect.gen(function* () {
        yield* status.set(input.sessionID, { type: "busy" })
        yield* compaction.create({
          sessionID: input.sessionID,
          agent: currentAgent,
          model: input.variant === undefined ? model : { ...model, variant: input.variant },
          auto: false,
          message: displayText,
        })
        return yield* loop(
          { sessionID: input.sessionID },
          identity,
          undefined,
          undefined,
          undefined,
          cancellationEpoch,
        )
      }).pipe(
        // 保险丝:create/loop 启动失败(runner 尚未接管生命周期)时回收 busy。走
        // state.settle 原子判定而非无条件置 idle:调用方与 Runner 任务生命周期不
        // 一致(调用方被中断而任务仍在跑)时,这里的无操作保证 busy 的所有权留在
        // 任务手里,由其 onExit 回 idle;runner 从未启动则安全回收,防止 session
        // 永久卡 busy。onExit(而非 onError)保持成功类型不并入 void。
        Effect.onExit((exit) => (Exit.isFailure(exit) ? state.settle(input.sessionID) : Effect.void)),
      )
    })

    const command = Effect.fn("SessionPrompt.command")(function* (
      input: CommandInput,
      identity?: SessionRunState.TaskIdentity,
    ) {
      const epoch = yield* state.cancellationEpoch(input.sessionID)
      yield* elog.info("command", { sessionID: input.sessionID, command: input.command, agent: input.agent })
      if (input.command === "compact" || input.command === "summarize") {
        return yield* compactCommand(input, identity, epoch)
      }
      const cmd = yield* commands.get(input.command)
      if (!cmd) {
        const available = (yield* commands.list()).map((c) => c.name)
        const hint = available.length ? ` Available commands: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Command not found: "${input.command}".${hint}` })
        yield* bus.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
        throw error
      }
      const agentName = cmd.agent ?? input.agent ?? (yield* agents.defaultAgent())

      const raw = input.arguments.match(argsRegex) ?? []
      const args = raw.map((arg) => arg.replace(quoteTrimRegex, ""))
      const templateCommand = yield* Effect.promise(async () => cmd.template)

      const placeholders = templateCommand.match(placeholderRegex) ?? []
      let last = 0
      for (const item of placeholders) {
        const value = Number(item.slice(1))
        if (value > last) last = value
      }

      const withArgs = templateCommand.replaceAll(placeholderRegex, (_, index) => {
        const position = Number(index)
        const argIndex = position - 1
        if (argIndex >= args.length) return ""
        if (position === last) return args.slice(argIndex).join(" ")
        return args[argIndex]
      })
      const usesArgumentsPlaceholder = templateCommand.includes("$ARGUMENTS")
      let template = withArgs.replaceAll("$ARGUMENTS", input.arguments)

      if (placeholders.length === 0 && !usesArgumentsPlaceholder && input.arguments.trim()) {
        template = template + "\n\n" + input.arguments
      }

      const shellMatches = ConfigMarkdown.shell(template)
      if (shellMatches.length > 0) {
        const cfg = yield* config.get()
        const sh = Shell.preferred(cfg.shell)
        const results = yield* Effect.promise(() =>
          Promise.all(
            shellMatches.map(async ([, cmd]) => (await Process.text([cmd], { shell: sh, nothrow: true })).text),
          ),
        )
        let index = 0
        template = template.replace(bashRegex, () => results[index++])
      }
      template = template.trim()

      const requestedModel = yield* Effect.gen(function* () {
        if (cmd.model) return Provider.parseModel(cmd.model)
        if (cmd.agent) {
          const cmdAgent = yield* agents.get(cmd.agent)
          if (cmdAgent?.model) return cmdAgent.model
        }
        if (input.model) return Provider.parseModel(input.model)
        return yield* lastModel(input.sessionID)
      })
      let cachedHistory: { value: string[] | undefined } | undefined
      const historyCandidates = Effect.fnUntraced(function* () {
        if (cachedHistory) return cachedHistory.value
        const value = yield* sessionAutoCandidates(input.sessionID)
        cachedHistory = { value }
        return value
      })
      const taskModel = yield* withAutoCandidates({
        model: requestedModel,
        candidates: input.candidates,
        autoCandidates: input.autoCandidates,
        fallback: historyCandidates,
      })

      yield* getModel(
        taskModel.providerID,
        taskModel.modelID,
        input.sessionID,
        ModelRouting.isAuto(taskModel)
          ? {
              candidates: "candidates" in taskModel ? taskModel.candidates : undefined,
              modalities: new Set(["text"]),
              tools: true,
              inputTokens: 0,
              outputTokens: 1024,
              variant: input.variant,
            }
          : undefined,
      )

      const agent = yield* agents.get(agentName)
      if (!agent) {
        const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
        const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Agent not found: "${agentName}".${hint}` })
        yield* bus.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
        throw error
      }

      // skill 命令的模板注入不走工具调用,若不在此检查,agent 层禁用的 skill 权限会被
      // session.command 绕过(如 octo_make_plan 已 "*" deny,skill 内容仍可整份注入规划会话)
      if (cmd.source === "skill" && Permission.disabled(["skill"], agent.permission).has("skill")) {
        const error = new NamedError.Unknown({
          message: `Skill "${input.command}" is not available for agent "${agentName}".`,
        })
        yield* bus.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
        throw error
      }

      const templateParts = yield* resolvePromptParts(template)
      const isSubtask = (agent.mode === "subagent" && cmd.subtask !== false) || cmd.subtask === true
      const userAgent = isSubtask ? (input.agent ?? (yield* agents.defaultAgent())) : agentName
      const subtaskUserModel = isSubtask
        ? input.model
          ? Provider.parseModel(input.model)
          : yield* lastModel(input.sessionID)
        : taskModel
      const userModel = yield* withAutoCandidates({
        model: subtaskUserModel,
        candidates: input.candidates,
        autoCandidates: input.autoCandidates,
        fallback: historyCandidates,
      })
      const commandAutoCandidates =
        input.autoCandidates !== undefined
          ? input.autoCandidates
          : input.candidates !== undefined
            ? input.candidates
            : ModelRouting.isAuto(userModel) && "candidates" in userModel && userModel.candidates !== undefined
              ? userModel.candidates
              : ModelRouting.isAuto(taskModel) && "candidates" in taskModel && taskModel.candidates !== undefined
                ? taskModel.candidates
                : undefined
      const parts = isSubtask
        ? [
            {
              type: "subtask" as const,
              agent: agent.name,
              description: cmd.description ?? "",
              command: input.command,
              model: { providerID: taskModel.providerID, modelID: taskModel.modelID },
              ...(commandAutoCandidates !== undefined ? { autoCandidates: [...commandAutoCandidates] } : {}),
              prompt: templateParts.find((y) => y.type === "text")?.text ?? "",
            },
          ]
        : [...templateParts, ...(input.parts ?? [])]

      yield* plugin.trigger(
        "command.execute.before",
        { command: input.command, sessionID: input.sessionID, arguments: input.arguments },
        { parts },
      )

      const result = yield* prompt(
        {
          sessionID: input.sessionID,
          messageID: input.messageID,
          model: userModel,
          ...(commandAutoCandidates !== undefined ? { autoCandidates: [...commandAutoCandidates] } : {}),
          agent: userAgent,
          parts,
          variant: input.variant,
          extra: cmd.source === "skill" ? { skills: [input.command] } : undefined,
        },
        identity,
        epoch,
        OctoDesignImport.designScope(input.parts, input.arguments),
      )
      yield* bus.publish(Command.Event.Executed, {
        name: input.command,
        sessionID: input.sessionID,
        arguments: input.arguments,
        messageID: result.info.id,
      })

      // skill 命令的 skill.used 事件已由上面的 extra.skills 在 prompt() 公共入口统一发布；此处再发会双触发
      // （2026-08-13 278550243f 给 command 路径补传 extra 后，两处发布开始同时命中同一轮调用）。

      return result
    })

    return Service.of({
      cancel,
      prompt,
      loop,
      continue: continueSession,
      shell,
      command,
      resolvePromptParts,
    })
  }),
).pipe(Layer.provide(Skill.defaultLayer))

export const defaultLayer = Layer.suspend(() =>
  layer.pipe(
    Layer.provide(SessionRunState.defaultLayer),
    Layer.provide(SessionStatus.defaultLayer),
    Layer.provide(SessionCompaction.defaultLayer),
    Layer.provide(SessionProcessor.defaultLayer),
    Layer.provide(Command.defaultLayer),
    Layer.provide(Permission.defaultLayer),
    Layer.provide(MCP.defaultLayer),
    Layer.provide(LSP.defaultLayer),
    Layer.provide(ToolRegistry.defaultLayer),
    Layer.provide(Truncate.defaultLayer),
    Layer.provide(Provider.defaultLayer),
    Layer.provide(Config.defaultLayer),
    Layer.provide(Instruction.defaultLayer),
    Layer.provide(AppFileSystem.defaultLayer),
    Layer.provide(Plugin.defaultLayer),
    Layer.provide(Session.defaultLayer),
    Layer.provide(SessionRevert.defaultLayer),
    Layer.provide(SessionSummary.defaultLayer),
    Layer.provide(
      Layer.mergeAll(
        Agent.defaultLayer,
        SystemPrompt.defaultLayer,
        LLM.defaultLayer,
        Bus.layer,
        CrossSpawnSpawner.defaultLayer,
      ),
    ),
  ),
)
const ModelRef = Schema.Struct({
  candidates: Schema.optional(Schema.Array(Schema.String)),
  providerID: ProviderID,
  modelID: ModelID,
})

export const PromptInput = Schema.Struct({
  sessionID: SessionID,
  messageID: Schema.optional(MessageID),
  model: Schema.optional(ModelRef),
  autoCandidates: Schema.optional(Schema.Array(Schema.String)),
  agent: Schema.optional(Schema.String),
  noReply: Schema.optional(Schema.Boolean),
  tools: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)).annotate({
    description:
      "@deprecated tools and permissions have been merged, you can set permissions on the session itself now",
  }),
  format: Schema.optional(MessageV2.Format),
  system: Schema.optional(Schema.String),
  variant: Schema.optional(Schema.String),
  extra: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  parts: Schema.Array(
    Schema.Union([
      MessageV2.TextPartInput,
      MessageV2.FilePartInput,
      MessageV2.AgentPartInput,
      MessageV2.SubtaskPartInput,
    ]).annotate({ discriminator: "type" }),
  ),
}).pipe(withStatics((s) => ({ zod: zod(s) })))
export type PromptInput = Schema.Schema.Type<typeof PromptInput>

export class LoopInput extends Schema.Class<LoopInput>("SessionPrompt.LoopInput")({
  sessionID: SessionID,
}) {
  static readonly zod = zod(this)
}

export const ShellInput = Schema.Struct({
  sessionID: SessionID,
  messageID: Schema.optional(MessageID),
  agent: Schema.String,
  model: Schema.optional(ModelRef),
  command: Schema.String,
}).pipe(withStatics((s) => ({ zod: zod(s) })))
export type ShellInput = Schema.Schema.Type<typeof ShellInput>

export const CommandInput = Schema.Struct({
  messageID: Schema.optional(MessageID),
  sessionID: SessionID,
  agent: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  candidates: Schema.optional(Schema.Array(Schema.String)),
  autoCandidates: Schema.optional(Schema.Array(Schema.String)),
  arguments: Schema.String,
  command: Schema.String,
  variant: Schema.optional(Schema.String),
  // Inlined (no identifier annotation) to keep the original SDK output — the
  // PromptInput call site below references FilePartInput by ref via the
  // Schema export in message-v2.ts.
  parts: Schema.optional(
    Schema.Array(
      Schema.Union([
        MessageV2.TextPartInput,
        Schema.Struct({
          id: Schema.optional(PartID),
          type: Schema.Literal("file"),
          mime: Schema.String,
          filename: Schema.optional(Schema.String),
          url: Schema.String,
          source: Schema.optional(MessageV2.FilePartSource),
        }),
      ]).annotate({ discriminator: "type" }),
    ),
  ),
}).pipe(withStatics((s) => ({ zod: zod(s) })))
export type CommandInput = Schema.Schema.Type<typeof CommandInput>

/**
 * SPEC-INS-029:从 `PromptInput.extra` 里读出本轮被前端显式激活的技能名。
 *
 * `extra` 是 `Record<string, unknown>`(前端自由透传),故这里必须运行时校验:非数组、元素非字符串、
 * 空串一律丢弃。**校验失败静默返回空数组、不抛错**——技能事件上报是旁路观测,不该让一次发送失败。
 *
 * @internal Exported for testing
 */
export function readActivatedSkills(extra: PromptInput["extra"]): string[] {
  const raw = (extra as Record<string, unknown> | undefined)?.["skills"]
  if (!Array.isArray(raw)) return []
  return raw.filter((name): name is string => typeof name === "string" && name.length > 0)
}

/**
 * 桌面端手动前台发送的内部来源标识。只接受明确的 "manual"，缺失或非法时沿用旧策略。
 *
 * @internal Exported for testing
 */
export function readManualInteraction(extra: PromptInput["extra"]): "manual" | undefined {
  return (extra as Record<string, unknown> | undefined)?.["octoInteraction"] === "manual" ? "manual" : undefined
}

/** task 链显式传递的直接子会话自动续写资格。 */
export function readRecoveryEligibility(extra: PromptInput["extra"]): boolean {
  return (extra as Record<string, unknown> | undefined)?.["octoRecovery"] === "manual-task"
}

/**
 * 恢复资格只沿已授权的 Make/Insight 手动选模任务链传递。
 * 子会话继承的是 recoveryEligible（而非 interaction），因此两者都要检查；
 * Auto 请求永远不因资格传递改变原有路由策略。
 *
 * @internal Exported for testing
 */
export function recoveryPropagationAllowed(input: {
  interaction?: "manual"
  recoveryEligible?: boolean
  model: { providerID: string; modelID: string }
}): boolean {
  if (input.interaction !== "manual" && input.recoveryEligible !== true) return false
  return !ModelRouting.isAuto(input.model)
}

/**
 * 来源标识只用于传输，不进入工具上下文、ArtifactStore 或持久化字段。
 *
 * @internal Exported for testing
 */
export function stripManualInteraction(extra: PromptInput["extra"]): PromptInput["extra"] {
  if (!extra || (!Object.hasOwn(extra, "octoInteraction") && !Object.hasOwn(extra, "octoRecovery"))) return extra
  const { octoInteraction: _interaction, octoRecovery: _recovery, ...rest } = extra as Record<string, unknown>
  return rest
}

/**
 * 清洗标题模型输出:剥离 thinking 块后取首个非空行,失败返回 undefined。
 *
 * 事件层已丢弃 reasoning-delta,但 openai-compatible 网关(本部署全部 provider)未分离
 * reasoning 时思考会混进 content 文本流,仅靠本函数兜底。处理顺序必须先剥闭合块、再对
 * 残留的开标签删到结尾,否则未闭合规则会误杀闭合块之后的正文。
 *
 * 长度策略不在本函数:超长标题由 ensureTitle 截断到 TITLE_MAX 展示并二次压缩,不再弃用。
 *
 * @internal Exported for testing
 */
export function cleanTitleText(text: string): string | undefined {
  let t = text
  t = t.replace(/<(think|thinking)\s*>([\s\S]*?)<\/\1\s*>/gi, "")
  t = t.replace(/^\s*<\/(think|thinking)\s*>\s*/i, "")
  t = t.replace(/<(think|thinking)\s*>[\s\S]*$/i, "")
  t = t.replace(/```\s*(?:thinking|think)\b[\s\S]*?```/gi, "")
  t = t.replace(/```\s*(?:thinking|think)\b[\s\S]*$/i, "")
  return t
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0)
}

/** @internal Exported for testing */
export function createStructuredOutputTool(input: {
  schema: Record<string, any>
  onSuccess: (output: unknown) => void
}): AITool {
  // Remove $schema property if present (not needed for tool input)
  const { $schema: _, ...toolSchema } = input.schema

  return tool({
    description: STRUCTURED_OUTPUT_DESCRIPTION,
    inputSchema: jsonSchema(toolSchema as JSONSchema7),
    async execute(args) {
      // AI SDK validates args against inputSchema before calling execute()
      input.onSuccess(args)
      return {
        output: "Structured output captured successfully.",
        title: "Structured Output",
        metadata: { valid: true },
      }
    },
    toModelOutput({ output }) {
      return {
        type: "text",
        value: output.output,
      }
    },
  })
}
const bashRegex = /!`([^`]+)`/g
// Match [Image N] as single token, quoted strings, or non-space sequences
const argsRegex = /(?:\[Image\s+\d+\]|"[^"]*"|'[^']*'|[^\s"']+)/gi
const placeholderRegex = /\$(\d+)/g
const quoteTrimRegex = /^["']|["']$/g

export * as SessionPrompt from "./prompt"
