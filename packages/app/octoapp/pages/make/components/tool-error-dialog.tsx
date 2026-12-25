import { Button } from "@opencode-ai/ui/button"
import { Dialog } from "@opencode-ai/ui/dialog"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { createSignal, For, Show } from "solid-js"
import { ToolDiagnostics } from "../../../components/tool-diagnostics"
import { getDesktopApi } from "../lib/electron-api"
import type { ToolCallInfo } from "./tool-call-card"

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

export function ToolErrorButton(props: { calls: ToolCallInfo[] }) {
  const dialog = useDialog()
  function open() {
    const calls = props.calls.filter((call) => call.status === "error")
    dialog.show(() => <ToolErrorDialog calls={calls} />)
  }
  return (
    <button
      type="button"
      class="shrink-0 cursor-pointer text-xs hover:underline"
      style={{ color: "var(--octo-brand)" }}
      aria-haspopup="dialog"
      onClick={open}
    >
      查看日志
    </button>
  )
}

function ToolErrorDialog(props: { calls: ToolCallInfo[] }) {
  const [status, setStatus] = createSignal<"idle" | "saving" | "done" | "failed">("idle")
  const entries = props.calls.map((call) => {
    const context = [
      call.endedAt && new Date(call.endedAt).toLocaleString("zh-CN", { hour12: false }),
      call.exit !== undefined && `退出码 ${call.exit}`,
      call.callID && `调用 ID ${call.callID}`,
      call.truncated && "输出已截断",
    ]
      .filter(Boolean)
      .join("  ·  ")
    const message = [call.error, call.output !== call.error && call.output].filter(Boolean).join("\n\n")
    return { name: call.name, context, message: redact(message) || "工具未返回具体错误信息。" }
  })

  async function save() {
    if (status() === "saving") return
    setStatus("saving")
    try {
      const log = entries.map((e) => [e.name, e.context, e.message].filter(Boolean).join("\n")).join("\n\n")
      const filename = `octo-tool-errors-${Date.now()}.txt`
      const api = getDesktopApi()
      if (api?.saveFilePicker && api.writeFileBuffer) {
        const path = await api.saveFilePicker({ title: "导出错误日志", defaultPath: filename })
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
    <Dialog title="工具调用错误日志" fit>
      <div
        class="flex flex-col gap-4 overflow-auto px-5 select-text"
        style={{ "max-height": "55vh", "overflow-wrap": "anywhere" }}
      >
        <For each={entries}>
          {(entry) => (
            <section>
              <h3 class="text-sm font-medium text-text-strong">{entry.name}</h3>
              <Show when={entry.context}>
                <div class="mt-1 text-xs text-text-weak">{entry.context}</div>
              </Show>
              <pre class="mt-2 rounded-md bg-surface-inset-base p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-text-strong">
                {entry.message}
              </pre>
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
