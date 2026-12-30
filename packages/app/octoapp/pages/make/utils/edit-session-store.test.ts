import { describe, expect, test } from "bun:test"

import { createEditSession, type EditOp } from "./edit-session-store"

function makeSession() {
  const persisted: Array<{ tabId: string; content: string }> = []
  const versions: Array<{ tabId: string; src: string; label: string; items: string[]; name?: string }> = []
  const session = createEditSession({
    persist: async (tabId, content) => {
      persisted.push({ tabId, content })
    },
    recordVersion: async (tabId, meta) => {
      versions.push({ tabId, ...meta })
      return true
    },
  })
  return { session, persisted, versions }
}

describe("recordOp / undo / redo", () => {
  test("recordOp 入栈、redoStack 清空、dirty 递增", () => {
    const { session } = makeSession()
    session.recordOp("t1", { label: "a", before: "v0", after: "v1" })
    session.recordOp("t1", { label: "b", before: "v1", after: "v2" })
    session.recordOp("t1", { label: "c", before: "v2", after: "v3" })
    expect(session.dirtyCount("t1")).toBe(3)
    expect(session.canUndo("t1")).toBe(true)
    expect(session.canRedo("t1")).toBe(false)
    expect(session.recentLabels("t1")).toEqual(["a", "b", "c"])
  })

  test("undo 写回 before 内容；redo 写回 after", async () => {
    const { session, persisted } = makeSession()
    session.recordOp("t1", { label: "改色", before: "html-1", after: "html-2" })
    const undone = await session.undo("t1")
    expect(undone?.label).toBe("改色")
    expect(persisted).toEqual([{ tabId: "t1", content: "html-1" }])
    expect(session.canRedo("t1")).toBe(true)
    const redone = await session.redo("t1")
    expect(redone?.label).toBe("改色")
    expect(persisted).toEqual([
      { tabId: "t1", content: "html-1" },
      { tabId: "t1", content: "html-2" },
    ])
    expect(session.dirtyCount("t1")).toBe(1)
  })

  test("新 recordOp 清空 redoStack", async () => {
    const { session } = makeSession()
    session.recordOp("t1", { label: "a", before: "v0", after: "v1" })
    await session.undo("t1")
    expect(session.canRedo("t1")).toBe(true)
    session.recordOp("t1", { label: "b", before: "v1", after: "v1b" })
    expect(session.canRedo("t1")).toBe(false)
  })

  test("空栈 undo/redo 返回 null 且不写回", async () => {
    const { session, persisted } = makeSession()
    expect(await session.undo("t1")).toBeNull()
    expect(await session.redo("t1")).toBeNull()
    expect(persisted).toEqual([])
  })

  test("栈上限 50：超限丢弃最旧", () => {
    const { session } = makeSession()
    for (let i = 0; i < 60; i++) session.recordOp("t1", { label: `op${i}`, before: `v${i}`, after: `v${i + 1}` })
    let count = 0
    while (session.canUndo("t1")) {
      void session.undo("t1")
      count++
      if (count > 100) break
    }
    // 60 次入栈 → 栈上限 50
    expect(count).toBe(50)
  })

  test("undo 使 dirty 递减到 0 后停计时", async () => {
    const { session } = makeSession()
    session.recordOp("t1", { label: "a", before: "v0", after: "v1" })
    await session.undo("t1")
    expect(session.dirtyCount("t1")).toBe(0)
  })
})

describe("flushToVersion", () => {
  test("dirty=0 时不产生版本（manual 命名场景由调用方走 controller 命名路径）", async () => {
    const { session, versions } = makeSession()
    expect(await session.flushToVersion("t1", "manual")).toBe(false)
    expect(versions).toEqual([])
  })

  test("pre flush 产生「手动修改 N 处」版本并清零 dirty", async () => {
    const { session, versions } = makeSession()
    session.recordOp("t1", { label: "改色", before: "a", after: "b" })
    session.recordOp("t1", { label: "改字", before: "b", after: "c" })
    const created = await session.flushToVersion("t1", "pre")
    expect(created).toBe(true)
    expect(versions).toHaveLength(1)
    expect(versions[0].src).toBe("pre")
    expect(versions[0].label).toBe("手动修改 2 处")
    expect(versions[0].items).toEqual(["改色", "改字"])
    expect(session.dirtyCount("t1")).toBe(0)
  })

  test("manual flush 可带名称；items 传最近摘要", async () => {
    const { session, versions } = makeSession()
    session.recordOp("t1", { label: "x", before: "a", after: "b" })
    await session.flushToVersion("t1", "manual", { name: "评审版" })
    expect(versions[0].src).toBe("manual")
    expect(versions[0].name).toBe("评审版")
    expect(versions[0].label).toBe("评审版")
  })

  test("flush 后再操作重新累计", async () => {
    const { session, versions } = makeSession()
    session.recordOp("t1", { label: "a", before: "v0", after: "v1" })
    await session.flushToVersion("t1", "pre")
    session.recordOp("t1", { label: "b", before: "v1", after: "v2" })
    expect(session.dirtyCount("t1")).toBe(1)
    expect(versions).toHaveLength(1)
  })
})

describe("markModelTurn", () => {
  test("模型轮入 undo 栈但不增加 dirty", () => {
    const { session } = makeSession()
    session.recordOp("t1", { label: "手改", before: "v0", after: "v1" })
    const turn = session.markModelTurn("t1", "ver-1", "Octo · 修改标题")
    expect(session.dirtyCount("t1")).toBe(1)
    expect(session.canUndo("t1")).toBe(true)
    expect(turn.label).toBe("Octo · 修改标题")
    expect(turn.modelVersionId).toBe("ver-1")
  })
})

describe("tab 隔离与清理", () => {
  test("tab 间栈互不影响", () => {
    const { session } = makeSession()
    session.recordOp("t1", { label: "a", before: "x", after: "y" })
    expect(session.canUndo("t2")).toBe(false)
    expect(session.dirtyCount("t2")).toBe(0)
  })

  test("disposeTab 不 flush 时直接丢弃", async () => {
    const { session, versions } = makeSession()
    session.recordOp("t1", { label: "a", before: "x", after: "y" })
    await session.disposeTab("t1")
    expect(versions).toEqual([])
    expect(session.canUndo("t1")).toBe(false)
  })

  test("disposeTab flushFirst 先存版本", async () => {
    const { session, versions } = makeSession()
    session.recordOp("t1", { label: "a", before: "x", after: "y" })
    await session.disposeTab("t1", { flushFirst: true })
    expect(versions).toHaveLength(1)
    expect(versions[0].src).toBe("pre")
  })
})
