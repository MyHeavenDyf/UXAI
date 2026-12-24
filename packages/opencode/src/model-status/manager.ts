import { Bus } from "@/bus"
import { Instance, type InstanceContext } from "@/project/instance"
import { registerDisposer } from "@/effect/instance-registry"
import { Flag } from "@opencode-ai/core/flag/flag"
import * as Log from "@opencode-ai/core/util/log"
import { ModelKey } from "./key"
import { RequestTracker, type TrackedRequest } from "./tracker"
import {
  SpeedTracker,
  detail as speedDetail,
  type SpeedEvaluation,
  MIN_TPS_OUTPUT_TOKENS,
} from "./speed"
import { compute, signature, type ComputedStatus, type DefinitiveFlag, type HealthState } from "./engine"
import {
  ModelStatusConfig,
  INFERENCE_TIMEOUT_COOLDOWNS_MS,
  INFERENCE_TIMEOUT_EXPIRE_MS,
  type Config,
  type Overrides,
} from "./config"
import { Event, type ModelStatus } from "./schema"
import { ModelStatusClassify } from "./classify"
import { Redact } from "./redact"
import { DEFINITIVE_ACCOUNT_REASONS, DEFINITIVE_MODEL_REASONS, type ReasonCode, type RequestKind } from "./reason"

const log = Log.create({ service: "model-status" })

/** Deterministic faults that first-token evidence must never mask. */
const FIRST_TOKEN_BLOCKING_REASONS = new Set<ReasonCode>([
  ...DEFINITIVE_ACCOUNT_REASONS,
  ...DEFINITIVE_MODEL_REASONS,
  "MODEL_NOT_LISTED",
])

export interface ModelRef {
  providerID: string
  modelID: string
  modelKey: string
}

export interface InferenceTrial {
  token: symbol
  failureSeq: number
  scope?: string
}

export interface InferenceFailureRecord {
  /** Consecutive real-inference timeouts, capped at 3. */
  failureCount: number
  /** Monotonic time of the most recent real-inference timeout. */
  failedAtMono: number
  /** Monotonic time until which new Auto requests avoid this model. */
  cooldownUntilMono: number
  /** Stable integer wall-clock deadline for status/UI/protocol use. */
  cooldownUntilWall: number
  /** Monotonic natural expiry for the whole record. */
  expiresAtMono: number
  /** Monotonic sequence of the latest failure, used to reject late successes. */
  lastFailureSeq: number
  /** Single-flight recovery verification owned by one request. */
  trial?: InferenceTrial
}

export interface RoutingLease {
  trialToken?: symbol
  release: (failed?: boolean) => void
}

export interface InferenceFailureView {
  failureCount: number
  failedAtMono: number
  cooldownUntilMono: number
  expiresAtMono: number
  lastFailureSeq: number
  trialInFlight: boolean
  cooldownActive: boolean
  pendingVerification: boolean
  cooldownRemainingMs: number
  /** Wall-clock absolute cooldown deadline for status display. */
  retryAfter?: number
}

export interface InferenceVerification {
  /** Monotonic time of the real model output that established it. */
  atMono: number
  /** Request observation generation; older events cannot replace newer evidence. */
  generation?: number
}

export interface State {
  directory: string
  ctx: InstanceContext
  /** Per-model health (probe + real call observations). */
  health: Map<string, HealthState>
  /** Independent real-inference timeout records; provider probes never clear these. */
  inferenceFailures: Map<string, InferenceFailureRecord>
  /** Real-inference verification evidence; survives provider probes but not config/provider invalidation. */
  inferenceSuccess: Map<string, InferenceVerification>
  definitive: Map<string, DefinitiveFlag>
  models: Map<string, ModelRef>
  statuses: Map<string, ModelStatus>
  config: Config
  checking: Set<string>
  /** Runtime latency samples per model (real calls). */
  speed: Map<string, SpeedTracker>
  /** Comparable text/vision routing samples per model, isolated by kind. */
  routingSpeed: Map<string, SpeedTracker>
  /** Probe latency samples per model; only consulted when probeFallback is on. */
  probeSpeed: Map<string, SpeedTracker>
  routingScope?: string
  minimumGeneration?: number
  routingCooldown?: Map<string, number>
}

const states = new Map<string, State>()
const directoryOverrides = new Map<string, Overrides | undefined>()
let globalOverrides: Overrides | undefined
let disposerRegistered = false
let generationCounter = 0
let sequenceCounter = 0
let inferenceFailureSeq = 0
let clientListenerRegistered = false
let sweepTimer: ReturnType<typeof setInterval> | undefined

/**
 * In-memory observability (§9.5). No new dependencies: counters are bumped on
 * the hot paths and exposed through `metrics()` for logs / ops debugging.
 */
const counters = {
  checkStarted: 0,
  checkSuccess: 0,
  checkFailed: 0,
  checkCancelled: 0,
  checkReused: 0,
  checkLatencyMsTotal: 0,
  checkLatencyMsCount: 0,
  eventsPublished: 0,
  counterAnomalies: 0,
}
const publishLatencyMs: number[] = []

/** Observability snapshot: probe success rate, status distribution, push latency. */
export function metrics(): Record<string, unknown> {
  const distribution = { available: 0, busy: 0, unavailable: 0, unknown: 0 }
  for (const state of states.values()) {
    for (const status of state.statuses.values()) distribution[status.availability] += 1
  }
  const sorted = [...publishLatencyMs].sort((a, b) => a - b)
  const p95 = sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
  return {
    checks: {
      started: counters.checkStarted,
      success: counters.checkSuccess,
      failed: counters.checkFailed,
      cancelled: counters.checkCancelled,
      reused: counters.checkReused,
      successRate: counters.checkStarted === 0 ? 0 : counters.checkSuccess / counters.checkStarted,
      averageLatencyMs: counters.checkLatencyMsCount === 0 ? 0 : counters.checkLatencyMsTotal / counters.checkLatencyMsCount,
    },
    distribution,
    publishLatencyP95Ms: p95,
    trackedRequests: clientTracker.size(),
    counterAnomalies: counters.counterAnomalies,
    speed: speedMetrics(),
  }
}

function speedMetrics(): Record<string, unknown> {
  // 速度样本的时间戳一律用单调时钟，指标口径必须与判定口径一致。
  const now = performance.now()
  let slow = 0
  let tracked = 0
  for (const state of states.values()) {
    for (const tracker of state.speed.values()) {
      tracked += 1
      if (tracker.evaluate(state.config.speed, now).state === "slow") slow += 1
    }
  }
  return { modelsWithSamples: tracked, slowModels: slow }
}

/** Probe bookkeeping for `metrics()`; called by the health checker. */
export function recordCheck(result: "started" | "success" | "failed" | "cancelled" | "reused", latencyMs?: number): void {
  if (result === "started") counters.checkStarted += 1
  if (result === "success") counters.checkSuccess += 1
  if (result === "failed") counters.checkFailed += 1
  if (result === "cancelled") counters.checkCancelled += 1
  if (result === "reused") counters.checkReused += 1
  if (latencyMs !== undefined && Number.isFinite(latencyMs)) {
    counters.checkLatencyMsTotal += latencyMs
    counters.checkLatencyMsCount += 1
  }
}

/**
 * Client-level request bookkeeping: "is this model in use anywhere in this
 * client" must not depend on which directory the request ran in, while
 * provider health stays per directory (configs differ per project).
 */
const clientTracker = new RequestTracker()
/**
 * Logical requests that already contributed a failure observation, with the
 * strength of that observation. A later definitive error may supersede a
 * weaker one; a weaker one never overwrites a definitive one.
 */
const failedRequests = new Map<string, Map<string, "definitive" | "other">>()
/** Logical request + model pairs that already contributed one inference timeout. */
const inferenceTimeoutRequests = new Map<string, Set<string>>()
const disableListeners = new Set<(directory: string) => void>()

function overridesFor(directory: string): Overrides | undefined {
  return directoryOverrides.has(directory) ? directoryOverrides.get(directory) : globalOverrides
}

function enabledFor(directory: string): boolean {
  if (Flag.OCTO_DISABLE_MODEL_STATUS) return false
  return overridesFor(directory)?.enabled !== false
}

export function enabled(explicit?: InstanceContext): boolean {
  const ctx = explicit ?? currentContext()
  if (!ctx) return !Flag.OCTO_DISABLE_MODEL_STATUS && globalOverrides?.enabled !== false
  return enabledFor(ctx.directory)
}

/** Notified when a directory's status feature is switched off. */
export function onDisabled(listener: (directory: string) => void): () => void {
  disableListeners.add(listener)
  return () => {
    disableListeners.delete(listener)
  }
}

/**
 * Shared monotonic generation. Probe tasks capture it when they start, real
 * call results take the next value when they land, so a probe that returns
 * late can never overwrite a newer observation.
 */
export function nextGeneration(): number {
  return ++generationCounter
}

/** Current minimum health generation; older probe results are ignored. */
export function healthGeneration(ctx?: InstanceContext): number {
  return state(ctx)?.minimumGeneration ?? 0
}

function currentContext(): InstanceContext | undefined {
  try {
    return Instance.current
  } catch {
    return undefined
  }
}

function create(ctx: InstanceContext): State {
  return {
    directory: ctx.directory,
    ctx,
    health: new Map(),
    inferenceFailures: new Map(),
    inferenceSuccess: new Map(),
    definitive: new Map(),
    models: new Map(),
    statuses: new Map(),
    config: ModelStatusConfig.resolve(overridesFor(ctx.directory)),
    checking: new Set(),
    speed: new Map(),
    routingSpeed: new Map(),
    probeSpeed: new Map(),
  }
}

function dispose(directory: string): void {
  const state = states.get(directory)
  if (state) {
    state.health.clear()
    state.inferenceFailures.clear()
    state.inferenceSuccess.clear()
    state.definitive.clear()
    state.models.clear()
    state.statuses.clear()
    state.checking.clear()
    state.speed.clear()
    state.routingSpeed.clear()
    state.probeSpeed.clear()
    states.delete(directory)
    if (states.size === 0 && sweepTimer) {
      clearInterval(sweepTimer)
      sweepTimer = undefined
    }
  }
  // tracker 是进程级共享的，目录销毁时必须只清理该目录的请求，避免其他目录
  // 继续显示已经不存在的 activeRequests。
  for (const requestID of clientTracker.clearDirectory(directory)) failedRequests.delete(requestID)
  for (const listener of disableListeners) {
    try {
      listener(directory)
    } catch {
      // listeners must never break disposal
    }
  }
}

function ensureDisposer(): void {
  if (disposerRegistered) return
  disposerRegistered = true
  registerDisposer(async (directory) => {
    dispose(directory)
  })
}

function ensureClientListener(): void {
  if (clientListenerRegistered) return
  clientListenerRegistered = true
  clientTracker.onChange((modelKey) => {
    for (const state of states.values()) {
      if (!state.models.has(modelKey) && !state.statuses.has(modelKey)) continue
      recompute(state, [modelKey])
    }
  })
}

function ensureSweepTimer(): void {
  if (sweepTimer) return
  sweepTimer = setInterval(() => {
    const maxAge = Math.max(0, ...[...states.values()].map((state) => state.config.maxRequestAgeMs))
    const removed = clientTracker.sweep(Date.now(), maxAge || ModelStatusConfig.DEFAULTS.maxRequestAgeMs)
    if (removed.length) {
      for (const requestID of removed) {
        failedRequests.delete(requestID)
        inferenceTimeoutRequests.delete(requestID)
      }
      log.warn("dropped stale tracked requests", { count: removed.length, requestIDs: removed })
    }
    for (const state of states.values()) {
      const nowMono = performance.now()
      for (const [key, record] of [...state.inferenceFailures]) {
        if (nowMono >= record.expiresAtMono) state.inferenceFailures.delete(key)
      }
      recompute(state)
    }
  }, ModelStatusConfig.DEFAULTS.sweepMs)
  sweepTimer.unref?.()
}

/** Resolve (and lazily create) the state for the current instance. */
export function state(explicit?: InstanceContext): State | undefined {
  const ctx = explicit ?? currentContext()
  if (!ctx) return undefined
  if (!enabledFor(ctx.directory)) return undefined
  const existing = states.get(ctx.directory)
  if (existing) return existing
  const created = create(ctx)
  states.set(ctx.directory, created)
  ensureDisposer()
  ensureClientListener()
  ensureSweepTimer()
  return created
}

function publish(state: State, definition: { type: string }, properties: unknown): void {
  const startedAt = performance.now()
  try {
    Instance.restore(state.ctx, () => {
      void Bus.publish(definition as never, properties as never).catch((error) => {
        log.warn("publish failed", { type: definition.type, error: Redact.text(String(error)) })
      })
    })
  } catch (error) {
    log.warn("publish failed", { type: definition.type, error: Redact.text(String(error)) })
  }
  counters.eventsPublished += 1
  publishLatencyMs.push(performance.now() - startedAt)
  if (publishLatencyMs.length > 200) publishLatencyMs.shift()
}

function refFor(state: State, modelKey: string): ModelRef | undefined {
  const known = state.models.get(modelKey)
  if (known) return known
  const parsed = ModelKey.parse(modelKey)
  if (!parsed) return undefined
  return { providerID: parsed.providerID, modelID: parsed.modelID, modelKey }
}

function knownKeys(state: State): Set<string> {
  return new Set<string>([...state.models.keys(), ...state.statuses.keys()])
}

function inferenceVerificationValid(state: State, modelKey: string, nowMono = performance.now()): boolean {
  const evidence = state.inferenceSuccess.get(modelKey)
  if (!evidence) return false
  // Reuse the existing evidence freshness window, deliberately not the health TTL:
  // a probe may refresh reachability without turning real-inference verification into stale data.
  return nowMono - evidence.atMono <= state.config.speed.staleMs
}

/** Keep computed source consistent even if a probe wrote before/after the verification. */
function effectiveHealth(state: State, modelKey: string, nowMono: number): HealthState | undefined {
  const health = state.health.get(modelKey)
  if (!health) return undefined
  const verified = inferenceVerificationValid(state, modelKey, nowMono)
  if (health.status === "healthy") return { ...health, source: verified ? "inference" : "provider_api" }
  if (health.source === "inference" && !verified) return { ...health, source: "provider_api" }
  return health
}

function recompute(state: State, keys?: Iterable<string>, options?: { publish?: boolean }): void {
  const now = Date.now()
  const nowMono = performance.now()
  const publishEvents = options?.publish !== false
  const targets = keys ? new Set(keys) : knownKeys(state)
  for (const modelKey of targets) {
    const ref = refFor(state, modelKey)
    if (!ref) continue
    const counts = clientTracker.counts(modelKey)
    if (counts.active < 0 || counts.queued < 0) {
      counters.counterAnomalies += 1
      log.warn("model-status-counter-anomaly", { modelKey, active: counts.active, queued: counts.queued })
    }
    const computed = compute({
      modelKey,
      providerID: ref.providerID,
      providerInstanceId: ModelKey.providerInstanceId(ref.providerID),
      modelID: ref.modelID,
      local: counts,
      health: effectiveHealth(state, modelKey, nowMono),
      definitive: state.definitive.get(modelKey),
      checking: state.checking.has(modelKey),
      speed: speedInput(state, modelKey, nowMono),
      inference: inferenceView(state, modelKey, nowMono),
      inflightWaitMs: clientTracker.pendingWait(modelKey, nowMono),
      inflightSlowMs: state.config.inflightSlowMs,
      now,
      nowMono,
      ttlMs: state.config.ttlMs,
    })
    const previous = state.statuses.get(modelKey)
    if (previous && signature(previous as ComputedStatus) === signature(computed)) {
      state.statuses.set(modelKey, {
        ...previous,
        checkedAt: computed.checkedAt,
        updatedAt: computed.updatedAt,
        latencyMs: computed.latencyMs,
        reason: computed.reason,
        speed: computed.speed,
        speedDetail: computed.speedDetail,
        performanceConfidence: computed.performanceConfidence,
        performanceSamples: computed.performanceSamples,
        performanceMinSamples: computed.performanceMinSamples,
      })
      continue
    }
    sequenceCounter += 1
    const published: ModelStatus = { ...computed, sequence: sequenceCounter }
    state.statuses.set(modelKey, published)
    if (computed.reasonCode === "STATUS_STALE" && previous?.reasonCode !== "STATUS_STALE") {
      log.info("model-status-expired", { modelKey, providerId: ref.providerID, modelId: ref.modelID })
    }
    log.debug("model-status-change", {
      modelKey,
      providerId: ref.providerID,
      modelId: ref.modelID,
      availability: published.availability,
      reasonCode: published.reasonCode,
      activeRequests: published.activeRequests,
      queuedRequests: published.queuedRequests,
      latencyMs: published.latencyMs,
      checkedAt: published.checkedAt,
      sequence: sequenceCounter,
    })
    // 注册/批量重算时只发一次快照,避免逐模型事件泛滥
    if (publishEvents) publish(state, Event.Updated, { modelKey, status: published, sequence: sequenceCounter })
  }
}

function performanceConfidence(evaluation: SpeedEvaluation | undefined, minSamples: number) {
  if (
    !evaluation ||
    evaluation.state === "unknown" ||
    (evaluation.successSamples ?? 0) < minSamples
  )
    return "unknown" as const
  if (evaluation.routingComparable !== true) return "low" as const
  return "high" as const
}

function speedValue(evaluation: SpeedEvaluation | undefined, minSamples: number) {
  return {
    state: evaluation?.state ?? ("unknown" as const),
    detail: evaluation ? speedDetail(evaluation) : undefined,
    confidence: performanceConfidence(evaluation, minSamples),
    samples: evaluation?.successSamples ?? 0,
    minSamples,
  }
}

/** Runtime samples win; probe latency is only a fallback when explicitly enabled. */
function speedInput(state: State, modelKey: string, nowMono: number) {
  if (!state.config.speed.enabled) return undefined
  const minSamples = state.config.speed.minSamples
  const runtime = state.speed.get(modelKey)?.evaluate(state.config.speed, nowMono)
  if (runtime && runtime.state !== "unknown") return speedValue(runtime, minSamples)
  if (!state.config.speed.probeFallback) return speedValue(runtime, minSamples)
  const probe = state.probeSpeed.get(modelKey)?.evaluate(state.config.speed, nowMono)
  return speedValue(probe ?? runtime, minSamples)
}

function routingSpeedKey(modelKey: string, kind: "text" | "vision") {
  return `${modelKey}\u0000${kind}`
}

function recordSpeedSample(
  state: State,
  entry: TrackedRequest,
  metrics?: { durationMs?: number; outputTokens?: number; routingComparable?: boolean; kind?: "text" | "vision" },
): void {
  // 只统计用户可感知的请求；失败 / 取消 / 无首 token 的请求不产生样本。
  if (
    !state.config.speed.enabled ||
    !entry.counted ||
    entry.firstTokenMs === undefined ||
    entry.usedTools ||
    entry.performanceEligible === false
  )
    return
  if (metrics?.routingComparable === false) return
  const kind = metrics?.kind ?? "text"
  // 吞吐口径：只用「首 token → 结束」的生成时长。TTFT 已经作为独立信号参与判定，
  // 再算进分母会让同一段等待被算两次，长 prompt 就会被误判为生成变慢。
  // 生成时长或 token 数不可靠时一律视为未知（不伪造为 0）；短输出 TPS 不可靠，只保留 TTFT。
  const outputTokens = metrics?.outputTokens
  const generationMs = metrics?.durationMs === undefined ? undefined : metrics.durationMs - entry.firstTokenMs
  const tokensPerSec =
    outputTokens !== undefined &&
    outputTokens >= MIN_TPS_OUTPUT_TOKENS &&
    generationMs !== undefined &&
    generationMs > 0
      ? outputTokens / (generationMs / 1000)
      : undefined
  if (tokensPerSec !== undefined && !Number.isFinite(tokensPerSec)) return
  // 样本时间戳用单调时钟：系统时间前跳会让样本提前过期（结论被清空），后跳会让样本长期不失效。
  const now = performance.now()
  const sample = {
    ttftMs: entry.firstTokenMs,
    tokensPerSec,
    outputTokens,
    at: now,
    routingComparable: metrics?.routingComparable,
  }
  let tracker: SpeedTracker | undefined
  let before: SpeedEvaluation["state"] | undefined
  if (kind !== "vision") {
    tracker = state.speed.get(entry.modelKey)
    if (!tracker) {
      tracker = new SpeedTracker("runtime", "text")
      state.speed.set(entry.modelKey, tracker)
    }
    before = tracker.evaluate(state.config.speed, now).state
    // 全局状态速度只承载 text：vision 样本仅进入独立的 vision 路由窗口。
    tracker.add(sample, state.config.speed)
  }
  if (metrics?.routingComparable === true) {
    const routingKey = routingSpeedKey(entry.modelKey, kind)
    let routing = state.routingSpeed.get(routingKey)
    if (!routing) {
      routing = new SpeedTracker("runtime", kind)
      state.routingSpeed.set(routingKey, routing)
    }
    routing.add({ ...sample, routingComparable: true }, state.config.speed)
  }
  const after = tracker?.evaluate(state.config.speed, now)
  if (tracker && after && before !== after.state && after.state !== "unknown") {
    log.info(after.state === "slow" ? "model-status-speed:degraded" : "model-status-speed:recovered", {
      modelKey: entry.modelKey,
      providerId: entry.providerID,
      modelId: entry.modelID,
      samples: after.samples,
      p90Ms: after.p90Ms,
      baselineMs: after.baselineMs,
      slowShare: after.slowShare,
      source: after.source,
    })
  }
  recompute(state, [entry.modelKey])
}

/** Probe latency sample (P3 fallback); ignored unless `speed.probe_fallback` is on. */
export function recordProbeSpeed(modelKey: string, latencyMs: number, ctx?: InstanceContext): void {
  const current = state(ctx)
  if (!current || !current.config.speed.enabled || !current.config.speed.probeFallback) return
  let tracker = current.probeSpeed.get(modelKey)
  if (!tracker) {
    tracker = new SpeedTracker("probe")
    current.probeSpeed.set(modelKey, tracker)
  }
  tracker.add({ ttftMs: latencyMs, at: performance.now() }, current.config.speed)
  recompute(current, [modelKey])
}

function keysOfProvider(state: State, providerID: string): string[] {
  return [...knownKeys(state)].filter((key) => ModelKey.parse(key)?.providerID === providerID)
}

function applyHealth(
  state: State,
  modelKey: string,
  next: HealthState,
  options?: { publish?: boolean; realInferenceSuccess?: boolean },
): boolean {
  if (next.generation < (state.minimumGeneration ?? 0)) return false
  const previous = state.health.get(modelKey)
  // A real inference success that lands after an earlier-starting provider probe
  // still wins: the probe only proved reachability, the real call proved the model works.
  const supersedesProbe =
    options?.realInferenceSuccess === true && previous?.origin === "probe" && previous.generation > next.generation
  const verification = state.inferenceSuccess.get(modelKey)
  if (
    verification !== undefined &&
    inferenceVerificationValid(state, modelKey) &&
    verification.generation !== undefined &&
    next.generation < verification.generation &&
    !supersedesProbe
  )
    return false
  if (previous && next.generation < previous.generation && !supersedesProbe) return false
  // 所有写入方都补上单调时间戳：过期判断不能依赖系统时间。
  state.health.set(modelKey, {
    ...next,
    generation: supersedesProbe && previous ? Math.max(previous.generation, next.generation) : next.generation,
    checkedAtMono: next.checkedAtMono ?? performance.now(),
    retryAfterMono: next.retryAfterMono ?? (next.retryAfter !== undefined ? performance.now() + (next.retryAfter - next.checkedAt) : undefined),
  })
  recompute(state, [modelKey], options)
  return true
}

function healthBase(state: State, modelKey: string, now: number, generation = nextGeneration()): HealthState {
  const previous = state.health.get(modelKey)
  return {
    providerInstanceId: ModelKey.providerInstanceId(ModelKey.parse(modelKey)?.providerID ?? ""),
    status: "unknown",
    checkedAt: now,
    checkedAtMono: performance.now(),
    consecutiveFailures: previous?.consecutiveFailures ?? 0,
    source: previous?.source ?? "provider_api",
    origin: "request",
    generation,
  }
}

function recordFailure(
  state: State,
  providerID: string,
  modelID: string,
  classification: ModelStatusClassify.Classification,
  message: string,
  generation?: number,
): void {
  const now = Date.now()
  const modelKey = ModelKey.make(providerID, modelID)
  if (classification.kind === "client_stream" || classification.kind === "sdk_error") return

  if (classification.kind === "definitive") {
    if (classification.scope === "model") {
      const previous = state.definitive.get(modelKey)
      const stale =
        generation !== undefined &&
        ((previous?.generation !== undefined && generation < previous.generation) ||
          (state.health.get(modelKey)?.generation ?? 0) > generation)
      if (stale) return
      state.definitive.set(modelKey, {
        reasonCode: classification.reasonCode as never,
        at: now,
        generation,
      })
      recompute(state, [modelKey])
      return
    }
    // account level: every model of this provider instance in this directory
    for (const key of keysOfProvider(state, providerID)) {
      applyHealth(state, key, {
        ...healthBase(state, key, now, generation),
        status: "unavailable",
        errorCode: classification.reasonCode,
        errorMessage: message,
      })
    }
    return
  }

  const base = healthBase(state, modelKey, now, generation)
  if (classification.kind === "network") {
    applyHealth(state, modelKey, { ...base, status: "unknown", errorCode: "NETWORK_ERROR", errorMessage: message })
    return
  }
  if (classification.kind === "rate_limited") {
    applyHealth(state, modelKey, {
      ...base,
      status: "degraded",
      errorCode: "PROVIDER_RATE_LIMITED",
      errorMessage: message,
      retryAfter: classification.retryAfterMs !== undefined ? now + classification.retryAfterMs : undefined,
    })
    return
  }
  if (classification.kind === "busy") {
    applyHealth(state, modelKey, { ...base, status: "degraded", errorCode: "PROVIDER_BUSY", errorMessage: message })
    return
  }
  if (classification.kind === "stream_incomplete" || classification.kind === "empty_response") {
    const failures = base.consecutiveFailures + 1
    const status =
      failures >= state.config.unavailableThreshold
        ? "unavailable"
        : failures >= state.config.degradedThreshold
          ? "degraded"
          : "unknown"
    applyHealth(state, modelKey, {
      ...base,
      status,
      consecutiveFailures: failures,
      errorCode: classification.kind === "empty_response" ? "PROVIDER_ERROR_TRANSIENT" : "STREAM_INCOMPLETE",
      errorMessage: message,
    })
    return
  }
  if (classification.kind === "unknown") {
    // 无法确认是 provider 侧失败（可能是客户端异常）：只记录未知，绝不升级为红/黄。
    applyHealth(state, modelKey, { ...base, status: "unknown", errorCode: "STATUS_UNKNOWN", errorMessage: message })
    return
  }
  const failures = base.consecutiveFailures + 1
  const status =
    failures >= state.config.unavailableThreshold
      ? "unavailable"
      : failures >= state.config.degradedThreshold
        ? "degraded"
        : "unknown"
  const errorCode: ReasonCode = classification.kind === "timeout" ? "REQUEST_TIMEOUT" : "PROVIDER_ERROR_TRANSIENT"
  applyHealth(state, modelKey, {
    ...base,
    status,
    consecutiveFailures: failures,
    errorCode: status === "unavailable" ? "PROVIDER_UNAVAILABLE" : errorCode,
    errorMessage: message,
  })
}

function inferenceView(state: State, modelKey: string, nowMono: number): InferenceFailureView | undefined {
  const record = state.inferenceFailures.get(modelKey)
  if (!record || nowMono >= record.expiresAtMono) return undefined
  const cooldownActive = nowMono < record.cooldownUntilMono
  const remaining = Math.max(0, record.cooldownUntilMono - nowMono)
  return {
    failureCount: record.failureCount,
    failedAtMono: record.failedAtMono,
    cooldownUntilMono: record.cooldownUntilMono,
    expiresAtMono: record.expiresAtMono,
    lastFailureSeq: record.lastFailureSeq,
    trialInFlight: record.trial !== undefined,
    cooldownActive,
    pendingVerification: !cooldownActive,
    cooldownRemainingMs: remaining,
    ...(cooldownActive ? { retryAfter: record.cooldownUntilWall } : {}),
  }
}

/**
 * Record one real-inference timeout for a model in the current directory scope.
 * Provider list probes and ordinary request successes never clear this record;
 * only a later trusted primary inference success or scope expiry does.
 */
export function recordInferenceTimeout(
  modelKey: string,
  requestID?: string,
  ctx?: InstanceContext,
): InferenceFailureRecord | undefined {
  const current = state(ctx)
  if (!current) return undefined
  if (requestID) {
    const seen = inferenceTimeoutRequests.get(requestID)
    if (seen?.has(modelKey)) return current.inferenceFailures.get(modelKey)
    if (seen) seen.add(modelKey)
    else inferenceTimeoutRequests.set(requestID, new Set([modelKey]))
  }
  const entry = requestID ? clientTracker.get(requestID) : undefined
  if (entry && (entry.healthGeneration ?? 0) < (current.minimumGeneration ?? 0)) {
    return current.inferenceFailures.get(modelKey)
  }
  const generation = entry?.observationGeneration
  const currentHealth = current.health.get(modelKey)
  if (
    entry !== undefined &&
    generation !== undefined &&
    currentHealth !== undefined &&
    currentHealth.generation > generation
  ) {
    // An older request's timeout cannot overwrite a newer health observation.
    return current.inferenceFailures.get(modelKey)
  }
  const evidence = current.inferenceSuccess.get(modelKey)
  if (
    evidence !== undefined &&
    generation !== undefined &&
    evidence.generation !== undefined &&
    evidence.generation > generation &&
    inferenceVerificationValid(current, modelKey)
  ) {
    // A late timeout from an older request must not revoke a newer real success
    // or install a cooldown against the newer request's state.
    return current.inferenceFailures.get(modelKey)
  }
  const nowMono = performance.now()
  const nowWall = Date.now()
  const previous = current.inferenceFailures.get(modelKey)
  const active = previous && nowMono < previous.expiresAtMono ? previous : undefined
  const failureCount = Math.min(3, (active?.failureCount ?? 0) + 1)
  const cooldownMs = INFERENCE_TIMEOUT_COOLDOWNS_MS[Math.min(failureCount, 3) - 1] ?? INFERENCE_TIMEOUT_COOLDOWNS_MS[2]
  const record: InferenceFailureRecord = {
    failureCount,
    failedAtMono: nowMono,
    cooldownUntilMono: Math.max(active?.cooldownUntilMono ?? 0, nowMono + cooldownMs),
    cooldownUntilWall: Math.max(0, Math.trunc(Math.max(active?.cooldownUntilWall ?? 0, nowWall + cooldownMs))),
    expiresAtMono: nowMono + INFERENCE_TIMEOUT_EXPIRE_MS,
    lastFailureSeq: ++inferenceFailureSeq,
  }
  current.inferenceFailures.set(modelKey, record)
  log.info("model-inference-timeout", {
    modelKey,
    failureCount,
    cooldownMs,
    cooldownUntilWall: record.cooldownUntilWall,
    cooldownUntilMono: record.cooldownUntilMono,
    expiresAtMono: record.expiresAtMono,
  })
  recompute(current, [modelKey])
  return record
}

export function inferenceFailure(modelKey: string, ctx?: InstanceContext): InferenceFailureRecord | undefined {
  const current = state(ctx)
  if (!current) return undefined
  const record = current.inferenceFailures.get(modelKey)
  if (!record || performance.now() >= record.expiresAtMono) return undefined
  return record
}

export function clearInferenceFailures(ctx?: InstanceContext): void {
  const current = state(ctx)
  if (!current) return
  if (!current.inferenceFailures.size) return
  current.inferenceFailures.clear()
  recompute(current)
}

/** True only while a real inference cooldown is still active for this model. */
export function inferenceCooldownActive(key: string, ctx?: InstanceContext): boolean {
  const current = state(ctx)
  if (!current) return false
  const record = current.inferenceFailures.get(key)
  if (!record) return false
  const now = performance.now()
  return now < record.expiresAtMono && now < record.cooldownUntilMono
}

/** Validate that a request still owns the current recovery trial for this model/scope. */
export function routingTrialValid(
  key: string,
  token: symbol,
  ctx?: InstanceContext,
  scope?: string,
): boolean {
  const current = state(ctx)
  if (!current) return false
  const record = current.inferenceFailures.get(key)
  if (!record) return false
  const now = performance.now()
  if (now >= record.expiresAtMono || now < record.cooldownUntilMono) return false
  if (!record.trial || record.trial.token !== token) return false
  if (record.trial.failureSeq !== record.lastFailureSeq) return false
  if (scope !== undefined && record.trial.scope !== scope) return false
  return true
}

/** Release logical-request dedupe bookkeeping when the whole Auto stream ends. */
export function releaseInferenceRequest(requestID: string): void {
  inferenceTimeoutRequests.delete(requestID)
}

/** First valid model output: establish verification evidence without claiming the whole request succeeded. */
function recordInferenceVerification(state: State, entry: TrackedRequest): boolean {
  const modelKey = entry.modelKey
  const generation = entry.observationGeneration
  const nowMono = performance.now()
  const existing = state.inferenceSuccess.get(modelKey)
  if (
    existing !== undefined &&
    inferenceVerificationValid(state, modelKey, nowMono) &&
    existing.generation !== undefined &&
    generation !== undefined &&
    existing.generation > generation
  )
    return false

  const health = state.health.get(modelKey)
  if (health !== undefined && generation !== undefined && health.generation > generation) {
    // A late first token from an older request must not rewrite a newer health observation
    // (probe, failure, or success). Full request success keeps its own probe-supersede rule.
    return false
  }

  state.inferenceSuccess.set(modelKey, { atMono: nowMono, generation })

  // Historical real-timeout records older than this primary request should not mask
  // current real output. Newer/concurrent timeout records still take precedence.
  const failure = state.inferenceFailures.get(modelKey)
  if (
    failure !== undefined &&
    entry.kind === "primary" &&
    entry.inferenceSeqAtStart !== undefined &&
    failure.lastFailureSeq <= entry.inferenceSeqAtStart
  ) {
    state.inferenceFailures.delete(modelKey)
    log.info("model-inference-recovered", {
      requestID: entry.requestID,
      providerId: entry.providerID,
      modelId: entry.modelID,
      source: "first-token",
    })
  }

  const blocking = health?.errorCode !== undefined && FIRST_TOKEN_BLOCKING_REASONS.has(health.errorCode)
  const promotable = health === undefined || health.status === "healthy" || (health.status === "unknown" && !blocking)
  let applied = false
  if (promotable && generation !== undefined) {
    applied = applyHealth(
      state,
      modelKey,
      {
        ...healthBase(state, modelKey, Date.now(), generation),
        status: "healthy",
        source: "inference",
        consecutiveFailures: health?.consecutiveFailures ?? 0,
        ...(health?.latencyMs !== undefined ? { latencyMs: health.latencyMs } : {}),
      },
      { publish: true },
    )
  }
  if (!applied) recompute(state, [modelKey])
  return true
}

function recordInferenceSuccess(state: State, modelKey: string, generation?: number): boolean {
  const nowMono = performance.now()
  const existing = state.inferenceSuccess.get(modelKey)
  if (
    existing !== undefined &&
    inferenceVerificationValid(state, modelKey, nowMono) &&
    existing.generation !== undefined &&
    generation !== undefined &&
    existing.generation > generation
  )
    return false
  const now = Date.now()
  const applied = applyHealth(
    state,
    modelKey,
    {
      ...healthBase(state, modelKey, now, generation),
      status: "healthy",
      consecutiveFailures: 0,
      source: "inference",
    },
    { realInferenceSuccess: true },
  )
  if (applied) {
    state.inferenceSuccess.set(modelKey, {
      atMono: nowMono,
      generation: generation ?? state.health.get(modelKey)?.generation,
    })
  }
  return applied
}

function recordSuccess(state: State, providerID: string, modelID: string, generation?: number): void {
  const modelKey = ModelKey.make(providerID, modelID)
  const definitive = state.definitive.get(modelKey)
  const clearsDefinitive =
    definitive !== undefined &&
    (generation === undefined || definitive.generation === undefined || definitive.generation <= generation)
  if (clearsDefinitive) state.definitive.delete(modelKey)
  const applied = recordInferenceSuccess(state, modelKey, generation)
  if (!applied && clearsDefinitive && definitive !== undefined) {
    state.definitive.set(modelKey, definitive)
    recompute(state, [modelKey])
  }
}

// ---------------------------------------------------------------- tracking

function recordFailureSpeedSample(state: State, entry: TrackedRequest, kind: "timeout" | "transient"): void {
  if (!state.config.speed.enabled || !entry.counted || entry.usedTools || entry.performanceEligible === false) return
  const now = performance.now()
  if (entry.speedKind !== "vision") {
    let tracker = state.speed.get(entry.modelKey)
    if (!tracker) {
      tracker = new SpeedTracker("runtime", "text")
      state.speed.set(entry.modelKey, tracker)
    }
    tracker.addFailure(kind, state.config.speed, now)
  }
  if (entry.speedKind) {
    const routingKey = routingSpeedKey(entry.modelKey, entry.speedKind)
    let routing = state.routingSpeed.get(routingKey)
    if (!routing) {
      routing = new SpeedTracker("runtime", entry.speedKind)
      state.routingSpeed.set(routingKey, routing)
    }
    routing.addFailure(kind, state.config.speed, now)
  }
}

export const track = {
  begin(
    input: {
      requestID: string
      sessionID?: string
      providerID: string
      modelID: string
      kind: RequestKind
      attempt?: number
      speedKind?: "text" | "vision"
      performanceEligible?: boolean
    },
    ctx?: InstanceContext,
  ): void {
    const current = state(ctx)
    if (!current) return
    const entry = clientTracker.begin({ ...input, directory: current.directory })
    entry.healthGeneration = current.minimumGeneration ?? 0
    entry.observationGeneration = nextGeneration()
    entry.inferenceSeqAtStart = inferenceFailureSeq
    log.debug("model-request:start", {
      requestID: input.requestID,
      providerId: input.providerID,
      modelId: input.modelID,
      kind: input.kind,
    })
  },
  sent(requestID: string, ctx?: InstanceContext): void {
    if (!state(ctx)) return
    clientTracker.sent(requestID)
  },
  tool(requestID: string): void {
    clientTracker.usedTool(requestID)
  },
  /** Real non-empty model progress used for recovery trust, separate from speed TTFT. */
  progress(requestID: string): void {
    clientTracker.progress(requestID)
  },
  firstToken(requestID: string, latencyMs: number, ctx?: InstanceContext): void {
    const current = state(ctx)
    if (!current) return
    clientTracker.firstToken(requestID, latencyMs)
    const entry = clientTracker.get(requestID)
    if (!entry) return
    if ((entry.healthGeneration ?? 0) < (current.minimumGeneration ?? 0)) return
    recordInferenceVerification(current, entry)
  },
  /** A retry was scheduled by the caller (processor level). */
  retrying(requestID: string, attempt?: number, ctx?: InstanceContext): void {
    if (!state(ctx)) return
    clientTracker.retrying(requestID, attempt)
  },
  /**
   * An attempt failed; the logical request may still be retried.
   *
   * A logical request contributes **at most one** failure observation: retries
   * of the same requestID must not escalate the provider to unavailable. A
   * definitive error may still supersede an earlier weaker observation (e.g.
   * 500 then 401), and an ignored error (user cancel) consumes nothing.
   */
  attemptFailed(requestID: string, error?: unknown, ctx?: InstanceContext): void {
    const current = state(ctx)
    if (!current) return
    const entry = clientTracker.get(requestID)
    clientTracker.attemptFailed(requestID)
    if (!entry || error === undefined) return
    if ((entry.healthGeneration ?? 0) < (current.minimumGeneration ?? 0)) return
    const extracted = ModelStatusClassify.extract(error)
    const classification = ModelStatusClassify.classify(extracted)
    if (classification.kind === "ignore") return
    if (classification.kind === "client_stream" || classification.kind === "sdk_error") return
    const observed = failedRequests.get(requestID)?.get(entry.modelKey)
    const definitive = classification.kind === "definitive"
    if (observed === "definitive") return
    if (observed && !definitive) return
    let byModel = failedRequests.get(requestID)
    if (!byModel) {
      byModel = new Map()
      failedRequests.set(requestID, byModel)
    }
    byModel.set(entry.modelKey, definitive ? "definitive" : "other")
    if (!observed && (classification.kind === "timeout" || classification.kind === "transient")) {
      recordFailureSpeedSample(current, entry, classification.kind)
    }
    log.info("model-request:failed", {
      requestID,
      providerId: entry.providerID,
      modelId: entry.modelID,
      reasonCode: classification.reasonCode,
    })
    recordFailure(
      current,
      entry.providerID,
      entry.modelID,
      classification,
      Redact.text(extracted.message) ?? "",
      entry.observationGeneration,
    )
  },
  /** Terminal state for a logical request. Idempotent. */
  end(
    requestID: string,
    outcome?: "success" | "failed" | "cancelled",
    ctx?: InstanceContext,
    metrics?: { durationMs?: number; outputTokens?: number; routingComparable?: boolean; kind?: "text" | "vision" },
  ): void {
    const current = state(ctx)
    failedRequests.delete(requestID)
    inferenceTimeoutRequests.delete(requestID)
    if (!current) {
      clientTracker.end(requestID)
      return
    }
    const entry = clientTracker.get(requestID)
    if (!clientTracker.end(requestID)) return
    log.info(`model-request:${outcome ?? "ended"}`, {
      requestID,
      providerId: entry?.providerID,
      modelId: entry?.modelID,
    })
    if (outcome !== "success" || !entry) return
    if ((entry.healthGeneration ?? 0) < (current.minimumGeneration ?? 0)) return
    recordSuccess(current, entry.providerID, entry.modelID, entry.observationGeneration)
    recordSpeedSample(current, entry, metrics)
    if (entry.kind === "primary" && entry.recoveryProgress === true) {
      const record = current.inferenceFailures.get(entry.modelKey)
      if (record && record.lastFailureSeq <= (entry.inferenceSeqAtStart ?? -1)) {
        current.inferenceFailures.delete(entry.modelKey)
        log.info("model-inference-recovered", {
          requestID,
          providerId: entry.providerID,
          modelId: entry.modelID,
          source: "primary-inference",
        })
        recompute(current, [entry.modelKey])
      }
    }
  },
}

// ---------------------------------------------------------------- queries

export function registerModels(models: { providerID: string; modelID: string }[], ctx?: InstanceContext): void {
  const current = state(ctx)
  if (!current) return
  const next = new Map<string, ModelRef>()
  for (const model of models) {
    const modelKey = ModelKey.make(model.providerID, model.modelID)
    next.set(modelKey, { providerID: model.providerID, modelID: model.modelID, modelKey })
  }
  const firstRegistration = current.models.size === 0 && next.size > 0
  const changed = next.size !== current.models.size || [...next.keys()].some((key) => !current.models.has(key))
  current.models = next
  for (const key of [...current.statuses.keys()]) {
    if (!next.has(key)) {
      current.statuses.delete(key)
      current.health.delete(key)
      current.definitive.delete(key)
      current.checking.delete(key)
    }
  }
  recompute(current, undefined, { publish: false })
  if (firstRegistration) publishSnapshot(current, "init")
  else if (changed) publishSnapshot(current, "config-changed")
}

export function list(ctx?: InstanceContext): ModelStatus[] {
  const current = state(ctx)
  if (!current) return []
  // 读接口不产生事件：查询不应改变 sequence 或推送状态变化。
  recompute(current, undefined, { publish: false })
  return [...current.statuses.values()].sort((a, b) => a.modelKey.localeCompare(b.modelKey))
}

export function get(modelKey: string, ctx?: InstanceContext): ModelStatus | undefined {
  const current = state(ctx)
  if (!current) return undefined
  const known = current.models.has(modelKey) || clientTracker.list().some((entry) => entry.modelKey === modelKey)
  if (!known) return undefined
  recompute(current, [modelKey], { publish: false })
  return current.statuses.get(modelKey)
}

export function sequence(): number {
  return sequenceCounter
}

/** Snapshot and sequence captured in one synchronous step (atomic). */
export function snapshot(ctx?: InstanceContext): { sequence: number; models: ModelStatus[] } {
  const current = state(ctx)
  if (!current) return { sequence: sequenceCounter, models: [] }
  recompute(current, undefined, { publish: false })
  return { sequence: sequenceCounter, models: [...current.statuses.values()].sort((a, b) => a.modelKey.localeCompare(b.modelKey)) }
}

export function publishSnapshot(
  target: State | undefined,
  reason: "init" | "config-changed" | "check-batch-completed" | "reconnect",
): void {
  const current = target ?? state()
  if (!current) return
  recompute(current, undefined, { publish: false })
  sequenceCounter += 1
  publish(current, Event.Snapshot, {
    models: [...current.statuses.values()].sort((a, b) => a.modelKey.localeCompare(b.modelKey)),
    sequence: sequenceCounter,
    reason,
  })
}

/** Publish a full snapshot for an explicit instance context. */
export function publishSnapshotFor(
  ctx: InstanceContext | undefined,
  reason: "init" | "config-changed" | "check-batch-completed" | "reconnect",
): void {
  publishSnapshot(state(ctx), reason)
}

// ---------------------------------------------------------------- health

export function setChecking(modelKeys: string[], checking: boolean, ctx?: InstanceContext): void {
  const current = state(ctx)
  if (!current) return
  for (const key of modelKeys) {
    if (checking) current.checking.add(key)
    else current.checking.delete(key)
  }
  recompute(current, modelKeys)
}

export function applyProbeResult(
  modelKey: string,
  result: Omit<HealthState, "providerInstanceId">,
  ctx?: InstanceContext,
  options?: { publish?: boolean },
): boolean {
  const current = state(ctx)
  if (!current) return false
  const providerID = ModelKey.parse(modelKey)?.providerID ?? ""
  return applyHealth(
    current,
    modelKey,
    { ...result, origin: "probe", providerInstanceId: ModelKey.providerInstanceId(providerID) },
    options,
  )
}

export function health(modelKey: string, ctx?: InstanceContext): HealthState | undefined {
  return state(ctx)?.health.get(modelKey)
}

/** True while a real-inference success still counts as valid verification evidence. */
export function hasInferenceSuccess(modelKey: string, ctx?: InstanceContext): boolean {
  const current = state(ctx)
  if (!current) return false
  return inferenceVerificationValid(current, modelKey)
}

/** Internal read: same TTL and monotonic cooldown as the existing indicator. No events or I/O. */
export function routingSnapshot(modelKey: string, ctx?: InstanceContext, kind: "text" | "vision" = "text") {
  const current = state(ctx)
  const status = get(modelKey, ctx)
  const now = performance.now()
  const speed = current?.routingSpeed
    .get(routingSpeedKey(modelKey, kind))
    ?.evaluate(current.config.speed, now)
  const health = current?.health.get(modelKey)
  const inflightWaitMs = clientTracker.pendingWait(modelKey, now, kind)
  const localSlowReason = status?.reasonCode === "LOCAL_SPEED_SLOW" || status?.reasonCode === "LOCAL_INFLIGHT_SLOW"
  const healthy =
    health !== undefined &&
    health.status === "healthy" &&
    now - (health.checkedAtMono ?? health.checkedAt) <= (current?.config.ttlMs ?? 0)
  const availability = localSlowReason && healthy ? "available" : (status?.availability ?? "unknown")
  const reasonCode = localSlowReason && healthy ? "IDLE" : status?.reasonCode
  const inference = current ? inferenceView(current, modelKey, now) : undefined
  return {
    ...(inference ? { inference } : {}),
    availability,
    reasonCode,
    healthConfidence: status?.healthConfidence ?? "low",
    ttftMs: speed?.p50Ms ?? null,
    tokensPerSecond: speed?.tokensPerSecond ?? null,
    sampleCount: speed?.samples ?? 0,
    performanceFresh:
      speed?.state !== undefined &&
      speed.state !== "unknown" &&
      speed.routingComparable === true &&
      (speed.successSamples ?? 0) >= (current?.config.speed.minSamples ?? ModelStatusConfig.DEFAULTS.speed.minSamples),
    performanceConfidence: speed
      ? performanceConfidence(speed, current?.config.speed.minSamples ?? ModelStatusConfig.DEFAULTS.speed.minSamples)
      : "unknown",
    performanceSlow: speed?.state === "slow",
    inflightWaitMs: Math.round(inflightWaitMs),
    suspectedSlow: current ? inflightWaitMs >= current.config.inflightRiskMs : false,
    retryAfterMs: Math.max(0, (health?.retryAfterMono ?? 0) - now),
  }
}

export function checkRoutingScope(scope: string, ctx?: InstanceContext) {
  const current = state(ctx)
  if (!current || current.routingScope === scope) return
  const changed = current.routingScope !== undefined
  current.routingScope = scope
  if (!changed) return
  current.routingCooldown?.clear()
  invalidateHealth(ctx)
}

export function routingEligible(key: string, ctx?: InstanceContext) {
  const current = state(ctx)
  if (!current) return false
  return (current.routingCooldown?.get(key) ?? 0) <= performance.now()
}

export function acquireRouting(
  key: string,
  ctx?: InstanceContext,
  options?: { ignoreInference?: boolean; scope?: string },
): RoutingLease | undefined {
  if (!routingEligible(key, ctx)) return
  const current = state(ctx)!
  const now = performance.now()
  const record = current.inferenceFailures.get(key)
  const active = record && now < record.expiresAtMono ? record : undefined
  const cooldown = active && now < active.cooldownUntilMono
  const pending = active && now >= active.cooldownUntilMono
  if (!options?.ignoreInference && active) {
    if (cooldown) return
    if (pending && active.trial) return
  }
  const trial = !options?.ignoreInference && pending && !active?.trial
  const trialToken = trial ? Symbol("inference-trial") : undefined
  const trialSeq = trial ? active?.lastFailureSeq : undefined
  if (trial && active && trialToken !== undefined) {
    active.trial = { token: trialToken, failureSeq: active.lastFailureSeq, scope: options?.scope }
    recompute(current, [key])
  }
  let released = false
  let failureApplied = false
  return {
    trialToken,
    release: (failed = false) => {
      const currentRecord = current.inferenceFailures.get(key)
      const unchanged =
        active === undefined
          ? currentRecord === undefined
          : currentRecord === active &&
            (trialSeq === undefined || currentRecord.lastFailureSeq === trialSeq)
      if (!released) {
        released = true
        if (trial && active && unchanged && active.trial?.token === trialToken) {
          active.trial = undefined
          recompute(current, [key])
        }
      }
      if (!failed || failureApplied) return
      failureApplied = true
      const newerTrial = currentRecord?.trial !== undefined && currentRecord.trial.token !== trialToken
      if (
        !unchanged ||
        newerTrial ||
        (currentRecord !== undefined && performance.now() < currentRecord.cooldownUntilMono)
      )
        return
      current.routingCooldown ??= new Map()
      current.routingCooldown.set(key, performance.now() + 15_000)
    },
  }
}

export function clearDefinitive(modelKey: string, ctx?: InstanceContext): void {
  const current = state(ctx)
  if (!current) return
  if (current.definitive.delete(modelKey)) recompute(current, [modelKey])
}

/** Drop cached provider health (config / catalog changed) and republish. */
export function invalidateHealth(ctx?: InstanceContext): void {
  const current = state(ctx)
  if (!current) return
  current.minimumGeneration = nextGeneration()
  current.health.clear()
  current.inferenceSuccess.clear()
  current.speed.clear()
  current.routingSpeed.clear()
  current.probeSpeed.clear()
  current.definitive.clear()
  current.checking.clear()
  recompute(current)
  publishSnapshot(current, "config-changed")
}

/** Drop only the health/speed caches of the providers whose catalog entry changed. */
export function invalidateProviders(providerIDs: Iterable<string>, ctx?: InstanceContext): void {
  const current = state(ctx)
  if (!current) return
  const affected = new Set(providerIDs)
  if (!affected.size) return
  const baseKey = (key: string) => key.split("\0")[0] ?? key
  const matches = (key: string) => {
    const parsed = ModelKey.parse(baseKey(key))
    return parsed !== undefined && affected.has(parsed.providerID)
  }
  const touched = new Set<string>()
  const deleteFrom = <T>(map: Map<string, T>) => {
    for (const key of [...map.keys()]) {
      if (!matches(key)) continue
      touched.add(baseKey(key))
      map.delete(key)
    }
  }
  deleteFrom(current.health)
  deleteFrom(current.inferenceFailures)
  deleteFrom(current.inferenceSuccess)
  deleteFrom(current.definitive)
  deleteFrom(current.speed)
  deleteFrom(current.routingSpeed)
  deleteFrom(current.probeSpeed)
  for (const key of [...current.checking]) {
    if (!matches(key)) continue
    touched.add(key)
    current.checking.delete(key)
  }
  if (!touched.size) return
  current.minimumGeneration = nextGeneration()
  recompute(current, touched, { publish: false })
  publishSnapshot(current, "config-changed")
}

// ---------------------------------------------------------------- lifecycle

export function configure(next: Overrides | undefined, explicit?: InstanceContext): void {
  const ctx = explicit ?? currentContext()
  if (!ctx) {
    globalOverrides = next
    for (const [directory, current] of [...states]) {
      if (directoryOverrides.has(directory)) continue
      if (!enabledFor(directory)) dispose(directory)
      else current.config = ModelStatusConfig.resolve(overridesFor(directory))
    }
    return
  }
  directoryOverrides.set(ctx.directory, next)
  if (!enabledFor(ctx.directory)) {
    dispose(ctx.directory)
    return
  }
  const current = states.get(ctx.directory)
  if (current) current.config = ModelStatusConfig.resolve(overridesFor(ctx.directory))
}

/** Test / ops helper: run one sweep immediately. */
export function sweepNow(): void {
  const maxAge = Math.max(0, ...[...states.values()].map((state) => state.config.maxRequestAgeMs))
  for (const requestID of clientTracker.sweep(Date.now(), maxAge || ModelStatusConfig.DEFAULTS.maxRequestAgeMs)) {
    failedRequests.delete(requestID)
    inferenceTimeoutRequests.delete(requestID)
  }
  for (const state of states.values()) {
    const nowMono = performance.now()
    for (const [key, record] of [...state.inferenceFailures]) {
      if (nowMono >= record.expiresAtMono) state.inferenceFailures.delete(key)
    }
    recompute(state)
  }
}

/** Test helper: drop state for one directory (or all). */
export function reset(directory?: string): void {
  if (directory === undefined) {
    for (const key of [...states.keys()]) dispose(key)
    directoryOverrides.clear()
    globalOverrides = undefined
    clientTracker.clear()
    failedRequests.clear()
    inferenceTimeoutRequests.clear()
    inferenceFailureSeq = 0
    return
  }
  dispose(directory)
  directoryOverrides.delete(directory)
}

/** Test helper: direct access to a directory's state. */
export function peek(directory: string): State | undefined {
  return states.get(directory)
}

/** Test helper: the client-level request tracker. */
export function tracker(): RequestTracker {
  return clientTracker
}

export * as ModelStatus from "./manager"
