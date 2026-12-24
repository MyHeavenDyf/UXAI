/**
 * 前端调试日志开关：默认关闭，避免正常使用时刷控制台。
 *
 * 在浏览器控制台输入 `__octoLog = true` 开启，输入 `__octoLog = false` 关闭；
 * 开启后各页面的流程、状态、事件等调试日志会继续输出到控制台。
 *
 * 约定：
 * - Debug / Log / Info 默认关闭，由 `__octoLog` 控制。
 * - Warn 默认输出，用于保留真实异常、业务降级、操作失败等诊断信息。
 * - Error 不走本模块，始终输出。
 */
export function octoLogEnabled(): boolean {
  return (globalThis as Record<string, unknown>).__octoLog === true
}

export function octoLog(...args: unknown[]) {
  if (octoLogEnabled()) console.log(...args)
}

/** 参数构造较贵时使用：日志关闭时不执行参数构造。 */
export function octoLogLazy(build: () => unknown[]) {
  if (octoLogEnabled()) console.log(...build())
}

export function octoDebug(...args: unknown[]) {
  if (octoLogEnabled()) console.debug(...args)
}

export function octoInfo(...args: unknown[]) {
  if (octoLogEnabled()) console.info(...args)
}

export function octoWarn(...args: unknown[]) {
  console.warn(...args)
}
