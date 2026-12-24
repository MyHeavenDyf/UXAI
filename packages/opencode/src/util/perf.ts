import { AsyncLocalStorage } from "node:async_hooks"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "octo-perf" })

export const PerfPrefix = {
  message: "[OCTO-PERF][HTTP][message]",
  session: "[OCTO-PERF][HTTP][session]",
  sseEvent: "[OCTO-PERF][SSE][event]",
  sseDispatch: "[OCTO-PERF][SSE][dispatch]",
  dedup: "[OCTO-PERF][DEDUP]",
  slow: "[OCTO-PERF][SLOW]",
  config: "[OCTO-PERF][CONFIG]",
  skill: "[OCTO-PERF][SKILL]",
  command: "[OCTO-PERF][COMMAND]",
  mcp: "[OCTO-PERF][MCP]",
  workspace: "[OCTO-PERF][WORKSPACE]",
  prompt: "[OCTO-PERF][PROMPT]",
  memory: "[OCTO-PERF][MEMORY]",
  health: "[OCTO-PERF][HEALTH]",
  coldStart: "[OCTO-PERF][COLD-START]",
} as const

export const TRACE_HEADER = "x-octo-trace-id"

const traceStore = new AsyncLocalStorage<{ traceId?: string }>()

export const PerfTrace = {
  // enterWith 把 traceId 绑定到当前异步执行上下文；同一请求内的 Config/Skill/MCP
  // 等阶段日志会继承该 traceId。
  enter(traceId: string | undefined) {
    traceStore.enterWith({ traceId })
  },
  run<T>(traceId: string | undefined, fn: () => T): T {
    return traceStore.run({ traceId }, fn)
  },
  current(): string | undefined {
    return traceStore.getStore()?.traceId
  },
}

export function traceIDFrom(headers: Record<string, string | undefined>): string {
  const value = headers[TRACE_HEADER]
  if (value && value.length <= 128) return value
  return crypto.randomUUID()
}

export function elapsedMs(startedAt: number) {
  return Math.round((performance.now() - startedAt) * 10) / 10
}

function fieldsWithContext(fields: Record<string, unknown>) {
  return {
    pid: process.pid,
    traceId: fields.traceId ?? PerfTrace.current() ?? "-",
    ...fields,
  }
}

export function perfInfo(prefix: string, event: string, fields: Record<string, unknown> = {}) {
  log.info(`${prefix} event=${event}`, fieldsWithContext(fields))
}

export function perfWarn(prefix: string, event: string, fields: Record<string, unknown> = {}) {
  log.warn(`${prefix} event=${event}`, fieldsWithContext(fields))
}

export function perfDebug(prefix: string, event: string, fields: Record<string, unknown> = {}) {
  log.debug(`${prefix} event=${event}`, fieldsWithContext(fields))
}
