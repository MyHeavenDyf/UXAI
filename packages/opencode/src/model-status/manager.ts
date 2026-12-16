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
  tracker: RequestTracker
  health: Map<string, HealthState>
  definitive: Map<string, DefinitiveFlag>
  models: Map<string, ModelRef>
  statuses: Map<string, ModelStatus>
  sequence: number
  config: Config
  checking: Set<string>
  timers: Set<ReturnType<typeof setInterval>>
  unsubscribe: () => void
}

const states = new Map<string, State>()
let generationCounter = 0
const directoryOverrides = new Map<string, Overrides | undefined>()
let globalOverrides: Overrides | undefined
let disposerRegistered = false

function overridesFor(directory: string): Overrides | undefined {
  return directoryOverrides.has(directory) ? directoryOverrides.get(directory) : globalOverrides
}

function enabledFor(directory: string): boolean {
  if (Flag.OCTO_DISABLE_MODEL_STATUS) return false
  return overridesFor(directory)?.enabled !== false
}

export function enabled(): boolean {
  const ctx = currentContext()
  if (!ctx) return !Flag.OCTO_DISABLE_MODEL_STATUS && globalOverrides?.enabled !== false
  return enabledFor(ctx.directory)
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
  const config = ModelStatusConfig.resolve(overridesFor(ctx.directory))
  const tracker = new RequestTracker()
  const state: State = {
    directory: ctx.directory,
    ctx,
    tracker,
    health: new Map(),
    definitive: new Map(),
    models: new Map(),
    statuses: new Map(),
    sequence: 0,
    config,
    checking: new Set(),
    timers: new Set(),
    unsubscribe: () => {},
  }
  state.unsubscribe = tracker.onChange((modelKey) => recompute(state, [modelKey]))
  const timer = setInterval(() => sweep(state), config.sweepMs)
  timer.unref?.()
  state.timers.add(timer)
  return state
}

function dispose(directory: string): void {
  const state = states.get(directory)
  if (!state) return
  state.unsubscribe()
  for (const timer of state.timers) clearInterval(timer)
  state.timers.clear()
  state.tracker.clear()
  state.health.clear()
  state.definitive.clear()
  state.models.clear()
  state.statuses.clear()
  state.checking.clear()
  states.delete(directory)
}

function ensureDisposer(): void {
  if (disposerRegistered) return
  disposerRegistered = true
  registerDisposer(async (directory) => {
    dispose(directory)
  })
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
  const keys = new Set<string>([...state.models.keys(), ...state.statuses.keys()])
  for (const entry of state.tracker.list()) keys.add(entry.modelKey)
  return keys
}

function recompute(state: State, keys?: Iterable<string>): void {
  const now = Date.now()
  const targets = keys ? new Set(keys) : knownKeys(state)
  for (const modelKey of targets) {
    const ref = refFor(state, modelKey)
    if (!ref) continue
    const providerInstanceId = ModelKey.providerInstanceId(ref.providerID)
    const computed = compute({
      modelKey,
      providerID: ref.providerID,
      providerInstanceId,
      modelID: ref.modelID,
      local: state.tracker.counts(modelKey),
      health: state.health.get(providerInstanceId),
      definitive: state.definitive.get(modelKey),
      checking: state.checking.has(providerInstanceId),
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
    state.sequence += 1
    const published: ModelStatus = { ...computed, sequence: state.sequence }
    state.statuses.set(modelKey, published)
    publish(state, Event.Updated, { modelKey, status: published, sequence: state.sequence })
  }
}

function sweep(state: State): void {
  const removed = state.tracker.sweep(Date.now(), state.config.maxRequestAgeMs)
  if (removed.length) log.warn("dropped stale tracked requests", { count: removed.length, requestIDs: removed })
  recompute(state)
}

function keysOfProvider(state: State, providerInstanceId: string): string[] {
  return [...knownKeys(state)].filter((key) => ModelKey.parse(key)?.providerID === providerInstanceId)
}

function applyHealth(state: State, next: HealthState): boolean {
  const previous = state.health.get(next.providerInstanceId)
  if (previous && next.generation < previous.generation) return false
  state.health.set(next.providerInstanceId, next)
  recompute(state, keysOfProvider(state, next.providerInstanceId))
  return true
}

function recordFailure(state: State, providerID: string, modelID: string, error: unknown): void {
  const classification = ModelStatusClassify.classify(ModelStatusClassify.extract(error))
  if (classification.kind === "ignore") return
  const providerInstanceId = ModelKey.providerInstanceId(providerID)
  const previous = state.health.get(providerInstanceId)
  const now = Date.now()
  const generation = nextGeneration()
  const base: HealthState = {
    providerInstanceId,
    status: "unknown",
    checkedAt: now,
    consecutiveFailures: previous?.consecutiveFailures ?? 0,
    source: previous?.source ?? "provider_api",
    generation,
  }
  const message = Redact.text(ModelStatusClassify.extract(error).message)

  if (classification.kind === "definitive") {
    if (classification.scope === "model") {
      state.definitive.set(ModelKey.make(providerID, modelID), { reasonCode: classification.reasonCode as never, at: now })
      recompute(state, [ModelKey.make(providerID, modelID)])
      return
    }
    applyHealth(state, {
      ...base,
      status: "unavailable",
      errorCode: classification.reasonCode,
      errorMessage: message,
    })
    return
  }

  if (classification.kind === "network") {
    applyHealth(state, { ...base, status: "unknown", errorCode: "NETWORK_ERROR", errorMessage: message })
    return
  }

  if (classification.kind === "rate_limited") {
    applyHealth(state, {
      ...base,
      status: "degraded",
      errorCode: "PROVIDER_RATE_LIMITED",
      errorMessage: message,
      retryAfter: classification.retryAfterMs !== undefined ? now + classification.retryAfterMs : undefined,
    })
    return
  }

  if (classification.kind === "busy") {
    applyHealth(state, { ...base, status: "degraded", errorCode: "PROVIDER_BUSY", errorMessage: message })
    return
  }

  const failures = base.consecutiveFailures + 1
  const status =
    failures >= state.config.unavailableThreshold
      ? "unavailable"
      : failures >= state.config.degradedThreshold
        ? "degraded"
        : "unknown"
  const errorCode: ReasonCode =
    classification.kind === "timeout" ? "REQUEST_TIMEOUT" : classification.kind === "transient" ? "PROVIDER_ERROR_TRANSIENT" : "STATUS_UNKNOWN"
  applyHealth(state, {
    ...base,
    status,
    consecutiveFailures: failures,
    errorCode: status === "unavailable" ? "PROVIDER_UNAVAILABLE" : errorCode,
    errorMessage: message,
  })
}

function recordSuccess(state: State, providerID: string, modelID: string): void {
  const modelKey = ModelKey.make(providerID, modelID)
  const hadDefinitive = state.definitive.delete(modelKey)
  const providerInstanceId = ModelKey.providerInstanceId(providerID)
  const previous = state.health.get(providerInstanceId)
  const now = Date.now()
  const next: HealthState = {
    providerInstanceId,
    status: "healthy",
    checkedAt: now,
    consecutiveFailures: 0,
    source: "inference",
    generation: nextGeneration(),
  }
  const applied = applyHealth(state, next)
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
    current.tracker.begin(input)
  },
  sent(requestID: string, ctx?: InstanceContext): void {
    const current = state(ctx)
    if (!current) return
    current.tracker.sent(requestID)
  },
  firstToken(requestID: string, latencyMs: number, ctx?: InstanceContext): void {
    const current = state(ctx)
    if (!current) return
    current.tracker.firstToken(requestID, latencyMs)
  },
  /** A retry was scheduled by the caller (processor level). */
  retrying(requestID: string, attempt?: number, ctx?: InstanceContext): void {
    const current = state(ctx)
    if (!current) return
    current.tracker.retrying(requestID, attempt)
  },
  /** An attempt failed; the logical request may still be retried. */
  attemptFailed(requestID: string, error?: unknown, ctx?: InstanceContext): void {
    const current = state(ctx)
    if (!current) return
    const entry = current.tracker.get(requestID)
    current.tracker.attemptFailed(requestID)
    if (!entry || error === undefined) return
    recordFailure(current, entry.providerID, entry.modelID, error)
  },
  /** Terminal state for a logical request. Idempotent. */
  end(requestID: string, outcome?: "success" | "failed" | "cancelled", ctx?: InstanceContext): void {
    const current = state(ctx)
    if (!current) return
    const entry = current.tracker.get(requestID)
    if (!current.tracker.end(requestID)) return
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
  const changed =
    next.size !== current.models.size || [...next.keys()].some((key) => !current.models.has(key))
  current.models = next
  const tracked = new Set(current.tracker.list().map((entry) => entry.modelKey))
  for (const key of [...current.statuses.keys()]) {
    if (!next.has(key) && !tracked.has(key)) current.statuses.delete(key)
  }
  recompute(current)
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
  const known = current.models.has(modelKey) || current.tracker.list().some((entry) => entry.modelKey === modelKey)
  if (!known) return undefined
  recompute(current, [modelKey])
  return current.statuses.get(modelKey)
}

export function sequence(ctx?: InstanceContext): number {
  return state(ctx)?.sequence ?? 0
}

export function publishSnapshot(target: State | undefined, reason: "init" | "config-changed" | "check-batch-completed" | "reconnect"): void {
  const current = target ?? state()
  if (!current) return
  recompute(current)
  current.sequence += 1
  publish(current, Event.Snapshot, {
    models: [...current.statuses.values()],
    sequence: current.sequence,
    reason,
  })
}

// ---------------------------------------------------------------- health

export function setChecking(providerInstanceId: string, checking: boolean, ctx?: InstanceContext): void {
  const current = state(ctx)
  if (!current) return
  if (checking) current.checking.add(providerInstanceId)
  else current.checking.delete(providerInstanceId)
  recompute(current, keysOfProvider(current, providerInstanceId))
}

export function applyProbeResult(result: HealthState, ctx?: InstanceContext): boolean {
  const current = state(ctx)
  if (!current) return false
  return applyHealth(current, result)
}

export function health(providerInstanceId: string, ctx?: InstanceContext): HealthState | undefined {
  return state(ctx)?.health.get(providerInstanceId)
}

export function clearDefinitive(modelKey: string, ctx?: InstanceContext): void {
  const current = state(ctx)
  if (!current) return
  if (current.definitive.delete(modelKey)) recompute(current, [modelKey])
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
export function sweepNow(ctx?: InstanceContext): void {
  const current = state(ctx)
  if (!current) return
  sweep(current)
}

/** Test helper: drop state for one directory (or all). */
export function reset(directory?: string): void {
  if (directory === undefined) {
    for (const key of [...states.keys()]) dispose(key)
    directoryOverrides.clear()
    globalOverrides = undefined
    return
  }
  dispose(directory)
  directoryOverrides.delete(directory)
}

/** Test helper: direct access to a directory's state. */
export function peek(directory: string): State | undefined {
  return states.get(directory)
}

export * as ModelStatus from "./manager"
