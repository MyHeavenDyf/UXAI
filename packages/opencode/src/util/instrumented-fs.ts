import nodeFs from "node:fs"
import * as Log from "@opencode-ai/core/util/log"
import { recordLoopEnd, recordLoopStart } from "./loop-trace"
import { isGloballyInstrumented } from "./instrumented-fs-global"

// 同步文件 IO 慢日志 + 飞行记录:Proxy 包装 node:fs,所有 *Sync 调用
// 超过阈值打 [OCTO-PERF][IO] sync.slow(op+path+durationMs),起止事件
// 全部进 loop-trace 环形缓冲(loop.lag 大停顿时转储归因)。
// 慢盘/杀毒机器上零 CPU 的十几秒事件循环停顿无法从 loop.lag 归因——
// 本包装让停顿直接落到具体操作与文件上。
// 正常路径仅两次 Date.now();错误路径也计时(finally),失败同样留痕。
const SLOW_SYNC_IO_MS = 50

function basename(arg: unknown) {
  if (typeof arg !== "string") return `fd:${String(arg)}`
  const parts = arg.split(/[\\/]/)
  return parts[parts.length - 1] || arg
}

export function instrumentSyncFs(service: string) {
  const log = Log.create({ service })
  // 按函数身份缓存包装器:测试会通过替换 fs 模块导出注入 IO 故障
  // (fs.writeFileSync = ...),按属性名缓存会抓着旧实现不放导致注入失效;
  // 换了实现 → Reflect.get 返回新函数 → 身份未命中 → 重新包装。
  const timed = new WeakMap<Function, (...args: unknown[]) => unknown>()
  return new Proxy(nodeFs, {
    get(target, prop) {
      const value = Reflect.get(target, prop)
      // 已被全局 fs 补丁包装的函数直接透传(环记录/慢日志由全局层出),避免双层包装重复入环
      if (typeof value !== "function" || !String(prop).endsWith("Sync") || isGloballyInstrumented(value)) return value
      const existing = timed.get(value)
      if (existing) return existing
      const wrapped = function slowLogged(...args: unknown[]) {
        const label = `fs:${String(prop)}:${basename(args[0])}`
        recordLoopStart(label)
        const startedAt = Date.now()
        try {
          return (value as (...a: unknown[]) => unknown).apply(target, args)
        } finally {
          const durationMs = Date.now() - startedAt
          recordLoopEnd(label, durationMs)
          if (durationMs >= SLOW_SYNC_IO_MS) {
            log.warn("[OCTO-PERF][IO] event=sync.slow", {
              op: String(prop),
              path: typeof args[0] === "string" ? args[0] : `fd:${String(args[0])}`,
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
