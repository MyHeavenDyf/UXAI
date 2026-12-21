// 进程健康度监控：event loop lag + CPU + RSS。
//
// 2026-12-15 用户侧日志存在 44 秒零输出窗口，且上游在 01:53:35 就写出了响应头、
// 本地却到 01:54:17 才收到；主链路与标题 fiber 同时停住。缺了这层打点就无法
// 区分「上游慢」与「本地进程停滞」。
//
// 环境变量：
//   - OPENCODE_EVENT_LOOP_MONITOR=0  关闭
import { monitorEventLoopDelay } from "node:perf_hooks"
import * as Log from "@opencode-ai/core/util/log"
import { dumpGapAround } from "./loop-trace"
import { captureStall, startStallProfiler } from "./stall-profiler"

const log = Log.create({ service: "health" })

const ENABLED = process.env.OPENCODE_EVENT_LOOP_MONITOR !== "0"
const SAMPLE_INTERVAL_MS = 1000
const WARN_P99_MS = 100
const RESOLUTION_MS = 10

let started = false

export function startEventLoopMonitor() {
  if (!ENABLED || started) return
  started = true
  startStallProfiler()
  const histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS })
  histogram.enable()
  let lastCpu = process.cpuUsage()
  const timer = setInterval(() => {
    const cpu = process.cpuUsage(lastCpu)
    lastCpu = process.cpuUsage()
    const memory = process.memoryUsage()
    const fields = {
      p50Ms: round(histogram.percentile(50) / 1e6),
      p99Ms: round(histogram.percentile(99) / 1e6),
      maxMs: round(histogram.max / 1e6),
      cpuUserMs: Math.round(cpu.user / 1000),
      cpuSystemMs: Math.round(cpu.system / 1000),
      rssMB: Math.round(memory.rss / 1024 / 1024),
      heapUsedMB: Math.round(memory.heapUsed / 1024 / 1024),
    }
    // 只在异常时打 WARN，正常采样走 DEBUG，避免每秒一条噪音。
    if (fields.p99Ms >= WARN_P99_MS) {
      // ≥500ms 停顿附带「间隙摘要」(紧凑一行):自动定位与停顿匹配的时间空隙,
      // 只输出空隙前后各 3 条 + 空隙时长——用户侧日志长度可控。
      const gap = fields.maxMs >= 500 ? dumpGapAround(fields.maxMs) : undefined
      log.warn("[OCTO-PERF][HEALTH] event=loop.lag", gap ? { ...fields, gap } : fields)
      // ≥2s 的停顿触发自动抓栈:停顿开始瞬间的主线程调用栈(后台线程采样,
      // 不依赖 JS 层包装)——真空期元凶的终极归因。
      captureStall(fields.maxMs)
    } else {
      log.debug("[OCTO-PERF][HEALTH] event=loop.sample", fields)
    }
    histogram.reset()
  }, SAMPLE_INTERVAL_MS)
  // 不阻止进程退出。
  timer.unref?.()
  log.info("[OCTO-PERF][HEALTH] event=loop.monitor.start", {
    intervalMs: SAMPLE_INTERVAL_MS,
    warnP99Ms: WARN_P99_MS,
  })
}

function round(value: number) {
  return Math.round(value * 10) / 10
}
