import { createEffect, on, Show, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import type { ThumbnailEntry } from "./session-thumbnail"
import { isStudioThumbnailUrl } from "./studio-media"

export function StudioSessionThumbnail(props: {
  entry?: ThumbnailEntry
  mediaURL: (value?: string) => string | undefined
  fallback: JSX.Element
}) {
  const [state, setState] = createStore({ failed: [] as string[] })
  createEffect(
    on(
      () => [props.entry?.url, props.entry?.originalUrl, props.entry?.kind].join("\0"),
      () => setState("failed", []),
    ),
  )
  const source = () =>
    [props.entry?.url, props.entry?.originalUrl]
      .map((value) => props.mediaURL(value))
      .find((url) => url && !state.failed.includes(url))
  const failed = () => {
    const url = source()
    if (url) setState("failed", (items) => [...items, url])
  }
  return (
    <Show when={source()} fallback={props.fallback}>
      <Show
        when={props.entry?.kind === "video" && !isStudioThumbnailUrl(source())}
        fallback={
          <img
            src={source()}
            alt=""
            loading="lazy"
            decoding="async"
            onError={failed}
            style={{ width: "100%", height: "100%", "object-fit": "cover" }}
          />
        }
      >
        <video
          src={source()}
          muted
          playsinline
          preload="metadata"
          onError={failed}
          aria-hidden="true"
          style={{ width: "100%", height: "100%", "object-fit": "cover" }}
        />
      </Show>
    </Show>
  )
}
