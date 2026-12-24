import { Schema } from "effect"
import { BusEvent } from "@/bus/bus-event"
import { zod } from "@/util/effect-zod"
import { NonNegativeInt, withStatics } from "@/util/schema"
import { AVAILABILITIES, HEALTH_STATUSES, REASON_CODES, SOURCES } from "./reason"

export const Availability = Schema.Literals(AVAILABILITIES)
export const ReasonCode = Schema.Literals(REASON_CODES)
export const Source = Schema.Literals(SOURCES)
export const HealthStatus = Schema.Literals(HEALTH_STATUSES)
export const Confidence = Schema.Literals(["high", "medium", "low"])

const NonNegativeFinite = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))
const Percentage = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(100))

export const AscendSuccessPoint = Schema.Struct({
  at: Schema.Finite,
  successRate: Percentage,
  sampleCount: Schema.optional(NonNegativeInt),
})
  .annotate({ identifier: "AscendSuccessPoint" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))

export type AscendSuccessPoint = Schema.Schema.Type<typeof AscendSuccessPoint>

export const AscendGatewayEvidence = Schema.Struct({
  origin: Schema.String,
  apiModelName: Schema.String,
  fetchedAt: NonNegativeInt,
  windowStart: Schema.optional(Schema.Finite),
  windowEnd: Schema.optional(Schema.Finite),
  successRate: Schema.optional(Percentage),
  recentSuccessRate: Schema.optional(Percentage),
  recentSuccessSeries: Schema.optional(Schema.Array(AscendSuccessPoint)),
  avgLatencyMs: Schema.optional(NonNegativeFinite),
  avgTps: Schema.optional(NonNegativeFinite),
  sampleCount: Schema.optional(NonNegativeInt),
  successSampleCount: Schema.optional(NonNegativeInt),
  tpsSampleCount: Schema.optional(NonNegativeInt),
  scope: Schema.Literals(["tenant", "global", "unknown"]),
  confidence: Schema.Literals(["unknown", "low", "medium", "high"]),
  /** Deterministic TPS grade computed by ModelStatus; absent for stale/unknown/global data. */
  speedGrade: Schema.optional(Schema.Literals(["fast", "medium", "slow"])),
  reasonCodes: Schema.optional(Schema.Array(Schema.String)),
})
  .annotate({ identifier: "AscendGatewayEvidence" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))

export type AscendGatewayEvidence = Schema.Schema.Type<typeof AscendGatewayEvidence>

export const ModelStatus = Schema.Struct({
  modelKey: Schema.String,
  providerId: Schema.String,
  providerInstanceId: Schema.String,
  modelId: Schema.String,
  availability: Availability,
  activeRequests: NonNegativeInt,
  queuedRequests: NonNegativeInt,
  checkedAt: NonNegativeInt,
  updatedAt: NonNegativeInt,
  latencyMs: Schema.optional(NonNegativeInt),
  reasonCode: Schema.optional(ReasonCode),
  reason: Schema.optional(Schema.String),
  /** Absolute epoch ms until which probing stays suppressed. */
  retryAfter: Schema.optional(NonNegativeInt),
  source: Source,
  healthConfidence: Schema.optional(Confidence),
  performanceConfidence: Schema.optional(Schema.Literals(["unknown", "low", "medium", "high"])),
  /** Local speed inference (never a provider load claim). */
  speed: Schema.optional(Schema.Literals(["unknown", "normal", "slow"])),
  speedDetail: Schema.optional(Schema.String),
  /** Absolute throughput grade, independent from health. */
  speedGrade: Schema.optional(Schema.Literals(["fast", "medium", "slow"])),
  /** Whether the displayed grade came from local runtime data or the gateway reference. */
  speedSource: Schema.optional(Schema.Literals(["local", "gateway"])),
  /** Longest wait of a local request that has not produced a first token yet (display only). */
  inflightWaitMs: Schema.optional(NonNegativeInt),
  /** Optional Ascend gateway performance evidence. Tenant-scoped fresh data may inform health and Auto tiering. */
  gateway: Schema.optional(AscendGatewayEvidence),
  sequence: NonNegativeInt,
})
  .annotate({ identifier: "ModelStatus" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))

export type ModelStatus = Schema.Schema.Type<typeof ModelStatus>

export const ProviderHealth = Schema.Struct({
  providerId: Schema.String,
  providerInstanceId: Schema.String,
  status: HealthStatus,
  checkedAt: NonNegativeInt,
  latencyMs: Schema.optional(NonNegativeInt),
  consecutiveFailures: NonNegativeInt,
  errorCode: Schema.optional(Schema.String),
  errorMessage: Schema.optional(Schema.String),
  retryAfter: Schema.optional(NonNegativeInt),
  capabilities: Schema.Struct({
    providerStatusApi: Schema.Boolean,
    modelListApi: Schema.Boolean,
    lightweightHealthCheck: Schema.Boolean,
  }),
})
  .annotate({ identifier: "ProviderHealth" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))

export type ProviderHealth = Schema.Schema.Type<typeof ProviderHealth>

export const SnapshotReason = Schema.Literals(["init", "config-changed", "check-batch-completed", "reconnect"])
export const CheckResult = Schema.Literals(["success", "failed", "reused", "cancelled"])

export const SnapshotResponse = Schema.Struct({
  sequence: NonNegativeInt,
  updatedAt: NonNegativeInt,
  /** False when the feature is switched off for this instance (no probing, no tracking). */
  enabled: Schema.Boolean,
  models: Schema.Array(ModelStatus),
})
  .annotate({ identifier: "ModelStatusSnapshot" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))

export const RefreshPayload = Schema.Struct({
  modelKeys: Schema.optional(Schema.Array(Schema.String)),
  providerInstanceIds: Schema.optional(Schema.Array(Schema.String)),
  all: Schema.optional(Schema.Boolean),
})
  .annotate({ identifier: "ModelStatusRefresh" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))

export const RefreshTask = Schema.Struct({
  providerInstanceId: Schema.String,
  taskId: Schema.String,
  reused: Schema.Boolean,
})

export const RefreshResponse = Schema.Struct({ tasks: Schema.Array(RefreshTask) })
  .annotate({ identifier: "ModelStatusRefreshResult" })
  .pipe(withStatics((s) => ({ zod: zod(s) })))

export const Event = {
  Updated: BusEvent.define(
    "model.status.updated",
    Schema.Struct({ modelKey: Schema.String, status: ModelStatus, sequence: NonNegativeInt }),
  ),
  Snapshot: BusEvent.define(
    "model.status.snapshot",
    Schema.Struct({ models: Schema.Array(ModelStatus), sequence: NonNegativeInt, reason: SnapshotReason }),
  ),
  CheckStarted: BusEvent.define(
    "model.status.check.started",
    Schema.Struct({ providerInstanceId: Schema.String, taskId: Schema.String, manual: Schema.Boolean }),
  ),
  CheckCompleted: BusEvent.define(
    "model.status.check.completed",
    Schema.Struct({ providerInstanceId: Schema.String, taskId: Schema.String, result: CheckResult }),
  ),
}

export * as ModelStatusSchema from "./schema"
