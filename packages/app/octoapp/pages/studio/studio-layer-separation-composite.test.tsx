import { plugin } from "bun"
import JSZip from "jszip"
import { expect, test } from "bun:test"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import solid from "vite-plugin-solid"
import type { StudioGenerationResult } from "./types"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "studio-layer-separation-composite-dom-test",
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
const { buildStudioLayerSeparationComposite, StudioLayerSeparationComposite } = await import("./studio-layer-separation-composite")
const { setStudioLayerHidden } = await import("./studio-layer-visibility")
const { getStudioLayerPosition, setStudioLayerPosition } = await import("./studio-layer-position")
const { resolveStudioLayerSeparationExportModel, studioLayerSeparationDownloadLabel } = await import(
  "./studio-layer-separation-export"
)
const { saveStudioMediaDownload } = await import("./studio-shared")
const {
  createStudioLayerSeparationLayersZip,
  resolveStudioLayerSeparationLayerFiles,
  studioLayerSeparationArchiveFilename,
} = await import("./studio-layer-separation-export")

const BASE_IMAGE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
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
    images: [{ id: "base", url: BASE_IMAGE }],
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  }
}

test("layer separation composite places layers by normalized coordinates in zIndex order", () => {
  const model = buildStudioLayerSeparationComposite({
    result: result({
      layers: [
        { image: BASE_IMAGE, zIndex: 0, size: "1824x2256", name: "底图" },
        {
          image: `${LAYER_IMAGE}2`,
          zIndex: 2,
          name: "素材 2",
          description: "右侧主体",
          boundingBox: { absolute: [456, 1128, 1368, 2030], normalized: [250, 500, 750, 900] },
        },
        {
          image: `${LAYER_IMAGE}1`,
          zIndex: 1,
          name: "素材 1",
          description: "左上主体",
          boundingBox: { absolute: [0, 0, 912, 1128], normalized: [0, 0, 500, 500] },
        },
        { image: `${LAYER_IMAGE}3`, zIndex: 3, name: "无坐标素材" },
      ],
    }),
  })
  expect(model.baseSrc).toBe(BASE_IMAGE)
  expect([model.width, model.height]).toEqual([1824, 2256])
  expect(model.layers.map((layer) => [layer.zIndex, layer.src, layer.name, layer.description])).toEqual([
    [1, `${LAYER_IMAGE}1`, "素材 1", "左上主体"],
    [2, `${LAYER_IMAGE}2`, "素材 2", "右侧主体"],
  ])
  expect(model.layers.map((layer) => [layer.left, layer.top, layer.width, layer.height])).toEqual([
    [0, 0, 50, 50],
    [25, 50, 50, 40],
  ])
})

test("layer separation composite falls back to absolute coordinates and base size", () => {
  const model = buildStudioLayerSeparationComposite({
    result: result({
      images: [{ id: "base", url: BASE_IMAGE, width: 1000, height: 500 }],
      width: 1000,
      height: 500,
      layers: [
        {
          image: `${LAYER_IMAGE}1`,
          zIndex: 1,
          name: "绝对坐标素材",
          boundingBox: { absolute: [100, 50, 300, 200] },
        },
      ],
    }),
  })
  expect([model.width, model.height]).toEqual([1000, 500])
  expect(model.layers).toHaveLength(1)
  expect([
    model.layers[0]!.left,
    model.layers[0]!.top,
    model.layers[0]!.width,
    model.layers[0]!.height,
  ]).toEqual([10, 10, 20, 30])
})

test("layer separation composite hides and restores layer visibility", () => {
  const id = "studio_gen_layer_visibility_composite"
  const container = document.createElement("div")
  document.body.append(container)
  const unmount = render(
    () =>
      createComponent(StudioLayerSeparationComposite, {
        result: result({
          id,
          layers: [{ image: `${LAYER_IMAGE}1`, zIndex: 1, name: "素材 1", boundingBox: { normalized: [100, 200, 400, 600] } }],
        }),
      }),
    container,
  )
  try {
    expect(container.querySelectorAll(".studio-layer-separation-composite-layer")).toHaveLength(1)
    setStudioLayerHidden(id, 1, true)
    expect(container.querySelectorAll(".studio-layer-separation-composite-layer")).toHaveLength(0)
    setStudioLayerHidden(id, 1, false)
    expect(container.querySelectorAll(".studio-layer-separation-composite-layer")).toHaveLength(1)
  } finally {
    unmount()
    container.remove()
  }
})

// 与涂鸦编辑里上传的图片相同：选中的图层四角和四边显示缩放手柄，拖动四角时对角固定并保持宽高比，拖动四边只拉伸该方向
test("layer separation composite resizes the selected layer from its handles", () => {
  const id = "studio_gen_layer_resize"
  const container = document.createElement("div")
  document.body.append(container)
  const gestures: string[] = []
  const unmount = render(
    () =>
      createComponent(StudioLayerSeparationComposite, {
        result: result({
          id,
          layers: [{ image: `${LAYER_IMAGE}1`, zIndex: 1, name: "素材 1", boundingBox: { normalized: [100, 200, 400, 600] } }],
        }),
        layerDraggable: true,
        layerResizable: true,
        selectedLayerZIndex: 1,
        onLayerDragStart: () => gestures.push("start"),
        onLayerDragEnd: () => gestures.push("end"),
      }),
    container,
  )
  try {
    const composite = container.querySelector<HTMLElement>(".studio-layer-separation-composite")!
    composite.getBoundingClientRect = () =>
      ({ x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 250, width: 500, height: 250, toJSON: () => ({}) })
    const handles = Array.from(container.querySelectorAll<HTMLElement>(".studio-layer-separation-composite-handle"))
    expect(handles.map((handle) => handle.dataset.layerHandle)).toEqual(["nw", "ne", "se", "sw", "n", "e", "s", "w"])
    expect(handles.find((handle) => handle.dataset.layerHandle === "se")?.style.cursor).toBe("nwse-resize")
    const drag = (handle: string, from: [number, number], to: [number, number]) => {
      const element = handles.find((item) => item.dataset.layerHandle === handle)!
      element.setPointerCapture = () => {}
      const pointer = (type: string, [clientX, clientY]: [number, number]) =>
        element.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX, clientY }))
      pointer("pointerdown", from)
      pointer("pointermove", to)
      pointer("pointerup", to)
    }
    // 图层原来是 left 10%、top 20%、宽 30%（150px）、高 40%（100px）。拖动右下角手柄：左上角固定，保持宽高比
    drag("se", [200, 150], [275, 170])
    const layer = container.querySelector<HTMLImageElement>(".studio-layer-separation-composite-layer")!
    expect([layer.style.left, layer.style.top, layer.style.width, layer.style.height]).toEqual(["10%", "20%", "45%", "60%"])
    expect(getStudioLayerPosition(id, 1)).toEqual({ left: 10, top: 20, width: 45, height: 60 })
    // 拖动右边中点的手柄：只拉宽，高度不变
    drag("e", [275, 125], [300, 125])
    expect([layer.style.width, layer.style.height]).toEqual(["50%", "60%"])
    // 拖动左上角手柄：右下角（left 60%、top 80%）固定
    drag("nw", [50, 50], [75, 80])
    expect(getStudioLayerPosition(id, 1)).toEqual({ left: 15, top: 26, width: 45, height: 54 })
    // 每次有效的拖动各记录一次开始和结束
    expect(gestures).toEqual(["start", "end", "start", "end", "start", "end"])
  } finally {
    unmount()
    container.remove()
  }
})

test("layer separation composite can ignore shared layer visibility for result thumbnails", () => {
  const id = "studio_gen_layer_visibility_ignored"
  const container = document.createElement("div")
  document.body.append(container)
  const unmount = render(
    () =>
      createComponent(StudioLayerSeparationComposite, {
        result: result({
          id,
          layers: [{ image: `${LAYER_IMAGE}1`, zIndex: 1, name: "素材 1", boundingBox: { normalized: [100, 200, 400, 600] } }],
        }),
        ignoreLayerVisibility: true,
      }),
    container,
  )
  try {
    setStudioLayerHidden(id, 1, true)
    expect(container.querySelectorAll(".studio-layer-separation-composite-layer")).toHaveLength(1)
  } finally {
    setStudioLayerHidden(id, 1, false)
    unmount()
    container.remove()
  }
})

test("layer separation composite drags layers within the canvas and clamps to bounds", () => {
  const id = "studio_gen_layer_drag"
  const container = document.createElement("div")
  document.body.append(container)
  const clicks: number[] = []
  const unmount = render(
    () =>
      createComponent(StudioLayerSeparationComposite, {
        result: result({
          id,
          layers: [{ image: `${LAYER_IMAGE}1`, zIndex: 1, name: "素材 1", boundingBox: { normalized: [100, 200, 400, 600] } }],
        }),
        layerDraggable: true,
        onClick: () => clicks.push(1),
      }),
    container,
  )
  try {
    const composite = container.querySelector<HTMLElement>(".studio-layer-separation-composite")!
    composite.getBoundingClientRect = () =>
      ({ x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 250, width: 500, height: 250, toJSON: () => ({}) })
    const layer = container.querySelector<HTMLImageElement>(".studio-layer-separation-composite-layer")!
    expect(layer.classList.contains("studio-layer-separation-composite-layer--draggable")).toBe(true)
    layer.setPointerCapture = () => {}
    const pointer = (type: string, clientX: number, clientY: number) =>
      layer.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX, clientY }))
    pointer("pointerdown", 100, 100)
    pointer("pointermove", 200, 150)
    pointer("pointerup", 200, 150)
    expect(layer.style.left).toBe("30%")
    expect(layer.style.top).toBe("40%")
    expect(getStudioLayerPosition(id, 1)).toEqual({ left: 30, top: 40 })
    layer.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    expect(clicks).toHaveLength(0)
    pointer("pointerdown", 0, 0)
    pointer("pointermove", 1000, 1000)
    pointer("pointerup", 1000, 1000)
    expect(layer.style.left).toBe("70%")
    expect(layer.style.top).toBe("60%")
    expect(getStudioLayerPosition(id, 1)).toEqual({ left: 70, top: 60 })
  } finally {
    unmount()
    container.remove()
  }
})

test("layer separation composite drag does not slide when layer positions come from the shared store", () => {
  const id = "studio_gen_layer_drag_store"
  setStudioLayerPosition(id, 1, { left: 20, top: 20 })
  const container = document.createElement("div")
  document.body.append(container)
  const unmount = render(
    () =>
      createComponent(StudioLayerSeparationComposite, {
        result: result({
          id,
          layers: [{ image: `${LAYER_IMAGE}1`, zIndex: 1, name: "素材 1", boundingBox: { normalized: [100, 200, 400, 600] } }],
        }),
        layerDraggable: true,
      }),
    container,
  )
  try {
    const composite = container.querySelector<HTMLElement>(".studio-layer-separation-composite")!
    composite.getBoundingClientRect = () =>
      ({ x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 250, width: 500, height: 250, toJSON: () => ({}) })
    const layer = container.querySelector<HTMLImageElement>(".studio-layer-separation-composite-layer")!
    layer.setPointerCapture = () => {}
    const pointer = (type: string, clientX: number, clientY: number) =>
      layer.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX, clientY }))
    pointer("pointerdown", 0, 0)
    pointer("pointermove", 25, 12.5)
    expect(layer.style.left).toBe("25%")
    expect(layer.style.top).toBe("25%")
    pointer("pointermove", 50, 25)
    expect(layer.style.left).toBe("30%")
    expect(layer.style.top).toBe("30%")
    pointer("pointerup", 50, 25)
    expect(getStudioLayerPosition(id, 1)).toEqual({ left: 30, top: 30 })
  } finally {
    unmount()
    container.remove()
  }
})

test("layer separation export model uses dragged layer positions and skips hidden layers", () => {
  const id = "studio_gen_layer_export"
  setStudioLayerPosition(id, 1, { left: 60, top: 50 })
  setStudioLayerHidden(id, 2, true)
  try {
    const model = resolveStudioLayerSeparationExportModel({
      result: result({
        id,
        layers: [
          { image: `${LAYER_IMAGE}1`, zIndex: 1, name: "素材 1", boundingBox: { normalized: [100, 200, 400, 600] } },
          { image: `${LAYER_IMAGE}2`, zIndex: 2, name: "素材 2", boundingBox: { normalized: [500, 600, 900, 800] } },
        ],
      }),
    })
    expect(model.layers).toHaveLength(1)
    expect(model.layers[0]).toMatchObject({
      zIndex: 1,
      left: 60,
      top: 50,
      width: 30,
      height: 40,
    })
    expect(studioLayerSeparationDownloadLabel("result.jpg")).toBe("result.png")
    expect(studioLayerSeparationDownloadLabel("result")).toBe("result.png")
  } finally {
    setStudioLayerHidden(id, 2, false)
  }
})

test("layer separation all layers export packs base and layers into a zip archive", async () => {
  const value = result({
    id: "studio_gen_layer_zip",
    prompt: "海报/图层",
    images: [{ id: "base", url: BASE_IMAGE }],
    layers: [
      { image: `${LAYER_IMAGE}1`, zIndex: 1, name: "素材 1", boundingBox: { normalized: [100, 200, 400, 600] } },
      { image: BASE_IMAGE, zIndex: 0, name: "底图" },
      { image: `${LAYER_IMAGE}2`, zIndex: 2, name: "素材 1", boundingBox: { normalized: [500, 600, 900, 800] } },
    ],
  })
  const files = resolveStudioLayerSeparationLayerFiles({ result: value })
  expect(files.map((file) => file.name)).toEqual(["底图", "素材 1", "素材 1"])
  expect(studioLayerSeparationArchiveFilename(value)).toBe("海报_图层.zip")

  const archive = await createStudioLayerSeparationLayersZip({ result: value })
  expect(archive?.filename).toBe("海报_图层.zip")
  expect(archive?.count).toBe(3)
  expect(archive?.failed).toEqual([])
  const zip = await JSZip.loadAsync(await archive!.blob.arrayBuffer())
  const entries = Object.values(zip.files)
    .filter((entry) => !entry.dir)
    .map((entry) => entry.name)
  expect(entries).toHaveLength(3)
  expect(entries.map((name) => name.replace(/\.[a-z0-9]+$/i, "")).sort()).toEqual(["素材 1", "素材 1(1)", "底图"].sort())
})

test("layer separation zip reports layers that could not be fetched", async () => {
  const value = result({
    id: "studio_gen_layer_zip_partial",
    layers: [
      { image: BASE_IMAGE, zIndex: 0, name: "底图" },
      { image: `${LAYER_IMAGE}1`, zIndex: 1, name: "素材 1", boundingBox: { normalized: [100, 200, 400, 600] } },
      { image: `${LAYER_IMAGE}2`, zIndex: 2, name: "素材 2", boundingBox: { normalized: [500, 600, 900, 800] } },
    ],
  })
  const originalFetch = globalThis.fetch
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    String(input).includes(`${LAYER_IMAGE}2`)
      ? Promise.reject(new Error("offline"))
      : originalFetch(input, init)) as typeof originalFetch
  try {
    const archive = await createStudioLayerSeparationLayersZip({ result: value })
    expect(archive?.count).toBe(2)
    expect(archive?.failed).toEqual(["素材 2"])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test("saveStudioMediaDownload falls back to the prepared blob when desktop saving fails", async () => {
  const originalApi = (window as unknown as { api?: unknown }).api
  const originalCreateObjectURL = URL.createObjectURL
  const originalClick = HTMLAnchorElement.prototype.click
  const blobs: Blob[] = []
  URL.createObjectURL = (blob) => {
    if (blob instanceof Blob) blobs.push(blob)
    return "blob:layer-download"
  }
  HTMLAnchorElement.prototype.click = () => {}
  ;(window as unknown as { api?: unknown }).api = {
    saveFilePicker: async () => "C:\\tmp\\composite.png",
    writeFileBuffer: async () => {
      throw new Error("disk full")
    },
  }
  try {
    const blob = new Blob(["composite"], { type: "image/png" })
    const result = await saveStudioMediaDownload({
      source: "https://example.com/base.png",
      label: "composite.png",
      blob,
    })
    expect(result).toEqual({ saved: false, fallback: true })
    expect(blobs).toEqual([blob])
  } finally {
    URL.createObjectURL = originalCreateObjectURL
    HTMLAnchorElement.prototype.click = originalClick
    if (originalApi === undefined) delete (window as unknown as { api?: unknown }).api
    else (window as unknown as { api?: unknown }).api = originalApi
  }
})

test("layer separation composite renders base, layer images and responsive aspect ratio variables", () => {
  const container = document.createElement("div")
  document.body.append(container)
  const unmount = render(
    () =>
      createComponent(StudioLayerSeparationComposite, {
        result: result({
          layers: [
            { image: `${LAYER_IMAGE}1`, zIndex: 1, name: "素材 1", description: "左侧主体", boundingBox: { normalized: [100, 200, 400, 600] } },
            { image: `${LAYER_IMAGE}2`, zIndex: 2, name: "素材 2", boundingBox: { normalized: [500, 600, 900, 800] } },
          ],
        }),
      }),
    container,
  )
  try {
    const fit = container.querySelector<HTMLElement>(".studio-layer-separation-composite-fit")
    const composite = container.querySelector<HTMLElement>(".studio-layer-separation-composite")
    expect(fit).not.toBeNull()
    expect(composite).not.toBeNull()
    expect(composite?.style.getPropertyValue("--studio-layer-composite-width-ratio")).toBe("1")
    expect(composite?.style.getPropertyValue("--studio-layer-composite-height-ratio")).toBe("1")
    const base = container.querySelector<HTMLImageElement>(".studio-layer-separation-composite-base")
    expect(base?.getAttribute("src")).toBe(BASE_IMAGE)
    const layers = Array.from(container.querySelectorAll<HTMLImageElement>(".studio-layer-separation-composite-layer"))
    expect(layers).toHaveLength(2)
    expect(layers.map((layer) => layer.getAttribute("src"))).toEqual([`${LAYER_IMAGE}1`, `${LAYER_IMAGE}2`])
    expect(layers.map((layer) => [layer.alt, layer.title])).toEqual([
      ["素材 1", "左侧主体"],
      ["素材 2", "素材 2"],
    ])
    expect(layers.map((layer) => [layer.style.left, layer.style.top, layer.style.width, layer.style.height])).toEqual([
      ["10%", "20%", "30%", "40%"],
      ["50%", "60%", "40%", "20%"],
    ])
  } finally {
    unmount()
    container.remove()
  }
})
