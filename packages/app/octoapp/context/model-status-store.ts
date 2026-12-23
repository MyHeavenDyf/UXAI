import { createStore, reconcile } from "solid-js/store"

export type ModelAvailability = "available" | "busy" | "unavailable" | "unknown"

export interface AscendGatewayEvidence {
  origin: string
  apiModelName: string
  fetchedAt: number
  windowStart?: number
  windowEnd?: number
  successRate?: number
  recentSuccessRate?: number
  recentSuccessSeries?: Array<{ at: number; successRate: number; sampleCount?: number }>
  avgLatencyMs?: number
  avgTps?: number
  sampleCount?: number
  successSampleCount?: number
  tpsSampleCount?: number
  scope: "tenant" | "global" | "unknown"
  confidence: "unknown" | "low" | "medium" | "high"
  /** Computed by ModelStatus from configured TPS thresholds. */
  speedGrade?: "fast" | "medium" | "slow"
  reasonCodes?: string[]
}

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
  performanceConfidence?: "unknown" | "low" | "medium" | "high"
  /** Local speed inference; only ever turns a healthy model yellow. */
  speed?: "unknown" | "normal" | "slow"
  speedDetail?: string
  /** Absolute throughput grade, independent from health. */
  speedGrade?: "fast" | "medium" | "slow"
  speedSource?: "local" | "gateway"
  /** Longest wait of a local request that has not produced a first token yet (display only). */
  inflightWaitMs?: number
  /** Optional Ascend gateway evidence. Tenant-scoped fresh data may inform health and Auto tiering. */
  gateway?: AscendGatewayEvidence
  sequence: number
}

export interface ModelStatusStoreState {
  ready: boolean
  /** Backend feature flag; false means "do not render any status UI". */
  enabled: boolean
  connected: boolean
  refreshing: boolean
  sequence: number
  /** Incremented whenever an event/snapshot is applied; used to detect in-flight snapshot races. */
  version: number
  models: Record<string, ModelStatusValue>
  /** taskId -> providerInstanceId, so one finished probe cannot clear another running one. */
  checking: Record<string, string>
}

/**
 * Pure state container for model status.
 *
 * Event application is sequence guarded: a snapshot establishes the baseline
 * and only strictly newer incremental events are applied, so reordered /
 * replayed events are dropped. A snapshot that is older than what we already
 * applied is dropped as well (an in-flight HTTP response must never roll the
 * UI back), unless it is a forced re-baseline after a reconnect / server
 * restart. Incremental events that arrive before the first baseline are
 * dropped: they would otherwise advance the sequence and make the initial
 * snapshot look stale forever.
 */
export function createModelStatusStore() {
  const [store, setStore] = createStore<ModelStatusStoreState>({
    ready: false,
    enabled: true,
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
    options?: { force?: boolean; ifVersion?: number; resetChecking?: boolean; enabled?: boolean },
  ): boolean => {
    // 快照请求发出后如果已经应用过更新的 SSE 事件（或连接状态变过），这个快照就是旧的。
    if (options?.ifVersion !== undefined && store.version !== options.ifVersion) return false
    if (!options?.force && sequence < store.sequence) return false
    const next: Record<string, ModelStatusValue> = {}
    for (const model of models) next[model.modelKey] = model
    setStore("models", reconcile(next))
    setStore("sequence", options?.force ? sequence : Math.max(store.sequence, sequence))
    if (options?.resetChecking) setStore("checking", reconcile({}))
    if (options?.enabled !== undefined) setStore("enabled", options.enabled)
    setStore("version", store.version + 1)
    setStore("ready", true)
    setStore("connected", true)
    return true
  }

  /** Returns false when the event is stale, malformed or not yet baselined. */
  const applyUpdate = (status: ModelStatusValue, sequence: number): boolean => {
    // 基线建立前不应用增量：快照会带上完整状态，提前应用只会让快照被判定为过期。
    if (!store.ready) return false
    if (sequence <= store.sequence) return false
    setStore("sequence", sequence)
    // 必须整体替换而不是合并：后端省略的可选字段（reasonCode / retryAfter 等）必须被清掉，
    // 否则限流恢复后 tooltip 仍会显示“服务商返回临时限流”。
    setStore("models", status.modelKey, reconcile(status))
    setStore("version", store.version + 1)
    setStore("connected", true)
    return true
  }

  const setChecking = (taskId: string, providerInstanceId: string | undefined) => {
    if (providerInstanceId === undefined) {
      const next = { ...store.checking }
      delete next[taskId]
      setStore("checking", reconcile(next))
      return
    }
    setStore("checking", taskId, providerInstanceId)
  }

  const isChecking = (providerInstanceId: string): boolean =>
    Object.values(store.checking).some((value) => value === providerInstanceId)

  const setConnected = (connected: boolean) => {
    if (store.connected === connected) return
    setStore("connected", connected)
    // 断连后所有在飞快照都不可信；重连必须重新建立基线。
    if (!connected) {
      setStore("checking", reconcile({}))
      setStore("version", store.version + 1)
    }
  }

  const setRefreshing = (refreshing: boolean) => {
    setStore("refreshing", refreshing)
  }

  /** Disconnected clients must never keep showing a stale green dot. */
  const availabilityOf = (value: ModelStatusValue | undefined): ModelAvailability => {
    if (!store.connected) return "unknown"
    return value?.availability ?? "unknown"
  }

  return { store, applySnapshot, applyUpdate, setChecking, isChecking, setConnected, setRefreshing, availabilityOf }
}
