import { expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { useDraftAttachmentPreview } from "./use-draft-attachment-preview"

test("failed draft previews expose a missing state and clear it when the source is replaced", async () => {
  const [source, setSource] = createSignal("draft-attachment://../invalid")
  const view = createRoot((dispose) => ({ preview: useDraftAttachmentPreview(source), dispose }))
  try {
    await Bun.sleep(0)
    expect(view.preview.failed()).toBe(true)
    expect(view.preview.url()).toBeUndefined()
    setSource("data:image/png;base64,fixture")
    await Bun.sleep(0)
    expect(view.preview.failed()).toBe(false)
    expect(view.preview.url()).toBe("data:image/png;base64,fixture")
  } finally {
    view.dispose()
  }
})
