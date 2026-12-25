import type { JSX } from "solid-js"
import { StudioDoodleEditDialog } from "./studio-doodle-edit-dialog"
import { resolveStudioMediaUrl } from "./studio-media"
import type { StudioAsset } from "./types"

// 图层编辑弹出框：暂时复用涂鸦编辑弹出框，后续可在这里单独替换图层编辑的操作内容
export function StudioLayerEditDialog(props: {
  image: StudioAsset
  onClose: () => void
  busy?: boolean
}): JSX.Element {
  return <StudioDoodleEditDialog image={props.image} onClose={props.onClose} busy={props.busy} />
}

export async function createStudioLayerEditAsset(input: {
  id?: string
  name?: string
  url: string
  sdkUrl?: string
  directory?: string
}): Promise<StudioAsset> {
  const source = resolveStudioMediaUrl({
    value: input.url,
    sdkUrl: input.sdkUrl ?? "",
    directory: input.directory ?? "",
  }) ?? input.url
  const dataUrl = source.startsWith("data:image/") ? source : await fetchImageDataUrl(source)
  return {
    id: input.id ?? crypto.randomUUID(),
    name: input.name?.trim() || "layer",
    mime: dataUrl.slice(5, dataUrl.indexOf(";")),
    dataUrl,
  }
}

async function fetchImageDataUrl(source: string) {
  const response = await fetch(source)
  if (!response.ok) throw new Error(`Unable to load layer image. status=${response.status}`)
  const blob = await response.blob()
  if (!blob.type.startsWith("image/")) throw new Error(`Layer media is not an image. content-type=${blob.type || "unknown"}`)
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result)
      else reject(new Error("Unable to read layer image."))
    }
    reader.onerror = () => reject(reader.error ?? new Error("Unable to read layer image."))
    reader.readAsDataURL(blob)
  })
}
