import { createEffect, createMemo, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { useData } from "../context/data"

export function loadAttachmentURL(
  read: (signal: AbortSignal) => Promise<Blob>,
  update: (value: { url?: string; failed: boolean }) => void,
) {
  const controller = new AbortController()
  let objectURL: string | undefined
  update({ url: undefined, failed: false })
  void read(controller.signal)
    .then((blob) => {
      if (controller.signal.aborted) return
      objectURL = URL.createObjectURL(blob)
      update({ url: objectURL, failed: false })
    })
    .catch(() => {
      if (!controller.signal.aborted) update({ url: undefined, failed: true })
    })
  return () => {
    controller.abort()
    if (objectURL) URL.revokeObjectURL(objectURL)
    objectURL = undefined
  }
}

/** Asset references require authenticated binary reads; never expose asset:// to the DOM. */
export function useAttachmentURL(part: () => { url: string; assetID?: string; sessionID: string }) {
  const data = useData()
  const [state, setState] = createStore({ url: undefined as string | undefined, failed: false })
  const asset = createMemo(
    () => !!part().assetID || part().url.startsWith("asset://") || part().url.startsWith("draft-attachment://"),
  )
  createEffect(() => {
    const current = part()
    if (!asset()) return
    const reader = data.attachmentContent
    if (!reader) {
      setState({ url: undefined, failed: true })
      return
    }
    onCleanup(loadAttachmentURL((signal) => reader(current, signal), setState))
  })
  return { url: () => (asset() ? state.url : part().url), failed: () => asset() && state.failed }
}
