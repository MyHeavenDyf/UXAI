// 通用能力：结果页外部动作（配置见桌面端 result-actions.ts）。按配置显示按钮，点了弹出平台网页；
// 网页通过 octo:result:get 要当前原型（单文件 HTML），自己处理（例如设计系统平台的「导入 Pixso」）。不含业务逻辑。
import type { JSX } from "solid-js"
import { createResource, createSignal, For, Show } from "solid-js"
import { Portal } from "solid-js/web"
import { Tooltip } from "@opencode-ai/ui/tooltip"
import { EmbeddedPage } from "../../../../components/embedded-page"
import type { ResultTab } from "./tab-store"

type Action = { id: string; label: string; tooltip?: string; url: string; types?: string[]; match?: string; width?: number; height?: number }
type Api = { resultActions?: () => Promise<Action[]>; inlineResultHtml?: (htmlPath: string) => Promise<string> }
const api = () => (window as unknown as { api?: Api }).api

// 配置只在启动时读一次（改配置后重启 Octo 生效）
let cached: Promise<Action[]> | undefined
const loadActions = () => (cached ??= api()?.resultActions?.().catch(() => []) ?? Promise.resolve([]))

const applies = (a: Action, tab: ResultTab) => {
  if (!(a.types ?? ["html"]).includes(tab.type)) return false
  if (!a.match) return true
  try {
    return new RegExp(a.match).test(tab.content)
  } catch {
    return false
  }
}

export function ResultExternalActions(props: { tab: ResultTab }): JSX.Element {
  const [actions] = createResource(loadActions)
  const [open, setOpen] = createSignal<Action>()
  const shown = () => (actions() ?? []).filter((a) => applies(a, props.tab))

  /** 当前结果：HTML 有文件时内联本地样式表成单文件，否则用内容本身 */
  const currentResult = async () => {
    const tab = props.tab
    const path = tab.absoluteFilePath || tab.filePath
    const html = tab.type === "html" && path && api()?.inlineResultHtml ? await api()!.inlineResultHtml!(path).catch(() => tab.content) : tab.content
    return { html, title: tab.title, type: tab.type }
  }
  const url = (a: Action) => {
    try {
      const u = new URL(a.url)
      u.searchParams.set("action", a.id)
      return u.href
    } catch {
      return a.url
    }
  }

  return (
    <>
      <For each={shown()}>
        {(a) => (
          <Tooltip placement="top" value={a.tooltip ?? a.label} inactive={open()?.id === a.id}>
            <button type="button" class="octo-action-btn" classList={{ "octo-dropdown-open": open()?.id === a.id }} onClick={() => setOpen(open()?.id === a.id ? undefined : a)}>
              <span>{a.label}</span>
            </button>
          </Tooltip>
        )}
      </For>
      <Show when={open()}>
        {(a) => (
          <Portal mount={document.body}>
            <div class="fixed inset-0 flex items-center justify-center" style={{ "z-index": 1000, background: "rgba(0,0,0,.24)" }} onClick={(e) => e.target === e.currentTarget && setOpen(undefined)}>
              <div class="overflow-hidden rounded-xl" style={{ width: `${a().width ?? 420}px`, height: `${a().height ?? 600}px`, background: "#ffffff", "box-shadow": "0 12px 32px rgba(0,0,0,.16)" }}>
                <EmbeddedPage url={url(a())} title={a().label} onRequestResult={currentResult} onClose={() => setOpen(undefined)} />
              </div>
            </div>
          </Portal>
        )}
      </Show>
    </>
  )
}
