import { Show, type ParentProps } from "solid-js"
import { StudioBoardIcon } from "./board/studio-board-icon"
import "./studio-assets.css"

export function StudioCollection(
  props: ParentProps<{
    mode: "conversation" | "board"
    onBack: () => void
    onNew: () => void
  }>,
) {
  return (
    <section class="studio-collection" aria-label={props.mode === "board" ? "全部画布" : "全部对话"}>
      <header class="studio-collection-header">
        <button type="button" class="studio-collection-back" aria-label="返回进入列表前的页面" onClick={props.onBack}>
          <StudioBoardIcon name="back" size={16} />
        </button>
        <h2>{props.mode === "board" ? "全部画布" : "全部对话"}</h2>
        <Show when={props.mode === "board"}>
          <button type="button" class="studio-collection-new" onClick={props.onNew}>
            <StudioBoardIcon name="plus" />
            新建画布
          </button>
        </Show>
      </header>
      {props.children}
    </section>
  )
}
