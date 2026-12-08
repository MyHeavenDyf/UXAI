import { expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createMemo } from "solid-js"
import { createMemoryHistory, MemoryRouter, Route, useLocation, useNavigate } from "@solidjs/router"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"
import { onCleanup } from "solid-js"
import type { StudioAssetTab } from "./studio-assets"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "studio-assets-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { StudioAssets } = await import("./studio-assets")

test.each(["conversation", "board"] as const)(
  "assets mount only the selected %s page and preserve conversation controls",
  (tab) => {
    const [state, setState] = createStore({ tab: tab as StudioAssetTab })
    const mounted: string[] = []
    const disposed: string[] = []
    const container = document.createElement("div")
    document.body.append(container)
    const dispose = render(
      () =>
        createComponent(StudioAssets, {
          get tab() {
            return state.tab
          },
          onTab: (value) => setState("tab", value),
          conversation: () => {
            mounted.push("conversation")
            onCleanup(() => disposed.push("conversation"))
            const page = document.createElement("div")
            page.textContent = "全部 图片 视频 筛选 排序 批量管理"
            return page
          },
          board: () => {
            mounted.push("board")
            onCleanup(() => disposed.push("board"))
            const page = document.createElement("div")
            page.textContent = "新建画布"
            return page
          },
        }),
      container,
    )
    try {
      expect(mounted).toEqual([tab])
      expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(
        tab === "board" ? "画布" : "对话",
      )
      const panel = container.querySelector('[role="tabpanel"]')!
      expect(panel.textContent).toBe(tab === "board" ? "新建画布" : "全部 图片 视频 筛选 排序 批量管理")
      Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
        .find((button) => button.textContent === (tab === "board" ? "对话" : "画布"))!
        .click()
      expect(disposed).toEqual([tab])
      expect(mounted).toEqual([tab, tab === "board" ? "conversation" : "board"])
      expect(panel.getAttribute("aria-labelledby")).toBe(container.querySelector('[aria-selected="true"]')!.id)
    } finally {
      dispose()
      container.remove()
    }
  },
)

test("assets keyboard navigation switches panels and focuses the selected tab", () => {
  const [state, setState] = createStore({ tab: "conversation" as StudioAssetTab })
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(StudioAssets, {
        get tab() {
          return state.tab
        },
        onTab: (tab) => setState("tab", tab),
        conversation: () => document.createTextNode("original"),
        board: () => document.createTextNode("boards"),
      }),
    container,
  )
  try {
    const tabs = container.querySelector('[role="tablist"]')!
    tabs.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }))
    expect(state.tab).toBe("board")
    expect(document.activeElement?.textContent).toBe("画布")
    expect(container.querySelector('[role="tabpanel"]')?.textContent).toBe("boards")
    tabs.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }))
    expect(state.tab).toBe("conversation")
    expect(document.activeElement?.textContent).toBe("对话")
  } finally {
    dispose()
    container.remove()
  }
})

test("assets keyboard navigation keeps focus on the target tab across router transitions", async () => {
  const history = createMemoryHistory()
  history.set({ value: "/studio?history=1&tab=board", replace: true, scroll: false })
  const container = document.createElement("div")
  document.body.append(container)
  function Page() {
    const location = useLocation()
    const navigate = useNavigate()
    const tab = createMemo<StudioAssetTab>(() =>
      new URLSearchParams(location.search).get("tab") === "board" ? "board" : "conversation",
    )
    return createComponent(StudioAssets, {
      get tab() {
        return tab()
      },
      onTab: (value) => navigate(`/studio?history=1${value === "board" ? "&tab=board" : ""}`),
      conversation: () => document.createTextNode("original"),
      board: () => document.createTextNode("boards"),
    })
  }
  const dispose = render(
    () =>
      createComponent(MemoryRouter, {
        history,
        get children() {
          return createComponent(Route, { path: "/studio", component: Page })
        },
      }),
    container,
  )
  try {
    container.querySelector<HTMLButtonElement>('[aria-selected="true"]')!.focus()
    for (const [key, label] of [
      ["Home", "对话"],
      ["End", "画布"],
      ["ArrowLeft", "对话"],
      ["ArrowRight", "画布"],
    ]) {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))
      await Bun.sleep(0)
      expect(container.querySelector('[aria-selected="true"]')?.textContent).toBe(label)
      expect(document.activeElement?.id).toBe(container.querySelector('[aria-selected="true"]')?.id)
      expect(document.activeElement?.getAttribute("tabindex")).toBe("0")
    }
  } finally {
    dispose()
    container.remove()
  }
})
