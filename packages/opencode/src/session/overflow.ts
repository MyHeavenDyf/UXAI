import type { Config } from "@/config/config"
import { ProviderTransform } from "@/provider/transform"
import type { Provider } from "@/provider/provider"
import type { MessageV2 } from "./message-v2"

const COMPACTION_THRESHOLD = 0.85
const DESIGN_AGENTS = new Set(["octo_make", "octo_make_plan", "ict_pattern", "octo_design", "octo_code"])

export const AUTOMATIC_COMPACTION_ENABLED = true
export const CONTEXT_OVERFLOW_MESSAGE = "系统的单次处理能力已满。请点击“新建对话”重置上下文。"
/** 旧路由把预选输出预算夹到 1K;保留这一语义作为未显式指定时的缺省输出下限。 */
export const MINIMUM_OUTPUT_TOKENS = 1_024

/** 单轮 loop(一次用户消息/手动 compact)内的自动压缩尝试上限:续跑轮回灌巨型工具输出
 * (如 skill 全量重读)的场景仍可再压 —— clip-only 必救且零请求;连续压 3 次仍超限说明
 * 压力落在不可压部分,此时诚实拒绝。循环安全兜底:no-op 分支全账核算(clip-only 救援/
 * 提纯止损计数/信号失真放行)+ prompt 侧 compaction_noop 防护。 */
export const MAX_COMPACTION_ATTEMPTS = 3

export type CapacityReason = "output" | "context" | "input" | "threshold"

/**
 * 单个候选的上下文预算。输入、必需输出、可调默认输出、压缩阈值和拒绝原因在同一条
 * 纯函数里计算,预选、终检和压缩目标都复用这一结果,避免各层口径漂移。
 */
export type Capacity = {
  inputTokens: number
  requiredOutputTokens: number
  defaultOutputTokens: number
  effectiveOutputTokens: number
  contextLimit: number
  inputLimit: number
  usableInputTokens: number
  withinLimits: boolean
  overflow: boolean
  capacitySafe: boolean
  reason?: CapacityReason
}

export function defaultOutputTokens(model: Provider.Model) {
  return ProviderTransform.maxOutputTokens(model)
}

export function defaultRequiredOutputTokens(model: Provider.Model) {
  return Math.min(defaultOutputTokens(model), MINIMUM_OUTPUT_TOKENS)
}

export function capacity(input: {
  cfg?: Config.Info
  model: Provider.Model
  inputTokens: number
  requiredOutputTokens?: number
  /** 本轮实际将发送的输出上限;缺省使用候选自身默认上限。 */
  outputTokens?: number
  /** 终检使用固定实际参数,不能再静默缩减;预选/预检可调整默认输出。 */
  fixedOutput?: boolean
}): Capacity {
  const defaultOutput = defaultOutputTokens(input.model)
  const required = input.requiredOutputTokens ?? defaultRequiredOutputTokens(input.model)
  const requested = input.outputTokens ?? defaultOutput
  const fixed = input.fixedOutput === true
  const context = input.model.limit.context
  const contextKnown = context > 0
  // input=0 / 未配置表示未知容量，回退到 context；已知的正数独立输入限制仍然生效。
  const inputLimit = normalizedInputLimit(input.model)
  const inputLimitKnown = inputLimit > 0
  const outputLimit = input.model.limit.output
  const outputKnown = outputLimit > 0
  const usableInput = contextKnown || inputLimitKnown ? usable({ cfg: input.cfg ?? ({} as Config.Info), model: input.model }) : 0
  const overflow =
    input.cfg !== undefined &&
    input.cfg.compaction?.auto !== false &&
    (contextKnown || inputLimitKnown) &&
    input.inputTokens >= usableInput

  let effective = requested
  let failure: Exclude<CapacityReason, "threshold"> | undefined
  if (outputKnown && required > outputLimit) failure = "output"
  if (!fixed && outputKnown) effective = Math.min(effective, outputLimit)
  if (fixed && outputKnown && effective > outputLimit) failure ??= "output"
  if (fixed && effective < required) failure ??= "output"

  if (!fixed && contextKnown) {
    // 默认输出可缩减到必需下限,但只有确实放不下时才缩减。
    const room = context - input.inputTokens
    if (room < effective) effective = Math.max(0, room)
    if (effective < required) failure ??= "context"
  }
  if (fixed && contextKnown && input.inputTokens + effective > context) failure ??= "context"
  if (inputLimit > 0 && input.inputTokens > inputLimit) failure ??= "input"

  const withinLimits = failure === undefined
  const reason: CapacityReason | undefined = failure ?? (overflow ? "threshold" : undefined)
  return {
    inputTokens: input.inputTokens,
    requiredOutputTokens: required,
    defaultOutputTokens: defaultOutput,
    effectiveOutputTokens: effective,
    contextLimit: context,
    inputLimit,
    usableInputTokens: usableInput,
    withinLimits,
    overflow,
    capacitySafe: withinLimits && !overflow,
    reason,
  }
}

/**
 * 压缩目标使用的输入预算:既要低于既有 85%/reserved 压缩线,也要给候选默认输出
 * 留出空间,避免压缩后仍被输出预算挤爆或在终检反复判定无需压缩。
 */
function normalizedInputLimit(model: Provider.Model) {
  const input = model.limit.input
  if (input !== undefined && input > 0) return input
  return model.limit.context > 0 ? model.limit.context : 0
}

/**
 * 压缩目标使用的输入预算:既要低于既有 85%/reserved 压缩线,也要给本轮最低输出需求
 * 留出空间。默认最大输出可动态缩减,不能无条件扣掉完整默认上限(否则 32K 上下文 +
 * 32K 默认输出会算出 0 预算)。
 */
export function usableWithOutput(input: { cfg: Config.Info; model: Provider.Model; outputTokens?: number }) {
  const base = usable(input)
  const context = input.model.limit.context
  const output = input.outputTokens ?? defaultRequiredOutputTokens(input.model)
  if (context <= 0 || output <= 0) return base
  return Math.min(base, Math.max(0, context - output))
}

export function exceedsContext(input: { model: Provider.Model; input: number; agent?: string; parentAgent?: string }) {
  if (input.agent === "octo_insight") return false
  if (input.agent && DESIGN_AGENTS.has(input.agent)) return false
  if (input.agent === "proto_replanner" && input.parentAgent === "octo_make") return false
  const limit = normalizedInputLimit(input.model)
  if (limit === 0) return false
  return input.input >= limit
}

export function usable(input: { cfg: Config.Info; model: Provider.Model }) {
  const limit = normalizedInputLimit(input.model)
  // context/input 均未知时不伪造可用容量;调用方按未知容量契约不拒绝。
  if (limit === 0) return 0
  const reserved = input.cfg.compaction?.reserved
  if (reserved !== undefined) return Math.max(0, limit - reserved)
  return Math.floor(limit * COMPACTION_THRESHOLD)
}

export function isOverflow(input: { cfg: Config.Info; tokens: MessageV2.Assistant["tokens"]; model: Provider.Model }) {
  if (input.cfg.compaction?.auto === false) return false
  const limit = normalizedInputLimit(input.model)
  if (limit === 0) return false

  const count = input.tokens.input + input.tokens.cache.read + input.tokens.cache.write
  return count >= usable(input)
}

export function preflight(input: {
  cfg: Config.Info
  model: Provider.Model
  estimatedInput: number
  unavoidableInput: number
  compactionAttempted?: number
  requiredOutputTokens?: number
}) {
  const requiredOutputTokens = input.requiredOutputTokens ?? defaultRequiredOutputTokens(input.model)
  const full = capacity({
    cfg: input.cfg,
    model: input.model,
    inputTokens: input.estimatedInput,
    requiredOutputTokens,
  })
  if (full.capacitySafe) return "send" as const
  if (input.cfg.compaction?.auto === false) return full.withinLimits ? ("send" as const) : ("reject" as const)
  if ((input.compactionAttempted ?? 0) >= MAX_COMPACTION_ATTEMPTS) return "reject" as const
  const unavoidable = capacity({
    cfg: input.cfg,
    model: input.model,
    inputTokens: input.unavoidableInput,
    requiredOutputTokens,
  })
  if (!unavoidable.withinLimits) return "reject" as const
  return "compact" as const
}
