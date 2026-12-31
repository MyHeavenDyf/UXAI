import { octoInfo } from "@/utils/octo-log"
import { createEffect, createSignal, onCleanup, Show, type JSX } from "solid-js"
import { useProjectDir } from "@/hooks/use-project-dir"
import { useServer } from "@/context/server"
import { isVideoMedia } from "./studio-shared"
import { formatStudioThumbnailDuration, isStudioThumbnailUrl, originalMediaSrc, thumbnailMediaSrc } from "./studio-media"
import {
  forgetStudioThumbnail,
  invalidateStudioThumbnail,
  queueStudioImageThumbnail,
  queueStudioVideoThumbnail,
} from "./studio-thumbnail-generation"
import type { StudioImage } from "./types"

const mediaThumbnailStatuses = new Map<string, string>()

export function StudioMediaThumbnail(props: {
  image: StudioImage
  class?: string
  duration?: string
  durationBadge?: "result" | "file-manager"
  generationID?: string
  mediaIndex?: number
  onClick?: (event: MouseEvent) => void
}): JSX.Element {
  const server = useServer()
  const projectDir = useProjectDir({ mode: "config" })
  const [failed, setFailed] = createSignal(false)
  const [generatedThumbnail, setGeneratedThumbnail] = createSignal<string>()
  const [thumbnailFailed, setThumbnailFailed] = createSignal(false)
  const [invalidThumbnail, setInvalidThumbnail] = createSignal(false)
  const [actualDuration, setActualDuration] = createSignal<number>()
  let thumbnailAttempted = false
  let thumbnailAttemptKey: string | undefined
  let thumbnailInvalidating = false
  let thumbnailAttemptVersion = 0
  let disposed = false
  let thumbnailValidation: { url: string; image: HTMLImageElement } | undefined
  // 同一个组件实例切换媒体/来源/服务端后，旧异步任务和旧校验回调不能再回写当前状态
  const currentAttemptKey = () =>
    `${server.current?.http.url ?? "unknown"}:${projectDir()}:${props.generationID ?? ""}|${props.mediaIndex ?? ""}|${isVideoMedia(props.image) ? "video" : "image"}|${originalMediaSrc(props.image)}|${props.image.thumbnailStatus ?? ""}|${props.image.thumbnailUrl ?? ""}`
  const isCurrentAttempt = (version: number) => !disposed && thumbnailAttemptVersion === version
  function clearThumbnailValidation() {
    if (!thumbnailValidation) return
    thumbnailValidation.image.onload = null
    thumbnailValidation.image.onerror = null
    thumbnailValidation = undefined
  }
  const source = () => invalidThumbnail()
    ? (isVideoMedia(props.image) ? undefined : originalMediaSrc(props.image))
    : generatedThumbnail() ?? thumbnailMediaSrc(props.image)
  const videoSource = () => thumbnailFailed() ? undefined : source()
  const [displayedSource, setDisplayedSource] = createSignal(source())

  createEffect(() => {
    if (!props.generationID || props.mediaIndex === undefined) return
    const status = props.image.thumbnailStatus ?? "missing"
    const key = `${server.current?.http.url ?? "unknown"}:${projectDir()}:${props.generationID}:${props.mediaIndex}`
    if (mediaThumbnailStatuses.get(key) === status) return
    mediaThumbnailStatuses.set(key, status)
    const details = {
      kind: isVideoMedia(props.image) ? "video" : "image",
      generationID: props.generationID,
      mediaIndex: props.mediaIndex,
      status,
      thumbnailUrl: props.image.thumbnailUrl,
    }
    if (status === "failed") {
      console.error("[studio.thumbnail] media state changed", details)
      return
    }
    octoInfo("[studio.thumbnail] media state changed", details)
  })

  createEffect(() => {
    const next = source()
    if (!next) {
      setDisplayedSource(undefined)
      setFailed(false)
      return
    }
    if (!displayedSource()) {
      setDisplayedSource(next)
      setFailed(false)
      return
    }
    if (displayedSource() === next) return
    const loader = new Image()
    const apply = () => {
      setDisplayedSource(next)
      setFailed(false)
    }
    loader.onload = apply
    loader.onerror = () => invalidateThumbnail(next)
    loader.src = next
    onCleanup(() => {
      loader.onload = null
      loader.onerror = null
    })
  })

  const duration = () => actualDuration() ?? props.image.duration ?? props.duration

  function reloadThumbnailUrl(url: string) {
    const separator = url.includes("?") ? "&" : "?"
    return `${url}${separator}studioThumbnailReload=${Date.now()}`
  }

  function invalidateThumbnail(url: string) {
    if (
      disposed ||
      invalidThumbnail() ||
      !isStudioThumbnailUrl(url) ||
      !props.generationID ||
      props.mediaIndex === undefined ||
      thumbnailValidation?.url === url
    ) return
    clearThumbnailValidation()
    const version = thumbnailAttemptVersion
    const generationID = props.generationID
    const mediaIndex = props.mediaIndex
    const validation = new Image()
    thumbnailValidation = { url, image: validation }
    const finishValidation = () => {
      if (thumbnailValidation?.image !== validation) return false
      thumbnailValidation = undefined
      validation.onload = null
      validation.onerror = null
      return true
    }
    validation.onload = () => {
      if (!finishValidation()) return
      if (!isCurrentAttempt(version) || props.generationID !== generationID || props.mediaIndex !== mediaIndex) return
      setThumbnailFailed(false)
      setGeneratedThumbnail(validation.src)
      setDisplayedSource(validation.src)
      setFailed(false)
    }
    validation.onerror = () => {
      if (!finishValidation()) return
      if (!isCurrentAttempt(version) || props.generationID !== generationID || props.mediaIndex !== mediaIndex) return
      rejectThumbnail(url)
    }
    validation.src = reloadThumbnailUrl(url)
  }

  onCleanup(() => {
    disposed = true
    clearThumbnailValidation()
  })

  function rejectThumbnail(url: string) {
    if (
      disposed ||
      invalidThumbnail() ||
      !isStudioThumbnailUrl(url) ||
      !props.generationID ||
      props.mediaIndex === undefined
    ) return
    const current = server.current
    const directory = projectDir()
    if (!current || !directory) return
    const version = thumbnailAttemptVersion
    thumbnailInvalidating = true
    setInvalidThumbnail(true)
    setGeneratedThumbnail(undefined)
    setDisplayedSource(isVideoMedia(props.image) ? undefined : originalMediaSrc(props.image))
    setThumbnailFailed(isVideoMedia(props.image))
    void invalidateStudioThumbnail({
      sdkUrl: current.http.url,
      username: current.http.username,
      password: current.http.password,
      directory,
      generationID: props.generationID,
      mediaIndex: props.mediaIndex,
      source: originalMediaSrc(props.image),
    }).then(() => {
      if (!isCurrentAttempt(version)) return
      thumbnailAttempted = false
      thumbnailInvalidating = false
      captureThumbnail()
    }).catch((error) => {
      if (disposed) return
      // 失效请求失败时同样要解除阻塞，否则该组件后续再也无法重新生成缩略图
      if (thumbnailAttemptVersion === version) thumbnailInvalidating = false
      console.error("[studio.thumbnail] invalid thumbnail could not be requeued", {
        generationID: props.generationID,
        mediaIndex: props.mediaIndex,
        error: error instanceof Error ? error.message : String(error),
      })
    })
  }

  const showThumbnail = (url: string, version: number) => {
    const loader = new Image()
    loader.onload = () => {
      if (!isCurrentAttempt(version)) return
      setThumbnailFailed(false)
      setInvalidThumbnail(false)
      setGeneratedThumbnail(url)
    }
    loader.onerror = () => {
      if (!isCurrentAttempt(version)) return
      console.error("[studio.thumbnail] thumbnail preload failed", {
        generationID: props.generationID,
        mediaIndex: props.mediaIndex,
        thumbnailUrl: url,
      })
      invalidateThumbnail(url)
    }
    loader.src = url
  }

  function captureThumbnail() {
    if (
      disposed ||
      thumbnailInvalidating ||
      thumbnailAttempted ||
      !props.generationID ||
      props.mediaIndex === undefined ||
      (props.image.thumbnailStatus === "ready" && !invalidThumbnail())
    ) return
    const current = server.current
    const directory = projectDir()
    if (!current || !directory) return
    const version = thumbnailAttemptVersion
    thumbnailAttempted = true
    const queue = isVideoMedia(props.image) ? queueStudioVideoThumbnail : queueStudioImageThumbnail
    const input = {
      sdkUrl: current.http.url,
      username: current.http.username,
      password: current.http.password,
      directory,
      generationID: props.generationID,
      mediaIndex: props.mediaIndex,
      source: originalMediaSrc(props.image),
    }
    // 服务端状态仍是 pending/failed 时说明需要由浏览器回传当前来源的缩略图，
    // 清掉同来源的旧本地结果缓存后重新取源生成
    forgetStudioThumbnail(input)
    void queue(input).then((url) => {
      if (!url || !isCurrentAttempt(version)) return
      showThumbnail(url, version)
    }).catch((error) => {
      if (disposed) return
      console.error("[studio.thumbnail] media task failed; keeping original", {
        kind: isVideoMedia(props.image) ? "video" : "image",
        generationID: props.generationID,
        mediaIndex: props.mediaIndex,
        error: error instanceof Error ? error.message : String(error),
      })
    })
  }

  createEffect(() => {
    const attemptKey = currentAttemptKey()
    if (thumbnailAttemptKey === attemptKey) return
    thumbnailAttemptKey = attemptKey
    thumbnailAttemptVersion += 1
    clearThumbnailValidation()
    thumbnailAttempted = false
    thumbnailInvalidating = false
    setGeneratedThumbnail(undefined)
    setInvalidThumbnail(false)
    setThumbnailFailed(false)
    setFailed(false)
    if (isVideoMedia(props.image)) return
    if ((props.image.thumbnailStatus ?? "") === "ready") return
    captureThumbnail()
  })

  const media = () => (
    <Show
      when={!failed() ? displayedSource() : undefined}
      fallback={
        <span
          class={`studio-media-thumbnail-placeholder ${props.class ?? ""}`}
          classList={{ video: isVideoMedia(props.image), failed: props.image.thumbnailStatus === "failed" }}
          aria-label={isVideoMedia(props.image) ? "视频缩略图" : "图片缩略图"}
        >
          <Show when={isVideoMedia(props.image)} fallback={<span class="studio-media-thumbnail-image-icon" />}>
            <span class="studio-media-thumbnail-video-icon" />
          </Show>
        </span>
      }
    >
      {(src) => (
        <img
          src={src()}
          class={props.class}
          alt=""
          loading="lazy"
          decoding="async"
          onClick={props.onClick}
          onError={() => {
            const broken = displayedSource()
            if (broken) invalidateThumbnail(broken)
            if (isVideoMedia(props.image)) {
              setThumbnailFailed(true)
              setFailed(false)
              return
            }
            const original = originalMediaSrc(props.image)
            if (displayedSource() !== original) {
              setDisplayedSource(original)
              setFailed(false)
              return
            }
            setFailed(true)
          }}
          onDragStart={(event) => {
            event.dataTransfer?.setData("application/x-octo-studio-image", originalMediaSrc(props.image))
            if (event.dataTransfer) event.dataTransfer.effectAllowed = "copy"
          }}
        />
      )}
    </Show>
  )

  return (
    <Show when={isVideoMedia(props.image)} fallback={media()}>
      <span class="studio-result-thumb-video">
        <Show
          when={videoSource()}
          fallback={
            <video
              src={originalMediaSrc(props.image)}
              class={props.class}
              muted
              playsinline
              preload="metadata"
              onLoadedMetadata={(event) => {
                captureThumbnail()
                const video = event.currentTarget
                if (!Number.isFinite(video.duration) || video.duration <= 0) return
                setActualDuration(video.duration)
                video.currentTime = Math.min(1, Math.max(0, video.duration * 0.1))
              }}
              onLoadedData={(event) => {
                if (!event.currentTarget.seeking) captureThumbnail()
              }}
              onSeeked={captureThumbnail}
              onClick={props.onClick}
            />
          }
        >
          {media()}
        </Show>
        <Show when={props.durationBadge === "result" && formatStudioThumbnailDuration(duration())}>
          {(value) => (
            <span class="studio-file-manager-media-video-badge studio-result-video-duration-badge">
              <span class="studio-file-manager-media-video-badge-text">{value()}</span>
            </span>
          )}
        </Show>
        <Show when={props.durationBadge === "file-manager"}>
          <span class="studio-file-manager-media-video-badge">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <rect x="0.5" y="2.5" width="9" height="9" rx="1.5" stroke="white" stroke-width="1" fill="none" />
              <path
                d="M13 4.5L13 9.5Q13 10.5 12.5 10.4L10 8.5L10 5.5L12.5 3.6Q13 3.5 13 4.5Z"
                stroke="white"
                stroke-width="1"
                fill="none"
                stroke-linejoin="round"
              />
            </svg>
            <Show when={duration()}>
              <span class="studio-file-manager-media-video-badge-text">{Math.floor(Number(duration()))}s</span>
            </Show>
          </span>
        </Show>
      </span>
    </Show>
  )
}
