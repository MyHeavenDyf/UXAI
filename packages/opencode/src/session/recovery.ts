// 恢复决策的纯判断层：不读取时间、不写消息、不发请求，只回答“这次失败能不能自动重试”。
// 手动与 Auto 的执行机制不同，但提交状态、取消状态和类别预算必须共享同一套语义。
export type ManualRecoveryDecision = {
  retry: boolean
  /** 需要写入 StreamIncomplete 诊断观测时返回恢复结果。 */
  observation?: string
}

/**
 * 手动请求的重试判断。
 *
 * - 已取消：不重试；流不完整时保留观测，其他取消由 halt 走普通终态。
 * - 已提交正文/工具/步骤：任何类别都不重试，避免整轮重放。
 * - 流不完整：受类别上限约束；其他错误：受 SessionRetry 总尝试上限约束。
 */
export function manualRecoveryDecision(input: {
  aborted: boolean
  committed: boolean
  streamIncomplete: boolean
  streamIncompleteRetries: number
  maxStreamIncompleteRetries: number
}): ManualRecoveryDecision {
  if (input.aborted)
    return input.streamIncomplete ? { retry: false, observation: "cancelled" } : { retry: false }
  if (input.committed) return { retry: false, observation: "blocked_progress" }
  if (!input.streamIncomplete) {
    // 已经进入过流不完整恢复后，切换到普通错误不再开启新一轮恢复预算。
    if (input.streamIncompleteRetries > 0) return { retry: false, observation: "exhausted" }
    return { retry: true }
  }
  if (input.streamIncompleteRetries >= input.maxStreamIncompleteRetries)
    return { retry: false, observation: "exhausted" }
  return { retry: true, observation: "retry" }
}

export * as SessionRecovery from "./recovery"
