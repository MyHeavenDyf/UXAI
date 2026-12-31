import { createMemo, createRoot, createSignal, For, Index, onCleanup, Show, type JSX } from "solid-js"
import { designToolRedactor } from "../utils/design-preview"
import type { ToolCallStatus } from "../utils/tool-interruption"

export type { ToolCallStatus }

export type ToolCallInfo = {
  /** 原始工具调用 part 的稳定身份（优先 part.id / callID），分组与渲染复用都依赖它。 */
  id: string
  name: string
  status: ToolCallStatus
  input?: Record<string, unknown>
  output?: string
  filePath?: string
  displayName?: string
  error?: string
  exitCode?: number
}

type ToolFamily = "write" | "edit" | "read" | "bash" | "glob" | "grep" | "search" | "task" | "skill" | "other"

export function toolFamily(name: string): ToolFamily {
  const n = name.toLowerCase()
  if (/write|create_file/.test(n)) return "write"
  if (/edit|str_replace/.test(n)) return "edit"
  if (/read|read_file/.test(n)) return "read"
  if (/bash|shell/.test(n)) return "bash"
  if (/glob|list/.test(n)) return "glob"
  if (/grep/.test(n)) return "grep"
  if (/search|websearch|web_search/.test(n)) return "search"
  if (/task/.test(n)) return "task"
  if (/skill/.test(n)) return "skill"
  return "other"
}

const FAMILY_LABEL: Record<ToolFamily, string> = {
  write: "写入",
  edit: "编辑",
  read: "读取",
  bash: "执行命令",
  glob: "搜索文件",
  grep: "搜索内容",
  search: "网络搜索",
  task: "子任务",
  skill: "调用技能",
  other: "工具调用",
}

export type ToolGroupTone = "running" | "done" | "warning" | "danger" | "muted"

export type ToolGroupStatus = {
  label: string
  tone: ToolGroupTone
  pulse: boolean
}

/**
 * 工具分组的执行统计。单个工具失败不能覆盖整组状态：
 * 仍在运行优先体现运行中，混合成功/失败使用轻量 warning。
 */
export function toolGroupStatus(calls: readonly ToolCallInfo[]): ToolGroupStatus {
  let done = 0
  let error = 0
  let running = 0
  let cancelled = 0
  let interrupted = 0
  let unknown = 0
  for (const call of calls) {
    if (call.status === "done") done++
    else if (call.status === "error") error++
    else if (call.status === "cancelled") cancelled++
    else if (call.status === "interrupted") interrupted++
    else if (call.status === "unknown") unknown++
    else running++
  }
  const failures = [
    error > 0 ? `${error} 失败` : "",
    interrupted > 0 ? `${interrupted} 已中断` : "",
    unknown > 0 ? `${unknown} 结果未确认` : "",
    cancelled > 0 ? `${cancelled} 已取消` : "",
  ]
    .filter(Boolean)
    .join(" · ")
  if (running > 0) return { label: failures ? `运行中 · ${failures}` : "运行中", tone: "running", pulse: true }
  if ((error > 0 || interrupted > 0 || unknown > 0) && done > 0) {
    return { label: `${done} 成功 · ${failures}`, tone: "warning", pulse: false }
  }
  if (error > 0) return { label: failures, tone: "danger", pulse: false }
  if (interrupted > 0 || unknown > 0) return { label: failures, tone: "warning", pulse: false }
  if (cancelled > 0 && done > 0) return { label: `${done} 成功 · ${failures}`, tone: "muted", pulse: false }
  if (cancelled > 0) return { label: failures, tone: "muted", pulse: false }
  if (done > 0) return { label: `${done} 成功`, tone: "done", pulse: false }
  return { label: "运行中", tone: "running", pulse: true }
}

function StatusBadge(props: { status: ToolCallStatus; extraStyle?: JSX.CSSProperties }): JSX.Element {
  const cfg = createMemo(() => {
    switch (props.status) {
      case "running":
        return { bg: "rgba(10, 89, 247, 0.08)", color: "#0a59f7", label: "运行中", pulse: true }
      case "done":
        return { bg: "rgba(227, 249, 238, 1)", color: "rgba(0, 205, 94, 1)", label: "完成", pulse: false }
      case "cancelled":
        return { bg: "rgba(0,0,0,0.05)", color: "rgba(0,0,0,0.6)", label: "已取消", pulse: false }
      case "interrupted":
        return { bg: "rgba(234,179,8,0.12)", color: "#a16207", label: "已中断", pulse: false }
      case "unknown":
        return { bg: "rgba(234,179,8,0.12)", color: "#a16207", label: "结果未确认", pulse: false }
      case "error":
        return { bg: "rgba(0,0,0,0.05)", color: "rgba(0,0,0,0.6)", label: "错误", pulse: false }
    }
  })
  return (
    <span
      class="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium"
      style={{ background: cfg().bg, color: cfg().color, "border-radius": "4px", ...props.extraStyle }}
    >
      {cfg().pulse && (
        <span class="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: cfg().color }} />
      )}
      {cfg().label}
    </span>
  )
}

function GroupStatusBadge(props: { calls: readonly ToolCallInfo[] }): JSX.Element {
  const cfg = createMemo(() => toolGroupStatus(props.calls))
  const style = createMemo(() => {
    switch (cfg().tone) {
      case "running":
        return { background: "rgba(59,130,246,0.1)", color: "#3b82f6" }
      case "done":
        return { background: "rgba(227, 249, 238, 1)", color: "rgba(0, 205, 94, 1)" }
      case "warning":
        return { background: "rgba(234,179,8,0.12)", color: "#a16207" }
      case "danger":
        return { background: "rgba(239,68,68,0.08)", color: "#dc2626" }
      case "muted":
        return { background: "rgba(156,163,175,0.1)", color: "#6b7280" }
    }
  })
  return (
    <span
      class="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium"
      style={{ background: style().background, color: style().color, "border-radius": "4px" }}
    >
      {cfg().pulse && (
        <span class="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: style().color }} />
      )}
      {cfg().label}
    </span>
  )
}

type RedactText = (text: string) => string

function SingleToolCard(props: { call: () => ToolCallInfo; redactText: RedactText }): JSX.Element {
  const family = createMemo(() => toolFamily(props.call().name))
  const label = createMemo(() => FAMILY_LABEL[family()])
  // 脱敏后再取文件名或截断命令，悬浮提示也使用同一份文本。
  const detail = createMemo(() => {
    const call = props.call()
    const text = call.filePath || call.input?.command
    return typeof text === "string" ? props.redactText(text) : undefined
  })
  const missingFile = createMemo(() => {
    const call = props.call()
    if (call.status !== "error" || call.name !== "read" || typeof call.error !== "string") return undefined
    if (!/^file not found[:：]/i.test(call.error)) return undefined
    const summary = props.redactText(call.error).split("\n")[0]
    return summary.startsWith("未找到设计") ? summary : undefined
  })
  const summary = createMemo(() => {
    const missing = missingFile()
    if (missing) return missing
    const call = props.call()
    const text = detail()
    if (text && call.filePath) return text.split(/[/\\]/).pop()
    if (text) return text.length > 60 ? text.slice(0, 60) + "…" : text
    const value = [call.input?.pattern, call.input?.query, call.displayName, call.input?.name]
      .find((item) => typeof item === "string")
    return value ? props.redactText(value) : ""
  })
  const tooltipText = createMemo(() => {
    const exit =
      props.call().status === "error" && props.call().exitCode !== undefined
        ? `退出码 ${props.call().exitCode}`
        : undefined
    return [detail(), exit].filter(Boolean).join("\n") || undefined
  })
  return (
    <div
      data-tool-call-id={props.call().id}
      class="mx-3 px-4 py-2 flex items-center gap-2 text-xs"
      style={{
        "border-radius": "var(--octo-radius-md)",
        background: "var(--octo-surface-page)",
        border: "1px solid var(--octo-border-default)",
      }}
      title={tooltipText()}
    >
      <span style={{ color: "var(--octo-text-secondary)" }}>{label()}</span>
      <Show when={summary()}>
        <span class="truncate flex-1 min-w-0" style={{ color: "var(--octo-text-primary)" }}>
          {summary()}
        </span>
      </Show>
      <StatusBadge status={props.call().status} extraStyle={{ "margin-left": "auto" }} />
    </div>
  )
}

type GroupedToolCalls = {
  key: string
  family: ToolFamily
  calls: ToolCallInfo[]
}

function groupByFamily(calls: ToolCallInfo[]): GroupedToolCalls[] {
  const groups: GroupedToolCalls[] = []
  for (const call of calls) {
    const f = toolFamily(call.name)
    const last = groups[groups.length - 1]
    if (last && last.family === f) {
      last.calls.push(call)
    } else {
      // 分组身份 = family + 该组首个稳定工具调用 id：不连续的同类型分组天然独立，
      // 追加调用/状态更新不会改变已有分组身份。
      groups.push({ key: `${f}:${call.id}`, family: f, calls: [call] })
    }
  }
  return groups
}

function ToolGroupCard(props: {
  group: GroupedToolCalls
  redactText: RedactText
  expandedGroups?: Record<string, boolean>
  onGroupToggle?: (key: string, open: boolean) => void
}): JSX.Element {
  const isSingle = createMemo(() => props.group.calls.length === 1)
  const [localOpen, setLocalOpen] = createSignal(false)
  const open = () => {
    if (props.expandedGroups) return props.expandedGroups[props.group.key] ?? false
    return localOpen()
  }
  const toggle = () => {
    const next = !open()
    if (props.onGroupToggle) props.onGroupToggle(props.group.key, next)
    else setLocalOpen(next)
  }

  const label = createMemo(() => FAMILY_LABEL[props.group.family])

  return (
    <Show
      when={isSingle()}
      fallback={
        <div
          class="mx-3"
          data-tool-group-key={props.group.key}
          style={{ "border-radius": "var(--octo-radius-md)" }}
        >
          <button
            type="button"
            data-tool-group-toggle
            onClick={toggle}
            aria-expanded={open()}
            class="w-full px-4 py-2 flex items-center gap-2 text-xs text-left"
            style={{
              background: "var(--octo-surface-page)",
              border: "1px solid var(--octo-border-default)",
              "border-radius": "var(--octo-radius-md)",
            }}
          >
            <span style={{ color: "var(--octo-text-secondary)" }}>{label()}</span>
            <span style={{ color: "var(--octo-text-primary)" }}>x{props.group.calls.length}</span>
            <span class="flex-1" />
            <GroupStatusBadge calls={props.group.calls} />
            <svg
              width="12" height="12" viewBox="0 0 12 12" fill="none"
              style={{ transform: open() ? "rotate(90deg)" : "rotate(0deg)", transition: "transform 0.15s", color: "var(--octo-text-disabled)" }}
            >
              <path d="M4 2l4 4-4 4" stroke="currentColor" stroke-width="1.5" fill="none" />
            </svg>
          </button>
          <Show when={open()}>
            <div class="mt-2 flex flex-col gap-2">
              {/* Index 按位置复用 DOM 节点：调用对象更新/追加时不会重建已展开的条目 */}
              <Index each={props.group.calls}>
                {(call) => <SingleToolCard call={call} redactText={props.redactText} />}
              </Index>
            </div>
          </Show>
        </div>
      }
    >
      <Index each={props.group.calls}>
        {(call) => <SingleToolCard call={call} redactText={props.redactText} />}
      </Index>
    </Show>
  )
}

export function ToolCallGroupCard(props: {
  calls: ToolCallInfo[]
  redactText?: RedactText
  expandedGroups?: Record<string, boolean>
  onGroupToggle?: (key: string, open: boolean) => void
}): JSX.Element {
  const specs = createMemo(() => groupByFamily(props.calls))
  const redact = createMemo(() => props.redactText ?? designToolRedactor(props.calls))
  const specsByKey = createMemo(() => new Map(specs().map((spec) => [spec.key, spec])))
  // 稳定分组对象 + 独立响应式数据：同一 key 的分组只创建一次，工具状态/新增调用
  // 只更新该分组自己的 calls，<For> 不会重挂载分组组件、丢失展开状态。
  const views = new Map<string, { group: GroupedToolCalls; dispose: () => void }>()
  const groups = createMemo(() => {
    const currentSpecs = specs()
    const activeKeys = new Set(currentSpecs.map((spec) => spec.key))
    for (const [key, view] of views) {
      if (activeKeys.has(key)) continue
      view.dispose()
      views.delete(key)
    }
    return currentSpecs.map((spec) => {
      const existing = views.get(spec.key)
      if (existing) return existing.group
      const view = createRoot((dispose) => {
        const current = createMemo(() => specsByKey().get(spec.key) ?? spec)
        const group: GroupedToolCalls = {
          get key() { return spec.key },
          get family() { return current().family },
          get calls() { return current().calls },
        }
        return { group, dispose }
      })
      views.set(spec.key, view)
      return view.group
    })
  })
  onCleanup(() => {
    for (const view of views.values()) view.dispose()
    views.clear()
  })
  return (
    <div class="flex flex-col" style={{ gap: "8px" }}>
      <For each={groups()}>
        {(group) => (
          <ToolGroupCard
            group={group}
            redactText={redact()}
            expandedGroups={props.expandedGroups}
            onGroupToggle={props.onGroupToggle}
          />
        )}
      </For>
    </div>
  )
}
