import { Show } from "solid-js"
import { useSync } from "@/context/sync"

export function MessageHistoryStatus(props: { sessionID: string }) {
  const sync = useSync()
  return (
    <MessageHistoryControls
      error={props.sessionID ? sync.session.history.error(props.sessionID) : undefined}
      more={!!props.sessionID && sync.session.history.more(props.sessionID)}
      loading={!!props.sessionID && sync.session.history.loading(props.sessionID)}
      onRetry={() => sync.session.history.retry(props.sessionID)}
      onLoadMore={() => sync.session.history.loadMore(props.sessionID)}
    />
  )
}

export function MessageHistoryControls(props: {
  error?: string
  more: boolean
  loading: boolean
  onRetry: () => Promise<void>
  onLoadMore: () => Promise<void>
}) {
  return (
    <Show when={props.error || props.more}>
      <div class="flex flex-col items-center gap-2 py-3" aria-live="polite">
        <Show when={props.error}>
          <span role="alert" class="text-sm" style={{ color: "var(--octo-text-secondary)" }}>消息加载失败，已加载的内容仍然保留。</span>
        </Show>
        <button
          type="button"
          class="text-sm px-3 py-1 rounded hover:bg-black/5"
          disabled={props.loading}
          onClick={() => {
            const task = props.error ? props.onRetry() : props.onLoadMore()
            void task.catch(() => {})
          }}
        >
          {props.loading ? "正在加载…" : props.error ? "重试加载消息" : "加载更早的消息"}
        </button>
      </div>
    </Show>
  )
}
