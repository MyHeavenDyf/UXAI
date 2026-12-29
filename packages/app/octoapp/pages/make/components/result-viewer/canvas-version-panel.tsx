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
  if (e.named) return { text: "命名版本", cls: "vt-n" }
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

/** 画布直接编辑的版本历史面板（M10.4，canvasEditing 分支替换 HistoryPanel）：
 *  保存行（dirty 提示 + 命名保存）、来源标签、修改摘要、预览（只读 iframe 覆盖层）、回到此版本（三段式）。
 *  注意：与 design-plan 草稿恢复用的 VersionPanel（version-panel.tsx）是两个组件，勿混淆。 */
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
  const [preview, setPreview] = createSignal<VersionEntry | null>(null)
  const [confirming, setConfirming] = createSignal<VersionEntry | null>(null)
  const [restoring, setRestoring] = createSignal(false)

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

  const versionFileUrl = (e: VersionEntry) => pathToLocalUrl(`${e.folderPath}/self.html`)

  return (
    <>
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
                      </div>
                      <Show when={e.items && e.items.length > 0}>
                        <div style={{ color: "#8a90a0", "line-height": "1.6", "font-size": "11px", "overflow-wrap": "anywhere" }}>
                          {e.items!.slice(0, 3).join("；")}{e.items!.length > 3 ? ` 等 ${e.items!.length} 处` : ""}
                        </div>
                      </Show>
                      <div style={{ color: "#8a90a0", "font-size": "11px", display: "flex", gap: "8px", "align-items": "center" }}>
                        <span>{formatTime(e.timestamp)}</span>
                        <Show when={!isCurrent}>
                          <button type="button" class="vlink" disabled={!isElectronDesktop()} onClick={() => setPreview(e)}>预览</button>
                          <span>·</span>
                          <button type="button" class="vlink" onClick={() => setConfirming(e)}>回到此版本</button>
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

      {/* 版本预览（只读 iframe 覆盖层，Esc/关闭预览退出；web 环境不支持 local:// 时按钮禁用） */}
      <Show when={preview()}>
        <Portal>
          <div style={{ position: "fixed", inset: 0, "z-index": 40, background: "rgba(236,238,243,0.92)" }}>
            <div style={{ position: "absolute", left: "50%", top: "14px", transform: "translateX(-50%)", display: "flex", "align-items": "center", gap: "10px", background: "#fff", "border-radius": "10px", padding: "6px 6px 6px 14px", "font-size": "13px", "box-shadow": "0 4px 18px rgba(20,30,60,.16)" }}>
              <span>正在预览 <b>v{vNumber(preview()!)}</b>{preview()!.name ? `「${preview()!.name}」` : ""} · 只读</span>
              <button type="button" style={{ border: 0, background: "#2f6bff", color: "#fff", "border-radius": "8px", padding: "5px 12px", "font-size": "12px", "font-weight": 600, cursor: "pointer" }} onClick={() => { const e = preview(); setPreview(null); if (e) setConfirming(e) }}>回到此版本</button>
              <button type="button" style={{ border: "1px solid #2f6bff", background: "#fff", color: "#2f6bff", "border-radius": "8px", padding: "4px 12px", "font-size": "12px", cursor: "pointer" }} onClick={() => setPreview(null)}>关闭预览</button>
            </div>
            <iframe src={versionFileUrl(preview()!)} style={{ position: "absolute", inset: "44px 24px 24px", width: "calc(100% - 48px)", height: "calc(100% - 68px)", border: 0, "border-radius": "12px", background: "#fff", "box-shadow": "0 12px 40px rgba(20,30,60,.18)" }} />
          </div>
        </Portal>
      </Show>

      {/* 回到此版本确认（三段式：确认 → 恢复中 → 成功 toast 由 onSwitch 宿主弹） */}
      <Show when={confirming()}>
        <Portal>
          <div style={{ position: "fixed", inset: 0, "z-index": 41, background: "rgba(20,25,40,.4)", display: "flex", "align-items": "center", "justify-content": "center" }} onClick={(e) => { if (e.target === e.currentTarget && !restoring()) setConfirming(null) }}>
            <div style={{ background: "#fff", "border-radius": "16px", padding: "22px 24px 18px", width: "min(380px, 92vw)", display: "flex", "flex-direction": "column", gap: "10px", "font-size": "13px" }}>
              <b style={{ "font-size": "16px" }}>回到 v{vNumber(confirming()!)}「{confirming()!.name ?? srcLabel(confirming()!).text}」？</b>
              <div style={{ color: "#5b6170" }}>当前内容会保留在版本历史里，随时可以再回来。</div>
              <div style={{ display: "flex", gap: "8px", "justify-content": "flex-end" }}>
                <button type="button" disabled={restoring()} style={{ border: "1px solid #2f6bff", background: "#fff", color: "#2f6bff", "border-radius": "8px", padding: "6px 12px", cursor: "pointer" }} onClick={() => setConfirming(null)}>取消</button>
                <button
                  type="button"
                  disabled={restoring()}
                  style={{ border: 0, background: "#2f6bff", color: "#fff", "border-radius": "8px", padding: "6px 14px", "font-weight": 600, cursor: "pointer" }}
                  onClick={async () => {
                    const entry = confirming()
                    if (!entry) return
                    setRestoring(true)
                    try {
                      await props.onSwitch(entry)
                    } finally {
                      setRestoring(false)
                      setConfirming(null)
                    }
                  }}
                >
                  {restoring() ? "恢复中…" : "确认"}
                </button>
              </div>
            </div>
          </div>
        </Portal>
      </Show>
    </>
  )
}
