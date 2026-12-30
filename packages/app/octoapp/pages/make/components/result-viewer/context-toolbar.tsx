import { createSignal, createEffect, createMemo, For, Show, type JSX } from "solid-js"
import type { CanvasBox } from "./selection-overlay"

export type CtxToolbarRect = { x: number; y: number; width: number; height: number }

export type ContextToolbarProps = {
  selection: () => ModelEditElementLite | null
  selectionRect: () => CtxToolbarRect | null
  toCanvas: (r: { x: number; y: number; width: number; height: number }) => CanvasBox
  containerWidth: () => number
  /** 容器可见范围（scrollTop / scrollTop+clientHeight，内容坐标）——满页元素时工具条钳制在内 */
  visibleRange?: () => { top: number; bottom: number }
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

/** 选中元素的最小结构（html-renderer 的 modelEditTarget 子集） */
export type ModelEditElementLite = {
  dataOdId: string
  label?: string
  tagName?: string
  elementKind?: string
  styles: Record<string, string>
}

const FONT_SIZES = ["12", "13", "14", "16", "18", "20", "24", "28", "32"]

/** demo 图标集（od-docs/update-plan/demo L323 P 路径表；16px / stroke 1.8 线性图标） */
const IC_PATHS = {
  copy: "M9 9h11v11H9zM15 9V4H4v11h5",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
  cmt: "M4 5h16v11H10l-6 4z",
  ai: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z",
  props: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
  rad: "M4 20v-9a7 7 0 017-7h9",
  space: "M4 4h16M4 20h16M12 8v8M9 10l3-3 3 3M9 14l3 3 3-3",
  align: "M4 6h16M4 10h10M4 14h16M4 18h10",
  acenter: "M4 6h16M7 10h10M4 14h16M7 18h10",
  aright: "M4 6h16M10 10h10M4 14h16M10 18h10",
} as const

const ic = (n: keyof typeof IC_PATHS, s = 16): JSX.Element => (
  <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d={IC_PATHS[n]} />
  </svg>
)

/** 上下文浮动工具条（M4）：选中元素上方居中，空间不足放下方；按元素类型渲染按钮组。
 *  所有样式修改走 od:edit-preview-style（iframe 内联样式）→ commit 快照落盘。 */
export function ContextToolbar(props: ContextToolbarProps): JSX.Element {
  const [pop, setPop] = createSignal<"type" | "color" | "align" | "fill" | "rad" | "space" | null>(null)
  /** 本地已应用样式覆盖层（元素 id → styles patch）；选区变化时重置 */
  const [applied, setApplied] = createSignal<Record<string, Record<string, string>>>({})

  const sel = () => props.selection()
  const label = () => sel()?.label || sel()?.tagName || "元素"
  const kind = () => sel()?.elementKind ?? "container"

  createEffect(() => {
    // track 选区身份（重选同一元素也会产生新对象）→ 覆盖层重置，避免旧覆盖遮蔽新探测快照
    if (sel()) setApplied({})
  })

  /** 样式合并视图：applied 优先，回退选区快照 */
  const styleOf = (prop: string): string => {
    const t = sel()
    if (!t) return ""
    return applied()[t.dataOdId]?.[prop] ?? t.styles[prop] ?? ""
  }

  const applyStyle = (styles: Record<string, string>, what: string) => {
    const target = sel()
    if (!target) return
    setApplied((prev) => ({ ...prev, [target.dataOdId]: { ...prev[target.dataOdId], ...styles } }))
    props.postMessageToIframe({ type: "od:edit-preview-style", id: target.dataOdId, styles, version: Date.now() })
    void props.commit(`${label()} · ${what}`)
    setPop(null)
  }

  const toggleBold = () => {
    const bold = parseInt(styleOf("fontWeight") || "400", 10) >= 600
    applyStyle({ fontWeight: bold ? "400" : "700" }, bold ? "取消加粗" : "加粗")
  }
  const toggleItalic = () => {
    const on = (styleOf("fontStyle") || "normal") === "italic"
    applyStyle({ fontStyle: on ? "normal" : "italic" }, on ? "取消斜体" : "斜体")
  }
  const toggleUnderline = () => {
    const on = (styleOf("textDecoration") || "").includes("underline")
    applyStyle({ textDecoration: on ? "none" : "underline" }, on ? "取消下划线" : "下划线")
  }

  const isBold = () => parseInt(styleOf("fontWeight") || "400", 10) >= 600
  const isItalic = () => (styleOf("fontStyle") || "normal") === "italic"
  const isUnderline = () => (styleOf("textDecoration") || "").includes("underline")

  /** 位置：选中框上方居中，上方不够放下方；双向钳制在容器可见范围内——
   *  满页元素时「下方」位置 = 元素底边 + 10 会落在可见区外（工具条失踪，12/30 修复），
   *  钳到可见区底边（再为底部状态栏让位 72px）；「上方」同理不越顶 */
  const placement = createMemo(() => {
    const r = props.selectionRect()
    if (!r || !sel()) return null
    const b = props.toCanvas(r)
    const w = 360 // 预估宽（真实宽渲染后微调不重排，阶段一接受）
    const x = b.left + b.width / 2 - w / 2
    const vr = props.visibleRange?.() ?? { top: 0, bottom: Number.MAX_SAFE_INTEGER }
    const below = b.top < vr.top + 44
    const top = below
      ? Math.min(b.top + b.height + 10, vr.bottom - 44 - 72)
      : Math.max(b.top - 44, vr.top)
    const left = Math.max(4, Math.min(x, props.containerWidth() - w - 4))
    return { left, top, below, width: w }
  })
  const barStyle = (): JSX.CSSProperties => {
    const p = placement()
    if (!p) return { display: "none" }
    return {
      display: "flex",
      position: "absolute",
      left: `${p.left.toFixed(0)}px`,
      top: `${p.top.toFixed(0)}px`,
    }
  }
  /** 弹层方向：工具条贴底（below 分支）时向上开，常规向下开 */
  const popStyle = (): JSX.CSSProperties =>
    placement()?.below ? { left: "0", bottom: "40px" } : { left: "0", top: "40px" }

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
                <button type="button" data-tip="文字样式" classList={{ on: pop() === "type" }} onClick={() => setPop(pop() === "type" ? null : "type")}>
                  字体大小 <span style={{ color: "#8a90a0" }}>{styleOf("fontSize").replace("px", "")}</span> ▾
                </button>
                {DV()}
                <button type="button" data-tip="加粗" classList={{ on: isBold() }} onClick={toggleBold}><b>B</b></button>
                <button type="button" data-tip="斜体" classList={{ on: isItalic() }} onClick={toggleItalic}><i style={{ "font-family": "Georgia,serif" }}>I</i></button>
                <button type="button" data-tip="下划线" classList={{ on: isUnderline() }} onClick={toggleUnderline}><u>U</u></button>
                <button type="button" data-tip="文字颜色" classList={{ on: pop() === "color" }} onClick={() => setPop(pop() === "color" ? null : "color")}>
                  <span style={{ width: "16px", height: "16px", "border-radius": "4px", border: "1px solid rgba(0,0,0,.12)", background: styleOf("color") || "#1A1D26", display: "inline-block" }} />
                </button>
                <button type="button" data-tip="对齐" classList={{ on: pop() === "align" }} onClick={() => setPop(pop() === "align" ? null : "align")}>
                  <Show when={styleOf("textAlign") === "center"} fallback={<Show when={styleOf("textAlign") === "right"} fallback={ic("align")}>{ic("aright")}</Show>}>{ic("acenter")}</Show> ▾
                </button>
                {DV()}
              </Show>
              <Show when={kind() === "container" || kind() === "image"}>
                <Show when={kind() === "container"}>
                  <button type="button" data-tip="填充" classList={{ on: pop() === "fill" }} onClick={() => setPop(pop() === "fill" ? null : "fill")}>
                    <span style={{ width: "16px", height: "16px", "border-radius": "4px", border: "1px solid rgba(0,0,0,.12)", background: styleOf("backgroundColor") || "#fff", display: "inline-block" }} />
                  </button>
                </Show>
                <button type="button" data-tip="圆角" classList={{ on: pop() === "rad" }} onClick={() => setPop(pop() === "rad" ? null : "rad")}>{ic("rad")}</button>
                <Show when={kind() === "container"}>
                  <button type="button" data-tip="间距与内边距" classList={{ on: pop() === "space" }} onClick={() => setPop(pop() === "space" ? null : "space")}>{ic("space")}</button>
                </Show>
                {DV()}
              </Show>
              <button type="button" data-tip="复制 Cmd+D" onClick={props.onDuplicate}>{ic("copy")}</button>
              <button type="button" data-tip="删除 Delete" onClick={props.onDelete}>{ic("trash")}</button>
              {DV()}
              <button type="button" data-tip="评论" onClick={props.onComment}>{ic("cmt")}</button>
              <button type="button" data-tip="问 Octo" onClick={props.onAsk}><span style={{ color: "#7b4dff" }}>{ic("ai")}</span></button>
              <button type="button" data-tip="打开属性面板" classList={{ on: props.propsPanelOpen() }} onClick={props.onTogglePropsPanel}>{ic("props")}</button>
            </>
          }
        >
          <span class="octo-dyn-chip">动态内容 · 手改刷新后会丢，只支持评论和问 Octo</span>
          <button type="button" data-tip="评论" onClick={props.onComment}>{ic("cmt")}</button>
          <button type="button" data-tip="问 Octo" onClick={props.onAsk}><span style={{ color: "#7b4dff" }}>{ic("ai")}</span></button>
        </Show>

        {/* 弹层 */}
        <Show when={pop() === "type"}>
          <div class="octo-ctx-pop" style={popStyle()}>
            <div class="ttl">文字大小</div>
            <For each={FONT_SIZES}>
              {(fs) => (
                <button type="button" onClick={() => applyStyle({ fontSize: `${fs}px` }, `字阶 → ${fs}px`)}>
                  <span style={{ "font-size": `${Math.min(parseInt(fs, 10), 20)}px` }}>{fs}px</span>
                  <small>{styleOf("fontSize") === `${fs}px` ? "✓" : ""}</small>
                </button>
              )}
            </For>
          </div>
        </Show>
        <Show when={pop() === "color"}>
          <div class="octo-ctx-pop" style={{ ...popStyle(), width: "200px" }}>
            <div class="ttl">文字颜色</div>
            <div style={{ padding: "6px 10px", display: "flex", gap: "8px", "align-items": "center" }}>
              <input
                type="color"
                value={toHex(styleOf("color") || "#1A1D26")}
                onChange={(e) => applyStyle({ color: e.currentTarget.value }, `文字颜色 → ${e.currentTarget.value}`)}
              />
              <span class="text-[12px] color-[#8a90a0]">自定义</span>
            </div>
          </div>
        </Show>
        <Show when={pop() === "align"}>
          <div class="octo-ctx-pop" style={popStyle()}>
            <button type="button" onClick={() => applyStyle({ textAlign: "left" }, "对齐 → 左")}>左对齐{styleOf("textAlign") === "left" ? " ✓" : ""}</button>
            <button type="button" onClick={() => applyStyle({ textAlign: "center" }, "对齐 → 中")}>居中{styleOf("textAlign") === "center" ? " ✓" : ""}</button>
            <button type="button" onClick={() => applyStyle({ textAlign: "right" }, "对齐 → 右")}>右对齐{styleOf("textAlign") === "right" ? " ✓" : ""}</button>
          </div>
        </Show>
        <Show when={pop() === "fill"}>
          <div class="octo-ctx-pop" style={{ ...popStyle(), width: "200px" }}>
            <div class="ttl">填充</div>
            <div style={{ padding: "6px 10px", display: "flex", gap: "8px", "align-items": "center" }}>
              <input
                type="color"
                value={toHex(styleOf("backgroundColor") || "#ffffff")}
                onChange={(e) => applyStyle({ backgroundColor: e.currentTarget.value }, `填充 → ${e.currentTarget.value}`)}
              />
              <span class="text-[12px] color-[#8a90a0]">自定义</span>
            </div>
          </div>
        </Show>
        <Show when={pop() === "rad"}>
          <div class="octo-ctx-pop" style={popStyle()}>
            <div class="ttl">圆角</div>
            <For each={["0", "4", "8", "12", "16", "999"]}>
              {(r) => (
                <button type="button" onClick={() => applyStyle({ borderRadius: r === "999" ? "999px" : `${r}px` }, `圆角 → ${r === "999" ? "全圆" : r + "px"}`)}>
                  <span>{r === "999" ? "全圆" : `${r}px`}</span>
                  <small>{styleOf("borderRadius") === `${r}px` ? "✓" : ""}</small>
                </button>
              )}
            </For>
          </div>
        </Show>
        <Show when={pop() === "space"}>
          <div class="octo-ctx-pop" style={popStyle()}>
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
