import { describe, expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import { PermissionDockView } from "./permission-dock"
import { QuestionDockView } from "./question-dock"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "m15-subtask-source-test",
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

describe("M15 T6 subtask source labels", () => {
  test("the question dock shows the source session", () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(QuestionDockView, {
          questions: [
            {
              id: "child-question",
              header: "Plan review",
              question: "Approve?",
              options: [{ label: "Approve", description: "Approve the plan" }],
              custom: true,
            },
          ],
          labels,
          source: "From subtask: child agent",
          onReply: () => {},
          onReject: () => {},
        }),
      root,
    )
    try {
      expect(root.querySelector('[data-slot="question-source"]')?.textContent).toContain("From subtask: child agent")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("the permission dock shows the source session", () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(PermissionDockView, {
          title: "Permission",
          source: "From subtask: child agent",
          patterns: ["/tmp/example"],
          labels: { deny: "Deny", always: "Always", once: "Once" },
          onDecide: () => {},
        }),
      root,
    )
    try {
      expect(root.querySelector('[data-slot="permission-source"]')?.textContent).toContain("From subtask: child agent")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("the permission dock shows the native plugin_manager approval reason", () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(PermissionDockView, {
          title: "Permission",
          hint: "Plugin change",
          detail: 'plugin_manager {"action":"install","spec":"@example/plugin@1.0.0"}',
          patterns: ["plugin_manager"],
          labels: { deny: "Deny", always: "Always", once: "Once" },
          onDecide: () => {},
        }),
      root,
    )
    try {
      expect(root.querySelector('[data-slot="permission-detail"]')?.textContent).toContain("@example/plugin@1.0.0")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("plugin_manager permissions do not offer a persistent always grant", () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(
      () =>
        createComponent(PermissionDockView, {
          title: "Permission",
          patterns: ["plugin_manager"],
          hideAlways: true,
          labels: { deny: "Deny", always: "Always", once: "Once" },
          onDecide: () => {},
        }),
      root,
    )
    try {
      const actions = root.querySelector('[data-slot="permission-footer-actions"]')?.textContent ?? ""
      expect(actions).toContain("Deny")
      expect(actions).toContain("Once")
      expect(actions).not.toContain("Always")
    } finally {
      dispose()
      root.remove()
    }
  })
})
