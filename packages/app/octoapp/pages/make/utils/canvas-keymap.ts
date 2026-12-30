// 画布快捷键统一注册（od-docs/update-plan/升级实施文档.md §M0.1.4 / §M11）
//
// macOS/Windows 兼容：修饰键统一用 `e.metaKey || e.ctrlKey`（与仓库现有代码一致）。
// 使用：html-renderer 在 onMount 中 attachCanvasKeymap(el, handlers, enabled)，
// onCleanup 时调用返回的 detach（或直接把返回值交给 onCleanup）。
//
// 键位表（阶段一）：
//   P                切换 编辑视图/交互预览
//   V / H / C        底部工具 选择/抓手/评论（阶段二加 A 节点编辑、N 便签）
//   /                打开问 Octo 输入条（preventDefault 防浏览器 quick-find）
//   I                开关属性浮窗
//   Esc              上下文关闭优先级由 onEscape 处理（弹层 > 问 Octo > 评论框 > 工具 > 选父级 > 清除）
//   Enter            选中第一个子元素
//   Delete/Backspace 删除选中元素
//   mod+Z / mod+Shift+Z / mod+Y   撤销 / 重做
//   mod+S            打开版本面板聚焦命名输入（=「保存」）
//   mod+D            复制选中元素
//   Alt+↑ / Alt+↓    上移 / 下移
//   mod+ + / − / 0、Shift+1       缩放 放大/缩小/100%/适应画布

export type CanvasBottomTool = "select" | "hand" | "comment"

export type CanvasKeymapHandlers = {
  onToggleInteractionMode?: () => void
  onSetTool?: (tool: CanvasBottomTool) => void
  onOpenAsk?: () => void
  onTogglePropsPanel?: () => void
  onEscape?: () => void
  onEnter?: () => void
  onDeleteSelection?: () => void
  onUndo?: () => void
  onRedo?: () => void
  onManualSave?: () => void
  onDuplicateSelection?: () => void
  onMoveSelection?: (dir: "up" | "down") => void
  onZoomIn?: () => void
  onZoomOut?: () => void
  onZoomReset?: () => void
  onZoomFit?: () => void
}

/** 焦点在输入控件里时不处理画布快捷键（含 contenteditable 与 UI 面板内输入） */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (typeof target.isContentEditable === "boolean" && target.isContentEditable) return true
  return target.closest('input, textarea, select, [contenteditable="true"]') != null
}

const TOOL_KEYS: Record<string, CanvasBottomTool> = {
  v: "select",
  h: "hand",
  c: "comment",
}

type KeymapTarget = {
  addEventListener(type: "keydown", listener: (e: KeyboardEvent) => void): void
  removeEventListener(type: "keydown", listener: (e: KeyboardEvent) => void): void
}

/**
 * 注册画布快捷键。返回 detach 函数。
 * @param target 监听目标（window：预览页激活态即生效；HTMLElement：仅焦点在内时生效）
 * @param handlers 各键位回调（缺省的键不处理）
 * @param enabled 返回 false 时忽略该按键（按按键细粒度判定——如播放预览中仅 P 退出可用）
 */
export function attachCanvasKeymap(target: KeymapTarget, handlers: CanvasKeymapHandlers, enabled?: (e: KeyboardEvent) => boolean): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    if (enabled && !enabled(e)) return
    if (isTypingTarget(e.target)) return
    const mod = e.metaKey || e.ctrlKey
    const key = e.key.toLowerCase()

    // 撤销/重做/保存/复制（修饰键组合优先处理，防浏览器默认行为）
    if (mod && key === "z") {
      e.preventDefault()
      if (e.shiftKey) handlers.onRedo?.()
      else handlers.onUndo?.()
      return
    }
    if (mod && key === "y") {
      e.preventDefault()
      handlers.onRedo?.()
      return
    }
    if (mod && key === "s") {
      e.preventDefault()
      handlers.onManualSave?.()
      return
    }
    if (mod) {
      if (key === "d") {
        e.preventDefault()
        handlers.onDuplicateSelection?.()
        return
      }
      if (e.key === "+" || e.key === "=") {
        e.preventDefault()
        handlers.onZoomIn?.()
        return
      }
      if (e.key === "-" || e.key === "_") {
        e.preventDefault()
        handlers.onZoomOut?.()
        return
      }
      if (e.key === "0") {
        e.preventDefault()
        handlers.onZoomReset?.()
        return
      }
      return
    }

    // Alt+↑/↓ 上移下移
    if (e.altKey && e.key === "ArrowUp") {
      e.preventDefault()
      handlers.onMoveSelection?.("up")
      return
    }
    if (e.altKey && e.key === "ArrowDown") {
      e.preventDefault()
      handlers.onMoveSelection?.("down")
      return
    }

    // Shift+1 适应画布
    if (e.shiftKey && e.code === "Digit1") {
      e.preventDefault()
      handlers.onZoomFit?.()
      return
    }

    if (e.key === "Escape") {
      e.preventDefault()
      handlers.onEscape?.()
      return
    }
    if (e.key === "Enter") {
      e.preventDefault()
      handlers.onEnter?.()
      return
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault()
      handlers.onDeleteSelection?.()
      return
    }

    // 单字母工具键（无修饰键时才触发）
    if (e.altKey || e.shiftKey) return
    if (key === "p") {
      handlers.onToggleInteractionMode?.()
      return
    }
    const tool = TOOL_KEYS[key]
    if (tool) {
      handlers.onSetTool?.(tool)
      return
    }
    if (e.key === "/") {
      e.preventDefault()
      handlers.onOpenAsk?.()
      return
    }
    if (key === "i") {
      handlers.onTogglePropsPanel?.()
      return
    }
  }

  target.addEventListener("keydown", onKeyDown)
  return () => target.removeEventListener("keydown", onKeyDown)
}
