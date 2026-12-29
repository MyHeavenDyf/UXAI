import { createEffect, createSignal, on } from "solid-js"

/**
 * 更新虚拟列表保持挂载的轮次集合：轮次收起即释放，不保留隐藏的历史展开状态。
 */
export function updateExpandedTurnRows(
  rows: ReadonlySet<string>,
  key: string,
  expanded: boolean,
): ReadonlySet<string> {
  if (expanded === rows.has(key)) return rows
  const next = new Set(rows)
  if (expanded) {
    next.add(key)
    return next
  }
  next.delete(key)
  return next
}

/**
 * 轮次保持挂载集合：切换会话时清空，避免旧会话的轮次记录长期驻留。
 */
export function createExpandedTurnRows(sessionID: () => string | undefined) {
  const [rows, setRows] = createSignal<ReadonlySet<string>>(new Set())
  const setTurnExpanded = (key: string, expanded: boolean) => {
    setRows((prev) => updateExpandedTurnRows(prev, key, expanded))
  }
  createEffect(on(sessionID, () => setRows(new Set<string>())))
  return { rows, setTurnExpanded }
}
