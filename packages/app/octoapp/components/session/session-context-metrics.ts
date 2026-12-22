import type { AssistantMessage, Message } from "@opencode-ai/sdk/v2/client"

type Provider = {
  id: string
  name?: string
  models: Record<string, Model | undefined>
}

type Model = {
  name?: string
  limit?: {
    context: number
    input?: number
  }
  capabilities?: {
    reasoning: boolean
  }
  variants?: Record<string, unknown>
}

type Context = {
  message: AssistantMessage
  provider?: Provider
  model?: Model
  providerLabel: string
  modelLabel: string
  limit: number | undefined
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  total: number
  usage: number | null
}

type Metrics = {
  totalCost: number
  context: Context | undefined
}

type ModelRef = {
  providerID: string
  modelID: string
}

export function resolveContextEstimateModel(estimate: Partial<ModelRef>, fallback: ModelRef) {
  return {
    providerID: estimate.providerID ?? fallback.providerID,
    modelID: estimate.modelID ?? fallback.modelID,
  }
}

export function selectContextEstimateModel(input: {
  selected: ModelRef | undefined
  main: ModelRef | undefined
  hasActiveChild: boolean
}) {
  return input.hasActiveChild ? input.main : input.selected
}

export function isContextEstimateForModel(
  estimate: { providerID: string; modelID: string } | undefined,
  model: ModelRef | undefined,
) {
  return !!estimate && !!model && estimate.providerID === model.providerID && estimate.modelID === model.modelID
}

export function isContextEstimateForMessage(estimate: { messageID: string } | undefined, messageID?: string) {
  return !!estimate && !!messageID && estimate.messageID === messageID
}

const tokenTotal = (msg: AssistantMessage) => {
  return msg.tokens.input + msg.tokens.cache.read + msg.tokens.cache.write
}

const lastAssistantWithTokens = (messages: Message[]) => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg.role !== "assistant") continue
    if (tokenTotal(msg) <= 0) continue
    return msg
  }
}

const build = (messages: Message[] = [], providers: Provider[] = []): Metrics => {
  const totalCost = messages.reduce((sum, msg) => sum + (msg.role === "assistant" ? msg.cost : 0), 0)
  const message = lastAssistantWithTokens(messages)
  if (!message) return { totalCost, context: undefined }

  const provider = providers.find((item) => item.id === message.providerID)
  const model = provider?.models[message.modelID]
  const limit = model?.limit?.input ?? model?.limit?.context
  const total = tokenTotal(message)

  return {
    totalCost,
    context: {
      message,
      provider,
      model,
      providerLabel: provider?.name ?? message.providerID,
      modelLabel: model?.name ?? message.modelID,
      limit,
      input: message.tokens.input,
      output: message.tokens.output,
      reasoning: message.tokens.reasoning,
      cacheRead: message.tokens.cache.read,
      cacheWrite: message.tokens.cache.write,
      total,
      usage: limit ? Math.round((total / limit) * 100) : null,
    },
  }
}

export function getSessionContextMetrics(messages: Message[] = [], providers: Provider[] = []) {
  return build(messages, providers)
}

export type OffVariantNotice = "off-unsupported" | "model-default" | "thinking-unsupported"
export type VariantNoticeKey =
  | "context.variant.offUnsupported"
  | "context.variant.thinkingUnsupported"
  | "context.variant.modelDefault"

const isOff = (value: string | undefined) => value === "none" || value === "off"
const hasOffVariant = (variants: Record<string, unknown> | undefined) =>
  !!variants && ("none" in variants || "off" in variants)
const supportsThinking = (model: Model) => {
  const keys = Object.keys(model.variants ?? {})
  if (keys.some((key) => !isOff(key))) return true
  if (keys.length > 0) return false
  return !!model.capabilities?.reasoning
}

export function variantNoticeKey(notice: OffVariantNotice): VariantNoticeKey {
  if (notice === "off-unsupported") return "context.variant.offUnsupported"
  if (notice === "thinking-unsupported") return "context.variant.thinkingUnsupported"
  return "context.variant.modelDefault"
}

/**
 * 基于最终 assistant 消息与其父 user 消息推导思考档位降级提示。
 * 只读取现有消息与模型目录数据，不产生额外请求。
 */
export function getOffVariantNotice(input: {
  messages: Message[]
  message: AssistantMessage | undefined
  providers: Provider[]
}): OffVariantNotice | undefined {
  const message = input.message
  if (!message) return
  const parent = input.messages.find((item) => item.id === message.parentID)
  if (!parent || parent.role !== "user") return
  const requested = parent.model.variant
  if (!requested) return
  const model = input.providers.find((item) => item.id === message.providerID)?.models[message.modelID]
  if (isOff(requested)) {
    if (isOff(message.variant)) return
    if (!model) return "model-default"
    if (!model.capabilities?.reasoning || hasOffVariant(model.variants)) return
    return model.variants && Object.keys(model.variants).length > 0 ? "off-unsupported" : "model-default"
  }
  if (!model) return "model-default"
  return supportsThinking(model) ? undefined : "thinking-unsupported"
}
