export type ToolCallStatus = "running" | "done" | "error" | "cancelled" | "interrupted" | "unknown"

export type ToolStatusContext = {
  /** 所属 assistant 消息是否已经写入完成时间。 */
  assistantCompleted?: boolean
  /** 是否仍是当前会话的最新逻辑轮次。 */
  isLatestTurn?: boolean
  /** 是否仍是本 turn 最后一条 assistant 消息。 */
  isLatestAssistantMessage?: boolean
  /** 当前会话状态；目录状态快照尚未加载时不能把它当作真实空闲。 */
  sessionStatus?: string
  sessionStatusReady?: boolean
  /** 当前轮次正在等待权限/用户确认或自动重试。 */
  waiting?: boolean
  retrying?: boolean
  /** task 工具对应的子会话是否仍在执行。 */
  childActive?: boolean
  /** 同一子会话是否已有更新的 task 调用接续（task_id 复用）。 */
  hasNewerTaskCall?: boolean
  /** 所属 assistant 消息是否以用户主动中止结束。 */
  messageAborted?: boolean
}

/**
 * 判断 pending/running 工具是否属于已经结束的轮次。
 * 只依据已有消息/状态数据，不修改数据库；状态快照未就绪或当前仍在等待/重试时保持运行中。
 */
export function isStaleToolContext(context?: ToolStatusContext): boolean {
  if (!context) return false
  if (context.hasNewerTaskCall) return true
  if (context.isLatestTurn === false) return true
  if (context.isLatestAssistantMessage === false) return true
  if (context.waiting || context.retrying) return false
  if (!context.sessionStatusReady || context.sessionStatus !== "idle") return false
  // assistant 已完成说明请求已结束；未完成但状态快照明确空闲，只可能是进程中断后的残留。
  if (context.assistantCompleted) return true
  return !context.childActive
}

function isUserCancelled(input: {
  stateError?: string
  metadata?: Record<string, unknown>
  context?: ToolStatusContext
}): boolean {
  if (input.stateError === "Cancelled") return true
  if (input.metadata?.aborted === true) return true
  if (!input.context?.messageAborted) return false
  return input.stateError === "Tool execution aborted" || input.metadata?.interrupted === true
}

/**
 * 工具展示状态：用户主动取消、异常中断、结果未知与普通错误分开表达。
 * metadata 中的中断/结果未知标记优先于通用 error；显式的用户取消标记优先于异常中断。
 */
export function resolveToolStatus(input: {
  stateStatus?: string
  stateError?: string
  metadata?: Record<string, unknown>
  context?: ToolStatusContext
}): ToolCallStatus {
  const metadata = input.metadata ?? {}
  if (isUserCancelled({ stateError: input.stateError, metadata, context: input.context })) return "cancelled"
  if (metadata.resultUnknown === true) return "unknown"
  if (metadata.interrupted === true) return "interrupted"

  const exit = metadata.exit
  const metadataError =
    (typeof exit === "number" && exit !== 0) || exit === null || metadata.timedOut === true
  if (input.stateStatus === "error") {
    if (input.stateError === "Tool execution aborted") return "interrupted"
    return "error"
  }
  if (metadataError) return "error"
  if (input.stateStatus === "completed") return "done"
  if (isStaleToolContext(input.context)) return input.stateStatus === "pending" ? "interrupted" : "unknown"
  return "running"
}
