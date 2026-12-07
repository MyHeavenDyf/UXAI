import { createEffect, onCleanup } from "solid-js"

export function createStudioDialogFocus(element: () => HTMLElement | undefined, active: () => boolean) {
  createEffect(() => {
    if (!active()) return
    const root = element()
    if (!root) return
    const previous = document.activeElement
    const buttons = () =>
      Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), video[controls], [tabindex="0"]',
        ),
      ).filter((item) => !item.closest("[hidden], [inert]"))
    queueMicrotask(() => {
      if (root.isConnected && active()) (buttons()[0] ?? root).focus({ preventScroll: true })
    })
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return
      const items = buttons()
      const index = items.indexOf(document.activeElement as HTMLElement)
      if (index >= 0 && (event.shiftKey ? index > 0 : index < items.length - 1)) return
      event.preventDefault()
      ;(event.shiftKey ? (items.at(-1) ?? root) : (items[0] ?? root)).focus({ preventScroll: true })
    }
    root.addEventListener("keydown", keydown)
    onCleanup(() => {
      root.removeEventListener("keydown", keydown)
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    })
  })
}
