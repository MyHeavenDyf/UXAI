import { createSignal, onCleanup, Show } from "solid-js"
import { Button } from "./button"
import { Spinner } from "./spinner"

export function SessionRecoveryNotice(props: {
  message: string
  actionLabel?: string
  onAction?: () => void | Promise<void>
  disabled?: boolean
  class?: string
}) {
  const [busy, setBusy] = createSignal(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    if (timer) clearTimeout(timer)
  })

  const handle = () => {
    if (busy() || props.disabled || !props.onAction) return
    setBusy(true)
    const result = props.onAction()
    if (result && typeof (result as Promise<void>).then === "function") {
      void Promise.resolve(result)
        .catch(() => {})
        .finally(() => setBusy(false))
      return
    }
    timer = setTimeout(() => setBusy(false), 600)
  }

  return (
    <div
      data-slot="session-recovery-notice"
      aria-live="polite"
      class={`flex flex-wrap items-center gap-2 text-13-regular text-text-weak ${props.class ?? ""}`}
    >
      <span data-slot="session-turn-partial" class="min-w-0 break-words">
        {props.message}
      </span>
      <Show when={props.actionLabel && props.onAction}>
        <span data-slot="session-turn-continue" class="inline-flex">
          <Button size="small" variant="secondary" disabled={busy() || props.disabled} onClick={handle}>
            <Show when={busy()}>
              <Spinner class="size-3" />
            </Show>
            {props.actionLabel}
          </Button>
        </span>
      </Show>
    </div>
  )
}
