import { For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js"

export type InsightSlashCommand = {
  trigger: string
  title: string
  description?: string
  hint?: string
  /** 执行后立即消费触发文本（不留在输入框里继续补参数） */
  execute?: boolean
  /** 选中后替换触发文本的正文；缺省为 `/trigger `。 */
  insert?: string
  /** 命令来源标签；原生未提供可映射来源时显示「来源未知」，不猜测插件归属。 */
  sourceLabel?: string
}

export function filterInsightSlashCommands(commands: InsightSlashCommand[], query: string) {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return commands
  return commands.filter((command) => {
    return (
      command.trigger.toLowerCase().includes(normalized) ||
      command.title.toLowerCase().includes(normalized) ||
      (command.description?.toLowerCase().includes(normalized) ?? false)
    )
  })
}

type Props = {
  commands: InsightSlashCommand[]
  query: string
  title: string
  hint: string
  onSelect: (command: InsightSlashCommand) => void
  onClose: () => void
}

/** Insight 输入框的 `/` 命令面板，行为对齐 DSH：↑↓ 选择，Enter/Tab 确认，Esc 关闭。 */
export function InsightSlashPopover(props: Props) {
  const [active, setActive] = createSignal(0)
  let listRef: HTMLDivElement | undefined

  createEffect(() => {
    props.query
    props.commands.length
    setActive(0)
  })

  createEffect(() => {
    const index = active()
    listRef?.querySelector(`[data-slash-row="${index}"]`)?.scrollIntoView({ block: "nearest" })
  })

  onMount(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return

      const commands = props.commands
      switch (event.key) {
        case "ArrowDown":
          if (commands.length === 0) return
          event.preventDefault()
          event.stopPropagation()
          setActive((index) => (index + 1) % commands.length)
          return
        case "ArrowUp":
          if (commands.length === 0) return
          event.preventDefault()
          event.stopPropagation()
          setActive((index) => (index - 1 + commands.length) % commands.length)
          return
        case "Enter":
        case "Tab": {
          event.preventDefault()
          event.stopPropagation()
          const command = commands[Math.min(active(), commands.length - 1)]
          if (command) props.onSelect(command)
          return
        }
        case "Escape":
          event.preventDefault()
          event.stopPropagation()
          props.onClose()
          return
      }
    }

    // capture：↑↓ / Enter 必须抢在 ProseMirror keymap 之前，否则会移动光标或发送消息。
    document.addEventListener("keydown", handler, true)
    onCleanup(() => document.removeEventListener("keydown", handler, true))
  })

  return (
    <div class="ins-slash-container">
      <div class="ins-slash-head">
        <span class="ins-slash-heading">{props.title}</span>
        <span class="ins-slash-head-hint">{props.hint}</span>
      </div>
      <div ref={listRef} class="ins-slash-list">
        <For each={props.commands}>
          {(command, index) => (
            <button
              type="button"
              data-slash-row={index()}
              class="ins-slash-item"
              classList={{ "ins-slash-item--active": index() === active() }}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActive(index())}
              onClick={() => props.onSelect(command)}
            >
              <span class="ins-slash-trigger">/{command.trigger}</span>
              <span class="ins-slash-text">
                <span class="ins-slash-title">{command.title}</span>
                <Show when={command.description}>
                  <span class="ins-slash-desc">{command.description}</span>
                </Show>
              </span>
              <Show when={command.hint}>
                <span class="ins-slash-hint">{command.hint}</span>
              </Show>
              <Show when={command.sourceLabel}>
                <span class="ins-slash-source" data-slash-source>
                  {command.sourceLabel}
                </span>
              </Show>
            </button>
          )}
        </For>
      </div>
    </div>
  )
}
