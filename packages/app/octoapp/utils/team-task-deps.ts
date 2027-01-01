/**
 * C10: the board must never accept a dependency set that closes a cycle. The
 * server owns the authoritative check; this one keeps the user from sending a
 * request that is certain to be refused, and states why.
 */
export type DependencyTask = { id: string; blockedBy: readonly string[] }

/**
 * True when `taskId` would end up transitively blocked by itself once its
 * dependencies become `blockedBy`. A self-dependency counts as a cycle.
 */
export function dependencyCycle(
  tasks: readonly DependencyTask[],
  taskId: string,
  blockedBy: readonly string[],
): boolean {
  if (blockedBy.includes(taskId)) return true
  const edges = new Map<string, readonly string[]>()
  for (const task of tasks) edges.set(task.id, task.id === taskId ? blockedBy : task.blockedBy)
  const seen = new Set<string>()
  const stack = [...blockedBy]
  while (stack.length > 0) {
    const current = stack.pop()!
    if (current === taskId) return true
    if (seen.has(current)) continue
    seen.add(current)
    for (const next of edges.get(current) ?? []) stack.push(next)
  }
  return false
}

/** Parse the operator's comma/space separated task ids, without duplicates. */
export function parseDependencyInput(value: string): string[] {
  return [...new Set(value.split(/[\s,，]+/).map((item) => item.trim()).filter((item) => item.length > 0))]
}
