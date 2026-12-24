import { createEffect, createSignal, onCleanup, Show, type JSX } from "solid-js"
import { Portal } from "solid-js/web"

export type V2ContextMenuProps = {
  show: boolean
  x: number
  y: number
  /** Anchor the menu to this element (e.g. the kebab button) instead of x/y. */
  triggerEl?: () => HTMLElement | undefined
  onClose: () => void
  onContextMenuBackdrop?: (event: MouseEvent) => void
  children: JSX.Element
}

/**
 * Shared V2 floating menu shell. The design sheet uses a 200px white card with
 * 36px rows, 18px icons and a soft shadow. Rendering through a Portal keeps the
 * menu above sidebar rows and out of their stacking/clipping contexts.
 */
export function V2ContextMenu(props: V2ContextMenuProps) {
  const [menuStyle, setMenuStyle] = createSignal<{ left: string; top: string; visibility: "visible" | "hidden" }>({
    left: "0px",
    top: "0px",
    visibility: "hidden",
  })
  let menu: HTMLDivElement | undefined
  let backdrop: HTMLDivElement | undefined

  createEffect(() => {
    if (!props.show) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (backdrop?.contains(target)) return
      if (props.triggerEl?.()?.contains(target)) return
      props.onClose()
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    onCleanup(() => document.removeEventListener("pointerdown", onPointerDown, true))
  })

  createEffect(() => {
    if (!props.show) return
    const x = props.x
    const y = props.y
    // Hide while positioning so a reopened menu never flashes at the old spot.
    setMenuStyle({ left: "0px", top: "0px", visibility: "hidden" })
    const position = () => {
      requestAnimationFrame(() => {
        if (!menu) return
        const menuHeight = menu.offsetHeight
        const menuWidth = menu.offsetWidth
        const minMargin = 24
        const trigger = props.triggerEl?.()
        let top: number
        let left: number
        if (trigger?.isConnected) {
          const rect = trigger.getBoundingClientRect()
          top = rect.bottom + 4
          left = rect.right - menuWidth
        } else {
          top = y
          left = x
        }
        if (top + menuHeight > window.innerHeight - minMargin) {
          top = Math.max(0, window.innerHeight - menuHeight - minMargin)
        }
        if (left + menuWidth > window.innerWidth - minMargin) {
          left = Math.max(0, window.innerWidth - menuWidth - minMargin)
        }
        setMenuStyle({
          left: `${Math.max(0, left)}px`,
          top: `${Math.max(0, top)}px`,
          visibility: "visible",
        })
      })
    }
    position()
    window.addEventListener("resize", position)
    onCleanup(() => window.removeEventListener("resize", position))
  })

  return (
    <Show when={props.show}>
      <Portal>
        <div
          class="fixed inset-0 z-[120]"
          onContextMenu={(event) => {
            event.preventDefault()
            if (props.onContextMenuBackdrop) {
              props.onContextMenuBackdrop(event)
              return
            }
            props.onClose()
          }}
          onClick={props.onClose}
          onKeyDown={(event) => {
            if (event.key === "Escape") props.onClose()
          }}
          tabIndex={-1}
          ref={(el) => {
            backdrop = el
            requestAnimationFrame(() => el.focus())
          }}
        >
          <div
            ref={(el) => {
              menu = el
            }}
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
            onClick={(event) => event.stopPropagation()}
          >
            {props.children}
          </div>
        </div>
      </Portal>
    </Show>
  )
}

export function V2MenuItem(props: {
  label: string
  icon?: JSX.Element
  danger?: boolean
  disabled?: boolean
  title?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      data-slot="dropdown-menu-item"
      data-disabled={props.disabled ? "" : undefined}
      class="flex w-full items-center gap-2 text-left disabled:opacity-40"
      disabled={props.disabled}
      title={props.title}
      onClick={props.onClick}
      style={{ color: props.danger ? "#C7254E" : undefined }}
    >
      {props.icon}
      <span data-slot="dropdown-menu-item-label">{props.label}</span>
    </button>
  )
}

export function V2MenuSeparator() {
  return <div data-slot="dropdown-menu-separator" style={{ height: "1px", background: "rgba(0,0,0,0.08)", margin: "2px 0" }} />
}
