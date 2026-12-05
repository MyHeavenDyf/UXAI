import { createEffect, For, onCleanup, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { boardMedia, type BoardCard, type BoardResults } from "./studio-board-state"
import { styleModelLabel } from "../data"
import type { StudioImage } from "../types"
import { createStudioDialogFocus } from "../studio-dialog-focus"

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
        <button type="button" onClick={() => setState("fullscreen", (value) => !value)}>
          {state.fullscreen ? "返回画布" : "全屏查看"}
        </button>
        <button
          ref={more!}
          type="button"
          aria-label="历史记录更多操作"
          aria-expanded={state.more}
          onClick={() => setState("more", (value) => !value)}
        >
          ···
        </button>
        <button
          type="button"
          aria-label="关闭历史记录"
          class="studio-board-history-close"
          onClick={() => props.onClose()}
        >
          ×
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
            全部添加至画布
          </button>
          <button
            type="button"
            onClick={() => {
              props.onDownload(boardMedia(props.card, props.results))
              setState("more", false)
            }}
          >
            下载全部
          </button>
        </div>
      </Show>
      <div class="studio-board-history-grid">
        <Show when={boardMedia(props.card, props.results).length} fallback={<p>暂无成功结果</p>}>
          <For each={boardMedia(props.card, props.results)}>
            {(ref) => (
              <figure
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
                      onClick={() => {
                        if (state.fullscreen) return props.onPreview(ref.media)
                        props.onCover({ generationID: ref.generationID, mediaID: ref.mediaID })
                        props.onInspect(ref.generationID)
                      }}
                    >
                      <img
                        src={props.mediaURL(ref.media.thumbnailUrl ?? ref.media.url)}
                        alt="生成结果"
                        loading="lazy"
                      />
                    </button>
                  }
                >
                  <video
                    src={props.mediaURL(ref.media.url)}
                    controls
                    preload="none"
                    onDblClick={() => props.onPreview(ref.media)}
                  />
                </Show>
                <Show
                  when={
                    (props.card.preview ?? props.card.cover)?.generationID === ref.generationID &&
                    (props.card.preview ?? props.card.cover)?.mediaID === ref.mediaID
                  }
                >
                  <span class="studio-board-history-current">当前图片</span>
                </Show>
                <Show when={props.card.kind === "video"}>
                  <button
                    type="button"
                    class="studio-board-history-video-select"
                    disabled={props.blocked}
                    onClick={() => {
                      props.onCover({ generationID: ref.generationID, mediaID: ref.mediaID })
                      props.onInspect(ref.generationID)
                    }}
                  >
                    设为当前视频
                  </button>
                </Show>
                <div class="studio-board-history-hover">
                  <button
                    type="button"
                    aria-label="添加至画布"
                    title="添加至画布"
                    disabled={props.blocked}
                    onClick={() => props.onAdd([ref])}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      width="14"
                      height="14"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.7"
                      aria-hidden="true"
                    >
                      <rect x="3" y="5" width="18" height="14" rx="2" />
                      <path d="M12 5v14" />
                    </svg>
                  </button>
                  <button type="button" aria-label="下载结果" title="下载" onClick={() => props.onDownload([ref])}>
                    <svg
                      viewBox="0 0 24 24"
                      width="14"
                      height="14"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.7"
                      aria-hidden="true"
                    >
                      <path d="M12 3v12m-5-5 5 5 5-5M5 16v4h14v-4" />
                    </svg>
                  </button>
                </div>
              </figure>
            )}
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
    </aside>
  )
}
