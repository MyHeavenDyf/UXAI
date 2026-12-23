import * as Log from "@opencode-ai/core/util/log"
import { registerDisposer } from "@/effect/instance-registry"
import type { InstanceContext } from "@/project/instance"
import { ModelStatus } from "./manager"
import { ASCEND_REASON, ModelStatusConfig, ascendSpeedGrade, type AscendConfig } from "./config"
import type { ProbeTarget } from "./health"
import type { FetchLike } from "./probe"
import { Redact } from "./redact"
import type { AscendGatewayEvidence } from "./schema"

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
  sampleCount?: number
}

export interface AscendSummary {
  windowStart?: number
  windowEnd?: number
  models: Map<string, AscendSummaryModel>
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
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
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
  if (!config.enabled || !config.summaryUrl || config.inferenceHosts.length === 0) return []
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

function latestSuccessRate(value: unknown): number | undefined {
  if (!Array.isArray(value)) return undefined
  const points = value.flatMap((item) => {
    const point = record(item)
    if (!point) return []
    const rate = finiteNumber(point.success_rate)
    if (rate === undefined) return []
    return [{ ts: finiteNumber(point.ts) ?? Number.NEGATIVE_INFINITY, rate }]
  })
  if (!points.length) return undefined
  points.sort((a, b) => a.ts - b.ts)
  return points[points.length - 1]!.rate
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
    models.set(modelName, {
      modelName,
      avgLatencyMs: finiteNumber(item.avg_latency_ms),
      successRate: finiteNumber(item.success_rate),
      avgTps: finiteNumber(item.avg_tps),
      recentSuccessRate: latestSuccessRate(item.recent_success_series),
      sampleCount: finiteNumber(item.sample_count),
    })
  }
  return {
    windowStart: finiteNumber(data.window_start),
    windowEnd: finiteNumber(data.window_end),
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
  const hasMetric =
    model.avgTps !== undefined ||
    model.successRate !== undefined ||
    model.avgLatencyMs !== undefined ||
    model.recentSuccessRate !== undefined
  if (!hasMetric) return "unknown"
  // Missing sample counts cannot prove high confidence.
  if (model.sampleCount === undefined) return "medium"
  // Existence alone is not enough: require the configured minimum sample size.
  if (model.sampleCount < config.minSamples) return "low"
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
    avgLatencyMs: input.model.avgLatencyMs,
    avgTps: input.model.avgTps,
    sampleCount: input.model.sampleCount,
    scope: input.config.dataScope,
    confidence,
    reasonCodes: reasonCodes.length ? reasonCodes : undefined,
  }
  return {
    ...base,
    speedGrade: ascendSpeedGrade(base, input.config),
  }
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
}): Promise<Map<string, AscendGatewayEvidence>> {
  const result = new Map<string, AscendGatewayEvidence>()
  const targets = ascendTargets(input.targets, input.config)
  if (!targets.length || !input.config.summaryUrl) return result

  const now = input.now ?? Date.now
  for (const [origin, originTargets] of groupAscendTargets(targets)) {
    const names = [...new Set(originTargets.map((target) => target.apiModelName))]
    for (const batch of chunks(names, input.config.maxModelsPerRequest)) {
      if (input.signal?.aborted) return result
      try {
        const summary = await fetchAscendSummary({
          summaryUrl: input.config.summaryUrl,
          apiModelNames: batch,
          apiKey: input.config.apiKey,
          headers: input.config.headers,
          timeoutMs: input.config.timeoutMs,
          fetchImpl: input.fetchImpl,
          signal: input.signal,
        })
        const fetchedAt = now()
        // Map only onto this origin's targets; same-named models on another
        // origin are collected by their own request and never share evidence.
        for (const target of originTargets) {
          const model = summary.models.get(target.apiModelName)
          if (!model) continue
          result.set(target.modelKey, evidenceFor({ target, model, summary, fetchedAt, config: input.config }))
        }
      } catch (error) {
        if (!input.signal?.aborted) {
          log.warn("ascend summary batch failed", {
            origin,
            error: Redact.text(String(error)),
            models: batch,
          })
        }
      }
    }
  }
  return result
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

  const config = () => ModelStatus.peek(ctx.directory)?.config.ascend ?? ModelStatusConfig.resolve(undefined).ascend

  const configured = (settings: AscendConfig = config()) =>
    !stopped && settings.enabled && Boolean(settings.summaryUrl) && settings.inferenceHosts.length > 0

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
    const settings = config()
    if (!configured(settings)) return
    const targets = await options.listTargets().catch((error) => {
      log.warn("ascend target resolution failed", { error: Redact.text(String(error)) })
      return [] as ProbeTarget[]
    })
    // A config/baseURL change while targets were resolving invalidates this
    // snapshot; let the pending loop iteration re-resolve them.
    if (stopped || !configured() || pending) return

    const latest = config()
    const controller = new AbortController()
    current = controller
    try {
      const evidence = await collectAscend({
        targets,
        config: latest,
        fetchImpl: options.fetchImpl,
        now: options.now,
        signal: controller.signal,
      })
      if (stopped || controller.signal.aborted) return
      for (const [modelKey, value] of evidence) ModelStatus.applyGatewayEvidence(modelKey, value, ctx)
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
    clearTimer()
    current?.abort()
    current = undefined
    pending = false
  }

  function invalidate(): void {
    if (stopped || !started) return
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

  return { start, stop, refresh, invalidate, reconfigure, scheduled: () => timer !== undefined }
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
