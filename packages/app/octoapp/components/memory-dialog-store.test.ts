import { describe, expect, test } from "bun:test"
import {
  createMemoryDialog,
  displayTitle,
  emptyForm,
  errorReason,
  formOf,
  formatTime,
  hasDuplicateMemory,
  matchesQuery,
  saveErrorKey,
  unwrapArray,
  unwrapResource,
  type MemoryForm,
  type MemoryRow,
  type MemorySession,
} from "./memory-dialog-store"
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client"
import { dict as zh } from "../i18n/zh"

// 真实 HTTP 响应(经 SDK 客户端注入的 fetch 走完整解析路径,不手工拼装 error 对象)
const respond = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
// SDK 客户端的 fetch 参数类型为 typeof fetch(含 preconnect),测试只需替换调用本身
const fakeFetch = (fn: () => Response | Promise<Response>) => fn as unknown as typeof fetch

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
  const sessionCalls: Array<{ directory: string; deferred: Deferred<MemorySession[]> }> = []

  const dialog = createMemoryDialog({
    directory: () => directory,
    load: (dir) => {
      const next = deferred<MemoryRow[]>()
      loadCalls.push({ directory: dir, deferred: next })
      return next.promise
    },
    loadSessions: (dir) => {
      const next = deferred<MemorySession[]>()
      sessionCalls.push({ directory: dir, deferred: next })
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
    sessionCalls,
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
    expect(formOf(row("a", { title: "名称", type: "feedback", source_session_id: "ses_1" }))).toEqual({
      title: "名称",
      content: "content of a",
      type: "feedback",
      scope: "project",
      sessionId: "ses_1",
    })
    expect(formOf(row("b", { type: "condition", scope: "personal" })).type).toBe("project")
    expect(emptyForm()).toEqual({
      title: "",
      content: "",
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

  test("hasDuplicateMemory: 标题与内容都相同才算重复(去除首尾空白;编辑时忽略自身)", () => {
    const existing = row("a", { title: "名称", content: "内容" })
    const other = row("b", { title: "另一个", content: "别的内容" })
    const rows = [existing, other]
    const form = (title: string, content: string) => ({ ...emptyForm(), title, content })
    expect(hasDuplicateMemory(rows, form("名称", "内容"))).toBe(true)
    expect(hasDuplicateMemory(rows, form(" 名称 ", " 内容 "))).toBe(true)
    expect(hasDuplicateMemory(rows, form("名称", "别的内容"))).toBe(false)
    expect(hasDuplicateMemory(rows, form("另一个", "内容"))).toBe(false)
    expect(hasDuplicateMemory([], form("名称", "内容"))).toBe(false)
    // 编辑自身:内容未变不算重复;改成与另一行相同仍算重复
    expect(hasDuplicateMemory(rows, formOf(existing), existing)).toBe(false)
    expect(hasDuplicateMemory(rows, form("另一个", "别的内容"), existing)).toBe(true)
    // 存量记忆没有标题时按列表展示的名称(摘要)比较
    expect(hasDuplicateMemory([row("c")], form("summary of c", "content of c"))).toBe(true)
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

describe("关联对话候选列表:缓存绑定 directory,迟到响应不得覆盖", () => {
  const session = (id: string): MemorySession => ({ id, title: `title of ${id}` })
  const directories = (h: ReturnType<typeof harness>) => h.sessionCalls.map((call) => call.directory)

  test("A 项目加载成功后切换到 B,B 只显示自己的会话;同一目录不重复请求", async () => {
    const h = harness("A")
    const loadingA = h.dialog.loadSessions()
    expect(directories(h)).toEqual(["A"])
    h.sessionCalls[0].deferred.resolve([session("ses_a1")])
    await loadingA
    expect(h.dialog.store.sessions.map((item) => item.id)).toEqual(["ses_a1"])
    expect(h.dialog.store.sessionsLoaded).toBe(true)
    // 同一目录再次触发:复用缓存,不重复请求
    await h.dialog.loadSessions()
    expect(h.sessionCalls.length).toBe(1)
    // 切换到 B:旧缓存失效,按新目录加载,只显示 B 的会话
    h.switchTo("B")
    const loadingB = h.dialog.loadSessions()
    expect(directories(h)).toEqual(["A", "B"])
    h.sessionCalls[1].deferred.resolve([session("ses_b1")])
    await loadingB
    expect(h.dialog.store.sessions.map((item) => item.id)).toEqual(["ses_b1"])
    expect(h.dialog.store.sessionsDirectory).toBe("B")
  })

  test("A 请求未完成时切换 B:A 的迟到响应不能覆盖 B", async () => {
    const h = harness("A")
    const loadingA = h.dialog.loadSessions()
    h.switchTo("B")
    // 编辑器仍打开:按新目录重新加载
    const loadingB = h.dialog.loadSessions()
    expect(directories(h)).toEqual(["A", "B"])
    // A 的迟到响应到达:丢弃,且不打断 B 的加载状态
    h.sessionCalls[0].deferred.resolve([session("ses_a_late")])
    await loadingA
    expect(h.dialog.store.sessions).toEqual([])
    expect(h.dialog.store.sessionsLoading).toBe(true)
    h.sessionCalls[1].deferred.resolve([session("ses_b1")])
    await loadingB
    expect(h.dialog.store.sessions.map((item) => item.id)).toEqual(["ses_b1"])
  })

  test("编辑器保持打开时切换项目:按新目录自动重新加载", async () => {
    const h = harness("A")
    const loadingA = h.dialog.loadSessions()
    h.sessionCalls[0].deferred.resolve([session("ses_a1")])
    await loadingA
    // 组件在 projectDir 变化时触发:旧缓存(已加载的 A)不得复用
    h.switchTo("B")
    const loadingB = h.dialog.loadSessions()
    expect(h.sessionCalls[1]?.directory).toBe("B")
    expect(h.dialog.store.sessions).toEqual([])
    h.sessionCalls[1].deferred.resolve([session("ses_b1"), session("ses_b2")])
    await loadingB
    expect(h.dialog.store.sessions.map((item) => item.id)).toEqual(["ses_b1", "ses_b2"])
  })

  test("B 返回空列表时视为已加载,不能重复无限请求", async () => {
    const h = harness("B")
    const loading = h.dialog.loadSessions()
    h.sessionCalls[0].deferred.resolve([])
    await loading
    expect(h.dialog.store.sessionsLoaded).toBe(true)
    expect(h.dialog.store.sessions).toEqual([])
    await h.dialog.loadSessions()
    await h.dialog.loadSessions()
    expect(h.sessionCalls.length).toBe(1)
  })

  test("快速 A → B → C 切换,乱序到达的响应只有 C 能落地", async () => {
    const h = harness("A")
    const loadingA = h.dialog.loadSessions()
    h.switchTo("B")
    const loadingB = h.dialog.loadSessions()
    h.switchTo("C")
    const loadingC = h.dialog.loadSessions()
    expect(directories(h)).toEqual(["A", "B", "C"])
    // C 先到,B、A 随后迟到
    h.sessionCalls[2].deferred.resolve([session("ses_c")])
    await loadingC
    h.sessionCalls[1].deferred.resolve([session("ses_b")])
    await loadingB
    h.sessionCalls[0].deferred.resolve([session("ses_a")])
    await loadingA
    expect(h.dialog.store.sessions.map((item) => item.id)).toEqual(["ses_c"])
    expect(h.dialog.store.sessionsDirectory).toBe("C")
    expect(h.dialog.store.sessionsLoading).toBe(false)
  })

  test("请求失败时加载状态正确恢复,不能一直显示 loading;失败后可重试", async () => {
    const h = harness("A")
    const loading = h.dialog.loadSessions()
    expect(h.dialog.store.sessionsLoading).toBe(true)
    h.sessionCalls[0].deferred.reject(new Error("network"))
    await loading
    expect(h.dialog.store.sessionsLoading).toBe(false)
    expect(h.dialog.store.sessionsLoaded).toBe(false)
    expect(h.errors).toEqual(["network"])
    const retry = h.dialog.loadSessions()
    expect(h.sessionCalls.length).toBe(2)
    h.sessionCalls[1].deferred.resolve([session("ses_a1")])
    await retry
    expect(h.dialog.store.sessionsLoaded).toBe(true)
    expect(h.dialog.store.sessions.map((item) => item.id)).toEqual(["ses_a1"])
  })
})

describe("SDK 请求结果解析:请求失败不得伪装成成功", () => {
  const client = (respond: () => Response) => createOpencodeClient({ baseUrl: "http://localhost", fetch: fakeFetch(respond) })

  test("memory.list 返回 HTTP 500:抛出服务端消息,不返回数组", async () => {
    const result = await client(() => respond(500, { message: "boom" })).memory.list({ scope: "all" })
    expect(result.data).toBeUndefined()
    expect(() => unwrapArray(result, "加载失败")).toThrow("boom")
  })

  test("memory.list 网络错误(data 为 undefined):抛出明确错误,不把 undefined 断言成数组", async () => {
    const offline = createOpencodeClient({
      baseUrl: "http://localhost",
      fetch: fakeFetch(() => {
        throw new TypeError("Failed to fetch")
        }),
    })
    const result = await offline.memory.list({ scope: "all" })
    expect(result.data).toBeUndefined()
    expect(() => unwrapArray(result, "加载失败")).toThrow("加载失败")
  })

  test("session.list 返回错误:抛出(不会被缓存为已加载的空列表)", async () => {
    const result = await client(() => respond(500, { message: "boom" })).session.list({ directory: "d", roots: true })
    expect(() => unwrapArray(result, "加载对话失败")).toThrow("boom")
  })

  test("session.list 成功返回空数组:得到空数组(此时才算已加载)", async () => {
    const result = await client(() => respond(200, [])).session.list({ directory: "d", roots: true })
    expect(unwrapArray(result, "加载对话失败")).toEqual([])
  })

  test("session.list 网络恢复后可以重试并成功", async () => {
    let online = false
    const flaky = createOpencodeClient({
      baseUrl: "http://localhost",
      fetch: fakeFetch(() => (online ? respond(200, [{ id: "ses_1", title: "会话" }]) : Promise.reject(new TypeError("offline")))),
    })
    const failed = await flaky.session.list({ directory: "d", roots: true })
    expect(() => unwrapArray(failed, "加载对话失败")).toThrow("加载对话失败")
    online = true
    expect(unwrapArray(await flaky.session.list({ directory: "d", roots: true }), "加载对话失败").map((item) => item.id)).toEqual(["ses_1"])
  })

  test("session.get 返回 404:解析为 undefined(会话确实不存在)", async () => {
    const result = await client(() =>
      respond(404, { name: "NotFoundError", data: { message: "Session not found" } }),
    ).session.get({ sessionID: "ses_x", directory: "d" })
    expect(unwrapResource(result, "请求失败")).toBeUndefined()
  })

  test("session.get 网络错误:抛出(不得误报为会话已删除)", async () => {
    const offline = createOpencodeClient({
      baseUrl: "http://localhost",
      fetch: fakeFetch(() => {
        throw new TypeError("Failed to fetch")
        }),
    })
    const result = await offline.session.get({ sessionID: "ses_x", directory: "d" })
    expect(() => unwrapResource(result, "请求失败")).toThrow("请求失败")
  })

  test("session.get 其他服务端错误(500):抛出并保留服务端消息", async () => {
    const result = await client(() => respond(500, { message: "internal" })).session.get({ sessionID: "ses_x", directory: "d" })
    expect(() => unwrapResource(result, "请求失败")).toThrow("internal")
  })
})

describe("错误原因码:两套 API 结构兼容,映射为本地化提示", () => {
  const update = (body: unknown) =>
    createOpencodeClient({ baseUrl: "http://localhost", fetch: fakeFetch(() => respond(400, body)) }).memory.update({
      title: "t",
      content: "c",
      type: "project",
      topic: "user_abc",
      query_scope: "project",
      body_scope: "personal",
    })

  test("errorReason 同时兼容 error.reason 与 error.data.reason", () => {
    expect(errorReason({ message: "m", reason: "topic-conflict" })).toBe("topic-conflict")
    expect(errorReason({ name: "X", data: { message: "m", reason: "move-failed" } })).toBe("move-failed")
    expect(errorReason({ data: { message: "only message" } })).toBeUndefined()
    expect(errorReason(undefined)).toBeUndefined()
    expect(errorReason("boom")).toBeUndefined()
  })

  test("真实 HTTP 400 topic-conflict → 中文冲突提示", async () => {
    const result = await update({ message: "A memory with the same topic already exists in the target scope", reason: "topic-conflict" })
    const key = saveErrorKey(result.error)
    expect(key).toBe("memory.dialog.topicConflict")
    expect((zh as Record<string, string>)[key!]).toContain("已存在相同的记忆")
  })

  test("真实 HTTP 400 sensitive-content → 本地化提示,且不包含用户提交的原始密钥", async () => {
    const secret = "sk-abcdefghijklmnopqrst"
    const result = await update({ message: "Memory content looks like a credential or secret and cannot be saved", reason: "sensitive-content" })
    const key = saveErrorKey(result.error)
    expect(key).toBe("memory.dialog.sensitiveContent")
    expect((zh as Record<string, string>)[key!]).not.toContain(secret)
    expect(JSON.stringify(result.error)).not.toContain(secret)
  })

  test("真实 HTTP 400 move-failed → 迁移失败提示", async () => {
    const key = saveErrorKey((await update({ message: "Failed to move the memory", reason: "move-failed" })).error)
    expect(key).toBe("memory.dialog.moveFailed")
    expect((zh as Record<string, string>)[key!]).toContain("未能移动")
  })

  test("真实 HTTP 400 session-not-found → 关联对话不存在提示", async () => {
    const key = saveErrorKey((await update({ message: "Session not found: ses_x", reason: "session-not-found" })).error)
    expect(key).toBe("memory.dialog.sessionNotFound")
    expect((zh as Record<string, string>)[key!]).toContain("不存在")
  })

  test("未映射的原因码沿用服务端消息", async () => {
    const result = await update({ message: "Invalid memory title", reason: "invalid-title" })
    expect(saveErrorKey(result.error)).toBeUndefined()
  })
})

describe("项目切换时的数据隔离:切换即清空,loadedDirectory 是数据归属凭证", () => {
  const topics = (h: ReturnType<typeof harness>) => h.dialog.store.rows.map((item) => item.topic)

  test("A 加载成功后切换到 B:B 加载期间不显示 A 的记忆,加载完成后只显示 B", async () => {
    const h = harness("A")
    const loadingA = h.dialog.refresh()
    h.loadCalls[0].deferred.resolve([row("a1"), row("a2")])
    await loadingA
    expect(h.dialog.store.loadedDirectory).toBe("A")
    expect(topics(h)).toEqual(["a1", "a2"])
    h.switchTo("B")
    const loadingB = h.dialog.refresh()
    // 新请求一发出,旧数据立即清空(不等待 B 返回)
    expect(topics(h)).toEqual([])
    expect(h.dialog.store.loadedDirectory).toBe("")
    expect(h.dialog.store.loading).toBe(true)
    h.loadCalls[1].deferred.resolve([row("b1")])
    await loadingB
    expect(topics(h)).toEqual(["b1"])
    expect(h.dialog.store.loadedDirectory).toBe("B")
  })

  test("B 加载失败(500):不显示 A 的记忆,上报错误,且不伪装成成功的空列表", async () => {
    const h = harness("A")
    const loadingA = h.dialog.refresh()
    h.loadCalls[0].deferred.resolve([row("a1")])
    await loadingA
    h.switchTo("B")
    const loadingB = h.dialog.refresh()
    h.loadCalls[1].deferred.reject(new Error("HTTP 500"))
    await loadingB
    expect(topics(h)).toEqual([])
    expect(h.dialog.store.loadedDirectory).toBe("") // 失败 ≠ 该目录的空列表
    expect(h.dialog.store.loading).toBe(false)
    expect(h.errors).toEqual(["HTTP 500"])
  })

  test("B 真实返回空列表才算加载成功;失败后网络恢复可以重试", async () => {
    const h = harness("A")
    const loadingA = h.dialog.refresh()
    h.loadCalls[0].deferred.resolve([row("a1")])
    await loadingA
    h.switchTo("B")
    const failed = h.dialog.refresh()
    h.loadCalls[1].deferred.reject(new Error("offline"))
    await failed
    const retry = h.dialog.refresh()
    expect(h.loadCalls[2]?.directory).toBe("B")
    h.loadCalls[2].deferred.resolve([])
    await retry
    expect(topics(h)).toEqual([])
    expect(h.dialog.store.loadedDirectory).toBe("B")
    expect(h.errors).toEqual(["offline"])
  })

  test("A 的迟到响应不能覆盖 B", async () => {
    const h = harness("A")
    const loadingA = h.dialog.refresh()
    h.switchTo("B")
    const loadingB = h.dialog.refresh()
    h.loadCalls[1].deferred.resolve([row("b1")])
    await loadingB
    h.loadCalls[0].deferred.resolve([row("a_late")])
    await loadingA
    expect(topics(h)).toEqual(["b1"])
    expect(h.dialog.store.loadedDirectory).toBe("B")
  })

  test("A → B → C 快速切换,只展示 C 的记忆", async () => {
    const h = harness("A")
    const a = h.dialog.refresh()
    h.switchTo("B")
    const b = h.dialog.refresh()
    h.switchTo("C")
    const c = h.dialog.refresh()
    h.loadCalls[2].deferred.resolve([row("c1")])
    await c
    h.loadCalls[1].deferred.resolve([row("b1")])
    await b
    h.loadCalls[0].deferred.resolve([row("a1")])
    await a
    expect(topics(h)).toEqual(["c1"])
    expect(h.dialog.store.loadedDirectory).toBe("C")
  })

  test("directory 变为空时立即清理旧列表并结束加载态", async () => {
    const h = harness("A")
    const loadingA = h.dialog.refresh()
    h.loadCalls[0].deferred.resolve([row("a1")])
    await loadingA
    h.switchTo("")
    await h.dialog.refresh()
    expect(topics(h)).toEqual([])
    expect(h.dialog.store.loadedDirectory).toBe("")
    expect(h.dialog.store.loading).toBe(false)
  })

  test("弹窗关闭期间切换项目,重新打开(再次加载)时不恢复旧项目数据", async () => {
    const h = harness("A")
    const loadingA = h.dialog.refresh()
    h.loadCalls[0].deferred.resolve([row("a1")])
    await loadingA
    // 弹窗已关闭:目录变化但未触发加载
    h.switchTo("B")
    // 重新打开:加载开始即清空旧数据,只展示 B
    const reopened = h.dialog.refresh()
    expect(topics(h)).toEqual([])
    h.loadCalls[1].deferred.resolve([row("b1")])
    await reopened
    expect(topics(h)).toEqual(["b1"])
  })
})
