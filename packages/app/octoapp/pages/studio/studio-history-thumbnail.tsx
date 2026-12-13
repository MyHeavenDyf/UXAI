import { attachmentContentReader } from "@/utils/attachment-content"
import { useServer } from "@/context/server"
import { usePlatform } from "@/context/platform"
import type { HistoryMedia } from "./studio-history-store"
import { resolveStudioThumbnailUrl } from "./studio-media"
import { StudioMediaThumbnail } from "./studio-media-thumbnail"
import { useStudioHistoryAsset } from "./studio-history-asset"

export function StudioHistoryThumbnail(props: { item: HistoryMedia; directory: string; sdkUrl: string }) {
  const server = useServer()
  const platform = usePlatform()
  const state = useStudioHistoryAsset({
    item: () => props.item,
    read: (part, signal) =>
      attachmentContentReader({
        baseURL: props.sdkUrl,
        directory: props.directory,
        username: server.current?.http.username,
        password: server.current?.http.password,
        fetch: platform.fetch,
      })(part, signal),
  })
  const legacy = () =>
    props.item.thumbnailUrl
      ? resolveStudioThumbnailUrl({ value: props.item.thumbnailUrl, sdkUrl: props.sdkUrl, directory: props.directory })
      : undefined
  return (
    <StudioMediaThumbnail
      image={{
        id: props.item.id,
        kind: props.item.kind,
        url: props.item.url,
        remoteUrl: props.item.url,
        thumbnailAssetID: props.item.thumbnailAssetID,
        width: props.item.width,
        height: props.item.height,
        thumbnailUrl: state.url ?? legacy(),
        thumbnailStatus: state.url ? "ready" : props.item.thumbnailStatus,
      }}
      duration={props.item.duration}
      durationBadge="file-manager"
      generationID={props.item.generationID}
      mediaIndex={props.item.mediaIndex}
      class="studio-file-manager-media-image"
    />
  )
}
