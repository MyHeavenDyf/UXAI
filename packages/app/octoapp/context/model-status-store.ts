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
  models: Record<string, ModelStatusValue>
  checking: Record<string, boolean>
}

/**
 * Pure state container for model status. Event application is sequence
 * guarded: a snapshot establishes the baseline and only strictly newer
 * incremental events are applied, so reordered / replayed events are dropped.
 */
export function createModelStatusStore() {
  const [store, setStore] = createStore<ModelStatusStoreState>({
    ready: false,
    connected: true,
    refreshing: false,
    sequence: 0,
    models: {},
    checking: {},
  })

  const applySnapshot = (models: ModelStatusValue[], sequence: number) => {
    const next: Record<string, ModelStatusValue> = {}
    for (const model of models) next[model.modelKey] = model
    setStore("models", reconcile(next))
    setStore("sequence", Math.max(store.sequence, sequence))
    setStore("ready", true)
    setStore("connected", true)
  }

  /** Returns false when the event is stale and was dropped. */
  const applyUpdate = (status: ModelStatusValue, sequence: number): boolean => {
    if (sequence <= store.sequence) return false
    setStore("sequence", sequence)
    setStore("models", status.modelKey, status)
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

  return { store, applySnapshot, applyUpdate, setChecking, setConnected, setRefreshing }
}
