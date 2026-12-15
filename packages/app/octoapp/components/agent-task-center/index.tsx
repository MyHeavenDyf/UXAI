import { Show, createEffect, createMemo, createSignal, on, onMount } from "solid-js"
import { Popover } from "@opencode-ai/ui/popover"
import { useServer } from "@/context/server"
import { createAgentTaskClient } from "@/utils/agent-task-client"
import { TaskStore } from "@/context/task"
import { listAgentTasks, planIsActive, type AgentTaskPlan } from "@/context/agent-task"
import { FileTaskPanel } from "../task-list/task-panel"
import { AgentTaskPanel } from "./agent-task-panel"
import "../task-list/task-center.css"

type Tab = "agent" | "files"

/**
 * Unified titlebar task center: long-running Agent task plans and file
 * transfers share one entry with two tabs. Agent plans come from the Product
 * Task API; file transfers keep the existing TaskStore.
 */
export function TaskCenter(props: { directory: string }) {
  const server = useServer()
  const [shown, setShown] = createSignal(false)
  const [tab, setTab] = createSignal<Tab>("agent")
  const [plans, setPlans] = createSignal<AgentTaskPlan[]>([])

  const client = createMemo(() => {
    const current = server.current
    return current ? createAgentTaskClient({ ...current.http, directory: props.directory }) : undefined
  })
  const agentActive = createMemo(() => plans().filter(planIsActive).length)
  const fileActive = TaskStore.activeCount
  const badge = createMemo(() => agentActive() + fileActive())

  const refreshSummary = async () => {
    const target = client()
    if (!props.directory || !target) return
    try {
      const page = await listAgentTasks(target, { limit: 50 })
      setPlans(page.items)
    } catch {
      // The center is an auxiliary surface: a failed summary must not toast.
    }
  }

  onMount(() => void refreshSummary())
  createEffect(on(() => props.directory, () => void refreshSummary(), { defer: true }))
  createEffect(() => {
    if (shown()) void refreshSummary()
  })

  return (
    <Popover
      open={shown()}
      onOpenChange={setShown}
      triggerAs="button"
      triggerProps={{
        type: "button",
        class: "flex items-center justify-center rounded-[6px] transition-colors hover:bg-black/[0.06] active:bg-black/[0.10]",
        style: { width: "32px", height: "32px", cursor: "pointer" },
        "aria-label": "任务中心",
      }}
      trigger={
        <div class="relative flex items-center justify-center" style={{ width: "28px", height: "28px" }}>
          <Show when={badge() > 0}>
            <span class="task-center-spin" style={{ position: "absolute", inset: 0, "border-radius": "50%", border: "2px solid rgba(0,0,0,0.1)", "border-top-color": "#0A59F7", "box-sizing": "border-box" }} />
          </Show>
          <span style={{ display: "inline-block", width: badge() > 0 ? "16px" : "28px", height: badge() > 0 ? "16px" : "28px", "background-image": "url(/task/task-center.svg)", "background-size": "contain", "background-repeat": "no-repeat", "background-position": "center" }} />
          <Show when={badge() > 0}>
            <span
              data-agent-task-badge
              style={{
                position: "absolute",
                top: "-2px",
                right: "-2px",
                "min-width": "14px",
                height: "14px",
                padding: "0 3px",
                "border-radius": "7px",
                background: "#0a59f7",
                color: "#fff",
                "font-size": "10px",
                "line-height": "14px",
                "text-align": "center",
              }}
            >
              {badge()}
            </span>
          </Show>
        </div>
      }
      class="[&_[data-slot=popover-body]]:p-0 w-[400px] max-w-[calc(100vw-40px)] rounded-xl"
      gutter={4}
      placement="bottom-end"
    >
      <div
        class="flex flex-col"
        style={{
          background: "#fff",
          "border-radius": "12px",
          "box-shadow": "0 4px 16px rgba(0,0,0,0.12), 0 0 0 1px rgba(0,0,0,0.06)",
          height: "480px",
          cursor: "default",
        }}
      >
        <div class="flex items-center justify-between shrink-0" style={{ padding: "16px 16px 4px 16px" }}>
          <div style={{ display: "flex", gap: "4px" }}>
            <button
              type="button"
              onClick={() => setTab("agent")}
              style={{
                padding: "4px 10px",
                "border-radius": "6px",
                border: "none",
                cursor: "pointer",
                "font-size": "13px",
                "font-weight": tab() === "agent" ? 600 : 400,
                color: tab() === "agent" ? "#191919" : "#777",
                background: tab() === "agent" ? "rgba(10,89,247,0.08)" : "transparent",
              }}
            >
              Agent 任务{agentActive() > 0 ? ` (${agentActive()})` : ""}
            </button>
            <button
              type="button"
              onClick={() => setTab("files")}
              style={{
                padding: "4px 10px",
                "border-radius": "6px",
                border: "none",
                cursor: "pointer",
                "font-size": "13px",
                "font-weight": tab() === "files" ? 600 : 400,
                color: tab() === "files" ? "#191919" : "#777",
                background: tab() === "files" ? "rgba(10,89,247,0.08)" : "transparent",
              }}
            >
              文件传输{TaskStore.activeCount() > 0 ? ` (${TaskStore.activeCount()})` : ""}
            </button>
          </div>
          <button
            type="button"
            class="rounded-[6px] transition-colors hover:bg-black/[0.06]"
            style={{ width: "16px", height: "16px", cursor: "pointer", "background-image": "url(/task/task-panel-close.svg)", "background-size": "contain", "background-repeat": "no-repeat", "background-position": "center" }}
            onClick={() => setShown(false)}
          />
        </div>

        <div style={{ flex: 1, "min-height": 0 }}>
          <Show when={tab() === "agent" ? client() : undefined}>
            {(target) => <AgentTaskPanel client={target()} onPlans={setPlans} />}
          </Show>
          <Show when={tab() === "files"}>
            <FileTaskPanel />
          </Show>
        </div>
      </div>
    </Popover>
  )
}
