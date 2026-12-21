import { describe, expect, test } from "bun:test"
import type { Message } from "@opencode-ai/sdk/v2/client"
import { hasChildRestoreMarker, loadChildRestoreMarkerHistory } from "./child-restore-markers"
import { isPlanConfirmed, scanDesignPlanFromMessages } from "./design-plan-scanner"
import { inferPatternRestorePhase, scanModuleListFromMessages } from "./pattern-sub-scanner"

type PagedSession = {
  messages: Message[]
  parts: Record<string, { type: string; text: string }[]>
}

function message(id: string, role: "user" | "assistant", created: number): Message {
  return { id, role, time: { created } } as unknown as Message
}

function pagedSession(entries: Array<{ id: string; role: "user" | "assistant"; text: string; created: number }>): PagedSession {
  return {
    messages: entries.map((entry) => message(entry.id, entry.role, entry.created)),
    parts: Object.fromEntries(entries.map((entry) => [entry.id, [{ type: "text", text: entry.text }]])),
  }
}

function makePager(initialSize: number, session: PagedSession) {
  let loaded = session.messages.slice(-initialSize)
  let loads = 0
  const loadedIDs = () => loaded.map((item) => item.id)
  const read = () => ({
    messages: loaded,
    parts: Object.fromEntries(loaded.map((item) => [item.id, session.parts[item.id] ?? []])),
  })
  return {
    read,
    loadedIDs,
    get loads() {
      return loads
    },
    hasMore: () => loaded.length < session.messages.length,
    loadMore: async () => {
      loads++
      const index = session.messages.length - loaded.length
      loaded = [...session.messages.slice(Math.max(0, index - initialSize), index), ...loaded]
    },
  }
}

describe("child restore markers under pagination", () => {
  test("Plan 标记位于更早分页时按页补齐，只加载到最近一次设计规划并恢复确认状态", async () => {
    const session = pagedSession([
      { id: "m0", role: "user", text: "需求", created: 1 },
      { id: "m1", role: "assistant", text: "思考", created: 2 },
      {
        id: "m2",
        role: "assistant",
        text: '<artifact identifier="plan-1" type="text/design-plan" title="方案">方案内容</artifact>',
        created: 3,
      },
      { id: "m3", role: "user", text: "[confirm-plan plan-1]", created: 4 },
      { id: "m4", role: "assistant", text: "开始生成", created: 5 },
      { id: "m5", role: "assistant", text: "仍在生成", created: 6 },
    ])
    const pager = makePager(2, session)
    const current = pager.read()
    expect(hasChildRestoreMarker({ kind: "plan", sessionID: "plan-child", messages: current.messages, parts: current.parts })).toBe(false)

    const result = await loadChildRestoreMarkerHistory({
      kind: "plan",
      sessionID: "plan-child",
      pageSize: 2,
      maxPages: 10,
      isCurrent: () => true,
      hasMore: pager.hasMore,
      read: pager.read,
      loadMore: pager.loadMore,
    })

    expect(result).toEqual({ stop: "found", pagesLoaded: 1 })
    const restored = pager.read()
    const card = scanDesignPlanFromMessages(restored.messages, restored.parts, "plan-child")
    expect(card?.artifactIdentifier).toBe("plan-1")
    expect(isPlanConfirmed(restored.messages, restored.parts, card?.artifactIdentifier)).toBe(true)
    // 不需要继续加载最早一页
    expect(pager.loads).toBe(1)
  })

  test("Pattern 的 match/模块匹配标记位于更早分页时，恢复阶段不会误判为初始 match", async () => {
    const session = pagedSession([
      { id: "m0", role: "assistant", text: "<module-list>{\"modules\":[]}</module-list>", created: 1 },
      { id: "m1", role: "user", text: "开始", created: 2 },
      { id: "m2", role: "assistant", text: '<pattern-match>{"results":[{"id":"p1","name":"列表","score":1}]}</pattern-match>', created: 3 },
      { id: "m3", role: "user", text: "[模块匹配]\n\nPattern: 列表", created: 4 },
      { id: "m4", role: "assistant", text: "处理中", created: 5 },
      { id: "m5", role: "assistant", text: "继续处理", created: 6 },
    ])
    const pager = makePager(2, session)
    const result = await loadChildRestoreMarkerHistory({
      kind: "pattern",
      sessionID: "pattern-child",
      pageSize: 2,
      maxPages: 10,
      isCurrent: () => true,
      hasMore: pager.hasMore,
      read: pager.read,
      loadMore: pager.loadMore,
    })

    expect(result).toEqual({ stop: "found", pagesLoaded: 1 })
    const restored = pager.read()
    expect(restored.messages.some((item) => item.role === "user")).toBe(true)
    expect(hasChildRestoreMarker({ kind: "pattern", sessionID: "pattern-child", ...restored })).toBe(true)
    // 该页已经能判断进入模块匹配阶段；更早的分页不需要继续加载
    expect(scanModuleListFromMessages(restored.messages, restored.parts)).toBeNull()
    expect(inferPatternRestorePhase(restored.messages, restored.parts)).toBe("module")
    expect(pager.loads).toBe(1)
  })


  test("Pattern 历史中存在旧 module-list 时，最新 pattern-match 决定恢复为 match", () => {
    const session = pagedSession([
      { id: "m0", role: "assistant", text: "<module-list>{\"modules\":[]}</module-list>", created: 1 },
      { id: "m1", role: "user", text: "新需求", created: 2 },
      { id: "m2", role: "assistant", text: '<pattern-match>{"results":[{"id":"p1","name":"列表","score":1}]}</pattern-match>', created: 3 },
    ])
    const loaded = { messages: session.messages, parts: session.parts }
    expect(inferPatternRestorePhase(loaded.messages, loaded.parts)).toBe("match")
  })

  test("达到页上限即停止，不做全量历史初始化加载", async () => {
    const session = pagedSession(
      Array.from({ length: 20 }, (_, index) => ({
        id: `m${index}`,
        role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
        text: `历史消息 ${index}`,
        created: index,
      })),
    )
    const pager = makePager(2, session)
    const result = await loadChildRestoreMarkerHistory({
      kind: "pattern",
      sessionID: "pattern-child",
      pageSize: 2,
      maxPages: 2,
      isCurrent: () => true,
      hasMore: pager.hasMore,
      read: pager.read,
      loadMore: pager.loadMore,
    })

    expect(result).toEqual({ stop: "limit", pagesLoaded: 2 })
    expect(pager.loadedIDs()).toHaveLength(6)
    expect(pager.hasMore()).toBe(true)
  })

  test("视图切换后取消继续加载", async () => {
    const session = pagedSession([
      { id: "m0", role: "user", text: "旧", created: 1 },
      { id: "m1", role: "assistant", text: "旧回复", created: 2 },
      { id: "m2", role: "user", text: "新", created: 3 },
      { id: "m3", role: "assistant", text: "新回复", created: 4 },
    ])
    const pager = makePager(2, session)
    let current = true
    const result = await loadChildRestoreMarkerHistory({
      kind: "plan",
      sessionID: "plan-child",
      pageSize: 2,
      maxPages: 10,
      isCurrent: () => current,
      hasMore: pager.hasMore,
      read: pager.read,
      loadMore: async () => {
        current = false
        await pager.loadMore()
      },
    })

    expect(result).toEqual({ stop: "cancelled", pagesLoaded: 1 })
    expect(pager.loads).toBe(1)
  })
})
