import { createEffect, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { loadAttachmentURL } from "@opencode-ai/ui/attachment-url"

export function useStudioHistoryAsset(input: {
  item: () => { id: string; thumbnailAssetID?: string }
  read: (part: { assetID: string; url: string; historyID: string }, signal: AbortSignal) => Promise<Blob>
}) {
  const [state, setState] = createStore<{ url?: string; failed: boolean }>({ failed: false })
  createEffect(() => {
    const item = input.item()
    const assetID = item.thumbnailAssetID
    if (!assetID) {
      setState({ url: undefined, failed: false })
      return
    }
    onCleanup(
      loadAttachmentURL(
        (signal) => input.read({ assetID, url: `asset://${assetID}`, historyID: item.id }, signal),
        setState,
      ),
    )
  })
  return state
}
