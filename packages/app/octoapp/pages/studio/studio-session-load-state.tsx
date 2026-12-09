import { Show } from "solid-js"
import type { StudioSessionLoadState as LoadState } from "./studio-session-data"

export function StudioSessionLoadState(props: { state: LoadState; hasContent: boolean; onRetry: () => void }) {
  const failed = () => props.state.phase === "error" || Boolean(props.state.errorKind)
  const loading = () => props.state.phase === "loading"
  const message = () => {
    if (props.state.errorKind === "not-found") return "该对话已删除或无法访问。"
    if (props.state.errorKind === "invalid-session") return "该对话无法在 Studio 中打开。"
    if (props.state.errorKind === "sync") return loading() ? "正在同步对话…" : "对话仍在更新，请稍后重新同步。"
    if (loading()) return "正在重新加载对话…"
    return props.hasContent ? "对话更新失败，已保留当前内容。" : "对话加载失败，请重试。"
  }

  return (
    <Show when={props.state.sessionID && (failed() || (loading() && props.state.visibleLoading && !props.hasContent))}>
      <div
        class="studio-session-load-state"
        classList={{
          "studio-session-load-state-error": failed(),
          "studio-session-load-state-inline": props.hasContent,
        }}
        role={failed() && !loading() ? "alert" : "status"}
      >
        <span>{failed() ? message() : "正在加载对话…"}</span>
        <Show when={failed() && (props.state.errorKind === "request" || props.state.errorKind === "sync")}>
          <button type="button" disabled={loading()} onClick={() => props.onRetry()}>
            {loading() ? "重试中…" : "重新加载"}
          </button>
        </Show>
      </div>
    </Show>
  )
}
