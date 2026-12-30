import { Show, type JSX } from "solid-js"

const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]

/** 右下角缩放控件（M11.2）：− / 百分比（点击回 100%）/ +；步进表对齐 demo 的 ZS。 */
export function ZoomControl(props: {
  zoom: () => number
  onZoom: (z: number) => void
  onFit?: () => void
  hidden?: () => boolean
}): JSX.Element {
  const step = (dir: 1 | -1) => {
    const z = props.zoom()
    const next = dir > 0 ? ZOOM_STEPS.find((v) => v > z + 0.001) : [...ZOOM_STEPS].reverse().find((v) => v < z - 0.001)
    if (next !== undefined) props.onZoom(next)
  }
  return (
    <Show when={!props.hidden?.()}>
      <div class="octo-zoom-control">
        <button type="button" data-tip="缩小 Cmd −" onClick={() => step(-1)}>−</button>
        <button
          type="button"
          class="zv"
          data-tip={`缩放 ${Math.round(props.zoom() * 100)}% · 点击回到 100%`}
          onClick={() => props.onZoom(1)}
          onDblClick={() => props.onFit?.()}
        >
          {Math.round(props.zoom() * 100)}%
        </button>
        <button type="button" data-tip="放大 Cmd +" onClick={() => step(1)}>＋</button>
      </div>
    </Show>
  )
}
