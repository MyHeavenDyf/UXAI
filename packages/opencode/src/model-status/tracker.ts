import { ModelKey } from "./key"
import { COUNTED_KINDS, type RequestKind } from "./reason"

export type TrackedState = "active" | "queued"

export interface TrackedRequest {
  /** Health/config generation captured by the manager; late old-scope outcomes are ignored. */
  healthGeneration?: number
  /** Observation generation allocated when this attempt began; older results must not win races. */
  observationGeneration?: number
  requestID: string
  sessionID?: string
  /** Directory that owns the request; used to clean up when an instance is disposed. */
  directory?: string
  providerID: string
  modelID: string
  modelKey: string
  kind: RequestKind
  /** Whether this request counts towards the user-visible in-use numbers. */
  counted: boolean
  state: TrackedState
  attempt: number
  startedAt: number
  updatedAt: number
  /** Monotonic counterpart of `updatedAt`; in-flight wait must not depend on the wall clock. */
  updatedAtMono: number
  firstTokenMs?: number
  /** Comparable performance task kind; absent for auxiliary/non-LLM trackers. */
  speedKind?: "text" | "vision"
  performanceEligible?: boolean
  usedTools?: boolean
  /** Non-empty model output or a real tool call; independent from speed TTFT. */
  recoveryProgress?: boolean
  /** Inference-timeout sequence observed when this logical request began. */
  inferenceSeqAtStart?: number
}

export interface BeginInput {
  requestID: string
  sessionID?: string
  directory?: string
  providerID: string
  modelID: string
  kind: RequestKind
  attempt?: number
  speedKind?: "text" | "vision"
  performanceEligible?: boolean
  now?: number
  nowMono?: number
}

export interface Counts {
  active: number
  queued: number
}

/**
 * In-memory request lifecycle bookkeeping.
 *
 * Pure state container: no Effect, no timers, no I/O. Counting is derived on
 * demand from the entry map, so counters can never drift negative.
 */
export class RequestTracker {
  private readonly entries = new Map<string, TrackedRequest>()
  private readonly listeners = new Set<(modelKey: string) => void>()

  begin(input: BeginInput): TrackedRequest {
    const now = input.now ?? Date.now()
    const nowMono = input.nowMono ?? performance.now()
    const existing = this.entries.get(input.requestID)
    const entry: TrackedRequest = {
      requestID: input.requestID,
      sessionID: input.sessionID,
      directory: input.directory,
      providerID: input.providerID,
      modelID: input.modelID,
      modelKey: ModelKey.make(input.providerID, input.modelID),
      kind: input.kind,
      counted: COUNTED_KINDS.includes(input.kind),
      state: "active",
      attempt: input.attempt ?? (existing ? existing.attempt + 1 : 1),
      // startedAt 沿用逻辑请求的起点（sweep 兜底按整条重试链计时）；
      // firstTokenMs 是 attempt 级数据：重试必须重新测量，否则会把上一次 attempt 的
      // TTFT 与本次 attempt 的生成耗时 / token 数混成一个不属于任何真实请求的样本。
      startedAt: existing?.startedAt ?? now,
      updatedAt: now,
      updatedAtMono: nowMono,
      firstTokenMs: undefined,
      speedKind: input.speedKind,
      performanceEligible: input.performanceEligible,
      usedTools: false,
    }
    this.entries.set(input.requestID, entry)
    this.emit(entry.modelKey)
    return entry
  }

  /** The request left the client. Counted as active since `begin`. */
  sent(requestID: string, now = Date.now(), nowMono = performance.now()): void {
    const entry = this.entries.get(requestID)
    if (!entry) return
    entry.updatedAt = now
    entry.updatedAtMono = nowMono
    if (entry.state === "active") return
    entry.state = "active"
    this.emit(entry.modelKey)
  }

  /** Tool execution time is excluded from model performance evidence. */
  usedTool(requestID: string): void {
    const entry = this.entries.get(requestID)
    if (!entry) return
    entry.usedTools = true
  }

  /** Real, non-empty model output or an actual tool call; used only for recovery trust. */
  progress(requestID: string): void {
    const entry = this.entries.get(requestID)
    if (!entry) return
    entry.recoveryProgress = true
  }

  firstToken(requestID: string, latencyMs: number, now = Date.now(), nowMono = performance.now()): void {
    const entry = this.entries.get(requestID)
    if (!entry || entry.firstTokenMs !== undefined) return
    entry.firstTokenMs = latencyMs
    entry.updatedAt = now
    entry.updatedAtMono = nowMono
  }

  /** A retry was scheduled: the request is waiting, not running. */
  retrying(requestID: string, attempt?: number, now = Date.now(), nowMono = performance.now()): void {
    const entry = this.entries.get(requestID)
    if (!entry) return
    entry.state = "queued"
    if (attempt !== undefined) entry.attempt = attempt
    entry.updatedAt = now
    entry.updatedAtMono = nowMono
    this.emit(entry.modelKey)
  }

  /** An attempt failed but the logical request may still be retried. */
  attemptFailed(requestID: string, now = Date.now(), nowMono = performance.now()): void {
    this.retrying(requestID, undefined, now, nowMono)
  }

  /** Terminal state. Idempotent: returns false when the entry was already gone. */
  end(requestID: string, now = Date.now()): boolean {
    const entry = this.entries.get(requestID)
    if (!entry) return false
    this.entries.delete(requestID)
    entry.updatedAt = now
    this.emit(entry.modelKey)
    return true
  }

  has(requestID: string): boolean {
    return this.entries.has(requestID)
  }

  get(requestID: string): TrackedRequest | undefined {
    return this.entries.get(requestID)
  }

  counts(modelKey: string): Counts {
    let active = 0
    let queued = 0
    for (const entry of this.entries.values()) {
      if (!entry.counted || entry.modelKey !== modelKey) continue
      if (entry.state === "active") active++
      else queued++
    }
    return { active, queued }
  }

  /**
   * 最长在途等待：只统计「已发出、仍在执行、尚未拿到首 token」的已计数请求。
   * 排队等重试、已出首 token 的请求都不算——它们不是"模型没响应"。
   */
  pendingWait(modelKey: string, nowMono: number, speedKind?: "text" | "vision"): number {
    let longest = 0
    for (const entry of this.entries.values()) {
      if (!entry.counted || entry.modelKey !== modelKey) continue
      if (speedKind !== undefined && (entry.speedKind !== speedKind || entry.performanceEligible === false)) continue
      if (entry.state !== "active" || entry.firstTokenMs !== undefined) continue
      longest = Math.max(longest, nowMono - entry.updatedAtMono)
    }
    return longest
  }

  list(): TrackedRequest[] {
    return [...this.entries.values()]
  }

  size(): number {
    return this.entries.size
  }

  /** Drop entries that never reached a terminal state. Returns removed ids. */
  sweep(now: number, maxAgeMs: number): string[] {
    const removed: string[] = []
    for (const [id, entry] of this.entries) {
      if (now - entry.startedAt <= maxAgeMs) continue
      this.entries.delete(id)
      removed.push(id)
      this.emit(entry.modelKey)
    }
    return removed
  }

  onChange(listener: (modelKey: string) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Drop every request owned by a directory (instance disposal / feature disable). */
  clearDirectory(directory: string): string[] {
    const removed: string[] = []
    for (const [id, entry] of this.entries) {
      if (entry.directory !== directory) continue
      this.entries.delete(id)
      removed.push(id)
      this.emit(entry.modelKey)
    }
    return removed
  }

  clear(): void {
    const keys = new Set([...this.entries.values()].map((entry) => entry.modelKey))
    this.entries.clear()
    for (const key of keys) this.emit(key)
  }

  private emit(modelKey: string): void {
    for (const listener of this.listeners) {
      try {
        listener(modelKey)
      } catch {
        // listeners must never break request handling
      }
    }
  }
}

export * as ModelRequestTracker from "./tracker"
