/**
 * 模型阻塞计时的有效区间：工具执行、用户问题、权限等待都不应被当成模型无响应。
 * 权限等待结束后由调用方重置 lastDeltaTime，历史累积时长不会立即触发超时提示。
 */
export function modelBlockTimerActive(input: {
  busy: boolean
  waitingForQuestion: boolean
  waitingForPermission: boolean
}): boolean {
  return input.busy && !input.waitingForQuestion && !input.waitingForPermission
}

export function modelBlockSeconds(input: { now: number; lastDeltaTime: number }): number {
  const blockedMs = input.now - input.lastDeltaTime
  return blockedMs > 3000 ? Math.floor(blockedMs / 1000) : 0
}
