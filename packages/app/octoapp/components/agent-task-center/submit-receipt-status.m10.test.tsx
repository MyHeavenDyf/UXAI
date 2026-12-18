import { describe, expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import { SubmitReceipts } from "../../context/submit-receipt"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "submit-receipt-m10-dom-test",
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

const mount = (sessionID: string) => {
  SubmitReceipts.reset()
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(() => createComponent(SubmitReceiptStatus, { sessionID }), root)
  return { root, dispose }
}

async function waitFor(check: () => boolean) {
  const deadline = Date.now() + 1000
  while (!check() && Date.now() < deadline) await Bun.sleep(5)
  return check()
}

const closeButton = (root: HTMLElement) =>
  [...root.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === "关闭") as HTMLButtonElement

const confirmButton = (root: HTMLElement) => root.querySelector("[data-submit-receipt-confirm]") as HTMLButtonElement | null

describe("M10-0-5 unconfirmed receipts cannot be dismissed silently", () => {
  for (const status of ["submitting", "reconciling", "unknown", "retry", "needs-operator"] as const) {
    test(`${status} needs a second confirmation before it is discarded`, async () => {
      const { root, dispose } = mount("ses_1")
      try {
        SubmitReceipts.start("ses_1", "msg_1", () => undefined)
        if (status === "submitting") SubmitReceipts.submitting("ses_1", "msg_1")
        if (status === "reconciling") SubmitReceipts.reconciling("ses_1", "msg_1")
        if (status === "unknown") SubmitReceipts.unknown("ses_1", "msg_1")
        if (status === "retry") SubmitReceipts.retry("ses_1", "msg_1", "服务端未找到该消息")
        if (status === "needs-operator") SubmitReceipts.needsOperator("ses_1", "msg_1", "已对账 6 次仍未确认")

        expect(await waitFor(() => root.querySelectorAll(`[data-submit-receipt="${status}"]`).length === 1)).toBe(true)

        closeButton(root).click()
        await Bun.sleep(20)
        // first click must not discard an unconfirmed receipt
        expect(root.querySelectorAll("[data-submit-receipt]").length).toBe(1)
        expect(SubmitReceipts.forSession("ses_1")().length).toBe(1)
        expect(confirmButton(root)).not.toBeNull()

        confirmButton(root)!.click()
        expect(await waitFor(() => root.querySelectorAll("[data-submit-receipt]").length === 0)).toBe(true)
        expect(SubmitReceipts.forSession("ses_1")()).toEqual([])
      } finally {
        dispose()
        root.remove()
      }
    })
  }

  test("confirmed receipts (queued / failed) still close in one click", async () => {
    const { root, dispose } = mount("ses_1")
    try {
      SubmitReceipts.start("ses_1", "msg_q")
      SubmitReceipts.queued("ses_1", "msg_q")
      expect(await waitFor(() => root.querySelectorAll('[data-submit-receipt="queued"]').length === 1)).toBe(true)
      closeButton(root).click()
      expect(await waitFor(() => root.querySelectorAll("[data-submit-receipt]").length === 0)).toBe(true)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("needs-operator stops promising automatic reconciliation and offers a safe retry", async () => {
    const { root, dispose } = mount("ses_1")
    try {
      let retried = 0
      SubmitReceipts.start("ses_1", "msg_1", () => (retried += 1))
      SubmitReceipts.needsOperator("ses_1", "msg_1", "已对账 6 次仍未确认")
      expect(await waitFor(() => root.querySelectorAll('[data-submit-receipt="needs-operator"]').length === 1)).toBe(true)
      expect(root.textContent).not.toContain("稍后会自动对账")
      expect(root.textContent).toContain("人工")

      ;(root.querySelector("[data-submit-receipt-retry]") as HTMLButtonElement).click()
      expect(retried).toBe(1)
    } finally {
      dispose()
      root.remove()
    }
  })
})
