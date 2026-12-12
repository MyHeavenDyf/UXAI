import { useSDK } from "@/context/sdk"
import { useServer } from "@/context/server"
import { usePlatform } from "@/context/platform"
import { attachmentContentReader } from "@/utils/attachment-content"
import { readDraftAttachmentURL } from "@/utils/draft-attachment-store"

export function useAttachmentContent() {
  const sdk = useSDK()
  const server = useServer()
  const platform = usePlatform()
  return (part: { url: string; assetID?: string; sessionID: string }, signal: AbortSignal) => {
    if (part.url.startsWith("draft-attachment://")) return readDraftAttachmentURL(part.url)
    return attachmentContentReader({
      baseURL: sdk.url,
      directory: sdk.directory,
      username: server.current?.http.username,
      password: server.current?.http.password,
      fetch: platform.fetch,
    })(part, signal)
  }
}
