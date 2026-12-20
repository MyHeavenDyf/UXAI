import { beforeEach, describe, expect, it, mock } from "bun:test"

const toasts: Array<{ title?: string; description?: string; variant?: string }> = []

mock.module("@opencode-ai/ui/toast", () => ({
  showToast: (toast: { title?: string; description?: string; variant?: string }) => {
    toasts.push(toast)
    return 0
  },
}))

const { notifyMaterializeFailure } = await import("./materialize-notify")

describe("materialize failure toast", () => {
  beforeEach(() => {
    toasts.length = 0
  })

  it("uses the supplied translator and passes the rejected file name", () => {
    notifyMaterializeFailure(
      { ok: false, skipped: false, filename: "bad?.txt", reason: "name-rejected", nameRejected: true },
      (key, params) => `${key}:${params?.filename ?? ""}`,
    )

    expect(toasts).toHaveLength(1)
    expect(toasts[0]).toEqual({
      title: "toast.insight.materializeFailed.title:",
      description: "toast.insight.materializeFailed.description:bad?.txt",
      variant: "error",
    })
  })

  it("keeps the Chinese fallback when no translator is supplied", () => {
    notifyMaterializeFailure({
      ok: false,
      skipped: false,
      filename: "bad?.txt",
      reason: "name-rejected",
      nameRejected: true,
    })

    expect(toasts[0]?.title).toBe("产物无法保存到本地")
    expect(toasts[0]?.description).toContain("bad?.txt")
  })
})
