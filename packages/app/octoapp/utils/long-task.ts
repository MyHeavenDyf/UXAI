// Renderer 主线程 long task 监控。
//
// 2026-12-15 日志中 SSE 首帧耗时 5.6s / 5.6s / 13.1s、attempt 4 在 18 秒内
// eventCount=0，且这些指标经 POST /log 延后上报，与服务端连接事件时间互相矛盾。
// 缺了 long task 打点就无法区分「网络慢」与「renderer 主线程卡顿」。
//
// 关闭：localStorage.setItem("octo-perf-log", "0")
import { PERF_PREFIX, perfLogEnabled } from "./perf-log"

type PerfSink = {
  warn(prefix: string, event: string, extra?: Record<string, unknown>): void
}

const LONG_TASK_MS = 200
let started = false

export function startLongTaskMonitor(perf: PerfSink) {
  if (started) return () => {}
  if (!perfLogEnabled()) return () => {}
  if (typeof PerformanceObserver === "undefined") return () => {}
  started = true
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.duration < LONG_TASK_MS) continue
        perf.warn(PERF_PREFIX.slow, "renderer.long_task", {
          durationMs: Math.round(entry.duration * 10) / 10,
          startTimeMs: Math.round(entry.startTime * 10) / 10,
        })
      }
    })
    observer.observe({ entryTypes: ["longtask"] })
    return () => {
      observer.disconnect()
      started = false
    }
  } catch {
    // 不支持 longtask 的环境静默跳过。
    started = false
    return () => {}
  }
}
