import nodeFs from "node:fs"
import * as Log from "@opencode-ai/core/util/log"

// 同步文件 IO 慢日志(飞行记录仪):Proxy 包装 node:fs,所有 *Sync 调用
// 超过阈值打 [OCTO-PERF][IO] sync.slow(op+path+durationMs)。慢盘/杀毒机器
// 上零 CPU 的十几秒事件循环停顿无法从 loop.lag 归因——本包装让停顿直接
// 落到具体操作与文件上(首个用户:memory/persist.ts 的 31 处全同步 IO,
// 每轮 session.idle 记忆持久化都会执行)。
// 正常路径仅多一次 Date.now();错误路径也计时(finally),失败同样留痕。
const SLOW_SYNC_IO_MS = 50

export function instrumentSyncFs(service: string) {
  const log = Log.create({ service })
  // 按函数身份缓存包装器:测试会通过替换 fs 模块导出注入 IO 故障
  // (fs.writeFileSync = ...),按属性名缓存会抓着旧实现不放导致注入失效;
  // 换了实现 → Reflect.get 返回新函数 → 身份未命中 → 重新包装。
  const timed = new WeakMap<Function, (...args: unknown[]) => unknown>()
  return new Proxy(nodeFs, {
    get(target, prop) {
      const value = Reflect.get(target, prop)
      if (typeof value !== "function" || !String(prop).endsWith("Sync")) return value
      const existing = timed.get(value)
      if (existing) return existing
      const wrapped = function slowLogged(...args: unknown[]) {
        const startedAt = Date.now()
        try {
          return (value as (...a: unknown[]) => unknown).apply(target, args)
        } finally {
          const durationMs = Date.now() - startedAt
          if (durationMs >= SLOW_SYNC_IO_MS) {
            const target0 = args[0]
            log.warn("[OCTO-PERF][IO] event=sync.slow", {
              op: String(prop),
              path: typeof target0 === "string" ? target0 : `fd:${String(target0)}`,
              durationMs,
              thresholdMs: SLOW_SYNC_IO_MS,
            })
          }
        }
      }
      timed.set(value, wrapped)
      return wrapped
    },
  })
}
