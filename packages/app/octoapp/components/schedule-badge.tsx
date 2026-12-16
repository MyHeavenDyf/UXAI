import { Show, createEffect, createSignal, onCleanup, type Component } from "solid-js"
import { useGlobalSDK } from "@/context/global-sdk"
import { useServer } from "@/context/server"
import type { ScheduleTask } from "@opencode-ai/sdk/v2/client"

// 侧栏「定时任务」导航项角标:显示当前目录启用中的任务数。
// 挂在 nav item 的 trailingIcon 上,随目录切换重取;schedule.* 生命周期事件
// 到达时增量刷新(run.* 事件不影响计数,忽略)。
const [count, setCount] = createSignal(0)

function refresh(globalSDK: ReturnType<typeof useGlobalSDK>, directory: string) {
  const client = globalSDK.createClient({ directory })
  void client.schedule
    .list()
    .then((result: { data?: { tasks?: ScheduleTask[] } }) => {
      setCount((result.data?.tasks ?? []).filter((task) => task.status === "enabled").length)
    })
    .catch(() => undefined)
}

export const ScheduleBadge: Component = () => {
  const globalSDK = useGlobalSDK()
  const server = useServer()
  createEffect(() => {
    const directory = server.projects.last()
    if (!directory) return
    refresh(globalSDK, directory)
    const off = globalSDK.event.on(directory, (event: { type?: string }) => {
      const type = typeof event.type === "string" ? event.type : ""
      if (type.startsWith("schedule.") && !type.startsWith("schedule.run.")) refresh(globalSDK, directory)
    })
    onCleanup(off)
  })
  return (
    <Show when={count() > 0}>
      <span
        class="flex items-center justify-center shrink-0"
        style={{
          "min-width": "16px",
          height: "16px",
          padding: "0 4px",
          "border-radius": "4px",
          background: "rgb(10, 89, 247)",
          color: "#ffffff",
          "font-size": "10px",
          "line-height": "16px",
          "font-weight": 500,
        }}
      >
        {count()}
      </span>
    </Show>
  )
}
