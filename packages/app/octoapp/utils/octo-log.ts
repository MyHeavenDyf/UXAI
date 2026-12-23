/**
 * 前端调试日志开关：默认关闭，避免正常使用时刷控制台。
 *
 * 在浏览器控制台输入 `__octoLog = true` 开启，输入 `__octoLog = false` 关闭；
 * 开启后各页面的流程、状态、事件等调试日志会继续输出到控制台。
 */
export function octoLogEnabled(): boolean {
  return (globalThis as Record<string, unknown>).__octoLog === true
}

export function octoLog(...args: unknown[]) {
  if (octoLogEnabled()) console.log(...args)
}

export function octoDebug(...args: unknown[]) {
  if (octoLogEnabled()) console.debug(...args)
}

export function octoInfo(...args: unknown[]) {
  if (octoLogEnabled()) console.info(...args)
}

export function octoWarn(...args: unknown[]) {
  if (octoLogEnabled()) console.warn(...args)
}
