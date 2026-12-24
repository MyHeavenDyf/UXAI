import { Effect } from "effect"
import type { Config } from "@/config/config"
import type { Provider } from "@/provider/provider"
import { ModelStatus } from "@/model-status/manager"
import { ModelKey } from "@/model-status/key"
import { ModelStatusClassify } from "@/model-status/classify"
import { InstanceState } from "@/effect/instance-state"
import { Token } from "@/util/token"
import { capacity, defaultRequiredOutputTokens } from "./overflow"
import type { CapacityReason } from "./overflow"
import { actualThinkingOff, isOffVariant, isThinkingVariant, supportsThinking, supportsVariant } from "./model-variant"
import type { LLM } from "./llm"
import { StreamIncomplete } from "./stream-incomplete"
import { SessionRecovery } from "./recovery"

export const AUTO = { providerID: "auto", modelID: "auto" } as const
export const MISSING_CANDIDATES_MESSAGE = "未获取到自动模型候选列表，请重新选择自动模型或手动指定模型后重试。"
export const EMPTY_CANDIDATES_MESSAGE = "当前没有可参与自动调度的模型，请检查模型配置及可见性。"

/** Lightweight candidate-presence check shared by routing and pre-validation callers. */
export const requireCandidates = (candidates: readonly string[] | undefined) =>
  Effect.gen(function* () {
    if (candidates === undefined) return yield* Effect.fail(new Error(MISSING_CANDIDATES_MESSAGE))
    if (candidates.length === 0) return yield* Effect.fail(new Error(EMPTY_CANDIDATES_MESSAGE))
    return candidates
  })
const SPEED_SWITCH_RATIO = 0.2
const SPEED_SWITCH_MIN_SAVING_MS = 2_000
/** Auto request idle timeout when the user has not configured one. */
export const DEFAULT_AUTO_IDLE_TIMEOUT_MS = 120_000
/** Existing Auto recovery budget: at most three idle windows, capped at ten minutes. */
export const AUTO_MAX_ATTEMPTS = 3
const AUTO_MAX_RECOVERY_BUDGET_MS = 600_000

/** Resolve the effective idle timeout without overriding an explicit user value. */
export function autoIdleTimeoutMs(settings?: { idleTimeoutMs?: number }) {
  return settings?.idleTimeoutMs ?? DEFAULT_AUTO_IDLE_TIMEOUT_MS
}

/** Total Auto recovery budget derived from the effective idle timeout. */
export function autoRecoveryBudget(timeoutMs: number) {
  return Math.min(AUTO_MAX_ATTEMPTS * timeoutMs, AUTO_MAX_RECOVERY_BUDGET_MS)
}

/** Existing per-error dispatch cap shared by all recoverable Auto failures. */
export function autoMaxDispatches(error: unknown) {
  return Math.min(AUTO_MAX_ATTEMPTS, SessionRecovery.maxExtraRetries(error) + 1)
}

export const isAuto = (model: { providerID: string; modelID: string }) =>
  model.providerID === AUTO.providerID && model.modelID === AUTO.modelID

export type Requirements = {
  modalities: Set<"text" | "image" | "audio" | "video" | "pdf" | "unsupported">
  tools: boolean
  inputTokens: number
  outputTokens: number
  npm?: string
  candidates?: readonly string[]
  variant?: string
  seed?: string
}

type Modality = "text" | "image" | "audio" | "video" | "pdf" | "unsupported"

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function addMime(result: Set<Modality>, mime: string | undefined) {
  if (!mime || mime === "text/plain" || mime === "application/x-directory") return
  if (mime.startsWith("image/")) {
    result.add("image")
    if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mime)) result.add("unsupported")
    return
  }
  if (mime.startsWith("audio/")) {
    result.add("audio")
    return
  }
  if (mime.startsWith("video/")) {
    result.add("video")
    return
  }
  if (mime === "application/pdf") {
    result.add("pdf")
    return
  }
  result.add("unsupported")
}

function isWithParts(value: unknown) {
  const item = record(value)
  return !!item && !!record(item.info) && Array.isArray(item.parts) && typeof (item.info as { role?: unknown }).role === "string"
}

function hasReplayableContent(parts: unknown[], aborted: boolean) {
  return parts.some((value) => {
    const part = record(value)
    if (!part) return false
    if (aborted) return part.type !== "step-start" && part.type !== "reasoning"
    return (
      part.type === "tool" ||
      (part.type === "text" && typeof part.text === "string" && part.text.length > 0) ||
      (part.type === "reasoning" && typeof part.text === "string" && part.text.length > 0)
    )
  })
}

/** Every branch mirrors MessageV2.toModelMessages: only effective parts and tool attachments count. */
function scanWithParts(value: unknown, result: Set<Modality>) {
  const message = record(value)
  const info = record(message?.info)
  const parts = Array.isArray(message?.parts) ? message!.parts : []
  if (!info || !parts.length) return
  const role = info.role
  const error = record(info.error)
  if (role === "assistant" && error) {
    const name = typeof error.name === "string" ? error.name : ""
    const aborted = name === "MessageAbortedError" && hasReplayableContent(parts, true)
    const recoverable = SessionRecovery.isRecoverableAssistantError(error) && SessionRecovery.hasReplayableContent(parts)
    if (!aborted && !recoverable) return
  }
  if (role === "user") {
    for (const value of parts) {
      const part = record(value)
      if (part?.type !== "file") continue
      if (typeof part.mime === "string") addMime(result, part.mime)
    }
    return
  }
  if (role !== "assistant") return
  for (const value of parts) {
    const part = record(value)
    if (part?.type !== "tool") continue
    const state = record(part.state)
    if (state?.status !== "completed") continue
    const time = record(state.time)
    if (time?.compacted !== undefined) continue
    const attachments = Array.isArray(state.attachments) ? state.attachments : []
    for (const value of attachments) {
      const attachment = record(value)
      if (attachment?.type === "file" && typeof attachment.mime === "string") addMime(result, attachment.mime)
    }
  }
}

function scanModelPart(value: unknown, result: Set<Modality>) {
  const part = record(value)
  if (!part) return
  const type = typeof part.type === "string" ? part.type : ""
  const mime =
    typeof part.mediaType === "string" ? part.mediaType : typeof part.mime === "string" ? part.mime : undefined
  if (type === "image" || type === "image-data" || type === "image-url") {
    result.add("image")
    if (mime && mime.startsWith("image/") && !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mime))
      result.add("unsupported")
  } else if (type === "file" || type === "media") {
    if (mime) addMime(result, mime)
    else if (type === "file") result.add("unsupported")
  }

  // AI SDK tool-result content is the only nested media position. Plain JSON/text
  // tool outputs must not be inspected: business data may contain "file"/"image" fields.
  const output = record(part.output)
  if (!output || !Array.isArray(output.value)) return
  if (output.type !== undefined && output.type !== "content" && output.type !== "media") return
  for (const value of output.value) scanModelPart(value, result)
}

function scanModelMessage(value: unknown, result: Set<Modality>) {
  const message = record(value)
  if (!message || !Array.isArray(message.content)) return
  for (const part of message.content) scanModelPart(part, result)
}

/** Includes effective user files and completed tool attachments without walking arbitrary JSON payloads. */
export function modalities(
  value: unknown,
  result = new Set<Modality>(["text"]),
) {
  if (Array.isArray(value)) {
    for (const item of value) {
      if (isWithParts(item)) scanWithParts(item, result)
      else scanModelMessage(item, result)
    }
    return result
  }
  if (isWithParts(value)) scanWithParts(value, result)
  else scanModelMessage(value, result)
  return result
}

export function requirements(input: LLM.StreamInput): Requirements {
  return {
    modalities: modalities(input.messages),
    tools: Object.keys(input.tools).length > 0,
    inputTokens: Token.estimateValue([input.system, input.messages, input.tools]),
    // 明确要求/缺省下限。候选自身的默认输出由 capacity 按其窗口单独计算,
    // 不能把当前模型(candidate A)的默认输出直接作为其他候选的硬要求。
    outputTokens: defaultRequiredOutputTokens(input.model),
    npm: input.model.api.npm,
    candidates: input.user.model.candidates,
    variant: input.user.model.variant,
    seed: input.sessionID,
  }
}

export type SpeedKind = "text" | "vision"

export function speedKind(modalities: Requirements["modalities"]): SpeedKind | undefined {
  if (modalities.has("unsupported") || modalities.has("audio") || modalities.has("video") || modalities.has("pdf"))
    return undefined
  if (modalities.has("image")) return "vision"
  if (modalities.has("text") && modalities.size === 1) return "text"
  return undefined
}

export type Health = ReturnType<typeof ModelStatus.routingSnapshot>

type Candidate = {
  model: Provider.Model
  key: string
  tier: number
  ect: number | null
  ttftFallback: number | null
  capacitySafe: boolean
  usable: number
  /** 本候选在本轮可实际使用的输出上限(已按窗口调整默认输出)。 */
  outputTokens: number
  capacityReason?: CapacityReason
  suspectedSlow: boolean
  variantSupported: boolean
  thinkingSupported: boolean
  gatewayTps?: number
  inferencePending: boolean
  performanceUnknown: boolean
}

type RejectKind = "blocked" | "invalid"
type Evaluation = { candidate: Candidate } | { reject: RejectKind }

export type RoutingRejectReason =
  | "capability"
  | "adapterMismatch"
  | "healthUnknown"
  | "checking"
  | "stale"
  | "explicitFailure"
  | "cooldown"
  | "inferenceCooldown"
  | "inferenceVerifying"
  | "attempted"
  | "stateMissing"
  | "unsupportedModality"

const ROUTABLE_NPM = ["@ai-sdk/openai-compatible", "@ai-sdk/openai", "@ai-sdk/anthropic", "@ai-sdk/google"]
const DEFINITIVE_HEALTH_REASONS = new Set([
  "PROVIDER_RATE_LIMITED",
  "AUTH_FAILED",
  "QUOTA_EXHAUSTED",
  "MODEL_ACCESS_DENIED",
  "MODEL_NOT_FOUND",
  "NETWORK_ERROR",
])
const WAITABLE_HEALTH_REASONS = new Set(["CHECKING", "STATUS_STALE", "STATUS_UNKNOWN"])

type Structural =
  | { reject: RejectKind; reason: RoutingRejectReason }
  | {
      key: string
      capacitySafe: boolean
      usableTokens: number
      outputTokens: number
      capacityReason?: CapacityReason
    }

function structural(
  model: Provider.Model,
  visible: ReadonlySet<string>,
  req: Requirements,
  cfg?: Config.Info,
  outputTokens?: number,
): Structural {
  if (!visible.has(`${model.providerID}/${model.id}`)) return { reject: "blocked", reason: "stateMissing" }
  const key = ModelKey.make(model.providerID, model.id)
  if (model.isExternal) return { reject: "blocked", reason: "stateMissing" }
  if (!model.capabilities.output.text || (req.tools && !model.capabilities.toolcall))
    return { reject: "invalid", reason: "capability" }
  if ([...req.modalities].some((type) => type === "unsupported" || !model.capabilities.input[type]))
    return { reject: "invalid", reason: "unsupportedModality" }
  if (req.npm && req.npm !== model.api.npm) return { reject: "invalid", reason: "adapterMismatch" }
  // Only adapters with a controllable SDK retry budget and local tool execution participate.
  if (!ROUTABLE_NPM.includes(model.api.npm)) return { reject: "invalid", reason: "adapterMismatch" }
  // Catalog zero means unknown; keep the same output fallback and known limits as manual calls.
  if (model.limit.output > 0 && model.limit.output < req.outputTokens)
    return { reject: "invalid", reason: "capability" }
  const budget = capacity({
    cfg,
    model,
    inputTokens: req.inputTokens,
    requiredOutputTokens: req.outputTokens,
    outputTokens,
    fixedOutput: outputTokens !== undefined,
  })
  // 没有配置时仍按旧契约过滤硬超限;有配置时保留候选，让 processor 能区分
  // “需要压缩的历史”与“固定内容已超限”并给出针对性原因。
  if (!cfg && !budget.withinLimits) return { reject: "invalid", reason: "capability" }
  return {
    key,
    capacitySafe: budget.capacitySafe,
    usableTokens: cfg && model.limit.context > 0 ? budget.usableInputTokens : model.limit.context,
    outputTokens: budget.effectiveOutputTokens,
    capacityReason: budget.reason,
  }
}

export function healthAccepted(h: Health) {
  return (
    ["available", "busy"].includes(h.availability) &&
    h.retryAfterMs <= 0 &&
    !DEFINITIVE_HEALTH_REASONS.has(h.reasonCode ?? "")
  )
}

/**
 * Evidence-tiered Auto keeps unknown/cold-start models eligible. Unavailable
 * models and explicit failures stay excluded; yellow models remain usable but
 * are ranked after green and unknown candidates.
 */
function tieringAccepted(h: Health) {
  return h.availability !== "unavailable" && h.retryAfterMs <= 0 && !DEFINITIVE_HEALTH_REASONS.has(h.reasonCode ?? "")
}

const RETRY_RELAXABLE_HEALTH_REASONS = new Set([
  "IDLE",
  "PROVIDER_BUSY",
  "PROVIDER_RATE_LIMITED",
  "PROVIDER_UNAVAILABLE",
  "PROVIDER_ERROR_TRANSIENT",
  "STREAM_INCOMPLETE",
  "REQUEST_TIMEOUT",
  "NETWORK_ERROR",
  "STATUS_UNKNOWN",
  "CHECKING",
  "STATUS_STALE",
  "LOCAL_SPEED_SLOW",
  "LOCAL_INFLIGHT_SLOW",
])

/**
 * Same-model retry may only relax health caused by the temporary failure that
 * triggered this retry. Definitive auth/quota/access state, a live Retry-After
 * window and any unknown non-temporary reason stay in force.
 */
export function relaxHealthForRetry(h: Health): Health {
  const inference = h.inference
    ? {
        ...h.inference,
        cooldownActive: false,
        pendingVerification: false,
        trialInFlight: false,
        cooldownRemainingMs: 0,
      }
    : undefined
  if (h.retryAfterMs > 0) return inference ? { ...h, inference } : h
  if (h.reasonCode && !RETRY_RELAXABLE_HEALTH_REASONS.has(h.reasonCode)) return inference ? { ...h, inference } : h
  return {
    ...h,
    ...(inference ? { inference } : {}),
    availability: "available",
    reasonCode: undefined,
    healthConfidence: "low",
    performanceFresh: false,
    performanceSlow: false,
    suspectedSlow: false,
    retryAfterMs: 0,
  }
}

export function healthWaitable(h: Health) {
  return (
    h.availability === "unknown" &&
    h.retryAfterMs <= 0 &&
    (h.reasonCode === undefined || WAITABLE_HEALTH_REASONS.has(h.reasonCode))
  )
}

function healthRejectReason(h: Health, tiered = false): RoutingRejectReason | undefined {
  if (tiered ? tieringAccepted(h) : healthAccepted(h)) return undefined
  if (h.reasonCode === "CHECKING") return "checking"
  if (h.reasonCode === "STATUS_STALE") return "stale"
  if (h.retryAfterMs > 0 || DEFINITIVE_HEALTH_REASONS.has(h.reasonCode ?? "")) return "explicitFailure"
  if (h.availability === "unknown") return "healthUnknown"
  return "explicitFailure"
}

export class RoutingInvalidated extends Error {
  constructor(
    message = "Auto 预选模型已失效，正在重新选择模型",
    readonly requirements?: Requirements,
  ) {
    super(message)
    this.name = "ModelRoutingInvalidated"
  }
}

export class RoutingBlocked extends Error {
  constructor(message = "Auto 模型权限或授权范围已变更，请重试") {
    super(message)
    this.name = "ModelRoutingBlocked"
  }
}

export type LocalInterruptionReason = "provider-changed" | "auth-changed" | "scope-changed"

/** Local configuration/auth changes stop the current attempt without blaming the model. */
export class LocalInterruption extends Error {
  constructor(
    readonly reason: LocalInterruptionReason,
    message = "Auto 模型权限或配置已变更，请重新选择模型",
  ) {
    super(message)
    this.name = "ModelRoutingLocalInterruption"
  }
}

export function isRoutingBlocked(error: unknown) {
  return error instanceof RoutingBlocked
}

export function isLocalInterruption(error: unknown) {
  if (error instanceof LocalInterruption) return true
  const message = error instanceof Error ? error.message : String(error ?? "")
  return /模型目录已变更|模型凭证已变更|Auto 模型权限或配置已变更/.test(message)
}

export class RoutingCapacityExhausted extends Error {
  constructor(
    message = "Auto 候选模型上下文容量不足，无法发送，请压缩上下文或手动选择更大窗口模型",
    readonly reason?: CapacityReason,
    readonly modelKey?: string,
    /** 本轮实际失败时的输出预算(终检取实际参数,预选取要求下限)。 */
    readonly requiredOutputTokens?: number,
  ) {
    super(message)
    this.name = "ModelRoutingCapacityExhausted"
  }
}

export type RoutingFailureCounts = {
  requestedUnique: number
  snapshotCount: number
  intersectionCount: number
  attemptedCount: number
  passedCount: number
  reasons: Partial<Record<RoutingRejectReason, number>>
}

export class RoutingInferenceCooling extends Error {
  constructor(
    readonly retryAfterMs: number,
    message = `支持当前请求的模型近期响应超时，约 ${Math.max(1, Math.ceil(retryAfterMs / 1000))} 秒后可重试，或手动选择其他模型`,
  ) {
    super(message)
    this.name = "ModelRoutingInferenceCooling"
  }
}

export function isRoutingInferenceCooling(error: unknown) {
  return error instanceof RoutingInferenceCooling
}

export class RoutingNoCandidates extends Error {
  constructor(
    readonly waitable: readonly string[],
    readonly scope: string,
    readonly counts: RoutingFailureCounts,
    message = "Auto 无符合权限、可见性、能力或健康要求的模型，请手动选择模型",
  ) {
    super(message)
    this.name = "ModelRoutingNoCandidates"
  }
}

/** Keep the no-send failure actionable: scope, permission, health and capability are distinct. */
export function selectionMessage(counts: RoutingFailureCounts) {
  const parts: string[] = []
  const missing = counts.requestedUnique - counts.intersectionCount
  if (missing > 0) parts.push(`候选范围：${missing} 个候选不在当前可见或授权范围内`)
  const reasons = counts.reasons
  if ((reasons.stateMissing ?? 0) > 0) parts.push("权限：模型未授权或当前不可见")
  if ((reasons.cooldown ?? 0) > 0) parts.push("冷却：模型暂时处于冷却期")
  if ((reasons.inferenceCooldown ?? 0) > 0) parts.push("超时冷却：模型近期生成无响应，正在避让")
  if ((reasons.inferenceVerifying ?? 0) > 0) parts.push("恢复验证：模型正在被其他请求验证")
  if ((reasons.healthUnknown ?? 0) + (reasons.checking ?? 0) + (reasons.stale ?? 0) > 0)
    parts.push("健康：模型健康状态尚未确认")
  if ((reasons.explicitFailure ?? 0) > 0) parts.push("健康或授权：模型近期失败或凭据无效")
  if ((reasons.capability ?? 0) + (reasons.unsupportedModality ?? 0) + (reasons.adapterMismatch ?? 0) > 0)
    parts.push("能力：候选不满足当前工具、模态或适配器要求")
  if ((reasons.attempted ?? 0) > 0) parts.push("已尝试：可用候选均已发送过请求")
  if (!parts.length) return
  return `Auto 当前没有可发送的模型。${parts.join("；")}。请检查模型配置与授权，或手动选择模型后重试。`
}

export function isRoutingInvalidation(error: unknown) {
  return error instanceof RoutingInvalidated
}

export function isRoutingCapacityExhausted(error: unknown) {
  return error instanceof RoutingCapacityExhausted
}

function evaluate(
  model: Provider.Model,
  visible: ReadonlySet<string>,
  req: Requirements,
  kind: SpeedKind | undefined,
  health: (key: string) => Health,
  eligible?: (key: string) => boolean,
  cfg?: Config.Info,
  outputTokens?: number,
): Evaluation {
  const base = structural(model, visible, req, cfg, outputTokens)
  if ("reject" in base) return base
  const h = health(base.key)
  const tiered = cfg?.modelRouting?.autoTiering === true
  if (h.inference?.cooldownActive) return { reject: "invalid" }
  if (h.inference?.pendingVerification && h.inference.trialInFlight) return { reject: "invalid" }
  if (!(tiered ? tieringAccepted(h) : healthAccepted(h))) return { reject: "invalid" }
  if (eligible && !eligible(base.key)) return { reject: "invalid" }
  const fresh =
    h.performanceFresh && kind !== undefined && req.inputTokens <= 16_000 && actualThinkingOff(model, req.variant)
  const suspectedSlow = h.suspectedSlow === true || h.performanceSlow === true
  const baseTier = h.availability === "available" ? (h.healthConfidence === "high" && fresh ? 0 : 1) : 2
  const localHealthValid = h.localHealthValid ?? (h.availability !== "unknown" && h.healthConfidence !== "low")
  const localPerformanceValid = h.performanceFresh === true && h.speedGrade !== undefined
  const localPerformanceGood =
    localPerformanceValid && (h.speedGrade === "fast" || h.speedGrade === "medium")
  const localPerformanceSlow = localPerformanceValid && h.speedGrade === "slow"
  const gatewayPerformanceValid = h.gatewaySpeedValid === true && h.gatewaySpeedGrade !== undefined
  const gatewayPerformanceGood =
    gatewayPerformanceValid && (h.gatewaySpeedGrade === "fast" || h.gatewaySpeedGrade === "medium")
  const gatewayPerformanceSlow = gatewayPerformanceValid && h.gatewaySpeedGrade === "slow"
  const performanceUnknown = !localPerformanceValid && !gatewayPerformanceValid
  const localGood = localHealthValid && h.availability === "available" && localPerformanceGood
  const gatewayGood =
    !localPerformanceValid &&
    h.gatewayHealthValid === true &&
    h.availability === "available" &&
    gatewayPerformanceGood
  const knownSlow = localPerformanceValid ? localPerformanceSlow : gatewayPerformanceSlow
  const tier = tiered
    ? localGood
      ? 0
      : gatewayGood
        ? 1
        : h.availability === "unknown"
          ? 2
          : performanceUnknown
            ? 2
            : h.availability === "busy"
              ? 3
              : knownSlow
                ? 3
                : 2
    : suspectedSlow && baseTier === 0
      ? 1
      : baseTier
  const ect =
    fresh && h.ttftMs !== null && h.tokensPerSecond !== null && h.tokensPerSecond > 0
      ? h.ttftMs + (Math.min(req.outputTokens, req.tools ? 1024 : 512) / h.tokensPerSecond) * 1000
      : null
  const ttftFallback = fresh && h.ttftMs !== null && ect === null ? h.ttftMs : null
  const variantSupported = supportsVariant(model, req.variant)
  const thinkingSupported = supportsThinking(model)
  return {
    candidate: {
      model,
      key: base.key,
      tier,
      ect,
      ttftFallback,
      capacitySafe: base.capacitySafe,
      usable: base.usableTokens,
      outputTokens: base.outputTokens,
      capacityReason: base.capacityReason,
      suspectedSlow,
      variantSupported,
      thinkingSupported,
      gatewayTps: h.gatewayTps,
      inferencePending: h.inference?.pendingVerification === true,
      performanceUnknown,
    },
  }
}

/**
 * One pass over the intersection of requested and authorized models. Only used
 * after ranking fails, so the normal selection path pays nothing extra.
 */
export function diagnoseSelection(
  models: Provider.Model[],
  req: Requirements,
  health: (key: string) => Health,
  attempted: ReadonlySet<string>,
  eligible?: (key: string) => boolean,
  cfg?: Config.Info,
) {
  const requested = new Set(req.candidates ?? [])
  const visible = requested
  const authorized = new Map<string, Provider.Model>()
  for (const model of models) {
    const key = `${model.providerID}/${model.id}`
    if (!authorized.has(key)) authorized.set(key, model)
  }
  const reasons: Partial<Record<RoutingRejectReason, number>> = {}
  const waitable: string[] = []
  let passed = 0
  let structuralEligible = 0
  let structuralCooling = 0
  let structuralOther = false
  let inferenceCooldownRemainingMs: number | undefined
  const tiered = cfg?.modelRouting?.autoTiering === true
  const bump = (reason: RoutingRejectReason) => {
    reasons[reason] = (reasons[reason] ?? 0) + 1
  }
  for (const requestedKey of requested) {
    const model = authorized.get(requestedKey)
    if (!model) continue
    const base = structural(model, visible, req, cfg)
    if ("reject" in base) {
      bump(base.reason)
      continue
    }
    structuralEligible += 1
    const h = health(base.key)
    if (attempted.has(base.key)) {
      bump("attempted")
      continue
    }
    const inferenceOwnsStatus = h.inference !== undefined && h.reasonCode === "REQUEST_TIMEOUT"
    if (!inferenceOwnsStatus) {
      const healthReason = healthRejectReason(h, tiered)
      if (healthReason) {
        structuralOther = true
        bump(healthReason)
        if (!attempted.has(base.key) && healthWaitable(h) && (!eligible || eligible(base.key))) waitable.push(base.key)
        continue
      }
    }
    if (h.inference?.cooldownActive) {
      structuralCooling += 1
      bump("inferenceCooldown")
      const remaining = h.inference.cooldownRemainingMs
      if (remaining > 0)
        inferenceCooldownRemainingMs = Math.min(
          inferenceCooldownRemainingMs ?? Number.POSITIVE_INFINITY,
          remaining,
        )
      continue
    }
    if (h.inference?.pendingVerification && h.inference.trialInFlight) {
      structuralOther = true
      bump("inferenceVerifying")
      continue
    }
    if (inferenceOwnsStatus) {
      const healthReason = healthRejectReason(h, tiered)
      if (healthReason) {
        structuralOther = true
        bump(healthReason)
        if (!attempted.has(base.key) && healthWaitable(h) && (!eligible || eligible(base.key))) waitable.push(base.key)
        continue
      }
    }
    if (eligible && !eligible(base.key)) {
      structuralOther = true
      bump("cooldown")
      continue
    }
    structuralOther = true
    passed += 1
  }
  return {
    waitable,
    inferenceCooldownRemainingMs,
    allEligibleInferenceCooling:
      structuralEligible > 0 && structuralCooling > 0 && !structuralOther,
    counts: {
      requestedUnique: requested.size,
      snapshotCount: models.length,
      intersectionCount: [...requested].filter((key) => authorized.has(key)).length,
      attemptedCount: attempted.size,
      passedCount: passed,
      reasons,
    },
  }
}

/** Candidates that pass every non-health rule and only wait on recoverable health data. */
export function waitableKeys(
  models: Provider.Model[],
  req: Requirements,
  health: (key: string) => Health,
  attempted: ReadonlySet<string>,
  eligible?: (key: string) => boolean,
  cfg?: Config.Info,
) {
  return diagnoseSelection(models, req, health, attempted, eligible, cfg).waitable
}

function hash(value: string) {
  let result = 2166136261
  for (let index = 0; index < value.length; index++) {
    result ^= value.charCodeAt(index)
    result = Math.imul(result, 16777619)
  }
  return result >>> 0
}

function pick(pool: Candidate[], seed: string, chosen: Candidate) {
  const ordered = [...pool].sort((a, b) => a.key.localeCompare(b.key))
  return ordered[hash(seed) % ordered.length] ?? chosen
}

function explore(
  sorted: Candidate[],
  seed: string | undefined,
  first: boolean,
  kind: SpeedKind | undefined,
  inputTokens: number,
  variant?: string,
) {
  if (!seed || !first || !sorted.length || kind === undefined || inputTokens > 16_000) return sorted
  // 用户明确指定档位且存在匹配候选时，首次探索只能在匹配范围内进行，
  // 不能把已满足档位约束的首选模型替换成不匹配的模型。
  const thinking = isThinkingVariant(variant)
  const thinkingScope = thinking && sorted.some((item) => item.thinkingSupported)
  const scope = thinkingScope
    ? sorted.filter((item) => item.thinkingSupported)
    : variant && sorted.some((item) => item.variantSupported)
      ? sorted.filter((item) => item.variantSupported)
      : sorted
  const topTier = sorted[0]?.tier ?? 0
  const green = scope.filter((item) => item.tier === topTier && !item.suspectedSlow)
  // Reasoning models participate in same-tier first-message exploration too;
  // performance eligibility is already reflected in ect/ttftFallback. Models
  // waiting for verification stay behind normal candidates and are never
  // pulled forward by exploration.
  const accumulable = green.filter((item) => !item.inferencePending)
  if (!accumulable.length) return sorted
  if (accumulable.some((item) => item.ect !== null || item.ttftFallback !== null)) return sorted
  const chosen = pick(accumulable, seed, sorted[0])
  return [chosen, ...sorted.filter((item) => item.key !== chosen.key)]
}

export function rank(
  models: Provider.Model[],
  req: Requirements,
  health: (key: string) => Health,
  attempted: ReadonlySet<string>,
  current?: string,
  eligible?: (key: string) => boolean,
  cfg?: Config.Info,
  safeOnly = false,
) {
  if (req.candidates === undefined) return []
  const visible = new Set(req.candidates)
  const kind = speedKind(req.modalities)
  const candidates = models.flatMap((model) => {
    const result = evaluate(model, visible, req, kind, health, eligible, cfg)
    if (!("candidate" in result) || attempted.has(result.candidate.key)) return []
    return [result.candidate]
  })
  const safe = candidates.filter((item) => item.capacitySafe)
  const tiered = cfg?.modelRouting?.autoTiering === true
  if (safeOnly && safe.length) return sortPool(safe, safe, true, current, req, kind, attempted, tiered)
  const green = candidates.filter((item) => (tiered ? item.tier <= 2 : item.tier < 2))
  // 可直接发送的候选(包括健康黄灯)先按既有健康/速度/偏好排序;只有没有
  // 可直接发送的候选时,才进入需要压缩或已不可压缩的回退池。
  const safePool = safe.length > 0
  const pool = safePool ? safe : green.length ? green : candidates
  return sortPool(pool, safe, safePool, current, req, kind, attempted, tiered)
}

function sortPool(
  pool: Candidate[],
  safe: Candidate[],
  poolSafe: boolean,
  current: string | undefined,
  req: Requirements,
  kind: SpeedKind | undefined,
  attempted: ReadonlySet<string>,
  tiered: boolean,
) {
  const healthRank = (item: Candidate) => (item.tier === 2 ? 2 : 0)
  const speedRank = (item: Candidate) => (item.ect !== null ? 0 : item.ttftFallback !== null ? 1 : 2)
  const variantRank = (item: Candidate) => (item.variantSupported ? 0 : 1)
  const thinkingRank = (item: Candidate) => (item.thinkingSupported ? 0 : 1)
  const off = isOffVariant(req.variant)
  const thinking = isThinkingVariant(req.variant)
  const compare = (a: Candidate, b: Candidate) =>
    (tiered ? a.tier - b.tier : 0) ||
    (tiered && a.tier === 1 ? (b.gatewayTps ?? -1) - (a.gatewayTps ?? -1) : 0) ||
    healthRank(a) - healthRank(b) ||
    Number(a.suspectedSlow) - Number(b.suspectedSlow) ||
    Number(a.inferencePending) - Number(b.inferencePending) ||
    (off ? variantRank(a) - variantRank(b) : 0) ||
    (thinking ? thinkingRank(a) - thinkingRank(b) : 0) ||
    speedRank(a) - speedRank(b) ||
    (speedRank(a) === 0
      ? (a.ect ?? 0) - (b.ect ?? 0)
      : speedRank(a) === 1
        ? (a.ttftFallback ?? 0) - (b.ttftFallback ?? 0)
        : 0) ||
    (off ? 0 : variantRank(a) - variantRank(b)) ||
    a.tier - b.tier ||
    a.key.localeCompare(b.key)
  const sorted = poolSafe
    ? [...pool].sort(compare)
    : pool.sort((a, b) => a.tier - b.tier || b.usable - a.usable || compare(a, b))
  if (!poolSafe) return sorted
  const currentItem = current ? pool.find((item) => item.key === current) : undefined
  let result = sorted
  if (currentItem && (tiered ? currentItem.tier <= 2 : currentItem.tier < 2) && !currentItem.suspectedSlow) {
    const winner = sorted[0]
    // Off 是明确的关闭思考意图：当前模型无法关闭时切换到可关闭的候选。
    const mustSwitchOff = off && !currentItem.variantSupported && winner?.variantSupported === true
    // 明确开启思考时，当前非推理模型应让位给可用的推理模型。
    const mustSwitchThinking = thinking && !currentItem.thinkingSupported && winner?.thinkingSupported === true
    const credible = currentItem.ect !== null && winner.ect !== null
    const switchForSpeed =
      !tiered &&
      credible &&
      winner.ect! < currentItem.ect! * (1 - SPEED_SWITCH_RATIO) &&
      currentItem.ect! - winner.ect! >= SPEED_SWITCH_MIN_SAVING_MS
    // A13: a current model with no trustworthy speed data cannot be compared by
    // the 20%/2s saving threshold. Re-evaluate it only against a stable, fresh
    // same-kind winner; after the switch that winner has data and normal affinity
    // applies, so this is finite rather than a per-message oscillation.
    const revalidateMissingSpeed =
      !tiered &&
      currentItem.ect === null &&
      currentItem.ttftFallback === null &&
      actualThinkingOff(currentItem.model, req.variant) &&
      winner.ect !== null &&
      winner.tier < 2 &&
      !winner.suspectedSlow
    if (
      currentItem.key !== winner.key &&
      !switchForSpeed &&
      !mustSwitchOff &&
      !mustSwitchThinking &&
      !revalidateMissingSpeed
    ) {
      result = [currentItem, ...sorted.filter((item) => item.key !== currentItem.key)]
    }
  }
  if (current) return result
  if (tiered) {
    // Cold-start performance-unknown models get a stable per-session hash
    // instead of permanently favoring the first model key. Once selected, the
    // session affinity keeps the choice; no per-message rotation is introduced.
    if (attempted.size === 0 && req.seed && result[0]?.tier === 2) {
      const unknown = result.filter((item) => item.tier === 2 && item.performanceUnknown)
      if (unknown.length > 1) {
        const chosen = pick(unknown, req.seed, result[0])
        return [chosen, ...result.filter((item) => item.key !== chosen.key)]
      }
    }
    return result
  }
  return explore(result, req.seed, attempted.size === 0, kind, req.inputTokens, req.variant)
}

export const select = (
  provider: Provider.Interface,
  cfg: Config.Info,
  req: Requirements,
  attempted: ReadonlySet<string> = new Set(),
  current?: string,
  scope?: string,
  safeOnly = false,
) =>
  Effect.gen(function* () {
    if (cfg.modelRouting?.enabled === false || !provider.routingModels)
      return yield* Effect.fail(new Error("Auto 选模未启用，请手动选择模型"))
    yield* requireCandidates(req.candidates)
    const snapshot = yield* provider.routingModels()
    const ctx = yield* InstanceState.context
    ModelStatus.checkRoutingScope(snapshot.scope, ctx)
    if (scope !== undefined && snapshot.scope !== scope) return yield* Effect.fail(new RoutingBlocked())
    const kind = speedKind(req.modalities)
    const eligible = (key: string) =>
      ModelStatus.routingEligible(key, ctx) || ModelStatus.inferenceCooldownActive(key, ctx)
    const candidates = rank(
      snapshot.models,
      req,
      (key) => ModelStatus.routingSnapshot(key, ctx, kind),
      attempted,
      current,
      eligible,
      cfg,
      safeOnly,
    )
    if (!candidates.length) {
      const diagnosis = diagnoseSelection(
        snapshot.models,
        req,
        (key) => ModelStatus.routingSnapshot(key, ctx, kind),
        attempted,
        eligible,
        cfg,
      )
      if (diagnosis.allEligibleInferenceCooling && diagnosis.inferenceCooldownRemainingMs !== undefined)
        return yield* Effect.fail(new RoutingInferenceCooling(diagnosis.inferenceCooldownRemainingMs))
      return yield* Effect.fail(
        new RoutingNoCandidates(
          diagnosis.waitable,
          snapshot.scope,
          diagnosis.counts,
          selectionMessage(diagnosis.counts),
        ),
      )
    }
    return { ...candidates[0], scope: snapshot.scope }
  })

export const validate = (
  provider: Provider.Interface,
  cfg: Config.Info,
  req: Requirements,
  key: string,
  scope?: string,
  outputTokens?: number,
  retry?: { ignoreHealth?: boolean; trialToken?: symbol },
) =>
  Effect.gen(function* () {
    if (cfg.modelRouting?.enabled === false || !provider.routingModels)
      return yield* Effect.fail(new Error("Auto 选模未启用，请手动选择模型"))
    const candidates = yield* requireCandidates(req.candidates)
    const snapshot = yield* provider.routingModels()
    const ctx = yield* InstanceState.context
    ModelStatus.checkRoutingScope(snapshot.scope, ctx)
    if (scope !== undefined && snapshot.scope !== scope) return yield* Effect.fail(new RoutingBlocked())
    const visible = new Set(candidates)
    const kind = speedKind(req.modalities)
    const ownTrial =
      retry?.trialToken !== undefined &&
      ModelStatus.routingTrialValid(key, retry.trialToken, ctx, scope)
    const health = (itemKey: string) => {
      const snapshot = ModelStatus.routingSnapshot(itemKey, ctx, kind)
      if (itemKey === key && ownTrial)
        return {
          ...snapshot,
          ...(snapshot.inference
            ? { inference: { ...snapshot.inference, trialInFlight: false } }
            : {}),
        }
      if (!retry?.ignoreHealth || itemKey !== key) return snapshot
      return relaxHealthForRetry(snapshot)
    }
    // Cooldown from other concurrent requests and the latest catalog/scope are
    // never bypassed by same-model retry.
    const eligible = (itemKey: string) =>
      ModelStatus.routingEligible(itemKey, ctx) || ModelStatus.inferenceCooldownActive(itemKey, ctx)
    const model = snapshot.models.find((item) => ModelKey.make(item.providerID, item.id) === key)
    if (!model) return yield* Effect.fail(new RoutingBlocked())
    const result = evaluate(model, visible, req, kind, health, eligible, cfg, outputTokens)
    if ("reject" in result) {
      if (result.reject === "blocked") return yield* Effect.fail(new RoutingBlocked())
      return yield* Effect.fail(new RoutingInvalidated(undefined, req))
    }
    const candidate = result.candidate
    if (!candidate.capacitySafe) {
      const safeExists = snapshot.models.some((item) => {
        if (item === model) return false
        const other = evaluate(item, visible, req, kind, health, eligible, cfg)
        return "candidate" in other && other.candidate.capacitySafe
      })
      if (safeExists)
        return yield* Effect.fail(new RoutingInvalidated("Auto 预选模型容量已不足，正在重新选择模型", req))
      return yield* Effect.fail(
        new RoutingCapacityExhausted(
          undefined,
          candidate.capacityReason,
          `${candidate.model.providerID}::${encodeURIComponent(candidate.model.id)}`,
          outputTokens ?? req.outputTokens,
        ),
      )
    }
    return { ...candidate, scope: snapshot.scope }
  })

export class IdleTimeout extends Error {
  readonly code = "ETIMEDOUT"
  constructor(message = "模型无响应，生成已中断，请重试或手动选择模型") {
    super(message)
    this.name = "ModelRoutingIdleTimeout"
  }
}

export class CloseTimeout extends Error {
  constructor() {
    super("已收到生成结束信号，但连接未正常关闭，请检查生成结果。")
    this.name = "ModelRoutingCloseTimeout"
  }
}

export class LocalWaitError extends Error {
  constructor() {
    super("连接等待已中断，请重试")
    this.name = "ModelRoutingLocalWait"
  }
}

export function isLocalWait(error: unknown) {
  return error instanceof LocalWaitError
}

export function isCloseTimeout(error: unknown) {
  return error instanceof CloseTimeout
}

export function recoverable(error: unknown) {
  if (error instanceof IdleTimeout) return true
  if (
    error instanceof LocalWaitError ||
    error instanceof CloseTimeout ||
    error instanceof RoutingBlocked ||
    error instanceof LocalInterruption
  )
    return false
  if (SessionRecovery.isDeterministicAssistantError(error)) return false
  const extracted = ModelStatusClassify.extract(error)
  if (extracted.aborted) return false
  const classification = ModelStatusClassify.classify(extracted)
  if (classification.kind === "ignore" || classification.kind === "definitive") return false
  if (classification.kind === "client_stream" || classification.kind === "sdk_error") return false
  if (classification.kind === "empty_response" || classification.kind === "stream_incomplete") return true
  if (/content[_ -]?(filter|policy)|safety|refusal/i.test(`${extracted.name ?? ""} ${extracted.message ?? ""}`))
    return false
  // 临时过载可由服务端明确文案识别(例如 500 system cpu overloaded);
  // 普通 500 仍是 transient,不能据此宽泛切换。
  if (classification.kind === "busy") return true
  if (extracted.statusCode !== undefined) {
    // 2xx 包装仍可能携带真实传输错误；只接受连接重置，不放开任意 2xx 处理失败。
    if (extracted.statusCode >= 200 && extracted.statusCode < 300) {
      return classification.kind === "network" && ModelStatusClassify.isConnectionReset(extracted)
    }
    return [429, 502, 503, 504].includes(extracted.statusCode)
  }
  return ModelStatusClassify.isConnectionReset(extracted)
}

export const isProgress = (event: LLM.Event) =>
  ((event.type === "text-delta" || event.type === "reasoning-delta") && event.text.length > 0) ||
  (event.type === "tool-input-delta" && event.delta.length > 0)

type PendingWait = {
  promise: Promise<never>
  reject: (error: unknown) => void
}

/** One timer per active model attempt. Only effective upstream wait counts. */
export class Watchdog {
  private cancelTimer: (() => void) | undefined
  private wakeAt: number | undefined
  private timerEpoch = 0
  private pending: PendingWait | undefined
  private terminalError: unknown
  private remaining = 0
  private overdueMs = 0
  private runningSince: number | undefined
  private pausedSince: number | undefined
  private pausedTotal = 0
  private inConsumer = false
  private activeTools = 0
  private settled = false
  private disposed = false
  private closePhase = false
  private usingFullTimeout = false
  private toolBoundaryRenewed = false
  private abortListener: (() => void) | undefined
  waited = 0
  lastEventType: string | undefined
  progress = StreamIncomplete.progress()

  get committed() {
    return this.progress.committed
  }

  set committed(value: boolean) {
    this.progress.committed = value
  }

  get pausedMs() {
    return this.pausedTotal + (this.pausedSince !== undefined ? Math.max(0, this.clock.now() - this.pausedSince) : 0)
  }

  get phase() {
    if (this.closePhase) return "close"
    if (this.progress.committed) return "generation"
    return "first-response"
  }

  get timeoutMs() {
    return this.closePhase || this.usingFullTimeout ? this.fullTimeout : this.timeout
  }

  constructor(
    readonly timeout: number,
    readonly ctrl: AbortController,
    readonly valid: () => boolean = () => true,
    readonly scope?: string,
    private readonly clock = {
      now: () => performance.now(),
      schedule: (callback: () => void, ms: number) => {
        const timer = setTimeout(callback, ms)
        return () => clearTimeout(timer)
      },
    },
    readonly fullTimeout: number = timeout,
  ) {
    this.remaining = timeout
    const abort = () => {
      this.fail(this.ctrl.signal.reason)
    }
    this.abortListener = abort
    this.ctrl.signal.addEventListener("abort", abort, { once: true })
    if (this.ctrl.signal.aborted) abort()
  }

  start() {
    if (this.settled || this.disposed) return
    this.clearTimer()
    this.remaining = this.timeout
    this.overdueMs = 0
    this.waited = 0
    this.pausedTotal = 0
    this.pausedSince = undefined
    this.inConsumer = false
    this.activeTools = 0
    this.toolBoundaryRenewed = false
    this.usingFullTimeout = false
    this.closePhase = false
    this.runningSince = this.clock.now()
    this.ensureScheduled()
  }

  private isPaused() {
    return this.inConsumer || this.activeTools > 0
  }

  private settle(now = this.clock.now()) {
    if (this.runningSince === undefined) return
    const elapsed = Math.max(0, now - this.runningSince)
    const remaining = this.remaining
    this.runningSince = undefined
    this.overdueMs = Math.max(this.overdueMs, Math.max(0, elapsed - remaining))
    this.remaining = Math.max(0, remaining - elapsed)
    this.waited += elapsed
  }

  private refreshPauseState(now = this.clock.now()) {
    if (this.settled || this.disposed) return
    if (this.isPaused()) {
      if (this.pausedSince !== undefined) return
      this.settle(now)
      this.pausedSince = now
      return
    }
    if (this.pausedSince === undefined) return
    this.pausedTotal += Math.max(0, now - this.pausedSince)
    this.pausedSince = undefined
    this.runningSince = now
  }

  private clearTimer() {
    this.timerEpoch++
    this.cancelTimer?.()
    this.cancelTimer = undefined
    this.wakeAt = undefined
  }

  private schedule(ms: number) {
    this.cancelTimer?.()
    const epoch = ++this.timerEpoch
    this.wakeAt = this.clock.now() + ms
    this.cancelTimer = this.clock.schedule(() => {
      if (epoch !== this.timerEpoch || this.settled || this.disposed) return
      this.onWake()
    }, ms)
  }

  private ensureScheduled() {
    if (this.settled || this.disposed || this.isPaused() || this.runningSince === undefined) return
    if (this.remaining <= 0) {
      this.clearTimer()
      this.fail(this.classifyTimeout())
      return
    }
    this.overdueMs = 0
    const deadline = this.runningSince + this.remaining
    if (this.wakeAt !== undefined && this.wakeAt <= deadline) return
    if (this.wakeAt !== undefined) this.clearTimer()
    this.schedule(this.remaining)
  }

  private onWake() {
    if (this.wakeAt === undefined) return
    this.wakeAt = undefined
    const now = this.clock.now()
    if (this.isPaused()) {
      this.timerEpoch++
      this.cancelTimer?.()
      this.cancelTimer = undefined
      return
    }
    this.settle(now)
    if (this.remaining > 0) {
      this.overdueMs = 0
      this.runningSince = now
      this.schedule(this.remaining)
      return
    }
    this.fail(this.classifyTimeout())
  }

  private classifyTimeout() {
    if (this.overdueMs > 5_000) return new LocalWaitError()
    return this.timeoutError()
  }

  private timeoutError() {
    if (this.closePhase) return new CloseTimeout()
    if (this.progress.committed) return new IdleTimeout("等待新的生成内容超时，生成已中断，请重试。")
    return new IdleTimeout()
  }

  private renew() {
    this.usingFullTimeout = true
    this.remaining = this.fullTimeout
    this.overdueMs = 0
  }

  private leaveConsumer() {
    if (!this.inConsumer) return
    this.inConsumer = false
    this.refreshPauseState()
    if (this.settled || this.disposed || this.ctrl.signal.aborted) return
    this.ensureScheduled()
  }

  private beginWait() {
    if (this.settled || this.disposed) throw this.terminalError ?? new Error("Auto attempt already ended")
    let reject!: (error: unknown) => void
    const promise = new Promise<never>((_, fail) => {
      reject = fail
    })
    void promise.catch(() => {})
    const wait = { promise, reject }
    this.pending = wait
    return wait
  }

  private endWait(wait: PendingWait) {
    if (this.pending === wait) this.pending = undefined
  }

  private rejectPending(error: unknown) {
    const wait = this.pending
    if (!wait) return
    this.pending = undefined
    wait.reject(error)
  }

  private fail(error: unknown) {
    if (this.settled || this.disposed) return
    this.settle()
    this.settled = true
    this.terminalError = error
    this.rejectPending(error)
    this.ctrl.abort(error)
    this.dispose()
  }

  tool() {
    this.assert()
    this.committed = true
    this.activeTools += 1
    this.refreshPauseState()
  }

  resume() {
    if (this.activeTools > 0) this.activeTools -= 1
    if (this.activeTools > 0) return
    this.refreshPauseState()
    if (this.settled || this.disposed || this.ctrl.signal.aborted) return
    this.ensureScheduled()
  }

  assert() {
    if (this.settled || this.disposed) throw this.terminalError ?? new Error("Auto attempt already ended")
    this.ctrl.signal.throwIfAborted()
    if (!this.valid()) {
      const error = new LocalInterruption("scope-changed")
      this.ctrl.abort(error)
      throw error
    }
  }

  async *events(source: AsyncIterable<LLM.Event>) {
    const iterator = source[Symbol.asyncIterator]()
    try {
      while (true) {
        this.leaveConsumer()
        this.assert()
        const wait = this.beginWait()
        let next: IteratorResult<LLM.Event>
        try {
          next = await Promise.race([iterator.next(), wait.promise])
        } finally {
          this.endWait(wait)
        }
        this.assert()
        if (next.done) {
          this.settle()
          // Auto 关闭了 processor 的外层重试；若 SDK 迭代器在没有 finish 事件的情况下
          // 直接结束，必须在 Auto attempt 边界显式失败，才能进入统一的流不完整恢复判断。
          if (!this.progress.finish && !this.ctrl.signal.aborted)
            throw new Error("Response stream ended without a finish reason.")
          return
        }
        const event = next.value
        this.lastEventType = event.type
        this.inConsumer = true
        this.refreshPauseState()
        StreamIncomplete.observe(this.progress, event)
        if (event.type === "error") throw event.error
        if (event.type === "finish") {
          if (!this.closePhase) {
            this.closePhase = true
            this.usingFullTimeout = true
            this.remaining = this.fullTimeout
            this.overdueMs = 0
            this.clearTimer()
          }
        } else if (!this.closePhase) {
          if (isProgress(event)) {
            this.toolBoundaryRenewed = false
            this.renew()
          } else if (event.type === "tool-input-start" || event.type === "tool-call") {
            if (!this.toolBoundaryRenewed) {
              this.toolBoundaryRenewed = true
              this.renew()
            }
          }
        }
        yield event
      }
    } finally {
      this.ctrl.abort()
      this.dispose()
      // Do not wait for a provider that ignores Abort. It has no remaining write path.
      void iterator.return?.().catch(() => {})
    }
  }

  dispose() {
    if (this.disposed) return
    this.settle()
    this.disposed = true
    this.settled = true
    if (this.terminalError === undefined) this.terminalError = new Error("Auto attempt disposed")
    this.rejectPending(this.terminalError)
    this.timerEpoch++
    this.cancelTimer?.()
    this.cancelTimer = undefined
    this.wakeAt = undefined
    this.runningSince = undefined
    if (this.pausedSince !== undefined) {
      this.pausedTotal += Math.max(0, this.clock.now() - this.pausedSince)
      this.pausedSince = undefined
    }
    if (this.abortListener) {
      this.ctrl.signal.removeEventListener("abort", this.abortListener)
      this.abortListener = undefined
    }
  }
}

export * as ModelRouting from "./model-routing"
