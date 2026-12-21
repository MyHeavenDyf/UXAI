// fetch 飞行记录:所有出站请求起止入 loop-trace 环形缓冲 + 慢请求(>2s)日志。
// 动机:用户机器上 12-15s 级零 CPU 事件循环停顿落在 fs/db 仪器之外的真空里,
// 且停顿前后紧邻模型调用活动——若 DNS/代理在某些 Bun+Windows 组合下于主线程
// 同步解析,慢内网 DNS 会以「零 CPU + 无 IO 记录」的形式冻结循环。起止入环后,
// 下一份 loop.lag 的 trace 空隙若与某条 fetch 的开始→结束窗口对齐即坐实。
// 正常路径开销:一次 Date.now + 环写;包装在最早期(index.ts 顶部)生效。
import { recordLoopEnd, recordLoopStart } from "./loop-trace"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "fetch" })
const SLOW_FETCH_MS = 2_000

function shortLabel(input: unknown) {
  const url = typeof input === "string" ? input : (input as { url?: string })?.url ?? String(input)
  try {
    const parsed = new URL(url)
    return `${parsed.protocol}//${parsed.host}${parsed.pathname.slice(0, 40)}`
  } catch {
    return url.slice(0, 60)
  }
}

export function instrumentFetch() {
  const rawFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const label = `fetch:${shortLabel(input)}`
    recordLoopStart(label)
    const startedAt = Date.now()
    try {
      return await rawFetch(input as Parameters<typeof rawFetch>[0], init as Parameters<typeof rawFetch>[1])
    } finally {
      const durationMs = Date.now() - startedAt
      recordLoopEnd(label, durationMs)
      if (durationMs >= SLOW_FETCH_MS) {
        log.warn("[OCTO-PERF][HTTP] event=fetch.slow", { url: shortLabel(input), durationMs, thresholdMs: SLOW_FETCH_MS })
      }
    }
  }) as typeof globalThis.fetch
}
