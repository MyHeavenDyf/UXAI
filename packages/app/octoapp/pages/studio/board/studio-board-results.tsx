import { ScrollView } from "@opencode-ai/ui/scroll-view"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import { createEffect, createMemo, For, on, onCleanup, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { boardMedia, type BoardCard, type BoardResults } from "./studio-board-state"
import { boardResultsLayout } from "./studio-board-results-layout"
import type { StudioImage } from "../types"
import { createStudioDialogFocus } from "../studio-dialog-focus"
import { StudioVideoPlayer } from "../studio-video-player"

export function StudioBoardResults(props: {
  card: BoardCard
  results: BoardResults
  blocked: boolean
  mediaURL: (value?: string) => string | undefined
  onClose: () => void
  onInspect: (generationID: string) => void
  onPreview: (media: StudioImage) => void
  onCover: (reference: NonNullable<BoardCard["cover"]>) => void
  anchor?: { left: number; top: number }
  zoom?: number
  closing?: boolean
  onSize?: (width: number, height: number) => void
  onWidth?: (width: number) => void
  onAdd: (refs: ReturnType<typeof boardMedia>) => void
  onDownload: (refs: ReturnType<typeof boardMedia>) => void
}) {
  const [state, setState] = createStore({
    fullscreen: false,
    more: false,
    contentWidth: 0,
    dimensions: {} as Record<string, { width: number; height: number }>,
  })
  const media = createMemo(() =>
    boardMedia(props.card, props.results).toSorted(
      (a, b) =>
        props.card.taskLinks.findIndex((link) => link.generationID === b.generationID) -
        props.card.taskLinks.findIndex((link) => link.generationID === a.generationID),
    ),
  )
  let grid!: HTMLDivElement
  const layout = createMemo(() =>
    boardResultsLayout(
      media().map((ref) => ({
        generationID: ref.generationID,
        ...(state.dimensions[`${ref.generationID}/${ref.mediaID}`] ?? ref.media),
      })),
      state.contentWidth || undefined,
      state.fullscreen ? 18 : 8,
      props.card.kind === "video",
    ),
  )
  const placements = createMemo(() =>
    layout().rows.flatMap((row) => row.sizes.map((size, index) => ({ ...size, break: index === 0 }))),
  )
  createEffect(() => props.onWidth?.(layout().width))
  onMount(() => {
    const measure = () => {
      const width = grid.clientWidth
      if (width > 0) setState("contentWidth", width)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(grid)
    onCleanup(() => observer.disconnect())
  })
  let panel!: HTMLElement
  let more!: HTMLButtonElement
  createEffect(
    on(() => [props.card.id, props.closing] as const, () => {
      if (props.closing) return
      setState({ fullscreen: false, more: false })
    }),
  )
  createEffect(() => {
    // Keep adapting the opening layout while missing media dimensions settle.
    layout().width
    layout().previewHeight
    if (state.fullscreen || props.closing) return
    const frame = requestAnimationFrame(() => {
      if (grid.clientWidth > 0) setState("contentWidth", grid.clientWidth)
      props.onSize?.(layout().width, panel.offsetHeight || (layout().previewHeight ?? 160) + 68)
    })
    onCleanup(() => cancelAnimationFrame(frame))
  })
  const previous = document.activeElement
  onCleanup(() => {
    if (
      previous instanceof HTMLElement &&
      previous.isConnected &&
      (panel.contains(document.activeElement) || document.activeElement === document.body)
    )
      previous.focus({ preventScroll: true })
  })
  createStudioDialogFocus(
    () => panel,
    () => state.fullscreen && !props.closing,
  )
  createEffect(() => {
    if (!state.more) return
    const dismiss = (event: Event) => {
      if (
        event.target instanceof Element &&
        !event.target.closest(".studio-board-history-actions") &&
        event.target !== more
      )
        setState("more", false)
    }
    document.addEventListener("pointerdown", dismiss, true)
    onCleanup(() => document.removeEventListener("pointerdown", dismiss, true))
  })
  return (
    <aside
      ref={panel!}
      class="studio-board-results"
      classList={{ fullscreen: state.fullscreen, closing: !!props.closing }}
      aria-hidden={props.closing || undefined}
      inert={props.closing || undefined}
      aria-label="卡片生成结果"
      role={state.fullscreen ? "dialog" : "region"}
      aria-modal={state.fullscreen ? true : undefined}
      tabindex={-1}
      style={
        state.fullscreen
          ? undefined
          : props.anchor
            ? {
                width: `${layout().width}px`,
                transform: `scale(${props.zoom ?? 1})`,
                "transform-origin": "top left",
                left: `${props.anchor.left}px`,
                top: `${props.anchor.top}px`,
              }
            : { width: `min(${layout().width}px, calc(100% - 32px))` }
      }
      onKeyDown={(event) => {
        if (state.fullscreen) event.stopPropagation()
        if (event.key !== "Escape") return
        event.stopPropagation()
        if (state.more) {
          setState("more", false)
          more.focus()
          return
        }
        if (state.fullscreen) {
          setState("fullscreen", false)
          return
        }
        props.onClose()
      }}
    >
      <header>
        <strong>历史记录</strong>
        <em>{boardMedia(props.card, props.results).length}</em>
        <Show when={!state.fullscreen}>
          <button type="button" onClick={() => setState({ fullscreen: true, more: false })}>
            <img src="/studio/board-history-fullscreen.svg" width={14} height={14} alt="" />
            全屏查看
          </button>
          <button
            ref={more!}
            type="button"
            aria-label="历史记录更多操作"
            aria-expanded={state.more}
            onClick={() => setState("more", (value) => !value)}
          >
            <img src="/studio/board-history-more.svg" width={24} height={24} alt="" />
          </button>
        </Show>
        <button
          type="button"
          aria-label="关闭历史记录"
          class="studio-board-history-close"
          onClick={() => props.onClose()}
        >
          <img src="/studio/board-history-close.svg" width={16} height={16} alt="" />
        </button>
      </header>
      <Show when={state.more}>
        <div class="studio-board-history-actions">
          <button
            type="button"
            disabled={props.blocked}
            onClick={() => {
              props.onAdd(boardMedia(props.card, props.results))
              setState("more", false)
            }}
          >
            <img src="/studio/board-history-menu-add.svg" width={20} height={20} alt="" />
            全部添加至画布
          </button>
          <button
            type="button"
            onClick={() => {
              props.onDownload(boardMedia(props.card, props.results))
              setState("more", false)
            }}
          >
            <img src="/studio/board-history-menu-download.svg" width={20} height={20} alt="" />
            下载全部
          </button>
        </div>
      </Show>
      <ScrollView
        class="studio-board-history-body"
        style={
          state.fullscreen || !layout().previewHeight ? undefined : { "max-height": `${layout().previewHeight}px` }
        }
      >
        <div ref={grid!} class="studio-board-history-grid">
          <Show when={boardMedia(props.card, props.results).length} fallback={<p>暂无成功结果</p>}>
            <For each={media()}>
              {(ref, index) => {
                const dimensions = () => state.dimensions[`${ref.generationID}/${ref.mediaID}`] ?? ref.media
                const setDimensions = (value: { width: number; height: number }) =>
                  setState("dimensions", `${ref.generationID}/${ref.mediaID}`, value)
                const ratio = () =>
                  Number.isFinite(dimensions().width) &&
                  Number.isFinite(dimensions().height) &&
                  dimensions().width! > 0 &&
                  dimensions().height! > 0
                    ? `${dimensions().width} / ${dimensions().height}`
                    : undefined
                const size = () => placements()[index()]
                function selectMedia() {
                  if (props.blocked) return
                  props.onCover({ generationID: ref.generationID, mediaID: ref.mediaID })
                  props.onInspect(ref.generationID)
                  props.onClose()
                }
                return (
                  <>
                    <Show when={index() === layout().count && index() > 0}>
                      <h3 class="studio-board-history-earlier">更早</h3>
                    </Show>
                    <Show when={index() > 0 && index() !== layout().count && size()?.break}>
                      <div class="studio-board-history-row-break" />
                    </Show>
                    <figure
                      style={{ width: `${size()?.width ?? 300}px`, height: `${size()?.height ?? 300}px` }}
                      classList={{
                        current:
                          (props.card.preview ?? props.card.cover)?.generationID === ref.generationID &&
                          (props.card.preview ?? props.card.cover)?.mediaID === ref.mediaID,
                      }}
                    >
                      <Show
                        when={props.card.kind === "video"}
                        fallback={
                          <button
                            type="button"
                            class="studio-board-history-image"
                            aria-label="选择当前图片"
                            disabled={props.blocked}
                            on:click={(event) => {
                              event.stopPropagation()
                              if (state.fullscreen) return props.onPreview(ref.media)
                              selectMedia()
                            }}
                          >
                            <img
                              src={props.mediaURL(ref.media.url)}
                              alt="生成结果"
                              loading="lazy"
                              style={{ "aspect-ratio": ratio() }}
                              onLoad={(event) => {
                                if (ratio()) return
                                setDimensions({
                                  width: event.currentTarget.naturalWidth,
                                  height: event.currentTarget.naturalHeight,
                                })
                              }}
                            />
                          </button>
                        }
                      >
                        <div
                          class="studio-board-history-video"
                          style={{ "aspect-ratio": ratio() ?? "16 / 9" }}
                          role="group"
                          aria-label="选择当前视频"
                          aria-disabled={props.blocked}
                          tabindex={props.blocked ? -1 : 0}
                          on:click={(event) => {
                            if (
                              event
                                .composedPath()
                                .some((target) => target instanceof Element && target.matches("button, input"))
                            )
                              return
                            event.stopPropagation()
                            selectMedia()
                          }}
                          onKeyDown={(event) => {
                            if (event.target !== event.currentTarget || !["Enter", " "].includes(event.key)) return
                            event.preventDefault()
                            event.stopPropagation()
                            selectMedia()
                          }}
                        >
                          <StudioVideoPlayer
                            src={props.mediaURL(ref.media.url) ?? ""}
                            poster={props.mediaURL(ref.media.thumbnailUrl)}
                            inline
                            mount={() => panel}
                            onMetadata={(media) => setDimensions({ width: media.width, height: media.height })}
                            onRequestFullscreen={() => props.onPreview(ref.media)}
                            onPlay={(current) =>
                              (panel.closest(".studio-board") ?? panel).querySelectorAll("video").forEach((video) => {
                                if (video !== current) video.pause()
                              })
                            }
                          />
                        </div>
                      </Show>
                      <Show
                        when={
                          (props.card.preview ?? props.card.cover)?.generationID === ref.generationID &&
                          (props.card.preview ?? props.card.cover)?.mediaID === ref.mediaID
                        }
                      >
                        <span class="studio-board-history-current">
                          {props.card.kind === "video" ? "当前视频" : "当前图片"}
                        </span>
                      </Show>
                      <div class="studio-board-history-hover">
                        <Tooltip
                          value="添加至画布"
                          placement="top-start"
                          gutter={8}
                          contentClass="studio-board-history-tooltip"
                        >
                          <button
                            type="button"
                            aria-label="添加至画布"
                            disabled={props.blocked}
                            onClick={() => props.onAdd([ref])}
                          >
                            <img src="/studio/board-history-add.svg" width={20} height={20} alt="" />
                          </button>
                        </Tooltip>
                        <Tooltip
                          value="下载"
                          placement="top-start"
                          gutter={8}
                          contentClass="studio-board-history-tooltip"
                        >
                          <button type="button" aria-label="下载" onClick={() => props.onDownload([ref])}>
                            <img src="/studio/board-history-download.svg" width={20} height={20} alt="" />
                          </button>
                        </Tooltip>
                      </div>
                    </figure>
                  </>
                )
              }}
            </For>
          </Show>
        </div>
      </ScrollView>
    </aside>
  )
}
