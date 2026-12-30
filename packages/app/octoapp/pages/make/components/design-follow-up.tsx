import { createUniqueId, For, Show } from "solid-js"

const button =
  "h-8 rounded-full px-4 whitespace-nowrap cursor-pointer transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--octo-brand)]"

export function DesignFollowUp(props: {
  tasks: string[]
  disabled?: boolean
  onContinue: () => void
  onDismiss: () => void
}) {
  const title = createUniqueId()
  return (
    <Show when={props.tasks.length > 0}>
      <section
        aria-labelledby={title}
        class="mx-3 mt-2 min-w-0 rounded-xl border border-[var(--octo-border-default)] bg-[var(--octo-surface-page)] px-4 py-3 text-sm leading-[22px] text-[var(--octo-text-primary)]"
      >
        <h3 id={title} class="font-medium">
          要继续处理以下需求吗？
        </h3>
        <ul class="mt-1 list-disc pl-5 select-text text-[var(--octo-text-secondary)] marker:text-[var(--octo-brand)]">
          <For each={props.tasks}>
            {(task) => <li class="whitespace-pre-wrap [overflow-wrap:anywhere]">{task}</li>}
          </For>
        </ul>
        <div class="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            class={`${button} bg-[var(--octo-brand)] text-[var(--octo-surface-page)] enabled:hover:bg-[var(--octo-brand-hover)]`}
            disabled={props.disabled}
            onClick={() => props.onContinue()}
          >
            继续修改
          </button>
          <button
            type="button"
            class={`${button} border border-[var(--octo-border-default)] enabled:hover:bg-[var(--octo-surface-hover)]`}
            disabled={props.disabled}
            onClick={() => props.onDismiss()}
          >
            暂不修改
          </button>
        </div>
      </section>
    </Show>
  )
}
