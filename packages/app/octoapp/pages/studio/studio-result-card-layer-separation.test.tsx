import { plugin } from "bun"
import { expect, test } from "bun:test"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import solid from "vite-plugin-solid"
import type { StudioGenerationResult } from "./types"
import type { StudioTurnData } from "./turns"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "studio-result-card-layer-separation-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.(svg|png)$/ }, (args) => ({
      contents: `export default ${JSON.stringify(args.path)}`,
      loader: "js",
    }))
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { StudioResultCard, studioLayerSeparationVisibleCount } = await import("./studio-result-card")
const { setStudioLayerHidden } = await import("./studio-layer-visibility")
const { setStudioLayerPosition } = await import("./studio-layer-position")

const INPUT_IMAGE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
const RESULT_IMAGE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
const LAYER_IMAGE = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4="

function result(overrides: Partial<StudioGenerationResult>): StudioGenerationResult {
  return {
    id: "studio_gen_layer",
    status: "succeeded",
    capability: "image.layer-separation",
    prompt: "",
    provider: "internel",
    model: "layer_dec_jimeng",
    aspectRatio: "auto",
    images: [{ id: "base", url: RESULT_IMAGE }],
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  }
}

function turn(overrides: Partial<StudioTurnData>): StudioTurnData {
  return {
    id: "turn_layer",
    userText: "",
    assistantText: "",
    createdAt: 1,
    isLatest: true,
    ...overrides,
  }
}

function renderCard(
  value: StudioTurnData,
  onSelectImage: (input: { resultID: string; imageID: string }) => void = () => {},
  onOpenLayerSeparationDetails: (result: StudioGenerationResult) => void = () => {},
) {
  const container = document.createElement("div")
  document.body.append(container)
  const unmount = render(
    () =>
      createComponent(StudioResultCard, {
        turn: value,
        busy: false,
        actionBusy: false,
        cancelling: false,
        rebooting: false,
        refreshing: false,
        onCancelGeneration: () => {},
        onEditGeneration: () => {},
        onRebootGeneration: () => {},
        onRefreshGeneration: () => {},
        onSelectImage,
        onOpenLayerSeparationDetails,
      }),
    container,
  )
  return {
    container,
    dispose: () => {
      unmount()
      container.remove()
    },
  }
}

test("the visible layer count follows the 218px cap with 75px items and 6px gaps", () => {
  expect(studioLayerSeparationVisibleCount(0)).toBe(0)
  expect(studioLayerSeparationVisibleCount(1)).toBe(1)
  expect(studioLayerSeparationVisibleCount(12)).toBe(3)
  expect(studioLayerSeparationVisibleCount(12, 0)).toBe(3)
  expect(studioLayerSeparationVisibleCount(12, 218)).toBe(3)
  expect(studioLayerSeparationVisibleCount(12, 300)).toBe(4)
  expect(studioLayerSeparationVisibleCount(12, 160)).toBe(2)
  expect(studioLayerSeparationVisibleCount(12, 150)).toBe(2)
  expect(studioLayerSeparationVisibleCount(2, 218)).toBe(2)
})

test("layer separation shows the blurred input preview while generating and no material column", () => {
  const view = renderCard(
    turn({
      inputImages: [{ id: "input", url: INPUT_IMAGE }],
      result: result({
        status: "running",
        images: [],
        progress: 42,
      }),
    }),
  )
  try {
    const root = view.container.querySelector<HTMLElement>(".studio-layer-separation-result")
    expect(root).not.toBeNull()
    expect(root?.classList.contains("is-generating")).toBe(true)
    expect(root?.classList.contains("is-complete")).toBe(false)
    expect(root?.classList.contains("has-materials")).toBe(false)
    const thumb = view.container.querySelector<HTMLButtonElement>(".studio-layer-separation-thumb")
    expect(thumb?.classList.contains("is-generating")).toBe(true)
    expect(thumb?.disabled).toBe(true)
    expect(thumb?.querySelector(".studio-layer-separation-base-image")?.getAttribute("src")).toBe(INPUT_IMAGE)
    expect(thumb?.querySelector(".studio-layer-separation-blur-region .studio-layer-separation-blurred-image")?.getAttribute("src")).toBe(INPUT_IMAGE)
    expect(thumb?.querySelector(".studio-layer-separation-scan-line")).toBeNull()
    expect(view.container.querySelector(".studio-layer-separation-materials")).toBeNull()
    expect(view.container.querySelector(".studio-layer-separation-more")).toBeNull()
    expect(view.container.querySelector(".studio-result-grid")).toBeNull()
  } finally {
    view.dispose()
  }
})

test("completed layer separation shows the sharp base image and the visible materials with overflow count", () => {
  const selected: { resultID: string; imageID: string }[] = []
  const openedDetails: StudioGenerationResult[] = []
  const layers = [
    { image: RESULT_IMAGE, zIndex: 0, name: "底图" },
    ...Array.from({ length: 12 }, (_, index) => ({
      image: `${LAYER_IMAGE}${index + 1}`,
      zIndex: index + 1,
      name: `素材 ${index + 1}`,
    })),
  ]
  const view = renderCard(
    turn({
      inputImages: [{ id: "input", url: INPUT_IMAGE }],
      result: result({ images: [{ id: "base", url: RESULT_IMAGE }], layers }),
    }),
    (input) => selected.push(input),
    (opened) => openedDetails.push(opened),
  )
  try {
    const root = view.container.querySelector<HTMLElement>(".studio-layer-separation-result")
    expect(root?.classList.contains("is-complete")).toBe(true)
    expect(root?.classList.contains("has-materials")).toBe(true)
    expect(root?.classList.contains("is-generating")).toBe(false)
    const thumb = view.container.querySelector<HTMLButtonElement>(".studio-layer-separation-thumb")
    expect(thumb?.classList.contains("is-complete")).toBe(true)
    expect(thumb?.disabled).toBe(false)
    expect(thumb?.querySelectorAll("img")).toHaveLength(1)
    expect(thumb?.querySelector("img")?.getAttribute("src")).toBe(RESULT_IMAGE)
    expect(thumb?.querySelector(".studio-layer-separation-blur-region")).toBeNull()
    expect(thumb?.querySelector(".studio-layer-separation-scan-line")).toBeNull()
    // 底图（zIndex 0）不进入素材列；其余按 zIndex 排序，第三项部分露出并被底部蒙版截断
    const canvases = Array.from(view.container.querySelectorAll<HTMLElement>(".studio-layer-separation-layer-canvas"))
    expect(canvases).toHaveLength(3)
    expect(canvases.map((node) => node.querySelector("img")?.getAttribute("src"))).toEqual(
      layers.slice(1, 4).map((layer) => layer.image),
    )
    const fade = view.container.querySelector<HTMLButtonElement>(".studio-layer-separation-fade")
    expect(fade?.tagName).toBe("BUTTON")
    expect(fade?.getAttribute("aria-label")).toBe("展开图层分离详情")
    expect(view.container.querySelector(".studio-layer-separation-more")?.textContent).toBe("+9")
    expect(view.container.querySelector(".studio-layer-separation-empty")).toBeNull()
    thumb?.click()
    expect(openedDetails.map((item) => item.id)).toEqual(["studio_gen_layer"])
    expect(selected).toEqual([])
    fade?.click()
    expect(openedDetails.map((item) => item.id)).toEqual(["studio_gen_layer", "studio_gen_layer"])
  } finally {
    view.dispose()
  }
})

test("completed layer separation thumb renders the restored composite from result layers", () => {
  const openedDetails: StudioGenerationResult[] = []
  const view = renderCard(
    turn({
      result: result({
        images: [{ id: "base", url: RESULT_IMAGE }],
        layers: [
          { image: RESULT_IMAGE, zIndex: 0, name: "底图" },
          {
            image: LAYER_IMAGE,
            zIndex: 1,
            name: "素材 1",
            description: "左侧主体",
            boundingBox: { normalized: [100, 200, 400, 600] },
          },
        ],
      }),
    }),
    () => {},
    (opened) => openedDetails.push(opened),
  )
  try {
    const thumb = view.container.querySelector<HTMLButtonElement>(".studio-layer-separation-thumb")
    expect(thumb?.querySelector(".studio-layer-separation-composite")).not.toBeNull()
    expect(thumb?.querySelector(".studio-layer-separation-composite-base")?.getAttribute("src")).toBe(RESULT_IMAGE)
    const layer = thumb?.querySelector<HTMLImageElement>(".studio-layer-separation-composite-layer")
    expect(layer?.getAttribute("src")).toBe(LAYER_IMAGE)
    expect([layer?.style.left, layer?.style.top, layer?.style.width, layer?.style.height]).toEqual([
      "10%",
      "20%",
      "30%",
      "40%",
    ])
    thumb?.querySelector<HTMLElement>(".studio-layer-separation-composite")?.click()
    expect(openedDetails.map((item) => item.id)).toEqual(["studio_gen_layer"])
  } finally {
    view.dispose()
  }
})

test("completed layer separation thumb keeps showing hidden layers when details toggles visibility", () => {
  const id = "studio_gen_layer_card_visibility"
  const view = renderCard(
    turn({
      result: result({
        id,
        images: [{ id: "base", url: RESULT_IMAGE }],
        layers: [
          { image: RESULT_IMAGE, zIndex: 0, name: "底图" },
          {
            image: LAYER_IMAGE,
            zIndex: 1,
            name: "素材 1",
            boundingBox: { normalized: [100, 200, 400, 600] },
          },
        ],
      }),
    }),
  )
  try {
    setStudioLayerHidden(id, 1, true)
    const thumb = view.container.querySelector<HTMLButtonElement>(".studio-layer-separation-thumb")
    const layers = thumb?.querySelectorAll<HTMLImageElement>(".studio-layer-separation-composite-layer")
    expect(layers).toHaveLength(1)
    expect(layers?.[0]?.getAttribute("src")).toBe(LAYER_IMAGE)
  } finally {
    setStudioLayerHidden(id, 1, false)
    view.dispose()
  }
})

test("completed layer separation thumb keeps original layer positions after canvas dragging", () => {
  const id = "studio_gen_layer_card_position"
  setStudioLayerPosition(id, 1, { left: 60, top: 50 })
  const view = renderCard(
    turn({
      result: result({
        id,
        images: [{ id: "base", url: RESULT_IMAGE }],
        layers: [
          { image: RESULT_IMAGE, zIndex: 0, name: "底图" },
          {
            image: LAYER_IMAGE,
            zIndex: 1,
            name: "素材 1",
            boundingBox: { normalized: [100, 200, 400, 600] },
          },
        ],
      }),
    }),
  )
  try {
    const layer = view.container.querySelector<HTMLImageElement>(
      ".studio-layer-separation-thumb .studio-layer-separation-composite-layer",
    )
    expect(layer?.style.left).toBe("10%")
    expect(layer?.style.top).toBe("20%")
  } finally {
    view.dispose()
  }
})

test("completed layer separation never falls back to the uploaded image when result images are missing", () => {
  const fromBaseLayer = renderCard(
    turn({
      inputImages: [{ id: "input", url: INPUT_IMAGE }],
      result: result({
        images: [],
        layers: [
          { image: RESULT_IMAGE, zIndex: 0, name: "底图" },
          { image: LAYER_IMAGE, zIndex: 1, name: "素材 1" },
        ],
      }),
    }),
  )
  try {
    const thumb = fromBaseLayer.container.querySelector<HTMLButtonElement>(".studio-layer-separation-thumb")
    expect(thumb?.querySelector("img")?.getAttribute("src")).toBe(RESULT_IMAGE)
    expect(thumb?.querySelector("img")?.getAttribute("src")).not.toBe(INPUT_IMAGE)
  } finally {
    fromBaseLayer.dispose()
  }
  const withoutBase = renderCard(
    turn({
      inputImages: [{ id: "input", url: INPUT_IMAGE }],
      result: result({
        images: [],
        layers: [{ image: LAYER_IMAGE, zIndex: 1, name: "素材 1" }],
      }),
    }),
  )
  try {
    expect(withoutBase.container.querySelector(".studio-layer-separation-thumb")).toBeNull()
    expect(withoutBase.container.querySelectorAll("img")).toHaveLength(1)
    expect(withoutBase.container.querySelector(".studio-layer-separation-layer-canvas img")?.getAttribute("src")).toBe(LAYER_IMAGE)
  } finally {
    withoutBase.dispose()
  }
})

test("completed layer separation without extra layers hides the material column and overflow badge", () => {
  const view = renderCard(
    turn({
      result: result({
        images: [{ id: "base", url: RESULT_IMAGE }],
        layers: [{ image: RESULT_IMAGE, zIndex: 0, name: "底图" }],
      }),
    }),
  )
  try {
    const root = view.container.querySelector<HTMLElement>(".studio-layer-separation-result")
    expect(root?.classList.contains("is-complete")).toBe(true)
    expect(root?.classList.contains("has-materials")).toBe(false)
    expect(view.container.querySelector(".studio-layer-separation-materials")).toBeNull()
    expect(view.container.querySelector(".studio-layer-separation-more")).toBeNull()
    expect(view.container.querySelector(".studio-layer-separation-empty")?.textContent).toBe("未识别到可拆分主体")
  } finally {
    view.dispose()
  }
})

test("completed layer separation with empty layers shows the friendly no-subject hint", () => {
  const view = renderCard(
    turn({
      result: result({
        images: [{ id: "base", url: RESULT_IMAGE }],
        layers: [],
      }),
    }),
  )
  try {
    expect(view.container.querySelector(".studio-layer-separation-result")).not.toBeNull()
    expect(view.container.querySelector(".studio-layer-separation-materials")).toBeNull()
    expect(view.container.querySelector(".studio-layer-separation-empty")?.textContent).toBe("未识别到可拆分主体")
  } finally {
    view.dispose()
  }
})
