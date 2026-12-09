import { createSignal, Show, type JSX } from 'solid-js'
import { IconExpand } from '../../icons'
import './model-edit-collapse-bubble.css'

/**
 * 面板收起后的图标气泡。
 * hover 时图标切换为 expand 并显示"展开"提示，点击气泡展开回面板。
 * 样式：45x45 白底圆角气泡 + 内层 8px 圆角 div，图标居中。
 */
export function CollapseBubble(props: {
  icon: JSX.Element
  onExpand: () => void
  disabled?: boolean
  style?: JSX.CSSProperties
}): JSX.Element {
  const [hovered, setHovered] = createSignal(false)
  return (
    <button
      type="button"
      class="me-collapse-bubble"
      style={props.style}
      title="展开"
      aria-label="展开"
      disabled={props.disabled}
      onClick={() => props.onExpand()}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div class="me-collapse-bubble-inner" classList={{ 'me-collapse-bubble-hover': hovered() }}>
        <Show when={hovered()} fallback={props.icon}>
          <IconExpand size={20} />
        </Show>
      </div>
    </button>
  )
}
