import { createSignal, createEffect, For, Show, onMount, onCleanup, type JSX } from "solid-js"
import type { ModelEditElement, ConfigGroup } from "../model-edit-items/types"
import type { ColorToken } from "../../../pattern/modules/preview/property-editor-popup/hui-color-tokens"
import { renderConfigItem } from "../model-edit-items/registry"

export type PropsPanelHandle = {
  isOpen: () => boolean
  toggle: () => void
}

/** 画布直接编辑的属性浮窗（M6）：
 *  - 复用 model-edit-items 的 ConfigGroup/ConfigItem 两级编辑项（registry.renderConfigItem）
 *  - 无「确认/删除」footer——修改即生效：itemOnChange → preview 回调 + 防抖 commit
 *  - 标题栏拖拽（记忆位置，会话级）；Esc 关闭（焦点在面板内时）
 *  - 交互细则（12px 边距、260–画布 宽度等）见实施文档 §M6.2 */
export function PropsPanel(props: {
  element: () => ModelEditElement | null
  config: () => ConfigGroup[]
  data: () => Record<string, string>
  title: () => string
  colors?: () => ColorToken[] | undefined
  open: boolean
  onToggle: () => void
  /** 值变化：preview（od:edit-preview-style）+ 防抖 commit（label = 「元素名 · 属性」） */
  onItemChange: (key: string, value: string, prev: string) => void
  /** 动态页面（脚本渲染）：显示提示卡，不渲染编辑项（demo L471） */
  dynamic?: () => boolean
  layerTree?: () => JSX.Element
}): JSX.Element {
  const [values, setValues] = createSignal<Record<string, string>>({})
  const [drag, setDrag] = createSignal(false)
  const [pos, setPos] = createSignal<{ left: number; top: number } | null>(null)
  let panelRef: HTMLDivElement | undefined
  let dragStart: { x: number; y: number; left: number; top: number } | null = null

  // 数据重同步（切换选中元素）
  createEffect(() => {
    const data = props.data()
    setValues({ ...data })
  })

  const getValue = (key: string) => values()[key] ?? ""
  const setValue = (key: string, value: string) => {
    const prev = getValue(key)
    setValues((v) => ({ ...v, [key]: value }))
    if (value !== prev) props.onItemChange(key, value, prev)
  }

  // 标题栏拖拽（页签按钮和 ✕ 除外）
  const onTitlebarPointerDown = (e: PointerEvent) => {
    const target = e.target as HTMLElement
    if (target.closest("button")) return
    const panel = panelRef
    if (!panel) return
    const host = panel.parentElement
    if (!host) return
    const hostRect = host.getBoundingClientRect()
    const panelRect = panel.getBoundingClientRect()
    const cur = pos() ?? { left: panelRect.left - hostRect.left, top: panelRect.top - hostRect.top }
    setPos(cur)
    dragStart = { x: e.clientX, y: e.clientY, left: cur.left, top: cur.top }
    setDrag(true)
    e.preventDefault()
  }
  const onPointerMove = (e: PointerEvent) => {
    if (!dragStart || !drag()) return
    const panel = panelRef
    const host = panel?.parentElement
    if (!panel || !host) return
    const hw = host.clientWidth
    const hh = host.clientHeight
    const left = Math.max(8, Math.min(dragStart.left + (e.clientX - dragStart.x), hw - panel.offsetWidth - 8))
    const top = Math.max(8, Math.min(dragStart.top + (e.clientY - dragStart.y), hh - 60))
    setPos({ left, top })
  }
  const onPointerUp = () => {
    dragStart = null
    setDrag(false)
  }
  onMount(() => {
    window.addEventListener("pointermove", onPointerMove)
    window.addEventListener("pointerup", onPointerUp)
  })
  onCleanup(() => {
    window.removeEventListener("pointermove", onPointerMove)
    window.removeEventListener("pointerup", onPointerUp)
  })
  // 双击标题栏恢复默认位置
  const onTitlebarDblClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement
    if (target.closest("button")) return
    setPos(null)
  }
  // 面板内 Esc：关闭面板且不触发画布选父级
  const onPanelKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation()
      props.onToggle()
    }
  }

  const panelStyle = () => {
    const p = pos()
    if (!p) return { right: "12px", top: "12px" }
    return { left: `${p.left}px`, top: `${p.top}px`, right: "auto" }
  }

  return (
    <Show when={props.open && props.element()}>
      <div
        ref={panelRef}
        class="octo-props-panel"
        classList={{ drag: drag() }}
        style={panelStyle()}
        tabindex="-1"
        onKeyDown={onPanelKeyDown}
      >
        <div
          class="ptabs"
          onPointerDown={onTitlebarPointerDown}
          onDblClick={onTitlebarDblClick}
        >
          <button type="button" class="pt on">属性</button>
          <span style={{ flex: "1" }} />
          <span class="text-[11px] color-[#8a90a0] truncate" style={{ "max-width": "140px" }} title={props.title()}>{props.title()}</span>
          <button type="button" class="pclose" title="关闭（Esc）" onClick={() => props.onToggle()}>✕</button>
        </div>
        <div class="pbody">
          {props.layerTree?.()}
          <Show
            when={!props.dynamic?.()}
            fallback={
              <div style={{ padding: "16px 14px", display: "flex", "flex-direction": "column", gap: "10px" }}>
                <div style={{ display: "flex", "align-items": "center", "font-size": "13px", "font-weight": 600, color: "#1A1D26" }}>
                  <span class="octo-dyn-chip" style={{ height: "22px" }}>动态内容</span>
                </div>
                <div style={{ "font-size": "12px", color: "#5B6170", "line-height": "1.7" }}>
                  这一块的数据是页面打开时从接口拉取、由脚本渲染的。在这里手改只会改到当前显示的结果，刷新后会还原，所以不提供属性编辑。
                </div>
                <div style={{ "font-size": "12px", color: "#5B6170", "line-height": "1.7" }}>要改这一块：用工具条上的评论，或问 Octo，Octo 会去改生成它的代码。</div>
              </div>
            }
          >
            <For each={props.config()}>
              {(group) => (
                <div style={{ padding: group.title ? "8px 14px 4px" : "0 14px" }}>
                  <Show when={group.title}>
                    <div style={{ "font-size": "12px", "font-weight": 600, color: "#1A1D26", "padding-bottom": "4px" }}>{group.title}</div>
                  </Show>
                  <For each={group.items}>
                    {(item) => (
                      <div>{renderConfigItem(item, () => getValue(item.key), (v) => setValue(item.key, v), props.colors?.() ?? [])}</div>
                    )}
                  </For>
                </div>
              )}
            </For>
          </Show>
        </div>
      </div>
    </Show>
  )
}
