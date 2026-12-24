import type { Session } from "@opencode-ai/sdk/v2/client"
import { createEffect, createMemo, createSignal, onCleanup, Show, For } from "solid-js"
import { Portal } from "solid-js/web"
import { Icon } from "@opencode-ai/ui/icon"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { ScrollableText } from "@/components/session-list"
import type { SidebarGroup } from "@/components/agent-sidebar"
import { DialogShareSession } from "@/components/dialog-share-session"
import { IconScheduleClock } from "@/components/schedule-icons"
import { useLanguage } from "@/context/language"
import { useSessionShareBlockReason } from "@/hooks/use-session-share-block-reason"
import { usePortableSessionActions } from "@/hooks/use-portable-session-actions"
import { tracker } from "@/utils/tracker"
import trashPng from "@/pages/_shell/icons/trash.png"
import pinPng from "@/pages/_shell/icons/pin.png"
import folderBadgePlusPng from "@/pages/_shell/icons/folder_badge_plus.png"
import arrowRightFolderCirclePng from "@/pages/_shell/icons/arrow_right_folder_circle.png"
import squareAndPencilPng from "@/pages/_shell/icons/square_and_pencil.png"
import folderLineClosePng from "@/pages/_shell/icons/Folder_line_close.png"
import checkmarkPng from "@/pages/_shell/icons/checkmark.png"
import sharePng from "@/pages/_shell/icons/share.png"
import sessionExportIcon from "@/pages/_shell/icons/session_export.svg"
import sessionImportIcon from "@/pages/_shell/icons/session_import.svg"

export type SessionGroupMapping = Record<string, { groupId: string; position: number }>

export type SessionContextMenuProps = {
  studioLayout?: boolean
  /** V2 visual variant. V1 keeps the original 14px icons / 175px width. */
  variant?: "v1" | "v2"
  /** V2 primary menu shows only the actions in the design sheet. */
  primary?: boolean
  show: boolean
  x: number
  y: number
  session: Session | null
  hasMessages: boolean
  groups?: SidebarGroup[]
  sessionGroupMapping?: SessionGroupMapping
  onClose: () => void
  onRename: (session: Session) => void
  onTogglePin: (session: Session) => void
  /** V2 optional actions. The V1 sidebar leaves these undefined. */
  onCopy?: (session: Session) => void
  onArchive?: (session: Session) => void
  onMoveUp?: (session: Session) => void
  onMoveDown?: (session: Session) => void
  canMoveUp?: boolean
  canMoveDown?: boolean
  onViewSchedule?: () => void
  onDelete: (session: Session) => void
  onMoveToGroup?: (session: Session, groupId: string) => void
  onRemoveFromGroup?: (session: Session) => void
  onCreateGroupForSession?: (session: Session) => void
  trackerModule?: string
  /** Custom backdrop right-click handler. Used by the sidebar to re-target the
   *  menu to another session on right-click. Defaults to closing the menu. */
  onContextMenuBackdrop?: (e: MouseEvent) => void
  /** Trigger element to anchor the menu to (e.g. the kebab button). When provided,
   *  the menu follows the element on window resize instead of staying at the
   *  click-point coordinates. */
  triggerEl?: () => HTMLElement | undefined
}

/**
 * Shared session context menu used by the sidebar (right-click / row 3-dot) and
 * the design page header kebab. Purely presentational: positioning + the
 * "移动到分组" submenu are self-contained; all actions delegate to callbacks.
 */
export function SessionContextMenu(props: SessionContextMenuProps) {
  const dialog = useDialog()
  const language = useLanguage()
  const shareBlockReason = useSessionShareBlockReason(() => props.session, () => props.show)
  const [menuStyle, setMenuStyle] = createSignal<{ left: string; top: string; visibility: "visible" | "hidden" }>({
    left: "0px",
    top: "0px",
    visibility: "hidden",
  })
  const [contextMenuRef, setContextMenuRef] = createSignal<HTMLDivElement | undefined>(undefined)
  const [backdropRef, setBackdropRef] = createSignal<HTMLDivElement | undefined>(undefined)

  // Elements stacked above the backdrop (e.g. dialogs at z-150, popper
  // dropdowns at z-99999) never receive the backdrop's onClick/onContextMenu
  // dismiss, so the menu would stay open behind them. Close on capture-phase
  // pointerdown that lands outside the backdrop; presses on/inside the
  // backdrop keep flowing to its own handlers (click-dismiss + right-click
  // session re-targeting).
  // Presses on the trigger element are skipped too: its own click handler
  // toggles the menu, otherwise pointerdown would close it and the ensuing
  // click would immediately reopen it (second click never hides the menu).
  createEffect(() => {
    if (!(props.show && props.session)) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (backdropRef()?.contains(target)) return
      if (props.triggerEl?.()?.contains(target)) return
      props.onClose()
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    onCleanup(() => document.removeEventListener("pointerdown", onPointerDown, true))
  })

  const [showGroupSubmenu, setShowGroupSubmenu] = createSignal(false)
  const portable = usePortableSessionActions({ session: () => props.session, close: props.onClose })
  const [hoveredGroupId, setHoveredGroupId] = createSignal<string | null>(null)
  const [submenuVertical, setSubmenuVertical] = createSignal<"down" | "up">("down")
  let submenuHideTimer: ReturnType<typeof setTimeout> | undefined
  const showSubmenuNow = () => { clearTimeout(submenuHideTimer); setShowGroupSubmenu(true) }
  const scheduleHideSubmenu = () => { clearTimeout(submenuHideTimer); submenuHideTimer = setTimeout(() => setShowGroupSubmenu(false), 200) }

  const shareSession = () => {
    const session = props.session
    if (!session || shareBlockReason()) return
    tracker.interaction({ module: props.trackerModule ?? "session", name: "share-session" })
    props.onClose()
    dialog.show(() => <DialogShareSession session={session} trackerModule={props.trackerModule} />)
  }

  // Reset submenu state when the menu closes so it doesn't reappear on next open.
  createEffect(() => {
    if (!props.show) {
      clearTimeout(submenuHideTimer)
      setShowGroupSubmenu(false)
    }
  })

  const submenuSide = createMemo<"right" | "left">(() => {
    if (!showGroupSubmenu()) return "right"
    const menuLeft = parseFloat(menuStyle().left) || 0
    return menuLeft + 175 * 2 + 24 > window.innerWidth ? "left" : "right"
  })

  createEffect(() => {
    if (!showGroupSubmenu()) { setSubmenuVertical("down"); return }
    requestAnimationFrame(() => {
      const menu = contextMenuRef()
      if (!menu) return
      const trigger = menu.querySelector<HTMLButtonElement>('[data-submenu-trigger]')
      if (!trigger) return
      const triggerRect = trigger.getBoundingClientRect()
      const viewportHeight = window.innerHeight
      const minMargin = 24
      const submenuMaxHeight = 200
      setSubmenuVertical(triggerRect.top + submenuMaxHeight > viewportHeight - minMargin ? "up" : "down")
    })
  })

  createEffect(() => {
    if (!(props.show && props.session)) return

    const position = () => {
      requestAnimationFrame(() => {
        const menu = contextMenuRef()
        if (!menu) return
        const menuHeight = menu.offsetHeight
        const menuWidth = menu.offsetWidth
        const viewportHeight = window.innerHeight
        const viewportWidth = window.innerWidth
        const minMargin = 24

        const trigger = props.triggerEl?.()
        let top: number
        let left: number
        // 触发元素已脱离 DOM（如切换会话后头部按钮被重建）时 getBoundingClientRect
        // 全为 0，会把菜单顶到屏幕左上角；回退到打开菜单时记录的点击坐标。
        if (trigger?.isConnected) {
          const rect = trigger.getBoundingClientRect()
          top = rect.bottom + 4
          left = rect.right - menuWidth
        } else {
          top = props.y
          left = props.x
        }
        if (top + menuHeight > viewportHeight - minMargin) {
          top = Math.max(0, viewportHeight - menuHeight - minMargin)
        }
        if (left + menuWidth > viewportWidth - minMargin) {
          left = Math.max(0, viewportWidth - menuWidth - minMargin)
        }
        if (left < 0) left = 0
        if (top < 0) top = 0
        setMenuStyle({
          left: `${left}px`,
          top: `${top}px`,
          visibility: "visible",
        })
      })
    }

    position()

    if (props.triggerEl) {
      window.addEventListener("resize", position)
      onCleanup(() => window.removeEventListener("resize", position))
    }
  })

  return (
    <Show when={props.show && props.session}>
      <Portal>
        <div
          class="fixed inset-0 z-[120]"
          onContextMenu={(e) => {
            e.preventDefault()
            if (props.onContextMenuBackdrop) { props.onContextMenuBackdrop(e); return }
            props.onClose()
          }}
          onClick={props.onClose}
          onKeyDown={(e) => { if (e.key === "Escape") props.onClose() }}
          tabIndex={-1}
          ref={(el) => { setBackdropRef(el); requestAnimationFrame(() => el?.focus()) }}
        >
          <div
            ref={setContextMenuRef}
            data-component="dropdown-menu-content"
            data-context-menu
            data-v2-menu={props.variant === "v2" ? "" : undefined}
            style={{
              position: "absolute",
              left: menuStyle().left,
              top: menuStyle().top,
              visibility: menuStyle().visibility,
              width: props.variant === "v2" ? "200px" : "175px",
              padding: "4px",
              display: "flex",
              "flex-direction": "column",
              gap: "4px",
              overflow: "visible",
              "background-color": "#fff",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <Show when={props.hasMessages || props.studioLayout}>
              <button
                data-slot="dropdown-menu-item"
                class="flex items-center gap-2"
                onClick={() => {
                  const s = props.session
                  if (!s) return
                  props.onRename(s)
                }}
              >
                <img src={squareAndPencilPng} style={{ width: "14px", height: "14px", "flex-shrink": "0" }} alt="" draggable={false} />
                <span data-slot="dropdown-menu-item-label">重命名</span>
              </button>
            </Show>
            <Show when={props.onCopy && !props.primary}>
              <button
                data-slot="dropdown-menu-item"
                class="flex items-center gap-2"
                onClick={() => {
                  const s = props.session
                  if (!s) return
                  props.onCopy?.(s)
                }}
              >
                <Icon name="copy" size="small" style={{ width: "14px", height: "14px", color: "rgba(0,0,0,0.6)", "flex-shrink": "0" }} />
                <span data-slot="dropdown-menu-item-label">复制</span>
              </button>
            </Show>
            <button
              data-slot="dropdown-menu-item"
              class="flex items-center gap-2"
              onClick={() => {
                const s = props.session
                if (!s) return
                props.onTogglePin(s)
              }}
            >
              <img src={pinPng} style={{ width: "14px", height: "14px", "flex-shrink": "0" }} alt="" draggable={false} />
              <span data-slot="dropdown-menu-item-label">{props.session && props.session.pinned ? (props.primary ? "取消置顶" : "取消置顶聊天") : "置顶"}</span>
            </button>
            <Show when={(props.onMoveUp || props.onMoveDown) && !props.primary}>
              <Show when={props.onMoveUp}>
                <button
                  data-slot="dropdown-menu-item"
                  class="flex items-center gap-2"
                  disabled={props.canMoveUp === false}
                  style={{ opacity: props.canMoveUp === false ? 0.4 : 1, cursor: props.canMoveUp === false ? "not-allowed" : undefined }}
                  onClick={() => {
                    const s = props.session
                    if (!s || props.canMoveUp === false) return
                    props.onMoveUp?.(s)
                  }}
                >
                  <span data-slot="dropdown-menu-item-label">上移</span>
                </button>
              </Show>
              <Show when={props.onMoveDown}>
                <button
                  data-slot="dropdown-menu-item"
                  class="flex items-center gap-2"
                  disabled={props.canMoveDown === false}
                  style={{ opacity: props.canMoveDown === false ? 0.4 : 1, cursor: props.canMoveDown === false ? "not-allowed" : undefined }}
                  onClick={() => {
                    const s = props.session
                    if (!s || props.canMoveDown === false) return
                    props.onMoveDown?.(s)
                  }}
                >
                  <span data-slot="dropdown-menu-item-label">下移</span>
                </button>
              </Show>
            </Show>
            <Show when={props.onViewSchedule && !props.primary}>
              <button
                type="button"
                data-slot="dropdown-menu-item"
                class="flex items-center gap-1"
                onClick={() => {
                  props.onClose()
                  props.onViewSchedule?.()
                }}
              >
                <IconScheduleClock size={14} class="shrink-0" />
                <span data-slot="dropdown-menu-item-label">查看定时任务</span>
              </button>
            </Show>
            <div style={{ height: "1px", background: "rgba(0,0,0,0.08)", margin: "2px 0" }} />
            <button
              data-slot="dropdown-menu-item"
              class="flex items-center gap-2"
              onClick={shareSession}
              disabled={!!shareBlockReason()}
              title={shareBlockReason()}
              style={{ opacity: shareBlockReason() ? 0.5 : 1, cursor: shareBlockReason() ? "not-allowed" : undefined }}
            >
              <img src={sharePng} style={{ width: "14px", height: "14px", "flex-shrink": "0" }} alt="" draggable={false} />
              <span data-slot="dropdown-menu-item-label">分享</span>
            </button>
            <Show when={portable.supported()}>
              <button
              data-slot="dropdown-menu-item"
              class="flex items-center gap-2"
              disabled={!!portable.action() || !!shareBlockReason()}
              title={shareBlockReason()}
              style={{ opacity: shareBlockReason() ? 0.5 : 1, cursor: shareBlockReason() ? "not-allowed" : undefined }}
              onClick={() => void portable.exportSession()}
              >
                <span data-v2-icon class="flex h-[14px] w-[14px] shrink-0 items-center justify-center">
                  <img src={sessionExportIcon} width={14} height={14} alt="" draggable={false} />
                </span>
                <span data-slot="dropdown-menu-item-label" class="flex-1 whitespace-nowrap">
                  {language.t("session.portable.export") || "导出"}
                </span>
              </button>
              <button
                data-slot="dropdown-menu-item"
                class="flex items-center gap-2"
                disabled={!!portable.action()}
                onClick={() => void portable.importSession()}
              >
                <span data-v2-icon class="flex h-[14px] w-[14px] shrink-0 items-center justify-center">
                  <img src={sessionImportIcon} width={14} height={14} alt="" draggable={false} />
                </span>
                <span data-slot="dropdown-menu-item-label" class="flex-1 whitespace-nowrap">
                  {language.t("session.portable.import") || "导入"}
                </span>
              </button>
            </Show>
            <Show when={props.onArchive && !props.primary}>
              <button
                data-slot="dropdown-menu-item"
                class="flex items-center gap-2"
                onClick={() => {
                  const s = props.session
                  if (!s) return
                  props.onArchive?.(s)
                }}
              >
                <Icon name="archive" size="small" style={{ width: "14px", height: "14px", color: "rgba(0,0,0,0.6)", "flex-shrink": "0" }} />
                <span data-slot="dropdown-menu-item-label">归档</span>
              </button>
            </Show>
            <button
              data-slot="dropdown-menu-item"
              class="flex items-center gap-2"
              onClick={() => {
                const s = props.session
                if (!s) return
                props.onDelete(s)
              }}
            >
              <img src={trashPng} style={{ width: "14px", height: "14px", "flex-shrink": "0" }} alt="" draggable={false} />
              <span data-slot="dropdown-menu-item-label">{props.studioLayout ? props.session?.studio_mode === "board" ? "删除画布" : "删除对话" : "删除"}</span>
            </button>
            <Show when={props.groups}>
              <div style={{ height: "1px", background: "rgba(0,0,0,0.08)", margin: "2px 0" }} />
              <div
                class="relative"
                onMouseEnter={showSubmenuNow}
                onMouseLeave={scheduleHideSubmenu}
              >
                <button
                  data-slot="dropdown-menu-item"
                  data-submenu-trigger
                  class="flex items-center gap-2 w-full"
                  style={{ "justify-content": "space-between" }}
                  onMouseEnter={showSubmenuNow}
                >
                  <span class="flex items-center gap-2">
                    <img src={arrowRightFolderCirclePng} style={{ width: "14px", height: "14px", "flex-shrink": "0" }} alt="" draggable={false} />
                    <span data-slot="dropdown-menu-item-label">移动到分组</span>
                  </span>
                  <Icon name="chevron-right" size="small" style={{ width: "14px", height: "14px", color: "rgba(0,0,0,0.4)" }} />
                </button>
                <Show when={showGroupSubmenu()}>
                  <div
                    data-component="dropdown-menu-content"
                    data-v2-menu={props.variant === "v2" ? "" : undefined}
                    class="absolute"
                    style={{
                      position: "absolute",
                      ...(submenuSide() === "right"
                        ? { left: "calc(100% + 4px)" }
                        : { right: "calc(100% + 4px)" }),
                      ...(submenuVertical() === "down"
                        ? { top: "-4px" }
                        : { bottom: "-4px" }),
                      width: props.variant === "v2" ? "200px" : "175px",
                      "max-height": "200px",
                      "min-height": "40px",
                      padding: "4px 2px 4px 4px",
                      display: "flex",
                      "flex-direction": "column",
                      gap: "4px",
                      overflow: "auto",
                      "background-color": "#fff",
                    }}
                    onMouseEnter={showSubmenuNow}
                    onMouseLeave={scheduleHideSubmenu}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div class="submenu-scroll" style={{ "overflow-y": "auto", "min-height": "0" }}>
                      <Show
                        when={props.groups!.length}
                        fallback={
                          <div class="flex items-center text-[14px] leading-[20px]" style={{ height: "36px", "padding-left": "8px", color: "#777777", "flex-shrink": "0" }}>
                            暂无可移动的分组
                          </div>
                        }
                      >
                        <For each={props.groups?.filter((group) => !props.studioLayout || !group.studio_mode || group.studio_mode === (props.session?.studio_mode ?? "conversation"))}>
                          {(group) => (
                            <button
                              data-slot="dropdown-menu-item"
                              class="flex items-center gap-2"
                              style={{ height: "36px", "flex-shrink": "0" }}
                              onMouseEnter={() => setHoveredGroupId(group.id)}
                              onMouseLeave={() => setHoveredGroupId(null)}
                              onClick={() => {
                                const s = props.session
                                if (!s) return
                                props.onMoveToGroup?.(s, group.id)
                              }}
                            >
                              <img src={folderLineClosePng} style={{ width: "14px", height: "14px", "flex-shrink": "0" }} alt="" draggable={false} />
                              <ScrollableText text={group.name} hovered={hoveredGroupId() === group.id} />
                              <Show when={props.session && props.sessionGroupMapping?.[props.session.id]?.groupId === group.id}>
                                <img src={checkmarkPng} style={{ width: "14px", height: "14px", "flex-shrink": "0" }} alt="" draggable={false} />
                              </Show>
                            </button>
                          )}
                        </For>
                      </Show>
                    </div>
                    <div style={{ height: "1px", background: "rgba(0,0,0,0.08)", margin: "2px 0", "flex-shrink": "0" }} />
                    <button
                      data-slot="dropdown-menu-item"
                      class="flex items-center gap-2"
                      style={{ height: "36px", "flex-shrink": "0" }}
                      onClick={() => {
                        const s = props.session
                        if (!s) return
                        props.onCreateGroupForSession?.(s)
                      }}
                    >
                      <img src={folderLineClosePng} style={{ width: "14px", height: "14px", "flex-shrink": "0" }} alt="" draggable={false} />
                      <span data-slot="dropdown-menu-item-label">新建分组</span>
                    </button>
                  </div>
                </Show>
              </div>
            </Show>
            <Show when={props.session && props.sessionGroupMapping?.[props.session.id] && !props.session.pinned && !props.primary}>
              <button
                data-slot="dropdown-menu-item"
                class="flex items-center gap-2"
                onClick={() => {
                  const s = props.session
                  if (!s) return
                  props.onRemoveFromGroup?.(s)
                }}
              >
                <img src={folderBadgePlusPng} style={{ width: "14px", height: "14px", "flex-shrink": "0" }} alt="" draggable={false} />
                <span data-slot="dropdown-menu-item-label">移出此分组</span>
              </button>
            </Show>
          </div>
        </div>
      </Portal>
    </Show>
  )
}
