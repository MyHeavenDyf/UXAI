import { createUniqueId, For, Show, type JSX } from "solid-js"
import "./studio-assets.css"

export type StudioAssetTab = "conversation" | "board"

export function StudioAssets(props: {
  tab: StudioAssetTab
  onTab: (tab: StudioAssetTab) => void
  conversation: () => JSX.Element
  board: () => JSX.Element
}) {
  const id = createUniqueId()
  return (
    <section class="studio-assets" aria-label="我的资产">
      <div
        class="studio-assets-tabs"
        role="tablist"
        aria-label="资产分类"
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
          event.preventDefault()
          const tab =
            event.key === "Home"
              ? "conversation"
              : event.key === "End"
                ? "board"
                : props.tab === "board"
                  ? "conversation"
                  : "board"
          props.onTab(tab)
          event.currentTarget.querySelector<HTMLButtonElement>(`[id="${id}-${tab}"]`)?.focus()
        }}
      >
        <For each={["conversation", "board"] as const}>
          {(tab) => (
            <button
              type="button"
              id={`${id}-${tab}`}
              role="tab"
              aria-selected={props.tab === tab}
              aria-controls={`${id}-panel`}
              tabIndex={props.tab === tab ? 0 : -1}
              onClick={() => props.onTab(tab)}
            >
              {tab === "board" ? "画布" : "对话"}
            </button>
          )}
        </For>
      </div>
      <div id={`${id}-panel`} class="studio-assets-panel" role="tabpanel" aria-labelledby={`${id}-${props.tab}`}>
        <Show when={props.tab === "conversation"} fallback={<>{props.board()}</>}>
          {props.conversation()}
        </Show>
      </div>
    </section>
  )
}
