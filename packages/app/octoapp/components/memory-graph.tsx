// 记忆知识图谱:按「项目 → 记忆类目 → 记忆条目」组织的轻量画布。
// 用 HTML 节点承载文字(便于自动换行/截断与悬浮提示),SVG 只画虚线关系;
// 画布以固定坐标系布局,再按容器尺寸整体缩放居中,保证在弹窗不同尺寸下都不溢出。
import { For, Show, createEffect, createMemo, createSignal, type Component, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { Icon } from "@opencode-ai/ui/icon"
import { useLanguage } from "@/context/language"
import { displayTitle, type MemoryRow, type MemoryScope } from "./memory-dialog-store"
import {
  MEMORY_GRAPH_HEIGHT,
  MEMORY_GRAPH_WIDTH,
  buildMemoryGraph,
  type MemoryGraphCategory,
  type MemoryGraphEdge,
  type MemoryGraphNode,
} from "./memory-graph-model"

const TYPE_KEYS: Record<MemoryGraphCategory, string> = {
  user: "memory.dialog.type.user",
  feedback: "memory.dialog.type.feedback",
  project: "memory.dialog.type.project",
  reference: "memory.dialog.type.reference",
}

type Palette = { from: string; mid: string; to: string; shadow: string; text: string }

const ROOT_PALETTE: Palette = {
  from: "#f7fbff",
  mid: "#e2edff",
  to: "#c2d4ff",
  shadow: "rgba(104, 140, 255, 0.28)",
  text: "#1c2a54",
}

// 类目配色沿用设计稿:紫 / 粉 / 青 / 橙
const CATEGORY_PALETTES: Record<MemoryGraphCategory, Palette> = {
  user: {
    from: "#f8f2ff",
    mid: "#e6d7ff",
    to: "#cbb3ff",
    shadow: "rgba(151, 112, 255, 0.22)",
    text: "#2f1c5c",
  },
  feedback: {
    from: "#fff4f8",
    mid: "#ffdce8",
    to: "#ffb7d0",
    shadow: "rgba(255, 127, 170, 0.22)",
    text: "#5d2039",
  },
  project: {
    from: "#f2feff",
    mid: "#d5f7fa",
    to: "#a9e7ed",
    shadow: "rgba(79, 191, 205, 0.22)",
    text: "#124b56",
  },
  reference: {
    from: "#fff9f1",
    mid: "#ffe6cc",
    to: "#ffc79d",
    shadow: "rgba(255, 163, 92, 0.22)",
    text: "#623718",
  },
}

// 记忆叶子节点使用一组更浅的马卡龙色,与设计稿的彩色气泡一致
const LEAF_PALETTES: Palette[] = [
  { from: "#fff5fa", mid: "#ffe4f0", to: "#ffcce2", shadow: "rgba(255, 140, 185, 0.18)", text: "#343434" },
  { from: "#f9f4ff", mid: "#efe2ff", to: "#dfc9ff", shadow: "rgba(165, 120, 255, 0.18)", text: "#343434" },
  { from: "#f3fff6", mid: "#e0fae8", to: "#c5f2d4", shadow: "rgba(110, 205, 150, 0.18)", text: "#343434" },
  { from: "#fffef2", mid: "#fff7dc", to: "#ffedb8", shadow: "rgba(230, 190, 80, 0.18)", text: "#343434" },
  { from: "#f3f8ff", mid: "#e3efff", to: "#cbe4ff", shadow: "rgba(110, 165, 255, 0.18)", text: "#343434" },
  { from: "#f1feff", mid: "#dbf8fb", to: "#bfeff5", shadow: "rgba(85, 190, 205, 0.18)", text: "#343434" },
]

const paletteOf = (node: MemoryGraphNode): Palette => {
  if (node.kind === "root") return ROOT_PALETTE
  if (node.kind === "category") return CATEGORY_PALETTES[node.category ?? "project"]
  return LEAF_PALETTES[(node.colorIndex ?? 0) % LEAF_PALETTES.length] ?? LEAF_PALETTES[0]
}

const bubbleStyle = (node: MemoryGraphNode, palette: Palette, index: number): JSX.CSSProperties => ({
  position: "absolute",
  left: `${node.x - node.radius}px`,
  top: `${node.y - node.radius}px`,
  width: `${node.radius * 2}px`,
  height: `${node.radius * 2}px`,
  "border-radius": "50%",
  background: `radial-gradient(circle at 35% 28%, ${palette.from} 0%, ${palette.mid} 48%, ${palette.to} 100%)`,
  border: "1px solid rgba(255, 255, 255, 0.92)",
  "box-shadow":
    node.kind === "root"
      ? `0 18px 36px ${palette.shadow}, inset 0 2px 12px rgba(255, 255, 255, 0.95)`
      : `0 10px 22px ${palette.shadow}, inset 0 1px 8px rgba(255, 255, 255, 0.9)`,
  display: "flex",
  "align-items": "center",
  "justify-content": "center",
  padding: "0",
  "box-sizing": "border-box",
  "font-family": '"HarmonyOS Sans SC", var(--font-family-sans)',
  color: palette.text,
  overflow: "hidden",
  "animation": `memory-graph-pop 420ms cubic-bezier(0.2, 0.8, 0.2, 1) ${Math.min(index * 18, 360)}ms backwards`,
})

const labelStyle = (node: MemoryGraphNode): JSX.CSSProperties => {
  if (node.kind === "root")
    return {
      position: "relative",
      "z-index": "1",
      width: "78%",
      "font-size": "26px",
      "line-height": "1.22",
      "font-weight": "700",
      "text-align": "center",
      "word-break": "break-word",
      display: "-webkit-box",
      "-webkit-line-clamp": "2",
      "-webkit-box-orient": "vertical",
      overflow: "hidden",
    }
  if (node.kind === "category")
    return {
      position: "relative",
      "z-index": "1",
      width: "84%",
      "font-size": "18px",
      "line-height": "1.3",
      "font-weight": "700",
      "text-align": "center",
      "word-break": "break-word",
      display: "-webkit-box",
      "-webkit-line-clamp": "2",
      "-webkit-box-orient": "vertical",
      overflow: "hidden",
    }
  return {
    position: "relative",
    "z-index": "1",
    width: "82%",
    "font-size": "10.5px",
    "line-height": "1.35",
    "font-weight": "500",
    "text-align": "center",
    "word-break": "break-word",
    display: "-webkit-box",
    "-webkit-line-clamp": "2",
    "-webkit-box-orient": "vertical",
    overflow: "hidden",
  }
}

const tooltipContentStyle: JSX.CSSProperties = {
  "font-size": "12px",
  "line-height": "18px",
  color: "rgba(0, 0, 0, 0.65)",
  display: "-webkit-box",
  "-webkit-line-clamp": "3",
  "-webkit-box-orient": "vertical",
  overflow: "hidden",
  "word-break": "break-word",
}

export type MemoryGraphProps = {
  rows: MemoryRow[]
  loading: boolean
  error?: string
  rootLabel: string
  onOpenMemory?: (row: MemoryRow) => void
  onRetry?: () => void
}

export const MemoryGraph: Component<MemoryGraphProps> = (props) => {
  const language = useLanguage()
  const t = (key: Parameters<typeof language.t>[0], params?: Record<string, string | number | boolean>) =>
    language.t(key, params)
  const [viewport, setViewport] = createStore({ width: 0, height: 0 })
  const [hovered, setHovered] = createSignal<string | undefined>()
  let canvasRef: HTMLDivElement | undefined

  const graph = createMemo(() =>
    buildMemoryGraph(props.rows, { rootLabel: props.rootLabel || t("memory.dialog.graph.root") }),
  )
  const scale = createMemo(() => {
    if (!viewport.width || !viewport.height) return 1
    return Math.max(0.25, Math.min(viewport.width / MEMORY_GRAPH_WIDTH, viewport.height / MEMORY_GRAPH_HEIGHT))
  })
  const nodeById = createMemo(
    () => new Map(graph().nodes.map((node) => [node.id, node] as const)),
  )
  const relationEdges = createMemo(() => graph().edges.filter((edge) => edge.kind === "relation"))
  const hoveredNode = createMemo(() => {
    const id = hovered()
    if (!id) return undefined
    return nodeById().get(id)
  })

  createEffect(() => {
    const el = canvasRef
    if (!el) return
    const update = () => {
      const rect = el.getBoundingClientRect()
      setViewport({ width: rect.width, height: rect.height })
    }
    update()
    if (typeof ResizeObserver === "function") createResizeObserver(el, update)
  })

  const curveOf = (edge: MemoryGraphEdge) => {
    const from = nodeById().get(edge.from)
    const to = nodeById().get(edge.to)
    if (!from || !to) return undefined
    const dx = to.x - from.x
    const dy = to.y - from.y
    const length = Math.hypot(dx, dy) || 1
    const controlX = (from.x + to.x) / 2 + (-dy / length) * edge.curve
    const controlY = (from.y + to.y) / 2 + (dx / length) * edge.curve
    return { from, to, controlX, controlY }
  }
  const edgePath = (edge: MemoryGraphEdge) => {
    const curve = curveOf(edge)
    if (!curve) return ""
    return `M ${curve.from.x} ${curve.from.y} Q ${curve.controlX} ${curve.controlY} ${curve.to.x} ${curve.to.y}`
  }
  const edgeLabelPoint = (edge: MemoryGraphEdge) => {
    const curve = curveOf(edge)
    if (!curve) return { x: 0, y: 0 }
    return {
      x: 0.25 * curve.from.x + 0.5 * curve.controlX + 0.25 * curve.to.x,
      y: 0.25 * curve.from.y + 0.5 * curve.controlY + 0.25 * curve.to.y,
    }
  }
  const edgeActive = (edge: MemoryGraphEdge) => {
    const id = hovered()
    return !!id && (edge.from === id || edge.to === id)
  }
  const typeLabel = (category: MemoryGraphCategory | undefined) =>
    t(TYPE_KEYS[category ?? "project"])
  const scopeLabel = (scope: MemoryScope) =>
    t(scope === "personal" ? "memory.dialog.scope.personal" : "memory.dialog.scope.project")

  const tooltipStyle = (node: MemoryGraphNode): JSX.CSSProperties => {
    const factor = scale()
    const x = viewport.width / 2 + (node.x - MEMORY_GRAPH_WIDTH / 2) * factor
    const y = viewport.height / 2 + (node.y - MEMORY_GRAPH_HEIGHT / 2) * factor
    const below = y < viewport.height / 2
    const width = 236
    const left = Math.min(Math.max(x, width / 2 + 8), Math.max(width / 2 + 8, viewport.width - width / 2 - 8))
    const top = below ? y + node.radius * factor + 10 : y - node.radius * factor - 10
    return {
      position: "absolute",
      left: `${left}px`,
      top: `${top}px`,
      transform: `translate(-50%, ${below ? "0" : "-100%"})`,
      width: `${width}px`,
      "box-sizing": "border-box",
      padding: "12px",
      "border-radius": "10px",
      background: "#ffffff",
      "box-shadow": "0 8px 24px 0 rgba(0, 0, 0, 0.16)",
      "pointer-events": "none",
      "z-index": "10",
    }
  }

  return (
    <div
      data-memory-graph-section
      style={{ flex: "1", "min-height": "0", display: "flex", "flex-direction": "column", gap: "12px" }}
    >
      <style>{`
        @keyframes memory-graph-pop {
          from { opacity: 0; transform: scale(0.72); }
          to { opacity: 1; transform: scale(1); }
        }
        @keyframes memory-graph-spin {
          to { transform: rotate(360deg); }
        }
        [data-memory-graph] .memory-graph-node {
          transform: scale(1);
          transition: transform 160ms ease, box-shadow 160ms ease;
        }
        [data-memory-graph] .memory-graph-node:hover,
        [data-memory-graph] .memory-graph-node:focus-visible {
          transform: scale(1.06);
          z-index: 6;
        }
        [data-memory-graph] .memory-graph-node:focus-visible {
          box-shadow: 0 0 0 3px rgba(10, 89, 247, 0.35), 0 10px 22px rgba(0, 0, 0, 0.16);
        }
      `}</style>
      <div
        style={{
          display: "flex",
          "align-items": "center",
          "justify-content": "space-between",
          gap: "12px",
          "flex-shrink": "0",
        }}
      >
        <span style={{ "font-size": "14px", "line-height": "22px", "font-weight": "700", color: "#191919" }}>
          {t("memory.dialog.graph.title")}
        </span>
        <Show when={graph().total > 0}>
          <span data-memory-graph-summary style={{ "font-size": "12px", "line-height": "20px", color: "#777777" }}>
            {t(
              graph().shown < graph().total
                ? "memory.dialog.graph.summaryTruncated"
                : "memory.dialog.graph.summary",
              { shown: graph().shown, total: graph().total },
            )}
          </span>
        </Show>
      </div>
      <div
        ref={canvasRef}
        data-memory-graph
        style={{
          position: "relative",
          flex: "1",
          "min-height": "220px",
          overflow: "hidden",
          "border-radius": "12px",
          background: "#ffffff",
        }}
      >
        <Show when={graph().total > 0}>
          <div
            style={{
              position: "absolute",
              left: "50%",
              top: "50%",
              width: `${MEMORY_GRAPH_WIDTH}px`,
              height: `${MEMORY_GRAPH_HEIGHT}px`,
              transform: `translate(-50%, -50%) scale(${scale()})`,
              "transform-origin": "center center",
            }}
          >
            <svg
              viewBox={`0 0 ${MEMORY_GRAPH_WIDTH} ${MEMORY_GRAPH_HEIGHT}`}
              width={MEMORY_GRAPH_WIDTH}
              height={MEMORY_GRAPH_HEIGHT}
              style={{ position: "absolute", inset: "0", overflow: "visible", "pointer-events": "none" }}
              aria-hidden="true"
            >
              <For each={graph().edges}>
                {(edge) => (
                  <path
                    d={edgePath(edge)}
                    fill="none"
                    stroke={edgeActive(edge) ? "#7c7c92" : edge.kind === "relation" ? "#9a9aa8" : "#c2c2cf"}
                    stroke-width={edgeActive(edge) ? 1.8 : edge.kind === "relation" ? 1.4 : 1.2}
                    stroke-dasharray={edge.kind === "relation" ? "5 5" : "3 5"}
                    stroke-linecap="round"
                    opacity={hovered() && !edgeActive(edge) ? 0.45 : edge.kind === "relation" ? 0.85 : 0.7}
                    style={{ transition: "stroke 160ms ease, opacity 160ms ease" }}
                  />
                )}
              </For>
            </svg>
            <For each={relationEdges()}>
              {(edge) => {
                const point = () => edgeLabelPoint(edge)
                return (
                  <div
                    data-memory-graph-relation
                    style={{
                      position: "absolute",
                      left: `${point().x}px`,
                      top: `${point().y}px`,
                      transform: "translate(-50%, -50%)",
                      padding: "2px 8px",
                      "border-radius": "999px",
                      background: "rgba(247, 247, 250, 0.94)",
                      color: "#666666",
                      "font-size": "10px",
                      "line-height": "16px",
                      "white-space": "nowrap",
                      "pointer-events": "none",
                      "z-index": "1",
                    }}
                  >
                    {t("memory.dialog.graph.relation.session")}
                  </div>
                )
              }}
            </For>
            <For each={graph().nodes}>
              {(node, index) => {
                const palette = () => paletteOf(node)
                const children = () => (
                  <>
                    <span
                      aria-hidden="true"
                      style={{
                        position: "absolute",
                        left: "18%",
                        top: "12%",
                        width: "30%",
                        height: "18%",
                        "border-radius": "50%",
                        background: "rgba(255, 255, 255, 0.68)",
                        filter: "blur(2px)",
                        "pointer-events": "none",
                      }}
                    />
                    <span style={labelStyle(node)}>{node.kind === "category" ? typeLabel(node.category) : node.label}</span>
                  </>
                )
                const common = {
                  "data-memory-graph-node": node.kind,
                  class: "memory-graph-node",
                } as const
                return (
                  <Show
                    when={node.kind === "memory"}
                    fallback={
                      <div
                        {...common}
                        title={node.kind === "category" ? typeLabel(node.category) : node.label}
                        style={bubbleStyle(node, palette(), index())}
                        onMouseEnter={() => setHovered(node.id)}
                        onMouseLeave={() => setHovered((current) => (current === node.id ? undefined : current))}
                      >
                        {children()}
                      </div>
                    }
                  >
                    <button
                      {...common}
                      type="button"
                      aria-label={`${node.label} ${typeLabel(node.category)}`}
                      style={{ ...bubbleStyle(node, palette(), index()), cursor: props.onOpenMemory ? "pointer" : "default" }}
                      onMouseEnter={() => setHovered(node.id)}
                      onMouseLeave={() => setHovered((current) => (current === node.id ? undefined : current))}
                      onFocus={() => setHovered(node.id)}
                      onBlur={() => setHovered((current) => (current === node.id ? undefined : current))}
                      onClick={() => {
                        if (node.row) props.onOpenMemory?.(node.row)
                      }}
                    >
                      {children()}
                    </button>
                  </Show>
                )
              }}
            </For>
          </div>
        </Show>

        <Show when={props.loading && graph().total === 0}>
          <div
            data-memory-graph-loading
            role="status"
            aria-label={t("common.loading")}
            style={{
              position: "absolute",
              inset: "0",
              display: "flex",
              "align-items": "center",
              "justify-content": "center",
            }}
          >
            <span
              style={{
                width: "24px",
                height: "24px",
                border: "2px solid rgba(0, 0, 0, 0.1)",
                "border-top-color": "#0a59f7",
                "border-radius": "50%",
                animation: "memory-graph-spin 0.8s linear infinite",
              }}
            />
          </div>
        </Show>

        <Show when={!props.loading && graph().total === 0}>
          <Show
            when={props.error}
            fallback={
              <div
                data-memory-graph-empty
                style={{
                  position: "absolute",
                  inset: "0",
                  display: "flex",
                  "flex-direction": "column",
                  "align-items": "center",
                  "justify-content": "center",
                  gap: "12px",
                  padding: "24px",
                  "text-align": "center",
                }}
              >
                <Icon name="brain" size="large" style={{ width: "40px", height: "40px", color: "#c9c9c9" }} />
                <span class="text-14-regular text-text-weak">{t("memory.dialog.graph.empty")}</span>
              </div>
            }
          >
            {(error) => (
              <div
                data-memory-graph-error
                style={{
                  position: "absolute",
                  inset: "0",
                  display: "flex",
                  "flex-direction": "column",
                  "align-items": "center",
                  "justify-content": "center",
                  gap: "12px",
                  padding: "24px",
                  "text-align": "center",
                }}
              >
                <span class="text-14-regular text-text-weak">{error()}</span>
                <Show when={props.onRetry}>
                  <button
                    type="button"
                    data-action="memory-graph-retry"
                    onClick={() => props.onRetry?.()}
                    style={{
                      padding: "5px 16px",
                      "border-radius": "999px",
                      border: "none",
                      background: "#0a59f7",
                      color: "#ffffff",
                      "font-size": "13px",
                      "line-height": "22px",
                      cursor: "pointer",
                    }}
                  >
                    {t("memory.dialog.graph.retry")}
                  </button>
                </Show>
              </div>
            )}
          </Show>
        </Show>

        <Show when={hoveredNode()?.kind === "memory" ? hoveredNode() : undefined}>
          {(node) => (
            <Show when={node().row}>
              {(row) => (
                <div data-memory-graph-tooltip style={tooltipStyle(node())}>
                  <div
                    style={{
                      "font-size": "13px",
                      "line-height": "20px",
                      "font-weight": "600",
                      color: "#191919",
                      display: "-webkit-box",
                      "-webkit-line-clamp": "2",
                      "-webkit-box-orient": "vertical",
                      overflow: "hidden",
                      "word-break": "break-word",
                    }}
                  >
                    {displayTitle(row())}
                  </div>
                  <div style={{ "font-size": "11px", "line-height": "18px", color: "#777777", "margin-top": "4px" }}>
                    {`${typeLabel(node().category)} · ${scopeLabel(row().scope)}`}
                  </div>
                  <div style={{ ...tooltipContentStyle, "margin-top": "8px" }}>{row().content}</div>
                  <Show when={props.onOpenMemory}>
                    <div style={{ "font-size": "11px", "line-height": "18px", color: "#0a59f7", "margin-top": "8px" }}>
                      {t("memory.dialog.graph.editHint")}
                    </div>
                  </Show>
                </div>
              )}
            </Show>
          )}
        </Show>
      </div>
    </div>
  )
}
