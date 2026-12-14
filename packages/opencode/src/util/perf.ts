import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "octo-perf" })

export const PerfPrefix = {
  message: "[OCTO-PERF][HTTP][message]",
  session: "[OCTO-PERF][HTTP][session]",
  sseEvent: "[OCTO-PERF][SSE][event]",
  sseDispatch: "[OCTO-PERF][SSE][dispatch]",
  dedup: "[OCTO-PERF][DEDUP]",
  slow: "[OCTO-PERF][SLOW]",
} as const

export const TRACE_HEADER = "x-octo-trace-id"

export function traceIDFrom(headers: Record<string, string | undefined>): string {
  const value = headers[TRACE_HEADER]
  if (value && value.length <= 128) return value
  return crypto.randomUUID()
}

export function elapsedMs(startedAt: number) {
  return Math.round((performance.now() - startedAt) * 10) / 10
}

export function perfInfo(prefix: string, event: string, fields: Record<string, unknown> = {}) {
  log.info(`${prefix} event=${event}`, fields)
}

export function perfWarn(prefix: string, event: string, fields: Record<string, unknown> = {}) {
  log.warn(`${prefix} event=${event}`, fields)
}

export function perfDebug(prefix: string, event: string, fields: Record<string, unknown> = {}) {
  log.debug(`${prefix} event=${event}`, fields)
}
