export type SessionStatusLike = { type: string } | undefined

/** 一次待发送流程捕获的主会话与取消代次,后续只按这个快照校验。 */
export type SendRound = {
  readonly mainSessionID: string
  readonly epoch: number
}

/** 开始一次发送准备阶段,捕获所属主会话及对应取消代次。 */
export function beginSendRound(epochs: Map<string, number>, mainSessionID: string): SendRound {
  return { mainSessionID, epoch: epochs.get(mainSessionID) ?? 0 }
}

/** 使指定主会话当前正在准备/发送的流程失效;不影响其他会话。 */
export function invalidateSendRound(epochs: Map<string, number>, mainSessionID: string): void {
  epochs.set(mainSessionID, (epochs.get(mainSessionID) ?? 0) + 1)
}

/** 检查发送轮次是否已因所属主会话停止而过期。 */
export function isSendRoundStale(epochs: Map<string, number>, round: SendRound): boolean {
  return (epochs.get(round.mainSessionID) ?? 0) !== round.epoch
}

/** 在同一组会话中推进停止状态:已经处于停止中的会话不会重复认领。 */
export function claimStopSessions(stopping: Set<string>, sessionIDs: readonly string[]): string[] {
  const claimed = sessionIDs.filter((id) => !stopping.has(id))
  for (const id of claimed) stopping.add(id)
  return claimed
}

/** 释放本次停止认领的会话,允许后续重试或正常输入。 */
export function releaseStopSessions(stopping: Set<string>, sessionIDs: readonly string[]): void {
  for (const id of sessionIDs) stopping.delete(id)
}

/** 指定会话是否仍处于停止请求进行中。 */
export function isSessionStopping(stopping: Set<string>, sessionID?: string | null): boolean {
  return !!sessionID && stopping.has(sessionID)
}

type BusyMessageLike = { role: string; time?: { created?: number; completed?: number } }

/**
 * Pattern 会话忙碌判断:停止中/工作流推进/后端 busy|retry/未完成 assistant 才忙;
 * 仅存在 user 消息(可能刚被取消、模型从未启动)不视为忙碌。
 */
export function isPatternSessionBusy(input: {
  stopping?: boolean
  sending?: boolean
  workflowActive?: boolean
  sessionIDs: readonly string[]
  statusOf: (sessionID: string) => SessionStatusLike
  messagesOf: (sessionID: string) => readonly BusyMessageLike[]
}): boolean {
  if (input.stopping) return true
  if (input.sending || input.workflowActive) return true
  for (const sessionID of input.sessionIDs) {
    if (isActiveSessionStatus(input.statusOf(sessionID))) return true
  }
  for (const sessionID of input.sessionIDs) {
    const lastAssistant = input.messagesOf(sessionID).findLast((message) => message.role === "assistant")
    if (lastAssistant && typeof lastAssistant.time?.completed !== "number") return true
  }
  return false
}

/** 与后端 Runner/SessionStatus 一致:busy 与 retry 都属于仍在执行,必须允许停止。 */
export function isActiveSessionStatus(status: SessionStatusLike): boolean {
  return status?.type === "busy" || status?.type === "retry"
}

/**
 * 停止按钮应取消的会话集合:当前主会话 + 当前任务关联的 Plan/Pattern 子会话
 * + childSessionIDs 中仍在 busy/retry 的子会话。与 childBusy/effectiveBusy 的
 * 判断范围保持一致,避免只看 busy 或提前 return 漏掉真正执行中的子会话。
 */
export function collectStopSessionIDs(input: {
  mainSessionID: string
  childSessionIDs: Iterable<string>
  activePlanSessionID?: string | null
  activePatternSessionID?: string | null
  patternParentSessionID?: string | null
  statusOf: (sessionID: string) => SessionStatusLike
}): string[] {
  const ids = new Set<string>([input.mainSessionID])
  if (input.activePlanSessionID) ids.add(input.activePlanSessionID)
  if (input.activePatternSessionID && input.patternParentSessionID === input.mainSessionID) {
    ids.add(input.activePatternSessionID)
  }
  for (const id of input.childSessionIDs) {
    if (isActiveSessionStatus(input.statusOf(id))) ids.add(id)
  }
  return [...ids]
}
