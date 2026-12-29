import { createSignal, createEffect, Show, type JSX } from "solid-js"
import type { ModelEditElement } from "../model-edit-items/types"
import { sendTextToAgent } from "../../utils/agent-events"

/** 问 Octo 输入条（M8）：画布底部居中，`/` 唤起；针对选中元素。
 *  发送链路：preSave（由页面 SEND_TEXT 监听统一处理）→ sendTextToAgent(elementRef)。 */
export function AskBar(props: {
  open: boolean
  onClose: () => void
  selection: () => ModelEditElement | null
  filePath?: string
  disabled?: boolean
  dirtyCount: () => number
  onSent: () => void
}): JSX.Element {
  const [text, setText] = createSignal("")

  createEffect(() => {
    if (props.open) setText("")
  })

  const send = () => {
    const t = text().trim()
    if (!t || props.disabled) return
    const target = props.selection()
    void sendTextToAgent(t, {
      source: "ask-octo",
      elementRef: target
        ? { name: target.label || target.tagName, selector: target.selector, dataOdId: target.dataOdId, filePath: props.filePath }
        : undefined,
    })
    props.onSent()
  }

  return (
    <Show when={props.open}>
      <div class="octo-ask-bar" onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation()
          props.onClose()
        }
        e.stopPropagation()
      }}>
        <Show when={props.selection()} fallback={<span class="hint">未选中元素时，修改作用于整个页面</span>}>
          <span class="chip">✦ 针对：{props.selection()!.label || props.selection()!.tagName}</span>
        </Show>
        <div class="r">
          <span style={{ color: "#7b4dff", "font-size": "14px" }}>✦</span>
          <input
            placeholder="描述一个修改，回车发送给 Octo"
            value={text()}
            disabled={props.disabled}
            onInput={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.isComposing) send()
            }}
          />
          <button type="button" class="ok" disabled={props.disabled} onClick={send}>发送</button>
        </div>
        <Show when={props.dirtyCount() > 0}>
          <span class="hint">将附带本轮 {props.dirtyCount()} 处手动修改，AI 不会覆盖</span>
        </Show>
      </div>
    </Show>
  )
}
