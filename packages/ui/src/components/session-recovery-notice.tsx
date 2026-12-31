import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { Button } from "./button"
import { Spinner } from "./spinner"

export function SessionRecoveryNotice(props: {
  message: string
  actionLabel?: string
  onAction?: () => void | Promise<void>
  disabled?: boolean
  retryAt?: number
  class?: string
}) {
  const [busy, setBusy] = createSignal(false)
  const [now, setNow] = createSignal(Date.now())
  let timer: ReturnType<typeof setTimeout> | undefined
  let ticker: ReturnType<typeof setTimeout> | undefined

  onCleanup(() => {
    if (timer) clearTimeout(timer)
    if (ticker) clearTimeout(ticker)
  })

  createEffect(() => {
    const at = props.retryAt
    if (ticker) {
      clearTimeout(ticker)
      ticker = undefined
    }
    setNow(Date.now())
    if (!at || at <= Date.now() || !props.actionLabel || !props.onAction) return
    const tick = () => {
      const current = Date.now()
      setNow(current)
      if (current >= at) {
        ticker = undefined
        return
      }
      ticker = setTimeout(tick, Math.min(1_000, Math.max(100, at - current)))
    }
    tick()
    onCleanup(() => {
      if (ticker) {
        clearTimeout(ticker)
        ticker = undefined
      }
    })
  })

  const waiting = () => typeof props.retryAt === "number" && props.retryAt > now()
  const remaining = () => {
    if (!waiting()) return 0
    return Math.max(1, Math.ceil((props.retryAt! - now()) / 1000))
  }
  const displayMessage = () =>
    waiting() ? props.message.replace(/请稍后(?:继续|重试)。$/, "") : props.message

  const handle = () => {
    if (busy() || props.disabled || waiting() || !props.onAction) return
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
        {displayMessage()}
      </span>
      <Show when={waiting() && props.actionLabel && props.onAction}>
        <span data-slot="session-recovery-retry-info" class="tabular-nums">
          {remaining()} 秒后可继续
        </span>
      </Show>
      <Show when={props.actionLabel && props.onAction}>
        <span data-slot="session-turn-continue" class="inline-flex">
          <Button
            size="small"
            variant="secondary"
            disabled={busy() || props.disabled || waiting()}
            onClick={handle}
          >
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
