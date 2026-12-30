import { createMemo, createSignal, For, Show } from "solid-js"
import { useNavigate } from "@solidjs/router"
import type { ScheduleHistoryResponse } from "@opencode-ai/sdk/v2/client"
import { MAKE_AGENT } from "@/constants/agent"
import { useLanguage } from "@/context/language"
import { ScheduleSelect } from "./schedule-select"

const statuses = {
  running: { label: "schedule.history.status.running", icon: "rgba(0,0,0,0.6)", color: "#1f55b5", background: "rgba(208,216,253,0.5)" },
  success: { label: "schedule.history.status.success", icon: "#0a59f7", color: "#0a59f7", background: "transparent" },
  error: { label: "schedule.history.status.error", icon: "rgba(0,0,0,0.6)", color: "#c7000b", background: "#fee7e8" },
} as const

function isRunStatus(value: string): value is keyof typeof statuses {
  return value === "running" || value === "success" || value === "error"
}

const compareTaskNames = new Intl.Collator("zh-CN-u-co-pinyin", { numeric: true }).compare

export function ScheduleHistory(props: { runs: ScheduleHistoryResponse }) {
  const language = useLanguage()
  const formatDate = createMemo(
    () => new Intl.DateTimeFormat(language.intl(), { year: "numeric", month: "long", day: "numeric" }),
  )
  const formatClock = createMemo(
    () => new Intl.DateTimeFormat(language.intl(), { hour: "2-digit", minute: "2-digit", hour12: false }),
  )
  const navigate = useNavigate()
  const [statusFilter, setStatusFilter] = createSignal("all")
  const [taskFilter, setTaskFilter] = createSignal("")
  const [grouping, setGrouping] = createSignal("day")
  const runs = createMemo(() =>
    props.runs
      .flatMap((run) => {
        if (!isRunStatus(run.status) || typeof run.started_at !== "number" || !Number.isFinite(run.started_at))
          return []
        return [
          {
            ...run,
            status: run.status,
            started_at: run.started_at,
            name: run.name || language.t("schedule.history.unnamed"),
            // run 行作为审计记录保留,对应会话可能已被删除;null 视为不可跳转。
            session_id: run.session_id ?? undefined,
          },
        ]
      })
      .sort((a, b) => b.started_at - a.started_at || compareTaskNames(a.name, b.name)),
  )
  const taskOptions = createMemo(() => [
    { value: "", label: language.t("schedule.history.allTasks") },
    ...[...new Set(runs().map((run) => run.name))].sort(compareTaskNames).map((name) => ({ value: name, label: name })),
  ])
  const groups = createMemo(() => {
    const groups = new Map<string, ReturnType<typeof runs>>()
    for (const run of runs()) {
      if (statusFilter() !== "all" && run.status !== statusFilter()) continue
      if (taskFilter() && run.name !== taskFilter()) continue
      const date = new Date(run.started_at)
      if (grouping() === "week") date.setDate(date.getDate() - ((date.getDay() + 6) % 7))
      const label =
        grouping() === "month"
          ? language.t("schedule.history.month", { year: date.getFullYear(), month: date.getMonth() + 1 })
          : `${formatDate().format(date)}${grouping() === "week" ? language.t("schedule.history.weekSuffix") : ""}`
      const group = groups.get(label)
      if (group) group.push(run)
      else groups.set(label, [run])
    }
    return [...groups]
  })

  return (
    <div class="flex flex-col gap-6 text-[14px] leading-[22px]" style={{ color: "rgba(0, 0, 0, 0.9)" }}>
      <div class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2">
        <ScheduleSelect
          label={language.t("schedule.history.statusFilter")}
          options={[
            { value: "all", label: language.t("schedule.history.all") },
            ...Object.entries(statuses).map(([value, status]) => ({ value, label: language.t(status.label) })),
          ]}
          value={statusFilter()}
          onChange={setStatusFilter}
        />
        <ScheduleSelect
          label={language.t("schedule.history.taskFilter")}
          options={taskOptions()}
          value={taskFilter()}
          onChange={setTaskFilter}
          wrapLongLabels
        />
        <div class="flex w-[192px] items-center rounded-full p-0.5" style={{ background: "#f3f3f3" }}>
          <For
            each={[
              { value: "day", label: language.t("schedule.history.group.day") },
              { value: "week", label: language.t("schedule.history.group.week") },
              { value: "month", label: language.t("schedule.history.group.month") },
            ]}
          >
            {(item) => (
              <button
                type="button"
                class="h-7 flex-1 rounded-full px-3 whitespace-nowrap"
                aria-pressed={grouping() === item.value}
                style={{ background: grouping() === item.value ? "#fff" : "transparent" }}
                onClick={() => setGrouping(item.value)}
              >
                {item.label}
              </button>
            )}
          </For>
        </div>
      </div>
      <For
        each={groups()}
        fallback={
          <p role="status" style={{ color: "rgba(0,0,0,0.6)" }}>
            {runs().length
              ? language.t("schedule.history.noMatch")
              : language.t("schedule.history.empty")}
          </p>
        }
      >
        {([label, items]) => (
          <div class="flex flex-col gap-3">
            <h2 class="font-medium">{label}</h2>
            <ol class="flex flex-col gap-3">
              <For each={items}>
                {(run, index) => (
                  <li
                    class="relative flex gap-3"
                    style={{ "min-height": index() < items.length - 1 ? "68px" : "50px" }}
                    data-run-status={run.status}
                  >
                    <div
                      aria-hidden="true"
                      class="flex size-[22px] shrink-0 items-center justify-center"
                      style={{ color: statuses[run.status].icon }}
                    >
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      >
                        {run.status === "running" ? (
                          <path d="M8 1.5v2m0 9v2M1.5 8h2m9 0h2M3.4 3.4l1.4 1.4m6.4 6.4 1.4 1.4m0-9.2-1.4 1.4m-6.4 6.4-1.4 1.4" />
                        ) : run.status === "success" ? (
                          <>
                            <circle cx="8" cy="8" r="7.33" fill="currentColor" stroke="none" />
                            <path d="m4.7 8.1 2.2 2.2 4.4-4.4" stroke="#fff" />
                          </>
                        ) : (
                          <>
                            <circle cx="8" cy="8" r="6.7" />
                            <path d="M8 4.7v3.7m0 2.5v.1" />
                          </>
                        )}
                      </svg>
                    </div>
                    {index() < items.length - 1 && (
                      <span
                        aria-hidden="true"
                        class="absolute left-[10.5px] top-[22px] h-[46px] w-px"
                        style={{ background: run.status === "error" ? "#c9c9c9" : "rgba(0,0,0,0.1)" }}
                      />
                    )}
                    <button
                      type="button"
                      class="flex min-w-0 flex-1 flex-col items-stretch gap-1.5 rounded-lg py-1 pl-2 text-left"
                      style={{ cursor: run.session_id ? "pointer" : "default" }}
                      classList={{ "hover:bg-[rgba(0,0,0,0.03)]": !!run.session_id, "pr-2": !!run.session_id }}
                      disabled={!run.session_id}
                      onClick={() =>
                        run.session_id &&
                        // 任务 agent 决定执行会话所在 surface(octo_make → Design,其余 → Insight),
                        // 跳转必须落对 surface,否则在错误页面上打开会话。
                        navigate(`${run.agent === MAKE_AGENT ? "/make" : "/insight"}/${run.session_id}`)
                      }
                      title={
                        run.session_id
                          ? language.t("schedule.history.viewSession")
                          : language.t("schedule.history.deletedSession")
                      }
                    >
                      <div class="flex flex-wrap items-center gap-2">
                        <span>{run.name}</span>
                        <Show
                          when={run.status !== "success"}
                          fallback={<span class="sr-only">{language.t("schedule.history.status.success")}</span>}
                        >
                          <span
                            class="rounded-full px-2 text-[12px] leading-5"
                            style={{
                              color: statuses[run.status].color,
                              background: statuses[run.status].background,
                            }}
                          >
                            {language.t(statuses[run.status].label)}
                          </span>
                        </Show>
                      </div>
                      <time
                        dateTime={new Date(run.started_at).toISOString()}
                        style={{ color: "rgba(0,0,0,0.6)" }}
                      >
                        {language.t("schedule.history.triggered", {
                          time: `${
                            grouping() === "day" ? "" : `${formatDate().format(new Date(run.started_at))} `
                          }${formatClock().format(new Date(run.started_at))}`,
                        })}
                      </time>
                    </button>
                  </li>
                )}
              </For>
            </ol>
          </div>
        )}
      </For>
    </div>
  )
}
