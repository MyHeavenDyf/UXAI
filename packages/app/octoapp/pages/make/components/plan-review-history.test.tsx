import { describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "plan-review-history-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const enabled = process.env.OCTO_M15_PLAN_REVIEW_UI_TEST === "1"
if (enabled) {
  mock.module("@/context/language", () => ({
    useLanguage: () => ({ t: (key: string) => key }),
  }))
  mock.module("@opencode-ai/ui/markdown", () => ({
    Markdown: (props: { text: string }) => <div data-test-markdown>{props.text}</div>,
  }))
}

const { PlanReviewHistoryCard } = enabled ? await import("./tool-call-card") : { PlanReviewHistoryCard: undefined }

describe("M15 T7 historical plan review", () => {
  const skip = enabled ? test : test.skip

  skip("reopens a plan read-only without approve actions", async () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(PlanReviewHistoryCard!, {
          call: {
            id: "plan-review-1",
            name: "exit_plan_mode",
            status: "done",
            input: { plan: "# Plan\n\n- step one" },
            decision: "approved",
          },
        }),
      root,
    )
    try {
      expect(root.querySelector("[data-plan-review-history]")).not.toBeNull()
      expect(root.textContent).toContain("plan.review.approved")
      expect(root.textContent).not.toContain("# Plan")
      const toggle = root.querySelector("[data-plan-review-history] button") as HTMLButtonElement
      toggle.click()
      for (let attempt = 0; attempt < 20 && !root.querySelector("[data-test-markdown]"); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      expect(root.querySelector("[data-test-markdown]")?.textContent).toContain("# Plan")
      expect(root.textContent).toContain("plan.review.readonly")
      expect(root.querySelectorAll("[data-plan-review-history] button").length).toBe(1)
      expect(root.textContent).not.toContain("Approve")
    } finally {
      dispose()
      root.remove()
    }
  })
})
