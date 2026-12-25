import { createEffect, onCleanup, type JSX } from "solid-js"
import { Portal } from "solid-js/web"
import { createStudioDialogFocus } from "./studio-dialog-focus"

export function StudioFullscreenImage(props: { src?: string; children?: JSX.Element; mount?: () => HTMLElement; onClose: () => void }) {
  let dialog!: HTMLDivElement
  createStudioDialogFocus(
    () => dialog,
    () => true,
  )
  createEffect(() => {
    const mount = props.mount?.() ?? document.body
    const overflow = mount.style.overflow
    mount.style.overflow = "hidden"
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      props.onClose()
    }
    document.addEventListener("keydown", keydown, true)
    onCleanup(() => {
      mount.style.overflow = overflow
      document.removeEventListener("keydown", keydown, true)
    })
  })

  return (
    <Portal mount={props.mount?.() ?? document.body}>
      <div
        ref={dialog!}
        tabindex={-1}
        class="studio-fullscreen-overlay"
        role="dialog"
        aria-label="图片预览"
        aria-modal="true"
        onClick={props.onClose}
      >
        <button
          type="button"
          class="studio-fullscreen-close"
          aria-label="关闭全屏"
          onClick={(event) => {
            event.stopPropagation()
            props.onClose()
          }}
        >
          <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
            <path d="M18 6L6 18M6 6l12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
          </svg>
        </button>
        {props.children ?? <img src={props.src} class="studio-fullscreen-image" alt="" />}
      </div>
    </Portal>
  )
}
