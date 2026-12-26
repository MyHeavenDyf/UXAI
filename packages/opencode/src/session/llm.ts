import { Provider } from "@/provider/provider"
import * as Log from "@opencode-ai/core/util/log"
import { Cause, Context, Effect, Exit, Layer, Record } from "effect"
import * as Stream from "effect/Stream"
import { streamText, wrapLanguageModel, type ModelMessage, type Tool, tool, jsonSchema } from "ai"
import { mergeDeep } from "remeda"
import { GitLabWorkflowLanguageModel } from "gitlab-ai-provider"
import { ProviderTransform } from "@/provider/transform"
import { Config } from "@/config/config"
import { InstanceState } from "@/effect/instance-state"
import type { Agent } from "@/agent/agent"
import { ToolCalls } from "@/tracking/calls"
import { failure } from "@/tracking/call-data"
import { MessageV2 } from "./message-v2"
import { ModelMessageDiagnostics } from "./model-message-diagnostics"
import { Plugin } from "@/plugin"
import { SystemPrompt } from "./system"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Permission } from "@/permission"
import { PermissionID } from "@/permission/schema"
import { Bus } from "@/bus"
import { Wildcard } from "@/util/wildcard"
import { SessionID } from "@/session/schema"
import { Auth } from "@/auth"
import { Installation } from "@/installation"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { EffectBridge } from "@/effect/bridge"
import { Identifier } from "@/id/id"
import { ModelStatus } from "@/model-status/manager"
import type { ModelStatusReason } from "@/model-status/reason"
import * as Option from "effect/Option"
import * as OtelTracer from "@effect/opentelemetry/Tracer"
import { ModelRouting } from "./model-routing"
import { ProviderError } from "@/provider/error"
import { SessionRetry } from "./retry"
import { ModelStatusClassify } from "@/model-status/classify"
import { classifyBusinessError } from "@opencode-ai/core/error-business"
import { StreamIncomplete } from "./stream-incomplete"
import { actualThinkingOff, isOffVariant, resolveAutoVariant } from "./model-variant"
import { modelsApiGeneration } from "@/plugin/model-headers"
import { ModelUsageReport } from "@/model-usage/report"
import { capacity } from "./overflow"

const log = Log.create({ service: "llm" })
export const OUTPUT_TOKEN_MAX = ProviderTransform.OUTPUT_TOKEN_MAX
type Result = Awaited<ReturnType<typeof streamText>>

// Avoid re-instantiating remeda's deep merge types in this hot LLM path; the runtime behavior is still mergeDeep.
const mergeOptions = (target: Record<string, any>, source: Record<string, any> | undefined): Record<string, any> =>
  mergeDeep(target, source ?? {}) as Record<string, any>

function autoRetryStatus(error: unknown, sameModel: boolean) {
  const business = classifyBusinessError(error)
  if (business) {
    if (business.reason === "minute_limit") return "已达到每分钟请求限制，正在等待恢复…"
    if (business.reason === "hourly_limit") return "已达到每小时请求限制，正在等待恢复…"
    if (business.reason === "rate_limit" || business.reason === "concurrency_limit") {
      return "当前请求受到频率限制，正在等待恢复…"
    }
  }
  const extracted = ModelStatusClassify.extract(error)
  const classification = ModelStatusClassify.classify(extracted)
  if (classification.kind === "rate_limited") return "当前请求受到频率限制，正在等待恢复…"
  if (sameModel) return "模型响应较慢，正在重试…"
  return "当前模型繁忙，正在尝试其他可用模型…"
}

export type StreamInput = {
  /** 逻辑请求开始时的授权代次；重试/换模等待后派发前再次校验。 */
  authorizationGeneration?: number
  /** Internal Auto attempt fence; never supplied by the HTTP request. */
  routingAttempt?: ModelRouting.Watchdog
  /** Internal calls that already resolved a concrete model bypass Auto selection. */
  routingDisabled?: boolean
  /** Internal Auto attempt resolved effective variant; null means no variant applies. */
  routingVariant?: string | null
  /** Concrete model already chosen by the prompt preselect for this new task. */
  routingPinned?: string
  routingPinnedScope?: string
  /** Auto 为本候选计算的实际输出上限,最终参数与容量终检必须一致。 */
  routingOutputTokens?: number
  /** Auto 关闭换模时对同一模型重试；健康降级不应阻止有限重试。 */
  routingRetrySame?: boolean
  /** Auto 恢复验证资格；仅当前请求持有，用于通过自身发送前校验。 */
  routingTrialToken?: symbol
  /** Auto 换模时用于按新模型重建 body 消息的原始会话消息。 */
  routingSourceMessages?: MessageV2.WithParts[]
  /** 原始消息按该模型转换;切换模型时才重新转换,避免首轮重复工作。 */
  routingMessageSourceModel?: { providerID: string; modelID: string }
  /** 消息转换之后追加的合成尾部(例如单轮步数上限提示)。 */
  routingMessageSuffix?: ModelMessage[]
  routingOnDispatched?: () => void
  onModelSelected?: (model: Provider.Model, variant?: string) => void
  onRoutingStatus?: (attempt?: number, message?: string, next?: number) => Effect.Effect<void>
  trackingMessageID?: string
  user: MessageV2.User
  sessionID: string
  parentSessionID?: string
  model: Provider.Model
  agent: Agent.Info
  permission?: Permission.Ruleset
  system: string[]
  messages: ModelMessage[]
  small?: boolean
  tools: Record<string, Tool>
  /** 渐进式披露:defer 桶内的工具名(不在 tools 里,经 execute_tool 委托执行)。
   *  DWS 工作流的 sessionPreapprovedTools 按权限规则允许的全量工具计算,缺名单
   *  会让规则允许的 deferred 工具退化为走 approvalHandler 额外询问一次。 */
  deferredTools?: string[]
  retries?: number
  toolChoice?: "auto" | "required" | "none"
  compactionAttempted?: number
  /**
   * 正式模型请求即将发出时调用一次。
   * 标题生成等后台任务靠它确保晚于主请求启动，不再靠固定延迟猜测。
   */
  onDispatched?: () => void
  /**
   * 模型状态追踪：逻辑请求标识与种类。
   *
   * 由 SessionProcessor 传入时，重试由 processor 收敛（retry 时复用同一
   * requestID，结束由 processor 的 cleanup 兜底）；未传入时由 llm 自行收敛。
   * 见 docs/goal/model-status-awareness/DECISIONS.md D-07 / D-08。
   */
  modelRequest?: { requestID: string; kind: ModelStatusReason.RequestKind }
  /**
   * 显式声明请求种类（覆盖推断）。压缩、studio 等辅助请求用它避免把模型标记为
   * “用户正在使用”。见 DECISIONS D-07。
   */
  modelRequestKind?: ModelStatusReason.RequestKind
}

export type StreamRequest = StreamInput & {
  abort: AbortSignal
}

export type Event = Result["fullStream"] extends AsyncIterable<infer T> ? T : never

export interface Interface {
  readonly stream: (input: StreamInput) => Stream.Stream<Event, unknown>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/LLM") {}

const live: Layer.Layer<
  Service,
  never,
  Auth.Service | Config.Service | Provider.Service | Plugin.Service | Permission.Service
> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const auth = yield* Auth.Service
    const config = yield* Config.Service
    const provider = yield* Provider.Service
    const plugin = yield* Plugin.Service
    const perm = yield* Permission.Service

    const run = Effect.fn("LLM.run")(function* (input: StreamRequest) {
      const l = log
        .clone()
        .tag("providerID", input.model.providerID)
        .tag("modelID", input.model.id)
        .tag("session.id", input.sessionID)
        .tag("small", (input.small ?? false).toString())
        .tag("agent", input.agent.name)
        .tag("mode", input.agent.mode)
      l.info("stream", {
        modelID: input.model.id,
        providerID: input.model.providerID,
      })

      const [language, cfg, item, info] = yield* Effect.all(
        [
          provider.getLanguage(input.model),
          config.get(),
          provider.getProvider(input.model.providerID),
          auth.get(input.model.providerID),
        ],
        { concurrency: "unbounded" },
      )

      // TODO: move this to a proper hook
      const isOpenaiOauth = item.id === "openai" && info?.type === "oauth"
      const system: string[] = []
      system.push(
        [
          // use agent prompt otherwise provider prompt
          ...(input.agent.prompt ? [input.agent.prompt] : SystemPrompt.provider(input.model)),
          // any custom prompt passed into this call
          ...input.system,
          // any custom prompt from last user message
          ...(input.user.system ? [input.user.system] : []),
        ]
          .filter((x) => x)
          .join("\n"),
      )

      const header = system[0]
      yield* plugin.trigger(
        "experimental.chat.system.transform",
        { sessionID: input.sessionID, model: input.model },
        { system },
      )
      // rejoin to maintain 2-part structure for caching if header unchanged
      if (system.length > 2 && system[0] === header) {
        const rest = system.slice(1)
        system.length = 0
        system.push(header, rest.join("\n"))
      }

      const auto = ModelRouting.isAuto(input.user.model)
      const variantKey =
        !input.small && input.user.model.variant
          ? auto
            ? input.routingVariant !== undefined
              ? (input.routingVariant ?? undefined)
              : resolveAutoVariant(input.model, input.user.model.variant)
            : input.model.variants && input.user.model.variant in input.model.variants
              ? input.user.model.variant
              : undefined
          : undefined
      const variant = variantKey && input.model.variants ? input.model.variants[variantKey] : {}
      const base = input.small
        ? ProviderTransform.smallOptions(input.model)
        : ProviderTransform.options({
            model: input.model,
            sessionID: input.sessionID,
            providerOptions: item.options,
          })
      const options = mergeOptions(mergeOptions(mergeOptions(base, input.model.options), input.agent.options), variant)
      if (isOpenaiOauth) {
        options.instructions = system.join("\n")
      }

      const isWorkflow = language instanceof GitLabWorkflowLanguageModel
      const source = input.routingSourceMessages
      const sourceModel = input.routingMessageSourceModel
      const rebuilt =
        source &&
        sourceModel &&
        (sourceModel.providerID !== input.model.providerID || sourceModel.modelID !== input.model.id)
          ? [
              ...(yield* MessageV2.toModelMessagesEffect(source, input.model)),
              ...(input.routingMessageSuffix ?? []),
            ]
          : undefined
      const bodyMessages = rebuilt ?? input.messages
      const messages = isOpenaiOauth
        ? bodyMessages
        : isWorkflow
          ? bodyMessages
          : [
              ...system.map(
                (x): ModelMessage => ({
                  role: "system",
                  content: x,
                }),
              ),
              ...bodyMessages,
            ]

      const schemaContext: ModelMessageDiagnostics.DiagnosticContext = {
        sessionID: input.sessionID,
        agent: input.agent.name,
        providerID: input.model.providerID,
        modelID: input.model.id,
      }
      const schemaDefaults = {
        ...schemaContext,
        messageID: "-",
        partID: "-",
        role: "-",
        partType: "-",
        messageIndex: "-",
        contentIndex: "-",
        invalidField: "-",
        expectedType: "-",
        actualType: "-",
      }
      let schemaReported = false
      const reportSchemaError = (error: unknown) => {
        let matched = false
        try {
          if (!ModelMessageDiagnostics.findInvalidPromptError(error)) return false
          matched = true
          if (schemaReported) return true
          schemaReported = true
          if (!ModelMessageDiagnostics.isEnabled()) {
            l.error("[OCTO-DIAG][MODEL-MESSAGE-SCHEMA]", {
              ...schemaDefaults,
              errorName: "AI_InvalidPromptError",
              diagnostic: "disabled",
            })
            return true
          }
          const report = ModelMessageDiagnostics.diagnoseInvalidPrompt(error, messages, schemaContext)
          if (!report) {
            l.error("[OCTO-DIAG][MODEL-MESSAGE-SCHEMA]", {
              ...schemaDefaults,
              errorName: "diagnostic-failed",
              diagnostic: "failed",
            })
            return true
          }
          if (report.issues.length === 0) {
            l.error("[OCTO-DIAG][MODEL-MESSAGE-SCHEMA]", {
              ...schemaDefaults,
              invalidField: "prompt",
              errorName: report.errorName,
              causeChain: report.causeChain,
              issueCount: report.issueCount,
              issuesTruncated: report.issuesTruncated,
              fallbackValidation: report.fallbackValidation,
            })
            return true
          }
          for (const issue of report.issues) {
            l.error("[OCTO-DIAG][MODEL-MESSAGE-SCHEMA]", { ...issue })
          }
          return true
        } catch {
          if (!matched) return false
          try {
            l.error("[OCTO-DIAG][MODEL-MESSAGE-SCHEMA]", {
              ...schemaDefaults,
              errorName: "diagnostic-failed",
              diagnostic: "failed",
            })
          } catch {
            // Never let diagnostics replace the original stream error.
          }
          return true
        }
      }

      const defaultMaxOutputTokens = input.routingOutputTokens ?? ProviderTransform.maxOutputTokens(input.model)
      const params = yield* plugin.trigger(
        "chat.params",
        {
          sessionID: input.sessionID,
          agent: input.agent.name,
          model: input.model,
          provider: item,
          message: input.user,
        },
        {
          temperature: input.model.capabilities.temperature
            ? (input.agent.temperature ?? ProviderTransform.temperature(input.model))
            : undefined,
          topP: input.agent.topP ?? ProviderTransform.topP(input.model),
          topK: ProviderTransform.topK(input.model),
          maxOutputTokens: defaultMaxOutputTokens,
          options,
        },
      )

      const { headers } = yield* plugin.trigger(
        "chat.headers",
        {
          sessionID: input.sessionID,
          agent: input.agent.name,
          model: input.model,
          provider: item,
          message: input.user,
        },
        {
          headers: {},
        },
      )

      const tools = resolveTools(input)
      Object.entries(tools).forEach(([name, value]) => {
        if (!value.execute) return
        const execute = value.execute
        tools[name] = {
          ...value,
          execute: async (...args) => {
            if (input.abort.aborted) {
              const reason = input.abort.reason
              throw reason instanceof Error ? reason : new Error("Tool execution aborted")
            }
            input.routingAttempt?.tool()
            try {
              return await execute(...args)
            } finally {
              input.routingAttempt?.resume()
            }
          },
        }
      })

      // LiteLLM and some Anthropic proxies require the tools parameter to be present
      // when message history contains tool calls, even if no tools are being used.
      // Add a dummy tool that is never called to satisfy this validation.
      // This is enabled for:
      // 1. Providers with "litellm" in their ID or API ID (auto-detected)
      // 2. Providers with explicit "litellmProxy: true" option (opt-in for custom gateways)
      const isLiteLLMProxy =
        item.options?.["litellmProxy"] === true ||
        input.model.providerID.toLowerCase().includes("litellm") ||
        input.model.api.id.toLowerCase().includes("litellm")

      // LiteLLM/Bedrock rejects requests where the message history contains tool
      // calls but no tools param is present. When there are no active tools (e.g.
      // during compaction), inject a stub tool to satisfy the validation requirement.
      // The stub description explicitly tells the model not to call it.
      if (
        (isLiteLLMProxy || input.model.providerID.includes("github-copilot")) &&
        Object.keys(tools).length === 0 &&
        hasToolCalls(bodyMessages)
      ) {
        tools["_noop"] = tool({
          description: "Do not call this tool. It exists only for API compatibility and must never be invoked.",
          inputSchema: jsonSchema({
            type: "object",
            properties: {
              reason: { type: "string", description: "Unused" },
            },
          }),
          execute: async () => ({ output: "", title: "", metadata: {} }),
        })
      }

      // Wire up toolExecutor for DWS workflow models so that tool calls
      // from the workflow service are executed via opencode's tool system
      // and results sent back over the WebSocket.
      if (language instanceof GitLabWorkflowLanguageModel) {
        const workflowModel = language as GitLabWorkflowLanguageModel & {
          sessionID?: string
          sessionPreapprovedTools?: string[]
          approvalHandler?: (approvalTools: { name: string; args: string }[]) => Promise<{ approved: boolean }>
        }
        workflowModel.sessionID = input.sessionID
        workflowModel.systemPrompt = system.join("\n")
        workflowModel.toolExecutor = async (toolName, argsJson, _requestID) => {
          const direct = tools[toolName]
          // 工具被渐进式披露 defer 时不在 tools map 里,经 execute_tool 元工具委托:
          // 权限询问/追踪/截断链路与模型直呼一致。此路径以 _requestID 为 callID 触发
          // 内层 ToolCalls.observe,无对应 part,会产生孤儿 tracking 行,可接受。
          const delegated = direct ? undefined : tools["execute_tool"]
          const t = direct ?? delegated
          if (!t || !t.execute) {
            return { result: "", error: `Unknown tool: ${toolName}` }
          }
          try {
            const args = direct
              ? JSON.parse(argsJson)
              : { tool_name: toolName, params: JSON.parse(argsJson) }
            const result = await t.execute!(args, {
              toolCallId: _requestID,
              messages: bodyMessages,
              abortSignal: input.abort,
            })
            const output = typeof result === "string" ? result : (result?.output ?? JSON.stringify(result))
            return {
              result: output,
              metadata: typeof result === "object" ? result?.metadata : undefined,
              title: typeof result === "object" ? result?.title : undefined,
            }
          } catch (e: any) {
            return { result: "", error: e.message ?? String(e) }
          }
        }

        const ruleset = Permission.merge(input.agent.permission ?? [], input.permission ?? [])
        // deferred 工具不在 tools 里,但同样受同一 ruleset 管辖(委托链内 ctx.ask 按规则判定);
        // 预授权名单并入 deferred 名单,与 flag-off 直传形态的预授权行为对齐。
        workflowModel.sessionPreapprovedTools = [...Object.keys(tools), ...(input.deferredTools ?? [])].filter((name) => {
          const match = ruleset.findLast((rule) => Wildcard.match(name, rule.permission))
          return !match || match.action !== "ask"
        })

        const bridge = yield* EffectBridge.make()
        const approvedToolsForSession = new Set<string>()
        workflowModel.approvalHandler = InstanceState.bind(async (approvalTools) => {
          const uniqueNames = [...new Set(approvalTools.map((t: { name: string }) => t.name))] as string[]
          // Auto-approve tools that were already approved in this session
          // (prevents infinite approval loops for server-side MCP tools)
          if (uniqueNames.every((name) => approvedToolsForSession.has(name))) {
            return { approved: true }
          }

          const id = PermissionID.ascending()
          let unsub: (() => void) | undefined
          try {
            unsub = Bus.subscribe(Permission.Event.Replied, (evt) => {
              if (evt.properties.requestID === id) void evt.properties.reply
            })
            const toolPatterns = approvalTools.map((t: { name: string; args: string }) => {
              try {
                const parsed = JSON.parse(t.args) as Record<string, unknown>
                const title = (parsed?.title ?? parsed?.name ?? "") as string
                return title ? `${t.name}: ${title}` : t.name
              } catch {
                return t.name
              }
            })
            const uniquePatterns = [...new Set(toolPatterns)] as string[]
            await bridge.promise(
              perm.ask({
                id,
                sessionID: SessionID.make(input.sessionID),
                permission: "workflow_tool_approval",
                patterns: uniquePatterns,
                metadata: { tools: approvalTools },
                always: uniquePatterns,
                ruleset: [],
              }),
            )
            for (const name of uniqueNames) approvedToolsForSession.add(name)
            workflowModel.sessionPreapprovedTools = [...(workflowModel.sessionPreapprovedTools ?? []), ...uniqueNames]
            return { approved: true }
          } catch {
            return { approved: false }
          } finally {
            unsub?.()
          }
        })
      }

      const tracer = cfg.experimental?.openTelemetry
        ? Option.getOrUndefined(yield* Effect.serviceOption(OtelTracer.OtelTracer))
        : undefined
      const telemetryTracer = tracer
        ? new Proxy(tracer, {
            get(target, prop, receiver) {
              if (prop !== "startSpan") return Reflect.get(target, prop, receiver)
              return (...args: Parameters<typeof target.startSpan>) => {
                const span = target.startSpan(...args)
                span.setAttribute("session.id", input.sessionID)
                return span
              }
            },
          })
        : undefined

      const opencodeProjectID = input.model.providerID.startsWith("opencode")
        ? (yield* InstanceState.context).project.id
        : undefined
      if (input.routingAttempt) {
        const latest = yield* config.get()
        const finalRequirements = ModelRouting.requirements({
          ...input,
          messages,
          tools,
          system: isOpenaiOauth ? system : [],
        })
        // 插件显式覆盖输出参数时保持固定；否则 routingOutputTokens 只是动态默认值，
        // 最终 system/tools/插件内容变大后允许按统一容量函数再次缩减。
        const pluginOutput = params.maxOutputTokens !== defaultMaxOutputTokens
        const finalBudget = capacity({
          cfg: latest,
          model: input.model,
          inputTokens: finalRequirements.inputTokens,
          requiredOutputTokens: finalRequirements.outputTokens,
          outputTokens: pluginOutput ? params.maxOutputTokens : defaultMaxOutputTokens,
          fixedOutput: pluginOutput,
        })
        const finalOutput = pluginOutput
          ? (params.maxOutputTokens ?? defaultMaxOutputTokens)
          : finalBudget.effectiveOutputTokens
        yield* ModelRouting.validate(
          provider,
          latest,
          finalRequirements,
          `${input.model.providerID}::${encodeURIComponent(input.model.id)}`,
          input.routingAttempt.scope,
          // Dynamic default shrinking must keep its original failure reason (e.g. context) instead of
          // being reclassified as a fixed-output failure by passing the shrunk value back as an override.
          pluginOutput ? (params.maxOutputTokens ?? defaultMaxOutputTokens) : undefined,
          input.routingRetrySame
            ? { ignoreHealth: true, trialToken: input.routingTrialToken }
            : input.routingTrialToken
              ? { trialToken: input.routingTrialToken }
              : undefined,
        )
        if (!pluginOutput && params.maxOutputTokens !== undefined) params.maxOutputTokens = finalOutput
        input.routingAttempt.assert()
        input.routingAttempt.start()
      }
      return streamText({
        onError(event) {
          let reported = false
          try {
            reported = reportSchemaError(event.error)
          } catch {
            // Diagnostics must not affect the original error handling.
          }
          const responseFailure = ProviderError.isResponseProcessingFailure(event.error)
          if (input.routingAttempt) {
            // Response-processing failures are logged once with the real recovery decision at the Auto catch site.
            if (!responseFailure) l.error("auto stream error", { error: event.error })
            return
          }
          if (reported) return
          if (responseFailure) {
            if (!input.modelRequest) {
              ProviderError.logResponseProcessingFailure(event.error, {
                sessionID: input.sessionID,
                messageID: input.trackingMessageID,
                providerID: input.model.providerID,
                modelID: input.model.id,
                routingMode: "manual",
                recoveryDecision: "none",
              })
            }
            return
          }
          l.error("stream error", {
            error: event,
          })
        },
        async experimental_repairToolCall(failed) {
          input.routingAttempt?.assert()
          const lower = failed.toolCall.toolName.toLowerCase()
          if (lower !== failed.toolCall.toolName && tools[lower]) {
            l.info("repairing tool call", {
              tool: failed.toolCall.toolName,
              repaired: lower,
            })
            return {
              ...failed.toolCall,
              toolName: lower,
            }
          }
          if (input.trackingMessageID) {
            const messageID = input.trackingMessageID
            await Effect.runPromise(ToolCalls.safely(() => {
              ToolCalls.start({ messageID, sessionID: input.sessionID, callID: failed.toolCall.toolCallId,
                tool: failed.toolCall.toolName, args: failed.toolCall.input })
              ToolCalls.end(messageID, failed.toolCall.toolCallId, {
                ...failure(failed.error), executionStarted: false, executionStage: "validation",
              })
            }))
          }
          return {
            ...failed.toolCall,
            input: JSON.stringify({
              tool: failed.toolCall.toolName,
              error: failed.error.message,
            }),
            toolName: "invalid",
          }
        },
        temperature: params.temperature,
        topP: params.topP,
        topK: params.topK,
        providerOptions: ProviderTransform.providerOptions(input.model, params.options),
        activeTools: Object.keys(tools).filter((x) => x !== "invalid"),
        tools,
        toolChoice: input.toolChoice,
        maxOutputTokens: params.maxOutputTokens,
        abortSignal: input.abort,
        headers: {
          ...(input.model.providerID.startsWith("opencode")
            ? {
                "x-opencode-project": opencodeProjectID,
                "x-opencode-session": input.sessionID,
                "x-opencode-request": input.user.id,
                "x-opencode-client": Flag.OPENCODE_CLIENT,
                "User-Agent": `opencode/${InstallationVersion}`,
              }
            : {
                "x-session-affinity": input.sessionID,
                ...(input.parentSessionID ? { "x-parent-session-id": input.parentSessionID } : {}),
                "User-Agent": `opencode/${InstallationVersion}`,
              }),
          ...input.model.headers,
          ...headers,
          "enable-keepalive": "true",
        },
        maxRetries: input.retries ?? 0,
        messages,
        model: wrapLanguageModel({
          model: language,
          middleware: [
            {
              specificationVersion: "v3" as const,
              async transformParams(args) {
                if (args.type === "stream") {
                  // @ts-expect-error
                  args.params.prompt = ProviderTransform.message(args.params.prompt, input.model, options)
                }
                return args.params
              },
            },
          ],
        }),
        experimental_telemetry: {
          isEnabled: cfg.experimental?.openTelemetry,
          functionId: "session.llm",
          tracer: telemetryTracer,
          metadata: {
            userId: cfg.username ?? "unknown",
            sessionId: input.sessionID,
          },
        },
      })
    })

    const streamAttempt: Interface["stream"] = (input) =>
      Stream.scoped(
        Stream.unwrap(
          Effect.gen(function* () {
            const ctrl = yield* Effect.acquireRelease(
              Effect.sync(() => new AbortController()),
              (ctrl) => Effect.sync(() => ctrl.abort()),
            )
            if (
              input.authorizationGeneration !== undefined &&
              Auth.authorizationGeneration() !== input.authorizationGeneration
            )
              return Stream.fail(new ModelRouting.LocalInterruption("auth-changed", "模型凭证已变更，请重试"))

            // Auto 由外层 Watchdog 统一监听授权/目录变化；手动请求在各自流上补同样的取消边界。
            if (!input.routingAttempt) {
              yield* Effect.acquireRelease(
                Effect.gen(function* () {
                  const credential = yield* auth
                    .get(input.model.providerID)
                    .pipe(Effect.orElseSucceed(() => undefined))
                  const accountId = credential?.type === "oauth" ? credential.accountId : undefined
                  return Auth.onChange((providerID, change) => {
                    if (
                      !Auth.affectsAuthorization({
                        providerID,
                        selectedProviderID: input.model.providerID,
                        accountId,
                        change,
                      })
                    )
                      return
                    ctrl.abort(new ModelRouting.LocalInterruption("auth-changed", "模型凭证已变更，请重试"))
                  })
                }),
                (off) => Effect.sync(off),
              )
            }

            // 模型状态追踪（DECISIONS D-07 / D-08）。所有采集调用都是同步内存操作，
            // 失败不得影响主请求：ModelStatus 内部对异常做了兜底。
            const instanceCtx = yield* InstanceState.context
            const owned = input.modelRequest === undefined
            const requestID = input.modelRequest?.requestID ?? Identifier.ascending("request")
            const startedAt = Date.now()
            let open = true
            let failureRecorded = false
            let firstToken = false
            let finishSeen = false
            let stepStartedAt = startedAt
            const performanceRequirements = ModelRouting.requirements(input)
            const performanceKind = ModelRouting.speedKind(performanceRequirements.modalities)
            const actualVariant =
              input.routingVariant !== undefined
                ? (input.routingVariant ?? undefined)
                : !input.small &&
                    input.user.model.variant &&
                    input.model.variants?.[input.user.model.variant] !== undefined
                  ? input.user.model.variant
                  : undefined
            const thinkingOff = actualThinkingOff(input.model, actualVariant)
            const performanceEligible =
              performanceKind !== undefined &&
              thinkingOff &&
              performanceRequirements.inputTokens <= 16_000
            // 速度推断用的吞吐数据：只在成功收尾时使用，失败 / 取消不计入样本。
            let outputTokens: number | undefined
            let inputTokens: number | undefined
            let usedTools = false
            let recoveryProgressRecorded = false

            const close = (outcome: "success" | "failed" | "cancelled") => {
              if (!open) return
              open = false
              ModelStatus.track.end(requestID, outcome, instanceCtx, {
                durationMs: Date.now() - startedAt,
                outputTokens,
                kind: performanceKind,
                routingComparable:
                  outcome === "success" &&
                  !usedTools &&
                  inputTokens !== undefined &&
                  inputTokens <= 16_000 &&
                  thinkingOff &&
                  performanceKind !== undefined,
              })
            }
            const fail = (error: unknown) => {
              if (
                failureRecorded ||
                ModelRouting.isLocalWait(error) ||
                ModelRouting.isCloseTimeout(error) ||
                ModelRouting.isRoutingInvalidation(error) ||
                ModelRouting.isRoutingCapacityExhausted(error) ||
                ModelRouting.isRoutingBlocked(error) ||
                ModelRouting.isLocalInterruption(error)
              )
                return
              failureRecorded = true
              ModelStatus.track.attemptFailed(requestID, error, instanceCtx)
              if (owned) close("failed")
            }

            ModelStatus.track.begin(
              {
                requestID,
                sessionID: input.sessionID,
                providerID: input.model.providerID,
                modelID: input.model.id,
                kind: input.modelRequest?.kind ?? inferRequestKind(input),
                speedKind: performanceKind,
                performanceEligible,
              },
              instanceCtx,
            )
            // Processor 管理的逻辑请求不能在这里结束：失败后还要进入 retry/queued，
            // 终态由 SessionProcessor.cleanup 统一收敛。只有 llm 自行管理的请求才由
            // stream scope 的 finalizer 兜底为 cancelled。
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                if (owned) close("cancelled")
              }),
            )

            const result = yield* Effect.onError(
              run({ ...input, abort: input.routingAttempt?.ctrl.signal ?? ctrl.signal }),
              (cause) => Effect.sync(() => fail(Cause.squash(cause))),
            )

            // 主请求已进入 Provider 请求阶段：通知调用方（标题任务据此延后启动）。
            try {
              input.onDispatched?.()
              input.routingOnDispatched?.()
            } catch {
              // 回调异常不得影响主请求。
            }
            ModelStatus.track.sent(requestID, instanceCtx)

            const interrupted = Stream.unwrap(
              Effect.sync(() => {
                const reason = ctrl.signal.aborted ? ctrl.signal.reason : undefined
                return ModelRouting.isLocalInterruption(reason) ? Stream.fail(reason) : Stream.empty
              }),
            )

            return Stream.fromAsyncIterable(
              input.routingAttempt ? input.routingAttempt.events(result.fullStream) : result.fullStream,
              (e) => (e instanceof Error ? e : new Error(String(e))),
            ).pipe(
              Stream.concat(interrupted),
              Stream.tap((event) =>
                Effect.sync(() => {
                  const type = (event as { type?: string }).type
                  if (type === "finish") finishSeen = true
                  if (type === "tool-call") {
                    usedTools = true
                    ModelStatus.track.tool(requestID)
                  }
                  if (!recoveryProgressRecorded) {
                    const text = (event as { text?: unknown }).text
                    const invalidToolCall = (event as { invalid?: boolean }).invalid === true
                    const trustedRecoveryProgress =
                      ((type === "text-delta" || type === "reasoning-delta") &&
                        typeof text === "string" &&
                        text.trim().length > 0) ||
                      (type === "tool-call" && !invalidToolCall)
                    if (trustedRecoveryProgress) {
                      recoveryProgressRecorded = true
                      ModelStatus.track.progress(requestID)
                    }
                  }
                  if (type === "error") {
                    fail((event as { error?: unknown }).error)
                    return
                  }
                  const usage = (event as { usage?: { inputTokens?: number; outputTokens?: number; completionTokens?: number } }).usage
                  if (typeof usage?.inputTokens === "number" && Number.isFinite(usage.inputTokens)) inputTokens = usage.inputTokens
                  const tokens = usage?.outputTokens ?? usage?.completionTokens
                  if (typeof tokens === "number" && Number.isFinite(tokens)) outputTokens = tokens
                  if (type === "start-step") stepStartedAt = Date.now()
                  // 每个成功的 step 对应一次真实模型请求：response.id 即服务端 completion id。
                  if (event.type === "finish-step") {
                    const responseId = event.response.id
                    const totalTokens =
                      typeof event.usage.totalTokens === "number" && Number.isFinite(event.usage.totalTokens)
                        ? event.usage.totalTokens
                        : (event.usage.inputTokens ?? 0) + (event.usage.outputTokens ?? 0)
                    if (responseId.trim()) {
                      ModelUsageReport.reportModelUsage({
                        requestId: responseId.trim(),
                        provider: input.model.providerID,
                        modelId: input.model.id,
                        totalTokens,
                        durationMs: Date.now() - stepStartedAt,
                      })
                    }
                    stepStartedAt = Date.now()
                  }
                  if (firstToken) return
                  // Only non-empty model text establishes real-inference verification.
                  // Tool/network events must not be mistaken for the first model token.
                  const firstOutput = (event as { text?: unknown }).text
                  if (type !== "text-delta" && type !== "reasoning-delta") return
                  if (typeof firstOutput !== "string" || firstOutput.trim().length === 0) return
                  firstToken = true
                  ModelStatus.track.firstToken(requestID, Date.now() - startedAt, instanceCtx)
                }),
              ),
              Stream.onExit((exit) =>
                Effect.sync(() => {
                  if (Exit.isSuccess(exit)) {
                    // A stream that ends without a finish event is not a valid model success.
                    if (!failureRecorded && finishSeen) close("success")
                    return
                  }
                  // 中断（取消 / 提前结束）由 scope finalizer 收敛为 cancelled。
                  if (Cause.hasInterruptsOnly(exit.cause)) return
                  const error = Cause.squash(exit.cause)
                  if (
                    !ModelRouting.isLocalWait(error) &&
                    !ModelRouting.isCloseTimeout(error) &&
                    !ModelRouting.isRoutingInvalidation(error) &&
                    !ModelRouting.isRoutingCapacityExhausted(error) &&
                    !ModelRouting.isRoutingBlocked(error) &&
                    !ModelRouting.isLocalInterruption(error)
                  )
                    fail(error)
                }),
              ),
            )
          }),
        ),
      )

    const stream: Interface["stream"] = (input) => {
      if (input.routingDisabled || !ModelRouting.isAuto(input.user.model) || input.routingAttempt)
        return streamAttempt(input)
      return Stream.scoped(
        Stream.unwrap(
          Effect.gen(function* () {
            const settings = (yield* config.get()).modelRouting
            const attempted = new Set<string>()
            let sent = 0
            let localRetries = 0
            const MAX_LOCAL_RESELECTIONS = 3
            let expectedScope = input.routingPinnedScope
            let req = ModelRouting.requirements(input)
            let incomplete: StreamIncomplete.Observation | undefined
            let incompleteOutcome: StreamIncomplete.Outcome | undefined
            let finishSeen = false
            let emptyResponseRetries = 0
            let pinned = input.routingPinned
            let waitedMs = 0
            let retrySelected:
              | { model: Provider.Model; key: string; scope: string; outputTokens?: number; tier?: number }
              | undefined
            let firstFailure: unknown
            let lastFailure: unknown
            const logicalRequestID = input.modelRequest?.requestID ?? Identifier.ascending("request")
            const attempt = (spent: number): Stream.Stream<Event, unknown> =>
              Stream.unwrap(
                Effect.gen(function* () {
                  const cfg = yield* config.get()
                  const timeout = ModelRouting.autoIdleTimeoutMs(settings)
                  const budget = ModelRouting.autoRecoveryBudget(timeout)
                  if (sent >= ModelRouting.AUTO_MAX_ATTEMPTS || spent >= budget) {
                    if (lastFailure !== undefined) {
                      log.info("auto:exhausted", {
                        sessionID: input.sessionID,
                        requestID: input.modelRequest?.requestID,
                        attempted: attempted.size,
                        sent,
                        spentMs: spent,
                        firstFailure:
                          firstFailure instanceof Error ? firstFailure.message : String(firstFailure),
                        lastFailure: lastFailure instanceof Error ? lastFailure.message : String(lastFailure),
                      })
                      return Stream.fail(lastFailure)
                    }
                    return Stream.fail(new Error("Auto 恢复预算已耗尽，请重试或手动选择模型"))
                  }
                  const sameModelRetry = !!retrySelected
                  const selected =
                    retrySelected ??
                    (yield* Effect.gen(function* () {
                    const selectionReq = pinned ? { ...req, seed: undefined } : req
                    if (attempted.size !== 0 || !pinned)
                      return yield* ModelRouting.select(provider, cfg, selectionReq, attempted, undefined, expectedScope, true)
                    const checked = yield* ModelRouting.validate(
                      provider,
                      cfg,
                      req,
                      pinned,
                      input.routingPinnedScope,
                    ).pipe(Effect.exit)
                    if (Exit.isSuccess(checked)) return checked.value
                    const error = Cause.squash(checked.cause)
                    if (error instanceof ModelRouting.RoutingInvalidated) {
                      if (localRetries >= MAX_LOCAL_RESELECTIONS)
                        return yield* Effect.fail(new Error("Auto 本地重选次数已达上限，请重试或手动选择模型"))
                      localRetries += 1
                      if (error.requirements) req = error.requirements
                      return yield* ModelRouting.select(
                        provider,
                        cfg,
                        pinned ? { ...req, seed: undefined } : req,
                        attempted,
                        undefined,
                        expectedScope,
                        true,
                      )
                    }
                    return yield* Effect.fail(error)
                  }).pipe(
                    Effect.catch((error) => {
                      // 已发送过真实请求后即使候选耗尽，也保留原始故障供上层诊断；
                      // 权限/范围变更等新错误仍优先暴露。
                      if (
                        sent > 0 &&
                        lastFailure !== undefined &&
                        (error instanceof ModelRouting.RoutingNoCandidates ||
                          error instanceof ModelRouting.RoutingInferenceCooling)
                      )
                        return Effect.fail(lastFailure)
                      return Effect.fail(error)
                    }),
                  ))
                  retrySelected = undefined
                  expectedScope = selected.scope
                  const ctx = yield* InstanceState.context
                  const generation = modelsApiGeneration()
                  const credential = yield* auth
                    .get(selected.model.providerID)
                    .pipe(Effect.orElseSucceed(() => undefined))
                  const lease = ModelStatus.acquireRouting(selected.key, ctx, {
                    ignoreInference: sameModelRetry,
                    scope: selected.scope,
                  })
                  if (!lease) {
                    attempted.add(selected.key)
                    if (localRetries >= MAX_LOCAL_RESELECTIONS)
                      return Stream.fail(new Error("Auto 候选模型暂不可用，请重试或手动选择模型"))
                    localRetries += 1
                    return attempt(spent)
                  }
                  attempted.add(selected.key)
                  const trialToken = lease.trialToken
                  let resources: {
                    ctrl?: AbortController
                    watchdog?: ModelRouting.Watchdog
                    offAuth?: () => void
                  } = {}
                  let cleaned = false
                  const cleanup = () => {
                    if (cleaned) return
                    cleaned = true
                    resources.ctrl?.abort()
                    resources.watchdog?.dispose()
                    resources.offAuth?.()
                  }
                  try {
                  const ctrl = new AbortController()
                  resources.ctrl = ctrl
                  const watchdog = new ModelRouting.Watchdog(
                    Math.min(timeout, budget - spent),
                    ctrl,
                    () => modelsApiGeneration() === generation,
                    selected.scope,
                    undefined,
                    timeout,
                  )
                  resources.watchdog = watchdog
                  const accountId = credential?.type === "oauth" ? credential.accountId : undefined
                  const offAuth = Auth.onChange((providerID, change) => {
                    if (
                      !Auth.affectsAuthorization({
                        providerID,
                        selectedProviderID: selected.model.providerID,
                        accountId,
                        change,
                      })
                    )
                      return
                    ctrl.abort(new ModelRouting.LocalInterruption("auth-changed", "模型凭证已变更，请重试"))
                  })
                  resources.offAuth = offAuth
                  const started = performance.now()
                  const effectiveVariant = resolveAutoVariant(selected.model, input.user.model.variant)
                  if (isOffVariant(input.user.model.variant) && effectiveVariant === undefined && selected.model.capabilities.reasoning) {
                    log.warn("auto:off-unavailable", {
                      sessionID: input.sessionID,
                      attempt: attempted.size,
                      model: selected.key,
                      requested: input.user.model.variant,
                      effective: "model-default",
                    })
                  }
                  input.onModelSelected?.(selected.model, effectiveVariant)
                  if (sent > 0 && input.onRoutingStatus) {
                    yield* input.onRoutingStatus(sent + 1, autoRetryStatus(lastFailure, sameModelRetry)).pipe(
                      Effect.onExit((exit) => {
                        if (Exit.isSuccess(exit)) return Effect.void
                        return Effect.sync(() => {
                          cleanup()
                          lease.release(false)
                        })
                      }),
                    )
                  }
                  let progressed = false
                  let dispatched = false
                  finishSeen = false
                  log.info("auto:selected", {
                    sessionID: input.sessionID,
                    requestID: logicalRequestID,
                    attempt: attempted.size,
                    tier: selected.tier,
                    model: selected.key,
                    candidateCount: req.candidates?.length ?? 0,
                    attemptedCount: attempted.size,
                    recoveryTrial: trialToken !== undefined,
                    sameModelRetry,
                  })
                    return streamAttempt({
                      ...input,
                      model: selected.model,
                    retries: 0,
                    routingAttempt: watchdog,
                    routingVariant: effectiveVariant ?? null,
                    routingOutputTokens: selected.outputTokens,
                    routingRetrySame: sameModelRetry,
                    routingTrialToken: trialToken,
                    routingOnDispatched: () => {
                      sent += 1
                      dispatched = true
                    },
                  }).pipe(
                    Stream.tap((event) => {
                      if (event.type === "finish") finishSeen = true
                      if (progressed || !ModelRouting.isProgress(event)) return Effect.void
                      progressed = true
                      return input.onRoutingStatus?.() ?? Effect.void
                    }),
                    Stream.onExit((exit) =>
                      Effect.sync(() =>
                        lease.release(
                          Exit.isFailure(exit) &&
                            !(Cause.squash(exit.cause) instanceof ModelRouting.IdleTimeout) &&
                            ModelRouting.recoverable(Cause.squash(exit.cause)) &&
                            settings?.failoverEnabled !== false,
                        ),
                      ),
                    ),
                    Stream.ensuring(
                      Effect.sync(() => {
                        cleanup()
                        lease.release()
                      }),
                    ),
                    Stream.catchCause((cause) => {
                      const error = Cause.squash(cause)
                      const idleTimeout =
                        error instanceof ModelRouting.IdleTimeout &&
                        !watchdog.committed &&
                        !Cause.hasInterrupts(cause) &&
                        dispatched
                      const inferenceFailure = idleTimeout
                        ? ModelStatus.recordInferenceTimeout(selected.key, logicalRequestID, ctx)
                        : undefined
                      const elapsed = performance.now() - started
                      const consumed = spent + elapsed
                      const streamIncomplete = ProviderError.isStreamIncomplete(error)
                      const responseFailure = ProviderError.responseProcessingFailure(error)
                      const recoverable = ModelRouting.recoverable(error)
                      const maxDispatches = ModelRouting.autoMaxDispatches(error)
                      const budgetExhausted = sent >= ModelRouting.AUTO_MAX_ATTEMPTS || consumed >= budget
                      const emptyExhausted =
                        responseFailure?.category === "empty_response" && emptyResponseRetries >= 1
                      if (streamIncomplete) {
                        incomplete = {
                          sessionID: input.sessionID,
                          messageID: input.trackingMessageID ?? "-",
                          requestID: input.modelRequest?.requestID ?? "-",
                          providerID: selected.model.providerID,
                          modelID: selected.model.id,
                          firstContent: watchdog.progress.firstContent,
                          finishStep: watchdog.progress.finishStep,
                          finish: watchdog.progress.finish,
                          finishEvent: watchdog.progress.finishEvent,
                          toolState: watchdog.progress.toolState,
                          committed: watchdog.progress.committed,
                          exceptionType: StreamIncomplete.errorType(error),
                        }
                        if (Cause.hasInterrupts(cause))
                          incompleteOutcome = { retrying: false, recoveryResult: "cancelled" }
                        else if (watchdog.committed)
                          incompleteOutcome = { retrying: false, recoveryResult: "blocked_progress" }
                        else if (settings?.failoverEnabled === false)
                          incompleteOutcome = { retrying: false, recoveryResult: "failover_disabled" }
                        else if (!recoverable)
                          incompleteOutcome = { retrying: false, recoveryResult: "not_recoverable" }
                        else if (sent >= maxDispatches || consumed >= budget)
                          incompleteOutcome = { retrying: false, recoveryResult: "failover_exhausted" }
                        else incompleteOutcome = { retrying: true, recoveryResult: "failover" }
                      }
                      log.info("auto:ended", {
                        sessionID: input.sessionID,
                        requestID: input.modelRequest?.requestID,
                        attempt: attempted.size,
                        model: selected.key,
                        reason: error instanceof ModelRouting.IdleTimeout ? "idle-timeout" : "failed",
                        elapsedMs: elapsed,
                        spentMs: consumed,
                        phase: watchdog.phase,
                        lastEventType: watchdog.lastEventType,
                        effectiveWaitMs: watchdog.waited,
                        timeoutMs: watchdog.timeoutMs,
                        configuredTimeoutMs: watchdog.fullTimeout,
                        pausedMs: watchdog.pausedMs,
                        committed: watchdog.committed,
                        dispatched,
                        recoveryTrial: trialToken !== undefined,
                        ...(responseFailure ? { failureCategory: responseFailure.category } : {}),
                        ...(inferenceFailure ? { inferenceFailureCount: inferenceFailure.failureCount } : {}),
                      })
                      if (responseFailure) {
                        const decision = Cause.hasInterrupts(cause)
                          ? "cancelled"
                          : watchdog.committed
                            ? "blocked_progress"
                            : error instanceof ModelRouting.RoutingInvalidated
                              ? "reselect"
                              : settings?.failoverEnabled === false
                                ? "failover_disabled"
                                : !recoverable
                                  ? "not_recoverable"
                                  : emptyExhausted
                                    ? "empty_response_exhausted"
                                    : sent >= maxDispatches || consumed >= budget
                                      ? "failover_exhausted"
                                      : "failover"
                        ProviderError.logResponseProcessingFailure(error, {
                          sessionID: input.sessionID,
                          messageID: input.trackingMessageID,
                          requestID: input.modelRequest?.requestID,
                          providerID: selected.model.providerID,
                          modelID: selected.model.id,
                          routingMode: "auto",
                          attempt: attempted.size,
                          elapsedMs: elapsed,
                          firstChunkReceived: watchdog.progress.firstContent,
                          recoveryDecision: decision,
                        })
                      }
                      // Interrupts, committed parts and executed tools never enter a new attempt.
                      if (Cause.hasInterrupts(cause) || watchdog.committed) return Stream.failCause(cause)
                      if (error instanceof ModelRouting.RoutingInvalidated) {
                        if (localRetries >= MAX_LOCAL_RESELECTIONS)
                          return Stream.fail(new Error("Auto 本地重选次数已达上限，请重试或手动选择模型"))
                        localRetries += 1
                        if (error.requirements) req = error.requirements
                        return attempt(consumed)
                      }
                      if (!recoverable) return Stream.failCause(cause)
                      if (sent >= maxDispatches || budgetExhausted) return Stream.failCause(cause)
                      if (responseFailure) {
                        if (emptyExhausted || budgetExhausted) return Stream.failCause(cause)
                        if (responseFailure.category === "empty_response") emptyResponseRetries += 1
                      }
                      if (settings?.failoverEnabled === false) {
                        retrySelected = selected
                        const wait = SessionRetry.delay(
                          sent,
                          error && typeof error === "object"
                            ? (error as {
                                data?: { responseHeaders?: Record<string, string> }
                                responseHeaders?: Record<string, string>
                              })
                            : undefined,
                        )
                        if (waitedMs + wait > SessionRetry.MAX_CUMULATIVE_BACKOFF_MS) return Stream.failCause(cause)
                        waitedMs += wait
                        const status =
                          wait > 0 && input.onRoutingStatus
                            ? input.onRoutingStatus(sent + 1, autoRetryStatus(error, true), Date.now() + wait)
                            : undefined
                        firstFailure = firstFailure ?? error
                        lastFailure = error
                        return Stream.unwrap(
                          Effect.gen(function* () {
                            if (status) yield* status
                            yield* Effect.sleep(wait)
                            return attempt(consumed)
                          }),
                        )
                      }
                      firstFailure = firstFailure ?? error
                      lastFailure = error
                      return attempt(consumed)
                    }),
                  )
                  } catch (error) {
                    cleanup()
                    lease.release(false)
                    throw error
                  }
                }),
              )
            return attempt(0).pipe(
              Stream.ensuring(
                Effect.sync(() => {
                  ModelStatus.releaseInferenceRequest(logicalRequestID)
                }),
              ),
              Stream.onExit((exit) =>
                Effect.sync(() => {
                  if (!incomplete) return
                  const outcome = incompleteOutcome ?? { retrying: false, recoveryResult: "unknown" }
                  let recoveryResult = outcome.recoveryResult
                  if (Exit.isSuccess(exit)) {
                    if (outcome.retrying) recoveryResult = finishSeen ? "recovered" : "unconfirmed"
                  } else if (Cause.hasInterruptsOnly(exit.cause)) {
                    recoveryResult = "cancelled"
                  } else if (outcome.retrying) {
                    recoveryResult = "failed"
                  }
                  StreamIncomplete.log(log, incomplete, { retrying: outcome.retrying, recoveryResult })
                  incomplete = undefined
                  incompleteOutcome = undefined
                }),
              ),
            )
          }),
        ),
      )
    }

    return Service.of({ stream })
  }),
)

export const layer = live.pipe(Layer.provide(Permission.defaultLayer))

export const defaultLayer = Layer.suspend(() =>
  layer.pipe(
    Layer.provide(Auth.defaultLayer),
    Layer.provide(Config.defaultLayer),
    Layer.provide(Provider.defaultLayer),
    Layer.provide(Plugin.defaultLayer),
  ),
)

function inferRequestKind(input: StreamInput): ModelStatusReason.RequestKind {
  if (input.modelRequestKind) return input.modelRequestKind
  if (input.small) return "auxiliary"
  if (input.parentSessionID) return "subagent"
  return "primary"
}

function resolveTools(input: Pick<StreamInput, "tools" | "agent" | "permission" | "user">) {
  const disabled = Permission.disabled(
    Object.keys(input.tools),
    Permission.merge(input.agent.permission, input.permission ?? []),
  )
  return Record.filter(input.tools, (_, k) => input.user.tools?.[k] !== false && !disabled.has(k))
}

// Check if messages contain any tool-call content
// Used to determine if a dummy tool should be added for LiteLLM proxy compatibility
export function hasToolCalls(messages: ModelMessage[]): boolean {
  for (const msg of messages) {
    if (!Array.isArray(msg.content)) continue
    for (const part of msg.content) {
      if (part.type === "tool-call" || part.type === "tool-result") return true
    }
  }
  return false
}

export * as LLM from "./llm"
