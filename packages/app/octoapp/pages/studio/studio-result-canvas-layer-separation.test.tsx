import { plugin } from "bun"
import { expect, test } from "bun:test"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import solid from "vite-plugin-solid"
import type { StudioGenerationResult } from "./types"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "studio-result-canvas-layer-separation-dom-test",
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
const { StudioResultCanvas } = await import("./studio-conversation")
const { StudioLayerEditDialog } = await import("./studio-layer-edit-dialog")
const { getStudioLayerPosition } = await import("./studio-layer-position")
const { LanguageProvider } = await import("@/context/language")
const { PlatformProvider } = await import("@/context/platform")

const RESULT_IMAGE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
const LAYER_IMAGE = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4="

function result(overrides: Partial<StudioGenerationResult>): StudioGenerationResult {
  return {
    id: "studio_gen_layer",
    status: "succeeded",
    capability: "image.layer-separation",
    prompt: "图层分离",
    provider: "internel",
    model: "layer_dec_jimeng",
    aspectRatio: "auto",
    images: [{ id: "base", url: RESULT_IMAGE }],
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  }
}

function renderCanvas(
  value: StudioGenerationResult,
  onLayerSeparationEdit: (result: StudioGenerationResult) => void = () => {},
) {
  const container = document.createElement("div")
  document.body.append(container)
  const noop = () => {}
  const unmount = render(
    () =>
      createComponent(PlatformProvider, {
        value: { platform: "web", openLink: noop, restart: async () => {}, back: noop, forward: noop, notify: async () => {} },
        get children() {
          return createComponent(LanguageProvider, {
            locale: "zh",
            get children() {
              return createComponent(StudioResultCanvas, {
                videoPlayerMount: () => document.body,
                status: "succeeded",
                image: value.images[0],
                result: value,
                imageLabel: "",
                sdkUrl: "",
                directory: "",
                onDownload: noop,
                onSelectImage: noop,
                onDoodleEdit: noop,
                onLayerSeparationEdit,
                onUpscale: noop,
                onCutout: noop,
                onInpaint: noop,
                onOutpaint: noop,
                onRegenerate: noop,
                onGenerateVideo: noop,
                showVideoGeneration: false,
                regenerateDisabled: false,
                actionDisabled: false,
                canvasView: "canvas",
                templateCreatorTabOpen: false,
                templateWorkspaces: [],
                onTemplateCreatorClick: noop,
                onTemplateCreatorClose: noop,
              })
            },
          })
        },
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

function actionButtons(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-canvas-action-group .studio-canvas-icon-action"))
}

test("layer separation result adds 图层编辑 immediately left of 变清晰 and opens the layer edit dialog", () => {
  const opened: StudioGenerationResult[] = []
  const value = result({
    layers: [
      { image: RESULT_IMAGE, zIndex: 0, name: "底图" },
      { image: LAYER_IMAGE, zIndex: 1, name: "素材 1" },
    ],
  })
  const view = renderCanvas(value, (item) => opened.push(item))
  try {
    const buttons = actionButtons(view.container)
    const labels = buttons.map((button) => button.textContent?.trim())
    const layerIndex = labels.indexOf("图层编辑")
    expect(layerIndex).toBeGreaterThanOrEqual(0)
    expect(buttons[layerIndex + 1]?.querySelector(".studio-canvas-icon-upscale")).not.toBeNull()
    expect(buttons[layerIndex]?.querySelector(".studio-canvas-icon-layer")).not.toBeNull()
    buttons[layerIndex]?.click()
    expect(opened.map((item) => item.id)).toEqual(["studio_gen_layer"])
  } finally {
    view.dispose()
  }
})

test("normal generated images do not show the 图层编辑 entry", () => {
  const view = renderCanvas(
    result({
      capability: "image.generate",
      layers: [{ image: LAYER_IMAGE, zIndex: 1, name: "素材 1" }],
    }),
  )
  try {
    expect(actionButtons(view.container).map((button) => button.textContent?.trim())).not.toContain("图层编辑")
  } finally {
    view.dispose()
  }
})

test("running layer separation without layers does not show the 图层编辑 entry", () => {
  const view = renderCanvas(result({ status: "running", images: [], layers: [] }))
  try {
    expect(actionButtons(view.container).map((button) => button.textContent?.trim())).not.toContain("图层编辑")
  } finally {
    view.dispose()
  }
})

test("layer edit dialog shows draggable layer separation composite with 图层编辑 title", () => {
  const container = document.createElement("div")
  document.body.append(container)
  const value = result({
    id: "studio_gen_layer_edit_drag",
    layers: [
      { image: RESULT_IMAGE, zIndex: 0, name: "底图" },
      { image: LAYER_IMAGE, zIndex: 1, name: "素材 1", boundingBox: { normalized: [100, 200, 400, 600] } },
    ],
  })
  const unmount = render(() => createComponent(StudioLayerEditDialog, {
    result: value,
    onClose: () => {},
  }), container)
  try {
    expect(container.querySelector(".studio-doodle-edit-header .studio-doodle-edit-title")?.textContent).toBe("图层编辑")
    expect(container.querySelector(".studio-doodle-edit-header .studio-doodle-edit-close")?.getAttribute("aria-label")).toBe("关闭图层编辑")
    expect(container.querySelector(".studio-doodle-edit-nav")).toBeNull()
    expect(container.querySelector(".studio-doodle-edit-prompt-row")).toBeNull()
    expect(container.querySelector(".studio-doodle-edit-footer")).not.toBeNull()
    expect(container.querySelector(".studio-layer-edit-stage .studio-layer-separation-composite-base")).not.toBeNull()
    const composite = container.querySelector<HTMLElement>(".studio-layer-separation-composite")!
    composite.getBoundingClientRect = () =>
      ({ x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 250, width: 500, height: 250, toJSON: () => ({}) })
    const layer = container.querySelector<HTMLImageElement>(".studio-layer-edit-stage .studio-layer-separation-composite-layer")!
    expect(layer.classList.contains("studio-layer-separation-composite-layer--draggable")).toBe(true)
    layer.setPointerCapture = () => {}
    const pointer = (type: string, clientX: number, clientY: number) =>
      layer.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX, clientY }))
    pointer("pointerdown", 100, 100)
    pointer("pointermove", 200, 150)
    pointer("pointerup", 200, 150)
    expect(layer.style.left).toBe("30%")
    expect(layer.style.top).toBe("40%")
    // 拖动中只更新弹框内的草稿位置，不立即同步到主画布的全局位置
    expect(getStudioLayerPosition(value.id, 1)).toBeUndefined()
    container.querySelector<HTMLButtonElement>(".studio-doodle-edit-close")!.click()
    expect(getStudioLayerPosition(value.id, 1)).toEqual({ left: 30, top: 40 })
  } finally {
    unmount()
    container.remove()
  }
})
