import { createHash } from "node:crypto"
import { Bus } from "@/bus"
import { Instance, type InstanceContext } from "@/project/instance"
import { registerDisposer } from "@/effect/instance-registry"
import { Identifier } from "@/id/id"
import * as Log from "@opencode-ai/core/util/log"
import { ModelStatus } from "./manager"
import { ModelStatusSchema } from "./schema"
import { ModelStatusConfig } from "./config"
import { PROBEABLE_NPM, isModelListed, probe, type ProbeOutcome, type ProbeRequest } from "./probe"
import type { HealthState } from "./engine"
import { ModelKey } from "./key"
import { Redact } from "./redact"

const log = Log.create({ service: "model-status" })

/** One model plus the endpoint a real call for it would use. */
export interface ProbeTarget {
  providerID: string
  modelID: string
  /** Id a real call sends (`model.api.id`); falls back to `modelID` when absent. */
  apiModelID?: string
  modelKey: string
  npm: string
  endpoint?: ProbeRequest
  requiresApiKey: boolean
  hasApiKey: boolean
}

export interface CheckerOptions {
  ctx: InstanceContext
  listTargets: () => Promise<ProbeTarget[]>
  now?: () => number
  nowMono?: () => number
}

export interface RefreshInput {
  providerInstanceIds?: readonly string[]
  modelKeys?: readonly string[]
  all?: boolean
  manual?: boolean
  /** Probe only groups containing the requested model keys (Auto recovery). */
  exact?: boolean
  /** Request cancellation; stops starting new probes after the current await. */
  signal?: AbortSignal
}

export interface RefreshTask {
  providerInstanceId: string
  taskId: string
  reused: boolean
  generation: number
}

export interface WaitResult {
  /** Task ids still running after the wait ended. */
  remaining: string[]
  timedOut: boolean
  aborted: boolean
}

export interface HealthChecker {
  refresh(input?: RefreshInput): Promise<RefreshTask[]>
  /** Drop cached decisions (unprobeable endpoints) and re-probe. */
  invalidate(providerInstanceIds?: readonly string[]): void
  start(): void
  stop(): void
  inFlight(): number
  /**
   * Wait until at least one of the given tasks settles, the timeout elapses, or
   * the signal aborts. Never starts probes and never cancels shared tasks.
   */
  waitForTasks(taskIds: readonly string[], timeoutMs: number, signal?: AbortSignal): Promise<WaitResult>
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

function groupKey(target: ProbeTarget): string {
  // 同一 URL 下不同模型可能配置不同的 model.headers（模型级鉴权/租户头），
  // 这些请求不能共用同一个探测任务。指纹只用于分组，绝不保存凭据明文。
  const headers = Object.entries(target.endpoint?.headers ?? {}).sort(([a], [b]) => a.localeCompare(b))
  // 注意：sidecar 在桌面端跑在 Node 上，不能用 Bun.* 全局。
  const fingerprint = createHash("sha256").update(JSON.stringify(headers)).digest("hex").slice(0, 16)
  return `${target.providerID}|${target.npm}|${target.endpoint?.url ?? "unresolved"}|${fingerprint}`
}

export function createChecker(options: CheckerOptions): HealthChecker {
  const { ctx } = options
  const now = options.now ?? Date.now
  const nowMono = options.nowMono ?? (() => performance.now())
  const tasks = new Map<
    string,
    { taskId: string; controller: AbortController; generation: number; promise: Promise<void> }
  >()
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
    outcome: ProbeOutcome,
    at: number,
    atMono: number,
    taskGeneration: number,
  ): Omit<HealthState, "providerInstanceId"> | undefined {
    const previous = ModelStatus.health(target.modelKey, ctx)
    const base = {
      status: "unknown" as const,
      checkedAt: at,
      checkedAtMono: atMono,
      consecutiveFailures: previous?.consecutiveFailures ?? 0,
      source: "provider_api" as const,
      generation: taskGeneration,
    }
    if (outcome.kind === "healthy") {
      // 列表可解析但没有这个模型：端点可达 ≠ 模型可用。不标红（分页、子集、
      // 命名差异都可能导致缺席），但也绝不能标绿。
      // 只用真实调用会发送的 id 判定；本地 model.id 仅在没有 api.id 时兜底。
      if (outcome.modelIds && !isModelListed(outcome.modelIds, target.apiModelID || target.modelID)) {
        // 端点可达但列表里没有这个模型：保持灰色（分页 / 子集 / 命名差异都可能导致缺席），
        // 但用专门的 reason code 给出可操作的提示，而不是笼统的"状态未知"。
        return { ...base, status: "unknown", errorCode: "MODEL_NOT_LISTED", errorMessage: "Model not listed by the provider model list" }
      }
      if (
        previous?.source === "inference" &&
        previous.status === "healthy" &&
        previous.checkedAtMono !== undefined &&
        atMono - previous.checkedAtMono <= config().ttlMs
      ) {
        // Preserve a still-valid real inference success across list probes.
        return {
          ...base,
          status: "healthy",
          latencyMs: outcome.latencyMs,
          consecutiveFailures: 0,
          source: "inference",
          checkedAt: previous.checkedAt,
          checkedAtMono: previous.checkedAtMono,
        }
      }
      return { ...base, status: "healthy", latencyMs: outcome.latencyMs, consecutiveFailures: 0 }
    }
    if (outcome.kind === "unsupported") return undefined

    const classification = outcome.classification
    const message = outcome.errorMessage
    if (classification.kind === "client_stream" || classification.kind === "sdk_error") return undefined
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
        retryAfterMono:
          classification.retryAfterMs !== undefined ? atMono + classification.retryAfterMs : undefined,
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
        : classification.kind === "transient" || classification.kind === "empty_response"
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

  async function runGroup(group: ProbeTarget[], taskId: string, manual: boolean, taskGeneration: number, controller: AbortController): Promise<void> {
    const providerInstanceId = ModelKey.providerInstanceId(group[0].providerID)
    const modelKeys = group.map((target) => target.modelKey)
    const key = groupKey(group[0])
    const completed = (result: "success" | "failed" | "cancelled", latencyMs?: number) => {
      publish(ctx, ModelStatusSchema.Event.CheckCompleted, { providerInstanceId, taskId, result })
      ModelStatus.recordCheck(result, latencyMs)
    }
    ModelStatus.setChecking(modelKeys, true, ctx)
    publish(ctx, ModelStatusSchema.Event.CheckStarted, { providerInstanceId, taskId, manual })
    ModelStatus.recordCheck("started")
    log.info("model-status-check:start", {
      providerId: group[0].providerID,
      taskId,
      manual,
      models: modelKeys.length,
    })
    try {
      const endpoint = group[0].endpoint
      // 缺少有效凭据时不发请求，但必须给出明确的红色状态，而不是静默灰色。
      if (group.some((target) => target.requiresApiKey && !target.hasApiKey)) {
        const at = now()
        const next: Omit<HealthState, "providerInstanceId"> = {
          status: "unavailable",
          checkedAt: at,
          consecutiveFailures: 0,
          source: "provider_api",
          generation: taskGeneration,
          errorCode: "AUTH_FAILED",
          errorMessage: "Missing API key",
        }
        for (const target of group) ModelStatus.applyProbeResult(target.modelKey, next, ctx, { publish: false })
        completed("failed")
        return
      }
      if (!endpoint) {
        unprobeable.add(key)
        completed("cancelled")
        return
      }
      const outcome = await withSlot(() => probe(endpoint, { timeoutMs: config().timeoutMs, signal: controller.signal, now }))
      if (stopped || controller.signal.aborted) {
        // 被取消也必须收尾，否则前端会一直停在“检测中”。
        completed("cancelled")
        return
      }
      const at = now()
      const atMono = nowMono()
      if (outcome.kind === "unsupported") {
        // 403/404/405 只说明 /models 不可用，不代表模型本身不可用；但要把
        // “检测不支持”明确告诉用户，而不是显示“尚无状态数据”。
        const previous = ModelStatus.health(group[0].modelKey, ctx)
        const next: Omit<HealthState, "providerInstanceId"> = {
          status: "unknown",
          checkedAt: at,
          checkedAtMono: atMono,
          consecutiveFailures: previous?.consecutiveFailures ?? 0,
          source: "provider_api",
          generation: taskGeneration,
          errorCode: "STATUS_UNKNOWN",
          errorMessage: `Model list probe unsupported: ${outcome.reason}`,
        }
        for (const target of group) ModelStatus.applyProbeResult(target.modelKey, next, ctx, { publish: false })
        // 只有确认"没有模型列表接口"才停止探测；403 / 取消 / 超时下次还要重试。
        if (outcome.terminal) unprobeable.add(key)
        completed("cancelled")
        return
      }
      for (const target of group) {
        const next = nextHealth(target, outcome, at, atMono, taskGeneration)
        if (!next) continue
        const applied = ModelStatus.applyProbeResult(target.modelKey, next, ctx, { publish: false })
        // P3：探测延迟只在显式开启兜底时参与速度判定；被代次拒绝的结果不能写入速度。
        if (applied && outcome.kind === "healthy") ModelStatus.recordProbeSpeed(target.modelKey, outcome.latencyMs, ctx)
      }
      const result = outcome.kind === "healthy" ? "success" : "failed"
      completed(result, outcome.kind === "healthy" ? outcome.latencyMs : undefined)
      log.info(result === "success" ? "model-status-check:success" : "model-status-check:failed", {
        providerId: group[0].providerID,
        taskId,
        latencyMs: outcome.kind === "healthy" ? outcome.latencyMs : undefined,
        checkedAt: at,
      })
    } catch (error) {
      log.warn("probe crashed", { providerID: group[0].providerID, error: Redact.text(String(error)) })
      completed("failed")
    } finally {
      // invalidate() 可能已经用同一个 key 启动了新任务；旧任务只能清理自己，
      // 不能删除新任务或清掉新任务的 checking 状态。
      const current = tasks.get(key)
      if (!current || current.controller === controller) {
        ModelStatus.setChecking(modelKeys, false, ctx)
        tasks.delete(key)
      }
      // 一个探测批次只推一次全量快照，避免 N 个模型推 N 条增量。
      ModelStatus.publishSnapshotFor(ctx, "check-batch-completed")
    }
  }

  async function refresh(input: RefreshInput = {}): Promise<RefreshTask[]> {
    if (stopped || !ModelStatus.enabled(ctx) || input.signal?.aborted) return []
    const manual = input.manual === true
    const at = now()
    if (manual) {
      if (at - lastManualAt < config().manualMinIntervalMs) return []
      lastManualAt = at
    }
    let targets: ProbeTarget[] = []
    let generationBefore = ModelStatus.healthGeneration(ctx)
    // 目标获取是异步的：若期间健康代次被推进，旧目标属于过期配置，
    // 不能拿来创建新代次探测。只在代次变化时重新获取一次最新目标。
    for (let attempt = 0; ; attempt++) {
      targets = await options.listTargets()
      // 扫描期间可能已经 stop()（实例销毁）、功能被关闭或请求已取消：不能再发起探测。
      if (stopped || !ModelStatus.enabled(ctx) || input.signal?.aborted) return []
      const currentGeneration = ModelStatus.healthGeneration(ctx)
      if (currentGeneration === generationBefore) break
      if (attempt >= 1) return []
      generationBefore = currentGeneration
    }
    const wanted = new Set<string>()
    if (input.all) for (const target of targets) wanted.add(target.providerID)
    for (const id of input.providerInstanceIds ?? []) wanted.add(id)
    for (const modelKey of input.modelKeys ?? []) {
      const parsed = ModelKey.parse(modelKey)
      if (parsed) wanted.add(parsed.providerID)
    }
    const exactKeys = input.exact ? new Set(input.modelKeys ?? []) : undefined
    const exactGroups = exactKeys
      ? new Set(
          targets
            .filter((target) => exactKeys.has(target.modelKey) && wanted.has(target.providerID))
            .map(groupKey),
        )
      : undefined

    const groups = new Map<string, ProbeTarget[]>()
    for (const target of targets) {
      if (exactGroups) {
        if (!exactGroups.has(groupKey(target))) continue
      } else if (!wanted.has(target.providerID)) continue
      if (!PROBEABLE_NPM.has(target.npm)) continue
      const key = groupKey(target)
      if (unprobeable.has(key)) continue
      const health = ModelStatus.health(target.modelKey, ctx)
      if (health?.retryAfter !== undefined && health.retryAfter > at) continue
      const existing = groups.get(key)
      if (existing) existing.push(target)
      else groups.set(key, [target])
    }

    const result: RefreshTask[] = []
    for (const [key, group] of groups) {
      if (input.signal?.aborted) return result
      const providerInstanceId = ModelKey.providerInstanceId(group[0].providerID)
      const existing = tasks.get(key)
      // A task started before the latest invalidation is no longer usable: its
      // result will be rejected by the generation guard. Never reuse it.
      if (existing && existing.generation >= ModelStatus.healthGeneration(ctx)) {
        ModelStatus.recordCheck("reused")
        result.push({
          providerInstanceId,
          taskId: existing.taskId,
          reused: true,
          generation: existing.generation,
        })
        continue
      }
      if (existing) {
        existing.controller.abort()
        tasks.delete(key)
      }
      if (input.signal?.aborted) return result
      const taskId = Identifier.ascending("request")
      // generation is captured when the task starts: a probe that returns late
      // must not overwrite a newer observation.
      const taskGeneration = ModelStatus.nextGeneration()
      const controller = new AbortController()
      // 必须先注册再执行：runGroup 可能在首个 await 之前就同步结束（缺凭据 /
      // 无 endpoint），先执行后注册会把已完成的任务永久留在 tasks 里，
      // 之后的刷新只会一直“复用”它。
      const task = { taskId, controller, generation: taskGeneration, promise: Promise.resolve() }
      tasks.set(key, task)
      task.promise = runGroup(group, taskId, manual, taskGeneration, controller).catch((error) => {
        log.warn("probe task failed", { providerID: group[0].providerID, error: Redact.text(String(error)) })
      })
      result.push({ providerInstanceId, taskId, reused: false, generation: taskGeneration })
    }
    return result
  }

  function start(): void {
    if (stopped || timer) return
    const settings = config()
    void (async () => {
      const targets = await options.listTargets().catch(() => [] as ProbeTarget[])
      const providers = [...new Set(targets.map((target) => target.providerID))]
      for (let index = 0; index < providers.length; index += settings.startupBatch) {
        if (stopped) return
        const batch = providers.slice(index, index + settings.startupBatch)
        await refresh({ providerInstanceIds: batch }).catch(() => undefined)
        await new Promise<void>((resolve) => setTimeout(resolve, settings.startupBatchGapMs))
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
    for (const task of tasks.values()) task.controller.abort()
    tasks.clear()
    for (const waiter of waiting.splice(0)) waiter()
  }

  function invalidate(providerInstanceIds?: readonly string[]): void {
    if (providerInstanceIds?.length === 0) return
    if (providerInstanceIds) {
      const providers = new Set(providerInstanceIds)
      const providerOf = (key: string) => key.slice(0, key.indexOf("|"))
      for (const key of [...unprobeable]) {
        if (providers.has(providerOf(key))) unprobeable.delete(key)
      }
      for (const [key, task] of [...tasks]) {
        if (!providers.has(providerOf(key))) continue
        task.controller.abort()
        tasks.delete(key)
      }
      if (stopped) return
      void refresh({ providerInstanceIds: [...providers] }).catch((error) =>
        log.warn("invalidate refresh failed", { error }),
      )
      return
    }
    unprobeable.clear()
    for (const task of tasks.values()) task.controller.abort()
    tasks.clear()
    if (stopped) return
    void refresh({ all: true }).catch((error) => log.warn("invalidate refresh failed", { error }))
  }

  async function waitForTasks(
    taskIds: readonly string[],
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<WaitResult> {
    const wanted = new Set(taskIds)
    const running = () => [...tasks.values()].filter((task) => wanted.has(task.taskId))
    if (signal?.aborted) {
      return { remaining: running().map((task) => task.taskId), timedOut: false, aborted: true }
    }
    const initial = running()
    const runningIds = new Set(initial.map((task) => task.taskId))
    // 有请求任务已经完成/被移除时立即返回剩余任务，让调用方先重新检查健康快照；
    // 不能因为另一个任务还在运行就继续等待，否则会漏掉已经恢复的候选。
    if ([...wanted].some((taskId) => !runningIds.has(taskId))) {
      return { remaining: initial.map((task) => task.taskId), timedOut: false, aborted: false }
    }
    if (!initial.length) return { remaining: [], timedOut: false, aborted: false }
    if (timeoutMs <= 0) {
      return { remaining: initial.map((task) => task.taskId), timedOut: true, aborted: false }
    }
    return await new Promise<WaitResult>((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      let onAbort: (() => void) | undefined
      const finish = (timedOut: boolean, aborted: boolean) => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        if (onAbort) signal?.removeEventListener("abort", onAbort)
        resolve({ remaining: running().map((task) => task.taskId), timedOut, aborted })
      }
      timer = setTimeout(() => finish(true, false), timeoutMs)
      onAbort = () => finish(false, true)
      signal?.addEventListener("abort", onAbort, { once: true })
      void Promise.race(initial.map((task) => task.promise)).then(() => finish(false, false))
    })
  }

  return { refresh, invalidate, start, stop, inFlight: () => tasks.size, waitForTasks }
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

export function stopChecker(directory: string): void {
  const checker = checkers.get(directory)
  if (!checker) return
  checker.stop()
  checkers.delete(directory)
}

// 关闭功能时停止该目录的探测（避免关闭后仍在探测/发事件）
ModelStatus.onDisabled((directory) => {
  stopChecker(directory)
})

export * as ModelStatusHealth from "./health"
