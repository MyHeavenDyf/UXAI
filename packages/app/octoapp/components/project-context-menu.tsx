import type { SidebarProject } from "@opencode-ai/sdk/v2/client"
import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { Portal } from "solid-js/web"
import { Icon } from "@opencode-ai/ui/icon"

export type ProjectContextMenuProps = {
  show: boolean
  x: number
  y: number
  project: SidebarProject | null
  onClose: () => void
  onArchive: (project: SidebarProject) => void
  onOpenFolder: (project: SidebarProject) => void
  triggerEl?: () => HTMLElement | undefined
}

/**
 * V2 本地文件夹（项目）主菜单。按设计图只保留“归档到代码仓 / 查看文件夹地址”。
 * 其他项目管理动作仍走右键菜单，避免视觉上把设计图的主菜单撑长。
 */
export function ProjectContextMenu(props: ProjectContextMenuProps) {
  const [menuStyle, setMenuStyle] = createSignal<{ left: string; top: string; visibility: "visible" | "hidden" }>({
    left: "0px",
    top: "0px",
    visibility: "hidden",
  })
  const [contextMenuRef, setContextMenuRef] = createSignal<HTMLDivElement | undefined>(undefined)
  const [backdropRef, setBackdropRef] = createSignal<HTMLDivElement | undefined>(undefined)

  createEffect(() => {
    if (!(props.show && props.project)) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (backdropRef()?.contains(target)) return
      if (props.triggerEl?.()?.contains(target)) return
      props.onClose()
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    onCleanup(() => document.removeEventListener("pointerdown", onPointerDown, true))
  })

  createEffect(() => {
    if (!(props.show && props.project)) return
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
        if (trigger?.isConnected) {
          const rect = trigger.getBoundingClientRect()
          top = rect.bottom + 4
          left = rect.right - menuWidth
        } else {
          top = props.y
          left = props.x
        }
        if (top + menuHeight > viewportHeight - minMargin) top = Math.max(0, viewportHeight - menuHeight - minMargin)
        if (left + menuWidth > viewportWidth - minMargin) left = Math.max(0, viewportWidth - menuWidth - minMargin)
        if (left < 0) left = 0
        if (top < 0) top = 0
        setMenuStyle({ left: `${left}px`, top: `${top}px`, visibility: "visible" })
      })
    }
    position()
    if (props.triggerEl) {
      window.addEventListener("resize", position)
      onCleanup(() => window.removeEventListener("resize", position))
    }
  })

  return (
    <Show when={props.show && props.project}>
      <Portal>
        <div
          class="fixed inset-0 z-[120]"
          onContextMenu={(e) => {
            e.preventDefault()
            props.onClose()
          }}
          onClick={props.onClose}
          onKeyDown={(e) => {
            if (e.key === "Escape") props.onClose()
          }}
          tabIndex={-1}
          ref={(el) => {
            setBackdropRef(el)
            requestAnimationFrame(() => el?.focus())
          }}
        >
          <div
            ref={setContextMenuRef}
            data-component="dropdown-menu-content"
            data-context-menu
            data-v2-menu
            style={{
              position: "absolute",
              left: menuStyle().left,
              top: menuStyle().top,
              visibility: menuStyle().visibility,
              width: "200px",
              padding: "4px",
              display: "flex",
              "flex-direction": "column",
              gap: "4px",
              overflow: "visible",
              "background-color": "#fff",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              data-slot="dropdown-menu-item"
              class="flex items-center gap-2"
              onClick={() => {
                const project = props.project
                if (!project) return
                props.onArchive(project)
              }}
            >
              <Icon name="archive" size="normal" style={{ color: "rgba(0,0,0,0.6)" }} />
              <span data-slot="dropdown-menu-item-label">归档到代码仓</span>
            </button>
            <button
              type="button"
              data-slot="dropdown-menu-item"
              class="flex items-center gap-2"
              onClick={() => {
                const project = props.project
                if (!project) return
                props.onOpenFolder(project)
              }}
            >
              <Icon name="folder" size="normal" style={{ color: "rgba(0,0,0,0.6)" }} />
              <span data-slot="dropdown-menu-item-label">查看文件夹地址</span>
            </button>
          </div>
        </div>
      </Portal>
    </Show>
  )
}
