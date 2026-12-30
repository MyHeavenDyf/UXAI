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
const { getStudioLayerPosition, setStudioLayerPosition } = await import("./studio-layer-position")
const { isStudioLayerHidden, setStudioLayerHidden } = await import("./studio-layer-visibility")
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
    expect(container.querySelector(".studio-layer-edit-stage .studio-doodle-edit-zoom")).not.toBeNull()
    const zoomInput = container.querySelector<HTMLInputElement>(".studio-layer-edit-stage .studio-doodle-edit-zoom-input")!
    expect(zoomInput.value).toBe("100")
    container.querySelector<HTMLButtonElement>('.studio-layer-edit-stage [aria-label="放大图片"]')!.click()
    expect(zoomInput.value).toBe("110")
    expect(container.querySelector<HTMLElement>(".studio-layer-edit-zoom-layer")!.style.transform).toBe("scale(1.1)")
    container.querySelector<HTMLButtonElement>('.studio-layer-edit-stage [aria-label="缩小图片"]')!.click()
    expect(zoomInput.value).toBe("100")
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
    // 再次拖动时基于草稿位置快照移动，多次移动不会叠加位移导致图层滑动
    pointer("pointerdown", 0, 0)
    pointer("pointermove", 25, 12.5)
    expect(layer.style.left).toBe("35%")
    expect(layer.style.top).toBe("45%")
    pointer("pointermove", 50, 25)
    expect(layer.style.left).toBe("40%")
    expect(layer.style.top).toBe("50%")
    pointer("pointerup", 50, 25)
    container.querySelector<HTMLButtonElement>(".studio-doodle-edit-close")!.click()
    expect(getStudioLayerPosition(value.id, 1)).toEqual({ left: 40, top: 50 })
  } finally {
    unmount()
    container.remove()
  }
})

// 与涂鸦编辑里上传的图片相同：点选图层后显示缩放手柄，拖动手柄放大缩小；删除键删除选中的图层，可以撤销
test("layer edit dialog resizes the selected layer from its handles and deletes it with the delete keys", () => {
  const container = document.createElement("div")
  document.body.append(container)
  const value = result({
    id: "studio_gen_layer_edit_resize_delete",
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
    const handles = () => Array.from(container.querySelectorAll<HTMLElement>(".studio-layer-separation-composite-handle"))
    const layer = () => container.querySelector<HTMLImageElement>(".studio-layer-separation-composite-layer")
    const undo = () => container.querySelector<HTMLButtonElement>('.studio-layer-edit-history-button[aria-label="撤销"]')
    const key = (init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }))
    const composite = container.querySelector<HTMLElement>(".studio-layer-separation-composite")!
    composite.getBoundingClientRect = () =>
      ({ x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 250, width: 500, height: 250, toJSON: () => ({}) })
    // 没有选中图层时没有缩放手柄
    expect(handles()).toHaveLength(0)
    layer()!.setPointerCapture = () => {}
    layer()!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX: 100, clientY: 100 }))
    layer()!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1, clientX: 100, clientY: 100 }))
    expect(handles().map((handle) => handle.dataset.layerHandle)).toEqual(["nw", "ne", "se", "sw", "n", "e", "s", "w"])
    // 拖动右下角的手柄：左上角固定，保持宽高比放大
    const se = handles().find((handle) => handle.dataset.layerHandle === "se")!
    se.setPointerCapture = () => {}
    const pointer = (type: string, clientX: number, clientY: number) =>
      se.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX, clientY }))
    pointer("pointerdown", 200, 150)
    pointer("pointermove", 275, 170)
    pointer("pointerup", 275, 170)
    expect([layer()!.style.width, layer()!.style.height]).toEqual(["45%", "60%"])
    expect(undo()?.disabled).toBe(false)
    // 删除键删除选中的图层：图层隐藏、取消选中；焦点在输入框里时不删除
    const zoomInput = container.querySelector<HTMLInputElement>(".studio-doodle-edit-zoom-input")!
    zoomInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }))
    expect(layer()).not.toBeNull()
    key({ key: "Delete" })
    expect([layer(), handles().length]).toEqual([null, 0])
    expect(isStudioLayerHidden(value.id, 1)).toBe(true)
    // 撤销恢复被删除的图层，重做再次删除
    undo()!.click()
    expect([Boolean(layer()), isStudioLayerHidden(value.id, 1)]).toEqual([true, false])
    container.querySelector<HTMLButtonElement>('.studio-layer-edit-history-button[aria-label="重做"]')!.click()
    expect(layer()).toBeNull()
    // 退格键同样删除，Ctrl+Z 撤销
    container.querySelector<HTMLButtonElement>('.studio-layer-edit-history-button[aria-label="撤销"]')!.click()
    expect(layer()).not.toBeNull()
    layer()!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX: 100, clientY: 100 }))
    key({ key: "Backspace" })
    expect(layer()).toBeNull()
    key({ key: "z", ctrlKey: true })
    expect(layer()).not.toBeNull()
    // 关闭弹框：缩放后的大小和位置一起提交到全局
    container.querySelector<HTMLButtonElement>(".studio-doodle-edit-close")!.click()
    expect(getStudioLayerPosition(value.id, 1)).toEqual({ left: 10, top: 20, width: 45, height: 60 })
  } finally {
    setStudioLayerHidden(value.id, 1, false)
    unmount()
    container.remove()
  }
})

test("layer edit dialog allows dragging layers beyond the image container", () => {
  const container = document.createElement("div")
  document.body.append(container)
  const value = result({
    id: "studio_gen_layer_edit_overflow",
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
    const composite = container.querySelector<HTMLElement>(".studio-layer-separation-composite")!
    composite.getBoundingClientRect = () =>
      ({ x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 250, width: 500, height: 250, toJSON: () => ({}) })
    const layer = container.querySelector<HTMLImageElement>(".studio-layer-edit-stage .studio-layer-separation-composite-layer")!
    layer.setPointerCapture = () => {}
    const pointer = (type: string, clientX: number, clientY: number) =>
      layer.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX, clientY }))
    // 初始位置 left 10% / top 20%，向左上拖出合成图容器后不再被限制在容器内
    pointer("pointerdown", 100, 100)
    pointer("pointermove", -400, -150)
    expect(layer.style.left).toBe("-90%")
    expect(layer.style.top).toBe("-80%")
    pointer("pointerup", -400, -150)
    container.querySelector<HTMLButtonElement>(".studio-doodle-edit-close")!.click()
    expect(getStudioLayerPosition(value.id, 1)).toEqual({ left: -90, top: -80 })
  } finally {
    unmount()
    container.remove()
  }
})

test("layer separation result canvas allows dragging layers beyond the image container", () => {
  const value = result({
    id: "studio_gen_canvas_layer_overflow",
    layers: [
      { image: RESULT_IMAGE, zIndex: 0, name: "底图" },
      { image: LAYER_IMAGE, zIndex: 1, name: "素材 1", boundingBox: { normalized: [100, 200, 400, 600] } },
    ],
  })
  const view = renderCanvas(value)
  try {
    const composite = view.container.querySelector<HTMLElement>(".studio-canvas-image-wrapper .studio-layer-separation-composite")!
    composite.getBoundingClientRect = () =>
      ({ x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 250, width: 500, height: 250, toJSON: () => ({}) })
    const layer = view.container.querySelector<HTMLImageElement>(".studio-canvas-image-wrapper .studio-layer-separation-composite-layer")!
    layer.setPointerCapture = () => {}
    const pointer = (type: string, clientX: number, clientY: number) =>
      layer.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX, clientY }))
    pointer("pointerdown", 100, 100)
    pointer("pointermove", -400, -150)
    expect(layer.style.left).toBe("-90%")
    expect(layer.style.top).toBe("-80%")
    pointer("pointerup", -400, -150)
    expect(getStudioLayerPosition(value.id, 1)).toEqual({ left: -90, top: -80 })
  } finally {
    view.dispose()
  }
})

test("layer edit dialog footer undo redo and reset track dragged layer positions", () => {
  const container = document.createElement("div")
  document.body.append(container)
  const value = result({
    id: "studio_gen_layer_edit_history",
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
    const history = container.querySelector<HTMLElement>(".studio-layer-edit-footer-left .studio-layer-edit-history")!
    expect(history).not.toBeNull()
    const buttons = Array.from(history.querySelectorAll<HTMLButtonElement>(".studio-layer-edit-history-button"))
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual(["撤销", "重做", "重置"])
    expect(buttons.map((button) => button.querySelector("img")?.getAttribute("src"))).toEqual([
      expect.stringContaining("undo.svg"),
      expect.stringContaining("redo.svg"),
      expect.stringContaining("arrow_clockwise.svg"),
    ])
    const [undoButton, redoButton, resetButton] = buttons as [HTMLButtonElement, HTMLButtonElement, HTMLButtonElement]
    expect(undoButton.disabled).toBe(true)
    expect(redoButton.disabled).toBe(true)
    expect(resetButton.disabled).toBe(true)

    const composite = container.querySelector<HTMLElement>(".studio-layer-separation-composite")!
    composite.getBoundingClientRect = () =>
      ({ x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 250, width: 500, height: 250, toJSON: () => ({}) })
    const layer = container.querySelector<HTMLImageElement>(".studio-layer-edit-stage .studio-layer-separation-composite-layer")!
    layer.setPointerCapture = () => {}
    const pointer = (type: string, clientX: number, clientY: number) =>
      layer.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX, clientY }))
    pointer("pointerdown", 100, 100)
    pointer("pointermove", 200, 150)
    pointer("pointerup", 200, 150)
    expect(layer.style.left).toBe("30%")
    expect(layer.style.top).toBe("40%")
    expect(undoButton.disabled).toBe(false)
    expect(redoButton.disabled).toBe(true)
    expect(resetButton.disabled).toBe(false)

    undoButton.click()
    expect(layer.style.left).toBe("10%")
    expect(layer.style.top).toBe("20%")
    expect(undoButton.disabled).toBe(true)
    expect(redoButton.disabled).toBe(false)

    redoButton.click()
    expect(layer.style.left).toBe("30%")
    expect(layer.style.top).toBe("40%")
    expect(undoButton.disabled).toBe(false)
    expect(redoButton.disabled).toBe(true)

    resetButton.click()
    expect(layer.style.left).toBe("10%")
    expect(layer.style.top).toBe("20%")
    expect(undoButton.disabled).toBe(false)
    expect(redoButton.disabled).toBe(true)
    expect(resetButton.disabled).toBe(true)

    undoButton.click()
    expect(layer.style.left).toBe("30%")
    expect(layer.style.top).toBe("40%")
    container.querySelector<HTMLButtonElement>(".studio-doodle-edit-close")!.click()
    expect(getStudioLayerPosition(value.id, 1)).toEqual({ left: 30, top: 40 })
  } finally {
    unmount()
    container.remove()
  }
})

test("layer edit dialog reset restores originally generated layer positions", () => {
  const id = "studio_gen_layer_edit_reset_original"
  setStudioLayerPosition(id, 1, { left: 60, top: 50 })
  const container = document.createElement("div")
  document.body.append(container)
  const value = result({
    id,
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
    const layer = container.querySelector<HTMLImageElement>(".studio-layer-edit-stage .studio-layer-separation-composite-layer")!
    expect(layer.style.left).toBe("60%")
    expect(layer.style.top).toBe("50%")
    const resetButton = container.querySelector<HTMLButtonElement>('.studio-layer-edit-history-button[aria-label="重置"]')!
    const undoButton = container.querySelector<HTMLButtonElement>('.studio-layer-edit-history-button[aria-label="撤销"]')!
    expect(resetButton.disabled).toBe(false)
    resetButton.click()
    expect(layer.style.left).toBe("10%")
    expect(layer.style.top).toBe("20%")
    expect(undoButton.disabled).toBe(false)
    undoButton.click()
    expect(layer.style.left).toBe("60%")
    expect(layer.style.top).toBe("50%")
    resetButton.click()
    container.querySelector<HTMLButtonElement>(".studio-doodle-edit-close")!.click()
    expect(getStudioLayerPosition(id, 1)).toEqual({ left: 10, top: 20 })
  } finally {
    unmount()
    container.remove()
  }
})

test("layer edit dialog footer shows download options and hides text editing", () => {
  const container = document.createElement("div")
  document.body.append(container)
  const value = result({
    id: "studio_gen_layer_edit_footer",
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
    // 文字编辑功能先隐藏：底栏不渲染文字工具栏，点击画布也不会创建文字
    expect(container.querySelector(".studio-layer-edit-text-toolbar")).toBeNull()
    expect(container.querySelector(".studio-layer-edit-text-trigger")).toBeNull()
    const composite = container.querySelector<HTMLElement>(".studio-layer-separation-composite")!
    composite.getBoundingClientRect = () =>
      ({ x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 250, width: 500, height: 250, toJSON: () => ({}) })
    composite.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 250, clientY: 125 }))
    expect(container.querySelector(".studio-layer-edit-text-input")).toBeNull()
    expect(container.querySelector(".studio-layer-edit-text-item")).toBeNull()

    // 选中非文本图层仍然生效
    const layer = container.querySelector<HTMLImageElement>(".studio-layer-edit-stage .studio-layer-separation-composite-layer")!
    layer.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 50, clientY: 50, pointerId: 1 }))
    expect(layer.classList.contains("is-selected")).toBe(true)

    const downloadTrigger = container.querySelector<HTMLButtonElement>(".studio-layer-edit-download-trigger")!
    expect(downloadTrigger.textContent).toContain("下载")
    downloadTrigger.click()
    const options = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-layer-edit-download-option"))
    expect(options.map((option) => option.textContent?.trim())).toEqual(["全部图层", "合成图"])
    expect(options[0]?.getAttribute("role")).toBe("menuitemradio")
    expect(options[0]?.getAttribute("aria-checked")).toBe("false")
    expect(options[1]?.getAttribute("aria-checked")).toBe("true")
    expect(options[1]?.classList.contains("is-selected")).toBe(true)
  } finally {
    unmount()
    container.remove()
  }
})

test("layer edit dialog shows download success notice above the mask", async () => {
  const container = document.createElement("div")
  document.body.append(container)
  const desktop = { saveFilePicker: async () => "C:\\tmp\\layers.zip", writeFileBuffer: async () => {} }
  Object.assign(window, { api: desktop })
  const value = result({
    id: "studio_gen_layer_edit_download_notice",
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
    container.querySelector<HTMLButtonElement>(".studio-layer-edit-download-trigger")!.click()
    const options = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-layer-edit-download-option"))
    options[0]!.click()
    let notice: Element | null = null
    for (let index = 0; index < 100 && !notice; index++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
      notice = container.querySelector(".studio-layer-edit-toast .floating-notice-message")
    }
    expect(notice?.textContent).toBe("下载成功")
    const toast = container.querySelector(".studio-layer-edit-toast")
    expect(toast?.parentElement?.classList.contains("studio-doodle-edit-overlay")).toBe(true)
  } finally {
    delete (window as unknown as { api?: unknown }).api
    unmount()
    container.remove()
  }
})
