import { Button } from "@opencode-ai/ui/button"
import { Dialog } from "@opencode-ai/ui/dialog"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { createSignal, For, Show } from "solid-js"
import { ToolDiagnostics } from "../../../components/tool-diagnostics"
import { getDesktopApi } from "../lib/electron-api"
import { DESIGN_DATA_TOOL, redactDesignPaths, redactDesignText } from "../utils/design-preview"
import type { ToolCallInfo } from "./tool-call-card"

type Entry = { name: string; context: string; blocks: { label?: string; text: string }[] }

const STATUS_LABEL = { running: "运行中", done: "已完成", error: "失败" }
const SECRET_KEY =
  /(?:password|passwd|token|secret|authorization|cookie|(?:api|access|private)[_-]?key|密码|密钥|令牌)$/i

// 保留换行和堆栈，预览、导出共用同一份脱敏文本。
function redact(text: string) {
  return text
    .replace(/((?:authorization|cookie)["']?\s*[:=]\s*)[^\r\n]*/gi, "$1***")
    .replace(/(\bbearer\s+)[\w.~+/=-]+/gi, "$1***")
    .replace(
      /((?:password|passwd|token|secret|api[_-]?key|access[_-]?key|private[_-]?key|密码|密钥|令牌)["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;&}\]]+)/gi,
      "$1***",
    )
    .replace(/\b(?:sk|pk|rk|ghp|gho|github_pat|xoxb|xoxp)[-_][\w-]{8,}\b/g, "***")
}

// 按字段脱敏再转成文本。先转文本会给内层引号加转义，嵌在字符串里的凭据就匹配不到了。
function mask(value: unknown): unknown {
  if (typeof value === "string") return redact(value)
  if (Array.isArray(value)) return value.map(mask)
  if (typeof value !== "object" || value === null) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      SECRET_KEY.test(key) && item !== null && typeof item !== "object" ? "***" : mask(item),
    ]),
  )
}

function format(text: string) {
  if (!/^\s*[[{]/.test(text)) return redact(text)
  try {
    return JSON.stringify(mask(JSON.parse(text)), null, 2)
  } catch {
    // 被截断的 JSON 解析不了，按普通文本展示。
    return redact(text)
  }
}

export function toolDuration(call: ToolCallInfo) {
  if (call.startedAt === undefined || call.endedAt === undefined) return ""
  const ms = call.endedAt - call.startedAt
  return ms < 1000 ? `${ms} 毫秒` : `${(ms / 1000).toFixed(1)} 秒`
}

function errorText(call: ToolCallInfo) {
  return [call.error, call.output !== call.error && call.output].filter(Boolean).join("\n\n")
}

function displayText(call: ToolCallInfo, text: string) {
  if (call.name === "read") return redactDesignPaths(text)
  return call.name === DESIGN_DATA_TOOL ? redactDesignText(text, call.input) : text
}

function localTime(value: number | undefined) {
  return value && new Date(value).toLocaleString("zh-CN", { hour12: false })
}

function errorEntry(call: ToolCallInfo): Entry {
  return {
    name: call.name,
    context: [
      localTime(call.endedAt),
      call.exit !== undefined && `退出码 ${call.exit}`,
      call.callID && `调用 ID ${call.callID}`,
      call.truncated && "输出已截断",
    ]
      .filter(Boolean)
      .join("  ·  "),
    blocks: [{ text: displayText(call, redact(errorText(call))) || "工具未返回具体错误信息。" }],
  }
}

function mcpResult(call: ToolCallInfo) {
  if (call.status === "error") return { label: "错误", text: displayText(call, format(errorText(call))) || "MCP 未返回具体错误信息。" }
  if (call.status === "running") return { label: "返回", text: "调用还没结束，完成后重新打开可查看返回内容。" }
  return { label: "返回", text: displayText(call, format(call.output ?? "")) || "MCP 没有返回文本内容。" }
}

function mcpEntry(call: ToolCallInfo): Entry {
  return {
    name: call.mcp ? `${call.mcp.server} · ${call.mcp.tool}` : call.name,
    context: [
      STATUS_LABEL[call.status],
      toolDuration(call) && `耗时 ${toolDuration(call)}`,
      localTime(call.startedAt),
      call.callID && `调用 ID ${call.callID}`,
      call.truncated && "返回内容已截断",
    ]
      .filter(Boolean)
      .join("  ·  "),
    blocks: [
      {
        label: "入参",
        text: Object.keys(call.input ?? {}).length ? displayText(call, JSON.stringify(mask(call.input), null, 2)) : "没有入参。",
      },
      mcpResult(call),
    ],
  }
}

/** MCP 调用可查看全部入参与返回，其他工具只查看失败日志。同一组卡片的来源一致。 */
export function ToolLogButton(props: { calls: ToolCallInfo[] }) {
  const dialog = useDialog()
  const mcp = () => props.calls.some((call) => call.mcp)
  function open() {
    const details = mcp()
    const calls = details ? props.calls : props.calls.filter((call) => call.status === "error")
    dialog.show(() => <ToolLogDialog calls={calls} mcp={details} />)
  }
  return (
    <button
      type="button"
      class="shrink-0 cursor-pointer text-xs hover:underline"
      style={{ color: "var(--octo-brand)" }}
      aria-haspopup="dialog"
      onClick={open}
    >
      {mcp() ? "查看详情" : "查看日志"}
    </button>
  )
}

function LogBlock(props: { label?: string; text: string }) {
  const long = () => !!props.label && (props.text.length > 1200 || props.text.split("\n").length > 12)
  const [open, setOpen] = createSignal(false)
  const [copied, setCopied] = createSignal<"idle" | "done" | "failed">("idle")

  function copy() {
    void navigator.clipboard.writeText(props.text).then(
      () => setCopied("done"),
      () => setCopied("failed"),
    )
  }

  return (
    <div class="mt-2">
      <Show when={props.label}>
        <div class="flex items-center gap-3 text-xs">
          <span class="flex-1 font-medium text-text-base">{props.label}</span>
          <Show when={long()}>
            <button
              type="button"
              class="cursor-pointer text-text-weak hover:underline"
              aria-expanded={open()}
              onClick={() => setOpen(!open())}
            >
              {open() ? "收起" : "展开全部"}
            </button>
          </Show>
          <button type="button" class="cursor-pointer text-text-weak hover:underline" onClick={copy}>
            {copied() === "done" ? "已复制" : copied() === "failed" ? "复制失败" : "复制"}
          </button>
        </div>
      </Show>
      <pre
        class="mt-1 overflow-auto rounded-md bg-surface-inset-base p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-text-strong"
        style={{ "max-height": long() && !open() ? "220px" : undefined }}
      >
        {props.text}
      </pre>
    </div>
  )
}

function ToolLogDialog(props: { calls: ToolCallInfo[]; mcp: boolean }) {
  const [status, setStatus] = createSignal<"idle" | "saving" | "done" | "failed">("idle")
  const entries = props.calls.map(props.mcp ? mcpEntry : errorEntry)

  async function save() {
    if (status() === "saving") return
    setStatus("saving")
    try {
      const log = entries
        .map((entry) =>
          [
            entry.name,
            entry.context,
            ...entry.blocks.map((block) => (block.label ? `【${block.label}】\n${block.text}` : block.text)),
          ]
            .filter(Boolean)
            .join("\n"),
        )
        .join("\n\n")
      const filename = `${props.mcp ? "octo-mcp-calls" : "octo-tool-errors"}-${Date.now()}.txt`
      const api = getDesktopApi()
      if (api?.saveFilePicker && api.writeFileBuffer) {
        const path = await api.saveFilePicker({
          title: props.mcp ? "导出 MCP 调用日志" : "导出错误日志",
          defaultPath: filename,
        })
        if (!path) {
          setStatus("idle")
          return
        }
        await api.writeFileBuffer(path, new TextEncoder().encode(log).buffer)
      } else {
        const url = URL.createObjectURL(new Blob([log], { type: "text/plain;charset=utf-8" }))
        const link = document.createElement("a")
        link.href = url
        link.download = filename
        try {
          link.click()
        } finally {
          setTimeout(() => URL.revokeObjectURL(url), 1000)
        }
      }
      setStatus("done")
    } catch {
      setStatus("failed")
    }
  }

  return (
    <Dialog title={props.mcp ? "MCP 调用详情" : "工具调用错误日志"} fit>
      <div
        class="flex flex-col gap-4 overflow-auto px-5 select-text"
        style={{ "max-height": props.mcp ? "65vh" : "55vh", "overflow-wrap": "anywhere" }}
      >
        <For each={entries}>
          {(entry) => (
            <section>
              <h3 class="text-sm font-medium text-text-strong">{entry.name}</h3>
              <Show when={entry.context}>
                <div class="mt-1 text-xs text-text-weak">{entry.context}</div>
              </Show>
              <For each={entry.blocks}>{(block) => <LogBlock label={block.label} text={block.text} />}</For>
            </section>
          )}
        </For>
      </div>
      <div class="flex shrink-0 items-center justify-between gap-3 px-5 py-4">
        <span role="status" class="text-xs text-text-weak">
          {status() === "failed"
            ? "导出失败，请检查保存位置后重试。"
            : status() === "done"
              ? "日志已导出。"
              : "分享前请检查日志中是否含有敏感信息。"}
        </span>
        <Button variant="primary" icon="download" disabled={status() === "saving"} onClick={save}>
          {status() === "saving" ? "导出中…" : "导出日志"}
        </Button>
      </div>
      <ToolDiagnostics class="mx-5 mb-4" callIDs={props.calls.flatMap((call) => (call.callID ? [call.callID] : []))} />
    </Dialog>
  )
}
