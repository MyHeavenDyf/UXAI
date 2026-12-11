import { expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "message-history-status-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string") {
        throw new Error("Solid component could not be compiled")
      }
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { MessageHistoryControls } = await import("./message-history-status")

test("failed pages expose retry; recovering preserves the earlier-page loading control", async () => {
  const [state, setState] = createStore({ error: "HTTP 400" as string | undefined, loading: false, more: true, retries: 0, pages: 0 })
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => createComponent(MessageHistoryControls, {
    get error() { return state.error },
    get loading() { return state.loading },
    get more() { return state.more },
    onRetry: async () => {
      setState("retries", (value) => value + 1)
      setState("error", undefined)
    },
    onLoadMore: async () => { setState("pages", (value) => value + 1) },
  }), container)
  try {
    expect(container.querySelector("[role=alert]")?.textContent).toContain("消息加载失败")
    expect(container.querySelector("button")?.textContent).toBe("重试加载消息")
    container.querySelector("button")!.click()
    await Promise.resolve()
    expect(state.retries).toBe(1)
    expect(state.pages).toBe(0)
    expect(container.querySelector("[role=alert]")).toBeNull()
    expect(container.querySelector("button")?.textContent).toBe("加载更早的消息")
    container.querySelector("button")!.click()
    await Promise.resolve()
    expect(state.pages).toBe(1)
    setState("loading", true)
    expect(container.querySelector("button")?.disabled).toBe(true)
    expect(container.querySelector("button")?.textContent).toBe("正在加载…")
    setState("more", false)
    expect(container.querySelector("button")).toBeNull()
  } finally {
    dispose()
    container.remove()
  }
})
