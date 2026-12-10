import { type Component, For, Show, createEffect, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Dialog } from "@opencode-ai/ui/dialog"
import { useGlobalSDK } from "@/context/global-sdk"
import { useProjectDir } from "@/hooks/use-project-dir"
import type { ScheduleTask } from "@opencode-ai/sdk/v2/client"
import { ScheduleCreateDialog } from "@/components/schedule-create-dialog"
import { showToast } from "@opencode-ai/ui/toast"

// 定时任务管理页:列表当前工作区的任务,支持新建/删除,
// schedule.* 事件实时刷新(任务生命周期 + 每次执行推进 next_run_at/last_run_at)。
const DAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"]

function describeSchedule(schedule: ScheduleTask["schedule"]): string {
  switch (schedule.kind) {
    case "daily":
      return `每天 ${schedule.time}`
    case "weekly":
      return `每周${schedule.days.map((day) => DAY_LABELS[Number(day) - 1] ?? "").join("、")} ${schedule.time}`
    case "monthly":
      return `每月 ${Number(schedule.day)} 号 ${schedule.time}`
    case "once":
      return `单次 ${new Date(Number(schedule.run_at)).toLocaleString()}`
    case "interval":
      return `每 ${Number(schedule.seconds)} 秒`
    case "cron":
      return `cron "${schedule.expr}"`
  }
}

const formatTime = (ms: number | string) => new Date(Number(ms)).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })

export const ScheduleContent: Component = () => {
  const dialog = useDialog()
  const globalSDK = useGlobalSDK()
  const projectDir = useProjectDir()
  const [state, setState] = createStore<{ tasks: ScheduleTask[]; loaded: boolean }>({ tasks: [], loaded: false })

  const refresh = (directory: string) => {
    const client = globalSDK.createClient({ directory })
    void client.schedule
      .list()
      .then((result: { data?: { tasks?: ScheduleTask[] } }) => {
        setState({ tasks: result.data?.tasks ?? [], loaded: true })
      })
      .catch(() => setState("loaded", true))
  }

  createEffect(() => {
    const directory = projectDir()
    if (!directory) return
    refresh(directory)
    const off = globalSDK.event.on(directory, (event: { type?: string }) => {
      if (typeof event.type === "string" && event.type.startsWith("schedule.")) refresh(directory)
    })
    onCleanup(off)
  })

  const openCreate = () => {
    const directory = projectDir()
    if (!directory) return
    dialog.show(() => <ScheduleCreateDialog directory={directory} onCreated={() => refresh(directory)} />)
  }

  const remove = (task: ScheduleTask) => {
    const directory = projectDir()
    if (!directory) return
    dialog.show(() => (
      <ConfirmRemoveDialog
        task={task}
        onConfirm={async () => {
          const client = globalSDK.createClient({ directory })
          const result = await client.schedule.remove({ id: task.id }).catch(() => undefined)
          const err = (result as { error?: { message?: string } } | undefined)?.error
          if (err) {
            showToast({ title: "删除失败", description: err.message })
            return
          }
          showToast({ title: `已删除「${task.name ?? task.prompt.slice(0, 20)}」` })
          refresh(directory)
          dialog.close()
        }}
      />
    ))
  }

  return (
    <div class="h-full overflow-y-auto" style={{ background: "#fff" }}>
      <div class="max-w-[720px] mx-auto px-6 py-6 flex flex-col gap-4">
        <div class="flex items-center justify-between">
          <div class="flex flex-col gap-1">
            <h1 class="text-lg font-semibold" style={{ color: "var(--octo-text-primary)" }}>
              定时任务
            </h1>
            <p class="text-xs" style={{ color: "var(--octo-text-secondary)" }}>
              管理当前工作区的定时任务,到点自动在无值守会话中执行
            </p>
          </div>
          <button
            type="button"
            class="px-3 py-1.5 text-xs font-medium rounded-lg transition-colors"
            style={{ background: "#0A59F7", color: "#fff" }}
            onClick={openCreate}
          >
            新建任务
          </button>
        </div>

        <Show when={!state.loaded}>
          <div class="flex flex-col gap-3">
            <div class="h-[84px] rounded-lg animate-pulse" style={{ background: "rgba(0,0,0,0.06)" }} />
            <div class="h-[84px] rounded-lg animate-pulse" style={{ background: "rgba(0,0,0,0.06)" }} />
          </div>
        </Show>

        <Show when={state.loaded && state.tasks.length === 0}>
          <div class="flex flex-col items-center gap-2 py-16">
            <span class="text-sm" style={{ color: "var(--octo-text-primary)" }}>
              暂无定时任务
            </span>
            <span class="text-xs" style={{ color: "var(--octo-text-secondary)" }}>
              点击右上角「新建任务」,或在对话中直接让 AI 帮你创建
            </span>
          </div>
        </Show>

        <div class="flex flex-col gap-3">
          <For each={state.tasks}>
            {(task) => (
              <div class="flex flex-col gap-2.5 px-4 py-3.5 rounded-lg" style={{ background: "rgba(0,0,0,0.02)" }}>
                <div class="flex items-center gap-2">
                  <span class="text-sm font-medium truncate flex-1 min-w-0" style={{ color: "var(--octo-text-primary)" }}>
                    {task.name ?? task.prompt.slice(0, 40)}
                  </span>
                  <span
                    class="shrink-0 px-2 py-0.5 text-xs rounded-md"
                    style={{
                      background: task.status === "enabled" ? "rgba(10, 89, 247, 0.08)" : "rgba(0,0,0,0.06)",
                      color: task.status === "enabled" ? "#0A59F7" : "rgba(0,0,0,0.5)",
                    }}
                  >
                    {task.status === "enabled" ? "启用中" : "已暂停"}
                  </span>
                  <button
                    type="button"
                    class="shrink-0 px-2 py-1 text-xs rounded-md transition-colors"
                    style={{ color: "rgba(0,0,0,0.45)" }}
                    onMouseEnter={(e) => (e.currentTarget.style.color = "#DC2626")}
                    onMouseLeave={(e) => (e.currentTarget.style.color = "rgba(0,0,0,0.45)")}
                    onClick={() => remove(task)}
                  >
                    删除
                  </button>
                </div>
                <div class="text-xs flex flex-col gap-1" style={{ color: "var(--octo-text-secondary)" }}>
                  <span>{describeSchedule(task.schedule)}</span>
                  <span>
                    {task.status === "enabled"
                      ? `下次执行:${formatTime(task.next_run_at)}${task.last_run_at ? ` · 上次执行:${formatTime(task.last_run_at)}` : ""}`
                      : task.schedule_kind === "once"
                        ? "已完成"
                        : "已暂停"}
                  </span>
                  <span class="truncate" title={task.prompt}>
                    {task.prompt}
                  </span>
                </div>
              </div>
            )}
          </For>
        </div>
      </div>
    </div>
  )
}

const ConfirmRemoveDialog: Component<{ task: ScheduleTask; onConfirm: () => void }> = (props) => {
  const dialog = useDialog()
  return (
    <Dialog title="删除定时任务">
      <div class="w-[360px] max-w-full flex flex-col gap-4">
        <p class="text-xs leading-5" style={{ color: "var(--octo-text-secondary)" }}>
          确定删除「{props.task.name ?? props.task.prompt.slice(0, 30)}」?删除后停止调度,
          已产生的执行记录与会话将保留。
        </p>
        <div class="flex justify-end gap-2">
          <button type="button" class="px-3 py-1.5 text-xs rounded-lg" style={{ background: "rgba(0,0,0,0.04)" }} onClick={() => dialog.close()}>
            取消
          </button>
          <button
            type="button"
            class="px-3 py-1.5 text-xs font-medium rounded-lg"
            style={{ background: "#DC2626", color: "#fff" }}
            onClick={() => props.onConfirm()}
          >
            删除
          </button>
        </div>
      </div>
    </Dialog>
  )
}
