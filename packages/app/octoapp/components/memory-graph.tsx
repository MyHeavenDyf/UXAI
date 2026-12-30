// 记忆知识图谱画布:按「项目 → 记忆类目 → 记忆条目」组织成深空星系。
// 主节点是紫色星球,类目是带轨道环的薄荷绿星球,记忆条目是发光星点 + 深色玻璃标签卡;
// 文字用 HTML 承载(换行/截断/悬浮提示),SVG 承载星空、星球、轨道与发光连线。
// 固定坐标系布局后按容器整体缩放居中,保证在弹窗不同尺寸下都不溢出。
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

type PlanetTheme = {
  core: string
  mid: string
  deep: string
  glow: string
  ring: string
  accent: string
}

const ROOT_THEME: PlanetTheme = {
  core: "#f0dcff",
  mid: "#9443fc",
  deep: "#1c0b45",
  glow: "#9443fc",
  ring: "#d4baff",
  accent: "#d6acff",
}

const CATEGORY_THEME: PlanetTheme = {
  core: "#e3fff2",
  mid: "#46ecb4",
  deep: "#053e2a",
  glow: "#46ecb4",
  ring: "#a2ffe2",
  accent: "#84ffcc",
}

const LEAF_THEMES: Record<MemoryGraphCategory, PlanetTheme> = {
  user: {
    core: "#f7e6ff",
    mid: "#b867ff",
    deep: "#220b3c",
    glow: "#9443fc",
    ring: "#d6acff",
    accent: "#d6acff",
  },
  feedback: {
    core: "#e6feff",
    mid: "#15dfff",
    deep: "#04333f",
    glow: "#15dfff",
    ring: "#62f1ff",
    accent: "#62f1ff",
  },
  project: {
    core: "#e6f2ff",
    mid: "#256aff",
    deep: "#081c4b",
    glow: "#256aff",
    ring: "#75b6ff",
    accent: "#75b6ff",
  },
  reference: {
    core: "#e6fff4",
    mid: "#46ecb4",
    deep: "#053e2a",
    glow: "#46ecb4",
    ring: "#a2ffe2",
    accent: "#84ffcc",
  },
}

const THEMES: Record<string, PlanetTheme> = {
  root: ROOT_THEME,
  category: CATEGORY_THEME,
  ...LEAF_THEMES,
}

const alpha = (hex: string, opacity: number) => {
  const value = hex.replace("#", "")
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${opacity})`
}

const themeKeyOf = (node: MemoryGraphNode) =>
  node.kind === "root" ? "root" : node.kind === "category" ? "category" : node.category ?? "project"

const themeOf = (node: MemoryGraphNode) => THEMES[themeKeyOf(node)] ?? ROOT_THEME

const visualRadius = (node: MemoryGraphNode) => (node.kind === "root" ? 62 : node.kind === "category" ? 29 : 8.5)

// 固定种子的星空,保证每次渲染星点位置一致
const STARS = (() => {
  let seed = 20261230
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  return Array.from({ length: 150 }, (_, index) => ({
    x: random() * MEMORY_GRAPH_WIDTH,
    y: random() * MEMORY_GRAPH_HEIGHT,
    r: 0.35 + random() * 1.15,
    opacity: 0.18 + random() * 0.55,
    twinkle: index % 4 === 0,
    delay: -(random() * 7),
  }))
})()

type CardBox = { x: number; y: number; w: number; h: number }

const clampNumber = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)
const nearestCardPoint = (node: MemoryGraphNode, box: CardBox) => ({
  x: clampNumber(node.x, box.x, box.x + box.w),
  y: clampNumber(node.y, box.y, box.y + box.h),
})

// 为记忆星点摆放标签卡:避开主星球、类目星球与类目标签、其他星点和已放好的卡片
const layoutCards = (
  nodes: MemoryGraphNode[],
  categoryLabel: (node: MemoryGraphNode) => string,
  blocked: CardBox[] = [],
) => {
  const result = new Map<string, CardBox>()
  const occupied: CardBox[] = [...blocked]
  const orphans = nodes.filter((node) => node.kind === "memory")
  for (const node of nodes) {
    if (node.kind === "root") {
      const r = 74
      occupied.push({ x: node.x - r, y: node.y - r, w: r * 2, h: r * 2 })
    } else if (node.kind === "category") {
      const r = 45
      occupied.push({ x: node.x - r, y: node.y - r, w: r * 2, h: r * 2 })
      const width = Math.max(68, categoryLabel(node).length * 14 + 28)
      occupied.push({ x: node.x - width / 2, y: node.y + 32, w: width, h: 24 })
    } else {
      const r = 11
      occupied.push({ x: node.x - r, y: node.y - r, w: r * 2, h: r * 2 })
    }
  }
  for (const node of [...orphans].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const w = Math.min(204, Math.max(124, 62 + Math.min(node.label.length, 12) * 11))
    const h = 46
    const gap = 14
    const candidates: Array<[number, number]> = [
      [gap, -h / 2],
      [-w - gap, -h / 2],
      [-w / 2, gap],
      [-w / 2, -h - gap],
      [gap, -h - 3],
      [-w - gap, -h - 3],
      [gap, 3],
      [-w - gap, 3],
      [-w / 2, -h - 28],
      [-w / 2, 28],
      [gap + 16, -h / 2 - 18],
      [-w - gap - 16, -h / 2 - 18],
      [gap + 16, -h / 2 + 18],
      [-w - gap - 16, -h / 2 + 18],
    ]
    let best: CardBox = { x: 8, y: 8, w, h }
    let bestScore = Number.POSITIVE_INFINITY
    for (const [dx, dy] of candidates) {
      const x = clampNumber(node.x + dx, 8, MEMORY_GRAPH_WIDTH - w - 8)
      const y = clampNumber(node.y + dy, 8, MEMORY_GRAPH_HEIGHT - h - 8)
      let score = Math.hypot(x + w / 2 - node.x, y + h / 2 - node.y) * 0.02
      for (const box of occupied) {
        const overlapX = Math.min(x + w, box.x + box.w) - Math.max(x, box.x)
        const overlapY = Math.min(y + h, box.y + box.h) - Math.max(y, box.y)
        if (overlapX > -2 && overlapY > -2) {
          score += (Math.max(0, overlapX) + 2) * (Math.max(0, overlapY) + 2)
        }
      }
      if (score < bestScore) {
        bestScore = score
        best = { x, y, w, h }
      }
    }
    result.set(node.id, best)
    occupied.push(best)
  }
  return result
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
  const nodeById = createMemo(() => new Map(graph().nodes.map((node) => [node.id, node] as const)))
  const relationEdges = createMemo(() => graph().edges.filter((edge) => edge.kind === "relation"))
  const memoryNodes = createMemo(() => graph().nodes.filter((node) => node.kind === "memory"))
  const hoveredNode = createMemo(() => {
    const id = hovered()
    if (!id) return undefined
    return nodeById().get(id)
  })
  const typeLabel = (category: MemoryGraphCategory | undefined) => t(TYPE_KEYS[category ?? "project"])
  const scopeLabel = (scope: MemoryScope) =>
    t(scope === "personal" ? "memory.dialog.scope.personal" : "memory.dialog.scope.project")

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
  const cardLayout = createMemo(() => {
    const relationLabels: CardBox[] = relationEdges().map((edge) => {
      const point = edgeLabelPoint(edge)
      return { x: point.x - 38, y: point.y - 12, w: 76, h: 24 }
    })
    return layoutCards(graph().nodes, (node) => typeLabel(node.category), relationLabels)
  })
  const edgeActive = (edge: MemoryGraphEdge) => {
    const id = hovered()
    return !!id && (edge.from === id || edge.to === id)
  }
  const edgeColor = (edge: MemoryGraphEdge) => {
    if (edge.kind === "relation") return "#62f1ff"
    const to = nodeById().get(edge.to)
    if (to?.kind === "memory") return themeOf(to).accent
    return "#75b6ff"
  }

  const tooltipStyle = (node: MemoryGraphNode): JSX.CSSProperties => {
    const factor = scale()
    const x = viewport.width / 2 + (node.x - MEMORY_GRAPH_WIDTH / 2) * factor
    const y = viewport.height / 2 + (node.y - MEMORY_GRAPH_HEIGHT / 2) * factor
    const below = y < viewport.height / 2
    const width = 236
    const left = Math.min(Math.max(x, width / 2 + 8), Math.max(width / 2 + 8, viewport.width - width / 2 - 8))
    const top = below ? y + 17 * factor + 10 : y - 17 * factor - 10
    const theme = themeOf(node)
    return {
      position: "absolute",
      left: `${left}px`,
      top: `${top}px`,
      transform: `translate(-50%, ${below ? "0" : "-100%"})`,
      width: `${width}px`,
      "box-sizing": "border-box",
      padding: "12px 13px",
      "border-radius": "12px",
      background: "rgba(19, 19, 35, 0.96)",
      border: `1px solid ${alpha(theme.accent, 0.32)}`,
      "box-shadow": `0 12px 32px rgba(0, 0, 0, 0.48), 0 0 24px ${alpha(theme.glow, 0.16)}`,
      "backdrop-filter": "blur(10px)",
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
          from { opacity: 0; transform: scale(0.82); }
          to { opacity: 1; transform: scale(1); }
        }
        @keyframes memory-graph-spin {
          to { transform: rotate(360deg); }
        }
        @keyframes memory-graph-flow {
          from { stroke-dashoffset: 0; }
          to { stroke-dashoffset: -170; }
        }
        @keyframes memory-graph-twinkle {
          0%, 100% { opacity: 0.25; }
          50% { opacity: 0.95; }
        }
        @keyframes memory-graph-breathe {
          0%, 100% { opacity: 0.38; }
          50% { opacity: 0.66; }
        }
        [data-memory-graph] .memory-graph-card {
          transition: border-color 160ms ease, background 160ms ease, box-shadow 160ms ease, transform 160ms ease;
          animation: memory-graph-pop 420ms cubic-bezier(0.2, 0.8, 0.2, 1) backwards;
        }
        [data-memory-graph] .memory-graph-card:hover,
        [data-memory-graph] .memory-graph-card:focus-visible {
          filter: brightness(1.1);
        }
        [data-memory-graph] .memory-graph-card:focus-visible {
          outline: 2px solid rgba(132, 255, 204, 0.7);
          outline-offset: 2px;
        }
        [data-memory-graph] .memory-graph-star {
          animation: memory-graph-twinkle 4.8s ease-in-out infinite;
        }
        [data-memory-graph] .memory-graph-halo {
          animation: memory-graph-breathe 6s ease-in-out infinite;
        }
        [data-memory-graph] .memory-graph-flow {
          animation: memory-graph-flow 3.6s linear infinite;
        }
        @media (prefers-reduced-motion: reduce) {
          [data-memory-graph] .memory-graph-card,
          [data-memory-graph] .memory-graph-star,
          [data-memory-graph] .memory-graph-halo,
          [data-memory-graph] .memory-graph-flow {
            animation: none !important;
          }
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
          "border-radius": "16px",
          background: "radial-gradient(ellipse at 50% 50%, #151027 0%, #07030f 55%, #010108 100%)",
          "box-shadow": "inset 0 0 70px rgba(0, 0, 0, 0.5)",
        }}
      >
        {/* 星云光晕:铺满画布并在星点/星球之后 */}
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            inset: "0",
            "pointer-events": "none",
            background:
              "radial-gradient(ellipse at 61% 8%, rgba(48, 48, 187, 0.42), transparent 44%), radial-gradient(ellipse at 31% 57%, rgba(148, 67, 252, 0.26), transparent 48%)",
          }}
        />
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
              <defs>
                <For each={Object.keys(THEMES)}>
                  {(key) => {
                    const theme = THEMES[key] ?? ROOT_THEME
                    return (
                      <>
                        <radialGradient id={`memory-planet-${key}`} cx="35%" cy="28%" r="78%">
                          <stop offset="0%" stop-color={theme.core} />
                          <stop offset="42%" stop-color={theme.mid} />
                          <stop offset="100%" stop-color={theme.deep} />
                        </radialGradient>
                        <radialGradient id={`memory-halo-${key}`}>
                          <stop offset="0%" stop-color={theme.glow} stop-opacity="0.62" />
                          <stop offset="42%" stop-color={theme.glow} stop-opacity="0.24" />
                          <stop offset="100%" stop-color={theme.glow} stop-opacity="0" />
                        </radialGradient>
                      </>
                    )
                  }}
                </For>
              </defs>

              {/* 星空 */}
              <For each={STARS}>
                {(star) => (
                  <circle
                    cx={star.x}
                    cy={star.y}
                    r={star.r}
                    fill={star.r > 1.1 ? "#b3d6ff" : "#8fb4ff"}
                    opacity={star.opacity}
                    class={star.twinkle ? "memory-graph-star" : undefined}
                    style={star.twinkle ? { "animation-delay": `${star.delay}s` } : undefined}
                  />
                )}
              </For>

              {/* 发光连线 */}
              <For each={graph().edges}>
                {(edge, index) => {
                  const color = edge.kind === "relation" ? "#62f1ff" : edgeColor(edge)
                  const dashed = edge.kind === "relation"
                  const active = edgeActive(edge)
                  const dim = !!hovered() && !active
                  return (
                    <g opacity={dim ? 0.16 : 1} style={{ transition: "opacity 160ms ease" }}>
                      <path
                        d={edgePath(edge)}
                        fill="none"
                        stroke={color}
                        stroke-width={dashed ? 5 : 9}
                        stroke-opacity={dashed ? 0.08 : 0.06}
                        stroke-linecap="round"
                      />
                      <path
                        d={edgePath(edge)}
                        fill="none"
                        stroke={color}
                        stroke-width={dashed ? 1.3 : 2.6}
                        stroke-opacity={dashed ? 0.8 : 0.17}
                        stroke-linecap="round"
                        stroke-dasharray={dashed ? "6 8" : undefined}
                      />
                      <path
                        d={edgePath(edge)}
                        fill="none"
                        stroke={active ? "#ffffff" : color}
                        stroke-width={dashed ? 1.35 : 1.3}
                        stroke-opacity={dashed ? 0.95 : active ? 0.92 : 0.64}
                        stroke-linecap="round"
                        stroke-dasharray={dashed ? "6 8" : undefined}
                      />
                      {!dashed && (
                        <path
                          d={edgePath(edge)}
                          fill="none"
                          stroke="#ffffff"
                          stroke-width="2.4"
                          stroke-linecap="round"
                          stroke-opacity="0.88"
                          stroke-dasharray="3 170"
                          class="memory-graph-flow"
                          style={{ "animation-delay": `${-(index() % 5) * 0.58}s` }}
                        />
                      )}
                    </g>
                  )
                }}
              </For>

              {/* 星点到标签卡的细线 */}
              <For each={memoryNodes()}>
                {(node) => {
                  const box = () => cardLayout().get(node.id)
                  const theme = themeOf(node)
                  return (
                    <Show when={box()}>
                      {(card) => {
                        const point = () => nearestCardPoint(node, card())
                        return (
                          <line
                            x1={node.x}
                            y1={node.y}
                            x2={point().x}
                            y2={point().y}
                            stroke={theme.accent}
                            stroke-opacity={hovered() === node.id ? 0.95 : 0.45}
                            stroke-width="1.1"
                          />
                        )
                      }}
                    </Show>
                  )
                }}
              </For>

              {/* 星球、轨道环与星点 */}
              <For each={graph().nodes}>
                {(node, index) => {
                  const theme = themeOf(node)
                  const key = themeKeyOf(node)
                  const r = visualRadius(node)
                  const haloRadius = node.kind === "root" ? r * 1.72 : node.kind === "category" ? r * 1.8 : r * 2.9
                  return (
                    <g>
                      <circle
                        cx={node.x}
                        cy={node.y}
                        r={haloRadius}
                        fill={`url(#memory-halo-${key})`}
                        opacity={0.58}
                        class="memory-graph-halo"
                        style={{ "animation-delay": `${-(index() % 7) * 0.72}s` }}
                      />
                      {node.kind === "root" && (
                        <>
                          <g transform={`translate(${node.x} ${node.y}) rotate(-22)`}>
                            <ellipse
                              rx={r * 1.56}
                              ry={r * 0.43}
                              fill="none"
                              stroke={alpha(theme.ring, 0.24)}
                              stroke-width="5"
                            />
                            <ellipse
                              rx={r * 1.72}
                              ry={r * 0.5}
                              fill="none"
                              stroke={alpha("#8f9bff", 0.3)}
                              stroke-width="0.9"
                            />
                          </g>
                          <circle
                            cx={node.x}
                            cy={node.y}
                            r={r}
                            fill={`url(#memory-planet-${key})`}
                            stroke={alpha(theme.ring, 0.3)}
                            stroke-width="1.1"
                          />
                          <circle
                            cx={node.x - r * 0.26}
                            cy={node.y - r * 0.3}
                            r={r * 0.26}
                            fill="rgba(255,255,255,0.22)"
                          />
                          <g transform={`translate(${node.x} ${node.y}) rotate(-22)`}>
                            <ellipse
                              rx={r * 1.56}
                              ry={r * 0.43}
                              fill="none"
                              stroke={alpha(theme.ring, 0.72)}
                              stroke-width="1.15"
                            />
                          </g>
                          <g transform={`translate(${node.x} ${node.y}) rotate(28)`}>
                            <ellipse
                              rx={r * 1.36}
                              ry={r * 0.34}
                              fill="none"
                              stroke={alpha("#b7a4ff", 0.34)}
                              stroke-width="0.85"
                            />
                          </g>
                        </>
                      )}
                      {node.kind === "category" && (
                        <>
                          <g transform={`translate(${node.x} ${node.y}) rotate(-24)`}>
                            <ellipse
                              rx={r * 1.52}
                              ry={r * 0.43}
                              fill="none"
                              stroke={alpha(theme.ring, 0.32)}
                              stroke-width="4.4"
                            />
                            <ellipse
                              rx={r * 1.52}
                              ry={r * 0.43}
                              fill="none"
                              stroke={alpha(theme.ring, 0.88)}
                              stroke-width="1"
                            />
                          </g>
                          <circle
                            cx={node.x}
                            cy={node.y}
                            r={r}
                            fill={`url(#memory-planet-${key})`}
                            stroke={alpha(theme.ring, 0.36)}
                            stroke-width="1"
                          />
                          <circle
                            cx={node.x - r * 0.24}
                            cy={node.y - r * 0.28}
                            r={r * 0.27}
                            fill="rgba(255,255,255,0.25)"
                          />
                          <g transform={`translate(${node.x} ${node.y}) rotate(-24)`}>
                            <ellipse
                              rx={r * 1.52}
                              ry={r * 0.43}
                              fill="none"
                              stroke={alpha(theme.ring, 0.62)}
                              stroke-width="0.9"
                              stroke-dasharray="18 9"
                            />
                          </g>
                        </>
                      )}
                      {node.kind === "memory" && (
                        <>
                          <circle
                            cx={node.x}
                            cy={node.y}
                            r={r}
                            fill={`url(#memory-planet-${key})`}
                            stroke={alpha(theme.ring, 0.6)}
                            stroke-width="0.8"
                          />
                          <circle
                            cx={node.x - r * 0.28}
                            cy={node.y - r * 0.3}
                            r={r * 0.3}
                            fill="rgba(255,255,255,0.5)"
                          />
                        </>
                      )}
                    </g>
                  )
                }}
              </For>
            </svg>

            {/* 关系标签(同源对话) */}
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
                      padding: "2px 9px",
                      "border-radius": "999px",
                      background: "rgba(19, 19, 35, 0.88)",
                      border: "1px solid rgba(98, 241, 255, 0.3)",
                      color: "#62f1ff",
                      "font-size": "10px",
                      "line-height": "16px",
                      "white-space": "nowrap",
                      "pointer-events": "none",
                      "z-index": "1",
                      "box-shadow": "0 4px 14px rgba(0, 0, 0, 0.35)",
                    }}
                  >
                    {t("memory.dialog.graph.relation.session")}
                  </div>
                )
              }}
            </For>

            {/* 主星球文字 */}
            <For each={graph().nodes.filter((node) => node.kind === "root")}>
              {(node) => (
                <div
                  data-memory-graph-node="root"
                  style={{
                    position: "absolute",
                    left: `${node.x}px`,
                    top: `${node.y}px`,
                    transform: "translate(-50%, -50%)",
                    width: "112px",
                    "text-align": "center",
                    "pointer-events": "none",
                    "z-index": "2",
                    "font-family": '"HarmonyOS Sans SC", var(--font-family-sans)',
                    color: "#ffffff",
                    "text-shadow": "0 2px 16px rgba(148, 67, 252, 0.75)",
                  }}
                >
                  <div
                    style={{
                      "font-size": node.label.length > 8 ? "16px" : "20px",
                      "line-height": "1.2",
                      "font-weight": "700",
                      display: "-webkit-box",
                      "-webkit-line-clamp": "2",
                      "-webkit-box-orient": "vertical",
                      overflow: "hidden",
                      "word-break": "break-word",
                    }}
                  >
                    {node.label}
                  </div>
                  <div
                    style={{
                      "font-size": "8px",
                      "line-height": "12px",
                      "letter-spacing": "1.2px",
                      color: "rgba(245, 244, 255, 0.62)",
                      "font-weight": "600",
                      "margin-top": "2px",
                    }}
                  >
                    MEMORY ATLAS
                  </div>
                </div>
              )}
            </For>

            {/* 类目标签 */}
            <For each={graph().nodes.filter((node) => node.kind === "category")}>
              {(node) => (
                <div
                  data-memory-graph-node="category"
                  style={{
                    position: "absolute",
                    left: `${node.x}px`,
                    top: `${node.y + 32}px`,
                    transform: "translateX(-50%)",
                    padding: "2px 10px",
                    "border-radius": "8px",
                    background: "rgba(11, 25, 29, 0.94)",
                    border: "1px solid rgba(132, 255, 204, 0.34)",
                    color: "#84ffcc",
                    "font-size": "12px",
                    "line-height": "18px",
                    "font-family": '"HarmonyOS Sans SC", var(--font-family-sans)',
                    "white-space": "nowrap",
                    "pointer-events": "none",
                    "z-index": "2",
                    "box-shadow": "0 4px 16px rgba(0, 0, 0, 0.35)",
                  }}
                >
                  {typeLabel(node.category)}
                </div>
              )}
            </For>

            {/* 记忆星点的点击热区 */}
            <For each={memoryNodes()}>
              {(node) => {
                const theme = themeOf(node)
                return (
                  <div
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      left: `${node.x - 14}px`,
                      top: `${node.y - 14}px`,
                      width: "28px",
                      height: "28px",
                      "border-radius": "50%",
                      cursor: props.onOpenMemory ? "pointer" : "default",
                      "z-index": "3",
                    }}
                    onMouseEnter={() => setHovered(node.id)}
                    onMouseLeave={() => setHovered((current) => (current === node.id ? undefined : current))}
                    onClick={() => {
                      if (node.row) props.onOpenMemory?.(node.row)
                    }}
                    title={node.label}
                  >
                    <span
                      style={{
                        position: "absolute",
                        inset: "0",
                        margin: "auto",
                        width: "10px",
                        height: "10px",
                        "border-radius": "50%",
                        "box-shadow": `0 0 14px ${theme.glow}`,
                      }}
                    />
                  </div>
                )
              }}
            </For>

            {/* 记忆标签卡 */}
            <For each={memoryNodes()}>
              {(node, index) => {
                const theme = themeOf(node)
                const box = () => cardLayout().get(node.id)
                const active = () => hovered() === node.id
                return (
                  <Show when={box()}>
                    {(card) => (
                      <button
                        type="button"
                        data-memory-graph-node="memory"
                        class="memory-graph-card"
                        aria-label={`${node.label} ${typeLabel(node.category)}`}
                        style={{
                          position: "absolute",
                          left: `${card().x}px`,
                          top: `${card().y}px`,
                          width: `${card().w}px`,
                          height: `${card().h}px`,
                          display: "flex",
                          "flex-direction": "column",
                          "justify-content": "center",
                          gap: "3px",
                          padding: "0 10px 0 12px",
                          "box-sizing": "border-box",
                          "border-radius": "10px",
                          border: `1px solid ${alpha(theme.accent, active() ? 0.9 : 0.28)}`,
                          background: active() ? "rgba(57, 48, 85, 0.92)" : "rgba(19, 19, 35, 0.82)",
                          "backdrop-filter": "blur(6px)",
                          "box-shadow": active()
                            ? `0 0 22px ${alpha(theme.accent, 0.28)}, 0 8px 20px rgba(0, 0, 0, 0.35)`
                            : "0 8px 18px rgba(0, 0, 0, 0.28)",
                          color: "#f5f4ff",
                          "text-align": "left",
                          "font-family": '"HarmonyOS Sans SC", var(--font-family-sans)',
                          cursor: props.onOpenMemory ? "pointer" : "default",
                          "z-index": "4",
                          transform: active() ? "translateY(-1px)" : "none",
                          "animation-delay": `${Math.min(index() * 24, 300)}ms`,
                        }}
                        onMouseEnter={() => setHovered(node.id)}
                        onMouseLeave={() => setHovered((current) => (current === node.id ? undefined : current))}
                        onFocus={() => setHovered(node.id)}
                        onBlur={() => setHovered((current) => (current === node.id ? undefined : current))}
                        onClick={() => {
                          if (node.row) props.onOpenMemory?.(node.row)
                        }}
                      >
                        <span style={{ display: "flex", "align-items": "center", gap: "6px", "min-width": "0" }}>
                          <span
                            aria-hidden="true"
                            style={{
                              width: "6px",
                              height: "6px",
                              "border-radius": "50%",
                              background: theme.accent,
                              "box-shadow": `0 0 8px ${theme.accent}`,
                              "flex-shrink": "0",
                            }}
                          />
                          <span
                            style={{
                              flex: "1",
                              "min-width": "0",
                              overflow: "hidden",
                              "text-overflow": "ellipsis",
                              "white-space": "nowrap",
                              "font-size": "12px",
                              "line-height": "17px",
                              "font-weight": "600",
                              color: "#f5f4ff",
                            }}
                          >
                            {node.label}
                          </span>
                        </span>
                        <span
                          style={{
                            "margin-left": "12px",
                            overflow: "hidden",
                            "text-overflow": "ellipsis",
                            "white-space": "nowrap",
                            "font-size": "10.5px",
                            "line-height": "14px",
                            color: alpha(theme.accent, 0.78),
                          }}
                        >
                          {`${typeLabel(node.category)} · ${scopeLabel(node.row?.scope ?? "project")}`}
                        </span>
                      </button>
                    )}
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
                border: "2px solid rgba(255, 255, 255, 0.14)",
                "border-top-color": "#84ffcc",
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
                <Icon name="brain" size="large" style={{ width: "40px", height: "40px", color: "rgba(245, 244, 255, 0.3)" }} />
                <span class="text-14-regular" style={{ color: "rgba(245, 244, 255, 0.62)" }}>
                  {t("memory.dialog.graph.empty")}
                </span>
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
                <span class="text-14-regular" style={{ color: "rgba(245, 244, 255, 0.68)" }}>
                  {error()}
                </span>
                <Show when={props.onRetry}>
                  <button
                    type="button"
                    data-action="memory-graph-retry"
                    onClick={() => props.onRetry?.()}
                    style={{
                      padding: "6px 16px",
                      "border-radius": "10px",
                      border: "none",
                      background: "linear-gradient(118deg, #2465f2, #584bea)",
                      color: "#ffffff",
                      "font-size": "13px",
                      "line-height": "22px",
                      "box-shadow": "0 4px 16px rgba(55, 110, 248, 0.35)",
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
                      color: "#f5f4ff",
                      display: "-webkit-box",
                      "-webkit-line-clamp": "2",
                      "-webkit-box-orient": "vertical",
                      overflow: "hidden",
                      "word-break": "break-word",
                    }}
                  >
                    {displayTitle(row())}
                  </div>
                  <div
                    style={{
                      "font-size": "11px",
                      "line-height": "18px",
                      color: alpha(themeOf(node()).accent, 0.86),
                      "margin-top": "4px",
                    }}
                  >
                    {`${typeLabel(node().category)} · ${scopeLabel(row().scope)}`}
                  </div>
                  <div
                    style={{
                      "margin-top": "8px",
                      "font-size": "12px",
                      "line-height": "18px",
                      color: "rgba(245, 244, 255, 0.68)",
                      display: "-webkit-box",
                      "-webkit-line-clamp": "3",
                      "-webkit-box-orient": "vertical",
                      overflow: "hidden",
                      "word-break": "break-word",
                    }}
                  >
                    {row().content}
                  </div>
                  <Show when={props.onOpenMemory}>
                    <div style={{ "font-size": "11px", "line-height": "18px", color: "#84ffcc", "margin-top": "8px" }}>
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
