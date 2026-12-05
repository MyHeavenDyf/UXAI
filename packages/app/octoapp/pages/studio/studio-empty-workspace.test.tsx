import { afterEach, expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "studio-empty-workspace-dom-test",
  setup(build) {
    build.onLoad({ filter: /studio-empty-workspace\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Studio empty workspace could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { StudioEmptyWorkspace } = await import("./studio-empty-workspace")

function setup() {
  const [state, setState] = createStore<{
    status: "loading" | "partial" | "complete"
    permissionStatus: "loading" | "ready" | "error"
    settingsReady: boolean
  }>({ status: "loading", permissionStatus: "loading", settingsReady: false })
  const container = document.createElement("div")
  document.body.append(container)
  const unmount = render(() => createComponent(StudioEmptyWorkspace, {
    get status() { return state.status },
    get permissionStatus() { return state.permissionStatus },
    get settingsReady() { return state.settingsReady },
    get children() { return document.createElement("textarea") },
  }), container)
  afterEach(() => {
    unmount()
    container.remove()
  })
  return { container, setState }
}

test("keeps the editor unmounted until partial status, permissions and settings are available", () => {
  const page = setup()
  expect(page.container.querySelector('[role="status"]')?.getAttribute("aria-label")).toBe("正在加载 Studio")
  expect(page.container.querySelector("textarea")).toBeNull()
  page.setState("status", "partial")
  expect(page.container.querySelector("textarea")).toBeNull()
  page.setState("permissionStatus", "ready")
  expect(page.container.querySelector("textarea")).toBeNull()
  page.setState("settingsReady", true)
  expect(page.container.querySelector("textarea")).not.toBeNull()
  expect(page.container.querySelector('[role="status"]')).toBeNull()
})

test.each(["ready", "error"] as const)("permission %s releases the skeleton without waiting for complete", (permissionStatus) => {
  const page = setup()
  page.setState({ status: "partial", permissionStatus, settingsReady: true })
  expect(page.container.querySelector("textarea")).not.toBeNull()
  expect(page.container.querySelector('[role="status"]')).toBeNull()
})

test("settings and permissions alone do not release a loading directory", () => {
  const page = setup()
  page.setState({ permissionStatus: "ready", settingsReady: true })
  expect(page.container.querySelector("textarea")).toBeNull()
  page.setState("status", "complete")
  expect(page.container.querySelector("textarea")).not.toBeNull()
})

test("permission retries and background refreshes preserve the editor, draft and focus", () => {
  const page = setup()
  page.setState({ status: "partial", permissionStatus: "ready", settingsReady: true })
  const editor = page.container.querySelector("textarea")!
  editor.value = "正在编辑的提示词"
  editor.focus()
  page.setState({ status: "loading", permissionStatus: "loading", settingsReady: false })
  expect(page.container.querySelector("textarea")).toBe(editor)
  expect(editor.value).toBe("正在编辑的提示词")
  expect(document.activeElement).toBe(editor)
  expect(page.container.querySelector('[role="status"]')).toBeNull()
})
