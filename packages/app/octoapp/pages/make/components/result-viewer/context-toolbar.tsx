import { createSignal, For, Show, type JSX } from "solid-js"
import type { ModelEditElement } from "../model-edit-items/types"
import type { CanvasBox } from "./selection-overlay"

export type CtxToolbarRect = { x: number; y: number; width: number; height: number }

export type ContextToolbarProps = {
  selection: () => ModelEditElement | null
  selectionRect: () => CtxToolbarRect | null
  toCanvas: (r: { x: number; y: number; width: number; height: number }) => CanvasBox
  containerWidth: () => number
  postMessageToIframe: (data: unknown) => void
  /** 提交一次修改（快照落盘 + undo + 自动保存） */
  commit: (label: string) => Promise<void>
  onAsk: () => void
  onComment: () => void
  propsPanelOpen: () => boolean
  onTogglePropsPanel: () => void
  onDuplicate: () => void
  onDelete: () => void
  /** 动态页面（脚本渲染）：工具条降级为「动态内容」chip + 评论 + 问 Octo（demo .dyb 规范） */
  dynamic?: () => boolean
}

const FONT_SIZES = ["12", "13", "14", "16", "18", "20", "24", "28", "32"]

/** 上下文浮动工具条（M4）：选中元素上方居中，空间不足放下方；按元素类型渲染按钮组。
 *  所有样式修改走 od:edit-preview-style（iframe 内联样式）→ commit 快照落盘。 */
export function ContextToolbar(props: ContextToolbarProps): JSX.Element {
  const [pop, setPop] = createSignal<"type" | "color" | "align" | "fill" | "rad" | "space" | null>(null)

  const sel = () => props.selection()
  const label = () => sel()?.label || sel()?.tagName || "元素"
  const kind = () => sel()?.elementKind ?? "container"

  const applyStyle = (styles: Record<string, string>, what: string) => {
    const target = sel()
    if (!target) return
    props.postMessageToIframe({ type: "od:edit-preview-style", id: target.dataOdId, styles, version: Date.now() })
    void props.commit(`${label()} · ${what}`)
    setPop(null)
  }

  const toggleBold = () => {
    const t = sel()
    if (!t) return
    const bold = parseInt(t.styles.fontWeight || "400", 10) >= 600
    applyStyle({ fontWeight: bold ? "400" : "700" }, bold ? "取消加粗" : "加粗")
  }
  const toggleItalic = () => {
    const t = sel()
    if (!t) return
    const on = (t.styles.fontStyle || "normal") === "italic"
    applyStyle({ fontStyle: on ? "normal" : "italic" }, on ? "取消斜体" : "斜体")
  }
  const toggleUnderline = () => {
    const t = sel()
    if (!t) return
    const on = (t.styles.textDecoration || "").includes("underline")
    applyStyle({ textDecoration: on ? "none" : "underline" }, on ? "取消下划线" : "下划线")
  }

  const isOn = (pred: (t: ModelEditElement) => boolean) => {
    const t = sel()
    return t ? pred(t) : false
  }

  /** 位置：选中框上方居中，上方不够放下方 */
  const barStyle = (): JSX.CSSProperties => {
    const r = props.selectionRect()
    if (!r || !sel()) return { display: "none" }
    const b = props.toCanvas(r)
    const w = 360 // 预估宽（真实宽渲染后微调不重排，阶段一接受）
    const x = b.left + b.width / 2 - w / 2
    const below = b.top < 44
    return {
      display: "flex",
      position: "absolute",
      left: `${Math.max(4, Math.min(x, props.containerWidth() - w - 4)).toFixed(0)}px`,
      top: below ? `${(b.top + b.height + 10).toFixed(0)}px` : `${(b.top - 44).toFixed(0)}px`,
    }
  }

  const B = (p: { title: string; onClick: () => void; on?: boolean; children: JSX.Element }) => (
    <button type="button" title={p.title} classList={{ on: p.on }} onClick={p.onClick}>{p.children}</button>
  )
  // 分隔线工厂：每次调用返回全新节点——同一 JSX 元素变量被插入多处会触发
  // Solid reconcile 的 "insertBefore not a child" 崩溃（节点只能有一个父级）
  const DV = () => <span class="dv" />

  return (
    <Show when={sel()}>
      <div class="octo-ctx-toolbar" style={barStyle()}>
        {/* 动态页面（脚本渲染）：降级为「动态内容」chip + 评论 + 问 Octo（demo .dyb） */}
        <Show
          when={props.dynamic?.()}
          fallback={
            <>
              <Show when={kind() === "text" || kind() === "mixed" || kind() === "link"}>
                {B({ title: "文字样式", on: pop() === "type", onClick: () => setPop(pop() === "type" ? null : "type"), children: <>字阶 ▾</> })}
                {DV()}
                {B({ title: "加粗", on: isOn((t) => parseInt(t.styles.fontWeight || "400", 10) >= 600), onClick: toggleBold, children: <b>B</b> })}
                {B({ title: "斜体", on: isOn((t) => (t.styles.fontStyle || "normal") === "italic"), onClick: toggleItalic, children: <i style={{ "font-family": "Georgia,serif" }}>I</i> })}
                {B({ title: "下划线", on: isOn((t) => (t.styles.textDecoration || "").includes("underline")), onClick: toggleUnderline, children: <u>U</u> })}
                {B({ title: "文字颜色", on: pop() === "color", onClick: () => setPop(pop() === "color" ? null : "color"), children: <span style={{ width: "16px", height: "16px", "border-radius": "4px", border: "1px solid rgba(0,0,0,.12)", background: sel()?.styles.color || "#1A1D26", display: "inline-block" }} /> })}
                {B({ title: "对齐", on: pop() === "align", onClick: () => setPop(pop() === "align" ? null : "align"), children: <>对齐 ▾</> })}
                {DV()}
              </Show>
              <Show when={kind() === "container" || kind() === "image"}>
                <Show when={kind() === "container"}>
                  {B({ title: "填充", on: pop() === "fill", onClick: () => setPop(pop() === "fill" ? null : "fill"), children: <span style={{ width: "16px", height: "16px", "border-radius": "4px", border: "1px solid rgba(0,0,0,.12)", background: sel()?.styles.backgroundColor || "#fff", display: "inline-block" }} /> })}
                </Show>
                {B({ title: "圆角", on: pop() === "rad", onClick: () => setPop(pop() === "rad" ? null : "rad"), children: <>圆角 ▾</> })}
                <Show when={kind() === "container"}>
                  {B({ title: "间距与内边距", on: pop() === "space", onClick: () => setPop(pop() === "space" ? null : "space"), children: <>间距 ▾</> })}
                </Show>
                {DV()}
              </Show>
              {B({ title: "复制 Cmd+D", onClick: props.onDuplicate, children: <>⧉</> })}
              {B({ title: "删除 Delete", onClick: props.onDelete, children: <>🗑</> })}
              {DV()}
              {B({ title: "评论", onClick: props.onComment, children: <>💬</> })}
              {B({ title: "问 Octo", onClick: props.onAsk, children: <span style={{ color: "#7b4dff" }}>✦</span> })}
              {B({ title: "属性面板 I", on: props.propsPanelOpen(), onClick: props.onTogglePropsPanel, children: <span style={{ "font-size": "15px" }}>⌗</span> })}
            </>
          }
        >
          <span class="octo-dyn-chip">动态内容 · 手改刷新后会丢，只支持评论和问 Octo</span>
          {B({ title: "评论", onClick: props.onComment, children: <>💬</> })}
          {B({ title: "问 Octo", onClick: props.onAsk, children: <span style={{ color: "#7b4dff" }}>✦</span> })}
        </Show>

        {/* 弹层 */}
        <Show when={pop() === "type"}>
          <div class="octo-ctx-pop" style={{ left: "0", top: "40px" }}>
            <div class="ttl">文字大小</div>
            <For each={FONT_SIZES}>
              {(fs) => (
                <button type="button" onClick={() => applyStyle({ fontSize: `${fs}px` }, `字阶 → ${fs}px`)}>
                  <span style={{ "font-size": `${Math.min(parseInt(fs, 10), 20)}px` }}>{fs}px</span>
                  <small>{sel()?.styles.fontSize === `${fs}px` ? "✓" : ""}</small>
                </button>
              )}
            </For>
          </div>
        </Show>
        <Show when={pop() === "color"}>
          <div class="octo-ctx-pop" style={{ left: "0", top: "40px", width: "200px" }}>
            <div class="ttl">文字颜色</div>
            <div style={{ padding: "6px 10px", display: "flex", gap: "8px", "align-items": "center" }}>
              <input
                type="color"
                value={toHex(sel()?.styles.color || "#1A1D26")}
                onChange={(e) => applyStyle({ color: e.currentTarget.value }, `文字颜色 → ${e.currentTarget.value}`)}
              />
              <span class="text-[12px] color-[#8a90a0]">自定义</span>
            </div>
          </div>
        </Show>
        <Show when={pop() === "align"}>
          <div class="octo-ctx-pop" style={{ left: "0", top: "40px" }}>
            <button type="button" onClick={() => applyStyle({ textAlign: "left" }, "对齐 → 左")}>左对齐{sel()?.styles.textAlign === "left" ? " ✓" : ""}</button>
            <button type="button" onClick={() => applyStyle({ textAlign: "center" }, "对齐 → 中")}>居中{sel()?.styles.textAlign === "center" ? " ✓" : ""}</button>
            <button type="button" onClick={() => applyStyle({ textAlign: "right" }, "对齐 → 右")}>右对齐{sel()?.styles.textAlign === "right" ? " ✓" : ""}</button>
          </div>
        </Show>
        <Show when={pop() === "fill"}>
          <div class="octo-ctx-pop" style={{ left: "0", top: "40px", width: "200px" }}>
            <div class="ttl">填充</div>
            <div style={{ padding: "6px 10px", display: "flex", gap: "8px", "align-items": "center" }}>
              <input
                type="color"
                value={toHex(sel()?.styles.backgroundColor || "#ffffff")}
                onChange={(e) => applyStyle({ backgroundColor: e.currentTarget.value }, `填充 → ${e.currentTarget.value}`)}
              />
              <span class="text-[12px] color-[#8a90a0]">自定义</span>
            </div>
          </div>
        </Show>
        <Show when={pop() === "rad"}>
          <div class="octo-ctx-pop" style={{ left: "0", top: "40px" }}>
            <div class="ttl">圆角</div>
            <For each={["0", "4", "8", "12", "16", "999"]}>
              {(r) => (
                <button type="button" onClick={() => applyStyle({ borderRadius: r === "999" ? "999px" : `${r}px` }, `圆角 → ${r === "999" ? "全圆" : r + "px"}`)}>
                  <span>{r === "999" ? "全圆" : `${r}px`}</span>
                  <small>{sel()?.styles.borderRadius === `${r}px` ? "✓" : ""}</small>
                </button>
              )}
            </For>
          </div>
        </Show>
        <Show when={pop() === "space"}>
          <div class="octo-ctx-pop" style={{ left: "0", top: "40px" }}>
            <div class="ttl">内边距</div>
            <For each={["0", "4", "8", "12", "16", "24", "32"]}>
              {(p) => (
                <button type="button" onClick={() => applyStyle({ padding: `${p}px` }, `内边距 → ${p}px`)}>
                  <span>{p}px</span>
                </button>
              )}
            </For>
          </div>
        </Show>
      </div>
    </Show>
  )
}

function toHex(c: string): string {
  if (!c) return "#ffffff"
  if (c[0] === "#") return c
  const m = c.match(/\d+/g)
  if (!m) return "#ffffff"
  return "#" + m.slice(0, 3).map((x) => parseInt(x, 10).toString(16).padStart(2, "0")).join("")
}
