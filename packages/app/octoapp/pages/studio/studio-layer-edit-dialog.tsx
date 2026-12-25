import { createStore } from "solid-js/store"
import { onCleanup, onMount, Show, type JSX } from "solid-js"
import { tracker } from "@/utils/tracker"
import { StudioLayerSeparationComposite } from "./studio-layer-separation-composite"
import { getStudioLayerPosition, setStudioLayerPosition, type StudioLayerPosition } from "./studio-layer-position"
import { resolveStudioMediaUrl } from "./studio-media"
import type { StudioAsset, StudioGenerationResult } from "./types"

// 图层编辑弹出框：复用涂鸦编辑的弹框外壳与样式，画布区域展示图层分离拼装，图层可直接拖动
export function StudioLayerEditDialog(props: {
  image?: StudioAsset
  result?: StudioGenerationResult
  sdkUrl?: string
  directory?: string
  onClose: () => void
  busy?: boolean
  footer?: JSX.Element
}): JSX.Element {
  let closeRef!: HTMLButtonElement
  // 弹框内拖动先记在草稿位置里，关闭弹框时再一次性提交到全局图层位置
  const [draftPositions, setDraftPositions] = createStore<Record<string, StudioLayerPosition>>({})
  function commitDraftPositions() {
    const result = props.result
    if (!result) return
    for (const [zIndex, position] of Object.entries(draftPositions)) {
      setStudioLayerPosition(result.id, Number(zIndex), { left: position.left, top: position.top })
    }
  }
  function closeDialog() {
    commitDraftPositions()
    props.onClose()
  }
  onMount(() => {
    closeRef.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape") return
      event.preventDefault()
      closeDialog()
    }
    window.addEventListener("keydown", onKeyDown)
    onCleanup(() => window.removeEventListener("keydown", onKeyDown))
  })
  const fallbackSrc = () => {
    if (!props.image) return undefined
    return resolveStudioMediaUrl({
      value: props.image.dataUrl,
      sdkUrl: props.sdkUrl ?? "",
      directory: props.directory ?? "",
    }) ?? props.image.dataUrl
  }
  return (
    <div
      class="studio-doodle-edit-overlay"
      onClick={() => {
        tracker.interaction({ module: "studio", name: "layer-edit-mask-close" })
        closeDialog()
      }}
    >
      <div class="studio-doodle-edit-shell">
        <section
          role="dialog"
          aria-modal="true"
          aria-labelledby="studio-doodle-edit-title"
          class="studio-doodle-edit-dialog"
          onClick={(event) => event.stopPropagation()}
        >
          <header class="studio-doodle-edit-header">
            <h2 id="studio-doodle-edit-title" class="studio-doodle-edit-title">图层编辑</h2>
            <button
              ref={closeRef}
              type="button"
              class="studio-doodle-edit-close"
              aria-label="关闭图层编辑"
              onClick={() => {
                tracker.interaction({ module: "studio", name: "layer-edit-close" })
                closeDialog()
              }}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
              </svg>
            </button>
          </header>
          <div class="studio-doodle-edit-body">
            <div class="studio-layer-edit-stage">
              <Show
                when={props.result}
                fallback={
                  <Show when={fallbackSrc()}>
                    {(src) => <img class="studio-layer-edit-fallback-image" src={src()} alt={props.image?.name ?? ""} draggable={false} />}
                  </Show>
                }
              >
                {(result) => (
                  <StudioLayerSeparationComposite
                    result={result()}
                    sdkUrl={props.sdkUrl}
                    directory={props.directory}
                    layerDraggable
                    getLayerPosition={(zIndex) => draftPositions[String(zIndex)] ?? getStudioLayerPosition(result().id, zIndex)}
                    onLayerPositionChange={(zIndex, position) => setDraftPositions(String(zIndex), position)}
                  />
                )}
              </Show>
            </div>
            <div class="studio-doodle-edit-footer">{props.footer}</div>
          </div>
        </section>
      </div>
    </div>
  )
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
  return readBlobDataUrl(blob)
}

function readBlobDataUrl(blob: Blob) {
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
