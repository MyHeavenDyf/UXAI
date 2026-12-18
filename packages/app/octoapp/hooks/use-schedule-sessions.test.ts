import { expect, mock, test } from "bun:test"
import { createRoot } from "solid-js"
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client"

// M10-D-6 复现测试(use-schedule-sessions):
//   1. 4 个消费方各建一份 → 应共享单一数据源(一次 list + 一次 history + 一个事件订阅)
//   2. schedule.* 事件无去抖 → 连续事件应合并为一次刷新
//   3. 拉取失败被 `.catch(() => undefined)` 吞掉 → 应有错误态
// 运行(bun 1.3.13,packages/app 目录):
//   bun test --conditions=browser --preload ./happydom.ts ./octoapp/hooks/use-schedule-sessions.test.ts
type Handler = (event: { type?: string }) => void

type Harness = {
  sdk: unknown
  calls: string[]
  handlers: Set<Handler>
  emit: (type: string) => void
  fail: (next: boolean) => void
}

let current: { sdk: unknown } = { sdk: undefined }

mock.module("@/context/global-sdk", () => ({
  useGlobalSDK: () => current.sdk,
}))

const { useScheduleSessions } = await import("@/hooks/use-schedule-sessions")

function harness(options: { throwOnError?: boolean } = {}): Harness {
  const url = `http://schedule-${crypto.randomUUID()}.test`
  const calls: string[] = []
  const handlers = new Set<Handler>()
  const state = { fail: false }
  const transport = Object.assign(
    async (input: RequestInfo | URL) => {
      const request = new Request(input)
      const path = new URL(request.url).pathname
      if (state.fail) return Response.json({ error: "boom" }, { status: 500 })
      if (path === "/schedule/history") {
        calls.push("history")
        return Response.json([{ id: "sru_1", task_id: "sch_live", session_id: "ses_hist", status: "success" }])
      }
      if (path === "/schedule") {
        calls.push("list")
        return Response.json({
          tasks: [
            {
              id: "sch_live",
              directory: "/test",
              name: "task",
              prompt: "prompt",
              schedule_kind: "daily",
              schedule: { kind: "daily", time: "09:00" },
              session_target: "isolated",
              source: "user",
              status: "enabled",
              next_run_at: 1,
              timeout_ms: 1,
              time_created: 1,
              time_updated: 1,
            },
          ],
        })
      }
      throw new Error(`Unexpected request: ${request.method} ${request.url}`)
    },
    { preconnect: globalThis.fetch.preconnect },
  )
  const makeClient = () =>
    createOpencodeClient({ baseUrl: url, fetch: transport, throwOnError: options.throwOnError ?? true })
  const sdk = {
    url,
    client: makeClient(),
    event: {
      on: (_dir: string, fn: Handler) => {
        handlers.add(fn)
        return () => {
          handlers.delete(fn)
        }
      },
    },
    createClient: makeClient,
  }
  current = { sdk }
  return {
    sdk,
    calls,
    handlers,
    emit: (type: string) => handlers.forEach((handler) => handler({ type })),
    fail: (next: boolean) => {
      state.fail = next
    },
  }
}

const count = (calls: string[], kind: string) => calls.filter((call) => call === kind).length

function mount(consumers: number) {
  const hooks: Array<ReturnType<typeof useScheduleSessions>> = []
  const dispose = createRoot((disposeRoot) => {
    for (let index = 0; index < consumers; index++) hooks.push(useScheduleSessions(() => "/test"))
    return disposeRoot
  })
  return { hooks, dispose }
}

test("4 个消费方共享单一数据源:一次 list + 一次 history + 一个事件订阅", async () => {
  const value = harness()
  const mounted = mount(4)
  try {
    await Bun.sleep(100)
    expect(count(value.calls, "list")).toBe(1)
    expect(count(value.calls, "history")).toBe(1)
    expect(value.handlers.size).toBe(1)
  } finally {
    mounted.dispose()
  }
})

test("连续 schedule.* 事件去抖为一次刷新", async () => {
  const value = harness()
  const mounted = mount(1)
  try {
    await Bun.sleep(100)
    const before = value.calls.length
    for (let index = 0; index < 5; index++) value.emit("schedule.updated")
    await Bun.sleep(500)
    expect(value.calls.length - before).toBe(2)
  } finally {
    mounted.dispose()
  }
})

test("拉取失败暴露错误态(SDK 抛错)", async () => {
  const value = harness({ throwOnError: true })
  value.fail(true)
  const mounted = mount(1)
  try {
    await Bun.sleep(100)
    expect(mounted.hooks[0]?.error?.()).toBeInstanceOf(Error)
  } finally {
    mounted.dispose()
  }
})

test("拉取失败暴露错误态(SDK 不抛错,返回 error 字段)", async () => {
  const value = harness({ throwOnError: false })
  value.fail(true)
  const mounted = mount(1)
  try {
    await Bun.sleep(100)
    expect(mounted.hooks[0]?.error?.()).toBeInstanceOf(Error)
  } finally {
    mounted.dispose()
  }
})

test("错误态可恢复:refresh 后错误清除且数据到位", async () => {
  const value = harness({ throwOnError: true })
  value.fail(true)
  const mounted = mount(1)
  try {
    await Bun.sleep(100)
    expect(mounted.hooks[0]?.error?.()).toBeInstanceOf(Error)
    value.fail(false)
    mounted.hooks[0]?.refresh?.()
    await Bun.sleep(100)
    expect(mounted.hooks[0]?.error?.()).toBeUndefined()
    expect(mounted.hooks[0]?.bySession().has("ses_hist")).toBe(true)
  } finally {
    mounted.dispose()
  }
})

test("所有消费方卸载后释放事件订阅", async () => {
  const value = harness()
  const mounted = mount(2)
  try {
    await Bun.sleep(100)
    expect(value.handlers.size).toBe(1)
  } finally {
    mounted.dispose()
  }
  await Bun.sleep(50)
  expect(value.handlers.size).toBe(0)
})
