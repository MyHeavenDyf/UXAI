import { type Component, createMemo, createSignal, For, Show } from "solid-js"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Dialog } from "@opencode-ai/ui/dialog"
import { useGlobalSDK } from "@/context/global-sdk"
import { useModels } from "@/context/models"
import { showToast } from "@opencode-ai/ui/toast"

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

const inputStyle = "w-full px-3 py-2 text-xs rounded-lg border border-black/10 outline-none focus:border-[#0A59F7] transition-colors"
const rowClass = "grid grid-cols-[auto_minmax(0,1fr)] gap-4 items-start"
const labelClass = "text-xs pt-[9px] select-none whitespace-nowrap"
const labelStyle = { color: "rgba(0,0,0,0.6)", "line-height": "20px" } as const

function FieldLabel(props: { text: string; required?: boolean }) {
  return (
    <span class={labelClass} style={labelStyle}>
      {props.text}
      <Show when={props.required}>
        <span style={{ color: "#DC2626", "margin-left": "2px" }}>*</span>
      </Show>
    </span>
  )
}

export const ScheduleCreateDialog: Component<{ directory: string; onCreated: () => void }> = (props) => {
  const dialog = useDialog()
  const globalSDK = useGlobalSDK()
  const models = useModels()
  const [kind, setKind] = createSignal<(typeof KINDS)[number]["value"]>("weekly")
  const [name, setName] = createSignal("")
  const [prompt, setPrompt] = createSignal("")
  const [model, setModel] = createSignal("")
  const [time, setTime] = createSignal("09:30")
  const [days, setDays] = createSignal<number[]>([1])
  const [day, setDay] = createSignal(15)
  const [runAt, setRunAt] = createSignal("")
  const [seconds, setSeconds] = createSignal(3600)
  const [expr, setExpr] = createSignal("*/30 * * * *")
  const [submitting, setSubmitting] = createSignal(false)
  const [error, setError] = createSignal("")

  // 可见模型列表(与默认模型选择弹窗同源);空值 = 使用默认模型
  const visibleModels = createMemo(() =>
    models.list().filter((m) => models.visible({ modelID: m.id, providerID: m.provider.id })),
  )

  const toggleDay = (value: number) => {
    setDays((prev) => (prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value].sort((a, b) => a - b)))
  }

  const submit = async () => {
    if (!prompt().trim() || submitting()) return
    setSubmitting(true)
    setError("")
    const [providerID, modelID] = model() ? model().split("/") : [undefined, undefined]
    const payload = {
      name: name().trim() || undefined,
      prompt: prompt().trim(),
      schedule_kind: kind(),
      ...(providerID && modelID ? { model: { providerID, modelID } } : {}),
      ...(kind() === "daily" || kind() === "weekly" || kind() === "monthly" ? { time: time() } : {}),
      ...(kind() === "weekly" ? { days: days() } : {}),
      ...(kind() === "monthly" ? { day: day() } : {}),
      ...(kind() === "once" && runAt() ? { run_at: new Date(runAt()).toISOString() } : {}),
      ...(kind() === "interval" ? { seconds: seconds() } : {}),
      ...(kind() === "cron" ? { expr: expr().trim() } : {}),
    }
    const client = globalSDK.createClient({ directory: props.directory })
    const result = await client.schedule.create({ scheduleCreatePayload: payload }).catch(() => undefined)
    setSubmitting(false)
    const err = (result as { error?: { message?: string } } | undefined)?.error
    if (err) {
      setError(err.message ?? "创建失败,请检查填写内容")
      return
    }
    showToast({ title: "定时任务已创建" })
    props.onCreated()
    dialog.close()
  }

  return (
    <Dialog title="新建定时任务">
      <div class="w-full flex flex-col gap-4 px-1 py-1">
        <div class={rowClass}>
          <FieldLabel text="任务名称" />
          <input class={inputStyle} placeholder="例如:每周构建检查" value={name()} onInput={(e) => setName(e.currentTarget.value)} />
        </div>

        <div class={rowClass}>
          <FieldLabel text="你希望定时任务做什么" required />
          <textarea
            class={`${inputStyle} h-[72px] resize-none`}
            placeholder="描述任务内容。到点在无人值守的新会话中运行,请写清楚:路径、命令、汇报什么"
            value={prompt()}
            onInput={(e) => setPrompt(e.currentTarget.value)}
          />
        </div>

        <div class={rowClass}>
          <FieldLabel text="模型选择" />
          <select class={inputStyle} value={model()} onChange={(e) => setModel(e.currentTarget.value)}>
            <option value="">默认模型</option>
            <For each={visibleModels()}>
              {(m) => <option value={`${m.provider.id}/${m.id}`}>{m.provider.name} / {m.name}</option>}
            </For>
          </select>
        </div>

        <div class={rowClass}>
          <FieldLabel text="重复频率" required />
          <div class="flex gap-1.5 flex-wrap pt-[2px]">
            <For each={KINDS}>
              {(item) => (
                <button
                  type="button"
                  class="px-3 h-[30px] text-xs rounded-lg transition-colors"
                  style={{
                    background: kind() === item.value ? "#0A59F7" : "rgba(0,0,0,0.04)",
                    color: kind() === item.value ? "#ffffff" : "rgba(0,0,0,0.7)",
                    "font-weight": kind() === item.value ? 500 : 400,
                  }}
                  onClick={() => setKind(item.value)}
                >
                  {item.label}
                </button>
              )}
            </For>
          </div>
        </div>

        <Show when={kind() === "daily" || kind() === "weekly" || kind() === "monthly"}>
          <div class={rowClass}>
            <FieldLabel text="执行时间" required />
            <div class="flex items-center gap-2">
              <input type="time" class={inputStyle} value={time()} onInput={(e) => setTime(e.currentTarget.value)} />
              <span class="text-xs shrink-0" style={labelStyle}>
                本地时区
              </span>
            </div>
          </div>
        </Show>

        <Show when={kind() === "weekly"}>
          <div class={rowClass}>
            <FieldLabel text="星期" required />
            <div class="flex gap-1.5 pt-[2px]">
              <For each={[1, 2, 3, 4, 5, 6, 7]}>
                {(value) => (
                  <button
                    type="button"
                    class="size-[30px] text-xs rounded-lg transition-colors"
                    style={{
                      background: days().includes(value) ? "#0A59F7" : "rgba(0,0,0,0.04)",
                      color: days().includes(value) ? "#ffffff" : "rgba(0,0,0,0.7)",
                      "font-weight": days().includes(value) ? 500 : 400,
                    }}
                    onClick={() => toggleDay(value)}
                  >
                    {DAY_LABELS[value - 1]}
                  </button>
                )}
              </For>
            </div>
          </div>
        </Show>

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
              <input type="datetime-local" class={inputStyle} value={runAt()} onInput={(e) => setRunAt(e.currentTarget.value)} />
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
            <input class={inputStyle} placeholder="分 时 日 月 周" value={expr()} onInput={(e) => setExpr(e.currentTarget.value)} />
          </div>
        </Show>

        <Show when={error()}>
          <div class="text-xs rounded-lg px-3 py-2" style={{ background: "rgba(220, 38, 38, 0.06)", color: "#DC2626" }}>
            {error()}
          </div>
        </Show>

        <div class="flex justify-end gap-2 pt-1">
          <button type="button" class="px-3 h-[30px] text-xs rounded-lg" style={{ background: "rgba(0,0,0,0.04)" }} onClick={() => dialog.close()}>
            取消
          </button>
          <button
            type="button"
            class="px-3 h-[30px] text-xs font-medium rounded-lg transition-colors disabled:opacity-50"
            style={{ background: "#0A59F7", color: "#fff" }}
            disabled={!prompt().trim() || submitting()}
            onClick={() => void submit()}
          >
            {submitting() ? "创建中…" : "创建任务"}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
