import { afterEach, describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal, type JSX } from "solid-js"
import { render } from "solid-js/web"
import type { Todo } from "@opencode-ai/sdk/v2"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "session-todo-panel-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const [todos, setTodos] = createSignal<Todo[]>([])
const [status, setStatus] = createSignal<"idle" | "busy">("busy")
const todoCalls: Array<{ sessionID: string; force: boolean }> = []

if (process.env.OCTO_SESSION_TODO_UI_TEST) {
  mock.module("@/context/sync", () => ({
    useSync: () => ({
      get data() {
        return { session_status: { ses_todo: { type: status() } } }
      },
      session: {
        todo: async (sessionID: string, opts?: { force?: boolean }) => {
          todoCalls.push({ sessionID, force: opts?.force === true })
          return []
        },
      },
    }),
  }))
  mock.module("@/context/global-sync", () => ({
    useGlobalSync: () => ({
      get data() {
        return { session_todo: { ses_todo: todos() } }
      },
    }),
  }))
  mock.module("@/context/language", () => ({
    useLanguage: () => ({
      t: (key: string, params?: Record<string, string | number>) =>
        params ? `${key}:${Object.values(params).join(",")}` : key,
    }),
  }))
}

const { SessionTodoPanel, SessionTodoPanelView, summarizeTodos } = await import("./session-todo-panel")

const t = (key: string, params?: Record<string, string | number>) =>
  params ? `${key}:${Object.values(params).join(",")}` : key

const task = (content: string, status: string): Todo => ({ content, status, priority: "medium" })

const mount = (node: () => JSX.Element) => {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(node, root)
  return { root, dispose }
}

afterEach(() => {
  setTodos([])
  setStatus("busy")
  todoCalls.length = 0
})

describe("session todo panel", () => {
  test("summarizes todo statuses", () => {
    expect(
      summarizeTodos([
        task("a", "in_progress"),
        task("b", "pending"),
        task("c", "pending"),
        task("d", "completed"),
        task("e", "cancelled"),
      ]),
    ).toEqual({ inProgress: 1, pending: 2, completed: 1, total: 5 })
  })

  test("renders the DSH-style counts and rows", () => {
    const onToggle = mock(() => {})
    const { root, dispose } = mount(() =>
      createComponent(SessionTodoPanelView, {
        todos: [task("读取文档", "in_progress"), task("实现补偿", "pending"), task("收尾", "completed")],
        collapsed: false,
        onToggle,
        t,
        listID: "session-todo-test",
      }),
    )
    try {
      expect(root.querySelector("[data-session-todo-panel]")).not.toBeNull()
      expect(root.querySelector("[data-session-todo-in-progress]")?.textContent).toBe(
        "session.todo.inProgress:1",
      )
      expect(root.querySelector("[data-session-todo-pending]")?.textContent).toBe("session.todo.pending:1")
      expect(root.querySelector("[data-session-todo-completed]")?.textContent).toBe("session.todo.completed:1")
      expect(root.querySelectorAll("[data-session-todo-item]").length).toBe(3)
      expect(root.textContent).toContain("读取文档")
      expect(root.querySelector('[data-session-todo-status="completed"]')?.textContent).toContain("收尾")

      const toggle = root.querySelector("[data-session-todo-toggle]") as HTMLButtonElement | null
      expect(toggle?.getAttribute("aria-expanded")).toBe("true")
      toggle?.click()
      expect(onToggle).toHaveBeenCalledTimes(1)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("hides the list when collapsed", () => {
    const { root, dispose } = mount(() =>
      createComponent(SessionTodoPanelView, {
        todos: [task("读取文档", "pending")],
        collapsed: true,
        onToggle: () => {},
        t,
        listID: "session-todo-test",
      }),
    )
    try {
      expect(root.querySelector("[data-session-todo-list]")).toBeNull()
      const toggle = root.querySelector("[data-session-todo-toggle]") as HTMLButtonElement | null
      expect(toggle?.getAttribute("aria-expanded")).toBe("false")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("mounts the panel on both octo session pages", async () => {
    const insight = await Bun.file(new URL("../pages/insight/index.tsx", import.meta.url)).text()
    const make = await Bun.file(new URL("../pages/make/index.tsx", import.meta.url)).text()
    expect(insight).toContain("<SessionTodoPanel")
    expect(insight).toContain('from "@/components/session-todo-panel"')
    expect(make).toContain("<SessionTodoPanel")
    expect(make.split("<SessionTodoPanel").length - 1).toBe(2)
  })

  const run = process.env.OCTO_SESSION_TODO_UI_TEST ? test : test.skip

  run("loads todos and keeps the panel visible when the session goes idle", async () => {
    setTodos([task("读取文档", "in_progress"), task("实现补偿", "pending")])
    const { root, dispose } = mount(() => createComponent(SessionTodoPanel, { sessionID: "ses_todo" }))
    try {
      for (let attempt = 0; attempt < 80 && !root.querySelector("[data-session-todo-panel]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(root.querySelector("[data-session-todo-panel]")).not.toBeNull()
      expect(root.textContent).toContain("读取文档")
      expect(todoCalls.some((call) => call.sessionID === "ses_todo")).toBe(true)

      setStatus("idle")
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(root.querySelector("[data-session-todo-panel]")).not.toBeNull()
      expect(root.textContent).toContain("读取文档")
    } finally {
      dispose()
      root.remove()
    }
  })

  run("refreshes from the server when the session becomes busy again", async () => {
    setTodos([task("旧任务", "in_progress")])
    const { root, dispose } = mount(() => createComponent(SessionTodoPanel, { sessionID: "ses_todo" }))
    try {
      await new Promise((resolve) => setTimeout(resolve, 20))
      const before = todoCalls.length
      setStatus("idle")
      await new Promise((resolve) => setTimeout(resolve, 20))
      setStatus("busy")
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(todoCalls.length).toBeGreaterThan(before)
      expect(todoCalls.at(-1)?.force).toBe(true)
    } finally {
      dispose()
      root.remove()
    }
  })
})
