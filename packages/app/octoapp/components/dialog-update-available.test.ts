import { expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { Platform } from "../context/platform"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "update-dialog-dom-test",
  setup(build) {
    build.onLoad({ filter: /(?:dialog-update-available|update-description|dialog|i18n|icon-button|icon|platform|helper)\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Update dialog could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const { DialogProvider, useDialog } = await import("@opencode-ai/ui/context/dialog")
const { PlatformProvider } = await import("../context/platform")
const { useUpdateAvailableDialog } = await import("./dialog-update-available")

function mount(os: "windows" | "macos", updateAndRestart: Platform["updateAndRestart"] = async () => {}) {
  const state = { openedLinks: 0, closed: 0 }
  const controls = { open: (_forced: boolean) => {}, close: () => {}, forceClose: () => {}, replace: () => {} }
  function Harness() {
    const dialog = useDialog()
    const show = useUpdateAvailableDialog()
    controls.open = (forced) => show("3.3.3", "更新说明", () => { state.closed += 1 }, forced)
    controls.close = () => dialog.close()
    controls.forceClose = () => dialog.close(true)
    controls.replace = () => dialog.show(() => "其他弹窗")
    return null
  }
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => createComponent(PlatformProvider, {
    value: {
      platform: "desktop", os, openLink: () => { state.openedLinks += 1 },
      restart: async () => {}, back: () => {}, forward: () => {}, notify: async () => {}, updateAndRestart,
    },
    get children() {
      return createComponent(DialogProvider, { get children() { return createComponent(Harness, {}) } })
    },
  }), container)
  return { state, controls, dispose: () => { dispose(); container.remove() } }
}

const content = () => document.querySelector(".octo-update-dialog")
const upgrade = () => document.querySelector<HTMLButtonElement>(".octo-update-dialog-upgrade")!

const waitFor = async (check: () => boolean, timeout = 2000) => {
  const deadline = Date.now() + timeout
  while (!check() && Date.now() < deadline) await Bun.sleep(10)
  return check()
}

test.each(["escape", "overlay", "close"] as const)("ordinary updates remain dismissible via %s", async (action) => {
  const app = mount("windows")
  try {
    app.controls.open(false)
    expect(await waitFor(() => document.querySelector(".octo-update-dialog-close") !== null)).toBe(true)
    expect(document.querySelector(".octo-update-dialog-close")).not.toBeNull()
    expect(document.querySelector(".octo-update-dialog-later")).not.toBeNull()
    if (action === "escape") window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    if (action === "overlay") document.querySelector<HTMLElement>('[data-component="dialog-overlay"]')!.click()
    if (action === "close") app.controls.close()
    await Bun.sleep(150)
    expect(content()).toBeNull()
    expect(app.state.closed).toBe(1)
  } finally { app.dispose() }
})

test.each(["windows", "macos"] as const)("forced %s updates block all dismissal paths and dialog replacement", async (os) => {
  const app = mount(os)
  try {
    app.controls.open(true)
    expect(await waitFor(() => content() !== null)).toBe(true)
    expect(document.querySelector(".octo-update-dialog-close")).toBeNull()
    expect(document.querySelector(".octo-update-dialog-later")).toBeNull()
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    document.querySelector<HTMLElement>('[data-component="dialog-overlay"]')!.click()
    app.controls.close()
    app.controls.replace()
    await Bun.sleep(150)
    expect(content()).not.toBeNull()
    expect(app.state.closed).toBe(0)
    if (os === "macos") {
      upgrade().click()
      expect(await waitFor(() => app.state.openedLinks === 1)).toBe(true)
      expect(content()).not.toBeNull()
    }
  } finally { app.dispose() }
})

test.each([
  ["busy", "还有任务正在进行，等任务结束后就可以更新了。", "重新检查"],
  ["download", "更新包下载未完成，请检查网络后重试。", "重新下载"],
  ["install", "更新包已下载，请稍后再试。", "重试安装"],
] as const)("Windows update resumes directly after %s", async (issue, message, action) => {
  const state = { attempts: 0 }
  const app = mount("windows", async (progress) => {
    state.attempts += 1
    if (state.attempts === 1) return issue
    progress?.(42)
  })
  try {
    app.controls.open(true)
    expect(await waitFor(() => content() !== null)).toBe(true)
    upgrade().click()
    await Bun.sleep(10)
    expect(content()?.querySelector('[role="status"]')?.textContent).toBe(message)
    expect(content()?.querySelector(".octo-update-dialog-progress")).toBeNull()
    expect(upgrade().textContent).toBe(action)
    upgrade().click()
    await Bun.sleep(10)
    expect(state.attempts).toBe(2)
    expect(upgrade().textContent).toBe("下载中 42%")
    expect(content()?.querySelector('[role="status"]')).toBeNull()
  } finally { app.dispose() }
})

test("forced Windows update hides unexpected IPC errors and allows retry", async () => {
  const state = { attempts: 0 }
  const app = mount("windows", async () => { state.attempts += 1; throw new Error("Error invoking remote method 'install-update': Agent") })
  try {
    app.controls.open(true)
    await Bun.sleep(10)
    upgrade().click()
    await Bun.sleep(10)
    expect(upgrade().textContent).toBe("重试")
    expect(content()?.querySelector('[role="status"]')?.textContent).toBe("暂时无法完成更新，请稍后再试。")
    expect(upgrade().disabled).toBe(false)
    upgrade().click()
    expect(await waitFor(() => state.attempts === 2)).toBe(true)
    app.controls.close()
    await Bun.sleep(150)
    expect(content()).not.toBeNull()
  } finally { app.dispose() }
})

test("a protected dialog can still be closed by its owner with an explicit force close", async () => {
  const app = mount("windows")
  try {
    app.controls.open(true)
    await Bun.sleep(10)
    expect(content()).not.toBeNull()
    app.controls.close()
    await Bun.sleep(150)
    expect(content()).not.toBeNull()
    app.controls.forceClose()
    await Bun.sleep(150)
    expect(content()).toBeNull()
    expect(app.state.closed).toBe(1)
  } finally { app.dispose() }
})

test("rechecking tasks after a completed download skips the download UI", async () => {
  const state = { attempts: 0 }
  const app = mount("windows", async (progress) => {
    state.attempts += 1
    if (state.attempts === 1) {
      progress?.(100)
      progress?.("checking")
      return "busy"
    }
    progress?.("installing")
  })
  try {
    app.controls.open(true)
    await Bun.sleep(10)
    upgrade().click()
    await Bun.sleep(10)
    expect(upgrade().textContent).toBe("重新检查")
    upgrade().click()
    expect(upgrade().textContent).toBe("正在检查任务…")
    expect(upgrade().disabled).toBe(true)
    expect(content()?.querySelector(".octo-update-dialog-progress")).toBeNull()
    await Bun.sleep(10)
    expect(upgrade().textContent).toBe("正在准备安装…")
    expect(content()?.querySelector(".octo-update-dialog-progress")).toBeNull()
    expect(content()?.querySelector('[role="status"]')).toBeNull()
  } finally { app.dispose() }
})
