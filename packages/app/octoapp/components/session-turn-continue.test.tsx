import { expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { AssistantMessage, Message } from "@opencode-ai/sdk/v2"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "session-turn-continue-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const { SessionTurn } = await import("@opencode-ai/ui/session-turn")
const { DataProvider, DialogProvider, FileComponentProvider } = await import("@opencode-ai/ui/context")
const { MarkedProvider } = await import("@opencode-ai/ui/context/marked")

const sessionID = "ses_continue"
const userID = "msg_user"
const assistantID = "msg_assistant"

const user: Message = {
  id: userID,
  sessionID,
  role: "user",
  time: { created: 1 },
  agent: "build",
  model: { providerID: "test", modelID: "test-model" },
  tools: {},
}

const assistant: AssistantMessage = {
  id: assistantID,
  sessionID,
  role: "assistant",
  time: { created: 2 },
  parentID: userID,
  modelID: "test-model",
  providerID: "test",
  mode: "primary",
  agent: "build",
  path: { cwd: "/tmp", root: "/tmp" },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  error: {
    name: "LocalInterruptionError",
    data: { message: "模型凭证已变更，请重试", reason: "auth-changed" },
  },
}

function mount(input: {
  active: boolean
  onContinue?: () => void | Promise<void>
  error?: AssistantMessage["error"]
  parts?: unknown[]
  messages?: Message[]
}) {
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(DialogProvider, {
        get children() {
          return createComponent(FileComponentProvider, {
            component: () => null,
            get children() {
              return createComponent(MarkedProvider, {
                get children() {
                  return createComponent(DataProvider, {
                    data: {
                      session: [],
                      session_status: { [sessionID]: { type: input.active ? "busy" : "idle" } },
                      session_diff: {},
                      message: {},
                      part: input.parts ? ({ [assistantID]: input.parts } as never) : {},
                    },
                    directory: "/tmp",
                    get children() {
                      return createComponent(SessionTurn, {
                        sessionID,
                        messageID: userID,
                        messages: input.messages ?? [user, { ...assistant, error: input.error ?? assistant.error }],
                        actions: input.onContinue ? { onContinue: input.onContinue } : {},
                        active: input.active,
                        status: { type: input.active ? "busy" : "idle" },
                      })
                    },
                  })
                },
              })
            },
          })
        },
      }),
    container,
  )
  return { container, dispose }
}

test("shows continue for an interrupted idle turn and invokes the action", () => {
  const calls: string[] = []
  const mounted = mount({ active: false, onContinue: () => {
      calls.push("continue")
    } })
  try {
    const button = mounted.container.querySelector<HTMLButtonElement>('[data-slot="session-turn-continue"] button')
    expect(button?.textContent).toContain("Continue generating")
    button?.click()
    expect(calls).toEqual(["continue"])
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("partial APIError hides the fatal card but keeps content and continue", () => {
  const mounted = mount({
    active: false,
    onContinue: () => {},
    error: { name: "APIError", data: { message: "upstream failed" } } as AssistantMessage["error"],
    parts: [{ id: "p1", messageID: assistantID, sessionID, type: "text", text: "partial", time: { start: 1, end: 2 } }],
  })
  try {
    expect(mounted.container.querySelector(".error-card")).toBeNull()
    expect(mounted.container.querySelector('[data-slot="session-turn-partial"]')?.textContent).toContain("已保留生成内容")
    expect(mounted.container.querySelector('[data-slot="session-turn-continue"] button')).not.toBeNull()
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("deterministic auth failure keeps content, hides continue and shows friendly copy", () => {
  const mounted = mount({
    active: false,
    onContinue: () => {},
    error: { name: "APIError", data: { message: "Unauthorized", statusCode: 401 } } as AssistantMessage["error"],
    parts: [{ id: "p1", messageID: assistantID, sessionID, type: "text", text: "partial", time: { start: 1, end: 2 } }],
  })
  try {
    expect(mounted.container.querySelector(".error-card")?.textContent).toContain("登录已失效，请重新登录")
    expect(mounted.container.querySelector('[data-slot="session-turn-continue"]')).toBeNull()
    expect(mounted.container.textContent).toContain("partial")
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("minute limit keeps the real reason when partial content exists", () => {
  const mounted = mount({
    active: false,
    onContinue: () => {},
    error: {
      name: "APIError",
      data: { message: "超出分钟限制", statusCode: 429 },
    } as AssistantMessage["error"],
    parts: [{ id: "p1", messageID: assistantID, sessionID, type: "text", text: "partial", time: { start: 1, end: 2 } }],
  })
  try {
    expect(mounted.container.querySelector(".error-card")).toBeNull()
    expect(mounted.container.querySelector('[data-slot="session-turn-partial"]')?.textContent).toContain(
      "已超出每分钟请求限制，请稍后继续。",
    )
    expect(mounted.container.querySelector('[data-slot="session-turn-continue"] button')).not.toBeNull()
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("minute limit without content asks to retry without an invalid continue button", () => {
  const mounted = mount({
    active: false,
    onContinue: () => {},
    error: {
      name: "APIError",
      data: { message: "超出分钟限制", statusCode: 429 },
    } as AssistantMessage["error"],
    parts: [],
  })
  try {
    expect(mounted.container.querySelector('[data-slot="session-turn-partial"]')?.textContent).toContain(
      "已超出每分钟请求限制，请稍后重试。",
    )
    expect(mounted.container.querySelector('[data-slot="session-turn-continue"]')).toBeNull()
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("completed tool only uses task-step wording", () => {
  const mounted = mount({
    active: false,
    onContinue: () => {},
    error: {
      name: "StreamIncompleteError",
      data: { message: "Response stream ended without a finish reason." },
    } as AssistantMessage["error"],
    parts: [
      {
        id: "p1",
        messageID: assistantID,
        sessionID,
        type: "tool",
        tool: "bash",
        callID: "call-1",
        state: { status: "completed", input: {}, time: { start: 1 } },
      },
    ],
  })
  try {
    expect(mounted.container.querySelector('[data-slot="session-turn-partial"]')?.textContent).toContain(
      "已保留完成的任务步骤。",
    )
    expect(mounted.container.querySelector('[data-slot="session-turn-continue"] button')).not.toBeNull()
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("double click continue triggers only one request", async () => {
  let calls = 0
  let resolve!: () => void
  const pending = new Promise<void>((done) => {
    resolve = done
  })
  const mounted = mount({
    active: false,
    onContinue: () => {
      calls += 1
      return pending
    },
  })
  try {
    const button = mounted.container.querySelector<HTMLButtonElement>('[data-slot="session-turn-continue"] button')
    expect(button).not.toBeNull()
    button?.click()
    button?.click()
    expect(calls).toBe(1)
    expect(button?.disabled).toBe(true)
    resolve()
    await Promise.resolve()
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("unknown tool state blocks continue even when text exists", () => {
  const mounted = mount({
    active: false,
    onContinue: () => {},
    error: { name: "APIError", data: { message: "upstream failed" } } as AssistantMessage["error"],
    parts: [
      { id: "p1", messageID: assistantID, sessionID, type: "text", text: "partial", time: { start: 1, end: 2 } },
      {
        id: "p2",
        messageID: assistantID,
        sessionID,
        type: "tool",
        tool: "bash",
        callID: "call-1",
        state: { status: "running", input: {}, time: { start: 1 } },
      },
    ],
  })
  try {
    expect(mounted.container.querySelector('[data-slot="session-turn-continue"]')).toBeNull()
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("a later successful assistant message hides an older error", () => {
  const success: AssistantMessage = {
    ...assistant,
    id: "msg_assistant_success",
    time: { created: 3 },
    error: undefined,
    finish: "stop",
  }
  const mounted = mount({
    active: false,
    messages: [user, assistant, success],
  })
  try {
    expect(mounted.container.querySelector(".error-card")).toBeNull()
    expect(mounted.container.querySelector('[data-slot="session-turn-partial"]')).toBeNull()
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("connection reset with partial content keeps the content and offers continue", () => {
  const mounted = mount({
    active: false,
    onContinue: () => {},
    error: {
      name: "APIError",
      data: { message: "连接中断", code: "ECONNRESET", isRetryable: true },
    } as AssistantMessage["error"],
    parts: [{ id: "p1", messageID: assistantID, sessionID, type: "text", text: "partial", time: { start: 1, end: 2 } }],
  })
  try {
    expect(mounted.container.querySelector(".error-card")).toBeNull()
    expect(mounted.container.querySelector('[data-slot="session-turn-partial"]')?.textContent).toContain(
      "连接中断，已保留生成内容。",
    )
    expect(mounted.container.querySelector('[data-slot="session-turn-continue"] button')).not.toBeNull()
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("connection reset without content keeps retry copy and does not offer continue", () => {
  const mounted = mount({
    active: false,
    onContinue: () => {},
    error: {
      name: "APIError",
      data: { message: "连接中断", code: "ECONNRESET", isRetryable: true },
    } as AssistantMessage["error"],
    parts: [],
  })
  try {
    expect(mounted.container.querySelector(".error-card")?.textContent).toContain("连接中断，请重试。")
    expect(mounted.container.querySelector('[data-slot="session-turn-continue"]')).toBeNull()
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("retryAt blocks continue until the fixed recovery time", async () => {
  let calls = 0
  const mounted = mount({
    active: false,
    onContinue: () => {
      calls += 1
    },
    error: {
      name: "APIError",
      data: {
        message: "超出分钟限制",
        statusCode: 429,
        isRetryable: true,
        metadata: { retryAt: String(Date.now() + 300) },
      },
    } as AssistantMessage["error"],
    parts: [{ id: "p1", messageID: assistantID, sessionID, type: "text", text: "partial", time: { start: 1, end: 2 } }],
  })
  try {
    const button = mounted.container.querySelector<HTMLButtonElement>('[data-slot="session-turn-continue"] button')
    expect(button).not.toBeNull()
    expect(button?.disabled).toBe(true)
    const info = mounted.container.querySelector('[data-slot="session-recovery-retry-info"]')?.textContent ?? ""
    expect(info).toContain("秒后可继续")
    expect(info).not.toContain("预计")
    expect(mounted.container.textContent).not.toContain("请稍后继续。1")
    button?.click()
    expect(calls).toBe(0)
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(button?.disabled).toBe(false)
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("a historical turn keeps its notice but cannot continue the latest task", () => {
  const laterUser: Message = {
    ...user,
    id: "msg_user_later",
    time: { created: 3 },
  }
  const laterAssistant: AssistantMessage = {
    ...assistant,
    id: "msg_assistant_later",
    parentID: laterUser.id,
    time: { created: 4 },
    error: undefined,
    finish: "stop",
  }
  const mounted = mount({
    active: false,
    onContinue: () => {},
    messages: [user, assistant, laterUser, laterAssistant],
  })
  try {
    expect(mounted.container.querySelector('[data-slot="session-turn-partial"]')?.textContent).toContain("模型凭证已变更")
    expect(mounted.container.querySelector('[data-slot="session-turn-continue"]')).toBeNull()
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("a completed finish state never renders an active continue button", () => {
  const mounted = mount({
    active: false,
    onContinue: () => {},
    error: { name: "APIError", data: { message: "upstream failed" } } as AssistantMessage["error"],
    messages: [user, { ...assistant, finish: "stop", error: { name: "APIError", data: { message: "upstream failed" } } as AssistantMessage["error"] }],
    parts: [{ id: "p1", messageID: assistantID, sessionID, type: "text", text: "partial", time: { start: 1, end: 2 } }],
  })
  try {
    expect(mounted.container.querySelector('[data-slot="session-turn-continue"]')).toBeNull()
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("daily quota shows the business reason without a continue button", () => {
  const mounted = mount({
    active: false,
    onContinue: () => {},
    error: {
      name: "APIError",
      data: { message: "已超出今日调用次数", statusCode: 429 },
    } as AssistantMessage["error"],
    parts: [{ id: "p1", messageID: assistantID, sessionID, type: "text", text: "partial", time: { start: 1, end: 2 } }],
  })
  try {
    expect(mounted.container.querySelector(".error-card")?.textContent).toContain("已达到今日使用上限")
    expect(mounted.container.querySelector('[data-slot="session-turn-continue"]')).toBeNull()
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test.each([{ active: true, onContinue: true }, { active: false, onContinue: false }])(
  "hides continue when active or action is unavailable",
  (input) => {
    const mounted = mount({
      active: input.active,
      onContinue: input.onContinue ? () => {} : undefined,
    })
    try {
      expect(mounted.container.querySelector('[data-slot="session-turn-continue"]')).toBeNull()
    } finally {
      mounted.dispose()
      mounted.container.remove()
    }
  },
)
