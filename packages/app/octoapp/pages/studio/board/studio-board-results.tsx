import { createEffect, For, onCleanup, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { boardCardSize, boardMedia, type BoardCard, type BoardResults } from "./studio-board-state"
import { styleModelLabel } from "../data"
import type { StudioImage } from "../types"
import { createStudioDialogFocus } from "../studio-dialog-focus"
import { StudioBoardIcon } from "./studio-board-icon"
import { StudioVideoPlayer } from "../studio-video-player"

export function StudioBoardResults(props: {
  card: BoardCard
  cards: BoardCard[]
  results: BoardResults
  inspectGenerationID: string
  suppressedFailureIDs: string[]
  blocked: boolean
  mediaURL: (value?: string) => string | undefined
  onClose: () => void
  onInspect: (generationID: string) => void
  onPreview: (media: StudioImage) => void
  onCover: (reference: NonNullable<BoardCard["cover"]>) => void
  anchor?: { left: number; top: number; maxHeight: number }
  onAdd: (refs: ReturnType<typeof boardMedia>) => void
  onDownload: (refs: ReturnType<typeof boardMedia>) => void
}) {
  const [state, setState] = createStore({ fullscreen: false, more: false, inspect: false })
  let panel!: HTMLElement
  let more!: HTMLButtonElement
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
    () => state.fullscreen,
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
      classList={{ fullscreen: state.fullscreen }}
      aria-label="卡片生成结果"
      role={state.fullscreen ? "dialog" : "region"}
      aria-modal={state.fullscreen ? true : undefined}
      tabindex={-1}
      style={
        state.fullscreen
          ? undefined
          : props.anchor
            ? {
                left: `${props.anchor.left}px`,
                top: `${props.anchor.top}px`,
                "max-height": `${props.anchor.maxHeight}px`,
              }
            : undefined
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
            onClick={() => {
              setState({ inspect: !state.inspect, more: false })
            }}
          >
            查看生成输入
          </button>
          <button
            type="button"
            disabled={props.blocked}
            onClick={() => {
              props.onAdd(boardMedia(props.card, props.results))
              setState("more", false)
            }}
          >
            <StudioBoardIcon name="add" size={13} />
            全部添加至画布
          </button>
          <button
            type="button"
            onClick={() => {
              props.onDownload(boardMedia(props.card, props.results))
              setState("more", false)
            }}
          >
            <StudioBoardIcon name="download" size={13} />
            下载全部
          </button>
        </div>
      </Show>
      <div class="studio-board-history-body">
        <div class="studio-board-history-grid">
          <Show when={boardMedia(props.card, props.results).length} fallback={<p>暂无成功结果</p>}>
            <For each={boardMedia(props.card, props.results)}>
              {(ref) => {
                const [dimensions, setDimensions] = createStore({
                  width: ref.media.width ?? 0,
                  height: ref.media.height ?? 0,
                })
                const ratio = () =>
                  Number.isFinite(dimensions.width) &&
                  Number.isFinite(dimensions.height) &&
                  dimensions.width > 0 &&
                  dimensions.height > 0
                    ? `${dimensions.width} / ${dimensions.height}`
                    : undefined
                const size = () => boardCardSize(dimensions.width, dimensions.height)
                function selectMedia() {
                  if (props.blocked) return
                  props.onCover({ generationID: ref.generationID, mediaID: ref.mediaID })
                  props.onInspect(ref.generationID)
                  props.onClose()
                }
                return (
                  <figure
                    style={{ width: `${size().width}px`, height: `${size().height}px` }}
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
                      <button
                        type="button"
                        aria-label="添加至画布"
                        title="添加至画布"
                        disabled={props.blocked}
                        onClick={() => props.onAdd([ref])}
                      >
                        <StudioBoardIcon name="add" />
                      </button>
                      <button type="button" aria-label="下载结果" title="下载" onClick={() => props.onDownload([ref])}>
                        <StudioBoardIcon name="download" />
                      </button>
                    </div>
                  </figure>
                )
              }}
            </For>
          </Show>
        </div>
        <Show
          when={
            state.inspect &&
            props.card.taskLinks.find(
              (link) =>
                link.visible &&
                link.generationID === (props.inspectGenerationID || props.card.currentGenerationID) &&
                !props.suppressedFailureIDs.includes(link.generationID),
            )?.snapshot
          }
        >
          {(snapshot) => (
            <details open>
              <summary>本次生成输入</summary>
              <p>{snapshot().prompt}</p>
              <p>
                {styleModelLabel(snapshot().settings.styleModel)} ·{" "}
                {snapshot().settings.isCustom
                  ? `${snapshot().settings.width}×${snapshot().settings.height}`
                  : snapshot().settings.aspectRatio}{" "}
                · {snapshot().settings.count}
                {props.card.kind === "video" ? " 份" : " 张"}
              </p>
              <Show when={props.card.kind === "video"}>
                <p>
                  {snapshot().settings.duration} 秒 · {snapshot().settings.quality.toUpperCase()}
                </p>
              </Show>
              <div class="studio-board-references">
                <For each={snapshot().references}>
                  {(ref) => (
                    <div class="studio-board-reference">
                      <img src={props.mediaURL(ref.image)} alt={ref.title} />
                      <span>
                        {ref.title}
                        {!ref.sourceID.startsWith("upload:") && !props.cards.some((card) => card.id === ref.sourceID)
                          ? " · 来源已移除"
                          : ""}
                      </span>
                    </div>
                  )}
                </For>
              </div>
            </details>
          )}
        </Show>
      </div>
    </aside>
  )
}
