import { createSignal, For, Show, createEffect, onCleanup, type JSX } from "solid-js"
import type { FileComment, CommentPopoverTarget } from "./comment-popover"
import { formatCommentTime } from "./comment-popover"
export type AllCommentsFilter = "open" | "resolved" | "all"

/** 全部评论浮窗（M7.6 紧凑版）：未解决/已解决/全部；点条目定位元素并打开线程；
 *  元素已删除的条目在列表内展开（回复框/删除评论为阶段二补齐）。模块分组（section）待 bridge 上报后接入。 */
export function AllCommentsPanel(props: {
  comments: FileComment[]
  unread: () => Set<string>
  onClose: () => void
  onLocate: (c: FileComment) => void
  onOpenThread: (c: FileComment) => void
  onResolve: (c: FileComment, resolved: boolean) => void
}): JSX.Element {
  const [filter, setFilter] = createSignal<AllCommentsFilter>("open")
  const [expanded, setExpanded] = createSignal<string | null>(null)
  let panelRef: HTMLDivElement | undefined

  createEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as Node
      if (panelRef?.contains(target)) return
      props.onClose()
    }
    document.addEventListener("click", handler)
    onCleanup(() => document.removeEventListener("click", handler))
  })

  const list = () => {
    const all = [...props.comments].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    if (filter() === "open") return all.filter((c) => !c.resolved)
    if (filter() === "resolved") return all.filter((c) => c.resolved)
    return all
  }
  const counts = () => {
    const all = props.comments
    return { open: all.filter((c) => !c.resolved).length, done: all.filter((c) => c.resolved).length, all: all.length }
  }

  return (
    <div ref={panelRef} class="octo-allc-panel">
      <div class="octo-allc-head">
        <b>全部评论</b>
        <Show when={counts().open > 0}>
          <button
            type="button"
            class="octo-allc-resolve-all"
            title="把未解决的评论全部标记为已解决"
            onClick={() => props.comments.filter((c) => !c.resolved).forEach((c) => props.onResolve(c, true))}
          >
            全部解决
          </button>
        </Show>
        <button type="button" class="octo-allc-close" title="关闭" onClick={() => props.onClose()}>✕</button>
      </div>
      <div class="octo-allc-filter">
        <For each={[["open", "未解决"], ["resolved", "已解决"], ["all", "全部"]] as const}>
          {([id, label]) => (
            <button type="button" classList={{ on: filter() === id }} onClick={() => setFilter(id)}>
              {label} {id === "open" ? counts().open : id === "resolved" ? counts().done : counts().all}
            </button>
          )}
        </For>
      </div>
      <div class="octo-allc-list">
        <For each={list()} fallback={<div class="octo-allc-empty">还没有评论。选中元素后点工具条上的评论即可添加</div>}>
          {(c) => {
            const first = c.msgs?.[0]
            const replies = (c.msgs?.length ?? 1) - 1
            const gone = !!(c as FileComment & { elementGone?: boolean }).elementGone
            return (
              <div
                class="octo-allc-item"
                classList={{ cur: expanded() === c.id }}
                onClick={() => {
                  if (gone) {
                    setExpanded(expanded() === c.id ? null : c.id)
                    return
                  }
                  setExpanded(null)
                  props.onLocate(c)
                  props.onOpenThread(c)
                }}
              >
                <div class="octo-allc-item-t1">
                  <span class="octo-allc-ava" classList={{ octo: first?.who === "Octo" }}>{(first?.who || c.commenterName || "用户").charAt(0)}</span>
                  <b>{first?.who || c.commenterName || "用户"}</b>
                  <span class="octo-allc-item-el">{formatCommentTime(c.updatedAt || c.createdAt)} · {c.label || "元素"}</span>
                  <Show when={first?.at}>
                    <span class="octo-allc-at">@Octo</span>
                  </Show>
                  <Show when={!c.resolved}>
                    <button
                      type="button"
                      class="octo-allc-ck"
                      title={c.resolved ? "已解决，点击重新打开" : "标记为已解决"}
                      onClick={(e) => {
                        e.stopPropagation()
                        props.onResolve(c, !c.resolved)
                      }}
                    >{c.resolved ? "✓" : "✓"}</button>
                  </Show>
                  <Show when={c.resolved}>
                    <button type="button" class="octo-allc-ck dn" title="已解决，点击重新打开" onClick={(e) => { e.stopPropagation(); props.onResolve(c, false) }}>✓</button>
                  </Show>
                </div>
                <div class="octo-allc-item-tx">
                  {first?.at ? <span class="octo-allc-at">@Octo</span> : null} {(first?.text ?? c.note).slice(0, 120)}
                </div>
                <div class="octo-allc-item-rp">
                  {gone ? <span class="octo-allc-gone">元素已删除</span> : null}
                  {replies > 0 ? `${replies} 条回复` : "暂无回复"}
                  <Show when={props.unread().has(c.id)}>
                    <span style={{ color: "#2f6bff" }}> · 新回复</span>
                  </Show>
                  <Show when={gone}>
                    <span style={{ color: "#2f6bff" }}> · {expanded() === c.id ? "收起" : "展开查看"}</span>
                  </Show>
                </div>
                <Show when={gone && expanded() === c.id}>
                  <div class="octo-allc-item-expanded">
                    <For each={c.msgs ?? []}>
                      {(m) => (
                        <div class="octo-allc-item-expanded-msg">
                          <b>{m.who === "Octo" ? "✦ Octo" : m.who}</b>
                          <span class="octo-allc-item-el">{formatCommentTime(m.t)}</span>
                          <div>{m.text}</div>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
            )
          }}
        </For>
      </div>
    </div>
  )
}
