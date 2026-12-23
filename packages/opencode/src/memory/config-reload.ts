// 全局配置写入后的实例销毁策略。
//
// 背景:全局配置一旦变更,服务端会销毁全部项目实例以便各服务重新读取配置;
// 而实例销毁会取消该项目下所有进行中的会话轮次(见 session/run-state 的 finalizer),
// 用户在对话进行中切换"记忆全景"开关或修改 Auto 的两个运行参数就会导致会话被中断。
//
// memory 的全部字段(enabled / personal / model / budget_tokens / extraction_interval_seconds /
// batch_tokens)都在运行时经 config.get() 读取:请求注入、后台提取、提交守卫均如此,
// 且 Config.updateGlobal 写入后已 invalidate 缓存——因此只改 memory 时无需销毁实例。
//
// modelRouting 只有 failoverEnabled / idleTimeoutMs 在 llm.ts 的请求入口读取并做快照,
// 保存时同样无需销毁实例。enabled、未来新增字段或其他顶层配置仍按原策略销毁。
// 默认拒绝:无法确认安全的变化一律触发销毁。
const SAFE_MODEL_ROUTING_FIELDS = new Set(["failoverEnabled", "idleTimeoutMs"])
export const SAFE_MODEL_ROUTING_PATCH_HEADER = "x-opencode-config-fields"

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function json(value: unknown) {
  return JSON.stringify(value)
}

/**
 * 仅有 memory 或 modelRouting 中明确的运行时字段变化时，不需要销毁实例。
 * 传入 before/after 时按实际值比较；未传入时保持保守行为（只豁免 memory）。
 */
export const needsInstanceDisposal = (
  changedKeys: readonly string[],
  before?: Record<string, unknown>,
  after?: Record<string, unknown>,
) => {
  for (const key of changedKeys) {
    if (key === "memory") continue
    if (key !== "modelRouting" || !before || !after) return true

    const previous = record(before.modelRouting)
    const next = record(after.modelRouting)
    const fields = new Set([...Object.keys(previous), ...Object.keys(next)])
    for (const field of fields) {
      if (json(previous[field]) === json(next[field])) continue
      if (!SAFE_MODEL_ROUTING_FIELDS.has(field)) return true
    }
  }
  return false
}

/**
 * 客户端用请求头声明“这次保存只修改哪些安全字段”。服务端据此从完整配置体中只取出
 * 这些字段进行深合并，避免旧客户端/旧页面在一次全量保存中覆盖并发修改。
 * 头不存在、字段不属于安全白名单、或请求体不是只包含 modelRouting 时，保持原全量更新行为。
 */
export const pickSafeRoutingPatch = <T extends Record<string, unknown>>(config: T, header?: string): T => {
  if (!header) return config
  const keys = Object.keys(config)
  if (keys.length !== 1 || keys[0] !== "modelRouting") return config
  const routing = record(config.modelRouting)
  const requested = header
    .split(",")
    .map((field) => field.trim())
    .filter(Boolean)
  if (!requested.length || requested.some((field) => !field.startsWith("modelRouting."))) return config
  const fields = requested.map((field) => field.slice("modelRouting.".length))
  if (fields.some((field) => !SAFE_MODEL_ROUTING_FIELDS.has(field))) return config
  const patch = Object.fromEntries(fields.filter((field) => field in routing).map((field) => [field, routing[field]]))
  return { ...config, modelRouting: patch }
}

export * as MemoryConfigReload from "./config-reload"
