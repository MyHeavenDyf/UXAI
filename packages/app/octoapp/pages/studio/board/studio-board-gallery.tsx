import { createEffect, For, on, onCleanup, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { sessionThumbnailUsesVideoElement, type ThumbnailMap } from "../session-thumbnail"
import type { BoardSessionPage } from "./studio-board-header"

export function StudioBoardGallery(props: {
  scope: string
  refreshKey?: number
  load: (cursor?: string) => Promise<BoardSessionPage>
  loadThumbnails: (sessions: BoardSessionPage["sessions"]) => void
  thumbnails: ThumbnailMap
  mediaURL: (value?: string) => string | undefined
  onNew: () => void
  onOpen: (id: string) => void
}) {
  const [state, setState] = createStore({
    sessions: [] as BoardSessionPage["sessions"],
    cursor: undefined as string | undefined,
    loading: false,
    failed: false,
    now: Date.now(),
  })
  let token = 0
  const timer = setInterval(() => setState("now", Date.now()), 60_000)
  onCleanup(() => {
    token++
    clearInterval(timer)
  })
  async function load(cursor?: string) {
    const current = ++token
    setState({ loading: true, failed: false })
    await props
      .load(cursor)
      .then((page) => {
        if (current !== token) return
        const sessions = page.sessions.filter((session) => session.studio_mode === "board" && !session.time.archived)
        setState("sessions", (items) =>
          [...new Map([...(cursor ? items : []), ...sessions].map((session) => [session.id, session])).values()].sort(
            (a, b) => b.time.updated - a.time.updated || b.id.localeCompare(a.id),
          ),
        )
        setState("cursor", page.nextCursor && page.nextCursor !== cursor ? page.nextCursor : undefined)
        props.loadThumbnails(sessions)
      })
      .catch(() => {
        if (current === token) setState("failed", true)
      })
    if (current === token) setState("loading", false)
  }
  createEffect(
    on(
      () => [props.scope, props.refreshKey] as const,
      () => {
        token++
        setState({ sessions: [], cursor: undefined })
        void load()
      },
    ),
  )
  function modified(time: number) {
    const minutes = Math.max(0, Math.floor((state.now - time) / 60_000))
    if (minutes < 1) return "刚刚修改"
    if (minutes < 60) return `${minutes}分钟前修改`
    if (minutes < 1440) return `${Math.floor(minutes / 60)}小时前修改`
    if (minutes < 43_200) return `${Math.floor(minutes / 1440)}天前修改`
    return `${new Date(time).toLocaleDateString()}修改`
  }
  return (
    <div
      class="studio-board-gallery"
      aria-label="画布列表"
      aria-busy={state.loading}
      onScroll={(event) => {
        if (state.loading || state.failed || !state.cursor) return
        const element = event.currentTarget
        if (element.scrollHeight - element.scrollTop - element.clientHeight < 400) void load(state.cursor)
      }}
    >
      <div class="studio-board-gallery-grid">
        <button type="button" class="studio-board-gallery-new" aria-label="新建画布" onClick={props.onNew}>
          <span class="studio-board-gallery-plus" aria-hidden="true">
            ＋
          </span>
          <span>新建画布</span>
        </button>
        <For each={state.sessions}>
          {(session) => {
            const [media, setMedia] = createStore({ failed: false })
            const entry = () => props.thumbnails[session.id]
            const source = () => props.mediaURL(entry()?.url)
            createEffect(on(source, () => setMedia("failed", false)))
            return (
              <button
                type="button"
                class="studio-board-gallery-card"
                title={session.title}
                onClick={() => props.onOpen(session.id)}
              >
                <span class="studio-board-gallery-cover">
                  <Show
                    when={source() && !media.failed}
                    fallback={<span class="studio-board-gallery-placeholder" aria-hidden="true" />}
                  >
                    <Show
                      when={sessionThumbnailUsesVideoElement(entry())}
                      fallback={<img src={source()} alt="" loading="lazy" onError={() => setMedia("failed", true)} />}
                    >
                      <video
                        src={source()}
                        muted
                        playsinline
                        preload="metadata"
                        onError={() => setMedia("failed", true)}
                      />
                    </Show>
                  </Show>
                </span>
                <span class="studio-board-gallery-title">{session.title}</span>
                <time class="studio-board-gallery-time" dateTime={new Date(session.time.updated).toISOString()}>
                  {modified(session.time.updated)}
                </time>
              </button>
            )
          }}
        </For>
      </div>
      <div class="studio-board-gallery-status">
        <Show when={state.loading}>
          <span role="status">正在加载画布…</span>
        </Show>
        <Show when={state.failed}>
          <button type="button" onClick={() => void load(state.cursor)}>
            加载失败，重试
          </button>
        </Show>
        <Show when={!state.loading && !state.failed && state.cursor}>
          <button type="button" onClick={() => void load(state.cursor)}>
            加载更多画布
          </button>
        </Show>
      </div>
    </div>
  )
}
