import { createEffect, For, on, onCleanup, Show } from "solid-js"
import { createStore } from "solid-js/store"
import type { BoardSessionPage } from "./board/studio-board-header"
import type { ThumbnailMap } from "./session-thumbnail"
import { StudioSessionThumbnail } from "./studio-session-thumbnail"
import { boardErrorMessage } from "./board/studio-board-api"
import { useLanguage } from "@/context/language"

export function StudioSessionGallery(props: {
  scope: string
  refreshKey: number
  load: (cursor?: string) => Promise<BoardSessionPage>
  thumbnails: ThumbnailMap
  loadThumbnails: (sessions: BoardSessionPage["sessions"]) => void
  mediaURL: (value?: string) => string | undefined
  onOpen: (id: string) => void
}) {
  const language = useLanguage()
  const [state, setState] = createStore({
    sessions: [] as BoardSessionPage["sessions"],
    cursor: undefined as string | undefined,
    loading: false,
    error: "",
  })
  let token = 0
  onCleanup(() => token++)
  async function load(cursor?: string) {
    const current = ++token
    setState({ loading: true, error: "" })
    await props
      .load(cursor)
      .then((page) => {
        if (current !== token) return
        const sessions = page.sessions.filter((session) => session.studio_mode !== "board" && !session.time.archived)
        setState({
          sessions: [
            ...new Map(
              [...(cursor ? state.sessions : []), ...sessions].map((session) => [session.id, session]),
            ).values(),
          ],
          cursor: page.nextCursor !== cursor ? page.nextCursor : undefined,
        })
        props.loadThumbnails(sessions)
      })
      .catch((error: unknown) => {
        if (current === token) setState("error", boardErrorMessage(error, language.t("studio.conversationListFailed")))
      })
    if (current === token) setState("loading", false)
  }
  createEffect(
    on(
      () => [props.scope, props.refreshKey],
      () => {
        token++
        setState({ sessions: [], cursor: undefined })
        void load()
      },
    ),
  )
  return (
    <div
      class="studio-session-gallery"
      aria-label={language.t("studio.conversationList")}
      aria-busy={state.loading}
      onScroll={(event) => {
        if (
          !state.loading &&
          !state.error &&
          state.cursor &&
          event.currentTarget.scrollHeight - event.currentTarget.scrollTop - event.currentTarget.clientHeight < 400
        )
          void load(state.cursor)
      }}
    >
      <div class="studio-session-gallery-list">
        <For each={state.sessions}>
          {(session) => (
            <button type="button" class="studio-session-gallery-row" onClick={() => props.onOpen(session.id)}>
              <span class="studio-session-gallery-cover">
                <StudioSessionThumbnail
                  entry={props.thumbnails[session.id]}
                  mediaURL={props.mediaURL}
                  fallback={<span class="studio-sidebar-empty-cover" />}
                />
              </span>
              <b>{session.title}</b>
              <time dateTime={new Date(session.time.updated).toISOString()}>
                {new Date(session.time.updated).toLocaleDateString()}
              </time>
            </button>
          )}
        </For>
      </div>
      <div class="studio-board-gallery-status">
        <Show when={state.loading}>
          <span role="status">{language.t("studio.loadingConversations")}</span>
        </Show>
        <Show when={state.error}>
          <span role="status">
            {state.error}
            <button type="button" onClick={() => void load(state.cursor)}>
              {language.t("studio.retry")}
            </button>
          </span>
        </Show>
        <Show when={!state.loading && !state.error && state.cursor}>
          <button type="button" onClick={() => void load(state.cursor)}>
            {language.t("studio.loadMoreConversations")}
          </button>
        </Show>
        <Show when={!state.loading && !state.error && !state.sessions.length}>
          <span>{language.t("studio.noConversations")}</span>
        </Show>
      </div>
    </div>
  )
}
