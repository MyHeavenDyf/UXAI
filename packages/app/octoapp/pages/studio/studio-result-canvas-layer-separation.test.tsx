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
