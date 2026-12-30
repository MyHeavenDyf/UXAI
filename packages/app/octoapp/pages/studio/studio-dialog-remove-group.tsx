import { createEffect, onCleanup, onMount, type JSX } from "solid-js"
import "../make/make-model-risk-dialog.css"

export function StudioDialogRemoveGroup(props: {
  onCancel: () => void
  onConfirm: () => void
  mode: "conversation" | "board"
  busy?: boolean
}): JSX.Element {
  let dialogRef!: HTMLElement
  let confirmRef!: HTMLButtonElement
  onMount(() => confirmRef.focus())
  createEffect(() => {
    if (!props.busy) {
      if (document.activeElement === dialogRef)
        queueMicrotask(() => {
          if (dialogRef.isConnected && !props.busy && document.activeElement === dialogRef) confirmRef.focus()
        })
      return
    }
    const keepFocus = (event: FocusEvent) => {
      if (!dialogRef.contains(event.target as Node | null)) dialogRef.focus()
    }
    document.addEventListener("focusin", keepFocus)
    onCleanup(() => document.removeEventListener("focusin", keepFocus))
    dialogRef.focus()
  })

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (event.key !== "Tab") return
    if (props.busy) {
      event.preventDefault()
      dialogRef.focus()
      return
    }
    const buttons = Array.from(dialogRef.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"))
    const first = buttons[0]
    const last = buttons.at(-1)
    if (!first || !last) return
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
      return
    }
    if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return (
    <div class="make-model-risk-overlay">
      <section
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
        aria-busy={props.busy ? "true" : undefined}
        aria-modal="true"
        aria-labelledby="studio-remove-group-risk-title"
        class="make-model-risk-dialog"
        onKeyDown={handleKeyDown}
      >
        <header class="make-model-risk-header">
          <div class="make-model-risk-heading">
            <img src="/make_risk_info.svg" class="make-model-risk-icon" alt="" />
            <h2 id="studio-remove-group-risk-title" class="make-model-risk-title">
              确定移除该分组吗
            </h2>
          </div>
          <button
            type="button"
            class="make-model-risk-close"
            aria-label="关闭"
            onClick={props.onCancel}
            disabled={props.busy}
          >
            <span aria-hidden="true">×</span>
          </button>
        </header>
        <div class="make-model-risk-content">
          移除后，分组将从列表中消失，分组内的{props.mode === "board" ? "画布" : "对话"}
          不会删除，已生成的产物仍将保留在我的资产中。此操作不可撤销。
        </div>
        <footer class="make-model-risk-actions">
          <button
            type="button"
            class="make-model-risk-button make-model-risk-button-cancel"
            onClick={props.onCancel}
            disabled={props.busy}
          >
            取消
          </button>
          <button
            ref={confirmRef}
            type="button"
            class="make-model-risk-button make-model-risk-button-confirm"
            onClick={props.onConfirm}
            disabled={props.busy}
          >
            {props.busy ? "移除中…" : "移除"}
          </button>
        </footer>
      </section>
    </div>
  )
}
