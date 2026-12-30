// 记忆知识图谱画布:参照 Octo-Memory-Atlas 的「3D 记忆空间 · 星系」实现。
// 节点带三维坐标,按 yaw/pitch 旋转后透视投影;星球用内嵌纹理 + 呼吸光晕,类目星球带轨道环,
// 连线是多层叠加的发光光束并带沿线移动的光点;星云背景与星点闪烁同样来自参考实现。
// 星球与连线画在 SVG 里,标签卡用 HTML 承载(换行/截断/悬浮提示),整体按容器等比缩放。
import { For, Show, createEffect, createMemo, createSignal, onCleanup, type Component, type JSX } from "solid-js"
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
import planetPurple from "./assets/memory-planet-purple.webp"
import planetMint from "./assets/memory-planet-mint.webp"
import planetGold from "./assets/memory-planet-gold.webp"
import planetMars from "./assets/memory-planet-mars.webp"
import planetPearl from "./assets/memory-planet-pearl.webp"

const TYPE_KEYS: Record<MemoryGraphCategory, string> = {
  user: "memory.dialog.type.user",
  feedback: "memory.dialog.type.feedback",
  project: "memory.dialog.type.project",
  reference: "memory.dialog.type.reference",
}

// 配色与纹理键沿用参考实现:类目 mint、记忆按类型映射到 gold/iris/mars
const TURQ = "#84ffcc"
const ICE = "#75b6ff"
const GOLD = "#62f1ff"
const IRIS = "#d6acff"
const GLOW: Record<string, string> = {
  purple: "#9443fc",
  mint: "#46ecb4",
  gold: "#15dfff",
  mars: "#256aff",
  pearl: "#b1c2d1",
  indigo: "#3030bb",
}
const TEXTURES: Record<string, string> = {
  purple: planetPurple,
  mint: planetMint,
  gold: planetGold,
  mars: planetMars,
  pearl: planetPearl,
}
const CATEGORY_TEXTURE: Record<MemoryGraphCategory, string> = {
  user: "purple",
  feedback: "gold",
  project: "mars",
  reference: "pearl",
}
const CATEGORY_COLOR: Record<MemoryGraphCategory, string> = {
  user: IRIS,
  feedback: GOLD,
  project: ICE,
  reference: "#ccd3dd",
}

const textureOf = (node: MemoryGraphNode) =>
  node.kind === "root" ? "purple" : node.kind === "category" ? "mint" : CATEGORY_TEXTURE[node.category ?? "project"]
const colorOf = (node: MemoryGraphNode) =>
  node.kind === "root" ? ICE : node.kind === "category" ? TURQ : CATEGORY_COLOR[node.category ?? "project"]

const PI = Math.PI
const rd = (x: number) => Math.round(x * 10) / 10
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)

// 固定种子的星点(与参考的 random3 同一算法),保证每次渲染位置一致
const DUST = (() => {
  let uid = 27
  const random = () => (uid = (uid * 16807) % 2147483647) / 2147483647
  return Array.from({ length: 490 }, () => [random(), random(), random()] as [number, number, number])
})()

type Projected = MemoryGraphNode & { px: number; py: number; depth: number; k: number }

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
  // yaw/pitch 为视角,mag 为缩放;自动旋转单独开关且默认关闭(与参考的"自动旋转"一致),
  // 星球呼吸、光点移动等动效不受它影响,始终运行
  const [view, setView] = createStore({ yaw: 0, pitch: 0, mag: 1 })
  const [spinning, setSpinning] = createSignal(false)
  const [hovered, setHovered] = createSignal<string | undefined>()
  // 选中的记忆:点击卡片或相连星点后固定显示详情卡(悬浮只做高亮);点击空白处取消
  const [selected, setSelected] = createSignal<string | undefined>()
  const [clock, setClock] = createSignal(0)
  let canvasRef: HTMLDivElement | undefined
  let frame = 0
  let last = 0
  let elapsed = 0

  const graph = createMemo(() =>
    buildMemoryGraph(props.rows, { rootLabel: props.rootLabel || t("memory.dialog.graph.root") }),
  )
  const compact = createMemo(() => viewport.width > 0 && viewport.width < 660)
  const unit = createMemo(() => view.mag * (compact() ? 0.435 : 0.91))
  const scale = createMemo(() => {
    if (!viewport.width || !viewport.height) return 1
    return Math.max(0.25, Math.min(viewport.width / MEMORY_GRAPH_WIDTH, viewport.height / MEMORY_GRAPH_HEIGHT))
  })
  const nodeById = createMemo(() => new Map(graph().nodes.map((node) => [node.id, node] as const)))
  const relationEdges = createMemo(() => graph().edges.filter((edge) => edge.kind === "relation"))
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

  // 旋转与透视投影(与参考的 rot/project 一致)
  const rotate = (x: number, y: number, z: number): [number, number, number] => {
    const c = Math.cos(view.yaw)
    const s = Math.sin(view.yaw)
    const r = Math.cos(view.pitch)
    const tg = Math.sin(view.pitch)
    const zz = z * c - x * s
    return [x * c + z * s, y * r - zz * tg, zz * r + y * tg]
  }
  const project = (node: MemoryGraphNode): Projected => {
    const [x, y, z] = rotate(node.x, node.y, node.z)
    const k = 1000 / (1000 - z)
    return { ...node, px: MEMORY_GRAPH_WIDTH / 2 + x * k * unit(), py: MEMORY_GRAPH_HEIGHT / 2 + y * k * unit(), depth: z, k }
  }
  const projected = createMemo(() => graph().nodes.map(project))

  // 标签卡避让(与参考 paint() 中的 test/score/busy 一致):星点、类目星球与类目标签先登记为占用区,
  // 每张卡片在优先方向的多个候选位置里选与占用区不重叠且离星点最近的一个
  type Box = { x: number; y: number; w: number; h: number; tag?: boolean }
  const cardWidth = (node: Projected) =>
    compact() ? Math.min(146, 32 + 12 * node.label.length) : clamp(34 + 14 * node.label.length, 160, 244)
  const cardLayout = createMemo(() => {
    const busy: Box[] = []
    for (const node of projected()) {
      const r = node.kind === "memory" ? 21 : node.kind === "root" ? Math.max(25, 76 * unit()) : 32
      busy.push({ x: node.px - r, y: node.py - r, w: r * 2, h: r * 2 })
    }
    for (const edge of relationEdges()) {
      const a = projected().find((node) => node.id === edge.from)
      const b = projected().find((node) => node.id === edge.to)
      if (!a || !b) continue
      const x = (a.px + b.px) / 2
      const y = (a.py + b.py) / 2
      busy.push({ x: x - 38, y: y - 12, w: 76, h: 24 })
    }
    const result = new Map<string, Box>()
    const pad = compact() ? 5 : 9
    for (const node of projected().filter((item) => item.kind === "memory")) {
      const w = cardWidth(node)
      const h = compact() ? 31 : 51
      const base = clamp((node.px - MEMORY_GRAPH_WIDTH / 2) / (compact() ? 105 : 185), -1, 1) * w * 0.38 - w / 2
      const prefer = node.py < MEMORY_GRAPH_HEIGHT / 2 ? -1 : 1
      const dy = prefer * (23 + h / 2) - h / 2
      let best = Number.POSITIVE_INFINITY
      let x = 7
      let y = 7
      const test = (dx: number, oy: number) => {
        const u = clamp(node.px + dx, 12, MEMORY_GRAPH_WIDTH - 12 - w)
        const v = clamp(node.py + oy, 22, MEMORY_GRAPH_HEIGHT - 22 - h)
        let score =
          Math.hypot(Math.max(0, u - node.px, node.px - u - w), Math.max(0, v - node.py, node.py - v - h)) +
          0.3 * Math.hypot(u - node.px - base, v - node.py - dy)
        if (score >= best) return
        for (const box of busy) {
          const ox = Math.min(u + w, box.x + box.w) - Math.max(u, box.x) + pad
          const oy = Math.min(v + h, box.y + box.h) - Math.max(v, box.y) + pad
          if (ox > 0 && oy > 0) score += box.tag ? 5000 + ox * oy : 200 + ox * oy * 0.6
          if (score >= best) return
        }
        best = score
        x = u
        y = v
      }
      for (const dir of [prefer, -prefer]) {
        for (let step = 0; step <= (compact() ? 12 : 8); step++) {
          const off = dir * (23 + h / 2 + (step * (h + pad)) / 2) - h / 2
          for (const dx of [base, -w / 2, -w + 9, -9, 23, -w - 23, -MEMORY_GRAPH_WIDTH, MEMORY_GRAPH_WIDTH]) test(dx, off)
        }
        for (const j of [0, 1, -1, 2, -2]) test(dir > 0 ? 24 : -w - 24, (j * h) / 2 - h / 2)
      }
      const box = { x, y, w, h, tag: true }
      result.set(node.id, box)
      busy.push(box)
    }
    return result
  })

  // 轨道环:把倾斜的三维椭圆按相机方向切成前后两半(与参考的 rings3 一致)
  const ringPaths = (p: Projected, r: number, main: boolean, index: number) => {
    const tilt = main ? -0.36 : [0.43, -0.51, 0.32, -0.27, 0.53][index % 5]
    const e = main ? 0.29 : 0.34
    const c = Math.cos(tilt)
    const s = Math.sin(tilt)
    const u = rotate(c, s, 0)
    const v = rotate(-s * e, c * e, Math.sqrt(1 - e * e))
    const cam = [(MEMORY_GRAPH_WIDTH / 2 - p.px) / unit(), (MEMORY_GRAPH_HEIGHT / 2 - p.py) / unit(), 1000]
    const dot = (a: number[]) => a.reduce((sum, q, i) => sum + q * (cam[i] ?? 0), 0)
    const t0 = Math.atan2(dot(v), dot(u)) - PI / 2
    const arc = (radius: number, front: boolean) => {
      let d = ""
      for (let i = 0; i <= 52; i++) {
        const angle = t0 + (front ? 0 : PI) + (i * PI) / 52
        const a = radius * Math.cos(angle)
        const b = radius * Math.sin(angle)
        // 与参考的 rings3 一致:环上点的世界坐标经 rot 后直接作为屏幕偏移(已含 unit),深度不做缩放
        const z = a * u[2] + b * v[2]
        const f = 1 / (1 - z / 1000)
        d += `${i ? "L" : "M"}${rd(MEMORY_GRAPH_WIDTH / 2 + (p.px - MEMORY_GRAPH_WIDTH / 2) * f + (a * u[0] + b * v[0]) * f)} ${rd(MEMORY_GRAPH_HEIGHT / 2 + (p.py - MEMORY_GRAPH_HEIGHT / 2) * f + (a * u[1] + b * v[1]) * f)}`
      }
      return d
    }
    const half = (front: boolean) =>
      (main ? [[1.48, 1, 0.54], [1.63, 5, 0.22], [1.67, 1.55, 0.95], [1.78, 0.8, 0.69]] : [[1.48, 2.8, 0.26], [1.55, 1, 0.88]])
        .map(([scale, w, opacity]) => ({ d: arc(scale * r, front), w, opacity }))
    return { back: half(false), front: half(true), color: main ? "#d4baff" : "#a2ffe2" }
  }

  // 呼吸/脉动的相位(与参考的 refreshLight 一致)
  const wave = (i: number) => 0.5 - 0.5 * Math.cos(2 * PI * (clock() / 6 - i * 0.213))

  // 呼吸/闪烁的时钟:始终运行(页面隐藏时暂停)
  createEffect(() => {
    if (typeof document === "undefined" || document.hidden) return
    const tick = (time: number) => {
      if (!last || time - last >= 32) {
        elapsed += last ? Math.min(90, time - last) / 1000 : 0
        setClock(elapsed)
        last = time
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    onCleanup(() => cancelAnimationFrame(frame))
  })
  // 自动旋转:与参考的 spinSpace 一致,按帧间隔缓慢增加 yaw;开启状态下才启动循环
  createEffect(() => {
    if (!spinning()) return
    let previous = 0
    let spinFrame = 0
    const spin = (time: number) => {
      if (!previous || time - previous >= 40) {
        setView("yaw", (yaw) => yaw + Math.min(64, time - (previous || time)) * 0.00019)
        previous = time
      }
      spinFrame = requestAnimationFrame(spin)
    }
    spinFrame = requestAnimationFrame(spin)
    onCleanup(() => cancelAnimationFrame(spinFrame))
  })

  const pointer = { x: 0, y: 0, yaw: 0, pitch: 0, active: false }
  const onPointerDown = (event: PointerEvent & { currentTarget: HTMLDivElement }) => {
    if (event.button !== 0) return
    const onNode = event.target instanceof Element && !!event.target.closest("[data-memory-graph-node], [data-memory-graph-tooltip]")
    if (onNode) return
    event.preventDefault()
    // 按在空白处:收起详情卡并开始拖拽旋转(与参考一致);按在卡片/星点上则不捕获指针,
    // 否则 pointerup 会被强制派发给画布,卡片自己的 click 就不会触发
    setSpinning(false)
    setSelected(undefined)
    pointer.active = true
    pointer.x = event.clientX
    pointer.y = event.clientY
    pointer.yaw = view.yaw
    pointer.pitch = view.pitch
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const onPointerMove = (event: PointerEvent) => {
    if (!pointer.active) return
    setView({
      yaw: pointer.yaw + (event.clientX - pointer.x) * 0.008,
      pitch: clamp(pointer.pitch - (event.clientY - pointer.y) * 0.008, -1.55, 1.55),
    })
  }
  const onPointerUp = () => {
    pointer.active = false
  }
  const onWheel = (event: WheelEvent) => {
    event.preventDefault()
    setView("mag", (mag) => clamp(mag * Math.exp(-event.deltaY * 0.0015), 0.48, 2.1))
  }
  const reset = () => {
    setView({ yaw: 0, pitch: 0, mag: 1 })
  }

  const svgStyle = () => ({ position: "absolute" as const, inset: "0", overflow: "visible" as const, "pointer-events": "none" as const })
  const edgeColor = (edge: MemoryGraphEdge) => (edge.kind === "relation" ? GOLD : colorOf(nodeById().get(edge.to) ?? nodeById().get("root")!))
  const edgeActive = (edge: MemoryGraphEdge) => {
    const id = hovered()
    return !!id && (edge.from === id || edge.to === id)
  }
  const edgeIndex = (edge: MemoryGraphEdge, index: number) => (edge.kind === "relation" ? 3 + index : 10 + index)

  const tooltipStyle = (node: Projected): JSX.CSSProperties => {
    const factor = scale()
    const x = node.px * factor
    const y = node.py * factor
    // 详情卡朝画布外侧展开(星点在上半区就向上、在下半区就向下),避免盖住其他标签卡;
    // 预估高度约 150px,外侧放不下时翻到另一侧,保证整张卡都在画布内
    const height = 150
    const gap = 16 * factor + 10
    let outward = y < viewport.height / 2 ? -1 : 1
    if (outward < 0 ? y - gap - height < 8 : y + gap + height > viewport.height - 8) outward = -outward
    const width = 236
    const left = Math.min(Math.max(x, width / 2 + 8), Math.max(width / 2 + 8, viewport.width - width / 2 - 8))
    const top = y + outward * gap
    return {
      position: "absolute",
      left: `${left}px`,
      top: `${top}px`,
      transform: `translate(-50%, ${outward < 0 ? "-100%" : "0"})`,
      width: `${width}px`,
      "box-sizing": "border-box",
      padding: "12px 13px",
      "border-radius": "12px",
      background: "rgba(19, 19, 35, 0.96)",
      border: "1px solid rgba(214, 172, 255, 0.32)",
      "box-shadow": "0 12px 32px rgba(0, 0, 0, 0.48), 0 0 24px rgba(148, 67, 252, 0.16)",
      "backdrop-filter": "blur(10px)",
      cursor: props.onOpenMemory ? "pointer" : "default",
      "z-index": "10",
    }
  }

  return (
    <div
      data-memory-graph-section
      style={{ flex: "1", "min-height": "0", display: "flex", "flex-direction": "column", gap: "12px" }}
    >
      <style>{`
        @keyframes memory-graph-spin { to { transform: rotate(360deg); } }
        [data-memory-graph] .memory-graph-card { transition: border-color 160ms ease, background 160ms ease, transform 160ms ease; }
        [data-memory-graph] .memory-graph-card:hover, [data-memory-graph] .memory-graph-card:focus-visible { filter: brightness(1.1); }
        [data-memory-graph] .memory-graph-card:focus-visible { outline: 2px solid rgba(132, 255, 204, 0.7); outline-offset: 2px; }
        [data-memory-graph] .memory-graph-card, [data-memory-graph] .memory-graph-hit { cursor: pointer; }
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
          <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
            <button
              type="button"
              data-action="memory-graph-motion"
              aria-pressed={spinning()}
              onClick={() => setSpinning((value) => !value)}
              style={{ "font-size": "12px", "line-height": "20px", color: "#777777", background: "none", border: "1px solid #dfdfdf", "border-radius": "999px", padding: "2px 10px", cursor: "pointer" }}
            >
              {spinning() ? "Ⅱ 暂停旋转" : "▷ 自动旋转"}
            </button>
            <button
              type="button"
              data-action="memory-graph-reset"
              onClick={reset}
              style={{ "font-size": "12px", "line-height": "20px", color: "#777777", background: "none", border: "1px solid #dfdfdf", "border-radius": "999px", padding: "2px 10px", cursor: "pointer" }}
            >
              {t("memory.dialog.graph.reset")}
            </button>
            <span data-memory-graph-summary style={{ "font-size": "12px", "line-height": "20px", color: "#777777" }}>
              {t(
                graph().shown < graph().total
                  ? "memory.dialog.graph.summaryTruncated"
                  : "memory.dialog.graph.summary",
                { shown: graph().shown, total: graph().total },
              )}
            </span>
          </div>
        </Show>
      </div>
      <div
        ref={canvasRef}
        data-memory-graph
        tabIndex={-1}
        style={{
          position: "relative",
          flex: "1",
          "min-height": "220px",
          overflow: "hidden",
          "border-radius": "18px",
          // 深空背景放在容器上:没有记忆时空态/加载态/错误态也落在同一张深色画布上
          background: "radial-gradient(ellipse at 50% 50%, #151027 0%, #07030f 55%, #010108 100%)",
          "box-shadow": "inset 0 0 70px rgba(0, 0, 0, 0.5)",
          cursor: "grab",
          "touch-action": "none",
          "user-select": "none",
          "-webkit-user-select": "none",
          outline: "none",
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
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
              style={svgStyle()}
              aria-hidden="true"
            >
              <defs>
                <radialGradient id="memory-cosmic">
                  <stop stop-color="#151027" />
                  <stop offset="1" stop-color="#010108" />
                </radialGradient>
                <For each={Object.keys(GLOW)}>
                  {(key) => (
                    <radialGradient id={`memory-glow-${key}`}>
                      <stop stop-color={GLOW[key]} />
                      <stop offset=".44" stop-color={GLOW[key]} stop-opacity=".39" />
                      <stop offset="1" stop-color={GLOW[key]} stop-opacity="0" />
                    </radialGradient>
                  )}
                </For>
                <For each={Object.keys(TEXTURES)}>
                  {(key) => (
                    <image id={`memory-tx-${key}`} x="-1" y="-1" width="2" height="2" href={TEXTURES[key]} />
                  )}
                </For>
              </defs>

              {/* 星云背景与星点(与参考的 background 一致) */}
              <rect width="100%" height="100%" fill="url(#memory-cosmic)" />
              <circle cx={MEMORY_GRAPH_WIDTH * 0.61} cy={MEMORY_GRAPH_HEIGHT * 0.08} r={MEMORY_GRAPH_HEIGHT * 0.74} fill="url(#memory-glow-indigo)" opacity=".26" />
              <circle cx={MEMORY_GRAPH_WIDTH * 0.31} cy={MEMORY_GRAPH_HEIGHT * 0.57} r={MEMORY_GRAPH_HEIGHT * 0.51} fill="url(#memory-glow-purple)" opacity=".18" />
              <For each={DUST.slice(0, 68)}>
                {([x, y, k], i) => (
                  <circle cx={x * MEMORY_GRAPH_WIDTH} cy={y * MEMORY_GRAPH_HEIGHT} r={0.32 + k * 0.88} fill="#b3d6ff" opacity={0.05 + 0.51 * wave(i() * 1.53)} />
                )}
              </For>
              <For each={DUST.slice(68)}>
                {([x, y, k]) => <circle cx={x * MEMORY_GRAPH_WIDTH} cy={y * MEMORY_GRAPH_HEIGHT} r={0.3 + k * 0.9} fill="#8fb4ff" opacity={0.12 + k * 0.4} />}
              </For>

              {/* 发光光束(与参考的 beam 一致:多层描边 + 沿线移动的光点) */}
              <For each={graph().edges}>
                {(edge, index) => {
                  const from = () => projected().find((node) => node.id === edge.from)
                  const to = () => projected().find((node) => node.id === edge.to)
                  const d = () => {
                    const a = from()
                    const b = to()
                    return a && b ? `M${rd(a.px)} ${rd(a.py)}L${rd(b.px)} ${rd(b.py)}` : ""
                  }
                  const conflict = edge.kind === "relation"
                  const color = () => edgeColor(edge)
                  const idx = edgeIndex(edge, index())
                  const active = () => edgeActive(edge)
                  const travel = () => {
                    const a = from()
                    const b = to()
                    if (!a || !b) return { x: 0, y: 0, opacity: 0 }
                    const f = (clock() / 6 + idx * 0.237) % 1
                    return {
                      x: a.px + (b.px - a.px) * f,
                      y: a.py + (b.py - a.py) * f,
                      opacity: 0.96 * Math.sin(PI * f) ** 2,
                    }
                  }
                  return (
                    <g
                      fill="none"
                      stroke-linecap="round"
                      opacity={hovered() && !active() ? 0.16 : active() ? 1 : 0.85}
                      stroke-dasharray={conflict ? "6 8" : undefined}
                    >
                      <g opacity={0.52 + 0.48 * wave(idx)}>
                        <For each={[[15, 0.05], [9, 0.1], [5, 0.22], [2.5, 0.75], [1, 0.98]]}>
                          {([w, o]) => (
                            <path d={d()} stroke={w === 1 ? "#eafaff" : color()} stroke-width={w * (active() ? 1.32 : 1)} opacity={o} />
                          )}
                        </For>
                      </g>
                      <Show when={!conflict}>
                        <g transform={`translate(${rd(travel().x)} ${rd(travel().y)})`} opacity={travel().opacity}>
                          <circle r="8" fill={color()} opacity=".09" />
                          <circle r="4.2" fill={color()} opacity=".33" />
                          <circle r="1.95" fill="#fff" />
                        </g>
                      </Show>
                    </g>
                  )
                }}
              </For>

              {/* 星点到标签卡的连线:终点落在卡片最近的一条边上(与参考的 lines 段一致) */}
              <For each={projected().filter((node) => node.kind === "memory")}>
                {(node) => {
                  const box = () => cardLayout().get(node.id)
                  return (
                    <Show when={box()}>
                      {(box) => (
                        <line
                          x1={node.px}
                          y1={node.py}
                          x2={clamp(node.px, box().x + 8, box().x + box().w - 8)}
                          y2={clamp(node.py, box().y + 7, box().y + box().h - 7)}
                          stroke={colorOf(node)}
                          stroke-opacity={hovered() === node.id || selected() === node.id ? 1 : 0.65}
                          stroke-width="1.4"
                          stroke-linecap="round"
                        />
                      )}
                    </Show>
                  )
                }}
              </For>

              {/* 星球:按深度排序,远处在标签下、近处在标签上(与参考的 far/near 一致) */}
              <For each={[...projected()].sort((a, b) => a.depth - b.depth)}>
                {(node, index) => {
                  const key = textureOf(node)
                  const r = node.kind === "root" ? node.radius * unit() : node.kind === "category" ? node.radius * node.k * (compact() ? 0.73 : 1) : node.radius * node.k * (compact() ? 0.73 : 1)
                  const ring = node.kind === "category" || node.kind === "root" ? ringPaths(node, r, node.kind === "root", node.kind === "root" ? -1 : index()) : undefined
                  return (
                    <g>
                      <Show when={ring}>{(ring) => <For each={ring().back}>{(p) => <path d={p.d} stroke={ring().color} stroke-width={p.w} opacity={p.opacity} fill="none" />}</For>}</Show>
                      <For each={[0, 1]}>
                        {(k) => (
                          <circle cx={node.px} cy={node.py} r={r * 1.6} fill={`url(#memory-glow-${key})`} opacity={k === 0 ? 0.3 + 0.66 * wave(index()) : 0.23 + 0.55 * wave(index())} />
                        )}
                      </For>
                      <use
                        href={`#memory-tx-${key}`}
                        transform={`translate(${node.px} ${node.py}) rotate(${(node.kind === "memory" ? index() : index()) * 71 + view.yaw * 10}) scale(${r})`}
                      />
                      <Show when={node.kind === "memory" && selected() === node.id}>
                        <circle cx={node.px} cy={node.py} r={r + 9} fill="none" stroke="#ffffff" stroke-width="2" />
                      </Show>
                      <Show when={ring}>{(ring) => <For each={ring().front}>{(p) => <path d={p.d} stroke={ring().color} stroke-width={p.w} opacity={p.opacity} fill="none" />}</For>}</Show>
                    </g>
                  )
                }}
              </For>
            </svg>

            {/* 主星球文字 */}
            <For each={projected().filter((node) => node.kind === "root")}>
              {(node) => (
                <div
                  data-memory-graph-node="root"
                  style={{
                    position: "absolute",
                    left: `${node.px}px`,
                    top: `${node.py}px`,
                    transform: "translate(-50%, -50%)",
                    width: "120px",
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
                      "font-size": compact() ? "13px" : node.label.length > 8 ? "16px" : "20px",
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
                  <div style={{ "font-size": "8px", "line-height": "12px", "letter-spacing": "1.2px", color: "rgba(245, 244, 255, 0.62)", "font-weight": "600", "margin-top": "2px" }}>
                    MEMORY ATLAS
                  </div>
                </div>
              )}
            </For>

            {/* 类目标签 */}
            <For each={projected().filter((node) => node.kind === "category")}>
              {(node) => (
                <div
                  data-memory-graph-node="category"
                  style={{
                    position: "absolute",
                    left: `${clamp(node.px, (typeLabel(node.category).length * 14 + 14) / 2 + 2, MEMORY_GRAPH_WIDTH - (typeLabel(node.category).length * 14 + 14) / 2 - 2)}px`,
                    top: `${node.py + node.radius * node.k + 17}px`,
                    transform: "translateX(-50%)",
                    padding: "2px 10px",
                    "border-radius": "8px",
                    background: "#0b191d",
                    border: "1px solid #375048",
                    color: TURQ,
                    "font-size": compact() ? "11px" : "12px",
                    "line-height": "18px",
                    "font-family": '"HarmonyOS Sans SC", var(--font-family-sans)',
                    "white-space": "nowrap",
                    "pointer-events": "none",
                    "z-index": "2",
                  }}
                >
                  {typeLabel(node.category)}
                </div>
              )}
            </For>

            {/* 记忆标签卡(与参考的 label3 一致,位置由避让算法给出) */}
            <For each={projected().filter((node) => node.kind === "memory").reverse()}>
              {(node) => {
                const color = colorOf(node)
                const active = () => hovered() === node.id
                const h = compact() ? 31 : 51
                return (
                  <Show when={cardLayout().get(node.id)}>
                    {(box) => (
                      <div style={{ position: "absolute", inset: "0", "pointer-events": "none" }}>
                        <button
                          type="button"
                          data-memory-graph-node="memory"
                          class="memory-graph-card"
                          aria-label={`${node.label} ${typeLabel(node.category)}`}
                          style={{
                            position: "absolute",
                            left: `${box().x}px`,
                            top: `${box().y}px`,
                            width: `${box().w}px`,
                            height: `${h}px`,
                            "box-sizing": "border-box",
                            "border-radius": "12px",
                            border: `1px solid ${active() || selected() === node.id ? color : "rgba(255,255,255,0.12)"}`,
                            background: active() || selected() === node.id ? "#393055" : "rgba(19, 19, 35, 0.81)",
                            "backdrop-filter": "blur(6px)",
                            "box-shadow": active() || selected() === node.id ? `0 0 22px ${color}44, 0 8px 20px rgba(0, 0, 0, 0.35)` : "0 8px 18px rgba(0, 0, 0, 0.28)",
                            color: "#f5f4ff",
                            "text-align": "left",
                            "font-family": '"HarmonyOS Sans SC", var(--font-family-sans)',
                            padding: "0 10px",
                            "z-index": "4",
                            "pointer-events": "auto",
                          }}
                          onMouseEnter={() => setHovered(node.id)}
                          onMouseLeave={() => setHovered((current) => (current === node.id ? undefined : current))}
                          onFocus={() => setHovered(node.id)}
                          onBlur={() => setHovered((current) => (current === node.id ? undefined : current))}
                          onClick={(event) => {
                            // 点击卡片:选中并显示详情卡(再次点击同一项则取消);详情卡里再点一次才打开编辑
                            event.stopPropagation()
                            setSpinning(false)
                            setSelected((current) => (current === node.id ? undefined : node.id))
                          }}
                        >
                          <span style={{ display: "flex", "align-items": "center", gap: "6px", "min-width": "0", "margin-top": h > 39 ? "8px" : "0" }}>
                            <span aria-hidden="true" style={{ width: "4px", height: "4px", "border-radius": "50%", background: color, "box-shadow": `0 0 8px ${color}`, "flex-shrink": "0" }} />
                            <span style={{ "flex": "1", "min-width": "0", overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap", "font-size": compact() ? "12px" : "14px", "line-height": "20px", "font-weight": "600", "color": "#f5f4ff" }}>
                              {node.label}
                            </span>
                          </span>
                          <Show when={h > 39}>
                            <span style={{ "margin-left": "10px", overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap", "font-size": "12px", "line-height": "16px", "color": color }}>
                              {`${typeLabel(node.category)} · ${scopeLabel(node.row?.scope ?? "project")}`}
                            </span>
                          </Show>
                        </button>
                      </div>
                    )}
                  </Show>
                )
              }}
            </For>

            {/* 记忆星点的点击热区 */}
            <For each={projected().filter((node) => node.kind === "memory")}>
              {(node) => (
                <div
                  aria-hidden="true"
                  class="memory-graph-hit"
                  style={{
                    position: "absolute",
                    left: `${node.px - 16}px`,
                    top: `${node.py - 16}px`,
                    width: "32px",
                    height: "32px",
                    "border-radius": "50%",
                    "z-index": "3",
                  }}
                  onMouseEnter={() => setHovered(node.id)}
                  onMouseLeave={() => setHovered((current) => (current === node.id ? undefined : current))}
                  onClick={(event) => {
                    // 点击星点:选中并显示详情卡(再次点击同一项则取消),不直接打开编辑
                    event.stopPropagation()
                    setSpinning(false)
                    setSelected((current) => (current === node.id ? undefined : node.id))
                  }}
                />
              )}
            </For>

            {/* 关系标签(同源对话) */}
            <For each={relationEdges()}>
              {(edge) => {
                const point = () => {
                  const a = projected().find((node) => node.id === edge.from)
                  const b = projected().find((node) => node.id === edge.to)
                  return a && b ? { x: (a.px + b.px) / 2, y: (a.py + b.py) / 2 } : { x: 0, y: 0 }
                }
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
                      color: GOLD,
                      "font-size": "12px",
                      "line-height": "18px",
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
          </div>
        </Show>

        <Show when={props.loading && graph().total === 0}>
          <div
            data-memory-graph-loading
            role="status"
            aria-label={t("common.loading")}
            style={{ position: "absolute", inset: "0", display: "flex", "align-items": "center", "justify-content": "center" }}
          >
            <span style={{ width: "24px", height: "24px", border: "2px solid rgba(255, 255, 255, 0.14)", "border-top-color": TURQ, "border-radius": "50%", animation: "memory-graph-spin 0.8s linear infinite" }} />
          </div>
        </Show>

        <Show when={!props.loading && graph().total === 0}>
          <Show
            when={props.error}
            fallback={
              <div data-memory-graph-empty style={{ position: "absolute", inset: "0", display: "flex", "flex-direction": "column", "align-items": "center", "justify-content": "center", gap: "12px", padding: "24px", "text-align": "center" }}>
                <Icon name="brain" size="large" style={{ width: "40px", height: "40px", color: "rgba(214, 172, 255, 0.55)" }} />
                <span class="text-14-regular" style={{ color: "rgba(245, 244, 255, 0.78)" }}>
                  {t("memory.dialog.graph.empty")}
                </span>
              </div>
            }
          >
            {(error) => (
              <div data-memory-graph-error style={{ position: "absolute", inset: "0", display: "flex", "flex-direction": "column", "align-items": "center", "justify-content": "center", gap: "12px", padding: "24px", "text-align": "center" }}>
                <span class="text-14-regular" style={{ color: "rgba(245, 244, 255, 0.68)" }}>
                  {error()}
                </span>
                <Show when={props.onRetry}>
                  <button
                    type="button"
                    data-action="memory-graph-retry"
                    onClick={() => props.onRetry?.()}
                    style={{ padding: "6px 16px", "border-radius": "10px", border: "none", background: "linear-gradient(118deg, #2465f2, #584bea)", color: "#ffffff", "font-size": "13px", "line-height": "22px", "box-shadow": "0 4px 16px rgba(55, 110, 248, 0.35)", cursor: "pointer" }}
                  >
                    {t("memory.dialog.graph.retry")}
                  </button>
                </Show>
              </div>
            )}
          </Show>
        </Show>

        <Show when={projected().find((node) => node.id === selected() && node.kind === "memory")}>
          {(node) => (
            <Show when={node().row}>
              {(row) => (
                <div
                  data-memory-graph-tooltip
                  role="button"
                  tabIndex={0}
                  aria-label={`${displayTitle(row())} ${t("memory.dialog.graph.editHint")}`}
                  style={tooltipStyle(node())}
                  onClick={() => props.onOpenMemory?.(row())}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return
                    event.preventDefault()
                    props.onOpenMemory?.(row())
                  }}
                >
                  <div style={{ "font-size": "13px", "line-height": "20px", "font-weight": "600", color: "#f5f4ff", display: "-webkit-box", "-webkit-line-clamp": "2", "-webkit-box-orient": "vertical", overflow: "hidden", "word-break": "break-word" }}>
                    {displayTitle(row())}
                  </div>
                  <div style={{ "font-size": "11px", "line-height": "18px", color: colorOf(node()), "margin-top": "4px" }}>
                    {`${typeLabel(node().category)} · ${scopeLabel(row().scope)}`}
                  </div>
                  <div style={{ "margin-top": "8px", "font-size": "12px", "line-height": "18px", color: "rgba(245, 244, 255, 0.68)", display: "-webkit-box", "-webkit-line-clamp": "3", "-webkit-box-orient": "vertical", overflow: "hidden", "word-break": "break-word" }}>
                    {row().content}
                  </div>
                  <Show when={props.onOpenMemory}>
                    <div style={{ "font-size": "11px", "line-height": "18px", color: TURQ, "margin-top": "8px" }}>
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
