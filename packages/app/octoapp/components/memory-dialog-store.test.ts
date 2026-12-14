import { describe, expect, test } from "bun:test"
import {
  createMemoryDialog,
  displayTitle,
  emptyForm,
  formOf,
  formatTime,
  matchesQuery,
  type MemoryForm,
  type MemoryRow,
} from "./memory-dialog-store"

const row = (topic: string, overrides?: Partial<MemoryRow>): MemoryRow => ({
  topic,
  scope: "project",
  type: "project",
  content: `content of ${topic}`,
  summary: `summary of ${topic}`,
  time_updated: 1,
  ...overrides,
})

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void }

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

function harness(initialDirectory = "A") {
  let directory = initialDirectory
  const loadCalls: Array<{ directory: string; deferred: Deferred<MemoryRow[]> }> = []
  const removeCalls: Array<{ directory: string; row: MemoryRow; deferred: Deferred<void> }> = []
  const saveCalls: Array<{
    directory: string
    form: MemoryForm
    current: MemoryRow | undefined
    deferred: Deferred<MemoryRow>
  }> = []
  const errors: string[] = []

  const dialog = createMemoryDialog({
    directory: () => directory,
    load: (dir) => {
      const next = deferred<MemoryRow[]>()
      loadCalls.push({ directory: dir, deferred: next })
      return next.promise
    },
    remove: (dir, target) => {
      const next = deferred<void>()
      removeCalls.push({ directory: dir, row: target, deferred: next })
      return next.promise
    },
    save: (dir, form, current) => {
      const next = deferred<MemoryRow>()
      saveCalls.push({ directory: dir, form, current, deferred: next })
      return next.promise
    },
    onError: (message) => errors.push(message),
  })

  return {
    dialog,
    loadCalls,
    removeCalls,
    saveCalls,
    errors,
    switchTo(next: string) {
      directory = next
    },
  }
}

describe("memory dialog helpers", () => {
  test("displayTitle: 名称优先,存量记忆回退到摘要,再回退到 topic", () => {
    expect(displayTitle(row("a", { title: "批量操作用底部操作条" }))).toBe("批量操作用底部操作条")
    expect(displayTitle(row("b"))).toBe("summary of b")
    expect(displayTitle(row("c", { summary: "" }))).toBe("c")
  })

  test("formOf: 由记忆行还原表单,未知类型回退到项目决策;emptyForm 默认全局", () => {
    expect(
      formOf(row("a", { title: "名称", type: "feedback", source: "产品资产库", source_session_id: "ses_1" })),
    ).toEqual({
      title: "名称",
      content: "content of a",
      source: "产品资产库",
      type: "feedback",
      scope: "project",
      sessionId: "ses_1",
    })
    expect(formOf(row("b", { type: "condition", scope: "personal" })).type).toBe("project")
    expect(emptyForm()).toEqual({
      title: "",
      content: "",
      source: "",
      type: "project",
      scope: "personal",
      sessionId: "",
    })
  })

  test("matchesQuery: 按名称、内容、来源会话标题过滤,空查询全部匹配", () => {
    const target = row("a", { title: "批量操作用底部操作条", source_session_title: "钱包管理" })
    expect(matchesQuery(target, "")).toBe(true)
    expect(matchesQuery(target, " 底部操作条 ")).toBe(true)
    expect(matchesQuery(target, "钱包")).toBe(true)
    expect(matchesQuery(target, "content of a".toUpperCase())).toBe(true)
    expect(matchesQuery(target, "运动健康")).toBe(false)
  })

  test("formatTime: 输出 YYYY-MM-DD HH:mm", () => {
    const time = new Date(2026, 11, 4, 15, 30).getTime()
    expect(formatTime(time)).toBe("2026-12-04 15:30")
    expect(formatTime(new Date(2026, 0, 5, 8, 3).getTime())).toBe("2026-01-05 08:03")
  })
})

describe("memory dialog store", () => {
  test("refresh: 拉取当前目录的记忆,目录切换后到达的旧响应被丢弃", async () => {
    const h = harness()
    void h.dialog.refresh()
    expect(h.dialog.store).toMatchObject({ directory: "A", loading: true })
    h.switchTo("B")
    void h.dialog.refresh()
    expect(h.loadCalls.map((call) => call.directory)).toEqual(["A", "B"])
    h.loadCalls[1].deferred.resolve([row("in_b")])
    await flush()
    h.loadCalls[0].deferred.resolve([row("stale_a")])
    await flush()
    expect(h.dialog.store.rows.map((item) => item.topic)).toEqual(["in_b"])
    expect(h.dialog.store.loading).toBe(false)
  })

  test("refresh: 失败时结束加载并上报", async () => {
    const h = harness()
    void h.dialog.refresh()
    h.loadCalls[0].deferred.reject(new Error("network"))
    await flush()
    expect(h.dialog.store.loading).toBe(false)
    expect(h.errors).toEqual(["network"])
  })

  test("remove: 乐观删除,失败时恢复该条并上报", async () => {
    const h = harness()
    h.dialog.store.directory = "A"
    const gone = row("gone", { time_updated: 2 })
    const kept = row("kept", { time_updated: 1 })
    h.dialog.store.rows = [gone, kept]
    const pending = h.dialog.remove(gone)
    expect(h.dialog.store.rows.map((item) => item.topic)).toEqual(["kept"])
    expect(h.dialog.store.busy).toBe(true)
    h.removeCalls[0].deferred.resolve()
    expect(await pending).toBe(true)
    expect(h.dialog.store.busy).toBe(false)

    const again = h.dialog.remove(kept)
    h.removeCalls[1].deferred.reject(new Error("boom"))
    expect(await again).toBe(false)
    expect(h.dialog.store.rows.map((item) => item.topic)).toEqual(["kept"])
    expect(h.errors).toEqual(["boom"])
  })

  test("remove: 有在途写操作或加载中时不发起请求", async () => {
    const h = harness()
    const target = row("a")
    h.dialog.store.directory = "A"
    h.dialog.store.rows = [target]
    h.dialog.store.loading = true
    expect(await h.dialog.remove(target)).toBe(false)
    h.dialog.store.loading = false
    h.dialog.store.busy = true
    expect(await h.dialog.remove(target)).toBe(false)
    expect(h.removeCalls).toEqual([])
  })

  test("save: 新增的记忆插入列表并按更新时间排序", async () => {
    const h = harness()
    h.dialog.store.directory = "A"
    h.dialog.store.rows = [row("old", { time_updated: 1 })]
    const form = { ...emptyForm(), title: "新记忆", content: "内容" }
    const pending = h.dialog.save(form)
    expect(h.saveCalls[0]).toMatchObject({ directory: "A", form, current: undefined })
    h.saveCalls[0].deferred.resolve(row("user_abc", { title: "新记忆", scope: "personal", time_updated: 5 }))
    expect(await pending).toBe(true)
    expect(h.dialog.store.rows.map((item) => item.topic)).toEqual(["user_abc", "old"])
  })

  test("save: 编辑时替换原条目;作用范围变化后原位置的条目被移除", async () => {
    const h = harness()
    h.dialog.store.directory = "A"
    const current = row("moving", { time_updated: 3 })
    const other = row("other", { time_updated: 4 })
    h.dialog.store.rows = [other, current]
    const form = formOf(current)
    const pending = h.dialog.save(form, current)
    h.saveCalls[0].deferred.resolve({ ...current, title: "改后", time_updated: 9 })
    expect(await pending).toBe(true)
    expect(h.dialog.store.rows.map((item) => item.topic)).toEqual(["moving", "other"])

    const movedPending = h.dialog.save(
      { ...form, scope: "personal" },
      h.dialog.store.rows.find((item) => item.topic === "moving"),
    )
    h.saveCalls[1].deferred.resolve({ ...current, scope: "personal" as const, time_updated: 10 })
    expect(await movedPending).toBe(true)
    expect(h.dialog.store.rows.map((item) => [item.topic, item.scope])).toEqual([
      ["moving", "personal"],
      ["other", "project"],
    ])
  })

  test("save: 失败时上报且列表不变", async () => {
    const h = harness()
    h.dialog.store.directory = "A"
    h.dialog.store.rows = [row("a")]
    const pending = h.dialog.save(emptyForm())
    expect(h.dialog.store.busy).toBe(true)
    h.saveCalls[0].deferred.reject(new Error("invalid-title"))
    expect(await pending).toBe(false)
    expect(h.dialog.store.rows.map((item) => item.topic)).toEqual(["a"])
    expect(h.dialog.store.busy).toBe(false)
    expect(h.errors).toEqual(["invalid-title"])
  })
})
