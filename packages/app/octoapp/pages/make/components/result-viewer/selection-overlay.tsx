import { Show, For, type JSX } from "solid-js"
import type { ModelEditElement } from "../model-edit-items/types"

export type HoverTargetLite = {
  dataOdId: string
  label: string
  rect: { x: number; y: number; width: number; height: number }
}

export type CanvasBox = { left: number; top: number; width: number; height: number }

/** hover 淡框 + 语义名标签 + 选中框（画布直接编辑）。
 *  坐标换算由宿主（html-renderer）注入 toCanvas：iframe 视口坐标 → 画布容器坐标（含 viewport scale / zoom / frame 偏移）。 */
export function SelectionOverlay(props: {
  hover: () => HoverTargetLite | null
  selection: () => ModelEditElement | null
  selectionRect: () => { x: number; y: number; width: number; height: number } | null
  toCanvas: (r: { x: number; y: number; width: number; height: number }) => CanvasBox
  editingText?: () => boolean
}): JSX.Element {
  const hoverStyle = (): JSX.CSSProperties => {
    const h = props.hover()
    if (!h || props.editingText?.()) return { display: "none" }
    const b = props.toCanvas(h.rect)
    return {
      display: "block",
      position: "absolute",
      left: `${b.left.toFixed(1)}px`,
      top: `${b.top.toFixed(1)}px`,
      width: `${b.width.toFixed(1)}px`,
      height: `${b.height.toFixed(1)}px`,
      "pointer-events": "none",
    }
  }

  const hoverLabelStyle = (): JSX.CSSProperties => {
    const h = props.hover()
    if (!h) return { display: "none" }
    const b = props.toCanvas(h.rect)
    const labelBelow = b.top < 24
    return {
      position: "absolute",
      left: "0",
      top: labelBelow ? "100%" : "-21px",
      "margin-top": labelBelow ? "2px" : "0",
    }
  }

  const selStyle = (): JSX.CSSProperties => {
    const sel = props.selection()
    if (!sel) return { display: "none" }
    const r = props.selectionRect() ?? sel.rect
    const b = props.toCanvas(r)
    return {
      display: "block",
      position: "absolute",
      left: `${b.left.toFixed(1)}px`,
      top: `${b.top.toFixed(1)}px`,
      width: `${b.width.toFixed(1)}px`,
      height: `${b.height.toFixed(1)}px`,
      "pointer-events": "none",
    }
  }

  const labelOf = (sel: ModelEditElement) => sel.label || sel.tagName

  return (
    <div class="octo-selection-overlay">
      {/* hover 淡框 + 语义名标签 */}
      <div class="octo-sel-hover" style={hoverStyle()}>
        <span class="octo-sel-hover-label" style={hoverLabelStyle()}>{props.hover()?.label}</span>
      </div>
      {/* 选中框 */}
      <Show when={props.selection()}>
        <div class="octo-sel-box" classList={{ "octo-sel-box-editing": !!props.editingText?.() }} style={selStyle()}>
          <Show when={!props.editingText?.()}>
            <span class="octo-sel-box-tag">{labelOf(props.selection()!)}</span>
          </Show>
        </div>
      </Show>
    </div>
  )
}
