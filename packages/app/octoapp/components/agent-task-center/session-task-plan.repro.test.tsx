import { describe, expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { AgentTaskPlan, AgentTaskStep } from "../../context/agent-task"

// 运行方式(单文件,勿混进整目录批跑,原因见 schedule-sidebar-section.test.tsx):
//   cd packages/app && bunx --bun bun@1.3.13 test --preload ./happydom.ts \
//     ./octoapp/components/agent-task-center/session-task-plan.repro.test.tsx
// 网络层 stub 沿用仓库既有做法(schedule-*.test.tsx 的 transport stub):只替换 HTTP
// 传输,`createAgentTaskClient` / `listAgentTasks` / `getAgentTask` / `watchAgentTask`
// 与被测组件本身全部走真实实现。
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "session-task-plan-repro-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { SessionTaskPlanDock } = await import("./session-task-plan")
const sdkContext = await import("@/context/sdk")
const syncContext = await import("@/context/sync")
const serverContext = await import("@/context/server")

type Row = { createdAt: number; plan: AgentTaskPlan }
type Gate = { promise: Promise<void>; release: () => void }
type SessionNode = { id: string; parentID?: string }

const gate = (): Gate => {
  let release!: () => void
  const promise = new Promise<void>((resolve) => (release = resolve))
  return { promise, release: () => release() }
}

/** A plan with `done` of `total` verified steps; `settled` plans are fully done and accepted. */
const planOf = (input: {
  planId: string
  title: string
  sessionID: string
  revision: number
  done?: number
  total?: number
  settled?: boolean
}): AgentTaskPlan => {
  const total = input.total ?? 2
  const done = input.settled ? total : (input.done ?? 0)
  const steps: AgentTaskStep[] = Array.from({ length: total }, (_, index) => ({
    stepId: `s${index}`,
    taskId: `task:s${index}`,
    spec: { id: `s${index}`, title: `步骤 ${index + 1}` },
    status: index < done ? "succeeded" : "queued",
    blocked: false,
    attempts: index < done ? 1 : 0,
    maxAttempts: 1,
    verificationRequired: false,
    checkpoints: [],
    resumeBlocked: false,
  }))
  return {
    planId: input.planId,
    title: input.title,
    sessionID: input.sessionID,
    steps,
    milestones: [],
    counts: {
      queued: steps.filter((step) => step.status === "queued").length,
      running: 0,
      succeeded: steps.filter((step) => step.status === "succeeded").length,
      failed: 0,
      cancelled: 0,
    },
    acceptance: input.settled ? "accepted" : "pending",
    revision: input.revision,
  }
}

async function waitFor(check: () => boolean, timeout = 4000) {
  const deadline = Date.now() + timeout
  while (!check() && Date.now() < deadline) await Bun.sleep(10)
  return check()
}

/**
 * Mounts the real dock against a fake HTTP transport that mirrors the real
 * server contract (`packages/opencode/src/runtime/task-plan.ts` list + the
 * Hono `/agent-tasks` routes): newest-first, `limit` capped at 200, `cursor` =
 * `createdAt` of the last row of the page, `before` = that cursor.
 *
 * A response body is built when the request arrives, so a held response is a
 * snapshot of the server state at request time — exactly what network latency
 * produces in production.
 */
async function harness(options: {
  rows: Row[]
  sessions: SessionNode[]
  sessionID: string
  sessionIDs: string[]
  hold?: { list?: number; detail?: number }
}) {
  const url = `http://agent-task-${crypto.randomUUID()}.test`
  const rows = [...options.rows]
  const sessions = new Map(options.sessions.map((node) => [node.id, node]))
  const requests: string[] = []
  const held = {
    list: Array.from({ length: options.hold?.list ?? 0 }, gate),
    detail: Array.from({ length: options.hold?.detail ?? 0 }, gate),
  }
  // 请求按到达顺序依次占用闸门;数组本身不消费,测试可在事后 release。
  const taken = { list: 0, detail: 0 }
  const streams = new Map<string, { push: (event: unknown) => void; close: () => void }>()

  const listResponse = (query: URLSearchParams) => {
    const sessionID = query.get("sessionID") ?? undefined
    // `sessionIDs` is the session family, comma separated: the server filters by
    // owner instead of scanning the newest plans of the workspace (M5 / B11).
    const wanted = query.get("sessionIDs") === null
      ? undefined
      : new Set(query.get("sessionIDs")!.split(",").map((id) => id.trim()).filter((id) => id.length > 0))
    const before = query.get("before") === null ? undefined : Number(query.get("before"))
    const limit = Math.min(Math.max(Number(query.get("limit") ?? 50), 1), 200)
    const matching = [...rows]
      .sort((a, b) => b.createdAt - a.createdAt)
      .filter((row) => sessionID === undefined || row.plan.sessionID === sessionID)
      .filter((row) => wanted === undefined || (row.plan.sessionID !== undefined && wanted.has(row.plan.sessionID)))
      .filter((row) => before === undefined || row.createdAt < before)
    const page = matching.slice(0, limit)
    return Response.json({
      items: page.map((row) => row.plan),
      ...(matching.length > limit && page.length > 0 ? { cursor: page[page.length - 1]!.createdAt } : {}),
    })
  }

  const detailResponse = (planId: string) => {
    const row = rows.find((item) => item.plan.planId === planId)
    return row ? Response.json(row.plan) : new Response("not found", { status: 404 })
  }

  const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const target = new URL(request.url)
    const path = target.pathname
    requests.push(`${request.method} ${path}${target.search}`)
    if (path === "/agent-tasks") {
      const response = listResponse(target.searchParams)
      const waiting = held.list[taken.list++]
      return waiting ? waiting.promise.then(() => response) : response
    }
    const events = path.match(/^\/agent-tasks\/([^/]+)\/events$/)
    if (events) {
      const planId = decodeURIComponent(events[1]!)
      let closed = false
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          streams.set(planId, {
            push: (event) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)),
            close: () => {
              if (closed) return
              closed = true
              controller.close()
            },
          })
        },
      })
      return new Response(body, { headers: { "content-type": "text/event-stream" } })
    }
    const detail = path.match(/^\/agent-tasks\/([^/]+)$/)
    if (detail) {
      const response = detailResponse(decodeURIComponent(detail[1]!))
      const waiting = held.detail[taken.detail++]
      return waiting ? waiting.promise.then(() => response) : response
    }
    throw new Error(`Unexpected request: ${request.method} ${request.url}`)
  }

  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(transport as unknown as typeof fetch)
  const spies = [
    spyOn(sdkContext, "useSDK").mockReturnValue({ directory: "/test" } as unknown as ReturnType<typeof sdkContext.useSDK>),
    spyOn(syncContext, "useSync").mockReturnValue({
      session: { get: (id: string) => sessions.get(id) },
    } as unknown as ReturnType<typeof syncContext.useSync>),
    spyOn(serverContext, "useServer").mockReturnValue({
      current: { type: "http", http: { url } },
    } as unknown as ReturnType<typeof serverContext.useServer>),
  ]

  const container = document.createElement("div")
  document.body.append(container)
  const unmount = render(
    () =>
      createComponent(SessionTaskPlanDock, {
        sessionID: options.sessionID,
        sessionIDs: options.sessionIDs,
      }),
    container,
  )
  await Bun.sleep(30)

  return {
    container,
    requests,
    rows,
    held,
    dock: () => container.querySelector("[data-session-task-dock]"),
    text: () => container.textContent ?? "",
    listRequests: () => requests.filter((entry) => entry.startsWith("GET /agent-tasks?")),
    detailRequests: () => requests.filter((entry) => /^GET \/agent-tasks\/[^/]+$/.test(entry)),
    pushEvent: (planId: string) => {
      const stream = streams.get(planId)
      if (!stream) throw new Error(`no event stream for ${planId}`)
      stream.push({ planId, type: "updated", at: Date.now() })
    },
    dispose: () => {
      unmount()
      container.remove()
      streams.forEach((stream) => stream.close())
      spies.forEach((spy) => spy.mockRestore())
      fetchSpy.mockRestore()
    },
  }
}

describe("B11 session-task-plan 复现", () => {
  // B11 复现：缺陷修复后把 test.failing 改为 test
  test("旧 Plan 的迟到响应不得覆盖当前选中的新 Plan(乱序/过期请求)", async () => {
    // 会话族:主会话 + 直接子会话(与 pages/make 的调用方式一致)
    const sessions = [{ id: "ses_main" }, { id: "ses_child", parentID: "ses_main" }]
    const oldPlan = planOf({ planId: "plan_old", title: "旧计划", sessionID: "ses_main", revision: 3, settled: true })
    const newPlan = planOf({ planId: "plan_new", title: "新计划", sessionID: "ses_main", revision: 9, done: 1 })
    const value = await harness({
      rows: [{ createdAt: 2_000, plan: oldPlan }],
      sessions,
      sessionID: "ses_main",
      sessionIDs: ["ses_main", "ses_child"],
      // 第一次列表请求在途(慢网络),其响应快照里只有旧 Plan
      hold: { list: 1 },
    })
    try {
      // 期间服务端产生了更新的 Plan;dock 每 2s 的轮询在无 plan 时重新列表
      value.rows.push({ createdAt: 3_000, plan: newPlan })
      expect(await waitFor(() => value.listRequests().length >= 2)).toBe(true)
      expect(await waitFor(() => value.text().includes("新计划"))).toBe(true)

      // 旧请求的迟到响应现在才到达
      value.held.list[0]!.release()
      await Bun.sleep(100)

      // 正确行为:过期请求无权覆盖当前选中的 Plan
      expect(value.text()).toContain("新计划")
      expect(value.text()).not.toContain("旧计划")
    } finally {
      value.dispose()
    }
  })

  // B11 复现：缺陷修复后把 test.failing 改为 test
  test("同毫秒更新(revision 相同)时,先发起的请求不得覆盖后发起的请求", async () => {
    const sessions = [{ id: "ses_main" }]
    const first = planOf({ planId: "plan_1", title: "长程任务", sessionID: "ses_main", revision: 5, done: 1 })
    const second = planOf({ planId: "plan_1", title: "长程任务", sessionID: "ses_main", revision: 5, done: 2 })
    const value = await harness({
      rows: [{ createdAt: 1_000, plan: first }],
      sessions,
      sessionID: "ses_main",
      sessionIDs: ["ses_main"],
      // SSE 建连即触发一次 refresh,该响应在途
      hold: { detail: 1 },
    })
    try {
      expect(await waitFor(() => value.detailRequests().length >= 1)).toBe(true)

      // 同一毫秒内的第二次写入:内容更新,但 revision 仍是 5
      value.rows[0] = { createdAt: 1_000, plan: second }
      value.pushEvent("plan_1")
      expect(await waitFor(() => value.detailRequests().length >= 2)).toBe(true)
      expect(await waitFor(() => value.text().includes("2/2"))).toBe(true)

      // 先发起的那次 refresh 现在才返回旧快照
      value.held.detail[0]!.release()
      await Bun.sleep(100)

      // 正确行为:后发起的请求已上屏,先发起的迟到响应必须丢弃
      expect(value.text()).toContain("2/2")
      expect(value.text()).not.toContain("1/2")
    } finally {
      value.dispose()
    }
  })

  // B11 复现：缺陷修复后把 test.failing 改为 test
  test("深层子会话(parent 深度 > 4)的任务不得遗漏", async () => {
    // ses_deep 距主会话 5 跳,超过前端 `for (depth < 4)` 的父链回溯上限
    const sessions = [
      { id: "ses_main" },
      { id: "ses_d1", parentID: "ses_main" },
      { id: "ses_d2", parentID: "ses_d1" },
      { id: "ses_d3", parentID: "ses_d2" },
      { id: "ses_d4", parentID: "ses_d3" },
      { id: "ses_deep", parentID: "ses_d4" },
    ]
    const deep = planOf({ planId: "plan_deep", title: "深层子会话计划", sessionID: "ses_deep", revision: 4, done: 1 })
    const value = await harness({
      rows: [{ createdAt: 1_000, plan: deep }],
      sessions,
      sessionID: "ses_main",
      sessionIDs: ["ses_main", "ses_d1"],
    })
    try {
      // 正确行为:整个会话族的未结计划都要被发现
      expect(await waitFor(() => value.text().includes("深层子会话计划"))).toBe(true)
      expect(value.dock()).not.toBeNull()
    } finally {
      value.dispose()
    }
  })

  // B11 复现：缺陷修复后把 test.failing 改为 test
  test("会话族的任务排在 50 条之后时不得遗漏(分页)", async () => {
    const sessions = [{ id: "ses_main" }]
    const mine = planOf({ planId: "plan_mine", title: "本会话计划", sessionID: "ses_main", revision: 6, done: 1 })
    // 59 个更新的、属于其他会话的计划 → 本会话计划落在第 2 页
    const others = Array.from({ length: 59 }, (_, index) => ({
      createdAt: 10_000 - index,
      plan: planOf({
        planId: `plan_other_${index}`,
        title: `其他会话计划 ${index}`,
        sessionID: `ses_other_${index}`,
        revision: 1,
        done: 1,
      }),
    }))
    const value = await harness({
      rows: [...others, { createdAt: 1, plan: mine }],
      sessions,
      sessionID: "ses_main",
      sessionIDs: ["ses_main"],
    })
    try {
      // 正确行为:沿 cursor 翻页(或服务端按会话族精确查询)直到找到本会话族的未结计划
      expect(await waitFor(() => value.text().includes("本会话计划"))).toBe(true)
      expect(value.dock()).not.toBeNull()
    } finally {
      value.dispose()
    }
  })
})
