import { createMemo, type ParentProps, Show } from "solid-js"
import { useLanguage } from "@/context/language"
import { useSync } from "@/context/sync"

/**
 * 会话加载失败可见（M10-0-6 / AT-18）。
 *
 * `sync.session.error(sessionID)` 此前零消费方：消息页整页失败时 UI 停在 spinner 或
 * 渲染成「空会话」，用户无从判断。这里提供两个组件：
 * - `SessionLoadErrorPanel`：纯展示的错误态 + 重试按钮；
 * - `SessionLoadErrorGate`：读取 `sync.session.error(sessionID)`，失败且没有任何已加载
 *   消息时用错误态顶替 children —— 失败页不得显示为空会话。
 */

export function SessionLoadErrorPanel(props: { message?: string; retrying?: boolean; onRetry: () => void }) {
  const language = useLanguage()
  return (
    <div
      data-testid="session-load-error"
      class="size-full flex flex-col items-center justify-center gap-3 px-6 py-10"
    >
      <p role="alert" class="text-sm font-medium">
        {language.t("session.load.error.title")}
      </p>
      <p class="text-xs" style={{ color: "var(--octo-text-secondary)" }}>
        {language.t("session.load.error.description")}
      </p>
      <Show when={props.message}>
        <pre
          data-testid="session-load-error-detail"
          class="text-xs max-w-[640px] whitespace-pre-wrap break-words"
          style={{ color: "var(--octo-text-secondary)" }}
        >
          {props.message}
        </pre>
      </Show>
      <button
        type="button"
        data-testid="session-load-error-retry"
        disabled={props.retrying}
        onClick={() => props.onRetry()}
        class="px-3 py-1.5 rounded-md border text-xs cursor-pointer disabled:opacity-60"
      >
        {props.retrying ? language.t("session.load.error.retrying") : language.t("session.load.error.retry")}
      </button>
    </div>
  )
}

export function SessionLoadErrorGate(
  props: ParentProps<{ sessionID: string; onRetry?: () => void; preserveLoaded?: boolean }>,
) {
  const sync = useSync()
  const failed = createMemo(() => {
    const id = props.sessionID
    if (!id) return undefined
    const message = sync.session.error(id)
    if (!message) return undefined
    // preserveLoaded：children 是已渲染的会话内容（如「加载更早历史」失败）时保留内容；
    // 默认（children 为 spinner / 空态）错误态必须顶替，失败页不得显示为空会话。
    if (props.preserveLoaded) {
      const loaded = sync.data.message[id]
      if (loaded && loaded.length > 0) return undefined
    }
    return message
  })
  const retrying = createMemo(() => !!props.sessionID && sync.session.history.loading(props.sessionID))
  const retry = () => {
    if (props.onRetry) return props.onRetry()
    const id = props.sessionID
    if (!id) return
    void sync.session.sync(id, { force: true }).catch(() => {})
  }
  return (
    <Show when={failed()} fallback={props.children}>
      {(message) => <SessionLoadErrorPanel message={message()} retrying={retrying()} onRetry={retry} />}
    </Show>
  )
}
