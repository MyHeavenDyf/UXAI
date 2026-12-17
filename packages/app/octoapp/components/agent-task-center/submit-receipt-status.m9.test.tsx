import { describe, expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import { SubmitReceipts } from "../../context/submit-receipt"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "submit-receipt-m9-dom-test",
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

describe("M9-23 receipt rows follow the theme", () => {
  test("no hardcoded light-theme colors: every color comes from an --octo-* variable", async () => {
    const { root, dispose } = mount("ses_1")
    try {
      SubmitReceipts.start("ses_1", "msg_1", () => undefined)
      SubmitReceipts.retry("ses_1", "msg_1", "服务端未找到该消息")
      expect(await waitFor(() => root.querySelector('[data-submit-receipt="retry"]') !== null)).toBe(true)

      const row = root.querySelector('[data-submit-receipt="retry"]') as HTMLElement
      const nodes = [row, ...row.querySelectorAll("*")] as HTMLElement[]
      const colorish = /^(color|background|background-color|border|border-color|border-top|border-bottom)$/
      for (const node of nodes) {
        const declarations = (node.getAttribute("style") ?? "")
          .split(";")
          .map((entry) => entry.trim())
          .filter(Boolean)
          .map((entry) => entry.split(/:(.*)/s).map((part) => part.trim()) as [string, string])
        for (const [property, value] of declarations) {
          // `border: none` / `transparent` carry no light-theme color at all.
          if (!colorish.test(property) || value === "none" || value === "transparent") continue
          // A hardcoded light-theme color stays unreadable in the dark theme.
          expect(`${property}: ${value}`).toContain("var(--octo-")
        }
      }
      // The row itself and its retry button both carry themed colors.
      expect(row.getAttribute("style")).toContain("var(--octo-")
      expect(row.querySelector("[data-submit-receipt-retry]")!.getAttribute("style")).toContain("var(--octo-")
    } finally {
      dispose()
      root.remove()
    }
  })
})
