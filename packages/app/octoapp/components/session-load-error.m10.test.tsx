import { expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { Message } from "@opencode-ai/sdk/v2/client"

// 运行方式（必须带 --conditions=browser，否则 .tsx 依赖链会解析到 solid 的 server 产物）:
//   bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts \
//     ./octoapp/components/session-load-error.m10.test.tsx --timeout 300000
//
// 为什么不用真实 SyncProvider（集成复核，lead）：
// 本仓 app 套件是单进程顺序跑文件的，任何**先**加载过 `@/context/sync` 的文件都会把
// `packages/ui/src/context/helper.tsx` 以 Bun 默认 JSX 变换缓存进模块表；之后本文件注册
// 的 Solid 插件对已缓存模块无效，渲染真实 Provider 会抛 `ReferenceError: React is not defined`
// （基线全量 `./octoapp` 已有同类报错）。因此这里只 stub 两个 context 导出，
// 组件行为与 `sync.session.error` 的合并逻辑（见 `context/sync-load-error.m10.test.ts`）
// 分别覆盖，二者在任何运行顺序下都确定。
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "session-load-error-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.(svg|png)$/ }, (args) => ({
      contents: `export default ${JSON.stringify(args.path)}`,
      loader: "js",
    }))
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const syncContext = await import("@/context/sync")
const languageContext = await import("@/context/language")
const { SessionLoadErrorGate, SessionLoadErrorPanel } = await import("@/components/session-load-error")

const SESSION_ID = "ses_m10_0_6"

type Stub = {
  error?: string
  loaded?: Message[]
  loading?: boolean
  /** What `session.sync(id, { force: true })` was called with. */
  syncCalls: Array<{ id: string; opts: unknown }>
  retries: number
}

function harness(options: { error?: string; loaded?: Message[]; loading?: boolean; onRetry?: () => void } = {}) {
  const state: Stub = { ...options, syncCalls: [], retries: 0 }
  const spies = [
    spyOn(syncContext, "useSync").mockReturnValue({
      data: { message: { [SESSION_ID]: state.loaded ?? [] } },
      session: {
        error: (id: string) => (id === SESSION_ID ? state.error : undefined),
        history: { loading: () => state.loading === true },
        sync: async (id: string, opts: unknown) => {
          state.syncCalls.push({ id, opts })
        },
      },
    } as unknown as ReturnType<typeof syncContext.useSync>),
    spyOn(languageContext, "useLanguage").mockReturnValue({
      t: (key: string) => key,
    } as unknown as ReturnType<typeof languageContext.useLanguage>),
  ]

  const container = document.createElement("div")
  document.body.append(container)
  const unmount = render(
    () =>
      createComponent(SessionLoadErrorGate, {
        sessionID: SESSION_ID,
        ...(options.onRetry ? { onRetry: options.onRetry } : {}),
        get children() {
          const empty = document.createElement("div")
          empty.setAttribute("data-testid", "empty-session")
          empty.textContent = "空会话"
          return empty
        },
      }),
    container,
  )
  const settle = async (ms = 30) => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  }
  const cleanup = () => {
    unmount()
    container.remove()
    for (const spy of spies) spy.mockRestore()
  }
  return { container, state, settle, cleanup }
}

test("加载失败：错误态顶替空会话，且给出可诊断详情与重试入口", async () => {
  const h = harness({ error: "session messages failed (500): history backend exploded" })
  try {
    await h.settle()

    expect(h.container.querySelector('[data-testid="session-load-error"]')).not.toBeNull()
    // 失败页不得显示为空会话
    expect(h.container.querySelector('[data-testid="empty-session"]')).toBeNull()
    expect(h.container.querySelector('[data-testid="session-load-error-detail"]')?.textContent ?? "").toContain(
      "history backend exploded",
    )
    expect(h.container.querySelector('[role="alert"]')).not.toBeNull()
    expect(h.container.querySelector('[data-testid="session-load-error-retry"]')).not.toBeNull()
  } finally {
    h.cleanup()
  }
})

test("加载成功：不显示错误态，渲染原内容", async () => {
  const h = harness()
  try {
    await h.settle()
    expect(h.container.querySelector('[data-testid="session-load-error"]')).toBeNull()
    expect(h.container.querySelector('[data-testid="empty-session"]')).not.toBeNull()
  } finally {
    h.cleanup()
  }
})

test("无 sessionID 时不显示错误态", async () => {
  const spies = [
    spyOn(syncContext, "useSync").mockReturnValue({
      data: { message: {} },
      session: { error: () => "should not be read", history: { loading: () => false }, sync: async () => {} },
    } as unknown as ReturnType<typeof syncContext.useSync>),
    spyOn(languageContext, "useLanguage").mockReturnValue({ t: (key: string) => key } as unknown as ReturnType<
      typeof languageContext.useLanguage
    >),
  ]
  const container = document.createElement("div")
  document.body.append(container)
  const unmount = render(() => createComponent(SessionLoadErrorGate, { sessionID: "", children: "空会话" }), container)
  try {
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(container.querySelector('[data-testid="session-load-error"]')).toBeNull()
    expect(container.textContent).toContain("空会话")
  } finally {
    unmount()
    container.remove()
    for (const spy of spies) spy.mockRestore()
  }
})

test("重试：默认强制重拉该会话；重试中按钮禁用", async () => {
  // 载入中：错误态出现但重试不可点。
  const busy = harness({ error: "boom", loading: true })
  try {
    await busy.settle()
    expect((busy.container.querySelector('[data-testid="session-load-error-retry"]') as HTMLButtonElement).disabled).toBe(
      true,
    )
  } finally {
    busy.cleanup()
  }

  // 空闲：点击重试必须强制重拉该会话。
  const h = harness({ error: "boom" })
  try {
    await h.settle()
    const retry = h.container.querySelector('[data-testid="session-load-error-retry"]') as HTMLButtonElement
    expect(retry.disabled).toBe(false)
    retry.click()
    await h.settle()
    expect(h.state.syncCalls).toEqual([{ id: SESSION_ID, opts: { force: true } }])
  } finally {
    h.cleanup()
  }
})

test("重试：调用方提供 onRetry 时不再自行重拉", async () => {
  let calls = 0
  const h = harness({
    error: "boom",
    onRetry: () => {
      calls += 1
    },
  })
  try {
    await h.settle()
    ;(h.container.querySelector('[data-testid="session-load-error-retry"]') as HTMLButtonElement).click()
    await h.settle()
    expect(calls).toBe(1)
    expect(h.state.syncCalls).toEqual([])
  } finally {
    h.cleanup()
  }
})

test("preserveLoaded：已有已加载消息时保留内容，不顶替", async () => {
  const loaded = [{ id: "msg_1", sessionID: SESSION_ID, role: "user", time: { created: 1 } } as unknown as Message]
  const spies = [
    spyOn(syncContext, "useSync").mockReturnValue({
      data: { message: { [SESSION_ID]: loaded } },
      session: { error: () => "older page failed", history: { loading: () => false }, sync: async () => {} },
    } as unknown as ReturnType<typeof syncContext.useSync>),
    spyOn(languageContext, "useLanguage").mockReturnValue({ t: (key: string) => key } as unknown as ReturnType<
      typeof languageContext.useLanguage
    >),
  ]
  const container = document.createElement("div")
  document.body.append(container)
  const unmount = render(
    () =>
      createComponent(SessionLoadErrorGate, {
        sessionID: SESSION_ID,
        preserveLoaded: true,
        get children() {
          const content = document.createElement("div")
          content.setAttribute("data-testid", "loaded-session")
          content.textContent = "已加载内容"
          return content
        },
      }),
    container,
  )
  try {
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(container.querySelector('[data-testid="session-load-error"]')).toBeNull()
    expect(container.querySelector('[data-testid="loaded-session"]')).not.toBeNull()
  } finally {
    unmount()
    container.remove()
    for (const spy of spies) spy.mockRestore()
  }
})

test("SessionLoadErrorPanel：直接渲染时给出标题、详情与重试", async () => {
  const spy = spyOn(languageContext, "useLanguage").mockReturnValue({
    t: (key: string) => key,
  } as unknown as ReturnType<typeof languageContext.useLanguage>)
  const container = document.createElement("div")
  document.body.append(container)
  let retried = 0
  const unmount = render(
    () =>
      createComponent(SessionLoadErrorPanel, {
        message: "detail text",
        onRetry: () => {
          retried += 1
        },
      }),
    container,
  )
  try {
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("session.load.error.title")
    expect(container.querySelector('[data-testid="session-load-error-detail"]')?.textContent).toBe("detail text")
    ;(container.querySelector('[data-testid="session-load-error-retry"]') as HTMLButtonElement).click()
    expect(retried).toBe(1)
  } finally {
    unmount()
    container.remove()
    spy.mockRestore()
  }
})
