import { For, createMemo } from "solid-js"
import { TaskStore } from "@/context/task"
import { TaskItemRow } from "./task-item"
import "./task-center.css"

/**
 * File-transfer task list body (no Popover). Shared by the legacy `TaskList`
 * entry and the unified `TaskCenter` tabs.
 */
export function FileTaskPanel(props: { onClose?: () => void }) {
  const allItems = createMemo(() => {
    const active = TaskStore.activeItems()
    const paused = TaskStore.pausedItems()
    const errors = TaskStore.errorItems()
    const completed = TaskStore.completedItems()
    const cancelled = TaskStore.cancelledItems()
    return [...active, ...paused, ...errors, ...completed, ...cancelled]
  })

  return (
    <div class="flex flex-col" style={{ height: "100%", "min-height": 0 }}>
      <div class="task-center-scroll flex-1 pb-4 overflow-y-auto space-y-1" style={{ "padding-left": "calc(var(--spacing) * 4)", "padding-right": "calc(var(--spacing) * 2.5)", "scrollbar-gutter": "stable" }}>
        <For each={allItems()}>
          {(item) => <TaskItemRow item={item} onPause={TaskStore.togglePause} onCancel={TaskStore.cancel} onRemove={TaskStore.remove} />}
        </For>
      </div>
    </div>
  )
}
