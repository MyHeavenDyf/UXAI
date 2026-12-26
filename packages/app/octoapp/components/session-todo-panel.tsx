import { For, Show, Switch, Match, createEffect, createMemo, createSignal, on } from "solid-js"
import type { JSX } from "solid-js"
import type { Todo } from "@opencode-ai/sdk/v2"
import { Icon } from "@opencode-ai/ui/icon"
import { useLanguage } from "@/context/language"
import { useGlobalSync } from "@/context/global-sync"
import { useSync } from "@/context/sync"
import "./session-todo-panel.css"

export function summarizeTodos(todos: readonly Todo[]) {
  const inProgress = todos.filter((todo) => todo.status === "in_progress").length
  const pending = todos.filter((todo) => todo.status === "pending").length
  const completed = todos.filter((todo) => todo.status === "completed").length
  return { inProgress, pending, completed, total: todos.length }
}

function TodoStatusGlyph(props: { status: string }) {
  return (
    <Switch fallback={<span class="octo-todo-bullet" />}>
      <Match when={props.status === "in_progress"}>
        <span class="octo-todo-spinner" />
      </Match>
      <Match when={props.status === "completed"}>
        <Icon name="check" size="small" />
      </Match>
      <Match when={props.status === "cancelled"}>
        <span class="octo-todo-cancelled" />
      </Match>
    </Switch>
  )
}

/**
 * DSH-style session todo panel. Unlike the legacy composer dock, it does not
 * depend on the session being live: the last task list stays visible after the
 * turn ends, until the agent clears it.
 */
export function SessionTodoPanelView(props: {
  todos: readonly Todo[]
  collapsed: boolean
  onToggle: () => void
  t: (key: string, params?: Record<string, string | number>) => string
  listID: string
}): JSX.Element {
  const summary = createMemo(() => summarizeTodos(props.todos))
  return (
    <section class="octo-todo-panel" data-session-todo-panel aria-label={props.t("session.todo.title")}>
      <button
        type="button"
        class="octo-todo-header"
        data-session-todo-toggle
        aria-expanded={!props.collapsed}
        aria-controls={props.listID}
        onClick={props.onToggle}
      >
        <span class="octo-todo-glyph" aria-hidden="true">
          <Icon name="checklist" size="small" />
        </span>
        <span class="octo-todo-title">{props.t("session.todo.title")}</span>
        <span class="octo-todo-count" data-session-todo-in-progress>
          {props.t("session.todo.inProgress", { count: summary().inProgress })}
        </span>
        <span class="octo-todo-separator" aria-hidden="true">
          ·
        </span>
        <span class="octo-todo-count" data-session-todo-pending>
          {props.t("session.todo.pending", { count: summary().pending })}
        </span>
        <Show when={summary().completed > 0}>
          <span class="octo-todo-separator" aria-hidden="true">
            ·
          </span>
          <span class="octo-todo-count" data-session-todo-completed>
            {props.t("session.todo.completed", { count: summary().completed })}
          </span>
        </Show>
        <span class="octo-todo-chevron" classList={{ "octo-todo-chevron-collapsed": props.collapsed }} aria-hidden="true">
          <Icon name="chevron-down" size="small" />
        </span>
      </button>
      <Show when={!props.collapsed}>
        <ul class="octo-todo-list" id={props.listID} data-session-todo-list>
          <For each={props.todos}>
            {(todo) => (
              <li class="octo-todo-row" data-session-todo-item data-session-todo-status={todo.status}>
                <span class="octo-todo-status" aria-hidden="true">
                  <TodoStatusGlyph status={todo.status} />
                </span>
                <span
                  class="octo-todo-content"
                  classList={{ "octo-todo-content-done": todo.status === "completed" || todo.status === "cancelled" }}
                >
                  {todo.content}
                </span>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </section>
  )
}

export function SessionTodoPanel(props: { sessionID: string }): JSX.Element {
  const sync = useSync()
  const globalSync = useGlobalSync()
  const language = useLanguage()
  const [collapsed, setCollapsed] = createSignal(false)
  const todos = createMemo(() => globalSync.data.session_todo[props.sessionID] ?? [])
  const status = createMemo(() => sync.data.session_status[props.sessionID]?.type ?? "idle")
  const listID = createMemo(() => `session-todo-${props.sessionID}`)

  createEffect(
    on(
      () => [props.sessionID, status()] as const,
      ([id, state]) => {
        if (!id) return
        const cached = globalSync.data.session_todo[id] !== undefined
        void sync.session.todo(id, state !== "idle" && cached ? { force: true } : undefined)
      },
    ),
  )

  createEffect(
    on(
      () => props.sessionID,
      () => setCollapsed(false),
    ),
  )

  return (
    <Show when={todos().length > 0}>
      <SessionTodoPanelView
        todos={todos()}
        collapsed={collapsed()}
        onToggle={() => setCollapsed((value) => !value)}
        t={language.t}
        listID={listID()}
      />
    </Show>
  )
}
