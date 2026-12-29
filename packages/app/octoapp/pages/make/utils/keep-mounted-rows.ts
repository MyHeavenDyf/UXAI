/**
 * 虚拟列表 keepMounted 入参：把已展开的轮次 key 映射成当前行数组的下标。
 * 行数组里可能混有 fork 分割线，必须按真实下标计算。
 */
export function keepMountedRowIndices(
  rows: readonly { key: string }[],
  expandedKeys: ReadonlySet<string>,
): number[] | undefined {
  if (expandedKeys.size === 0) return undefined
  const indices: number[] = []
  for (let index = 0; index < rows.length; index++) {
    if (expandedKeys.has(rows[index].key)) indices.push(index)
  }
  return indices.length > 0 ? indices : undefined
}
