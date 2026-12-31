import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, type JSX } from "solid-js"
import { Portal } from "solid-js/web"
import { createStore } from "solid-js/store"
import { tracker } from "@/utils/tracker"

const CONTROL_HIDE_DELAY_MS = 2500
const PLAYBACK_CLICK_DELAY_MS = 220

export function formatStudioMediaTime(value: number) {
  if (!Number.isFinite(value)) return "00:00"
  const seconds = Math.max(0, Math.floor(value))
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`
}

export function pauseStudioVideos(root: Element, current?: HTMLVideoElement) {
  root.querySelectorAll<HTMLVideoElement>("video.studio-video-player-media").forEach((video) => {
    if (video !== current) video.pause()
  })
}

export function StudioVideoPlayer(props: {
  src: string
  poster?: string
  class?: string
  mount: () => HTMLElement
  inline?: boolean
  selected?: boolean
  initialFullscreen?: boolean
  onRequestFullscreen?: () => void
  onExitFullscreen?: () => void
  onMetadata?: (media: { width: number; height: number; duration: number }) => void
  onPlay?: (video: HTMLVideoElement) => void
}): JSX.Element {
  const inlineHost = props.inline ? document.createElement("div") : undefined
  if (inlineHost) inlineHost.className = "studio-video-player-inline-host"
  const [playbackState, setPlaybackState] = createSignal<"idle" | "playing" | "paused" | "ended">("idle")
  const [currentTime, setCurrentTime] = createSignal(0)
  const [duration, setDuration] = createSignal(0)
  const [volume, setVolume] = createSignal(1)
  const [muted, setMuted] = createSignal(false)
  const [audioPreferenceTouched, setAudioPreferenceTouched] = createSignal(false)
  const [fullscreen, setFullscreen] = createSignal(props.initialFullscreen ?? false)
  const [controlsVisible, setControlsVisible] = createSignal(true)
  const [focused, setFocused] = createSignal(false)
  const [error, setError] = createSignal("")
  const [position, setPosition] = createSignal({ top: 0, left: 0, width: 0, height: 0, visible: false })
  const [mediaRatio, setMediaRatio] = createSignal(16 / 9)
  const [pointer, setPointer] = createStore({ hovered: false, x: 0, y: 0 })
  let playerRef!: HTMLDivElement
  let anchorRef!: HTMLDivElement
  let videoRef!: HTMLVideoElement
  let positionFrame = 0
  let disposed = false
  let playbackAllowed = true
  let playbackRequest = 0
  let manuallyPaused = false
  let controlsTimer: ReturnType<typeof setTimeout> | undefined
  let playbackClickTimer: ReturnType<typeof setTimeout> | undefined
  const playing = () => playbackState() === "playing"
  const compact = () => props.inline && !fullscreen()
  const cardControlsVisible = () => pointer.hovered || props.selected

  function pausePlayback() {
    playbackAllowed = false
    clearPlaybackClickTimer()
    videoRef.pause()
  }

  function updatePosition() {
    if (disposed || props.inline) return
    cancelAnimationFrame(positionFrame)
    positionFrame = requestAnimationFrame(() => {
      // 双重 rAF：确保在 layout 完成后再测量，避免拿到 stale 尺寸
      positionFrame = requestAnimationFrame(() => {
        if (disposed || !anchorRef) return
        const parent = anchorRef.parentElement
        if (!parent) return
        const style = getComputedStyle(parent)
        const availableWidth = Math.max(
          0,
          parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        )
        const availableHeight = Math.max(
          0,
          parent.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom),
        )
        if (availableWidth <= 0 || availableHeight <= 0) {
          setPosition((position) => (position.visible ? { ...position, visible: false } : position))
          return
        }
        // 容器比视频宽 → 高度撑满；容器比视频高 → 宽度撑满
        const width = availableWidth / availableHeight > mediaRatio() ? availableHeight * mediaRatio() : availableWidth
        const height = width / mediaRatio()
        anchorRef.style.width = `${width}px`
        anchorRef.style.height = `${height}px`
        const rect = anchorRef.getBoundingClientRect()
        const mountRect = props.mount().getBoundingClientRect()
        setPosition({
          top: rect.top - mountRect.top,
          left: rect.left - mountRect.left,
          width: rect.width,
          height: rect.height,
          visible:
            rect.width > 0 &&
            rect.height > 0 &&
            rect.bottom > 0 &&
            rect.right > 0 &&
            rect.top < innerHeight &&
            rect.left < innerWidth,
        })
      })
    })
  }

  function clearControlsTimer() {
    if (!controlsTimer) return
    clearTimeout(controlsTimer)
    controlsTimer = undefined
  }

  function clearPlaybackClickTimer() {
    if (!playbackClickTimer) return
    clearTimeout(playbackClickTimer)
    playbackClickTimer = undefined
  }

  function scheduleControlsHide() {
    clearControlsTimer()
    setControlsVisible(true)
    if (!fullscreen() || !playing() || focused()) return
    controlsTimer = setTimeout(() => setControlsVisible(false), CONTROL_HIDE_DELAY_MS)
  }

  function startPlayback(reportError: boolean) {
    const request = ++playbackRequest
    playbackAllowed = true
    if (videoRef.ended) {
      videoRef.currentTime = 0
      setCurrentTime(0)
    }
    setError("")
    void videoRef.play().then(
      () => {
        if (request !== playbackRequest) return
        if (disposed || !playbackAllowed) videoRef.pause()
      },
      () => {
        if (request !== playbackRequest) return
        if (reportError && !disposed && playbackAllowed) setError("视频播放失败，请重试")
      },
    )
  }

  function togglePlayback() {
    manuallyPaused = !videoRef.paused
    if (!videoRef.paused) {
      tracker.interaction({ module: "studio", name: "video-pause" })
      pausePlayback()
      return
    }
    tracker.interaction({ module: "studio", name: "video-play" })
    startPlayback(true)
  }

  function schedulePlaybackToggle() {
    clearPlaybackClickTimer()
    playbackClickTimer = setTimeout(() => {
      playbackClickTimer = undefined
      togglePlayback()
    }, PLAYBACK_CLICK_DELAY_MS)
  }

  function playOnHover(event: MouseEvent) {
    if (!props.inline) return
    setPointer({ hovered: true, x: event.clientX, y: event.clientY })
    if (fullscreen() || !videoRef.paused || error()) return
    if (!audioPreferenceTouched()) videoRef.muted = true
    startPlayback(false)
  }

  function toggleMuted() {
    tracker.interaction({
      module: "studio",
      name: "video-mute-toggle",
      extend: JSON.stringify({ muted: !(videoRef.muted || videoRef.volume === 0) }),
    })
    setAudioPreferenceTouched(true)
    if (videoRef.muted || videoRef.volume === 0) {
      videoRef.muted = false
      videoRef.volume = volume() > 0 ? volume() : 1
      return
    }
    videoRef.muted = true
  }

  function exitFullscreen() {
    const wasFullscreen = fullscreen()
    setFullscreen(false)
    setControlsVisible(true)
    props.onExitFullscreen?.()
    if (!wasFullscreen || !props.inline) return
    // The inline host has moved back into the card before checking the pointer.
    queueMicrotask(() => {
      if (disposed || fullscreen()) return
      const rect = playerRef.getBoundingClientRect()
      const hovered =
        pointer.x >= rect.left && pointer.x < rect.right && pointer.y >= rect.top && pointer.y < rect.bottom
      setPointer("hovered", hovered)
      if (!hovered) pausePlayback()
    })
  }

  function toggleFullscreen() {
    if (fullscreen()) {
      tracker.interaction({ module: "studio", name: "video-fullscreen-exit" })
      exitFullscreen()
      return
    }
    tracker.interaction({ module: "studio", name: "video-fullscreen-enter" })
    if (props.onRequestFullscreen) return props.onRequestFullscreen()
    setFullscreen(true)
    setControlsVisible(true)
  }

  onMount(() => {
    if (inlineHost) {
      onCleanup(() => {
        disposed = true
        clearControlsTimer()
        clearPlaybackClickTimer()
        pausePlayback()
        inlineHost.remove()
      })
      return
    }
    const mountEl = props.mount()
    const observer = new ResizeObserver(updatePosition)
    observer.observe(anchorRef)
    // 向上遍历所有祖先元素，确保详情面板展开/收起等任何布局变化都能触发 resize
    let el: HTMLElement | null = anchorRef.parentElement
    while (el) {
      observer.observe(el)
      el = el.parentElement
    }
    observer.observe(mountEl)
    // MutationObserver：监听 class/style 变化及元素增删（如详情面板展开/收起），触发位置更新
    const mutationObserver = new MutationObserver(() => updatePosition())
    mutationObserver.observe(mountEl, {
      attributes: true,
      attributeFilter: ["class", "style"],
      childList: true,
      subtree: true,
    })
    window.addEventListener("resize", updatePosition)
    document.addEventListener("scroll", updatePosition, true)
    updatePosition()
    onCleanup(() => {
      disposed = true
      observer.disconnect()
      mutationObserver.disconnect()
      window.removeEventListener("resize", updatePosition)
      document.removeEventListener("scroll", updatePosition, true)
      cancelAnimationFrame(positionFrame)
      clearControlsTimer()
      clearPlaybackClickTimer()
      pausePlayback()
    })
  })

  createEffect(on(mediaRatio, updatePosition, { defer: true }))

  // Move the portal host, preserving the same video and playback position in fullscreen.
  createEffect(() => {
    if (!inlineHost || !anchorRef) return
    const mount = fullscreen() ? props.mount() : anchorRef
    if (inlineHost.parentElement !== mount) mount.append(inlineHost)
  })

  createEffect(
    on(
      () => props.src,
      () => {
        manuallyPaused = false
        clearPlaybackClickTimer()
        exitFullscreen()
        setPlaybackState("idle")
        setCurrentTime(0)
        setDuration(0)
        setError("")
        setMediaRatio(16 / 9)
        if (videoRef) {
          pausePlayback()
          videoRef.load()
        }
      },
      { defer: true },
    ),
  )

  const visible = createMemo(() => fullscreen() || position().visible)
  createEffect(
    on([visible, () => props.src], ([shown, src]) => {
      if (props.inline) return
      if (!shown || !src) return pausePlayback()
      if (manuallyPaused || !videoRef.paused || error()) return
      if (!audioPreferenceTouched()) {
        videoRef.muted = true
        setMuted(true)
      }
      startPlayback(false)
    }),
  )

  createEffect(() => {
    if (!fullscreen()) {
      clearControlsTimer()
      setControlsVisible(true)
      queueMicrotask(updatePosition)
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      exitFullscreen()
    }
    document.addEventListener("keydown", onKeyDown, true)
    scheduleControlsHide()
    onCleanup(() => {
      document.removeEventListener("keydown", onKeyDown, true)
    })
  })

  return (
    <>
      <div
        ref={anchorRef!}
        class="studio-video-player-anchor"
        classList={{ "studio-video-player-inline-anchor": props.inline }}
      />
      <Portal mount={inlineHost ?? props.mount()}>
        <div
          ref={playerRef!}
          class="studio-video-player"
          classList={{
            fullscreen: fullscreen(),
            "controls-hidden": !controlsVisible(),
            "studio-video-player-inline": props.inline,
            compact: compact(),
          }}
          style={
            fullscreen() || props.inline
              ? undefined
              : {
                  top: `${position().top}px`,
                  left: `${position().left}px`,
                  width: `${position().width}px`,
                  height: `${position().height}px`,
                  visibility: position().visible ? "visible" : "hidden",
                }
          }
          on:pointerdown={(event) => {
            if (
              props.inline &&
              (!compact() || (event.target instanceof Element && event.target.closest("button, input")))
            )
              event.stopPropagation()
          }}
          on:mousedown={(event) => {
            if (
              props.inline &&
              (!compact() || (event.target instanceof Element && event.target.closest("button, input")))
            )
              event.stopPropagation()
          }}
          on:keydown={(event) => {
            if (
              props.inline &&
              (!compact() || (event.target instanceof Element && event.target.closest("button, input")))
            )
              event.stopPropagation()
          }}
          on:wheel={(event) => {
            if (props.inline && event.target instanceof Element && event.target.closest("input, button"))
              event.stopPropagation()
          }}
          onMouseMove={(event) => {
            setPointer({ x: event.clientX, y: event.clientY })
            scheduleControlsHide()
          }}
          onMouseEnter={playOnHover}
          onMouseLeave={(event) => {
            if (props.inline) setPointer({ hovered: false, x: event.clientX, y: event.clientY })
            if (fullscreen()) {
              if (playing() && !focused()) setControlsVisible(false)
              return
            }
            if (props.inline) pausePlayback()
          }}
          onFocusIn={() => {
            setFocused(true)
            clearControlsTimer()
            setControlsVisible(true)
          }}
          onFocusOut={() => {
            setFocused(false)
            scheduleControlsHide()
          }}
        >
          <video
            ref={videoRef!}
            src={props.src}
            poster={props.poster}
            class={`studio-video-player-media ${props.class ?? ""}`}
            loop={!props.inline}
            playsinline
            preload={props.inline ? "metadata" : "auto"}
            onClick={() => {
              if (!compact()) schedulePlaybackToggle()
            }}
            onDblClick={() => {
              if (compact()) return
              clearPlaybackClickTimer()
              toggleFullscreen()
            }}
            onPlay={(event) => {
              if (disposed || !playbackAllowed) {
                event.currentTarget.pause()
                return
              }
              setPlaybackState("playing")
              scheduleControlsHide()
              props.onPlay?.(event.currentTarget)
            }}
            onPause={() => {
              setPlaybackState((state) => (state === "idle" || state === "ended" ? state : "paused"))
              setControlsVisible(true)
              clearControlsTimer()
            }}
            onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
            onDurationChange={(event) =>
              setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)
            }
            onLoadedMetadata={(event) => {
              if (event.currentTarget.currentSrc && event.currentTarget.currentSrc !== event.currentTarget.src) return
              if (event.currentTarget.videoWidth && event.currentTarget.videoHeight) {
                setMediaRatio(event.currentTarget.videoWidth / event.currentTarget.videoHeight)
                props.onMetadata?.({
                  width: event.currentTarget.videoWidth,
                  height: event.currentTarget.videoHeight,
                  duration: Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0,
                })
              }
            }}
            onVolumeChange={(event) => {
              if (event.currentTarget.volume > 0) setVolume(event.currentTarget.volume)
              setMuted(event.currentTarget.muted || event.currentTarget.volume === 0)
            }}
            onEnded={() => {
              setPlaybackState("ended")
              setControlsVisible(true)
            }}
            onError={(event) =>
              setError(event.currentTarget.error ? "视频加载失败，请重试或下载后查看" : "视频加载失败")
            }
          />

          <Show when={(compact() ? !cardControlsVisible() : !playing()) && !error()}>
            <Show
              when={compact()}
              fallback={
                <button
                  type="button"
                  class="studio-video-player-center-play"
                  aria-label="播放"
                  onClick={togglePlayback}
                >
                  <PlayIcon />
                </button>
              }
            >
              <span class="studio-video-player-center-play" aria-hidden="true">
                <PlayIcon />
              </span>
            </Show>
          </Show>

          <Show when={error()}>
            <div class="studio-video-player-error" role="alert">
              {error()}
            </div>
          </Show>

          <Show when={fullscreen()}>
            <button
              type="button"
              class="studio-video-player-close"
              aria-label="退出全屏"
              title="退出全屏"
              onClick={() => {
                tracker.interaction({ module: "studio", name: "video-fullscreen-exit" })
                exitFullscreen()
              }}
            >
              <CloseIcon />
            </button>
          </Show>

          <Show
            when={compact()}
            fallback={
              <div class="studio-video-player-controls">
                <input
                  type="range"
                  class="studio-video-player-progress"
                  min="0"
                  max={Math.max(duration(), 0)}
                  step="0.01"
                  value={Math.min(currentTime(), duration() || 0)}
                  aria-label="视频进度"
                  style={{ "--studio-video-progress": `${duration() ? (currentTime() / duration()) * 100 : 0}%` }}
                  onInput={(event) => {
                    videoRef.currentTime = Number(event.currentTarget.value)
                    setCurrentTime(videoRef.currentTime)
                  }}
                />
                <div class="studio-video-player-control-row">
                  <button
                    type="button"
                    class="studio-video-player-button"
                    aria-label={playing() ? "暂停" : "播放"}
                    title={playing() ? "暂停" : "播放"}
                    onClick={togglePlayback}
                  >
                    <Show when={playing()} fallback={<PlayIcon />}>
                      <PauseIcon />
                    </Show>
                  </button>
                  <button
                    type="button"
                    class="studio-video-player-button"
                    aria-label={muted() ? "取消静音" : "静音"}
                    title={muted() ? "取消静音" : "静音"}
                    onClick={toggleMuted}
                  >
                    <VolumeIcon muted={muted()} />
                  </button>
                  <input
                    type="range"
                    class="studio-video-player-volume"
                    min="0"
                    max="1"
                    step="0.01"
                    value={muted() ? 0 : volume()}
                    aria-label="音量"
                    style={{ "--studio-video-volume": `${(muted() ? 0 : volume()) * 100}%` }}
                    onInput={(event) => {
                      setAudioPreferenceTouched(true)
                      videoRef.volume = Number(event.currentTarget.value)
                      videoRef.muted = videoRef.volume === 0
                    }}
                  />
                  <span class="studio-video-player-time">
                    {formatStudioMediaTime(currentTime())}
                    <span class="studio-video-player-duration"> / {formatStudioMediaTime(duration())}</span>
                  </span>
                  <button
                    type="button"
                    class="studio-video-player-button studio-video-player-fullscreen"
                    aria-label={fullscreen() ? "退出全屏" : "进入全屏"}
                    title={fullscreen() ? "退出全屏" : "进入全屏"}
                    onClick={toggleFullscreen}
                  >
                    <FullscreenIcon active={fullscreen()} />
                  </button>
                </div>
              </div>
            }
          >
            <Show when={cardControlsVisible()}>
              <div class="studio-video-player-card-controls">
                <div class="studio-video-player-card-time">
                  <button
                    type="button"
                    class="studio-video-player-button"
                    aria-label={playing() ? "暂停" : "播放"}
                    title={playing() ? "暂停" : "播放"}
                    onClick={togglePlayback}
                  >
                    <Show when={playing()} fallback={<PlayIcon />}>
                      <PauseIcon />
                    </Show>
                  </button>
                  <span class="studio-video-player-time">
                    {formatStudioMediaTime(currentTime())} / {formatStudioMediaTime(duration())}
                  </span>
                </div>
                <button
                  type="button"
                  class="studio-video-player-button"
                  aria-label={muted() ? "取消静音" : "静音"}
                  title={muted() ? "取消静音" : "静音"}
                  onClick={toggleMuted}
                >
                  <VolumeIcon muted={muted()} />
                </button>
                <button
                  type="button"
                  class="studio-video-player-button"
                  aria-label="进入全屏"
                  title="进入全屏"
                  onClick={toggleFullscreen}
                >
                  <FullscreenIcon active={false} />
                </button>
              </div>
            </Show>
          </Show>
        </div>
      </Portal>
    </>
  )
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 5.5v13l10-6.5z" fill="currentColor" />
    </svg>
  )
}

function PauseIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 5h4v14H7zm6 0h4v14h-4z" fill="currentColor" />
    </svg>
  )
}

function VolumeIcon(props: { muted: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor" />
      <Show
        when={props.muted}
        fallback={
          <path
            d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
          />
        }
      >
        <path d="m16 9 5 6m0-6-5 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
      </Show>
    </svg>
  )
}

function FullscreenIcon(props: { active: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <Show
        when={props.active}
        fallback={
          <path
            d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        }
      >
        <path
          d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </Show>
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
    </svg>
  )
}
