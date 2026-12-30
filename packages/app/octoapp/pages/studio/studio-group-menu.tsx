import { onCleanup, onMount } from "solid-js"
import { Portal } from "solid-js/web"
import { Icon } from "@opencode-ai/ui/icon"
import edit from "@/pages/_shell/icons/square_and_pencil.png"
import trash from "@/pages/_shell/icons/trash.png"

export type StudioGroupMenuTarget = {
  id: string
  x: number
  y: number
  trigger: HTMLElement
}

export function StudioGroupMenu(props: {
  target: StudioGroupMenuTarget
  label: string
  onClose: () => void
  onNew: () => void
  onRename: () => void
  onRemove: () => void
}) {
  let menu!: HTMLDivElement
  function position() {
    menu.style.left = `${Math.max(0, Math.min(props.target.x, window.innerWidth - menu.offsetWidth - 24))}px`
    menu.style.top = `${Math.max(0, Math.min(props.target.y, window.innerHeight - menu.offsetHeight - 24))}px`
  }
  function close() {
    props.onClose()
    props.target.trigger.focus({ preventScroll: true })
  }
  function select(action: () => void) {
    close()
    action()
  }
  function keydown(event: KeyboardEvent) {
    if (event.key === "Escape" || event.key === "Tab") {
      event.stopPropagation()
      if (event.key === "Escape") event.preventDefault()
      close()
      return
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
    event.preventDefault()
    const items = Array.from(menu.querySelectorAll("button"))
    const index = items.findIndex((item) => item === document.activeElement)
    if (event.key === "Home") return items[0]?.focus()
    if (event.key === "End") return items.at(-1)?.focus()
    if (event.key === "ArrowUp") return items.at(index > 0 ? index - 1 : -1)?.focus()
    items[(index + 1) % items.length]?.focus()
  }
  onMount(() => {
    position()
    menu.focus({ preventScroll: true })
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.parentElement?.contains(event.target)) props.onClose()
    }
    document.addEventListener("pointerdown", outside, true)
    window.addEventListener("resize", position)
    onCleanup(() => {
      document.removeEventListener("pointerdown", outside, true)
      window.removeEventListener("resize", position)
    })
  })

  return (
    <Portal>
      <div
        class="studio-sidebar-group-backdrop"
        onClick={close}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          // 对话与画布分属不同的侧栏区域，让命中的标题行自行打开对应菜单。
          const heading = document
            .elementsFromPoint(event.clientX, event.clientY)
            .find((element) => element.matches(".studio-sidebar-group-heading"))
          if (!heading) return close()
          props.onClose()
          heading.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              button: 2,
              clientX: event.clientX,
              clientY: event.clientY,
            }),
          )
        }}
      >
        <div
          ref={menu!}
          class="studio-sidebar-group-menu"
          data-component="dropdown-menu-content"
          data-context-menu
          role="menu"
          aria-label={`${props.label}分组操作`}
          tabIndex={-1}
          onKeyDown={keydown}
          onClick={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            data-slot="dropdown-menu-item"
            onClick={() => select(props.onNew)}
          >
            <Icon name="plus" size="small" />
            <span data-slot="dropdown-menu-item-label">新建{props.label}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            data-slot="dropdown-menu-item"
            onClick={() => select(props.onRename)}
          >
            <img src={edit} alt="" draggable={false} />
            <span data-slot="dropdown-menu-item-label">重命名</span>
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            data-slot="dropdown-menu-item"
            onClick={() => select(props.onRemove)}
          >
            <img src={trash} alt="" draggable={false} />
            <span data-slot="dropdown-menu-item-label">移除{props.label}分组</span>
          </button>
        </div>
      </div>
    </Portal>
  )
}
