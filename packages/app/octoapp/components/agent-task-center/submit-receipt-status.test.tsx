import { describe, expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import { SubmitReceipts } from "../../context/submit-receipt"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "submit-receipt-dom-test",
  setup(build) {
    build.onLoad({ filter: /submit-receipt-status\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid view could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { SubmitReceiptStatus } = await import("../submit-receipt-status")

const mount = (sessionID: string, hideAccepted = false) => {
  SubmitReceipts.reset()
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(() => createComponent(SubmitReceiptStatus, { sessionID, hideAccepted }), root)
  return { root, dispose }
}

async function waitFor(check: () => boolean) {
  const deadline = Date.now() + 1000
  while (!check() && Date.now() < deadline) await Bun.sleep(5)
  return check()
}

describe("SubmitReceiptStatus", () => {
  test("shows queued/submitting rows only for the active session", async () => {
    const { root, dispose } = mount("ses_1")
    try {
      SubmitReceipts.start("ses_1", "msg_1")
      SubmitReceipts.queued("ses_2", "msg_other")
      expect(await waitFor(() => root.querySelectorAll('[data-submit-receipt="submitting"]').length === 1)).toBe(true)
      expect(root.textContent).toContain("正在提交")
      expect(root.textContent).not.toContain("已入队")

      SubmitReceipts.queued("ses_1", "msg_1")
      expect(await waitFor(() => root.querySelectorAll('[data-submit-receipt="queued"]').length === 1)).toBe(true)
      expect(root.textContent).toContain("已入队")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("native sessions hide accepted rows because the queue dock carries them", async () => {
    const { root, dispose } = mount("ses_1", true)
    try {
      SubmitReceipts.start("ses_1", "msg_1")
      await Bun.sleep(30)
      expect(root.querySelectorAll("[data-submit-receipt]").length).toBe(0)
      SubmitReceipts.queued("ses_1", "msg_1")
      await Bun.sleep(30)
      expect(root.querySelectorAll("[data-submit-receipt]").length).toBe(0)

      // Only the rows the queue dock cannot carry stay visible.
      SubmitReceipts.retry("ses_1", "msg_1", "服务端未找到该消息")
      expect(await waitFor(() => root.querySelectorAll('[data-submit-receipt="retry"]').length === 1)).toBe(true)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("offers a safe retry and can be dismissed after an explicit confirmation", async () => {
    const { root, dispose } = mount("ses_1")
    try {
      let retried = 0
      SubmitReceipts.start("ses_1", "msg_1", () => (retried += 1))
      SubmitReceipts.retry("ses_1", "msg_1", "服务端未找到该消息")
      expect(await waitFor(() => root.querySelectorAll('[data-submit-receipt="retry"]').length === 1)).toBe(true)
      expect(root.textContent).toContain("可安全重试")

      ;(root.querySelector("[data-submit-receipt-retry]") as HTMLButtonElement).click()
      expect(retried).toBe(1)

      // M10-0-5: an unconfirmed receipt needs a second, explicit confirmation.
      const close = [...root.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === "关闭")
      ;(close as HTMLButtonElement).click()
      expect(await waitFor(() => root.querySelector("[data-submit-receipt-confirm]") !== null)).toBe(true)
      expect(root.querySelectorAll("[data-submit-receipt]").length).toBe(1)

      ;(root.querySelector("[data-submit-receipt-confirm]") as HTMLButtonElement).click()
      expect(await waitFor(() => root.querySelectorAll("[data-submit-receipt]").length === 0)).toBe(true)
    } finally {
      dispose()
      root.remove()
    }
  })
})
