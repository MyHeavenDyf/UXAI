import { For, Show, type JSX } from "solid-js"

export type CanvasBottomTool = "select" | "hand" | "comment"

/** 底部工具栏（M11.1）：选择 V · 抓手 H · 评论 C · | · 问 Octo（图标对齐 demo；
 *  阶段二加便签 N、节点编辑 A；帮助 ? 已去掉——Q3）。
 *  SVG path 取自 demo 的 ic() 图标集（viewBox 24 / stroke 1.8 / round）。 */
const ICONS: Record<CanvasBottomTool, string> = {
  select: "M6 3l13 7.5-5.5 1.5-2.5 6z",
  hand: "M8 13V6a1.5 1.5 0 013 0v5M11 11V4.5a1.5 1.5 0 013 0V11M14 11V6.5a1.5 1.5 0 013 0V14a6 6 0 01-6 6h-.5a6 6 0 01-5-2.7L4 14a1.5 1.5 0 012.6-1.5L8 14",
  comment: "M4 5h16v11H10l-6 4z",
}

const TOOLS: { id: CanvasBottomTool; title: string; icon: string }[] = [
  { id: "select", title: "选择 V", icon: ICONS.select },
  { id: "hand", title: "抓手 H", icon: ICONS.hand },
  { id: "comment", title: "评论 C", icon: ICONS.comment },
]

export function CanvasToolbar(props: {
  tool: () => CanvasBottomTool
  onSetTool: (t: CanvasBottomTool) => void
  onAsk: () => void
  hidden?: () => boolean
}): JSX.Element {
  return (
    <Show when={!props.hidden?.()}>
      <div class="octo-canvas-toolbar">
        <For each={TOOLS}>
          {(t) => (
            <button
              type="button"
              title={t.title}
              aria-label={t.title}
              classList={{ on: props.tool() === t.id }}
              onClick={() => props.onSetTool(t.id)}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d={t.icon} />
              </svg>
            </button>
          )}
        </For>
        <span class="dv" style={{ width: "1px", height: "18px", background: "#e6e8ee", margin: "0 4px" }} />
        <button type="button" class="ask" title="问 Octo /" onClick={() => props.onAsk()}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
          </svg>
          问 Octo
        </button>
      </div>
    </Show>
  )
}
