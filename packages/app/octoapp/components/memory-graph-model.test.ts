import { describe, expect, test } from "bun:test"
import {
  MEMORY_GRAPH_HEIGHT,
  MEMORY_GRAPH_PER_CATEGORY,
  MEMORY_GRAPH_WIDTH,
  buildMemoryGraph,
  type MemoryGraphNode,
} from "./memory-graph-model"
import type { MemoryRow } from "./memory-dialog-store"

const row = (topic: string, overrides: Partial<MemoryRow> = {}): MemoryRow => ({
  topic,
  scope: "project",
  type: "project",
  content: `content of ${topic}`,
  summary: `summary of ${topic}`,
  time_updated: 1,
  ...overrides,
})

const memoryNodes = (nodes: MemoryGraphNode[]) => nodes.filter((node) => node.kind === "memory")

describe("memory graph model", () => {
  test("没有记忆时返回空图", () => {
    expect(buildMemoryGraph([], { rootLabel: "项目" })).toEqual({ nodes: [], edges: [], total: 0, shown: 0 })
  })

  test("按类型聚合类目,每个类目只展示最新的若干条记忆", () => {
    const items = Array.from({ length: 6 }, (_, index) =>
      row(`user-${index}`, { type: "user", time_updated: index }),
    )
    const graph = buildMemoryGraph(items, { rootLabel: "项目" })
    expect(graph.total).toBe(6)
    expect(graph.shown).toBe(MEMORY_GRAPH_PER_CATEGORY)
    expect(memoryNodes(graph.nodes).map((node) => node.label)).toEqual([
      "summary of user-5",
      "summary of user-4",
      "summary of user-3",
      "summary of user-2",
    ])
    const category = graph.nodes.find((node) => node.kind === "category")
    expect(category?.count).toBe(6)
    expect(graph.nodes.find((node) => node.kind === "root")?.label).toBe("项目")
  })

  test("未知类型归入项目决策类目,并保持与界面一致的展示名称", () => {
    const graph = buildMemoryGraph([row("x", { type: "unknown", title: "标题" })], { rootLabel: "项目" })
    const category = graph.nodes.find((node) => node.kind === "category")
    expect(category?.category).toBe("project")
    expect(memoryNodes(graph.nodes)[0]?.label).toBe("标题")
  })

  test("所有节点都在画布边界内,边都指向存在的节点", () => {
    const items = [
      ...Array.from({ length: 4 }, (_, index) => row(`u${index}`, { type: "user", time_updated: 10 + index })),
      ...Array.from({ length: 3 }, (_, index) => row(`f${index}`, { type: "feedback", time_updated: 20 + index })),
      ...Array.from({ length: 4 }, (_, index) => row(`p${index}`, { type: "project", time_updated: 30 + index })),
      ...Array.from({ length: 2 }, (_, index) => row(`r${index}`, { type: "reference", time_updated: 40 + index })),
    ]
    const graph = buildMemoryGraph(items, { rootLabel: "项目" })
    const ids = new Set(graph.nodes.map((node) => node.id))
    expect(ids.size).toBe(graph.nodes.length)
    for (const node of graph.nodes) {
      expect(node.x - node.radius).toBeGreaterThanOrEqual(0)
      expect(node.x + node.radius).toBeLessThanOrEqual(MEMORY_GRAPH_WIDTH)
      expect(node.y - node.radius).toBeGreaterThanOrEqual(0)
      expect(node.y + node.radius).toBeLessThanOrEqual(MEMORY_GRAPH_HEIGHT)
    }
    for (const edge of graph.edges) {
      expect(ids.has(edge.from)).toBe(true)
      expect(ids.has(edge.to)).toBe(true)
    }
  })

  test("任意类目组合、任意记忆条数下节点都不重叠且不越界", () => {
    const types = ["user", "feedback", "project", "reference"] as const
    for (let mask = 1; mask < 16; mask++) {
      for (const count of [1, 2, 3, 4]) {
        const items = types
          .filter((_, index) => mask & (1 << index))
          .flatMap((type) =>
            Array.from({ length: count }, (_, index) =>
              row(`${type}-${index}`, { type, time_updated: index }),
            ),
          )
        const graph = buildMemoryGraph(items, { rootLabel: "项目" })
        for (const node of graph.nodes) {
          expect(node.x - node.radius).toBeGreaterThanOrEqual(0)
          expect(node.x + node.radius).toBeLessThanOrEqual(MEMORY_GRAPH_WIDTH)
          expect(node.y - node.radius).toBeGreaterThanOrEqual(0)
          expect(node.y + node.radius).toBeLessThanOrEqual(MEMORY_GRAPH_HEIGHT)
        }
        for (let i = 0; i < graph.nodes.length; i++) {
          for (let j = i + 1; j < graph.nodes.length; j++) {
            const a = graph.nodes[i]
            const b = graph.nodes[j]
            expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(a.radius + b.radius)
          }
        }
      }
    }
  })

  test("同源对话且分属不同类目的记忆之间生成关联边", () => {
    const items = [
      row("a", { type: "user", source_session_id: "ses_1", time_updated: 2 }),
      row("b", { type: "feedback", source_session_id: "ses_1", time_updated: 1 }),
    ]
    const graph = buildMemoryGraph(items, { rootLabel: "项目" })
    const relations = graph.edges.filter((edge) => edge.kind === "relation")
    expect(relations).toHaveLength(1)
    expect(relations[0]).toMatchObject({ relation: "session" })

    const sameCategory = buildMemoryGraph(
      [
        row("a", { type: "user", source_session_id: "ses_1" }),
        row("b", { type: "user", source_session_id: "ses_1" }),
      ],
      { rootLabel: "项目" },
    )
    expect(sameCategory.edges.some((edge) => edge.kind === "relation")).toBe(false)
  })
})
