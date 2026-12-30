// 记忆知识图谱的数据模型与三维布局:把记忆按类型聚合为类目节点,围绕项目根节点排布,
// 并为同源对话(共享来源会话)的记忆补充跨类目关联。每个节点带三维坐标(x/y/z),画布按
// yaw/pitch 旋转后透视投影(参照 Octo-Memory-Atlas 的 3D 空间)。布局是确定性的(仅依赖输入)。
import { displayTitle, type MemoryRow } from "./memory-dialog-store"

// 画布的逻辑尺寸(viewBox),实际显示按容器等比缩放
export const MEMORY_GRAPH_WIDTH = 1140
export const MEMORY_GRAPH_HEIGHT = 650
// 每个类目最多展示的记忆数:超出时只展示最新的若干条,避免画布过于拥挤
export const MEMORY_GRAPH_PER_CATEGORY = 4
// 跨类目关联边上限,避免大量同源记忆把画布画满
const MEMORY_GRAPH_RELATION_LIMIT = 4

export type MemoryGraphCategory = "user" | "feedback" | "project" | "reference"
export const MEMORY_GRAPH_CATEGORIES: readonly MemoryGraphCategory[] = ["user", "feedback", "project", "reference"]

export type MemoryGraphNode = {
  id: string
  kind: "root" | "category" | "memory"
  label: string
  // 三维坐标(z 为朝向相机的深度),单位与 Octo-Memory-Atlas 的 3D 空间一致
  x: number
  y: number
  z: number
  radius: number
  category?: MemoryGraphCategory
  // 类目下的记忆总数(展示数可能被上限截断)
  count?: number
  row?: MemoryRow
}

export type MemoryGraphEdge = {
  id: string
  from: string
  to: string
  kind: "category" | "memory" | "relation"
  relation?: "session"
}

export type MemoryGraphData = {
  nodes: MemoryGraphNode[]
  edges: MemoryGraphEdge[]
  total: number
  shown: number
}

const ROOT_RADIUS = 75
const CATEGORY_RADIUS = 29
const MEMORY_RADIUS = 15

const categoryOf = (type: string): MemoryGraphCategory =>
  MEMORY_GRAPH_CATEGORIES.find((candidate) => candidate === type) ?? "project"

// 记忆星点:围绕类目所在的方位角扇形展开,落在半径约 380 的球面上,深度随角度起伏
const placeMemories = (category: MemoryGraphNode, rows: MemoryRow[], base: number, groups: number) => {
  const count = rows.length
  const spread = Math.min(0.49, 4.8 / (groups * Math.max(count, 1))) * (groups === 1 ? 2.4 : 1)
  return rows.map((row, index) => {
    const angle = base + (index - (count - 1) / 2) * spread
    return {
      id: `memory:${row.scope}:${row.topic}`,
      kind: "memory" as const,
      label: displayTitle(row),
      x: Math.cos(angle) * 348,
      y: Math.sin(angle) * 246,
      z: Math.sin(3 * angle + 0.5) * 154,
      radius: MEMORY_RADIUS,
      category: category.category,
      row,
    }
  })
}

export function buildMemoryGraph(
  items: MemoryRow[],
  options: { rootLabel?: string; perCategory?: number } = {},
): MemoryGraphData {
  const ordered = [...items].sort((a, b) => b.time_updated - a.time_updated)
  const perCategory = options.perCategory ?? MEMORY_GRAPH_PER_CATEGORY
  const categories = MEMORY_GRAPH_CATEGORIES.map((type) => {
    const rows = ordered.filter((row) => categoryOf(row.type) === type)
    return { type, rows, total: rows.length }
  }).filter((group) => group.total > 0)

  if (categories.length === 0) return { nodes: [], edges: [], total: items.length, shown: 0 }

  const nodes: MemoryGraphNode[] = [
    {
      id: "root",
      kind: "root",
      label: options.rootLabel ?? "",
      x: 0,
      y: 0,
      z: 0,
      radius: ROOT_RADIUS,
    },
  ]
  const edges: MemoryGraphEdge[] = []
  const leaves: MemoryGraphNode[] = []

  // 三维布局(参照 Octo-Memory-Atlas 的 syncSpace):类目星球均匀分布在赤道环上并带深度起伏;
  // 只有一个类目时把它放到相机的正前方
  categories.forEach((group, index) => {
    const angle = categories.length === 1 ? Math.PI : (2 * Math.PI * index) / categories.length - 2.59
    const category: MemoryGraphNode = {
      id: `category:${group.type}`,
      kind: "category",
      label: group.type,
      x: Math.cos(angle) * 206,
      y: Math.sin(angle) * 149,
      z: 100 * Math.sin(angle * 2 + 0.7),
      radius: CATEGORY_RADIUS,
      category: group.type,
      count: group.total,
    }
    nodes.push(category)
    edges.push({ id: `edge:root:${category.id}`, from: "root", to: category.id, kind: "category" })
    const memoryNodes = placeMemories(category, group.rows.slice(0, perCategory), angle, categories.length)
    memoryNodes.forEach((node) => {
      edges.push({ id: `edge:${category.id}:${node.id}`, from: category.id, to: node.id, kind: "memory" })
    })
    leaves.push(...memoryNodes)
  })

  // 同源对话关联:同一来源会话下、分属不同类目的记忆用虚线连起来
  const bySession = new Map<string, MemoryGraphNode[]>()
  for (const node of leaves) {
    const sessionID = node.row?.source_session_id
    if (!sessionID) continue
    const group = bySession.get(sessionID)
    if (group) group.push(node)
    else bySession.set(sessionID, [node])
  }
  const categoryOrder = new Map(
    MEMORY_GRAPH_CATEGORIES.map((type, index) => [type, index] as const),
  )
  let relations = 0
  for (const group of bySession.values()) {
    if (group.length < 2 || relations >= MEMORY_GRAPH_RELATION_LIMIT) continue
    const sorted = [...group].sort(
      (a, b) => (categoryOrder.get(a.category ?? "project") ?? 0) - (categoryOrder.get(b.category ?? "project") ?? 0),
    )
    for (let i = 0; i < sorted.length && relations < MEMORY_GRAPH_RELATION_LIMIT; i++) {
      for (let j = i + 1; j < sorted.length && relations < MEMORY_GRAPH_RELATION_LIMIT; j++) {
        const from = sorted[i]
        const to = sorted[j]
        if (from.category === to.category) continue
        edges.push({
          id: `relation:${from.id}:${to.id}`,
          from: from.id,
          to: to.id,
          kind: "relation",
          relation: "session",
        })
        relations++
      }
    }
  }

  nodes.push(...leaves)

  return { nodes, edges, total: items.length, shown: leaves.length }
}
