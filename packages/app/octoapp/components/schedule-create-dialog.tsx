import { type Component, createMemo, createSignal, For, Show } from "solid-js"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Dialog } from "@opencode-ai/ui/dialog"
import { useGlobalSDK } from "@/context/global-sdk"
import { usePlatform } from "@/context/platform"
import { useModels } from "@/context/models"
import { useLanguage } from "@/context/language"
import { INSIGHT_AGENT } from "@/constants/agent"
import { showToast } from "@opencode-ai/ui/toast"
import type { ScheduleTask } from "@opencode-ai/sdk/v2/client"
import { ScheduleSelect } from "./schedule-select"
import "./schedule-create-dialog.css"

// 新建定时任务对话框(基础样式):标签列 + 控件列的横向表单。
// 重复频率 + 按频率显隐的显式字段(时间/星期/几号/单次时间/间隔/表达式),
// 缺必填字段由服务端 400 校验并回显错误信息。
const KINDS = [
  { value: "weekly", label: "schedule.kind.weekly" },
  { value: "daily", label: "schedule.kind.daily" },
  { value: "monthly", label: "schedule.kind.monthly" },
  { value: "once", label: "schedule.kind.once" },
  { value: "interval", label: "schedule.kind.interval" },
  { value: "cron", label: "schedule.kind.cron" },
] as const

const DAY_KEYS = [
  "schedule.day.1",
  "schedule.day.2",
  "schedule.day.3",
  "schedule.day.4",
  "schedule.day.5",
  "schedule.day.6",
  "schedule.day.7",
] as const

const inputStyle = "schedule-create-field w-full min-w-0 px-3 h-8 text-sm rounded-lg outline-none transition-colors"
const rowClass = "flex flex-col gap-1"
const labelClass = "text-sm select-none whitespace-nowrap"
const labelStyle = { color: "rgba(0,0,0,0.6)", "line-height": "20px" } as const

function FieldLabel(props: { text: string; required?: boolean }) {
  return (
    <span class={labelClass}>
      {props.text}
      <Show when={props.required}>
        <span style={{ color: "#DC2626", "margin-left": "2px" }}>*</span>
      </Show>
    </span>
  )
}

export const ScheduleCreateDialog: Component<{
  directory: string
  preset?: { name: string; prompt: string }
  // 执行会话的 agent,决定任务落在哪个 surface(octo_insight → Insight,
  // octo_make → Design);缺省 Insight,与调用方 schedule-content 的 surface 推导保持一致。
  agent?: string
  // 已有任务 → 编辑模式:预填任务字段,提交走 schedule.update(部分更新;agent
  // 不随编辑改动,任务保持原 surface)。缺省为新建。
  task?: ScheduleTask
  onSaved: () => void
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const globalSDK = useGlobalSDK()
  const models = useModels()
  const platform = usePlatform()
  const editing = createMemo(() => !!props.task)
  // 弹窗生命周期内 task 不变,预填值一次性读取
  const schedule = props.task?.schedule
  // SDK 数字类型带 JSON 有损编码的 "NaN"|"Infinity" 字面量,统一 Number() 收敛
  const timeSpec = schedule?.kind === "daily" || schedule?.kind === "weekly" || schedule?.kind === "monthly" ? schedule.time : undefined
  const daysSpec = schedule?.kind === "weekly" ? schedule.days.map(Number) : undefined
  const daySpec = schedule?.kind === "monthly" ? Number(schedule.day) : undefined
  const runAtSpec = schedule?.kind === "once" ? Number(schedule.run_at) : undefined
  const secondsSpec = schedule?.kind === "interval" ? Number(schedule.seconds) : undefined
  const exprSpec = schedule?.kind === "cron" ? schedule.expr : undefined
  const [kind, setKind] = createSignal<(typeof KINDS)[number]["value"]>(
    (schedule?.kind ?? (props.preset ? "daily" : "weekly")) as (typeof KINDS)[number]["value"],
  )
  const [name, setName] = createSignal(props.task?.name ?? props.preset?.name ?? "")
  const [prompt, setPrompt] = createSignal(props.task?.prompt ?? props.preset?.prompt ?? "")
  const [model, setModel] = createSignal(
    props.task?.model ? `${props.task.model.providerID}/${props.task.model.modelID}` : "",
  )
  const [time, setTime] = createSignal(timeSpec ?? (props.preset ? "09:30" : "09:00"))
  const [days, setDays] = createSignal<number[]>(daysSpec ?? [1, 2, 3, 4, 5])
  const [day, setDay] = createSignal(daySpec ?? 15)
  const [runAt, setRunAt] = createSignal(runAtSpec !== undefined ? toDatetimeLocal(runAtSpec) : "")
  const [seconds, setSeconds] = createSignal(secondsSpec ?? 3600)
  const [expr, setExpr] = createSignal(exprSpec ?? "*/30 * * * *")
  const [submitting, setSubmitting] = createSignal(false)
  const [error, setError] = createSignal("")

  // 可见模型列表(与默认模型选择弹窗同源);空值 = 使用默认模型(编辑模式下提交
  // model:null 清除任务的模型覆盖,新建模式则不发送该字段)
  const visibleModels = createMemo(() =>
    models.list().filter((m) => models.visible({ modelID: m.id, providerID: m.provider.id })),
  )

  const toggleDay = (value: number) => {
    setDays((prev) =>
      prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value].sort((a, b) => a - b),
    )
  }

  const submit = async () => {
    if (!prompt().trim() || submitting()) return
    setSubmitting(true)
    setError("")
    const [providerID, modelID] = model() ? model().split("/") : [undefined, undefined]
    // 两模式共用的字段;model/agent 各自按模式补充(编辑模式 model:null = 清除覆盖)
    const payload = {
      name: name().trim() || undefined,
      prompt: prompt().trim(),
      schedule_kind: kind(),
      ...(kind() === "daily" || kind() === "weekly" || kind() === "monthly" ? { time: time() } : {}),
      ...(kind() === "weekly" ? { days: days() } : {}),
      ...(kind() === "monthly" ? { day: day() } : {}),
      ...(kind() === "once" && runAt() ? { run_at: new Date(runAt()).toISOString() } : {}),
      ...(kind() === "interval" ? { seconds: seconds() } : {}),
      ...(kind() === "cron" ? { expr: expr().trim() } : {}),
    }
    const client = globalSDK.createClient({ directory: props.directory })
    const result = editing()
      ? await client.schedule
          .update({
            id: props.task!.id,
            // SDK 生成类型不含 null(hey-api 剥离 nullable),null 在服务端语义是
            // 清除模型覆盖,运行时按原样序列化
            scheduleUpdatePayload: {
              ...payload,
              model: (providerID && modelID ? { providerID, modelID } : null) as never,
            },
          })
          .catch(() => undefined)
      : await client.schedule
          .create({
            scheduleCreatePayload: {
              ...payload,
              agent: props.agent ?? INSIGHT_AGENT,
              ...(providerID && modelID ? { model: { providerID, modelID } } : {}),
            },
          })
          .catch(() => undefined)
    setSubmitting(false)
    const err = (result as { error?: { message?: string } } | undefined)?.error
    if (err || !result?.data) {
      setError(
        err?.message ?? (editing() ? language.t("schedule.error.save") : language.t("schedule.error.create")),
      )
      return
    }
    showToast({
      title: editing() ? language.t("schedule.toast.saved") : language.t("schedule.toast.created"),
    })
    props.onSaved()
    dialog.close()
  }

  return (
    <Dialog
      fit
      title={editing() ? language.t("schedule.edit.title") : language.t("schedule.create.title")}
      class="schedule-create-dialog"
    >
      <div class="w-full flex flex-col gap-4 px-6 pb-6">
        <div class={rowClass}>
          <FieldLabel text={language.t("schedule.form.name")} />
          <input
            aria-label={language.t("schedule.form.name")}
            class={inputStyle}
            placeholder={language.t("schedule.form.namePlaceholder")}
            value={name()}
            onInput={(e) => setName(e.currentTarget.value)}
          />
        </div>

        <div class={rowClass}>
          <FieldLabel text={language.t("schedule.form.scheduleTime")} />
          <div class="grid grid-flow-col auto-cols-fr gap-2">
            <ScheduleSelect
              label={language.t("schedule.form.frequency")}
              options={KINDS.map((item) => ({
                value: item.value,
                label:
                  item.value === "weekly" && kind() === "weekly"
                    ? language.t("schedule.kind.weeklyWithDays", {
                        days: days()
                          .map((day) => {
                            const key = DAY_KEYS[day - 1]
                            return key ? language.t(key) : ""
                          })
                          .join(language.t("schedule.daySeparator")),
                      })
                    : language.t(item.label),
              }))}
              value={kind()}
              onChange={setKind}
            />
            <Show when={["daily", "weekly", "monthly"].includes(kind())}>
              <ScheduleSelect
                label={language.t("schedule.form.runTime")}
                options={TIME_OPTIONS}
                value={time()}
                onChange={setTime}
                icon={
                  <svg
                    aria-hidden="true"
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <circle cx="8" cy="8" r="6.5" />
                    <path d="M8 4.25V8l2.5 2" />
                  </svg>
                }
              />
            </Show>
          </div>
          <Show when={kind() === "weekly"}>
            <div class="mt-1 flex flex-wrap gap-2">
              <For each={[1, 2, 3, 4, 5, 6, 7]}>
                {(value) => (
                  <button
                    type="button"
                    class="size-7 text-sm rounded-full border border-black/10 transition-colors"
                    style={{
                      background: days().includes(value) ? "#0A59F7" : "transparent",
                      color: days().includes(value) ? "#ffffff" : "rgba(0,0,0,0.6)",
                      "border-color": days().includes(value) ? "transparent" : "rgba(0,0,0,0.1)",
                    }}
                    aria-pressed={days().includes(value)}
                    onClick={() => toggleDay(value)}
                  >
                    {DAY_KEYS[value - 1] ? language.t(DAY_KEYS[value - 1]) : ""}
                  </button>
                )}
              </For>
            </div>
          </Show>
          <Show when={editing()}>
            <span class="text-xs" style={labelStyle}>
              {props.task!.status === "enabled"
                ? language.t("schedule.form.nextRun", {
                    time: new Date(props.task!.next_run_at).toLocaleString(language.intl(), {
                      month: "numeric",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                      hour12: false,
                    }),
                  })
                : language.t("schedule.form.pausedHint")}
            </span>
          </Show>
        </div>

        <Show when={kind() === "monthly"}>
          <div class={rowClass}>
            <FieldLabel text={language.t("schedule.form.monthDay")} required />
            <div class="flex items-center gap-2">
              <input
                type="number"
                min={1}
                max={31}
                class={inputStyle}
                value={day()}
                onInput={(e) => setDay(Number(e.currentTarget.value))}
              />
              <span class="text-xs shrink-0" style={labelStyle}>
                {language.t("schedule.form.monthDayHint")}
              </span>
            </div>
          </div>
        </Show>

        <Show when={kind() === "once"}>
          <div class={rowClass}>
            <FieldLabel text={language.t("schedule.form.runTime")} required />
            <div class="flex items-center gap-2">
              <input
                type="datetime-local"
                class={inputStyle}
                value={runAt()}
                onInput={(e) => setRunAt(e.currentTarget.value)}
              />
              <span class="text-xs shrink-0" style={labelStyle}>
                {language.t("schedule.form.futureHint")}
              </span>
            </div>
          </div>
        </Show>

        <Show when={kind() === "interval"}>
          <div class={rowClass}>
            <FieldLabel text={language.t("schedule.form.intervalSeconds")} required />
            <div class="flex items-center gap-2">
              <input
                type="number"
                min={60}
                class={inputStyle}
                value={seconds()}
                onInput={(e) => setSeconds(Number(e.currentTarget.value))}
              />
              <span class="text-xs shrink-0" style={labelStyle}>
                {language.t("schedule.form.minIntervalHint")}
              </span>
            </div>
          </div>
        </Show>

        <Show when={kind() === "cron"}>
          <div class={rowClass}>
            <FieldLabel text={language.t("schedule.form.cronExpr")} required />
            <input
              class={inputStyle}
              placeholder={language.t("schedule.form.cronPlaceholder")}
              value={expr()}
              onInput={(e) => setExpr(e.currentTarget.value)}
            />
          </div>
        </Show>

        <div class={rowClass}>
          <FieldLabel text={language.t("schedule.form.resultTarget")} />
          <ScheduleSelect
            label={language.t("schedule.form.resultTarget")}
            options={[
              { value: "session", label: language.t("schedule.form.targetSession") },
              { value: "welink", label: language.t("schedule.form.targetWelink"), disabled: true },
            ]}
            value="session"
          />
        </div>
        <div class={rowClass}>
          <FieldLabel text={language.t("schedule.form.model")} />
          <ScheduleSelect
            label={language.t("schedule.form.model")}
            options={[
              { value: "", label: language.t("schedule.form.defaultModel") },
              ...visibleModels().map((m) => ({
                value: `${m.provider.id}/${m.id}`,
                label: `${m.provider.name} / ${m.name}`,
              })),
            ]}
            value={model()}
            onChange={setModel}
          />
        </div>

        <label class={rowClass}>
          {language.t("schedule.form.promptLabel")}
          <div class="schedule-create-field flex h-[200px] flex-col gap-2 rounded-lg p-[11px]">
            <textarea
              class="min-h-0 flex-1 w-full outline-none resize-none text-[14px] leading-[22px]"
              placeholder={language.t("schedule.form.promptPlaceholder")}
              value={prompt()}
              onInput={(e) => setPrompt(e.currentTarget.value)}
            />
            <Show when={platform.openFilePickerDialog}>
              <button
                type="button"
                class="size-4 shrink-0 self-start"
                aria-label={language.t("schedule.form.attachLocal")}
                title={language.t("schedule.form.attachLocal")}
                onClick={async () => {
                  const files = await platform.openFilePickerDialog?.({ multiple: true })
                  if (files) setPrompt((p) => [p, ...[files].flat().map((f) => "@" + f)].join("\n"))
                }}
              >
                <svg
                  aria-hidden="true"
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path d="m6 11 5.2-5.2a1.2 1.2 0 0 0-1.7-1.7l-6 6a2.5 2.5 0 0 0 3.5 3.5l6.3-6.3a3.4 3.4 0 0 0-4.8-4.8L3.2 7.8" />
                </svg>
              </button>
            </Show>
          </div>
        </label>
        <Show when={error()}>
          <div class="text-xs rounded-lg px-3 py-2" style={{ background: "rgba(220, 38, 38, 0.06)", color: "#DC2626" }}>
            {error()}
          </div>
        </Show>

        <div class="flex justify-end gap-2">
          <button
            type="button"
            class="min-w-[88px] px-4 h-8 text-[14px] rounded-full"
            style={{ background: "#f3f3f3" }}
            onClick={() => dialog.close()}
          >
            {language.t("schedule.cancel")}
          </button>
          <button
            type="button"
            class="min-w-[88px] px-4 h-8 text-[14px] rounded-full transition-colors disabled:opacity-50"
            style={{ background: "#0A59F7", color: "#fff" }}
            disabled={!prompt().trim() || submitting()}
            onClick={() => void submit()}
          >
            {submitting()
              ? editing()
                ? language.t("schedule.form.saving")
                : language.t("schedule.form.creating")
              : language.t("schedule.form.save")}
          </button>
        </div>
      </div>
    </Dialog>
  )
}

const TIME_OPTIONS = Array.from({ length: 48 }, (_, index) => {
  const hour = String(Math.floor(index / 2)).padStart(2, "0")
  const value = `${hour}:${index % 2 === 0 ? "00" : "30"}`
  return { value, label: value }
})

// epoch ms → datetime-local 输入框的本地时区值(YYYY-MM-DDTHH:MM)
function toDatetimeLocal(ms: number) {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
