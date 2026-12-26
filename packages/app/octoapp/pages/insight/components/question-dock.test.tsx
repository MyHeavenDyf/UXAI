import { describe, expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import { QuestionDockView } from "./question-dock"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "question-dock-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const labels = {
  dismiss: "Dismiss",
  back: "Back",
  next: "Next",
  submit: "Submit",
  typeOwnAnswer: "Type your own answer",
  customPlaceholder: "Other",
  singleHint: "Choose one",
  multiHint: "Choose one or more",
  questions: "Questions",
  progress: (current: number, total: number) => `${current}/${total}`,
}

describe("M14 plan review question dock", () => {
  test("renders the plan detail before the review options", async () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(QuestionDockView, {
          questions: [
            {
              id: "plan-review",
              header: "Plan review",
              question: "Approve this plan and leave plan mode?",
              detail: "# Plan\n\n- step one\n- step two",
              options: [
                { label: "Approve plan", description: "Leave plan mode" },
                { label: "Keep planning", description: "Stay in plan mode" },
              ],
              custom: true,
            },
          ],
          labels,
          onReply: () => {},
          onReject: () => {},
        }),
      root,
    )
    try {
      const detail = root.querySelector('[data-slot="question-detail"]')
      expect(detail).not.toBeNull()
      expect(detail?.textContent).toContain("# Plan")
      expect(detail?.textContent).toContain("- step two")
    } finally {
      dispose()
      root.remove()
    }
  })
})
