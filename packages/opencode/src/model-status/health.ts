import { Bus } from "@/bus"
import { Instance, type InstanceContext } from "@/project/instance"
import { registerDisposer } from "@/effect/instance-registry"
import { Identifier } from "@/id/id"
import * as Log from "@opencode-ai/core/util/log"
import { ModelStatus } from "./manager"
import { ModelStatusSchema } from "./schema"
import { ModelStatusConfig } from "./config"
import { buildTarget, probe, type FetchLike, type ProviderSummary, type ProbeTarget } from "./probe"
import type { HealthState } from "./engine"
import { ModelKey } from "./key"

const log = Log.create({ service: "model-status" })

export interface CheckerOptions {
  ctx: InstanceContext
  listProviders: () => Promise<ProviderSummary[]>
  remoteApi?: (providerID: string) => string | undefined
  env?: Record<string, string | undefined>
  fetchImpl?: FetchLike
  now?: () => number
}

export interface RefreshInput {
  providerInstanceIds?: readonly string[]
  modelKeys?: readonly string[]
  all?: boolean
  manual?: boolean
}

export interface RefreshTask {
  providerInstanceId: string
  taskId: string
  reused: boolean
}

export interface HealthChecker {
  refresh(input?: RefreshInput): Promise<RefreshTask[]>
  start(): void
  stop(): void
  inFlight(): number
}

const checkers = new Map<string, HealthChecker>()
let disposerRegistered = false

function publish(ctx: InstanceContext, definition: { type: string }, properties: unknown): void {
  try {
    Instance.restore(ctx, () => {
      void Bus.publish(definition as never, properties as never).catch((error) => {
        log.warn("publish failed", { type: definition.type, error })
      })
    })
  } catch (error) {
    log.warn("publish failed", { type: definition.type, error })
  }
}

export function createChecker(options: CheckerOptions): HealthChecker {
  const { ctx } = options
  const now = options.now ?? Date.now
  const tasks = new Map<string, { taskId: string; promise: Promise<void> }>()
  const unprobeable = new Set<string>()
  let active = 0
  let lastManualAt = 0
  let stopped = false
  let timer: ReturnType<typeof setInterval> | undefined
  const waiting: (() => void)[] = []

  const config = () => ModelStatus.peek(ctx.directory)?.config ?? ModelStatusConfig.resolve(undefined)

  async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
    const limit = config().concurrency
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve))
    active++
    try {
      return await fn()
    } finally {
      active--
      waiting.shift()?.()
    }
  }

  function nextHealth(
    target: ProbeTarget,
    outcome: Awaited<ReturnType<typeof probe>>,
    at: number,
    taskGeneration: number,
  ): HealthState | undefined {
    const previous = ModelStatus.health(target.providerInstanceId, ctx)
    const generationValue = taskGeneration
    const base: HealthState = {
      providerInstanceId: target.providerInstanceId,
      status: "unknown",
      checkedAt: at,
      latencyMs: undefined,
      consecutiveFailures: previous?.consecutiveFailures ?? 0,
      source: "provider_api",
      generation: generationValue,
    }
    if (outcome.kind === "healthy") {
      return { ...base, status: "healthy", latencyMs: outcome.latencyMs, consecutiveFailures: 0 }
    }
    if (outcome.kind === "unsupported") return undefined

    const classification = outcome.classification
    const message = outcome.errorMessage
    if (classification.kind === "definitive") {
      if (classification.scope !== "account") return undefined
      return { ...base, status: "unavailable", errorCode: classification.reasonCode, errorMessage: message }
    }
    if (classification.kind === "network") {
      return { ...base, status: "unknown", errorCode: "NETWORK_ERROR", errorMessage: message }
    }
    if (classification.kind === "rate_limited") {
      return {
        ...base,
        status: "degraded",
        errorCode: "PROVIDER_RATE_LIMITED",
        errorMessage: message,
        retryAfter: classification.retryAfterMs !== undefined ? at + classification.retryAfterMs : undefined,
      }
    }
    if (classification.kind === "busy") {
      return { ...base, status: "degraded", errorCode: "PROVIDER_BUSY", errorMessage: message }
    }
    const failures = base.consecutiveFailures + 1
    const thresholds = config()
    const status =
      failures >= thresholds.unavailableThreshold
        ? "unavailable"
        : failures >= thresholds.degradedThreshold
          ? "degraded"
          : "unknown"
    const errorCode =
      classification.kind === "timeout"
        ? "REQUEST_TIMEOUT"
        : classification.kind === "transient"
          ? "PROVIDER_ERROR_TRANSIENT"
          : "STATUS_UNKNOWN"
    return {
      ...base,
      status,
      consecutiveFailures: failures,
      errorCode: status === "unavailable" ? "PROVIDER_UNAVAILABLE" : errorCode,
      errorMessage: message,
    }
  }

  async function runProbe(summary: ProviderSummary, taskId: string, manual: boolean, taskGeneration: number): Promise<void> {
    const target = buildTarget(summary, options.env ?? process.env, options.remoteApi?.(summary.id))
    ModelStatus.setChecking(ModelKey.providerInstanceId(summary.id), true, ctx)
    publish(ctx, ModelStatusSchema.Event.CheckStarted, {
      providerInstanceId: ModelKey.providerInstanceId(summary.id),
      taskId,
      manual,
    })
    try {
      if (!target) {
        unprobeable.add(summary.id)
        publish(ctx, ModelStatusSchema.Event.CheckCompleted, {
          providerInstanceId: ModelKey.providerInstanceId(summary.id),
          taskId,
          result: "cancelled",
        })
        return
      }
      const outcome = await withSlot(() => probe(target, { timeoutMs: config().timeoutMs, fetchImpl: options.fetchImpl, now }))
      if (stopped) return
      const at = now()
      const next = nextHealth(target, outcome, at, taskGeneration)
      if (!next) {
        if (outcome.kind === "unsupported") unprobeable.add(summary.id)
        publish(ctx, ModelStatusSchema.Event.CheckCompleted, {
          providerInstanceId: target.providerInstanceId,
          taskId,
          result: outcome.kind === "unsupported" ? "cancelled" : "failed",
        })
        return
      }
      ModelStatus.applyProbeResult(next, ctx)
      publish(ctx, ModelStatusSchema.Event.CheckCompleted, {
        providerInstanceId: target.providerInstanceId,
        taskId,
        result: outcome.kind === "healthy" ? "success" : "failed",
      })
    } catch (error) {
      log.warn("probe crashed", { providerID: summary.id, error })
      publish(ctx, ModelStatusSchema.Event.CheckCompleted, {
        providerInstanceId: ModelKey.providerInstanceId(summary.id),
        taskId,
        result: "failed",
      })
    } finally {
      ModelStatus.setChecking(ModelKey.providerInstanceId(summary.id), false, ctx)
      tasks.delete(summary.id)
    }
  }

  async function refresh(input: RefreshInput = {}): Promise<RefreshTask[]> {
    if (stopped) return []
    const manual = input.manual === true
    const at = now()
    if (manual) {
      if (at - lastManualAt < config().manualMinIntervalMs) return []
      lastManualAt = at
    }
    const summaries = await options.listProviders()
    const wanted = new Set<string>()
    if (input.all) for (const summary of summaries) wanted.add(summary.id)
    for (const id of input.providerInstanceIds ?? []) wanted.add(id)
    for (const modelKey of input.modelKeys ?? []) {
      const parsed = ModelKey.parse(modelKey)
      if (parsed) wanted.add(parsed.providerID)
    }

    const result: RefreshTask[] = []
    for (const summary of summaries) {
      if (!wanted.has(summary.id)) continue
      const providerInstanceId = ModelKey.providerInstanceId(summary.id)
      const existing = tasks.get(summary.id)
      if (existing) {
        result.push({ providerInstanceId, taskId: existing.taskId, reused: true })
        continue
      }
      if (unprobeable.has(summary.id)) continue
      const health = ModelStatus.health(providerInstanceId, ctx)
      if (health?.retryAfter !== undefined && health.retryAfter > at) continue
      const taskId = Identifier.ascending("request")
      // generation is captured when the task starts: a probe that returns late
      // must not overwrite a newer observation (DECISIONS / 任务书 5.6).
      const taskGeneration = ModelStatus.nextGeneration()
      const promise = runProbe(summary, taskId, manual, taskGeneration).catch((error) => {
        log.warn("probe task failed", { providerID: summary.id, error })
      })
      tasks.set(summary.id, { taskId, promise })
      result.push({ providerInstanceId, taskId, reused: false })
    }
    return result
  }

  function start(): void {
    if (stopped || timer) return
    const settings = config()
    void (async () => {
      const summaries = await options.listProviders().catch(() => [] as ProviderSummary[])
      for (let index = 0; index < summaries.length; index += settings.startupBatch) {
        if (stopped) return
        const batch = summaries.slice(index, index + settings.startupBatch)
        await refresh({ providerInstanceIds: batch.map((summary) => summary.id) }).catch(() => undefined)
        await Bun.sleep(settings.startupBatchGapMs)
      }
    })()
    timer = setInterval(() => {
      void refresh({ all: true }).catch((error) => log.warn("scheduled refresh failed", { error }))
    }, settings.intervalMs)
    timer.unref?.()
  }

  function stop(): void {
    stopped = true
    if (timer) clearInterval(timer)
    timer = undefined
    for (const waiter of waiting.splice(0)) waiter()
  }

  return { refresh, start, stop, inFlight: () => tasks.size }
}

export function setChecker(directory: string, checker: HealthChecker): void {
  const existing = checkers.get(directory)
  if (existing && existing !== checker) existing.stop()
  checkers.set(directory, checker)
  if (disposerRegistered) return
  disposerRegistered = true
  registerDisposer(async (target) => {
    const checker = checkers.get(target)
    if (!checker) return
    checker.stop()
    checkers.delete(target)
  })
}

export function getChecker(directory: string): HealthChecker | undefined {
  return checkers.get(directory)
}

export * as ModelStatusHealth from "./health"
