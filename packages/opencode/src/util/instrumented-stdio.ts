// stdio 管道背压检测:sidecar 的所有日志/控制台输出写往通往 Electron 主进程
// 的管道;管道满或对端读取慢时,同步写会阻塞主线程——(idle) 栈的零 CPU
// 停顿(2026-12-21 实测 2.2s/2.6s,采样器无 JS 帧)与此吻合,且诊断日志
// 的量放大了暴露面。包装 process.stdout/stderr.write:每次写带时长入
// loop-trace 环 + >200ms 打 stdio.slow(含写入内容头部,归因到具体日志行)。
import { recordLoopEnd, recordLoopStart } from "./loop-trace"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "stdio" })
const SLOW_WRITE_MS = 200

function head(chunk: unknown) {
  const text = typeof chunk === "string" ? chunk : (chunk as { toString(): string })?.toString?.() ?? "(buf)"
  return text.replace(/\s+/g, " ").slice(0, 60)
}

export function instrumentStdio() {
  for (const stream of [process.stdout, process.stderr]) {
    const name = stream === process.stderr ? "stderr" : "stdout"
    const original = stream.write.bind(stream) as (chunk: unknown, ...rest: unknown[]) => boolean
    stream.write = ((chunk: unknown, ...rest: unknown[]) => {
      const label = `stdio:${name}:${head(chunk)}`
      recordLoopStart(label)
      const startedAt = Date.now()
      const result = original(chunk, ...rest)
      const durationMs = Date.now() - startedAt
      recordLoopEnd(label, durationMs)
      if (durationMs >= SLOW_WRITE_MS) {
        log.warn("[OCTO-PERF][IO] event=stdio.slow", { stream: name, durationMs, thresholdMs: SLOW_WRITE_MS, head: head(chunk) })
      }
      return result
    }) as typeof stream.write
  }
}
