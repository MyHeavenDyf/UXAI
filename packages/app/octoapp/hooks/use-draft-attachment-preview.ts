import { createEffect, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { loadAttachmentURL } from "@opencode-ai/ui/attachment-url"
import { readDraftAttachmentURL } from "@/utils/draft-attachment-store"

export function useDraftAttachmentPreview(source: () => string) {
  const [state, setState] = createStore<{ url?: string; failed: boolean }>({ failed: false })
  createEffect(() => {
    const url = source()
    if (!url.startsWith("draft-attachment://")) {
      setState({ url: undefined, failed: false })
      return
    }
    onCleanup(loadAttachmentURL(() => readDraftAttachmentURL(url), setState))
  })
  return { url: () => (source().startsWith("draft-attachment://") ? state.url : source()), failed: () => state.failed }
}
