export type SessionStatusLike = { type: string } | undefined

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
