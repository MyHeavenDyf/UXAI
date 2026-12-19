import { createSignal, createMemo, createEffect, Show } from "solid-js"
import { Popover } from "@opencode-ai/ui/popover"
import { TaskStore } from "@/context/task"
import { useLanguage } from "@/context/language"
import { FileTaskPanel } from "./task-panel"

/**
 * Titlebar entry for file transfers. Long-running Agent task progress lives
 * above the composer (`SessionTaskPlanDock`), not next to the avatar.
 */
export function TaskList() {
  const language = useLanguage()
  const [shown, setShown] = createSignal(false)
  const activeCount = TaskStore.activeCount
  const total = createMemo(
    () =>
      TaskStore.activeItems().length +
      TaskStore.pausedItems().length +
      TaskStore.errorItems().length +
      TaskStore.completedItems().length +
      TaskStore.cancelledItems().length,
  )

  // 列表清空后(自动删除耗尽最后一项)重置打开态:Show 卸载不触发 Kobalte onOpenChange
  createEffect(() => {
    if (total() === 0) setShown(false)
  })

  return (
    <Show when={total() > 0}>
      <Popover
        open={shown()}
        onOpenChange={setShown}
        triggerAs="button"
        triggerProps={{
          type: "button",
          "aria-label": language.t("task.file.title"),
          class: "flex items-center justify-center rounded-[6px] transition-colors hover:bg-black/[0.06] active:bg-black/[0.10]",
          style: { width: "32px", height: "32px", cursor: "pointer" },
        }}
        trigger={
          <div class="relative flex items-center justify-center" style={{ width: "28px", height: "28px" }}>
            <Show when={activeCount() > 0}>
              <span class="task-center-spin" style={{ position: "absolute", inset: 0, "border-radius": "50%", border: "2px solid rgba(0,0,0,0.1)", "border-top-color": "#0A59F7", "box-sizing": "border-box" }} />
            </Show>
            <span style={{ display: "inline-block", width: activeCount() > 0 ? "16px" : "28px", height: activeCount() > 0 ? "16px" : "28px", "background-image": "url(/task/task-center.svg)", "background-size": "contain", "background-repeat": "no-repeat", "background-position": "center" }} />
          </div>
        }
        class="[&_[data-slot=popover-body]]:p-0 w-[360px] max-w-[calc(100vw-40px)] rounded-xl"
        gutter={4}
        placement="bottom-end"
      >
        <div
          class="flex flex-col"
          style={{
            background: "#fff",
            "border-radius": "12px",
            "box-shadow": "0 4px 16px rgba(0,0,0,0.12), 0 0 0 1px rgba(0,0,0,0.06)",
            height: "446px",
            cursor: "default",
          }}
        >
          <div class="flex items-center justify-between shrink-0" style={{ padding: "16px 16px 4px 16px" }}>
            <span class="text-[14px] font-semibold" style={{ color: "#191919", "line-height": "22px", padding: "8px" }}>
              {language.t("task.file.title")}
            </span>
            <button
              type="button"
              aria-label={language.t("task.file.close")}
              class="rounded-[6px] transition-colors hover:bg-black/[0.06]"
              style={{ width: "16px", height: "16px", cursor: "pointer", "background-image": "url(/task/task-panel-close.svg)", "background-size": "contain", "background-repeat": "no-repeat", "background-position": "center" }}
              onClick={() => setShown(false)}
            />
          </div>
          <FileTaskPanel />
        </div>
      </Popover>
    </Show>
  )
}
