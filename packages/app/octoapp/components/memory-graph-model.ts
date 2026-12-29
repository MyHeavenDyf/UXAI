// 记忆知识图谱的数据模型与布局:把记忆按类型聚合为类目节点,围绕项目根节点排布,
// 并为同源对话(共享来源会话)的记忆补充跨类目关联。布局是确定性的(仅依赖输入),
// 便于在弹窗内以固定坐标画布渲染,也便于单测校验边界。
import { displayTitle, type MemoryRow } from "./memory-dialog-store"

export const MEMORY_GRAPH_WIDTH = 1120
export const MEMORY_GRAPH_HEIGHT = 520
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
  x: number
  y: number
  radius: number
  category?: MemoryGraphCategory
  // 类目下的记忆总数(展示数可能被上限截断)
  count?: number
  row?: MemoryRow
  // 记忆节点在配色盘中的下标
  colorIndex?: number
}

export type MemoryGraphEdge = {
  id: string
  from: string
  to: string
  kind: "category" | "memory" | "relation"
  relation?: "session"
  // 二次贝塞尔控制点沿弦法线方向的偏移(px),带符号
  curve: number
}

export type MemoryGraphData = {
  nodes: MemoryGraphNode[]
  edges: MemoryGraphEdge[]
  total: number
  shown: number
}

const ROOT_RADIUS = 88
const CATEGORY_RADIUS = 58
const MEMORY_RADIUS = 31
const BOUND_MARGIN = 18
const CENTER = { x: MEMORY_GRAPH_WIDTH / 2, y: MEMORY_GRAPH_HEIGHT / 2 }

const categoryOf = (type: string): MemoryGraphCategory =>
  MEMORY_GRAPH_CATEGORIES.find((candidate) => candidate === type) ?? "project"

const categoryPoints = (count: number) => {
  const cx = CENTER.x
  const cy = CENTER.y
  if (count <= 0) return []
  if (count === 1) return [{ x: cx + 245, y: cy }]
  if (count === 2)
    return [
      { x: cx - 260, y: cy },
      { x: cx + 260, y: cy },
    ]
  if (count === 3)
    return [
      { x: cx - 260, y: cy - 105 },
      { x: cx + 260, y: cy - 105 },
      { x: cx - 260, y: cy + 105 },
    ]
  return [
    { x: cx - 260, y: cy - 105 },
    { x: cx + 260, y: cy - 105 },
    { x: cx - 260, y: cy + 105 },
    { x: cx + 260, y: cy + 105 },
  ]
}

const clampToCanvas = (node: MemoryGraphNode) => {
  const min = BOUND_MARGIN + node.radius
  const maxX = MEMORY_GRAPH_WIDTH - min
  const maxY = MEMORY_GRAPH_HEIGHT - min
  node.x = Math.min(Math.max(node.x, min), maxX)
  node.y = Math.min(Math.max(node.y, min), maxY)
}

// 叶子节点初始位置:沿类目背离画布中心的方向扇形展开,越靠外侧半径越大
const placeMemories = (category: MemoryGraphNode, rows: MemoryRow[]) => {
  const outward = Math.atan2(category.y - CENTER.y, category.x - CENTER.x)
  const count = rows.length
  const spread = count === 2 ? 36 : count === 3 ? 56 : count === 4 ? 70 : 0
  const near = count === 1 ? 128 : count === 2 ? 122 : 112
  const extra = count === 1 ? 0 : count === 2 ? 10 : count === 3 ? 30 : 38
  return rows.map((row, index) => {
    const offset = count === 1 ? 0 : -spread + (2 * spread * index) / (count - 1)
    const angle = outward + (offset * Math.PI) / 180
    const distance = near + extra * (spread === 0 ? 0 : Math.abs(offset) / spread)
    return {
      id: `memory:${row.scope}:${row.topic}`,
      kind: "memory" as const,
      label: displayTitle(row),
      x: category.x + Math.cos(angle) * distance,
      y: category.y + Math.sin(angle) * distance,
      radius: MEMORY_RADIUS,
      category: category.category,
      row,
    }
  })
}

// 简单碰撞松弛:叶子之间、叶子与根/类目之间保持间距,并把节点收回画布边界内
const relaxPositions = (leaves: MemoryGraphNode[], obstacles: MemoryGraphNode[]) => {
  const pushApart = (a: MemoryGraphNode, b: MemoryGraphNode, gap: number) => {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const distance = Math.hypot(dx, dy)
    const min = a.radius + b.radius + gap
    if (distance >= min) return false
    const unitX = distance > 0.001 ? dx / distance : Math.cos(a.x + a.y)
    const unitY = distance > 0.001 ? dy / distance : Math.sin(a.x + a.y)
    const overlap = (min - distance) / 2
    a.x -= unitX * overlap
    a.y -= unitY * overlap
    b.x += unitX * overlap
    b.y += unitY * overlap
    return true
  }
  for (let iteration = 0; iteration < 120; iteration++) {
    let moved = false
    for (const leaf of leaves) {
      for (const obstacle of obstacles) {
        const dx = leaf.x - obstacle.x
        const dy = leaf.y - obstacle.y
        const distance = Math.hypot(dx, dy)
        const min = leaf.radius + obstacle.radius + 8
        if (distance >= min) continue
        const unitX = distance > 0.001 ? dx / distance : Math.cos(leaf.x + leaf.y)
        const unitY = distance > 0.001 ? dy / distance : Math.sin(leaf.x + leaf.y)
        leaf.x = obstacle.x + unitX * min
        leaf.y = obstacle.y + unitY * min
        moved = true
      }
      clampToCanvas(leaf)
    }
    for (let i = 0; i < leaves.length; i++) {
      for (let j = i + 1; j < leaves.length; j++) {
        if (pushApart(leaves[i], leaves[j], 6)) moved = true
      }
    }
    for (const leaf of leaves) clampToCanvas(leaf)
    if (!moved) break
  }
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
      x: CENTER.x,
      y: CENTER.y,
      radius: ROOT_RADIUS,
    },
  ]
  const edges: MemoryGraphEdge[] = []
  const points = categoryPoints(categories.length)
  const leaves: MemoryGraphNode[] = []

  categories.forEach((group, index) => {
    const point = points[index] ?? CENTER
    const category: MemoryGraphNode = {
      id: `category:${group.type}`,
      kind: "category",
      label: group.type,
      x: point.x,
      y: point.y,
      radius: CATEGORY_RADIUS,
      category: group.type,
      count: group.total,
    }
    nodes.push(category)
    edges.push({
      id: `edge:root:${category.id}`,
      from: "root",
      to: category.id,
      kind: "category",
      curve: index % 2 === 0 ? 16 : -16,
    })
    const shownRows = group.rows.slice(0, perCategory)
    const memoryNodes = placeMemories(category, shownRows)
    memoryNodes.forEach((node, leafIndex) => {
      edges.push({
        id: `edge:${category.id}:${node.id}`,
        from: category.id,
        to: node.id,
        kind: "memory",
        curve: leafIndex % 2 === 0 ? 10 : -10,
      })
    })
    leaves.push(...memoryNodes)
  })

  relaxPositions(leaves, nodes)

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
          curve: relations % 2 === 0 ? 55 : -55,
        })
        relations++
      }
    }
  }

  leaves.forEach((node, index) => {
    node.colorIndex = index
  })
  nodes.push(...leaves)

  return { nodes, edges, total: items.length, shown: leaves.length }
}
