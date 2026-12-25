import { Button } from "@opencode-ai/ui/button"
import { createSignal } from "solid-js"
import { getDesktopApi } from "../pages/make/lib/electron-api"

export function ToolDiagnostics(props: { callIDs?: string[]; class?: string }) {
  const api = typeof window !== "undefined" ? getDesktopApi() : undefined
  if (api?.toolDiagnosticsEnabled !== true) return null
  const save = api.exportToolDiagnostics
  const [status, setStatus] = createSignal<"idle" | "saving" | "done" | "failed">("idle")

  async function exportPackage() {
    if (!save || status() === "saving") return
    setStatus("saving")
    try {
      const path = await (props.callIDs?.length ? save({ callIDs: props.callIDs }) : save())
      setStatus(path ? "done" : "idle")
    } catch {
      // IPC 异常可能带有路径和请求详情，只显示操作提示。
      setStatus("failed")
    }
  }

  return (
    <section
      class={`flex shrink-0 items-center justify-between gap-3 rounded-lg bg-surface-inset-base px-4 py-3 ${props.class ?? ""}`}
    >
      <div class="min-w-0">
        <h3 class="flex items-center gap-2 text-14-medium text-text-strong">
          工具诊断
          <span class="rounded bg-surface-info-base/20 px-1.5 py-0.5 text-11-regular text-text-interactive-base">
            调试版
          </span>
        </h3>
        <p class="mt-1 text-xs leading-5 text-text-weak">
          复现后请在退出前导出。诊断包包含本次启动以来的工具调用记录、模型和会话标识，分享前请检查。
        </p>
        <div role="status" class="text-xs leading-5 text-text-strong">
          {!save
            ? "当前版本无法导出诊断包。"
            : status() === "failed"
              ? "导出失败，请检查保存位置后重试。"
              : status() === "done"
                ? "诊断包已保存到本地。"
                : ""}
        </div>
      </div>
      <Button
        class="shrink-0"
        variant="secondary"
        icon="download"
        disabled={!save || status() === "saving"}
        onClick={exportPackage}
      >
        {status() === "saving" ? "正在导出…" : "导出完整诊断包"}
      </Button>
    </section>
  )
}
