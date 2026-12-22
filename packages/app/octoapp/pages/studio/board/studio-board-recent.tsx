import { createEffect, For, on, onCleanup, Show } from "solid-js"
import { createStore } from "solid-js/store"
import type { Session } from "@opencode-ai/sdk/v2/client"
import type { ThumbnailMap } from "../session-thumbnail"
import { StudioSessionThumbnail } from "../studio-session-thumbnail"

export function StudioBoardRecent(props: {
  scope: string
  active: boolean
  load: () => Promise<Session[]>
  subscribeDeleted?: (listener: (session: Session) => void) => () => void
  loadThumbnails: (sessions: Session[]) => void
  thumbnails: ThumbnailMap
  mediaURL: (value?: string) => string | undefined
  onNew: () => void
  onOpen: (id: string) => void
  onMore: () => void
}) {
  const [state, setState] = createStore({ sessions: [] as Session[], loading: false, error: false })
  let token = 0
  onCleanup(() => token++)
  async function load() {
    const current = ++token
    setState({ loading: true, error: false })
    await props
      .load()
      .then((sessions) => {
        if (current !== token) return
        const recent = sessions
          .filter((session) => session.studio_mode === "board" && !session.time.archived)
          .sort((a, b) => b.time.updated - a.time.updated || b.id.localeCompare(a.id))
        setState("sessions", recent)
        props.loadThumbnails(recent.slice(0, 2))
      })
      .catch(() => {
        if (current === token) setState("error", true)
      })
    if (current === token) setState("loading", false)
  }
  createEffect(
    on(
      () => [props.scope, props.active] as const,
      ([scope, active], previous) => {
        token++
        if (scope !== previous?.[0]) setState("sessions", [])
        if (active) void load()
      },
    ),
  )
  createEffect(() => {
    props.scope
    const deleted = new Set<string>()
    onCleanup(props.subscribeDeleted?.((session) => {
      if (session.agent !== "octo_studio" || session.studio_mode !== "board" || !props.active) return
      if (deleted.has(session.id)) return
      deleted.add(session.id)
      void load()
    }) ?? (() => {}))
  })
  return (
    <section class="studio-board-recent" aria-label="最近编辑的画布">
      <div class="studio-board-recent-grid">
        <button type="button" class="studio-board-recent-new" onClick={props.onNew}>
          <span class="studio-board-recent-plus" aria-hidden="true">
            ＋
          </span>
          <span>新建画布</span>
        </button>
        <For each={state.sessions.slice(0, 2)}>
          {(session) => {
            const entry = () => props.thumbnails[session.id]
            return (
              <button
                type="button"
                class="studio-board-recent-card"
                title={session.title}
                onClick={() => props.onOpen(session.id)}
              >
                <StudioSessionThumbnail entry={entry()} mediaURL={props.mediaURL}
                  fallback={<span class="studio-board-recent-placeholder" aria-hidden="true" />} />
                <span class="studio-board-recent-title">{session.title}</span>
              </button>
            )
          }}
        </For>
      </div>
      <div class="studio-board-recent-footer">
        <Show when={state.loading}>
          <span role="status">正在加载画布…</span>
        </Show>
        <Show when={state.error}>
          <button type="button" onClick={() => void load()}>
            加载失败，重试
          </button>
        </Show>
        <Show when={state.sessions.length > 2}>
          <button type="button" class="studio-board-recent-more" onClick={props.onMore}>
            更多
          </button>
        </Show>
      </div>
    </section>
  )
}
