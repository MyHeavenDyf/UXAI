import { createSignal, For, Show, createEffect, onCleanup, type JSX } from "solid-js"
import { Portal } from "solid-js/web"
import type { VersionEntry } from "../../utils/history-store"
import { pathToLocalUrl, isElectronDesktop } from "../../utils/artifact-file-api"

const SRC_LABELS: Record<string, { text: string; cls: string }> = {
  auto: { text: "手改", cls: "vt-m" },
  pre: { text: "手改", cls: "vt-m" },
  manual: { text: "手改", cls: "vt-m" },
  octo: { text: "Octo", cls: "vt-o" },
  fix: { text: "按批注修改", cls: "vt-f" },
  restore: { text: "回到旧版本", cls: "vt-r" },
}

function srcLabel(e: VersionEntry) {
  if (e.src && SRC_LABELS[e.src]) return SRC_LABELS[e.src]
  if (e.actor === "agent") return { text: "Octo", cls: "vt-o" }
  if (e.actor === "init") return { text: "原始版本", cls: "vt-r" }
  return { text: "手改", cls: "vt-m" }
}

function formatTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 版本条目的轻量载荷（跨组件事件传递用：panel → html-renderer） */
export type VersionPreviewPayload = {
  entry: VersionEntry
  url: string
  /** 版本号（面板按列表序号计算） */
  n: number
}

/** 画布直接编辑的版本历史面板（M10.4，canvasEditing 分支替换 HistoryPanel）：
 *  保存行（dirty 提示 + 命名保存）、来源标签、修改摘要、预览与回到此版本。
 *  注意：与 design-plan 草稿恢复用的 VersionPanel（version-panel.tsx）是两个组件，勿混淆。
 *
 *  12/29 调整：预览 iframe 与确认弹窗迁至 html-renderer（同容器、同尺寸覆盖主 iframe），
 *  面板通过 window 事件派发：octo:version-preview-start / octo:version-confirm-request。 */
export function CanvasVersionPanel(props: {
  anchorRect: { top: number; bottom: number; left: number; right: number }
  entries: VersionEntry[]
  currentId: string | null
  dirtyCount: () => number
  onSwitch: (entry: VersionEntry) => void
  onManualSave: (name: string) => void
  onClose: () => void
  ignoreRef?: () => HTMLElement | undefined
}): JSX.Element {
  const [filter, setFilter] = createSignal<"all" | "named">("all")
  const [nameInput, setNameInput] = createSignal("")
  let nameInputRef: HTMLInputElement | undefined

  // 保存引导流（M1.2.4）：ActionBar 点「保存」/ Cmd+S → 面板打开后聚焦命名输入
  createEffect(() => {
    const onFocusName = () => {
      if (nameInputRef) {
        nameInputRef.focus()
        nameInputRef.select()
      }
    }
    window.addEventListener("octo:version-focus-name", onFocusName)
    onCleanup(() => window.removeEventListener("octo:version-focus-name", onFocusName))
  })

  let panelRef: HTMLDivElement | undefined

  createEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as Node
      if (panelRef?.contains(target) || props.ignoreRef?.()?.contains(target)) return
      props.onClose()
    }
    document.addEventListener("click", handler)
    onCleanup(() => document.removeEventListener("click", handler))
  })

  const list = () => {
    const all = props.entries
    return filter() === "named" ? all.filter((e) => e.named) : all
  }
  const vNumber = (e: VersionEntry) => props.entries.length - props.entries.indexOf(e)

  /** 派发预览：html-renderer 在主 iframe 同容器内渲染只读覆盖 */
  const startPreview = (e: VersionEntry) => {
    const payload: VersionPreviewPayload = {
      entry: e,
      url: pathToLocalUrl(`${e.folderPath}/self.html`),
      n: vNumber(e),
    }
    window.dispatchEvent(new CustomEvent("octo:version-preview-start", { detail: payload }))
  }
  const requestConfirm = (e: VersionEntry) => {
    window.dispatchEvent(new CustomEvent("octo:version-confirm-request", { detail: { entry: e, n: vNumber(e) } }))
  }

  return (
    <Portal>
      <div
        ref={panelRef}
        class="octo-version-panel"
        style={{
          position: "fixed",
          top: `${(props.anchorRect.bottom + 8).toFixed(0)}px`,
          left: `${Math.max(8, props.anchorRect.left - 160).toFixed(0)}px`,
          width: "360px",
          "max-height": "560px",
          display: "flex",
          "flex-direction": "column",
          overflow: "hidden",
        }}
      >
          <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", padding: "12px 14px 8px" }}>
            <b style={{ "font-size": "15px" }}>版本历史</b>
            <div style={{ display: "flex", background: "#f2f4f8", "border-radius": "7px", padding: "2px" }}>
              <button type="button" class="vf" classList={{ on: filter() === "all" }} onClick={() => setFilter("all")}>全部 {props.entries.length}</button>
              <button type="button" class="vf" classList={{ on: filter() === "named" }} onClick={() => setFilter("named")}>命名 {props.entries.filter((e) => e.named).length}</button>
            </div>
          </div>
          <div style={{ padding: "0 14px 12px", "border-bottom": "1px solid #eef0f4", display: "flex", "flex-direction": "column", gap: "6px" }}>
            <Show when={props.dirtyCount() > 0}>
              <div style={{ "font-size": "12px", color: "#9a4d00" }}>{props.dirtyCount()} 处修改未保存，停止编辑后会自动生成版本</div>
            </Show>
            <div style={{ display: "flex", gap: "6px" }}>
              <input
                ref={nameInputRef}
                style={{ flex: "1", border: "1px solid #dde2ec", "border-radius": "8px", padding: "6px 10px", "font-size": "13px", outline: "none" }}
                placeholder={props.dirtyCount() > 0 ? "版本名称（可选），如：评审版" : "给当前版本命名，如：评审版"}
                value={nameInput()}
                onInput={(e) => setNameInput(e.currentTarget.value)}
              />
              <button
                type="button"
                style={{ border: 0, background: "#2f6bff", color: "#fff", "border-radius": "8px", padding: "5px 12px", "font-size": "12px", "font-weight": 600, cursor: "pointer" }}
                onClick={() => {
                  props.onManualSave(nameInput().trim())
                  setNameInput("")
                }}
              >
                {props.dirtyCount() > 0 ? "保存版本" : "命名"}
              </button>
            </div>
          </div>
          <div style={{ "overflow-y": "auto", "flex": "1" }}>
            <For each={list()} fallback={<div style={{ padding: "16px 14px", "font-size": "12px", color: "#8a90a0" }}>{filter() === "named" ? "还没有命名版本。保存时填一个名称即可。" : "暂无版本"}</div>}>
              {(e) => {
                const sl = srcLabel(e)
                const isCurrent = e.id === props.currentId
                return (
                  <div class="octo-version-row" classList={{ cur: isCurrent }} style={{ display: "flex", gap: "10px", padding: "10px 14px", "font-size": "12px", "border-bottom": "1px solid #f3f4f7", background: isCurrent ? "#f5f8ff" : undefined }}>
                    <span class={`vt-tag ${sl.cls}`}>v{vNumber(e)}</span>
                    <div style={{ flex: "1", "min-width": 0 }}>
                      <div style={{ display: "flex", gap: "6px", "align-items": "center", "flex-wrap": "wrap" }}>
                        <b style={{ "font-size": "12px", color: "#1a1d26" }}>{e.named ? "★ " : ""}{e.name ?? sl.text}</b>
                        <span class={`vt-tag ${sl.cls}`}>{sl.text}</span>
                        <Show when={e.named}>
                          <span class="vt-tag vt-n">命名版本</span>
                        </Show>
                      </div>
                      <Show when={e.items && e.items.length > 0}>
                        <div style={{ color: "#8a90a0", "line-height": "1.6", "font-size": "11px", "overflow-wrap": "anywhere" }}>
                          {e.items!.slice(0, 3).join("；")}{e.items!.length > 3 ? ` 等 ${e.items!.length} 处` : ""}
                        </div>
                      </Show>
                      <div style={{ color: "#8a90a0", "font-size": "11px", display: "flex", gap: "8px", "align-items": "center" }}>
                        <span>{formatTime(e.timestamp)}</span>
                        <Show when={!isCurrent}>
                          <button type="button" class="vlink" disabled={!isElectronDesktop()} onClick={() => startPreview(e)}>预览</button>
                          <span>·</span>
                          <button type="button" class="vlink" onClick={() => requestConfirm(e)}>回到此版本</button>
                        </Show>
                        <Show when={isCurrent}>
                          <span>当前版本</span>
                        </Show>
                      </div>
                    </div>
                  </div>
                )
              }}
            </For>
          </div>
        </div>
    </Portal>
  )
}
