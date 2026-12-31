import { plugin } from "bun"
import { expect, test } from "bun:test"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import solid from "vite-plugin-solid"
import type { StudioGenerationLayer, StudioGenerationResult } from "./types"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "studio-details-layer-separation-dom-test",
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
const { StudioDetails } = await import("./studio-conversation")
const { LanguageProvider } = await import("@/context/language")
const { PlatformProvider } = await import("@/context/platform")

const BASE_IMAGE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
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
    images: [{ id: "base", url: BASE_IMAGE }],
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  }
}

function renderDetails(
  value: StudioGenerationResult,
  hideCover = true,
  onLayerEdit?: (layer: StudioGenerationLayer) => void,
) {
  const container = document.createElement("div")
  document.body.append(container)
  const unmount = render(
    () => {
      const noop = () => {}
      return createComponent(PlatformProvider, {
        value: { platform: "web", openLink: noop, restart: async () => {}, back: noop, forward: noop, notify: async () => {} },
        get children() {
          return createComponent(LanguageProvider, {
            locale: "zh",
            get children() {
              return createComponent(StudioDetails, {
                result: value,
                image: value.images[0],
                imageLabel: "",
                regenerateDisabled: true,
                showVideoGeneration: false,
                hideCover,
                onSelectImage: () => {},
                onRegenerate: () => {},
                onGenerateVideo: () => {},
                onUpscale: () => {},
                onCutout: () => {},
                onInpaint: () => {},
                onOutpaint: () => {},
                onLayerEdit,
              })
            },
          })
        },
      })
    },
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

test("layer separation success lists split layers with prompts in studio-details", () => {
  const view = renderDetails(
    result({
      layers: [
        { image: BASE_IMAGE, zIndex: 0, name: "底图", description: "底图提示词" },
        { image: `${LAYER_IMAGE}2`, zIndex: 2, name: "素材 2", description: "紫色圈圈" },
        { image: `${LAYER_IMAGE}1`, zIndex: 1, name: "素材 1" },
      ],
    }),
    false,
  )
  try {
    const panel = view.container.querySelector(".studio-detail-panel")
    expect(panel?.classList.contains("studio-detail-panel--layer-separation")).toBe(true)
    expect(view.container.querySelector(".studio-detail-cover")).toBeNull()
    expect(view.container.querySelector(".studio-detail-title")?.textContent).toBe("创意描述")
    expect(view.container.querySelector(".studio-detail-title")?.classList.contains("studio-detail-title--layer-separation")).toBe(true)
    expect(view.container.querySelector(".studio-detail-copy")?.classList.contains("studio-detail-copy--layer-separation")).toBe(true)
    expect(view.container.querySelector(".studio-detail-copy")?.textContent?.trim()).toBe(
      "对输入图片进行精准的图层识别与分离，自动识别并独立拆分画面中的各类元素，包括（素材 1、素材 2等）。支持对指定文字图层及各元素的位置进行手动调整，在保留原图整体视觉风格、构图关系、光影效果、色彩及材质质感不变的基础上，实现各图层的独立编辑与灵活调整。",
    )
    expect(view.container.querySelector(".studio-layer-details-title")?.textContent).toBe("图层分离（2）")
    const items = Array.from(view.container.querySelectorAll<HTMLElement>(".studio-layer-details-item"))
    expect(items).toHaveLength(2)
    expect(items.map((item) => item.querySelector(".studio-layer-details-canvas img")?.getAttribute("src"))).toEqual([
      `${LAYER_IMAGE}1`,
      `${LAYER_IMAGE}2`,
    ])
    expect(items.map((item) => item.querySelector(".studio-layer-details-prompt")?.textContent)).toEqual([
      "素材 1",
      "紫色圈圈",
    ])
    const sectionTitles = Array.from(view.container.querySelectorAll(".studio-detail-section-title")).map((node) => node.textContent?.trim())
    expect(sectionTitles).not.toContain("生成信息")
    expect(sectionTitles).not.toContain("提示词")
  } finally {
    view.dispose()
  }
})

test("layer separation without recognized layer names falls back to the template description", () => {
  const view = renderDetails(
    result({
      layers: [{ image: LAYER_IMAGE, zIndex: 1, description: "紫色圈圈" }],
    }),
  )
  try {
    expect(view.container.querySelector(".studio-detail-copy")?.textContent?.trim()).toBe(
      "对输入图片进行精准的图层识别与分离，自动识别并独立拆分画面中的各类元素，包括标题文字、辅助文案、主体对象、背景元素及装饰元素等。支持对指定文字图层及各元素的位置进行手动调整，在保留原图整体视觉风格、构图关系、光影效果、色彩及材质质感不变的基础上，实现各图层的独立编辑与灵活调整。",
    )
  } finally {
    view.dispose()
  }
})

test("layer visibility toggles hidden state and restores layer actions", () => {
  const layer: StudioGenerationLayer = { image: LAYER_IMAGE, zIndex: 1, name: "素材 1", description: "紫色圈圈" }
  const edited: StudioGenerationLayer[] = []
  const view = renderDetails(result({ id: "studio_gen_layer_visibility_toggle", layers: [layer] }), false, (item) => {
    edited.push(item)
  })
  try {
    const detailsItem = () => view.container.querySelector<HTMLElement>(".studio-layer-details-item")!
    const visibility = () =>
      detailsItem().querySelector<HTMLButtonElement>(".studio-layer-details-action--visibility")!
    visibility().click()
    expect(detailsItem().classList.contains("studio-layer-details-item--hidden")).toBe(true)
    expect(visibility().getAttribute("aria-label")).toBe("显示图层")
    expect(visibility().querySelector("img")?.getAttribute("src")).toContain("eye_slash.png")
    visibility().click()
    expect(detailsItem().classList.contains("studio-layer-details-item--hidden")).toBe(false)
    expect(visibility().getAttribute("aria-label")).toBe("隐藏图层")
    expect(visibility().querySelector("img")?.getAttribute("src")).toContain("enhance_eyes.png")
    detailsItem().querySelector<HTMLButtonElement>(".studio-layer-details-action--edit")!.click()
    expect(edited).toEqual([layer])

    const hover = (selector: string, iconLeft = 0) => {
      const button = detailsItem().querySelector<HTMLButtonElement>(selector)!
      button.getBoundingClientRect = () =>
        ({ left: iconLeft, top: 300, width: 16, height: 16, right: iconLeft + 16, bottom: 316, x: iconLeft, y: 300, toJSON: () => ({}) }) as DOMRect
      button.dispatchEvent(new MouseEvent("mouseenter"))
      const tooltip = document.body.querySelector<HTMLElement>(".studio-layer-action-tooltip")!
      const result = {
        text: tooltip.textContent,
        arrowLeft: tooltip.querySelector<HTMLElement>(".studio-layer-action-tooltip-arrow")!.style.left,
      }
      button.dispatchEvent(new MouseEvent("mouseleave"))
      return result
    }
    expect(hover(".studio-layer-details-action--edit").text).toBe("图层编辑")
    expect(hover(".studio-layer-details-action--download").text).toBe("下载图层")
    expect(hover(".studio-layer-details-action--visibility").text).toBe("隐藏图层")
    // 图标不在窗口边缘时提示框以图标为中心，小三角形在提示框里居中
    expect(hover(".studio-layer-details-action--edit", 500).arrowLeft).toBe("34px")
    // 图标靠近窗口右边缘时提示框整体左移，小三角形在提示框里靠右一些，仍然对准图标
    expect(hover(".studio-layer-details-action--visibility", 1000).arrowLeft).toBe("60px")
    visibility().click()
    expect(hover(".studio-layer-details-action--visibility").text).toBe("显示图层")
  } finally {
    view.dispose()
  }
})

test("other capabilities keep the default studio-details panel without layer list", () => {
  const view = renderDetails(
    result({
      capability: "image.generate",
      layers: [{ image: LAYER_IMAGE, zIndex: 1, description: "紫色圈圈" }],
    }),
  )
  try {
    expect(view.container.querySelector(".studio-detail-panel--layer-separation")).toBeNull()
    expect(view.container.querySelector(".studio-layer-details-section")).toBeNull()
  } finally {
    view.dispose()
  }
})
