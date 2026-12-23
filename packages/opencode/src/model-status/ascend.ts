import * as Log from "@opencode-ai/core/util/log"
import { registerDisposer } from "@/effect/instance-registry"
import type { InstanceContext } from "@/project/instance"
import { ModelStatus } from "./manager"
import { ModelStatusConfig, type AscendConfig } from "./config"
import type { ProbeTarget } from "./health"
import type { FetchLike } from "./probe"
import type { AscendGatewayEvidence } from "./schema"

const log = Log.create({ service: "model-status-ascend" })

export const ASCEND_REASON = {
  stale: "ASCEND_METRICS_STALE",
  globalScope: "ASCEND_METRICS_GLOBAL_SCOPE",
  scopeUnknown: "ASCEND_METRICS_SCOPE_UNKNOWN",
  fetchFailed: "ASCEND_METRICS_FETCH_FAILED",
  mappingMissing: "MODEL_NAME_MAPPING_MISSING",
} as const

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
  const url = new URL(input.summaryUrl)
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

function confidenceFor(scope: AscendConfig["dataScope"], model: AscendSummaryModel): AscendGatewayEvidence["confidence"] {
  if (scope === "tenant") return model.sampleCount === undefined ? "medium" : "high"
  if (scope === "global") return "low"
  return "unknown"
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
  return {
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
    confidence: confidenceFor(input.config.dataScope, input.model),
    reasonCodes: reasonCodes.length ? reasonCodes : undefined,
  }
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = []
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size))
  return result
}

/** Fetch one or more batches and map the response onto model keys. */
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

  const names = [...new Set(targets.map((target) => target.apiModelName))]
  const now = input.now ?? Date.now
  for (const batch of chunks(names, input.config.maxModelsPerRequest)) {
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
      for (const target of targets) {
        const model = summary.models.get(target.apiModelName)
        if (!model) continue
        result.set(target.modelKey, evidenceFor({ target, model, summary, fetchedAt, config: input.config }))
      }
    } catch (error) {
      log.warn("ascend summary batch failed", { error: String(error), models: batch })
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

  const config = () => ModelStatus.peek(ctx.directory)?.config.ascend ?? ModelStatusConfig.resolve(undefined).ascend

  async function refresh(): Promise<void> {
    if (stopped) return
    const settings = config()
    if (!settings.enabled || !settings.summaryUrl || settings.inferenceHosts.length === 0) return

    const targets = await options.listTargets().catch((error) => {
      log.warn("ascend target resolution failed", { error: String(error) })
      return [] as ProbeTarget[]
    })
    if (stopped) return

    current?.abort()
    const controller = new AbortController()
    current = controller
    try {
      const evidence = await collectAscend({
        targets,
        config: settings,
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

  function start(): void {
    if (stopped || started) return
    started = true
    const run = () => {
      void refresh().finally(() => {
        if (stopped) return
        timer = setTimeout(run, config().intervalMs)
        timer.unref?.()
      })
    }
    run()
  }

  function stop(): void {
    stopped = true
    if (timer) clearTimeout(timer)
    timer = undefined
    current?.abort()
    current = undefined
  }

  function invalidate(): void {
    if (stopped) return
    current?.abort()
    void refresh()
  }

  return { start, stop, refresh, invalidate }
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

ModelStatus.onDisabled((directory) => {
  stopCollector(directory)
})

export * as ModelStatusAscend from "./ascend"
