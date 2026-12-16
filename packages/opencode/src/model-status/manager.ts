import { Bus } from "@/bus"
import { Instance, type InstanceContext } from "@/project/instance"
import { registerDisposer } from "@/effect/instance-registry"
import { Flag } from "@opencode-ai/core/flag/flag"
import * as Log from "@opencode-ai/core/util/log"
import { ModelKey } from "./key"
import { RequestTracker } from "./tracker"
import { compute, signature, type ComputedStatus, type DefinitiveFlag, type HealthState } from "./engine"
import { ModelStatusConfig, type Config, type Overrides } from "./config"
import { Event, type ModelStatus } from "./schema"
import { ModelStatusClassify } from "./classify"
import { Redact } from "./redact"
import type { ReasonCode, RequestKind } from "./reason"

const log = Log.create({ service: "model-status" })

export interface ModelRef {
  providerID: string
  modelID: string
  modelKey: string
}

export interface State {
  directory: string
  ctx: InstanceContext
  /** Per-model health (probe + real call observations). */
  health: Map<string, HealthState>
  definitive: Map<string, DefinitiveFlag>
  models: Map<string, ModelRef>
  statuses: Map<string, ModelStatus>
  config: Config
  checking: Set<string>
}

const states = new Map<string, State>()
const directoryOverrides = new Map<string, Overrides | undefined>()
let globalOverrides: Overrides | undefined
let disposerRegistered = false
let generationCounter = 0
let sequenceCounter = 0
let clientListenerRegistered = false
let sweepTimer: ReturnType<typeof setInterval> | undefined

/**
 * Client-level request bookkeeping: "is this model in use anywhere in this
 * client" must not depend on which directory the request ran in, while
 * provider health stays per directory (configs differ per project).
 */
const clientTracker = new RequestTracker()
/** Logical requests that already contributed a failure observation. */
const failedRequests = new Set<string>()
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
    definitive: new Map(),
    models: new Map(),
    statuses: new Map(),
    config: ModelStatusConfig.resolve(overridesFor(ctx.directory)),
    checking: new Set(),
  }
}

function dispose(directory: string): void {
  const state = states.get(directory)
  if (state) {
    state.health.clear()
    state.definitive.clear()
    state.models.clear()
    state.statuses.clear()
    state.checking.clear()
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
      for (const requestID of removed) failedRequests.delete(requestID)
      log.warn("dropped stale tracked requests", { count: removed.length, requestIDs: removed })
    }
    for (const state of states.values()) recompute(state)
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
  try {
    Instance.restore(state.ctx, () => {
      void Bus.publish(definition as never, properties as never).catch((error) => {
        log.warn("publish failed", { type: definition.type, error })
      })
    })
  } catch (error) {
    log.warn("publish failed", { type: definition.type, error })
  }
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

function recompute(state: State, keys?: Iterable<string>, options?: { publish?: boolean }): void {
  const now = Date.now()
  const publishEvents = options?.publish !== false
  const targets = keys ? new Set(keys) : knownKeys(state)
  for (const modelKey of targets) {
    const ref = refFor(state, modelKey)
    if (!ref) continue
    const computed = compute({
      modelKey,
      providerID: ref.providerID,
      providerInstanceId: ModelKey.providerInstanceId(ref.providerID),
      modelID: ref.modelID,
      local: clientTracker.counts(modelKey),
      health: state.health.get(modelKey),
      definitive: state.definitive.get(modelKey),
      checking: state.checking.has(modelKey),
      now,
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
      })
      continue
    }
    sequenceCounter += 1
    const published: ModelStatus = { ...computed, sequence: sequenceCounter }
    state.statuses.set(modelKey, published)
    // 注册/批量重算时只发一次快照,避免逐模型事件泛滥
    if (publishEvents) publish(state, Event.Updated, { modelKey, status: published, sequence: sequenceCounter })
  }
}

function keysOfProvider(state: State, providerID: string): string[] {
  return [...knownKeys(state)].filter((key) => ModelKey.parse(key)?.providerID === providerID)
}

function applyHealth(state: State, modelKey: string, next: HealthState): boolean {
  const previous = state.health.get(modelKey)
  if (previous && next.generation < previous.generation) return false
  state.health.set(modelKey, next)
  recompute(state, [modelKey])
  return true
}

function healthBase(state: State, modelKey: string, now: number): HealthState {
  const previous = state.health.get(modelKey)
  return {
    providerInstanceId: ModelKey.providerInstanceId(ModelKey.parse(modelKey)?.providerID ?? ""),
    status: "unknown",
    checkedAt: now,
    consecutiveFailures: previous?.consecutiveFailures ?? 0,
    source: previous?.source ?? "provider_api",
    generation: nextGeneration(),
  }
}

function recordFailure(state: State, providerID: string, modelID: string, error: unknown): void {
  const classification = ModelStatusClassify.classify(ModelStatusClassify.extract(error))
  if (classification.kind === "ignore") return
  const now = Date.now()
  const message = Redact.text(ModelStatusClassify.extract(error).message)
  const modelKey = ModelKey.make(providerID, modelID)

  if (classification.kind === "definitive") {
    if (classification.scope === "model") {
      state.definitive.set(modelKey, { reasonCode: classification.reasonCode as never, at: now })
      recompute(state, [modelKey])
      return
    }
    // account level: every model of this provider instance in this directory
    for (const key of keysOfProvider(state, providerID)) {
      applyHealth(state, key, {
        ...healthBase(state, key, now),
        status: "unavailable",
        errorCode: classification.reasonCode,
        errorMessage: message,
      })
    }
    return
  }

  const targets = [modelKey]
  for (const key of targets) {
    const base = healthBase(state, key, now)
    if (classification.kind === "network") {
      applyHealth(state, key, { ...base, status: "unknown", errorCode: "NETWORK_ERROR", errorMessage: message })
      continue
    }
    if (classification.kind === "rate_limited") {
      applyHealth(state, key, {
        ...base,
        status: "degraded",
        errorCode: "PROVIDER_RATE_LIMITED",
        errorMessage: message,
        retryAfter: classification.retryAfterMs !== undefined ? now + classification.retryAfterMs : undefined,
      })
      continue
    }
    if (classification.kind === "busy") {
      applyHealth(state, key, { ...base, status: "degraded", errorCode: "PROVIDER_BUSY", errorMessage: message })
      continue
    }
    const failures = base.consecutiveFailures + 1
    const status =
      failures >= state.config.unavailableThreshold
        ? "unavailable"
        : failures >= state.config.degradedThreshold
          ? "degraded"
          : "unknown"
    const errorCode: ReasonCode =
      classification.kind === "timeout"
        ? "REQUEST_TIMEOUT"
        : classification.kind === "transient"
          ? "PROVIDER_ERROR_TRANSIENT"
          : "STATUS_UNKNOWN"
    applyHealth(state, key, {
      ...base,
      status,
      consecutiveFailures: failures,
      errorCode: status === "unavailable" ? "PROVIDER_UNAVAILABLE" : errorCode,
      errorMessage: message,
    })
  }
}

function recordSuccess(state: State, providerID: string, modelID: string): void {
  const modelKey = ModelKey.make(providerID, modelID)
  const hadDefinitive = state.definitive.delete(modelKey)
  const now = Date.now()
  const applied = applyHealth(state, modelKey, {
    ...healthBase(state, modelKey, now),
    status: "healthy",
    consecutiveFailures: 0,
    source: "inference",
  })
  if (!applied && hadDefinitive) recompute(state, [modelKey])
}

// ---------------------------------------------------------------- tracking

export const track = {
  begin(
    input: { requestID: string; sessionID?: string; providerID: string; modelID: string; kind: RequestKind; attempt?: number },
    ctx?: InstanceContext,
  ): void {
    const current = state(ctx)
    if (!current) return
    clientTracker.begin({ ...input, directory: current.directory })
  },
  sent(requestID: string, ctx?: InstanceContext): void {
    if (!state(ctx)) return
    clientTracker.sent(requestID)
  },
  firstToken(requestID: string, latencyMs: number, ctx?: InstanceContext): void {
    if (!state(ctx)) return
    clientTracker.firstToken(requestID, latencyMs)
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
   * of the same requestID must not escalate the provider to unavailable.
   */
  attemptFailed(requestID: string, error?: unknown, ctx?: InstanceContext): void {
    const current = state(ctx)
    if (!current) return
    const entry = clientTracker.get(requestID)
    clientTracker.attemptFailed(requestID)
    if (!entry || error === undefined) return
    if (failedRequests.has(requestID)) return
    failedRequests.add(requestID)
    recordFailure(current, entry.providerID, entry.modelID, error)
  },
  /** Terminal state for a logical request. Idempotent. */
  end(requestID: string, outcome?: "success" | "failed" | "cancelled", ctx?: InstanceContext): void {
    const current = state(ctx)
    failedRequests.delete(requestID)
    if (!current) {
      clientTracker.end(requestID)
      return
    }
    const entry = clientTracker.get(requestID)
    if (!clientTracker.end(requestID)) return
    if (outcome === "success" && entry) recordSuccess(current, entry.providerID, entry.modelID)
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
  const changed = next.size !== current.models.size || [...next.keys()].some((key) => !current.models.has(key))
  current.models = next
  for (const key of [...current.statuses.keys()]) {
    if (!next.has(key)) {
      current.statuses.delete(key)
      current.health.delete(key)
      current.definitive.delete(key)
    }
  }
  recompute(current, undefined, { publish: false })
  if (changed) publishSnapshot(current, "config-changed")
}

export function list(ctx?: InstanceContext): ModelStatus[] {
  const current = state(ctx)
  if (!current) return []
  recompute(current)
  return [...current.statuses.values()].sort((a, b) => a.modelKey.localeCompare(b.modelKey))
}

export function get(modelKey: string, ctx?: InstanceContext): ModelStatus | undefined {
  const current = state(ctx)
  if (!current) return undefined
  const known = current.models.has(modelKey) || clientTracker.list().some((entry) => entry.modelKey === modelKey)
  if (!known) return undefined
  recompute(current, [modelKey])
  return current.statuses.get(modelKey)
}

export function sequence(): number {
  return sequenceCounter
}

/** Snapshot and sequence captured in one synchronous step (atomic). */
export function snapshot(ctx?: InstanceContext): { sequence: number; models: ModelStatus[] } {
  const current = state(ctx)
  if (!current) return { sequence: sequenceCounter, models: [] }
  recompute(current)
  return { sequence: sequenceCounter, models: [...current.statuses.values()].sort((a, b) => a.modelKey.localeCompare(b.modelKey)) }
}

export function publishSnapshot(
  target: State | undefined,
  reason: "init" | "config-changed" | "check-batch-completed" | "reconnect",
): void {
  const current = target ?? state()
  if (!current) return
  recompute(current)
  sequenceCounter += 1
  publish(current, Event.Snapshot, {
    models: [...current.statuses.values()],
    sequence: sequenceCounter,
    reason,
  })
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

export function applyProbeResult(modelKey: string, result: Omit<HealthState, "providerInstanceId">, ctx?: InstanceContext): boolean {
  const current = state(ctx)
  if (!current) return false
  const providerID = ModelKey.parse(modelKey)?.providerID ?? ""
  return applyHealth(current, modelKey, { ...result, providerInstanceId: ModelKey.providerInstanceId(providerID) })
}

export function health(modelKey: string, ctx?: InstanceContext): HealthState | undefined {
  return state(ctx)?.health.get(modelKey)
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
  current.health.clear()
  current.definitive.clear()
  current.checking.clear()
  recompute(current)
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
  }
  for (const state of states.values()) recompute(state)
}

/** Test helper: drop state for one directory (or all). */
export function reset(directory?: string): void {
  if (directory === undefined) {
    for (const key of [...states.keys()]) dispose(key)
    directoryOverrides.clear()
    globalOverrides = undefined
    clientTracker.clear()
    failedRequests.clear()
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
