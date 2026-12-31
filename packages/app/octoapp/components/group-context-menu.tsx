import { createEffect, createSignal, onCleanup, Show, For } from "solid-js"
import { Portal } from "solid-js/web"
import { Icon } from "@opencode-ai/ui/icon"
import type { MakeGroup } from "@/hooks/use-make-groups"
import trashPng from "@/pages/_shell/icons/trash.png"
import squareAndPencilPng from "@/pages/_shell/icons/square_and_pencil.png"
import arrowRightFolderCirclePng from "@/pages/_shell/icons/arrow_right_folder_circle.png"

export type GroupContextMenuProps = {
  show: boolean
  x: number
  y: number
  group: MakeGroup | null
  /** V2 visual variant; V1 keeps the original 175px menu and actions. */
  variant?: "v1" | "v2"
  /** V2 primary menu matches the design sheet: 新建对话 / 重命名 / 移动到分组. */
  primary?: boolean
  /** Target groups for the V2 “移动到分组” submenu (current group excluded by caller). */
  groups?: MakeGroup[]
  onClose: () => void
  onNewSession: (group: MakeGroup) => void
  onRename: (group: MakeGroup) => void
  onRemove: (group: MakeGroup) => void
  /** V2: move this group's conversations to another group, or null for project root. */
  onMoveGroup?: (group: MakeGroup, targetGroupId: string | null) => void
  /** Hide the "项目根级" target for virtual containers (e.g. ungrouped). */
  hideRootTarget?: boolean
  /** V2 primary menu: show the "移除对话分组" action instead of the "移动到分组" submenu. */
  showMoveToGroup?: boolean
  /** Custom backdrop right-click handler. Used by the sidebar to re-target the
   *  menu to another group on right-click. Defaults to closing the menu. */
  onContextMenuBackdrop?: (e: MouseEvent) => void
}

/**
 * Cursor-positioned context menu for a conversation group, mirroring the
 * session context menu so the menu opens at the click point instead of being
 * anchored to the right-side kebab button. Purely presentational; all actions
 * delegate to callbacks.
 */
export function GroupContextMenu(props: GroupContextMenuProps) {
  const [menuStyle, setMenuStyle] = createSignal<{ left: string; top: string; visibility: "visible" | "hidden" }>({
    left: "0px",
    top: "0px",
    visibility: "hidden",
  })
  const [contextMenuRef, setContextMenuRef] = createSignal<HTMLDivElement | undefined>(undefined)
  const [backdropRef, setBackdropRef] = createSignal<HTMLDivElement | undefined>(undefined)
  const [submenuOpen, setSubmenuOpen] = createSignal(false)

  createEffect(() => {
    if (!props.show) setSubmenuOpen(false)
  })

  // Same above-backdrop dismiss as session-context-menu: elements stacked over
  // the backdrop (e.g. studio-center-header kebab at z-60) otherwise never
  // dismiss the menu.
  createEffect(() => {
    if (!(props.show && props.group)) return
    const onPointerDown = (e: PointerEvent) => {
      if (backdropRef()?.contains(e.target as Node)) return
      props.onClose()
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    onCleanup(() => document.removeEventListener("pointerdown", onPointerDown, true))
  })

  createEffect(() => {
    if (!(props.show && props.group)) return
    const x = props.x
    const y = props.y
    // Hide while (re)positioning so a retarget never flashes at the old spot.
    setMenuStyle({ left: "0px", top: "0px", visibility: "hidden" })
    requestAnimationFrame(() => {
      const menu = contextMenuRef()
      if (!menu) return
      const menuHeight = menu.offsetHeight
      const menuWidth = menu.offsetWidth
      const viewportHeight = window.innerHeight
      const viewportWidth = window.innerWidth
      const minMargin = 24

      let top = y
      let left = x
      if (top + menuHeight > viewportHeight - minMargin) {
        top = Math.max(0, viewportHeight - menuHeight - minMargin)
      }
      if (left + menuWidth > viewportWidth - minMargin) {
        left = Math.max(0, viewportWidth - menuWidth - minMargin)
      }
      if (left < 0) left = 0
      if (top < 0) top = 0
      setMenuStyle({ left: `${left}px`, top: `${top}px`, visibility: "visible" })
    })
  })

  return (
    <Show when={props.show && props.group}>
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
              "min-height": props.variant === "v2" ? "0" : "116px",
              padding: "4px",
              display: "flex",
              "flex-direction": "column",
              gap: "4px",
              overflow: "visible",
              "background-color": "#fff",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <Show
              when={props.variant === "v2" && props.primary}
              fallback={
                <>
                  <button
                    data-slot="dropdown-menu-item"
                    class="flex items-center gap-2"
                    onClick={() => {
                      const g = props.group
                      if (!g) return
                      props.onClose()
                      props.onNewSession(g)
                    }}
                  >
                    <Icon name="plus" size="small" style={{ width: "14px", height: "14px", "flex-shrink": "0", color: "rgba(0,0,0,0.6)" }} />
                    <span data-slot="dropdown-menu-item-label">新建对话</span>
                  </button>
                  <button
                    data-slot="dropdown-menu-item"
                    class="flex items-center gap-2"
                    onClick={() => {
                      const g = props.group
                      if (!g) return
                      props.onClose()
                      props.onRename(g)
                    }}
                  >
                    <img src={squareAndPencilPng} style={{ width: "14px", height: "14px", "flex-shrink": "0" }} alt="" draggable={false} />
                    <span data-slot="dropdown-menu-item-label">重命名</span>
                  </button>
                  <button
                    data-slot="dropdown-menu-item"
                    class="flex items-center gap-2"
                    onClick={() => {
                      const g = props.group
                      if (!g) return
                      props.onClose()
                      props.onRemove(g)
                    }}
                  >
                    <img src={trashPng} style={{ width: "14px", height: "14px", "flex-shrink": "0" }} alt="" draggable={false} />
                    <span data-slot="dropdown-menu-item-label">移除对话分组</span>
                  </button>
                </>
              }
            >
              <button
                data-slot="dropdown-menu-item"
                class="flex items-center gap-2"
                onClick={() => {
                  const g = props.group
                  if (!g) return
                  props.onClose()
                  props.onNewSession(g)
                }}
              >
                <Icon name="plus" size="small" style={{ width: "14px", height: "14px", "flex-shrink": "0", color: "rgba(0,0,0,0.6)" }} />
                <span data-slot="dropdown-menu-item-label">新建对话</span>
              </button>
              <button
                data-slot="dropdown-menu-item"
                class="flex items-center gap-2"
                onClick={() => {
                  const g = props.group
                  if (!g) return
                  props.onClose()
                  props.onRename(g)
                }}
              >
                <img src={squareAndPencilPng} style={{ width: "14px", height: "14px", "flex-shrink": "0" }} alt="" draggable={false} />
                <span data-slot="dropdown-menu-item-label">重命名</span>
              </button>
              <Show
                when={props.showMoveToGroup !== false}
                fallback={
                  <button
                    data-slot="dropdown-menu-item"
                    class="flex items-center gap-2"
                    onClick={() => {
                      const g = props.group
                      if (!g) return
                      props.onClose()
                      props.onRemove(g)
                    }}
                  >
                    <img src={trashPng} style={{ width: "14px", height: "14px", "flex-shrink": "0" }} alt="" draggable={false} />
                    <span data-slot="dropdown-menu-item-label">移除对话分组</span>
                  </button>
                }
              >
                <div class="relative">
                  <button
                    data-slot="dropdown-menu-item"
                    class="flex w-full items-center gap-2"
                    style={{ "justify-content": "space-between" }}
                    onClick={() => setSubmenuOpen((value) => !value)}
                  >
                    <span class="flex items-center gap-2">
                      <img src={arrowRightFolderCirclePng} style={{ width: "14px", height: "14px", "flex-shrink": "0" }} alt="" draggable={false} />
                      <span data-slot="dropdown-menu-item-label">移动到分组</span>
                    </span>
                    <Icon name="chevron-right" size="small" style={{ width: "14px", height: "14px", color: "rgba(0,0,0,0.4)" }} />
                  </button>
                  <Show when={submenuOpen()}>
                    <div
                      data-component="dropdown-menu-content"
                      data-context-menu
                      data-v2-menu
                      class="absolute"
                      style={{
                        left: "calc(100% + 4px)",
                        top: "-4px",
                        width: "200px",
                        "max-height": "220px",
                        padding: "4px",
                        display: "flex",
                        "flex-direction": "column",
                        gap: "4px",
                        overflow: "auto",
                        "background-color": "#fff",
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <For each={(props.groups ?? []).filter((target) => target.id !== props.group?.id)}>
                        {(target) => (
                          <button
                            data-slot="dropdown-menu-item"
                            class="flex items-center gap-2"
                            onClick={() => {
                              const g = props.group
                              if (!g) return
                              props.onClose()
                              props.onMoveGroup?.(g, target.id)
                            }}
                          >
                            <Icon name="folder" size="small" style={{ color: "rgba(0,0,0,0.6)" }} />
                            <span data-slot="dropdown-menu-item-label">{target.name}</span>
                          </button>
                        )}
                      </For>
                      <Show when={(props.groups ?? []).filter((target) => target.id !== props.group?.id).length === 0}>
                        <div class="px-2 py-1 text-[11px]" style={{ color: "#999" }}>暂无其他分组</div>
                      </Show>
                      <Show when={!props.hideRootTarget}>
                        <div style={{ height: "1px", background: "rgba(0,0,0,0.08)", margin: "4px 0" }} />
                        <button
                          data-slot="dropdown-menu-item"
                          class="flex items-center gap-2"
                          onClick={() => {
                            const g = props.group
                            if (!g) return
                            props.onClose()
                            props.onMoveGroup?.(g, null)
                          }}
                        >
                          <Icon name="folder" size="small" style={{ color: "rgba(0,0,0,0.6)" }} />
                          <span data-slot="dropdown-menu-item-label">项目根级</span>
                        </button>
                      </Show>
                    </div>
                  </Show>
                </div>
              </Show>
            </Show>
          </div>
        </div>
      </Portal>
    </Show>
  )
}
