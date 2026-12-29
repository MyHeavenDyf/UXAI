import { describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { QuestionInfo } from "@opencode-ai/sdk/v2"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "native-plan-review-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const enabled = process.env.OCTO_M16_PLAN_REVIEW_UI_TEST === "1"
if (enabled) {
  mock.module("@/context/language", () => ({
    useLanguage: () => ({ t: (key: string) => key }),
  }))
  mock.module("@opencode-ai/ui/markdown", () => ({
    Markdown: (props: { text: string }) => {
      const el = document.createElement("div")
      el.setAttribute("data-test-markdown", "")
      el.textContent = props.text
      return el as never
    },
  }))
}

const { NativePlanReview, isPlanReviewQuestion } = enabled ? await import("./native-plan-review") : { NativePlanReview: undefined, isPlanReviewQuestion: undefined }

const planReview: QuestionInfo = {
  question: "Approve this plan and leave plan mode?",
  header: "Plan review",
  detail: "# S1 Probe Plan\n\n1) survey the boundary surfaces",
  options: [
    { label: "Approve", description: "Leave plan mode; the plan is carried out from the next step." },
    { label: "Keep planning", description: "Stay in plan mode; feedback goes back to the model." },
  ],
  intent: { kind: "plan-review", approve: "Approve", callId: "call-s1-exit" },
  custom: true,
}

describe("M16-T1 NativePlanReview", () => {
  const skip = enabled ? test : test.skip

  skip("isPlanReviewQuestion only matches the intent kind", () => {
    expect(isPlanReviewQuestion!(planReview)).toBe(true)
    expect(isPlanReviewQuestion!({ ...planReview, intent: { kind: "approval" } })).toBe(false)
    expect(isPlanReviewQuestion!({ ...planReview, intent: undefined })).toBe(false)
    expect(isPlanReviewQuestion!(undefined)).toBe(false)
  })

  skip("renders the plan body, approve and feedback affordances", () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(NativePlanReview!, { question: planReview, busy: false, onAnswer: () => {}, onDismiss: () => {} }),
      root,
    )
    expect(root.querySelector("[data-native-plan-review]")).toBeTruthy()
    expect(root.querySelector("[data-test-markdown]")?.textContent).toContain("# S1 Probe Plan")
    expect(root.querySelector("[data-native-plan-review-input]")).toBeTruthy()
    expect(root.textContent).toContain("plan.review.live.approve")
    expect(root.textContent).toContain("plan.review.live.dismiss")
    expect(root.textContent).toContain("plan.review.live.feedback.send")
    dispose()
    root.remove()
  })

  skip("approving answers with the intent approve label", async () => {
    const answers: string[][] = []
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(NativePlanReview!, { question: planReview, busy: false, onAnswer: (value) => void answers.push(...value), onDismiss: () => {} }),
      root,
    )
    const approve = [...root.querySelectorAll("button")].find((button) => button.textContent?.includes("plan.review.live.approve"))
    approve?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(answers).toEqual([["Approve"]])
    dispose()
    root.remove()
  })

  skip("feedback answers with the custom text", async () => {
    const answers: string[][] = []
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(NativePlanReview!, { question: planReview, busy: false, onAnswer: (value) => void answers.push(...value), onDismiss: () => {} }),
      root,
    )
    const input = root.querySelector<HTMLTextAreaElement>("[data-native-plan-review-input]")!
    input.value = "please add a rollback step"
    input.dispatchEvent(new Event("input", { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    const send = [...root.querySelectorAll("button")].find((button) => button.textContent?.includes("plan.review.live.feedback.send"))
    send?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(answers).toEqual([["please add a rollback step"]])
    dispose()
    root.remove()
  })

  skip("dismissing calls onDismiss without an answer", async () => {
    let dismissed = 0
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () => createComponent(NativePlanReview!, { question: planReview, busy: false, onAnswer: () => {}, onDismiss: () => void (dismissed += 1) }),
      root,
    )
    const dismiss = [...root.querySelectorAll("button")].find((button) => button.textContent?.includes("plan.review.live.dismiss"))
    dismiss?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(dismissed).toBe(1)
    dispose()
    root.remove()
  })
})
