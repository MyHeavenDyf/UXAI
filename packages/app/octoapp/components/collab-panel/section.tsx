import { Show, type JSX } from "solid-js"
import type { SectionKey, Translate } from "./types"

/** Rows one section shows before it asks the user to expand it. */
export const ROW_LIMIT = 4

export const visibleRows = <T,>(rows: T[], expanded: boolean) => (expanded ? rows : rows.slice(0, ROW_LIMIT))

export function CollabSection(props: {
  id: SectionKey
  title: string
  count: number
  expanded: boolean
  onToggle: () => void
  t: Translate
  children: JSX.Element
}) {
  return (
    <section class="octo-collab-section" data-native-collab-section={props.id}>
      <h3 class="octo-collab-section-title">
        <span>{props.title}</span>
        <span class="octo-collab-section-count">{props.count}</span>
      </h3>
      {props.children}
      <Show when={props.count > ROW_LIMIT}>
        <button
          type="button"
          class="octo-collab-more"
          data-native-collab-more={props.id}
          aria-expanded={props.expanded}
          onClick={() => props.onToggle()}
        >
          {props.t(props.expanded ? "native.collab.less" : "native.collab.more", { count: props.count })}
        </button>
      </Show>
    </section>
  )
}
