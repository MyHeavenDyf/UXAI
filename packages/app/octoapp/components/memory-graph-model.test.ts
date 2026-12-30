import { describe, expect, test } from "bun:test"
import {
  MEMORY_GRAPH_CATEGORIES,
  MEMORY_GRAPH_PER_CATEGORY,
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

  test("根节点在原点,每个类目一颗星球并连到根节点", () => {
    const items = ["user", "feedback", "project"].map((type, index) =>
      row(`${type}-${index}`, { type, time_updated: index }),
    )
    const graph = buildMemoryGraph(items, { rootLabel: "项目" })
    const root = graph.nodes.find((node) => node.kind === "root")
    expect(root).toMatchObject({ x: 0, y: 0, z: 0, label: "项目" })
    const categories = graph.nodes.filter((node) => node.kind === "category")
    expect(categories.map((node) => node.category)).toEqual(["user", "feedback", "project"])
    for (const category of categories) {
      expect(graph.edges).toContainEqual({ id: `edge:root:${category.id}`, from: "root", to: category.id, kind: "category" })
    }
  })

  test("类目星球分布在赤道环上,各自的三维坐标互不相同", () => {
    const items = MEMORY_GRAPH_CATEGORIES.map((type, index) =>
      row(`${type}-0`, { type, time_updated: index }),
    )
    const categories = buildMemoryGraph(items).nodes.filter((node) => node.kind === "category")
    const keys = new Set(categories.map((node) => `${node.x.toFixed(2)},${node.y.toFixed(2)},${node.z.toFixed(2)}`))
    expect(keys.size).toBe(categories.length)
    for (const node of categories) expect(Math.hypot(node.x, node.y)).toBeGreaterThan(0)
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
    expect(graph.nodes.find((node) => node.kind === "category")?.count).toBe(6)
  })

  test("未知类型归入项目决策类目,并保持与界面一致的展示名称", () => {
    const graph = buildMemoryGraph([row("x", { type: "unknown", title: "标题" })], { rootLabel: "项目" })
    expect(graph.nodes.find((node) => node.kind === "category")?.category).toBe("project")
    expect(memoryNodes(graph.nodes)[0]?.label).toBe("标题")
  })

  test("所有边都指向存在的节点,记忆星点都带有三维坐标", () => {
    const items = [
      ...Array.from({ length: 4 }, (_, index) => row(`u${index}`, { type: "user", time_updated: 10 + index })),
      ...Array.from({ length: 3 }, (_, index) => row(`f${index}`, { type: "feedback", time_updated: 20 + index })),
      ...Array.from({ length: 4 }, (_, index) => row(`p${index}`, { type: "project", time_updated: 30 + index })),
      ...Array.from({ length: 2 }, (_, index) => row(`r${index}`, { type: "reference", time_updated: 40 + index })),
    ]
    const graph = buildMemoryGraph(items, { rootLabel: "项目" })
    const ids = new Set(graph.nodes.map((node) => node.id))
    expect(ids.size).toBe(graph.nodes.length)
    for (const edge of graph.edges) {
      expect(ids.has(edge.from)).toBe(true)
      expect(ids.has(edge.to)).toBe(true)
    }
    for (const node of graph.nodes) {
      expect(Number.isFinite(node.x) && Number.isFinite(node.y) && Number.isFinite(node.z)).toBe(true)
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
