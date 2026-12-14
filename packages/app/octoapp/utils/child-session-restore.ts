export const VISIBLE_CHILD_AGENTS = new Set([
  "octo_make_plan",
  "ict_pattern",
  "octo_design",
  "octo_code",
  "plan",
])

export type RestorableChildSession = {
  id: string
  parentID?: string
  agent?: string
  time?: { updated?: number; archived?: number }
}

export type RestorableChildren = {
  all: RestorableChildSession[]
  plan?: RestorableChildSession
  pattern?: RestorableChildSession
}

type ChildrenResponse = { data?: RestorableChildSession[] } | RestorableChildSession[]

export function selectRestorableChildren(
  sessionID: string,
  children: readonly RestorableChildSession[] | undefined,
): RestorableChildren {
  const all = (children ?? [])
    .filter(
      (child) =>
        !!child?.id &&
        child.parentID === sessionID &&
        !child.time?.archived &&
        !!child.agent &&
        VISIBLE_CHILD_AGENTS.has(child.agent),
    )
    // session.children 已按 time_updated desc 返回；这里再兜底排序，保证多种来源下
    // 都能恢复最近更新的 Plan/Pattern 子会话。
    .sort((a, b) => (b.time?.updated ?? 0) - (a.time?.updated ?? 0))
  return {
    all,
    plan: all.find((child) => child.agent === "octo_make_plan"),
    pattern: all.find((child) => child.agent === "ict_pattern"),
  }
}

export type RestoreChildSessionsOptions = {
  sessionID: string
  fetchChildren: (sessionID: string) => Promise<ChildrenResponse | undefined>
  syncSession: (sessionID: string) => Promise<unknown>
  isCurrent: () => boolean
  loaded: Set<string>
  onDiscovered?: (child: RestorableChildSession) => void
  concurrency?: number
}

async function syncChildren(pending: RestorableChildSession[], options: RestoreChildSessionsOptions) {
  const failed = new Set<string>()
  if (pending.length === 0) return failed
  let cursor = 0
  const worker = async () => {
    while (cursor < pending.length) {
      // Session 已切换：停止领取新任务，未开始的子会话在下方统一清理 loaded。
      if (!options.isCurrent()) return
      const child = pending[cursor++]
      try {
        await options.syncSession(child.id)
        if (!options.isCurrent()) {
          options.loaded.delete(child.id)
          continue
        }
        options.onDiscovered?.(child)
      } catch {
        options.loaded.delete(child.id)
        failed.add(child.id)
      }
    }
  }
  const count = Math.max(1, Math.min(options.concurrency ?? 3, pending.length))
  await Promise.all(Array.from({ length: count }, worker))
  if (!options.isCurrent()) {
    for (const child of pending.slice(cursor)) options.loaded.delete(child.id)
  }
  return failed
}

export async function restoreChildSessions(
  options: RestoreChildSessionsOptions,
): Promise<RestorableChildren | null> {
  if (!options.isCurrent()) return null
  const response = await options.fetchChildren(options.sessionID)
  if (!response || !options.isCurrent()) return null
  const children = Array.isArray(response) ? response : response.data
  const selected = selectRestorableChildren(options.sessionID, children)
  const pending = selected.all.flatMap((child) => {
    if (options.loaded.has(child.id)) return []
    options.loaded.add(child.id)
    return [child]
  })
  const failed = await syncChildren(pending, options)
  if (!options.isCurrent()) return null
  return {
    all: selected.all,
    plan: selected.plan && !failed.has(selected.plan.id) ? selected.plan : undefined,
    pattern: selected.pattern && !failed.has(selected.pattern.id) ? selected.pattern : undefined,
  }
}

export function createChildSessionRestorer() {
  const inflight = new Map<string, Promise<RestorableChildren | null>>()
  return (key: string, options: RestoreChildSessionsOptions) => {
    const pending = inflight.get(key)
    if (pending) return pending
    const promise = restoreChildSessions(options).finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key)
    })
    inflight.set(key, promise)
    return promise
  }
}
