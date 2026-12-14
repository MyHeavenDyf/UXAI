import { createEffect, Show, type ParentProps } from "solid-js"
import { createStore } from "solid-js/store"

export function StudioEmptyWorkspace(props: ParentProps<{
  status: "loading" | "partial" | "complete"
  permissionStatus: "loading" | "ready" | "error"
  settingsReady: boolean
}>) {
  const [state, setState] = createStore({ ready: false })
  createEffect(() => {
    if (props.status === "loading" || props.permissionStatus === "loading" || !props.settingsReady) return
    // Once mounted, keep the editor and its draft through background refreshes and permission retries.
    setState("ready", true)
  })

  return (
    <div class="studio-empty-group">
      <Show when={state.ready} fallback={
        <div class="studio-empty-skeleton" role="status" aria-busy="true" aria-label="正在加载 Studio">
          <span class="sr-only">正在加载 Studio…</span>
          <div class="studio-empty-skeleton-intro" aria-hidden="true">
            <div class="studio-empty-skeleton-block studio-empty-skeleton-title" />
            <div class="studio-empty-skeleton-block studio-empty-skeleton-subtitle" />
          </div>
          <div class="studio-empty-skeleton-composer" aria-hidden="true">
            <div class="studio-empty-skeleton-block studio-empty-skeleton-prompt" />
            <div class="studio-empty-skeleton-toolbar">
              <div class="studio-empty-skeleton-block studio-empty-skeleton-tool" />
              <div class="studio-empty-skeleton-block studio-empty-skeleton-tool" />
              <div class="studio-empty-skeleton-block studio-empty-skeleton-submit" />
            </div>
          </div>
        </div>
      }>
        {props.children}
      </Show>
    </div>
  )
}
