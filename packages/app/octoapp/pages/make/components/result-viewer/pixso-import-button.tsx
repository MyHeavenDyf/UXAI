// alpha 扩展：把带设计组件关联（data-pixso-*）的原型导入 Pixso 在线设计。
// 主进程：HTML（内联样式）→ code_to_design 生成设计稿 → 带关联的元素替换为真实组件实例 → 回传每个元素的替换结果。
import type { JSX } from "solid-js"
import { createSignal, For, Show } from "solid-js"
import { Portal } from "solid-js/web"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import type { ResultTab } from "./tab-store"

type ImportResult = {
  steps: string[]
  fileUrl: string
  slots: Array<{ slot: string; nodeId: string; name?: string; component?: string }>
  results: Array<{ slot: string; status: string; mainName?: string; error?: string }>
}
type DsmApi = {
  dsmPixsoStatus?: () => Promise<"connected" | "authorizing" | "disconnected">
  dsmPixsoConnect?: () => Promise<unknown>
  dsmPixsoImport?: (input: { htmlPath: string; targetUrl: string }) => Promise<ImportResult>
}
const api = () => (window as unknown as { api?: DsmApi }).api
const TARGET_KEY = "dsm.pixsoTargetUrl"
const STATUS: Record<string, string> = {
  instance: "已替换为组件实例",
  "not-found": "未在设计稿中找到对应图层",
  "no-component": "关联的节点不是组件",
  "import-failed": "组件导入失败",
  "kept-icon-only": "纯图标按钮，组件库没有对应变体，保留原型渲染",
}

/** 原型里有多少个带关联的组件元素；没有时不显示按钮 */
export function pixsoLinkCount(tab: ResultTab) {
  return tab.type === "html" ? (tab.content.match(/data-pixso-node-id=/g) ?? []).length : 0
}

export function PixsoImportButton(props: { tab: ResultTab }): JSX.Element {
  const [open, setOpen] = createSignal(false)
  const [target, setTarget] = createSignal(localStorage.getItem(TARGET_KEY) ?? "")
  const [status, setStatus] = createSignal<string>("")
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal("")
  const [result, setResult] = createSignal<ImportResult>()
  let btn: HTMLButtonElement | undefined
  const refresh = async () => setStatus((await api()?.dsmPixsoStatus?.()) ?? "disconnected")
  const toggle = () => {
    setOpen(!open())
    if (open()) void refresh()
  }
  const connect = async () => {
    await api()?.dsmPixsoConnect?.()
    setStatus("authorizing")
    const timer = setInterval(async () => {
      await refresh()
      if (status() === "connected") clearInterval(timer)
    }, 2000)
    setTimeout(() => clearInterval(timer), 300_000)
  }
  const run = async () => {
    const htmlPath = props.tab.absoluteFilePath || props.tab.filePath
    if (!htmlPath) return setError("找不到原型文件的位置，请先保存原型")
    localStorage.setItem(TARGET_KEY, target().trim())
    setBusy(true)
    setError("")
    setResult(undefined)
    try {
      setResult(await api()!.dsmPixsoImport!({ htmlPath, targetUrl: target().trim() }))
    } catch (err) {
      setError(String((err as Error).message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Show when={api()?.dsmPixsoImport && pixsoLinkCount(props.tab) > 0}>
      <Tooltip placement="top" value="导入 Pixso（带设计组件）" inactive={open()}>
        <button ref={btn} type="button" class="octo-action-btn" classList={{ "octo-dropdown-open": open() }} onClick={toggle}>
          <span>导入 Pixso</span>
        </button>
      </Tooltip>
      <Show when={open()}>
        <Portal mount={document.body}>
          <div
            class="fixed w-[380px] rounded-xl p-4 text-[13px] leading-6"
            style={{
              top: `${(btn?.getBoundingClientRect().bottom ?? 0) + 6}px`,
              left: `${Math.max(12, (btn?.getBoundingClientRect().right ?? 400) - 380)}px`,
              "z-index": 1000,
              background: "#ffffff",
              border: "1px solid #E5E8ED",
              "box-shadow": "0 12px 32px rgba(0,0,0,.16)",
              color: "#313945",
            }}
          >
            <div class="flex items-center justify-between">
              <b class="text-[14px]">导入 Pixso 在线设计</b>
              <button type="button" class="text-[#8a909b]" onClick={() => setOpen(false)} aria-label="关闭">✕</button>
            </div>
            <p class="mt-1 text-[12px] text-[#7b8390]">
              原型中有 {pixsoLinkCount(props.tab)} 个组件带 Pixso 关联，导入后会替换为对应的设计组件实例。
            </p>
            <div class="mt-3 flex items-center gap-2 rounded-lg px-3 py-2 text-[12px]" style={{ background: status() === "connected" ? "#eef8f0" : "#f4f7fc", color: status() === "connected" ? "#32933c" : "#697386" }}>
              <span class="flex-1">{status() === "connected" ? "已连接 Pixso 账号" : status() === "authorizing" ? "正在等待浏览器中的授权…" : "尚未连接 Pixso 账号"}</span>
              <Show when={status() && status() !== "connected"}>
                <button type="button" class="rounded-md border px-2 py-0.5" style={{ "border-color": "#dfe3ea" }} onClick={connect}>连接 Pixso</button>
              </Show>
            </div>
            <label class="mt-3 block text-[12px] text-[#5d6b80]">
              目标 Pixso 文件链接
              <input
                class="mt-1 w-full rounded-md border px-2.5 py-1.5 text-[13px] outline-none"
                style={{ "border-color": "#dfe3ea" }}
                placeholder="https://pixso.cn/app/design/…"
                value={target()}
                onInput={(e) => setTarget(e.currentTarget.value)}
              />
            </label>
            <div class="mt-3 flex justify-end">
              <button
                type="button"
                class="rounded-md px-3 py-1.5 text-white disabled:opacity-50"
                style={{ background: "#0A59F7" }}
                disabled={busy() || !target().trim() || status() !== "connected"}
                onClick={run}
              >
                {busy() ? "导入中…" : "导入"}
              </button>
            </div>
            <Show when={error()}>
              <p class="mt-3 whitespace-pre-wrap rounded-md p-2 text-[12px]" style={{ background: "#fff2f0", color: "#c0392b" }}>{error()}</p>
            </Show>
            <Show when={result()}>
              {(r) => (
                <div class="mt-3 rounded-md p-2 text-[12px]" style={{ background: "#f7f9fc", color: "#5d6b80" }}>
                  <For each={r().steps}>{(step) => <div>{step}</div>}</For>
                  <div class="mt-2 max-h-[160px] overflow-auto">
                    <For each={r().results}>
                      {(item) => {
                        const slot = r().slots.find((s) => s.slot === item.slot)
                        return (
                          <div>
                            {slot?.component ?? slot?.name ?? item.slot}：{STATUS[item.status] ?? item.status}
                            {item.error ? `（${item.error}）` : ""}
                          </div>
                        )
                      }}
                    </For>
                  </div>
                  <a class="mt-2 inline-block text-[#0a59f7]" href={r().fileUrl} target="_blank" rel="noreferrer">在 Pixso 中打开</a>
                </div>
              )}
            </Show>
          </div>
        </Portal>
      </Show>
    </Show>
  )
}
