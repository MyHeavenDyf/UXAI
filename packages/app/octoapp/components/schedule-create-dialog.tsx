import { type Component, createEffect, createMemo, createSignal, For, Show } from "solid-js"
import { splitTrailingFileAttachments } from "@opencode-ai/core/util/file-attachments"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Dialog } from "@opencode-ai/ui/dialog"
import { DropdownMenu } from "@opencode-ai/ui/dropdown-menu"
import { useGlobalSDK } from "@/context/global-sdk"
import { usePlatform } from "@/context/platform"
import { useModels } from "@/context/models"
import { INSIGHT_AGENT } from "@/constants/agent"
import { AttachmentIcon } from "@/pages/make/components/addon-menu/icons"
import { fileTypeIconUrl } from "@/pages/insight/icons/illustrations"
import { showToast, Toast, toaster } from "@opencode-ai/ui/toast"
import type { ScheduleTask } from "@opencode-ai/sdk/v2/client"
import { ScheduleSelect } from "./schedule-select"
import "./schedule-create-dialog.css"

// 新建定时任务对话框(基础样式):标签列 + 控件列的横向表单。
// 重复频率 + 按频率显隐的显式字段(时间/星期/几号/单次时间/间隔/表达式),
// 缺必填字段由服务端 400 校验并回显错误信息。
const KINDS = [
  { value: "weekly", label: "每周" },
  { value: "daily", label: "每天" },
  { value: "monthly", label: "每月" },
  { value: "once", label: "单次" },
  { value: "interval", label: "间隔" },
  { value: "cron", label: "Cron" },
] as const

const DAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"]
const attachmentName = (path: string) => path.split(/[\\/]/).at(-1) || path
const RESULT_DESTINATIONS = [
  { value: "session", label: "任务执行会话" },
  { value: "welink", label: "WeLink" },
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
  const globalSDK = useGlobalSDK()
  const models = useModels()
  const platform = usePlatform()
  const editing = createMemo(() => !!props.task)
  // 弹窗生命周期内 task 不变,预填值一次性读取
  const schedule = props.task?.schedule
  // SDK 数字类型带 JSON 有损编码的 "NaN"|"Infinity" 字面量,统一 Number() 收敛
  const timeSpec =
    schedule?.kind === "daily" || schedule?.kind === "weekly" || schedule?.kind === "monthly"
      ? schedule.time
      : undefined
  const daysSpec = schedule?.kind === "weekly" ? schedule.days.map(Number) : undefined
  const daySpec = schedule?.kind === "monthly" ? Number(schedule.day) : undefined
  const runAtSpec = schedule?.kind === "once" ? Number(schedule.run_at) : undefined
  const secondsSpec = schedule?.kind === "interval" ? Number(schedule.seconds) : undefined
  const exprSpec = schedule?.kind === "cron" ? schedule.expr : undefined
  const [kind, setKind] = createSignal<(typeof KINDS)[number]["value"]>(
    (schedule?.kind ?? (props.preset ? "daily" : "weekly")) as (typeof KINDS)[number]["value"],
  )
  const [name, setName] = createSignal(props.task?.name ?? props.preset?.name ?? "")
  const initialPrompt = splitTrailingFileAttachments(props.task?.prompt ?? props.preset?.prompt ?? "")
  const [prompt, setPrompt] = createSignal(initialPrompt.text)
  const [attachments, setAttachments] = createSignal(initialPrompt.paths)
  const [destinations, setDestinations] = createSignal<ReadonlyArray<(typeof RESULT_DESTINATIONS)[number]["value"]>>([
    "session",
  ])
  const [destinationPortal, setDestinationPortal] = createSignal<HTMLElement>()
  const toggleDestination = (value: (typeof RESULT_DESTINATIONS)[number]["value"]) =>
    setDestinations((current) =>
      current.includes(value) ? current.filter((item) => item !== value) : [...current, value],
    )
  const [model, setModel] = createSignal(
    props.task?.model ? `${props.task.model.providerID}/${props.task.model.modelID}` : "",
  )
  const [time, setTime] = createSignal(timeSpec ?? (props.preset ? "09:30" : "09:00"))
  const [timeInvalid, setTimeInvalid] = createSignal(false)
  const usesTime = () => kind() === "daily" || kind() === "weekly" || kind() === "monthly"
  const updateTime = (value: string) => {
    setTime(value)
    if (timeInvalid()) setError("")
    setTimeInvalid(false)
  }
  const [days, setDays] = createSignal<number[]>(daysSpec ?? [1, 2, 3, 4, 5])
  const [day, setDay] = createSignal(daySpec ?? 15)
  const [runAt, setRunAt] = createSignal(runAtSpec !== undefined ? toDatetimeLocal(runAtSpec) : "")
  const [seconds, setSeconds] = createSignal(secondsSpec ?? 3600)
  const [expr, setExpr] = createSignal(exprSpec ?? "*/30 * * * *")
  const [submitting, setSubmitting] = createSignal(false)
  const [error, setError] = createSignal("")

  // 可见模型列表(与默认模型选择弹窗同源)。模型必选:worker 在打包桌面端解析
  // 服务端默认模型没有可用信号(无用户 config、model.json 从不落盘),空会话
  // 问题的入口从这里堵死;预填任务已配置的模型,否则最近使用的可见模型。
  const visibleModels = createMemo(() =>
    models.list().filter((m) => models.visible({ modelID: m.id, providerID: m.provider.id })),
  )

  // 预填兜底:模型列表异步加载,挂 effect 在选项就绪后填充
  // (任务模型 → 最近使用的可见模型 → 首项可见模型)
  createEffect(() => {
    if (model()) return
    const recent = models.recent.list().find((key) => models.visible(key))
    if (recent) return setModel(`${recent.providerID}/${recent.modelID}`)
    const first = visibleModels()[0]
    if (first) setModel(`${first.provider.id}/${first.id}`)
  })

  const toggleDay = (value: number) => {
    setDays((prev) =>
      prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value].sort((a, b) => a - b),
    )
  }

  const submit = async () => {
    if (!prompt().trim() || submitting()) return
    if (!model()) {
      setError("请选择模型")
      return
    }
    const executionTime = time().trim()
    if (usesTime() && !/^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(executionTime)) {
      setTimeInvalid(true)
      setError("请输入有效的执行时间，例如 09:23（24 小时制）")
      return
    }
    setSubmitting(true)
    setError("")
    // 模型 ID 可能含 "/"(如 openai兼容网关的嵌套 id),首段为 providerID,其余归 modelID
    const [providerID, ...rest] = model().split("/")
    const modelID = rest.join("/")
    // 两模式共用的字段;模型已必选,两模式都随表单提交明确模型
    const payload = {
      name: name().trim() || undefined,
      prompt: [prompt().trim(), ...attachments().map((file) => `@${JSON.stringify(file)}`)].join("\n"),
      schedule_kind: kind(),
      ...(usesTime() ? { time: executionTime.padStart(5, "0") } : {}),
      ...(kind() === "weekly" ? { days: days() } : {}),
      ...(kind() === "monthly" ? { day: day() } : {}),
      ...(kind() === "once" && runAt() ? { run_at: new Date(runAt()).toISOString() } : {}),
      ...(kind() === "interval" ? { seconds: seconds() } : {}),
      ...(kind() === "cron" ? { expr: expr().trim() } : {}),
      model: { providerID, modelID },
    }
    const client = globalSDK.createClient({ directory: props.directory })
    const result = editing()
      ? await client.schedule
          .update({
            id: props.task!.id,
            scheduleUpdatePayload: payload,
          })
          .catch(() => undefined)
      : await client.schedule
          .create({
            scheduleCreatePayload: {
              ...payload,
              agent: props.agent ?? INSIGHT_AGENT,
            },
          })
          .catch(() => undefined)
    setSubmitting(false)
    const err = (result as { error?: { message?: string } } | undefined)?.error
    if (err || !result?.data) {
      setError(err?.message ?? (editing() ? "保存失败,请检查填写内容" : "创建失败,请检查填写内容"))
      return
    }
    if (editing()) showToast({ title: "定时任务已保存" })
    else showScheduleCreatedToast()
    props.onSaved()
    dialog.close()
  }

  return (
    <Dialog fit title={editing() ? "编辑定时任务" : "新建定时任务"} class="schedule-create-dialog">
      <div class="w-full flex flex-col gap-4 px-6 pb-6">
        <div class={rowClass}>
          <FieldLabel text="任务名称" />
          <input
            aria-label="任务名称"
            class={inputStyle}
            placeholder="例如:每周构建检查"
            value={name()}
            onInput={(e) => setName(e.currentTarget.value)}
          />
        </div>

        <div class={rowClass}>
          <FieldLabel text="计划时间" />
          <div class="grid grid-flow-col auto-cols-fr gap-2">
            <ScheduleSelect
              label="重复频率"
              options={KINDS.map((item) => ({
                value: item.value,
                label:
                  item.value === "weekly" && kind() === "weekly"
                    ? "每周" +
                      days()
                        .map((day) => DAY_LABELS[day - 1])
                        .join("、")
                    : item.label,
              }))}
              value={kind()}
              onChange={setKind}
            />
            <Show when={usesTime()}>
              <ScheduleSelect
                label="执行时间"
                options={TIME_OPTIONS}
                value={time()}
                onChange={updateTime}
                editable={{ onInput: updateTime, invalid: timeInvalid() }}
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
                    {DAY_LABELS[value - 1]}
                  </button>
                )}
              </For>
            </div>
          </Show>
          <Show when={editing()}>
            <span class="text-xs" style={labelStyle}>
              {props.task!.status === "enabled"
                ? `下次执行 ${new Date(props.task!.next_run_at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}`
                : "任务已暂停，保存后可在定时任务列表中启用"}
            </span>
          </Show>
        </div>

        <Show when={kind() === "monthly"}>
          <div class={rowClass}>
            <FieldLabel text="每月几号" required />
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
                短月缺该日自动跳过
              </span>
            </div>
          </div>
        </Show>

        <Show when={kind() === "once"}>
          <div class={rowClass}>
            <FieldLabel text="执行时间" required />
            <div class="flex items-center gap-2">
              <input
                type="datetime-local"
                class={inputStyle}
                value={runAt()}
                onInput={(e) => setRunAt(e.currentTarget.value)}
              />
              <span class="text-xs shrink-0" style={labelStyle}>
                须为未来时间
              </span>
            </div>
          </div>
        </Show>

        <Show when={kind() === "interval"}>
          <div class={rowClass}>
            <FieldLabel text="间隔秒数" required />
            <div class="flex items-center gap-2">
              <input
                type="number"
                min={60}
                class={inputStyle}
                value={seconds()}
                onInput={(e) => setSeconds(Number(e.currentTarget.value))}
              />
              <span class="text-xs shrink-0" style={labelStyle}>
                最小 60
              </span>
            </div>
          </div>
        </Show>

        <Show when={kind() === "cron"}>
          <div class={rowClass}>
            <FieldLabel text="Cron 表达式" required />
            <input
              class={inputStyle}
              placeholder="分 时 日 月 周"
              value={expr()}
              onInput={(e) => setExpr(e.currentTarget.value)}
            />
          </div>
        </Show>

        <div class={rowClass}>
          <FieldLabel text="任务结果发送至" />
          <DropdownMenu placement="bottom-start" gutter={4} sameWidth modal={false}>
            <div
              ref={(element) =>
                setDestinationPortal(element.closest<HTMLElement>("[data-slot=dialog-content]") ?? undefined)
              }
              class="schedule-destination-field schedule-create-field"
            >
              <For each={RESULT_DESTINATIONS.filter((destination) => destinations().includes(destination.value))}>
                {(destination) => (
                  <span class="schedule-destination-tag">
                    {destination.label}
                    <button
                      type="button"
                      aria-label={`移除 ${destination.label}`}
                      onClick={() => toggleDestination(destination.value)}
                    >
                      <svg
                        width="8"
                        height="8"
                        viewBox="0 0 8 8"
                        fill="none"
                        stroke="currentColor"
                        stroke-linecap="round"
                        aria-hidden="true"
                      >
                        <path d="m.5.5 7 7m0-7-7 7" />
                      </svg>
                    </button>
                  </span>
                )}
              </For>
              <DropdownMenu.Trigger type="button" aria-label="任务结果发送至" class="schedule-destination-trigger">
                <Show when={!destinations().length}>
                  <span>选择发送位置</span>
                </Show>
                <svg
                  width="10"
                  height="10"
                  viewBox="0 0 10 10"
                  fill="none"
                  stroke="currentColor"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="m.75 3 4.25 4 4.25-4" />
                </svg>
              </DropdownMenu.Trigger>
            </div>
            <DropdownMenu.Portal mount={destinationPortal()}>
              <DropdownMenu.Content class="schedule-destination-menu">
                <For each={RESULT_DESTINATIONS}>
                  {(destination) => (
                    <DropdownMenu.CheckboxItem
                      checked={destinations().includes(destination.value)}
                      onChange={() => toggleDestination(destination.value)}
                      closeOnSelect={false}
                    >
                      <span aria-hidden="true" class="schedule-destination-check">
                        {destinations().includes(destination.value) ? "✓" : ""}
                      </span>
                      <span>{destination.label}</span>
                      <Show when={destination.value === "welink"}>
                        <span class="schedule-destination-note">暂未接入</span>
                      </Show>
                    </DropdownMenu.CheckboxItem>
                  )}
                </For>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu>
        </div>
        <div class={rowClass}>
          <FieldLabel text="模型选择" />
          <ScheduleSelect
            label="模型选择"
            options={visibleModels().map((m) => ({
              value: `${m.provider.id}/${m.id}`,
              label: `${m.provider.name} / ${m.name}`,
            }))}
            value={model()}
            onChange={setModel}
          />
        </div>

        <div class={rowClass}>
          <label for="schedule-task-prompt">你希望定时任务做什么？</label>
          <div class="schedule-create-field flex h-[200px] flex-col gap-2 rounded-lg p-[11px]">
            <Show when={attachments().length}>
              <div class="schedule-attachment-list" aria-label="已选附件">
                <For each={attachments()}>
                  {(file) => (
                    <div class="schedule-attachment-card">
                      <img src={fileTypeIconUrl(attachmentName(file))} width={24} height={24} alt="" />
                      <span class="truncate" title={attachmentName(file)}>
                        {attachmentName(file)}
                      </span>
                      <button
                        type="button"
                        aria-label={`移除附件 ${attachmentName(file)}`}
                        onClick={() => setAttachments((current) => current.filter((item) => item !== file))}
                      >
                        <svg
                          aria-hidden="true"
                          width="16"
                          height="16"
                          viewBox="0 0 16 16"
                          fill="none"
                          stroke="currentColor"
                          stroke-linecap="round"
                        >
                          <path d="m3 3 10 10m0-10L3 13" />
                        </svg>
                      </button>
                    </div>
                  )}
                </For>
              </div>
            </Show>
            <textarea
              id="schedule-task-prompt"
              class="min-h-0 flex-1 w-full outline-none resize-none text-[14px] leading-[22px]"
              placeholder="描述任务内容"
              value={prompt()}
              onInput={(e) => setPrompt(e.currentTarget.value)}
            />
            <Show when={platform.openFilePickerDialog}>
              <button
                type="button"
                class="size-4 shrink-0 self-start"
                aria-label="引用本地文件"
                title="引用本地文件"
                onClick={async () => {
                  const files = await platform.openFilePickerDialog?.({ multiple: true })
                  if (files) setAttachments((current) => [...new Set([...current, ...[files].flat()])])
                }}
              >
                <AttachmentIcon />
              </button>
            </Show>
          </div>
        </div>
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
            取消
          </button>
          <button
            type="button"
            class="min-w-[88px] px-4 h-8 text-[14px] rounded-full transition-colors disabled:opacity-50"
            style={{ background: "#0A59F7", color: "#fff" }}
            disabled={!prompt().trim() || submitting()}
            onClick={() => void submit()}
          >
            {submitting() ? (editing() ? "保存中…" : "创建中…") : "保存"}
          </button>
        </div>
      </div>
    </Dialog>
  )
}

export const SCHEDULE_CREATED_TOAST_REGION = "schedule-created"

export function showScheduleCreatedToast() {
  toaster.show(
    ({ toastId }) => (
      <Toast toastId={toastId} data-variant="success" data-schedule-created-toast>
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14">
          <circle cx="7" cy="7" r="7" fill="#2a9b62" />
          <path
            d="m3.7 7 2.1 2.1 4.3-4.3"
            fill="none"
            stroke="#fff"
            stroke-width="1.25"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <Toast.Title>定时任务创建成功</Toast.Title>
      </Toast>
    ),
    { region: SCHEDULE_CREATED_TOAST_REGION },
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
