import { createMemo, createSignal, Show, For, type JSX } from "solid-js"
import { designToolRedactor } from "../utils/design-preview"
import type { ToolCallInfo } from "./tool-call-card"

type FileOpKind = "read" | "write" | "edit"
type FileOpEntry = {
  path: string
  name: string
  ops: FileOpKind[]
  status: "running" | "done" | "error"
}

function classifyOp(name: string): FileOpKind | null {
  const n = name.toLowerCase()
  if (/write|create_file/.test(n)) return "write"
  if (/edit|str_replace/.test(n)) return "edit"
  if (/read|read_file/.test(n)) return "read"
  return null
}

export function deriveFileOps(calls: ToolCallInfo[], redact = designToolRedactor(calls)): FileOpEntry[] {
  const map = new Map<string, FileOpEntry>()
  for (const call of calls) {
    const op = classifyOp(call.name)
    if (!op || !call.filePath) continue
    const existing = map.get(call.filePath)
    if (existing) {
      if (!existing.ops.includes(op)) existing.ops.push(op)
      if (call.status === "error" || call.status === "cancelled" || call.status === "interrupted" || call.status === "unknown") existing.status = "error"
      else if (call.status === "running" && existing.status !== "error") existing.status = "running"
    } else {
      const path = redact(call.filePath)
      map.set(call.filePath, {
        path,
        name: path.split(/[/\\]/).pop() ?? path,
        ops: [op],
        status: call.status === "running" ? "running" : call.status === "done" ? "done" : "error",
      })
    }
  }
  return [...map.values()]
}

function OpBadge(props: { op: FileOpKind }): JSX.Element {
  const cfg = createMemo(() => {
    switch (props.op) {
      case "write": return { label: "W", bg: "rgba(59,130,246,0.1)", color: "#3b82f6" }
      case "edit": return { label: "E", bg: "rgba(168,85,247,0.1)", color: "#a855f7" }
      case "read": return { label: "R", bg: "rgba(107,114,128,0.1)", color: "#6b7280" }
    }
  })
  return (
    <span
      class="inline-flex items-center justify-center w-4 h-4 rounded text-[10px] font-bold"
      style={{ background: cfg().bg, color: cfg().color }}
    >
      {cfg().label}
    </span>
  )
}

const FILE_OPS_MAX_VISIBLE = 3

export function FileOpsSummary(props: { calls: ToolCallInfo[]; redactText?: (text: string) => string }): JSX.Element {
  const entries = createMemo(() => deriveFileOps(props.calls, props.redactText))
  const [expanded, setExpanded] = createSignal(false)
  const hasOverflow = createMemo(() => entries().length > FILE_OPS_MAX_VISIBLE)
  const visibleEntries = createMemo(() =>
    expanded() || !hasOverflow() ? entries() : entries().slice(0, FILE_OPS_MAX_VISIBLE),
  )
  const summary = createMemo(() => {
    let w = 0, e = 0, r = 0
    for (const entry of entries()) {
      for (const op of entry.ops) {
        if (op === "write") w++
        else if (op === "edit") e++
        else if (op === "read") r++
      }
    }
    const parts: string[] = []
    if (w) parts.push(`写入 ${w}`)
    if (e) parts.push(`编辑 ${e}`)
    if (r) parts.push(`读取 ${r}`)
    return parts.join(" · ")
  })

  return (
    <div
      class="mx-3 px-4 py-2 flex flex-col gap-1"
      style={{
        "border-radius": "var(--octo-radius-md)",
        background: "var(--octo-surface-page)",
        border: "1px solid var(--octo-border-default)",
      }}
    >
      <div class="flex items-center gap-1.5 text-[11px]" style={{ color: "var(--octo-text-secondary)" }}>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
          <path d="M2 4h8M2 6h8M2 8h5" stroke="currentColor" stroke-width="1.2" />
        </svg>
        <span>文件操作: {summary()}</span>
        <Show when={hasOverflow()}>
          <button
            type="button"
            title={expanded() ? "收起" : `展开剩余 ${entries().length - FILE_OPS_MAX_VISIBLE} 项`}
            onClick={() => setExpanded(!expanded())}
            style={{
              "margin-left": "auto",
              display: "inline-flex",
              "align-items": "center",
              background: "none",
              border: "none",
              padding: "2px",
              cursor: "pointer",
              color: "var(--octo-text-disabled)",
            }}
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 12 12"
              fill="none"
              style={{ transform: expanded() ? "rotate(-90deg)" : "rotate(90deg)", transition: "transform 0.15s" }}
            >
              <path d="M4 2l4 4-4 4" stroke="currentColor" stroke-width="1.5" fill="none" />
            </svg>
          </button>
        </Show>
      </div>
      <div class="flex flex-col gap-0.5">
        <For each={visibleEntries()}>
          {(entry) => (
            <div class="flex items-center gap-1.5 text-[11px]" title={entry.path}>
              <span class="truncate flex-1 min-w-0" style={{ color: "var(--octo-text-primary)" }}>
                {entry.name}
              </span>
              <div class="flex items-center gap-0.5">
                <For each={entry.ops}>
                  {(op) => <OpBadge op={op} />}
                </For>
              </div>
            </div>
          )}
        </For>
      </div>
    </div>
  )
}
