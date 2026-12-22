import { createEffect, createMemo, createSignal, on, onCleanup, Show } from "solid-js"
import type { SessionStatus } from "@opencode-ai/sdk/v2/client"
import { RECOVERY_STATUS_DELAY_MS } from "@opencode-ai/core/recovery"
import { useI18n } from "../context/i18n"
import { recoveryStatusMessage } from "./error-presentation"
import { Spinner } from "./spinner"

export function SessionRetry(props: { status: SessionStatus; show?: boolean }) {
  const i18n = useI18n()
  const retry = createMemo(() => {
    if (props.status.type !== "retry") return
    return props.status
  })
  const [visible, setVisible] = createSignal(false)
  const [seconds, setSeconds] = createSignal(0)

  createEffect(() => {
    const current = retry()
    const show = props.show ?? true
    setVisible(false)
    if (!current || !show) return
    const timer = setTimeout(() => setVisible(true), RECOVERY_STATUS_DELAY_MS)
    onCleanup(() => clearTimeout(timer))
  })

  createEffect(
    on(retry, (current) => {
      if (!current) return
      const update = () => {
        const next = retry()?.next
        if (!next) return
        setSeconds(Math.max(0, Math.round((next - Date.now()) / 1000)))
      }
      update()
      const timer = setInterval(update, 1000)
      onCleanup(() => clearInterval(timer))
    }),
  )

  const fullMessage = createMemo(() => {
    const current = retry()
    if (!current) return ""
    if (current.message.includes("exceeded your current quota") && current.message.includes("gemini")) {
      return i18n.t("ui.sessionTurn.retry.geminiHot")
    }
    return recoveryStatusMessage(current.message)
  })
  const info = createMemo(() => {
    const current = retry()
    if (!current) return ""
    const count = Math.max(0, seconds())
    if (count <= 0) return ""
    return `预计 ${count} 秒后可继续`
  })

  return (
    <Show when={visible() && retry() && (props.show ?? true)}>
      <div
        data-slot="session-turn-retry"
        class="mt-2 flex flex-wrap items-center gap-2 text-13-regular text-text-weak"
      >
        <Spinner class="size-4" />
        <span data-slot="session-turn-retry-message" class="min-w-0 break-words">
          {fullMessage()}
        </span>
        <Show when={info()}>
          <span data-slot="session-turn-retry-info" class="tabular-nums">
            {info()}
          </span>
        </Show>
      </div>
    </Show>
  )
}
