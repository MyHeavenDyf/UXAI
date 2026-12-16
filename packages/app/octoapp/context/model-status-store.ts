import { createStore, reconcile } from "solid-js/store"

export type ModelAvailability = "available" | "busy" | "unavailable" | "unknown"

export interface ModelStatusValue {
  modelKey: string
  providerId: string
  providerInstanceId: string
  modelId: string
  availability: ModelAvailability
  activeRequests: number
  queuedRequests: number
  checkedAt: number
  updatedAt: number
  latencyMs?: number
  reasonCode?: string
  reason?: string
  retryAfter?: number
  source: string
  healthConfidence?: "high" | "medium" | "low"
  sequence: number
}

export interface ModelStatusStoreState {
  ready: boolean
  connected: boolean
  refreshing: boolean
  sequence: number
  /** Incremented whenever an event/snapshot is applied; used to detect in-flight snapshot races. */
  version: number
  models: Record<string, ModelStatusValue>
  checking: Record<string, boolean>
}

/**
 * Pure state container for model status.
 *
 * Event application is sequence guarded: a snapshot establishes the baseline
 * and only strictly newer incremental events are applied, so reordered /
 * replayed events are dropped. A snapshot that is older than what we already
 * applied is dropped as well (an in-flight HTTP response must never roll the
 * UI back), unless it is a forced re-baseline after a reconnect / server
 * restart.
 */
export function createModelStatusStore() {
  const [store, setStore] = createStore<ModelStatusStoreState>({
    ready: false,
    connected: true,
    refreshing: false,
    sequence: 0,
    version: 0,
    models: {},
    checking: {},
  })

  const applySnapshot = (
    models: ModelStatusValue[],
    sequence: number,
    options?: { force?: boolean; ifVersion?: number; resetChecking?: boolean },
  ): boolean => {
    // 快照请求发出后如果已经应用过更新的 SSE 事件，这个快照就是旧的，不能覆盖新状态。
    if (options?.ifVersion !== undefined && store.version !== options.ifVersion) return false
    if (!options?.force && sequence < store.sequence) return false
    const next: Record<string, ModelStatusValue> = {}
    for (const model of models) next[model.modelKey] = model
    setStore("models", reconcile(next))
    setStore("sequence", options?.force ? sequence : Math.max(store.sequence, sequence))
    if (options?.resetChecking) setStore("checking", {})
    setStore("version", store.version + 1)
    setStore("ready", true)
    setStore("connected", true)
    return true
  }

  /** Returns false when the event is stale and was dropped. */
  const applyUpdate = (status: ModelStatusValue, sequence: number): boolean => {
    if (sequence <= store.sequence) return false
    setStore("sequence", sequence)
    setStore("models", status.modelKey, status)
    setStore("version", store.version + 1)
    setStore("connected", true)
    return true
  }

  const setChecking = (providerInstanceId: string, checking: boolean) => {
    setStore("checking", providerInstanceId, checking)
  }

  const setConnected = (connected: boolean) => {
    setStore("connected", connected)
  }

  const setRefreshing = (refreshing: boolean) => {
    setStore("refreshing", refreshing)
  }

  /** Disconnected clients must never keep showing a stale green dot. */
  const availabilityOf = (value: ModelStatusValue | undefined): ModelAvailability => {
    if (!store.connected) return "unknown"
    return value?.availability ?? "unknown"
  }

  return { store, applySnapshot, applyUpdate, setChecking, setConnected, setRefreshing, availabilityOf }
}
