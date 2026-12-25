import { createMemo, createSignal, Show, For, type JSX } from "solid-js"
import { ToolLogButton, toolDuration } from "./tool-error-dialog"

export type ToolCallStatus = "running" | "done" | "error"

export type ToolCallInfo = {
  name: string
  status: ToolCallStatus
  callID?: string
  error?: string
  exit?: number
  startedAt?: number
  endedAt?: number
  truncated?: boolean
  input?: Record<string, unknown>
  output?: string
  filePath?: string
  displayName?: string
  /** 仅 MCP 工具有值，卡片据此展示服务名并提供调用详情。 */
  mcp?: { server: string; tool: string }
}

// 服务端把 MCP 工具注册为「服务名_工具名」，服务名里的特殊字符逐个替换成下划线，长度不变。
export function mcpCall(name: string, servers: string[]) {
  const server = servers
    .filter((item) => name.startsWith(item.replace(/[^a-zA-Z0-9_-]/g, "_") + "_"))
    .sort((a, b) => b.length - a.length)[0]
  return server ? { server, tool: name.slice(server.length + 1) } : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function toolCallResult(state: Record<string, unknown>, callID: unknown): Omit<ToolCallInfo, "name"> {
  const metadata = isRecord(state.metadata) ? state.metadata : undefined
  const time = isRecord(state.time) ? state.time : undefined
  const exit = typeof metadata?.exit === "number" ? metadata.exit : undefined
  // MCP 和命令可正常结束，但返回失败标记或非零退出码。
  const failed = state.status === "error" || metadata?.mcpIsError === true || (exit !== undefined && exit !== 0)
  return {
    status: failed ? "error" : state.status === "completed" ? "done" : "running",
    callID: typeof callID === "string" ? callID : undefined,
    error: typeof state.error === "string" ? state.error : undefined,
    exit,
    startedAt: typeof time?.start === "number" ? time.start : undefined,
    endedAt: typeof time?.end === "number" ? time.end : undefined,
    truncated: metadata?.truncated === true,
    output: typeof state.output === "string" ? state.output : undefined,
  }
}

type ToolFamily = "write" | "edit" | "read" | "bash" | "glob" | "grep" | "search" | "task" | "skill" | "mcp" | "other"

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

// MCP 工具名可能含 read、search 等词，先按来源归类，避免显示成「读取」。
function callFamily(call: ToolCallInfo) {
  return call.mcp ? "mcp" : toolFamily(call.name)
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
  mcp: "MCP",
  other: "工具调用",
}

function StatusBadge(props: { status: ToolCallStatus; extraStyle?: JSX.CSSProperties }): JSX.Element {
  const cfg = createMemo(() => {
    switch (props.status) {
      case "done":
        return { bg: "rgba(227, 249, 238, 1)", color: "rgba(0, 205, 94, 1)", label: "完成", pulse: false }
      case "error":
        return { bg: "rgba(0,0,0,0.05)", color: "rgba(0,0,0,0.6)", label: "错误", pulse: false }
      default:
        return { bg: "rgba(10, 89, 247, 0.08)", color: "#0a59f7", label: "运行中", pulse: true }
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

function SingleToolCard(props: { call: ToolCallInfo }): JSX.Element {
  const family = createMemo(() => callFamily(props.call))
  const label = createMemo(() => FAMILY_LABEL[family()])
  const summary = createMemo(() => {
    if (props.call.mcp) return `${props.call.mcp.server} · ${props.call.mcp.tool}`
    const input = props.call.input
    if (!input) return ""
    if (props.call.filePath) return props.call.filePath.split(/[/\\]/).pop() ?? props.call.filePath
    if (typeof input.command === "string") return input.command.length > 60 ? input.command.slice(0, 60) + "…" : input.command
    if (typeof input.pattern === "string") return input.pattern
    if (typeof input.query === "string") return input.query
    
    // 技能调用：优先使用 displayName
    if (props.call.displayName) return props.call.displayName
    if (typeof input.name === "string") return input.name
    
    return ""
  })
  const tooltipText = createMemo(() => {
    const input = props.call.input
    if (props.call.filePath) return props.call.filePath
    if (typeof input?.command === "string") return input.command
    return undefined
  })
  return (
    <div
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
      <Show when={props.call.mcp && toolDuration(props.call)}>
        {(duration) => (
          <span class="shrink-0" style={{ color: "var(--octo-text-secondary)" }}>
            {duration()}
          </span>
        )}
      </Show>
      <StatusBadge status={props.call.status} extraStyle={{ "margin-left": "auto" }} />
      <Show when={props.call.mcp || props.call.status === "error"}>
        <ToolLogButton calls={[props.call]} />
      </Show>
    </div>
  )
}

type GroupedToolCalls = {
  family: ToolFamily
  calls: ToolCallInfo[]
}

function groupByFamily(calls: ToolCallInfo[]): GroupedToolCalls[] {
  const groups: GroupedToolCalls[] = []
  for (const call of calls) {
    const f = callFamily(call)
    const last = groups[groups.length - 1]
    if (last && last.family === f) {
      last.calls.push(call)
    } else {
      groups.push({ family: f, calls: [call] })
    }
  }
  return groups
}

function ToolGroupCard(props: { group: GroupedToolCalls }): JSX.Element {
  const isSingle = createMemo(() => props.group.calls.length === 1)
  const [open, setOpen] = createSignal(false)

  const allDone = createMemo(() => props.group.calls.every((c) => c.status === "done"))
  const hasError = createMemo(() => props.group.calls.some((c) => c.status === "error"))
  const overallStatus = createMemo((): ToolCallStatus => {
    if (hasError()) return "error"
    if (allDone()) return "done"
    return "running"
  })

  const label = createMemo(() => FAMILY_LABEL[props.group.family])

  return (
    <Show
      when={isSingle()}
      fallback={
        <div
          class="mx-3"
          style={{ "border-radius": "var(--octo-radius-md)" }}
        >
          <div
            class="flex items-center gap-2 pr-4 text-xs"
            style={{
              background: "var(--octo-surface-page)",
              border: "1px solid var(--octo-border-default)",
              "border-radius": "var(--octo-radius-md)",
            }}
          >
            <button
              type="button"
              aria-expanded={open()}
              onClick={() => setOpen(!open())}
              class="flex flex-1 items-center gap-2 py-2 pl-4 text-left"
            >
              <span style={{ color: "var(--octo-text-secondary)" }}>{label()}</span>
              <span style={{ color: "var(--octo-text-primary)" }}>x{props.group.calls.length}</span>
              <span class="flex-1" />
              <StatusBadge status={overallStatus()} />
              <svg
                width="12" height="12" viewBox="0 0 12 12" fill="none"
                style={{ transform: open() ? "rotate(90deg)" : "rotate(0deg)", transition: "transform 0.15s", color: "var(--octo-text-disabled)" }}
              >
                <path d="M4 2l4 4-4 4" stroke="currentColor" stroke-width="1.5" fill="none" />
              </svg>
            </button>
            <Show when={props.group.family === "mcp" || hasError()}>
              <ToolLogButton calls={props.group.calls} />
            </Show>
          </div>
          <Show when={open()}>
            <div class="mt-2 flex flex-col gap-2">
              <For each={props.group.calls}>
                {(call) => <SingleToolCard call={call} />}
              </For>
            </div>
          </Show>
        </div>
      }
    >
      <SingleToolCard call={props.group.calls[0]} />
    </Show>
  )
}

export function ToolCallGroupCard(props: { calls: ToolCallInfo[] }): JSX.Element {
  const groups = createMemo(() => groupByFamily(props.calls))
  return (
    <div class="flex flex-col" style={{ gap: "8px" }}>
      <For each={groups()}>
        {(group) => <ToolGroupCard group={group} />}
      </For>
    </div>
  )
}
