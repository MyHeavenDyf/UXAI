import { expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"
import type { StudioSessionLoadState } from "./studio-session-data"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "studio-session-load-state-dom-test",
  setup(build) {
    build.onLoad({ filter: /studio-session-load-state\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Studio load state could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { StudioSessionLoadState: LoadState } = await import("./studio-session-load-state")

function setup(initial: StudioSessionLoadState, hasContent = false) {
  const [state, setState] = createStore(initial)
  const container = document.createElement("div")
  document.body.append(container)
  let retries = 0
  const unmount = render(
    () =>
      createComponent(LoadState, {
        state,
        hasContent,
        onRetry: () => {
          retries++
        },
      }),
    container,
  )
  return {
    container,
    setState,
    retries: () => retries,
    dispose: () => {
      unmount()
      container.remove()
    },
  }
}

test.each(["idle", "ready", "loading"] as const)("%s does not flash a loading indicator", (phase) => {
  const page = setup({ sessionID: "A", phase, visibleLoading: false })
  try {
    expect(page.container.textContent).toBe("")
  } finally {
    page.dispose()
  }
})

test("only delayed loads without existing content show a loading status", () => {
  const empty = setup({ sessionID: "A", phase: "loading", visibleLoading: true })
  const cached = setup({ sessionID: "A", phase: "loading", visibleLoading: true }, true)
  const blank = setup({ phase: "idle", visibleLoading: false })
  try {
    expect(empty.container.querySelector('[role="status"]')?.textContent).toBe("正在加载对话…")
    expect(cached.container.textContent).toBe("")
    expect(blank.container.textContent).toBe("")
  } finally {
    empty.dispose()
    cached.dispose()
    blank.dispose()
  }
})

test("request failures expose one retry button and disable it while retrying", () => {
  const page = setup({ sessionID: "A", phase: "error", visibleLoading: false, errorKind: "request" })
  try {
    expect(page.container.querySelectorAll('[role="alert"]')).toHaveLength(1)
    expect(page.container.textContent).toContain("对话加载失败")
    const retry = page.container.querySelector("button")!
    retry.click()
    expect(page.retries()).toBe(1)
    page.setState("phase", "loading")
    expect(retry.disabled).toBe(true)
    retry.click()
    expect(page.retries()).toBe(1)
    page.setState({ phase: "ready", errorKind: undefined })
    expect(page.container.textContent).toBe("")
  } finally {
    page.dispose()
  }
})

test("refresh errors use a non-overlay notice when cached content exists", () => {
  const page = setup({ sessionID: "A", phase: "error", visibleLoading: false, errorKind: "request" }, true)
  try {
    expect(page.container.querySelector(".studio-session-load-state-inline")).not.toBeNull()
    expect(page.container.textContent).toContain("已保留当前内容")
    expect(page.container.querySelectorAll("button")).toHaveLength(1)
  } finally {
    page.dispose()
  }
})

test("synchronization conflicts offer retry without reporting a request failure", () => {
  const page = setup({ sessionID: "A", phase: "error", visibleLoading: false, errorKind: "sync" }, true)
  try {
    expect(page.container.textContent).toContain("对话仍在更新")
    expect(page.container.textContent).not.toContain("失败")
    page.container.querySelector("button")!.click()
    expect(page.retries()).toBe(1)
    page.setState("phase", "loading")
    expect(page.container.textContent).toContain("正在同步对话")
    expect(page.container.querySelector("button")!.disabled).toBe(true)
    page.setState({ phase: "ready", errorKind: undefined })
    expect(page.container.textContent).toBe("")
  } finally {
    page.dispose()
  }
})

test.each(["not-found", "invalid-session"] as const)("%s is explicit and offers no misleading retry", (errorKind) => {
  const page = setup({ sessionID: "A", phase: "error", visibleLoading: false, errorKind })
  try {
    expect(page.container.querySelector('[role="alert"]')).not.toBeNull()
    expect(page.container.querySelector("button")).toBeNull()
  } finally {
    page.dispose()
  }
})
