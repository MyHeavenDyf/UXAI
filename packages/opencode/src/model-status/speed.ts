/**
 * Speed inference for model status.
 *
 * 本地实测推断：只回答"这个模型最近是不是明显变慢了"，不代表服务商负载。
 * 判定刻意保守（最小样本 + 连续性 + 占比 + 恢复滞回），单次抖动不会变色。
 */

export type SpeedState = "unknown" | "normal" | "slow"

const DEFAULT_ABSOLUTE_TPS_MIN = 10
/** Image understanding tasks have different internal absolute thresholds; not user-configurable. */
export const VISION_ABSOLUTE_TTFT_MS = 10_000
export const VISION_ABSOLUTE_TPS_MIN = 5
export const VISION_ABSOLUTE_FLOOR_MS = 2_000
export const MIN_TPS_OUTPUT_TOKENS = 10

export interface SpeedSample {
  routingComparable?: boolean
  /** Time to first token in ms. */
  ttftMs: number
  /** Output tokens per second, when the caller could measure it. */
  tokensPerSec?: number
  /** Raw output token count used to ignore unreliable short-output TPS. */
  outputTokens?: number
  /** Provider-side timeout/transient outcome; counts as slow performance evidence, never as a speed sample. */
  failed?: boolean
  failureKind?: "timeout" | "transient"
  /** Monotonic timestamp (`performance.now()`); `evaluate(config, now)` must use the same clock. */
  at: number
}

export interface SpeedConfig {
  enabled: boolean
  minSamples: number
  window: number
  /** A sample is slow when ttft > max(absoluteFloorMs, baseline * slowRatio). */
  slowRatio: number
  absoluteFloorMs: number
  /** Sustained absolute TTFT ceiling independent of the relative baseline. */
  absoluteTtftMs: number
  /** Sustained absolute throughput floor (tokens/s); optional for legacy/config compatibility. */
  absoluteTpsMin?: number
  /** Share of slow samples in the window required to degrade. */
  slowShare: number
  consecutiveSlow: number
  recoverConsecutive: number
  /** No new sample for this long → conclusion expires. */
  staleMs: number
  /** P3: fall back to probe latency when there is no runtime data (off by default). */
  probeFallback: boolean
  probeAbsoluteMs: number
  probeConsecutiveSlow: number
}

export interface SpeedEvaluation {
  routingComparable?: boolean
  state: SpeedState
  samples: number
  p50Ms?: number
  p90Ms?: number
  baselineMs?: number
  tokensPerSecond?: number
  slowShare?: number
  failures?: number
  successSamples?: number
  source: "runtime" | "probe"
}

function percentile(sorted: number[], ratio: number): number | undefined {
  if (sorted.length === 0) return undefined
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1))
  return sorted[index]
}

/** 量化到 0.5s：详情只在“明显变化”时才变，避免每个样本都触发状态事件。 */
function quantize(value: number): number {
  return Math.round(value / 500) * 500
}

function formatMs(value: number): string {
  const rounded = quantize(value)
  return rounded >= 1000 ? `${(rounded / 1000).toFixed(1)}s` : `${rounded}ms`
}

/** Human readable detail for tooltips: `P90 6.0s · baseline 2.0s`. */
export function detail(evaluation: SpeedEvaluation): string | undefined {
  if (evaluation.state !== "slow" || evaluation.p90Ms === undefined) return undefined
  const parts = [`P90 ${formatMs(evaluation.p90Ms)}`]
  if (evaluation.baselineMs !== undefined) parts.push(`baseline ${formatMs(evaluation.baselineMs)}`)
  if (evaluation.source === "probe") parts.push("probe")
  return parts.join(" · ")
}

/**
 * Sliding window of latency samples with a slow-moving baseline.
 *
 * The baseline only moves on *normal* samples, so a sustained slowdown cannot
 * drag it up and mask itself. Probe samples use a fixed absolute threshold:
 * `/models` latency says nothing about relative model speed.
 */
export class SpeedTracker {
  private readonly samples: SpeedSample[] = []
  private readonly slowFlags: boolean[] = []
  private baselineMs: number | undefined
  private baselineTps: number | undefined
  private consecutiveSlow = 0
  private consecutiveNormal = 0
  private state: SpeedState = "unknown"

  constructor(
    private readonly source: "runtime" | "probe" = "runtime",
    private readonly taskKind: "text" | "vision" = "text",
  ) {}

  add(sample: SpeedSample, config: SpeedConfig): void {
    // 距上一个样本已超过结论有效期：必须先彻底重置。evaluate() 未必在两次 add 之间被调用
    // （探测兜底路径就是直接 add），只靠读路径重置会让新样本与过期的连续计数 / 基线 / 窗口
    // 结合，单个样本就能重新判慢。
    const last = this.samples[this.samples.length - 1]
    if (last !== undefined && sample.at - last.at > config.staleMs) this.clear()
    // 已经有吞吐基线、但本次拿不到 usage：吞吐信号未知，既不能算慢也不能算正常，
    // 直接不入窗，避免绕过交叉验证把 slowShare 抬高、也避免污染基线。
    if (
      this.source === "runtime" &&
      this.baselineTps !== undefined &&
      sample.tokensPerSec === undefined &&
      sample.outputTokens === undefined
    )
      return
    this.ingest(sample, this.isSlow(sample, config), config)
  }

  /** Provider-side timeout / temporary failure: negative performance evidence, not a speed sample. */
  addFailure(kind: "timeout" | "transient", config: SpeedConfig, at = performance.now()): void {
    const last = this.samples[this.samples.length - 1]
    if (last !== undefined && at - last.at > config.staleMs) this.clear()
    this.ingest({ ttftMs: 0, at, failed: true, failureKind: kind, routingComparable: true }, true, config)
  }

  private ingest(sample: SpeedSample, slow: boolean, config: SpeedConfig): void {
    this.samples.push(sample)
    this.slowFlags.push(slow)
    while (this.samples.length > config.window) {
      this.samples.shift()
      this.slowFlags.shift()
    }
    if (slow) {
      this.consecutiveSlow += 1
      this.consecutiveNormal = 0
    } else {
      this.consecutiveNormal += 1
      this.consecutiveSlow = 0
      // 基线只在正常样本上做 EMA 更新，慢样本不能把基线拖高。
      this.baselineMs = this.baselineMs === undefined ? sample.ttftMs : this.baselineMs * 0.8 + sample.ttftMs * 0.2
      if (sample.tokensPerSec !== undefined) {
        this.baselineTps =
          this.baselineTps === undefined ? sample.tokensPerSec : this.baselineTps * 0.8 + sample.tokensPerSec * 0.2
      }
    }
    const required = this.source === "probe" ? config.probeConsecutiveSlow : config.consecutiveSlow
    if (this.state === "slow") {
      if (this.consecutiveNormal >= config.recoverConsecutive) this.state = "normal"
      return
    }
    if (this.samples.length < config.minSamples) return
    if (this.consecutiveSlow >= required && this.slowShare(config) >= config.slowShare) {
      this.state = "slow"
      return
    }
    this.state = "normal"
  }

  evaluate(config: SpeedConfig, now: number): SpeedEvaluation {
    if (!config.enabled) return { state: "unknown", samples: this.samples.length, source: this.source }
    const last = this.samples[this.samples.length - 1]
    if (last === undefined || now - last.at > config.staleMs) {
      // 结论过期必须彻底重置：只清 state 会让过期的窗口 / 连续计数 / 基线继续参与下一次判定。
      this.clear()
      return { state: "unknown", samples: 0, source: this.source }
    }
    if (this.samples.length < config.minSamples) {
      // 样本不足时不得沿用旧结论：下一次 add 必须重新走完整判定。
      this.state = "unknown"
      const successSamples = this.samples.filter((item) => !item.failed).length
      return { state: "unknown", samples: this.samples.length, successSamples, source: this.source }
    }
    const successful = this.samples.filter((item) => !item.failed)
    const sorted = successful.map((item) => item.ttftMs).sort((a, b) => a - b)
    return {
      state: this.state,
      samples: this.samples.length,
      p50Ms: percentile(sorted, 0.5),
      p90Ms: percentile(sorted, 0.9),
      baselineMs: this.baselineMs,
      tokensPerSecond: this.baselineTps,
      routingComparable: this.samples.every((sample) => sample.routingComparable === true),
      slowShare: this.slowShare(config),
      failures: this.samples.length - successful.length,
      successSamples: successful.length,
      source: this.source,
    }
  }

  clear(): void {
    this.samples.length = 0
    this.slowFlags.length = 0
    this.baselineMs = undefined
    this.baselineTps = undefined
    this.consecutiveSlow = 0
    this.consecutiveNormal = 0
    this.state = "unknown"
  }

  private isSlow(sample: SpeedSample, config: SpeedConfig): boolean {
    if (this.source === "probe") return sample.ttftMs > config.probeAbsoluteMs
    const vision = this.taskKind === "vision"
    const absTtftMs = vision ? VISION_ABSOLUTE_TTFT_MS : config.absoluteTtftMs
    const absTpsMin = vision ? VISION_ABSOLUTE_TPS_MIN : (config.absoluteTpsMin ?? DEFAULT_ABSOLUTE_TPS_MIN)
    const floorMs = vision ? VISION_ABSOLUTE_FLOOR_MS : config.absoluteFloorMs
    const tpsValid =
      sample.tokensPerSec !== undefined &&
      (sample.outputTokens === undefined || sample.outputTokens >= MIN_TPS_OUTPUT_TOKENS)
    // Independent sustained absolute ceilings/floors: a model that slowly drifts or starts slow
    // cannot stay green just because its baseline has adapted to it.
    if (sample.ttftMs > absTtftMs) return true
    if (tpsValid && sample.tokensPerSec! < absTpsMin) return true
    const threshold =
      this.baselineMs === undefined ? absTtftMs : Math.max(floorMs, this.baselineMs * config.slowRatio)
    if (sample.ttftMs <= threshold) return false
    // 吞吐交叉验证：两边都有数据时必须同时变慢，避免把"prompt 长"当成模型变慢。
    // （本次缺 usage 且已有基线的情况已在 add() 里直接跳过。）
    if (!tpsValid || this.baselineTps === undefined) return true
    return sample.tokensPerSec! < this.baselineTps / config.slowRatio
  }

  /** 最近 minSamples 个样本中的慢样本占比：只看近期，长期正常历史不会拖住判定。 */
  private slowShare(config: SpeedConfig): number {
    const recent = this.slowFlags.slice(-config.minSamples)
    if (recent.length === 0) return 0
    return recent.filter(Boolean).length / recent.length
  }
}

export * as ModelStatusSpeed from "./speed"
