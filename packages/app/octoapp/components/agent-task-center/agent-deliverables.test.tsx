import { describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { AgentTaskPlan, AgentTaskStep } from "../../context/agent-task"
import type { RuntimeAgentInstance } from "../../utils/runtime-composition"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "agent-deliverables-dom-test",
  setup(build) {
    build.onLoad({ filter: /agent-deliverables\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string") {
        throw new Error("Solid view could not be compiled")
      }
      return { contents: result.code, loader: "ts" }
    })
  },
})

const { AgentDeliverables } = await import("./agent-deliverables")

const step = (input: Partial<AgentTaskStep> & { stepId: string; title: string }): AgentTaskStep => ({
  taskId: `task:${input.stepId}`,
  spec: { id: input.stepId, title: input.title },
  status: "succeeded",
  blocked: false,
  attempts: 1,
  maxAttempts: 1,
  verificationRequired: true,
  checkpoints: [],
  resumeBlocked: false,
  ...input,
})

const plan: AgentTaskPlan = {
  planId: "plan-1",
  title: "Release",
  sessionID: "ses_owner",
  acceptance: "accepted",
  milestones: [],
  counts: { queued: 0, running: 0, succeeded: 1, failed: 0, cancelled: 0 },
  steps: [
    step({
      stepId: "build",
      title: "build",
      workerSessionID: "ses_a",
      result: { files: ["dist/app.zip", "dist/index.html"] },
      verification: {
        passed: true,
        kind: "manual",
        detail: "verified",
        evidence: "ev-1",
        evidenceId: "evidence-1",
        approver: "alice",
        at: 1767225600000,
        files: { "dist/index.html": "2cf24dba5fb0a30e" },
      },
      verificationHistory: [
        {
          passed: false,
          kind: "manual",
          detail: "earlier rejection",
          approver: "bob",
          at: 1767225600000,
          files: { "dist/index.html": "1111111111111111" },
        },
      ],
    }),
    step({ stepId: "review", title: "review" }),
  ],
}

const instance: RuntimeAgentInstance = { id: "dsh:a", productSessionID: "ses_a", status: "succeeded" }

const mount = (props: Partial<Parameters<typeof AgentDeliverables>[0]>) => {
  const root = document.createElement("div")
  document.body.appendChild(root)
  const dispose = render(
    () => createComponent(AgentDeliverables, { plans: [plan], instance, ...props }),
    root,
  )
  return { root, dispose }
}

describe("agent deliverables", () => {
  test("renders plan step results, acceptance evidence and sign-off", () => {
    const onApprove = mock(() => {})
    const { root, dispose } = mount({ onApprove })
    try {
      expect(root.querySelector('[data-agent-deliverable="build"]')).not.toBeNull()
      expect(root.querySelector("[data-agent-deliverable-agent]")?.textContent).toContain("dsh:a")
      expect(root.querySelector("[data-agent-deliverable-attempt]")?.textContent).toContain("1/1")
      expect(root.querySelector("[data-agent-deliverable-result]")?.textContent).toContain("dist/app.zip")
      expect(root.querySelector("[data-agent-deliverable-file]")?.textContent).toContain("dist/app.zip")
      expect(
        root.querySelector('[data-agent-deliverable-file][data-agent-deliverable-kind="zip"]')?.textContent,
      ).toContain("ZIP")
      expect(
        root.querySelector('[data-agent-deliverable-file][data-agent-deliverable-kind="prototype"]')?.textContent,
      ).toContain("原型")
      expect(root.querySelector("[data-agent-deliverable-acceptance]")?.textContent).toContain("verified")
      expect(root.querySelector("[data-agent-deliverable-evidence]")?.textContent).toContain("ev-1")
      expect(root.querySelector("[data-agent-deliverable-approver]")?.textContent).toContain("alice")
      expect(root.querySelector("[data-agent-deliverable-verification-time]")?.textContent).toContain("2026")
      expect(root.querySelector("[data-agent-deliverable-history-time]")?.textContent).toContain("2026")
      expect(
        root.querySelector('[data-agent-deliverable="build"] [data-agent-deliverable-sign-off]'),
      ).not.toBeNull()
      expect(root.querySelector("[data-agent-deliverable-signed-file]")?.textContent).toContain(
        "dist/index.html @ 2cf24dba5fb0a30e",
      )
      expect(root.querySelector("[data-agent-deliverable-verification-history]")?.textContent).toContain(
        "earlier rejection",
      )
      expect(root.querySelector('[data-agent-deliverable-history-file="dist/index.html"]')?.textContent).toContain(
        "1111111111111111",
      )
      expect(root.querySelector('[data-agent-deliverable="review"] [data-agent-deliverable-empty]')).not.toBeNull()
      const signOff = root.querySelector(
        '[data-agent-deliverable="review"] [data-agent-deliverable-sign-off]',
      ) as HTMLButtonElement | null
      expect(signOff).not.toBeNull()
      signOff?.click()
      const detail = root.querySelector("[data-agent-deliverable-sign-off-detail]") as HTMLTextAreaElement | null
      expect(detail).not.toBeNull()
      if (detail) {
        detail.value = "looks good"
        detail.dispatchEvent(new Event("input", { bubbles: true }))
      }
      const confirm = root.querySelector("[data-agent-deliverable-sign-off-confirm]") as HTMLButtonElement | null
      expect(confirm).not.toBeNull()
      confirm?.click()
      expect(onApprove).toHaveBeenCalledWith("plan-1", "review", true, "looks good")

      const signOffAgain = root.querySelector(
        '[data-agent-deliverable="review"] [data-agent-deliverable-sign-off]',
      ) as HTMLButtonElement | null
      signOffAgain?.click()
      const rejectDetail = root.querySelector(
        "[data-agent-deliverable-sign-off-detail]",
      ) as HTMLTextAreaElement | null
      if (rejectDetail) {
        rejectDetail.value = "not good"
        rejectDetail.dispatchEvent(new Event("input", { bubbles: true }))
      }
      const reject = root.querySelector("[data-agent-deliverable-sign-off-reject]") as HTMLButtonElement | null
      expect(reject).not.toBeNull()
      reject?.click()
      expect(onApprove).toHaveBeenCalledWith("plan-1", "review", false, "not good")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("M12-0-1 an explicit plan id never falls back to another plan", () => {
    const other: AgentTaskPlan = { ...plan, planId: "plan-2", title: "Other", sessionID: "ses_owner" }
    const { root, dispose } = mount({ plans: [other, plan], planId: "missing" })
    try {
      expect(root.querySelector("[data-agent-deliverables-unavailable]")).not.toBeNull()
      expect(root.querySelector('[data-agent-deliverable="build"]')).toBeNull()
      expect(root.textContent).not.toContain("Other")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("M12-0-4 uses the step executor and keeps the sign-off form when the write fails", async () => {
    const onApprove = mock(async () => false)
    const { root, dispose } = mount({ onApprove })
    try {
      const signOff = root.querySelector(
        '[data-agent-deliverable="review"] [data-agent-deliverable-sign-off]',
      ) as HTMLButtonElement | null
      signOff?.click()
      const confirm = root.querySelector("[data-agent-deliverable-sign-off-confirm]") as HTMLButtonElement | null
      // A passed sign-off needs a real explanation; the server would reject it.
      expect(confirm?.disabled).toBe(true)
      const detail = root.querySelector("[data-agent-deliverable-sign-off-detail]") as HTMLTextAreaElement | null
      if (detail) {
        detail.value = "looks good"
        detail.dispatchEvent(new Event("input", { bubbles: true }))
      }
      expect(confirm?.disabled).toBe(false)
      confirm?.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
      // The write reported failure: the form (and the operator's text) stays.
      expect(root.querySelector("[data-agent-deliverable-sign-off-form]")).not.toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })

  test("exposes result file download and surfaces download errors", () => {
    const onDownload = mock(() => {})
    const { root, dispose } = mount({ onDownload })
    try {
      const download = root.querySelector(
        '[data-agent-deliverable="build"] [data-agent-deliverable-download]',
      ) as HTMLButtonElement | null
      expect(download).not.toBeNull()
      download?.click()
      expect(onDownload).toHaveBeenCalledWith("dist/app.zip")
    } finally {
      dispose()
      root.remove()
    }

    const failed = mount({ onDownload, downloadError: "permission denied" })
    try {
      expect(failed.root.querySelector("[data-agent-deliverable-download-error]")?.textContent).toContain(
        "permission denied",
      )
    } finally {
      failed.dispose()
      failed.root.remove()
    }
  })

  test("previews an HTML result file and closes the preview", () => {
    const onPreview = mock(() => {})
    const onClosePreview = mock(() => {})
    const { root, dispose } = mount({
      onPreview,
      onClosePreview,
      preview: { path: "dist/index.html", kind: "html", content: "<h1>Preview</h1>" },
    })
    try {
      const buttons = root.querySelectorAll("[data-agent-deliverable-preview-button]")
      expect(buttons).toHaveLength(1)
      const preview = buttons[0] as HTMLButtonElement | undefined
      preview?.click()
      expect(onPreview).toHaveBeenCalledWith("dist/index.html")
      const frame = root.querySelector("[data-agent-deliverable-preview-frame]")
      expect(frame).not.toBeNull()
      expect(frame?.getAttribute("srcdoc")).toContain("Preview")
      const close = root.querySelector("[data-agent-deliverable-preview-close]") as HTMLButtonElement | null
      close?.click()
      expect(onClosePreview).toHaveBeenCalled()
    } finally {
      dispose()
      root.remove()
    }
  })

  test("downloads all plan result files through the ZIP callback", () => {
    const onDownloadAll = mock(() => {})
    const { root, dispose } = mount({ onDownloadAll })
    try {
      const button = root.querySelector("[data-agent-deliverable-download-all]") as HTMLButtonElement | null
      expect(button).not.toBeNull()
      button?.click()
      expect(onDownloadAll).toHaveBeenCalledWith(
        ["dist/app.zip", "dist/index.html"],
        "Release",
        expect.objectContaining({
          planId: "plan-1",
          title: "Release",
          steps: expect.arrayContaining([
            expect.objectContaining({
              stepId: "build",
              files: expect.arrayContaining([
                expect.objectContaining({ path: "dist/app.zip", kind: "zip" }),
                expect.objectContaining({ path: "dist/index.html", kind: "prototype" }),
              ]),
            }),
          ]),
        }),
      )
    } finally {
      dispose()
      root.remove()
    }
  })

  test("runs static UI checks and lists failed checks by category", () => {
    const onCheckUi = mock(() => {})
    const { root, dispose } = mount({
      onCheckUi,
      uiChecks: [
        {
          path: "dist/index.html",
          checks: [
            { id: "viewport", category: "design", passed: false },
            { id: "heading", category: "functional", passed: true },
          ],
        },
      ],
    })
    try {
      const button = root.querySelector("[data-agent-deliverable-check-ui]") as HTMLButtonElement | null
      expect(button).not.toBeNull()
      button?.click()
      expect(onCheckUi).toHaveBeenCalledWith(["dist/app.zip", "dist/index.html"])
      expect(root.querySelector('[data-agent-ui-check-category="design"]')).not.toBeNull()
      expect(root.querySelector('[data-agent-ui-check-item="viewport"]')?.getAttribute("data-passed")).toBe("false")
      expect(root.querySelector('[data-agent-ui-check-item="heading"]')?.getAttribute("data-passed")).toBe("true")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("downloads a source package without ZIP archives", () => {
    const onDownloadAll = mock(() => {})
    const { root, dispose } = mount({ onDownloadAll })
    try {
      const button = root.querySelector("[data-agent-deliverable-download-source]") as HTMLButtonElement | null
      expect(button).not.toBeNull()
      button?.click()
      expect(onDownloadAll).toHaveBeenCalledWith(
        ["dist/index.html"],
        "Release-source",
        expect.objectContaining({ planId: "plan-1", title: "Release" }),
      )
    } finally {
      dispose()
      root.remove()
    }
  })

  test("marks a signed file whose current content version changed", () => {
    const onCheckVersions = mock(() => {})
    const { root, dispose } = mount({
      onCheckVersions,
      currentVersions: { "dist/index.html": "deadbeefdeadbeef" },
    })
    try {
      const signed = root.querySelector(
        '[data-agent-deliverable-signed-file="dist/index.html"]',
      ) as HTMLElement | null
      expect(signed?.getAttribute("data-agent-deliverable-version-stale")).toBe("true")
      expect(signed?.textContent ?? "").toContain("deadbeefdeadbeef")
      const history = root.querySelector(
        '[data-agent-deliverable-history-file="dist/index.html"]',
      ) as HTMLElement | null
      expect(history?.getAttribute("data-agent-deliverable-history-stale")).toBe("true")
      expect(history?.textContent ?? "").toContain("deadbeefdeadbeef")
      const button = root.querySelector("[data-agent-deliverable-check-versions]") as HTMLButtonElement | null
      expect(button).not.toBeNull()
      button?.click()
      expect(onCheckVersions).toHaveBeenCalledWith(["dist/app.zip", "dist/index.html"])
    } finally {
      dispose()
      root.remove()
    }
  })

  test("shows an explicit empty state without plans", () => {
    const { root, dispose } = mount({ plans: [] })
    try {
      expect(root.querySelector("[data-agent-deliverables-empty]")).not.toBeNull()
      expect(root.querySelector("[data-agent-deliverable]")).toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })
})
