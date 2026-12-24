import { createHash } from "node:crypto"
import * as Log from "@opencode-ai/core/util/log"
import { registerDisposer } from "@/effect/instance-registry"
import type { InstanceContext } from "@/project/instance"
import { ModelStatus } from "./manager"
import {
  ASCEND_REASON,
  ModelStatusConfig,
  ascendSpeedGrade,
  type AscendConfig,
} from "./config"
import type { ProbeTarget } from "./health"
import type { FetchLike } from "./probe"
import { Redact } from "./redact"
import type { AscendGatewayEvidence, AscendSuccessPoint } from "./schema"

export { ASCEND_REASON } from "./config"

const log = Log.create({ service: "model-status-ascend" })

export interface AscendTarget {
  modelKey: string
  providerID: string
  modelID: string
  apiModelName: string
  endpointUrl: string
}

export interface AscendSummaryModel {
  modelName: string
  avgLatencyMs?: number
  successRate?: number
  avgTps?: number
  recentSuccessRate?: number
  recentSuccessSeries?: AscendSuccessPoint[]
  sampleCount?: number
  successSampleCount?: number
  tpsSampleCount?: number
}

export interface AscendSummarySource {
  summaryUrl: string
  apiKey?: string
  headers?: Record<string, string>
}

export interface AscendSummary {
  windowStart?: number
  windowEnd?: number
  models: Map<string, AscendSummaryModel>
}

export interface AscendCollectorStatus {
  lastAttemptAt?: number
  lastSuccessAt?: number
  lastFailureAt?: number
  lastError?: string
}

export interface AscendCollector {
  start(): void
  stop(): void
  refresh(): Promise<void>
  invalidate(): void
  /** Re-apply configuration changes (enable/disable, endpoints, interval). */
  reconfigure(): void
  /** Whether a next collection timer is currently scheduled. */
  scheduled(): boolean
  status(): AscendCollectorStatus
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
}

const EPOCH_MS_THRESHOLD = 1_000_000_000_000

/** Summary API timestamps are Unix seconds; internal ModelStatus timestamps are epoch ms. */
function epochMs(value: unknown): number | undefined {
  const parsed = nonNegativeNumber(value)
  if (parsed === undefined) return undefined
  return parsed > 0 && parsed < EPOCH_MS_THRESHOLD ? parsed * 1000 : parsed
}

function percentageNumber(value: unknown): number | undefined {
  const parsed = nonNegativeNumber(value)
  return parsed !== undefined && parsed <= 100 ? parsed : undefined
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined
}

export function hostnameOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return undefined
  }
}

export function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin
  } catch {
    return undefined
  }
}

/** Exact hostname match; never substring matching. */
export function isAscendEndpoint(endpointUrl: string, inferenceHosts: readonly string[]): boolean {
  const hostname = hostnameOf(endpointUrl)
  if (!hostname) return false
  return inferenceHosts.some((host) => host.trim().toLowerCase() === hostname)
}

export function ascendTargets(targets: readonly ProbeTarget[], config: AscendConfig): AscendTarget[] {
  const hasSource =
    Boolean(config.summaryUrl) || Object.values(config.originSources ?? {}).some((source) => Boolean(source.summaryUrl))
  if (!config.enabled || !hasSource || config.inferenceHosts.length === 0) return []
  return targets.flatMap((target) => {
    const endpointUrl = target.endpoint?.url
    if (!endpointUrl || !isAscendEndpoint(endpointUrl, config.inferenceHosts)) return []
    const apiModelName = target.apiModelID ?? target.modelID
    if (!apiModelName) return []
    return [
      {
        modelKey: target.modelKey,
        providerID: target.providerID,
        modelID: target.modelID,
        apiModelName,
        endpointUrl,
      },
    ]
  })
}

function successSeries(value: unknown): AscendSuccessPoint[] {
  if (!Array.isArray(value)) return []
  const points = value.flatMap((item) => {
    const point = record(item)
    if (!point) return []
    const rate = percentageNumber(point.success_rate)
    const at = epochMs(point.ts)
    if (rate === undefined || at === undefined) return []
    const sampleCount = nonNegativeInteger(point.sample_count)
    return [sampleCount === undefined ? { at, successRate: rate } : { at, successRate: rate, sampleCount }]
  })
  return points.sort((a, b) => a.at - b.at)
}

export function parseAscendSummary(payload: unknown): AscendSummary {
  const root = record(payload)
  if (!root) throw new Error("Ascend summary response is not an object")
  if (root.success === false) throw new Error("Ascend summary reported success=false")
  const data = record(root.data)
  if (!data) throw new Error("Ascend summary response is missing data")

  const models = new Map<string, AscendSummaryModel>()
  const rawModels = Array.isArray(data.models) ? data.models : []
  for (const raw of rawModels) {
    const item = record(raw)
    if (!item) continue
    const modelName = nonEmptyString(item.model_name)
    if (!modelName) continue
    const series = successSeries(item.recent_success_series)
    models.set(modelName, {
      modelName,
      avgLatencyMs: nonNegativeNumber(item.avg_latency_ms),
      successRate: percentageNumber(item.success_rate),
      avgTps: nonNegativeNumber(item.avg_tps),
      recentSuccessRate: series.at(-1)?.successRate,
      recentSuccessSeries: series.length ? series : undefined,
      sampleCount: nonNegativeInteger(item.sample_count),
      successSampleCount: nonNegativeInteger(item.success_sample_count),
      tpsSampleCount: nonNegativeInteger(item.tps_sample_count),
    })
  }
  return {
    windowStart: epochMs(data.window_start),
    windowEnd: epochMs(data.window_end),
    models,
  }
}

export async function fetchAscendSummary(input: {
  summaryUrl: string
  apiModelNames: readonly string[]
  apiKey?: string
  headers?: Record<string, string>
  timeoutMs: number
  fetchImpl?: FetchLike
  signal?: AbortSignal
}): Promise<AscendSummary> {
  let url: URL
  try {
    url = new URL(input.summaryUrl)
  } catch {
    // Never echo the configured URL (it may contain a token query parameter).
    throw new Error("Invalid Ascend summary URL")
  }
  for (const name of input.apiModelNames) url.searchParams.append("recent_model", name)

  const headers: Record<string, string> = { ...(input.headers ?? {}) }
  if (input.apiKey && !Object.keys(headers).some((key) => key.toLowerCase() === "authorization")) {
    headers.Authorization = `Bearer ${input.apiKey}`
  }

  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (input.signal?.aborted) controller.abort()
  input.signal?.addEventListener("abort", onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), input.timeoutMs)
  try {
    const response = await (input.fetchImpl ?? fetch)(url.toString(), {
      headers,
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(`Ascend summary HTTP ${response.status}`)
    return parseAscendSummary((await response.json()) as unknown)
  } finally {
    clearTimeout(timer)
    input.signal?.removeEventListener("abort", onAbort)
  }
}

function confidenceFor(
  scope: AscendConfig["dataScope"],
  model: AscendSummaryModel,
  config: AscendConfig,
): AscendGatewayEvidence["confidence"] {
  if (scope === "global") return "low"
  if (scope === "unknown") return "unknown"
  if (!hasMetrics(model)) return "unknown"
  // Missing sample counts cannot prove high confidence.
  const samples = model.successSampleCount ?? model.sampleCount
  if (samples === undefined) return "medium"
  // Existence alone is not enough: require the configured minimum sample size.
  if (samples < config.minSamples) return "low"
  return "high"
}

function evidenceFor(input: {
  target: AscendTarget
  model: AscendSummaryModel
  summary: AscendSummary
  fetchedAt: number
  config: AscendConfig
}): AscendGatewayEvidence {
  const reasonCodes = [
    ...(input.config.dataScope === "global" ? [ASCEND_REASON.globalScope] : []),
    ...(input.config.dataScope === "unknown" ? [ASCEND_REASON.scopeUnknown] : []),
  ]
  const confidence = confidenceFor(input.config.dataScope, input.model, input.config)
  const base = {
    origin: originOf(input.target.endpointUrl) ?? input.target.endpointUrl,
    apiModelName: input.target.apiModelName,
    fetchedAt: input.fetchedAt,
    windowStart: input.summary.windowStart,
    windowEnd: input.summary.windowEnd,
    successRate: input.model.successRate,
    recentSuccessRate: input.model.recentSuccessRate,
    recentSuccessSeries: input.model.recentSuccessSeries,
    avgLatencyMs: input.model.avgLatencyMs,
    avgTps: input.model.avgTps,
    sampleCount: input.model.sampleCount,
    successSampleCount: input.model.successSampleCount,
    tpsSampleCount: input.model.tpsSampleCount,
    scope: input.config.dataScope,
    confidence,
    reasonCodes: reasonCodes.length ? reasonCodes : undefined,
  }
  return {
    ...base,
    speedGrade: ascendSpeedGrade(base, input.config),
  }
}

function hasMetrics(model: AscendSummaryModel): boolean {
  return (
    model.avgTps !== undefined ||
    model.successRate !== undefined ||
    model.avgLatencyMs !== undefined ||
    model.recentSuccessRate !== undefined
  )
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = []
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size))
  return result
}

/** Group resolved Ascend targets by their actual inference endpoint origin. */
export function groupAscendTargets(targets: readonly AscendTarget[]): Map<string, AscendTarget[]> {
  const groups = new Map<string, AscendTarget[]>()
  for (const target of targets) {
    const origin = originOf(target.endpointUrl)
    if (!origin) continue
    const group = groups.get(origin)
    if (group) group.push(target)
    else groups.set(origin, [target])
  }
  return groups
}

/** Resolve the Summary API source/auth context for one inference origin. */
export function summarySourceFor(origin: string, config: AscendConfig): AscendSummarySource | undefined {
  const override = config.originSources?.[origin]
  const summaryUrl = override?.summaryUrl ?? config.summaryUrl
  if (!summaryUrl) return undefined
  return {
    summaryUrl,
    apiKey: override?.apiKey ?? config.apiKey,
    headers: override?.headers ?? config.headers,
  }
}

function summarySourceKey(source: AscendSummarySource): string {
  const headers = Object.entries(source.headers ?? {})
    .map(([key, value]) => [key.toLowerCase(), value] as const)
    .sort(([a], [b]) => a.localeCompare(b))
  // Hash the auth context so secrets never become map keys/log output.
  return createHash("sha256").update(JSON.stringify([source.summaryUrl, source.apiKey ?? "", headers])).digest("hex")
}

/** Group origins by their actual Summary API source; shared sources are requested once. */
export function groupAscendTargetsBySource(
  targets: readonly AscendTarget[],
  config: AscendConfig,
): Map<string, { source: AscendSummarySource; targets: AscendTarget[] }> {
  const groups = new Map<string, { source: AscendSummarySource; targets: AscendTarget[] }>()
  for (const [origin, originTargets] of groupAscendTargets(targets)) {
    const source = summarySourceFor(origin, config)
    if (!source) continue
    const key = summarySourceKey(source)
    const group = groups.get(key)
    if (group) group.targets.push(...originTargets)
    else groups.set(key, { source, targets: [...originTargets] })
  }
  return groups
}

/**
 * Fetch one or more batches and map the response onto model keys.
 *
 * Isolation is per actual inference endpoint origin: each origin builds its
 * own model list, dedupes names, batches independently, issues its own summary
 * requests, and maps responses only onto that origin's targets. A failure in
 * one batch (or one origin) never affects another batch or origin.
 */
export async function collectAscend(input: {
  targets: readonly ProbeTarget[]
  config: AscendConfig
  fetchImpl?: FetchLike
  now?: () => number
  signal?: AbortSignal
  onFailure?: (failure: { origins: string[]; error: string }) => void
}): Promise<Map<string, AscendGatewayEvidence>> {
  const result = new Map<string, AscendGatewayEvidence>()
  const targets = ascendTargets(input.targets, input.config)
  if (!targets.length) return result

  const now = input.now ?? Date.now
  for (const group of groupAscendTargetsBySource(targets, input.config).values()) {
    const names = [...new Set(group.targets.map((target) => target.apiModelName))]
    for (const batch of chunks(names, input.config.maxModelsPerRequest)) {
      if (input.signal?.aborted) return result
      try {
        const summary = await fetchAscendSummary({
          summaryUrl: group.source.summaryUrl,
          apiModelNames: batch,
          apiKey: group.source.apiKey,
          headers: group.source.headers,
          timeoutMs: input.config.timeoutMs,
          fetchImpl: input.fetchImpl,
          signal: input.signal,
        })
        if (input.signal?.aborted) return result
        const fetchedAt = now()
        // Map each target independently onto its own origin/api model id. Origins
        // sharing one source share the response, while origins with explicit
        // source overrides never see another source's data.
        for (const target of group.targets) {
          const model = summary.models.get(target.apiModelName)
          if (!model || !hasMetrics(model)) continue
          result.set(target.modelKey, evidenceFor({ target, model, summary, fetchedAt, config: input.config }))
        }
      } catch (error) {
        if (!input.signal?.aborted) {
          const origins = [
            ...new Set(group.targets.map((target) => originOf(target.endpointUrl) ?? target.endpointUrl)),
          ]
          const message = Redact.text(String(error)) ?? "Ascend summary batch failed"
          log.warn("ascend summary batch failed", {
            origins,
            error: message,
            models: batch,
          })
          input.onFailure?.({ origins, error: message })
        }
      }
    }
  }
  return result
}

/**
 * Stop waiting as soon as the request is aborted. The underlying promise keeps
 * running (e.g. a fetch implementation that ignores the signal), but its result
 * is ignored by the caller's generation check.
 */
function settleOnAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  if (signal.aborted) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    const finish = (value: T | undefined) => {
      signal.removeEventListener("abort", onAbort)
      resolve(value)
    }
    const onAbort = () => finish(undefined)
    signal.addEventListener("abort", onAbort, { once: true })
    promise.then(finish, () => finish(undefined))
  })
}

const collectors = new Map<string, AscendCollector>()
let disposerRegistered = false

export function createCollector(options: {
  ctx: InstanceContext
  listTargets: () => Promise<ProbeTarget[]>
  fetchImpl?: FetchLike
  now?: () => number
}): AscendCollector {
  const { ctx } = options
  let timer: ReturnType<typeof setTimeout> | undefined
  let current: AbortController | undefined
  let started = false
  let stopped = false
  let running: Promise<void> | undefined
  let pending = false
  let generation = 0
  let lastAttemptAt: number | undefined
  let lastSuccessAt: number | undefined
  let lastFailureAt: number | undefined
  let lastError: string | undefined
  const clock = options.now ?? Date.now

  const config = () => ModelStatus.peek(ctx.directory)?.config.ascend ?? ModelStatusConfig.resolve(undefined).ascend

  const hasSummarySource = (settings: AscendConfig) =>
    Boolean(settings.summaryUrl) || Object.values(settings.originSources ?? {}).some((source) => Boolean(source.summaryUrl))

  const configured = (settings: AscendConfig = config()) =>
    !stopped && settings.enabled && hasSummarySource(settings) && settings.inferenceHosts.length > 0

  function clearTimer(): void {
    if (timer) clearTimeout(timer)
    timer = undefined
  }

  function scheduleNext(): void {
    clearTimer()
    if (stopped || !started) return
    const settings = config()
    if (!configured(settings)) return
    timer = setTimeout(() => {
      timer = undefined
      void startLoop()
    }, settings.intervalMs)
    timer.unref?.()
  }

  async function collectOnce(): Promise<void> {
    const runGeneration = generation
    const settings = config()
    if (!configured(settings)) return
    lastAttemptAt = clock()
    let hadFailure = false
    const targets = await options.listTargets().catch((error) => {
      if (runGeneration === generation && !stopped) {
        const message = Redact.text(String(error)) ?? "Ascend target resolution failed"
        hadFailure = true
        lastFailureAt = clock()
        lastError = message
        log.warn("ascend target resolution failed", { error: message })
      }
      return [] as ProbeTarget[]
    })
    // A config/baseURL change while targets were resolving invalidates this
    // snapshot; let the pending loop iteration re-resolve them.
    if (stopped || !configured() || pending || runGeneration !== generation) return

    const latest = config()
    const controller = new AbortController()
    current = controller
    try {
      const work = collectAscend({
        targets,
        config: latest,
        fetchImpl: options.fetchImpl,
        now: options.now,
        signal: controller.signal,
        onFailure: ({ error }) => {
          hadFailure = true
          lastFailureAt = clock()
          lastError = error
        },
      }).catch((error) => {
        if (!controller.signal.aborted && runGeneration === generation && !stopped) {
          const message = Redact.text(String(error)) ?? "Ascend collection failed"
          hadFailure = true
          lastFailureAt = clock()
          lastError = message
          log.warn("ascend collection failed", { error: message })
        }
        return undefined
      })
      const evidence = await settleOnAbort(work, controller.signal)
      // stop(), reconfigure() or a newer invalidate() must win even if the
      // underlying request returns late.
      if (!evidence || stopped || controller.signal.aborted || runGeneration !== generation) return
      for (const [modelKey, value] of evidence) ModelStatus.applyGatewayEvidence(modelKey, value, ctx)
      if (!hadFailure) {
        lastSuccessAt = clock()
        lastError = undefined
      }
    } finally {
      if (current === controller) current = undefined
    }
  }

  function startLoop(): Promise<void> {
    if (running) return running
    if (stopped || !configured()) return Promise.resolve()
    clearTimer()
    const loop = (async () => {
      try {
        do {
          pending = false
          if (!configured()) break
          await collectOnce()
        } while (pending && configured())
      } finally {
        running = undefined
        if (pending && configured()) {
          pending = false
          void startLoop()
        } else {
          scheduleNext()
        }
      }
    })()
    running = loop
    return loop
  }

  function refresh(): Promise<void> {
    if (stopped || !configured()) return Promise.resolve()
    // Reuse an in-flight refresh instead of running two collections concurrently.
    if (running) return running
    return startLoop()
  }

  function start(): void {
    if (stopped || started) return
    started = true
    // No invalid timer when the collector is not configured or disabled.
    if (!configured()) return
    void startLoop()
  }

  function stop(): void {
    stopped = true
    generation += 1
    clearTimer()
    current?.abort()
    current = undefined
    pending = false
  }

  function invalidate(): void {
    if (stopped || !started) return
    generation += 1
    clearTimer()
    if (!configured()) return
    if (running) {
      pending = true
      current?.abort()
      return
    }
    void startLoop()
  }

  function reconfigure(): void {
    if (stopped) return
    generation += 1
    clearTimer()
    if (!started) return
    if (!configured()) {
      pending = false
      current?.abort()
      return
    }
    if (running) {
      pending = true
      current?.abort()
      return
    }
    void startLoop()
  }

  return {
    start,
    stop,
    refresh,
    invalidate,
    reconfigure,
    scheduled: () => timer !== undefined,
    status: () => ({ lastAttemptAt, lastSuccessAt, lastFailureAt, lastError }),
  }
}

export function setCollector(directory: string, collector: AscendCollector): void {
  const existing = collectors.get(directory)
  if (existing && existing !== collector) existing.stop()
  collectors.set(directory, collector)
  if (disposerRegistered) return
  disposerRegistered = true
  registerDisposer(async (target) => {
    const current = collectors.get(target)
    if (!current) return
    current.stop()
    collectors.delete(target)
  })
}

export function getCollector(directory: string): AscendCollector | undefined {
  return collectors.get(directory)
}

export function stopCollector(directory: string): void {
  const current = collectors.get(directory)
  if (!current) return
  current.stop()
  collectors.delete(directory)
}

ModelStatus.onConfigChanged((directory) => {
  collectors.get(directory)?.reconfigure()
})

ModelStatus.onDisabled((directory) => {
  stopCollector(directory)
})

export * as ModelStatusAscend from "./ascend"
