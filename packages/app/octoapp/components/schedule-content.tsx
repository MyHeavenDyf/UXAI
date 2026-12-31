import { type Component, For, Show, createEffect, createMemo, createResource, createSignal, onCleanup } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { createStore } from "solid-js/store"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Dialog } from "@opencode-ai/ui/dialog"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import { DropdownMenu } from "@opencode-ai/ui/dropdown-menu"
import { Icon } from "@opencode-ai/ui/icon"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLayout } from "@/context/layout"
import { useProjectDir } from "@/hooks/use-project-dir"
import { useLanguage } from "@/context/language"
import { INSIGHT_AGENT, MAKE_AGENT } from "@/constants/agent"
import type { ScheduleTask } from "@opencode-ai/sdk/v2/client"
import { ScheduleCreateDialog, SCHEDULE_CREATED_TOAST_REGION } from "@/components/schedule-create-dialog"
import { ScheduleHistory } from "@/components/schedule-history"
import { showToast, Toast } from "@opencode-ai/ui/toast"
import "./schedule-remove-dialog.css"
import "./schedule-task-menu.css"

// 定时任务管理页:列表当前工作区的任务,支持新建/删除,
// schedule.* 事件实时刷新(任务生命周期 + 每次执行推进 next_run_at/last_run_at)。
const DAY_KEYS = [
  "schedule.day.1",
  "schedule.day.2",
  "schedule.day.3",
  "schedule.day.4",
  "schedule.day.5",
  "schedule.day.6",
  "schedule.day.7",
] as const

export const ScheduleContent: Component = () => {
  const language = useLanguage()
  const dialog = useDialog()
  const globalSDK = useGlobalSDK()
  const layout = useLayout()
  const projectDir = useProjectDir()
  const [state, setState] = createStore<{ tasks: ScheduleTask[]; loaded: boolean }>({ tasks: [], loaded: false })
  const [listError, setListError] = createSignal<string | undefined>()
  const [now, setNow] = createSignal(Date.now())
  const timer = setInterval(() => setNow(Date.now()), 1000)
  onCleanup(() => clearInterval(timer))

  // /schedule 的侧栏由 sidebarSource 分发(octo.tsx SidebarDispatchLayout):make=Design,
  // 其余=Insight。创建入口继承当前 surface 的 agent,执行会话才会出现在本 surface 的
  // 会话列表(docs/schedule-tasks.md:agent 决定执行会话显示在哪个 surface)。
  // 列表与执行历史同样按 surface agent 分开显示:从 Design 进来只看 octo_make 的
  // 任务/记录,Insight 进来只看 octo_insight(含未指定 agent 的任务——服务端默认
  // 落 Insight)。顶栏 tab 由 titlebar 按 sidebarSource 保持选中。
  const surface = createMemo(() =>
    layout.sidebarSource.get() === "make"
      ? { agent: MAKE_AGENT, conversationRoute: "/make" }
      : { agent: INSIGHT_AGENT, conversationRoute: "/insight" },
  )
  const belongsToSurface = (agent: string | null | undefined) =>
    (agent ?? INSIGHT_AGENT) === surface().agent

  const navigate = useNavigate()
  const [historyTab, setHistoryTab] = createSignal(false)
  const [version, bump] = createSignal(0)
  const [history] = createResource(
    () => !!projectDir() && { directory: projectDir()!, version: version(), agent: surface().agent },
    async (key) => {
      if (!key) return []
      return (await globalSDK.createClient({ directory: key.directory, throwOnError: true }).schedule.history()).data?.filter(
        (run) => belongsToSurface(run.agent),
      ) ?? []
    },
  )
  const describeSchedule = (schedule: ScheduleTask["schedule"]) => {
    switch (schedule.kind) {
      case "daily":
        return language.t("schedule.describe.daily", { time: schedule.time.replace(/^0/, "") })
      case "weekly":
        return language.t("schedule.describe.weekly", {
          days: schedule.days
            .map((day) => {
              const key = DAY_KEYS[Number(day) - 1]
              return key ? language.t(key) : ""
            })
            .join(language.t("schedule.daySeparator")),
          time: schedule.time,
        })
      case "monthly":
        return language.t("schedule.describe.monthly", { day: Number(schedule.day), time: schedule.time })
      case "once":
        return language.t("schedule.describe.once", {
          time: new Date(Number(schedule.run_at)).toLocaleString(language.intl()),
        })
      case "interval":
        return language.t("schedule.describe.interval", { seconds: Number(schedule.seconds) })
      case "cron":
        return language.t("schedule.describe.cron", { expr: schedule.expr })
    }
  }
  // 执行中的任务:run 行 claim 时即为 running,据此把「立即运行」置灰(否则二次
  // 点击会命中服务端"任务正在执行中"守卫报错);run.finished 事件驱动刷新自动解锁
  const runningTaskIds = createMemo(
    () => new Set((history.latest ?? []).filter((run) => run.status === "running").map((run) => run.task_id)),
  )
  const templates = createMemo(() => [
    {
      name: language.t("schedule.template.industryNews.name"),
      prompt: language.t("schedule.template.industryNews.prompt"),
    },
    {
      name: language.t("schedule.template.competitor.name"),
      prompt: language.t("schedule.template.competitor.prompt"),
    },
  ])
  const failure = (error: unknown) =>
    showToast({
      title: language.t("schedule.toast.failed"),
      description: error instanceof Error ? error.message : String(error),
    })
  const toggle = async (item: { name: string; prompt: string }, task?: ScheduleTask) => {
    const directory = projectDir()
    if (!directory) return
    const client = globalSDK.createClient({ directory, throwOnError: true })
    if (task) await client.schedule.setEnabled({ id: task.id, enabled: task.status !== "enabled" })
    else
      await client.schedule.create({
        scheduleCreatePayload: { ...item, schedule_kind: "daily", time: "09:20", agent: surface().agent },
      })
    refresh(directory)
  }
  const refresh = (directory: string) => {
    const client = globalSDK.createClient({ directory })
    void client.schedule
      .list()
      .then((result: { data?: { tasks?: ScheduleTask[] } }) => {
        if (directory !== projectDir()) return
        const failure = (result as { error?: { message?: string } }).error
        if (failure) {
          setListError(failure.message ?? language.t("schedule.list.error"))
          setState("loaded", true)
          return
        }
        bump((v) => v + 1)
        setListError(undefined)
        setState({ tasks: result.data?.tasks ?? [], loaded: true })
      })
      .catch((error: unknown) => {
        setState("loaded", true)
        setListError(error instanceof Error ? error.message : String(error))
      })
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

  const openTaskDialog = (options?: { preset: { name: string; prompt: string } } | { task: ScheduleTask }) => {
    const directory = projectDir()
    if (!directory) return
    dialog.show(() => (
      <ScheduleCreateDialog
        directory={directory}
        {...options}
        agent={surface().agent}
        onSaved={() => refresh(directory)}
      />
    ))
  }

  // 立即运行:把 next_run_at 提前到当前时刻,由 worker 在 ≤1s 内经正常
  // claim 路径执行(不重复造执行逻辑);触发后 schedule.run.* 事件会驱动刷新。
  // 竞态兜底:并发点击/菜单刚解锁时仍可能命中"任务正在执行中"守卫,此时按提示
  // 而非报错呈现(菜单项已按 runningTaskIds 置灰,正常路径点不到)。
  const triggerRun = async (task: ScheduleTask) => {
    const directory = projectDir()
    if (!directory) return
    const result = await globalSDK
      .createClient({ directory })
      .schedule.runNow({ id: task.id })
      .catch(() => undefined)
    if (result?.data) {
      showToast({ title: language.t("schedule.toast.triggered") })
      return
    }
    const message = (result as { error?: { message?: string } } | undefined)?.error?.message
    if (message?.includes("正在执行")) {
      showToast({
        title: language.t("schedule.toast.running"),
        description: language.t("schedule.toast.runningDescription"),
      })
      return
    }
    showToast({ title: language.t("schedule.toast.failed"), description: message })
  }

  const rename = (task: ScheduleTask) => {
    const directory = projectDir()
    if (!directory) return
    dialog.show(() => (
      <RenameTaskDialog
        task={task}
        onConfirm={async (name) => {
          const client = globalSDK.createClient({ directory })
          const result = await client.schedule.rename({ id: task.id, name }).catch(() => undefined)
          const err = (result as { error?: { message?: string } } | undefined)?.error
          if (!result?.data || err) {
            showToast({ title: language.t("schedule.toast.renameFailed"), description: err?.message })
            return
          }
          showToast({ title: language.t("schedule.toast.renamed", { name }) })
          refresh(directory)
          dialog.close()
        }}
      />
    ))
  }

  const remove = (task: ScheduleTask) => {
    const directory = projectDir()
    if (!directory) return
    dialog.show(() => (
      <ConfirmRemoveDialog
        onConfirm={async () => {
          const client = globalSDK.createClient({ directory })
          const result = await client.schedule.remove({ id: task.id }).catch(() => undefined)
          const err = (result as { error?: { message?: string } } | undefined)?.error
          if (!result?.data || err) {
            showToast({ title: language.t("schedule.toast.deleteFailed"), description: err?.message })
            return
          }
          showToast({
            title: language.t("schedule.toast.deleted", { name: task.name ?? task.prompt.slice(0, 20) }),
          })
          refresh(directory)
          dialog.close()
        }}
      />
    ))
  }

  return (
    <main class="h-full overflow-y-auto text-[#191919]" style={{ "background-color": "#fff" }}>
      <Toast.Region regionId={SCHEDULE_CREATED_TOAST_REGION} data-schedule-created-toast-region />
      <header
        class="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-6 pt-6 pb-4"
        style={{
          "font-family": '"HarmonyOS Sans SC", var(--font-family-sans, system-ui), sans-serif',
          color: "rgba(0, 0, 0, 0.9)",
        }}
      >
        <div class="flex min-w-0 flex-col gap-1">
          <h1 class="text-[24px] leading-8 font-bold">{language.t("schedule.title")}</h1>
          <p class="text-[14px] leading-[22px]">{language.t("schedule.subtitle")}</p>
        </div>
        <div class="ml-auto flex shrink-0 items-center gap-2 text-[14px] leading-[22px]">
          <button
            type="button"
            class="inline-flex h-8 min-w-[88px] items-center justify-center whitespace-nowrap rounded-full bg-[#f3f3f3] px-4 text-[rgba(25,25,25,0.9)]"
            onClick={() => openTaskDialog()}
          >
            {language.t("schedule.create.manual")}
          </button>
          <button
            type="button"
            class="inline-flex h-8 min-w-[116px] items-center justify-center whitespace-nowrap rounded-full bg-[#0a59f7] px-4"
            style={{ color: "#fff" }}
            onClick={() => {
              // 与侧栏[新建对话]一致:跳当前 surface 的路由主页(/make 或 /insight,无会话
              // ID),会话延迟到用户发首条消息时再建。原实现预建空会话再跳
              // /route/{sessionId} 会落在空白会话页,还留下一条空会话污染列表。
              // setNewConversation 让标题栏 tab 恢复时回到"新建对话"态(同侧栏)。
              layout.lastSessionPerTab.setNewConversation(
                layout.sidebarSource.get() === "make" ? "make" : "cowork",
                true,
              )
              navigate(surface().conversationRoute)
            }}
          >
            {language.t("schedule.create.inChat")}
          </button>
        </div>
      </header>
      <section
        class="mx-auto mt-7 mb-6 w-[calc(100%_-_48px)] max-w-[1200px]"
        style={{ "font-family": '"HarmonyOS Sans SC", var(--font-family-sans, system-ui), sans-serif' }}
      >
        <div class="flex gap-8 mb-8">
          <For each={[language.t("schedule.tab.configured"), language.t("schedule.tab.history")]}>
            {(label, i) => (
              <button
                type="button"
                aria-pressed={historyTab() === !!i()}
                class="relative flex h-[34px] items-start text-[16px] leading-6"
                style={{ color: historyTab() === !!i() ? "#0a59f7" : "rgba(0, 0, 0, 0.6)" }}
                onClick={() => setHistoryTab(!!i())}
              >
                {label}
                <Show when={historyTab() === !!i()}>
                  <span aria-hidden="true" class="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-[#0a59f7]" />
                </Show>
              </button>
            )}
          </For>
        </div>
        <Show when={historyTab()}>
          <Show when={!history.error} fallback={<p role="alert">{language.t("schedule.history.failed")}</p>}>
            <Show when={!history.loading || history.latest} fallback={<p role="status">{language.t("schedule.loading")}</p>}>
              <ScheduleHistory runs={history.latest ?? []} />
            </Show>
          </Show>
        </Show>
        <Show when={!historyTab()}>
          <Show when={listError()}>
            <div
              role="alert"
              class="mb-3 flex items-center justify-between gap-3 rounded-lg px-3 py-2 text-[13px]"
              style={{ background: "rgba(220, 38, 38, 0.06)", color: "#DC2626" }}
            >
              <span>
                {language.t("schedule.list.error")}
                {listError() ? `: ${listError()}` : ""}
              </span>
              <button
                type="button"
                class="rounded-full px-3 py-1"
                style={{ background: "rgba(0,0,0,0.06)" }}
                onClick={() => {
                  const directory = projectDir()
                  if (directory) refresh(directory)
                }}
              >
                {language.t("schedule.retry")}
              </button>
            </div>
          </Show>
          <div
            class="rounded-[16px] p-4 flex flex-col gap-3"
            style={{ "box-shadow": "inset 0 0 0 1px rgba(0, 0, 0, 0.1)" }}
          >
            <Show when={state.loaded} fallback={language.t("schedule.loading")}>
              <For
                each={[
                  ...state.tasks
                    .filter((task) => belongsToSurface(task.agent))
                    .map((task) => ({
                      item: { name: task.name || task.prompt, prompt: task.prompt },
                      task,
                      template: templates().some((t) => t.name === task.name && t.prompt === task.prompt),
                    })),
                  ...templates()
                    .filter(
                      (t) =>
                        !state.tasks.some(
                          (task) => belongsToSurface(task.agent) && t.name === task.name && t.prompt === task.prompt,
                        ),
                    )
                    .map((item) => ({ item, task: undefined, template: true })),
                ]}
              >
                {(row) => {
                  const [busy, setBusy] = createSignal(false)
                  const expired = (time: number) => {
                    const task = row.task
                    return (
                      !!task &&
                      ((task.expires_at != null && Number(task.expires_at) <= time) ||
                        (task.schedule.kind === "once" && Number(task.schedule.run_at) <= time))
                    )
                  }
                  const blocked = () => expired(now())
                  return (
                    <div
                      class="flex min-h-14 items-center justify-between gap-4 rounded-lg px-4 py-2 text-[14px] leading-[22px]"
                      style={{ background: "rgba(25, 25, 25, 0.03)", color: "rgba(0, 0, 0, 0.9)" }}
                    >
                      <div class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
                        <button
                          type="button"
                          class="min-w-0 truncate text-left hover:underline focus-visible:underline"
                          title={row.item.prompt}
                          onClick={() => openTaskDialog(row.task ? { task: row.task } : { preset: row.item })}
                        >
                          {row.item.name}
                        </button>
                        <span class="inline-flex items-center gap-2" style={{ color: "rgba(0, 0, 0, 0.6)" }}>
                          <svg
                            aria-hidden="true"
                            class="shrink-0"
                            width="14"
                            height="14"
                            viewBox="0 0 14 14"
                            fill="none"
                            stroke="currentColor"
                          >
                            <circle cx="7" cy="7" r="6" />
                            <path d="M7 3v4l2.5 2.5" stroke-linecap="round" />
                          </svg>
                          {row.task ? describeSchedule(row.task.schedule) : language.t("schedule.default.daily")}
                        </span>
                        <Show when={row.template}>
                          <span
                            class="rounded-full px-2 text-[12px] leading-5"
                            style={{ background: "rgba(0, 0, 0, 0.05)" }}
                          >
                            {language.t("schedule.template")}
                          </span>
                        </Show>
                        <Show when={row.task && !row.template}>
                          <span
                            class="inline-flex items-center gap-2"
                            style={{ color: "rgba(0, 0, 0, 0.6)" }}
                            title={language.t("schedule.welink.title")}
                          >
                            <svg
                              aria-hidden="true"
                              class="shrink-0"
                              width="14"
                              height="14"
                              viewBox="0 0 14 14"
                              fill="none"
                              stroke="currentColor"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                            >
                              <path d="M12.5 6.5a5.5 5.5 0 0 1-5.5 5.5H2l.8-2.2a5.5 5.5 0 1 1 9.7-3.3Z" />
                              <path d="M4.6 6.5h.2m2.1 0h.2m2.1 0h.2" stroke-width="1.25" />
                            </svg>
                            <span>
                              {language.t("schedule.welink.label")}{" "}
                              <span class="text-[12px]">{language.t("schedule.welink.notConnected")}</span>
                            </span>
                          </span>
                        </Show>
                      </div>
                      <div class="flex shrink-0 items-center gap-2.5">
                        <DropdownMenu placement="bottom-start" gutter={4}>
                          <DropdownMenu.Trigger
                            aria-label={language.t("schedule.more")}
                            class="schedule-task-menu-trigger grid size-6 place-items-center"
                          >
                            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
                              <circle cx="3" cy="8" r="1" />
                              <circle cx="8" cy="8" r="1" />
                              <circle cx="13" cy="8" r="1" />
                            </svg>
                          </DropdownMenu.Trigger>
                          <DropdownMenu.Portal>
                            <DropdownMenu.Content class="schedule-task-menu">
                              <Show
                                when={row.template ? undefined : row.task}
                                fallback={
                                  <DropdownMenu.Item onSelect={() => openTaskDialog({ preset: row.item })}>
                                    {language.t("schedule.template.create")}
                                  </DropdownMenu.Item>
                                }
                              >
                                {(task) => (
                                  <>
                                    <DropdownMenu.Item
                                      disabled={task().status !== "enabled" || runningTaskIds().has(task().id)}
                                      aria-label={
                                        task().status !== "enabled"
                                          ? // 单次任务执行完转 paused(有 last_run_at):启用会因计划时间已过被拒,
                                            // 正确路径是编辑弹窗里重设执行时间
                                            task().schedule_kind === "once" && task().last_run_at
                                            ? language.t("schedule.runNow.onceDone")
                                            : language.t("schedule.runNow.disabled")
                                          : runningTaskIds().has(task().id)
                                            ? language.t("schedule.runNow.running")
                                            : language.t("schedule.runNow")
                                      }
                                      onSelect={() => void triggerRun(task())}
                                    >
                                      <svg
                                        aria-hidden="true"
                                        width="16"
                                        height="16"
                                        viewBox="0 0 16 16"
                                        fill="none"
                                        stroke="currentColor"
                                        stroke-linejoin="round"
                                      >
                                        <circle cx="8" cy="8" r="6.8" />
                                        <path d="m6.5 5 4.5 3-4.5 3z" />
                                      </svg>
                                      {language.t("schedule.runNow")}
                                    </DropdownMenu.Item>
                                    <DropdownMenu.Item onSelect={() => rename(task())}>
                                      <Icon name="edit" size="small" />
                                      {language.t("schedule.rename")}
                                    </DropdownMenu.Item>
                                    <DropdownMenu.Item onSelect={() => remove(task())}>
                                      <Icon name="trash" size="small" />
                                      {language.t("schedule.delete")}
                                    </DropdownMenu.Item>
                                  </>
                                )}
                              </Show>
                            </DropdownMenu.Content>
                          </DropdownMenu.Portal>
                        </DropdownMenu>
                        <Tooltip
                          value="计划执行时间已过，无法启用"
                          placement="top"
                          inactive={!blocked()}
                          class="flex shrink-0 cursor-not-allowed"
                        >
                          <button
                            type="button"
                            role="switch"
                            aria-label={row.item.name}
                            aria-checked={row.task?.status === "enabled"}
                            disabled={busy() || blocked()}
                            class="relative h-5 w-[38px] shrink-0 rounded-[12px] transition-colors"
                            classList={{ "pointer-events-none opacity-50": blocked(), "cursor-wait": busy() }}
                            style={{ background: row.task?.status === "enabled" ? "#0a59f7" : "#aaa" }}
                            onClick={async () => {
                              if (busy() || expired(Date.now())) return
                              setBusy(true)
                              await toggle(row.item, row.task).catch(failure)
                              setBusy(false)
                            }}
                          >
                            <span
                              aria-hidden="true"
                              class="absolute top-0.5 left-0.5 size-4 rounded-full transition-transform"
                              style={{
                                background: "#fff",
                                "box-shadow": "0 0 4px rgba(0, 0, 0, 0.4)",
                                transform: row.task?.status === "enabled" ? "translateX(18px)" : "none",
                              }}
                            />
                          </button>
                        </Tooltip>
                      </div>
                    </div>
                  )
                }}
              </For>
            </Show>
          </div>
        </Show>
      </section>
    </main>
  )
}

const ConfirmRemoveDialog: Component<{ onConfirm: () => void }> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  return (
    <Dialog fit title={language.t("schedule.remove.title")} class="schedule-remove-dialog">
      <div class="flex flex-col gap-6 px-6 pb-6">
        <p>{language.t("schedule.remove.description")}</p>
        <div class="flex justify-end gap-2">
          <button
            type="button"
            class="h-8 min-w-[88px] rounded-full px-4"
            style={{ background: "#f3f3f3" }}
            onClick={() => dialog.close()}
          >
            {language.t("schedule.cancel")}
          </button>
          <button
            type="button"
            class="h-8 min-w-[88px] rounded-full px-4"
            style={{ background: "#0a59f7", color: "#fff" }}
            onClick={() => props.onConfirm()}
          >
            {language.t("schedule.confirm")}
          </button>
        </div>
      </div>
    </Dialog>
  )
}

const RenameTaskDialog: Component<{ task: ScheduleTask; onConfirm: (name: string) => void }> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const [name, setName] = createSignal(props.task.name ?? "")
  return (
    <Dialog fit title={language.t("schedule.rename.title")} class="schedule-remove-dialog">
      <div class="flex flex-col gap-6 px-6 pb-6">
        <input
          aria-label={language.t("schedule.rename.label")}
          class="schedule-rename-field h-8 w-full rounded-lg px-3 text-sm outline-none"
          value={name()}
          onInput={(e) => setName(e.currentTarget.value)}
        />
        <div class="flex justify-end gap-2">
          <button
            type="button"
            class="h-8 min-w-[88px] rounded-full px-4"
            style={{ background: "#f3f3f3" }}
            onClick={() => dialog.close()}
          >
            {language.t("schedule.cancel")}
          </button>
          <button
            type="button"
            class="h-8 min-w-[88px] rounded-full px-4 transition-colors disabled:opacity-50"
            style={{ background: "#0a59f7", color: "#fff" }}
            disabled={!name().trim()}
            onClick={() => props.onConfirm(name().trim())}
          >
            {language.t("schedule.confirm")}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
