import { expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createRoot, createSignal } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"
import { createRecommendationMode } from "./studio-recommendation-mode"
import type { DoodleLayer, DoodleSendRequest } from "./studio-doodle-edit-model"
import { isStudioCustomSizeValid, type StudioLayerSeparationResolution } from "./studio-shared"
import type { StudioAsset, StudioCapability } from "./types"
import { studioReferenceNames } from "@opencode-ai/core/studio-mentions"
import type { StudioComposerInputApi, StudioComposerMenu } from "./studio-composer"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "studio-composer-recommendation-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.(svg|png)$/ }, (args) => ({ contents: `export default ${JSON.stringify(args.path)}`, loader: "js" }))
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { StudioComposer } = await import("./studio-composer")
const { StudioUserBubbleText } = await import("./studio-conversation")
const { StudioDoodleEditDialog, fitImageSize, strokeCursor, toolCursor } = await import("./studio-doodle-edit-dialog")
const { PlatformProvider } = await import("@/context/platform")
const { tracker } = await import("@/utils/tracker")

function setup(model = "seedream-5-lite", template?: Parameters<typeof StudioComposer>[0]["selectedStyleTemplate"]) {
  return createRoot((dispose) => {
    const [state, setState] = createStore({
      audio: false, prompt: "一只猫",
      enabled: true, capability: "image.generate" as StudioCapability,
      entryMode: "conversation" as "conversation" | "board",
      entries: {} as Record<string, StudioCapability>,
      menu: null as StudioComposerMenu, model, submitted: 0,
      seedream: true, customWidth: 0, customHeight: 0, isCustom: false,
      layerSeparationResolution: "auto" as StudioLayerSeparationResolution,
      assets: [] as StudioAsset[],
      doodleAssets: [] as StudioAsset[],
    })
    const mode = createRecommendationMode({
      key: () => "session", enabled: () => state.enabled, ready: () => true, busy: () => false,
      entries: () => state.entries, save: (key, value) => setState("entries", key, value),
      global: () => state.capability, setGlobal: (value) => setState("capability", value),
    })
    const telemetry = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => Response.json({}), { preconnect: globalThis.fetch.preconnect }))
    const container = document.createElement("div")
    document.body.append(container)
    const inputApi: StudioComposerInputApi = { serialize: () => "", snapshot: () => ({ prompt: "", recipeMain: "", recipeExtra: "", mentionImages: {} }), restore: () => {}, stripMentions: () => {} }
    const noop = () => {}
    const unmount = render(() => createComponent(PlatformProvider, {
      value: { platform: "web", openLink: noop, restart: async () => {}, back: noop, forward: noop, notify: async () => {} },
      get children() {
        return createComponent(StudioComposer, {
          get entryMode() { return state.entryMode },
          selectedStyleTemplate: template,
          inputApi, get prompt() { return state.prompt }, get capability() { return mode.capability() },
          get recommendationEnabled() { return mode.active() },
          get styleModel() { return state.model },
          get openMenu() { return state.menu },
          canGenerateVideo: true, get canUseSeedream() { return state.seedream }, canCreateStyleTemplate: false,
          permissionStatus: "ready", onRetryPermission: noop,
          maxReferenceImages: 3, aspectRatio: "3:4", count: 1,
          get layerSeparationResolution() { return state.layerSeparationResolution },
          get customWidth() { return state.customWidth },
          get customHeight() { return state.customHeight },
          get isCustom() { return state.isCustom },
          get assets() { return state.assets }, videoFrames: {}, videoDuration: "5", videoQualityMode: "480", videoMode: "all-reference", videoInputMode: "first-last-frame",
          get videoGenerateAudio() { return state.audio },
          status: "idle", busy: false, canSubmit: true, actionsBlocked: false,
          styleTemplateEditorOpen: false, recipeMainPrompt: "", recipeExtraPrompt: "",
          onPrompt: (value) => setState("prompt", value), onCapability: mode.select, onStyleModel: (value) => setState("model", value),
          onOpenMenu: (value) => setState("menu", value),
          onAspectRatio: noop, onCount: noop,
          onLayerSeparationResolution: (value) => setState("layerSeparationResolution", value),
          onCustomWidth: (value) => setState("customWidth", value),
          onCustomHeight: (value) => setState("customHeight", value),
          onIsCustom: (value) => setState("isCustom", value),
           onVideoDuration: noop, onVideoQualityMode: noop, onVideoMode: noop, onVideoInputMode: noop, onVideoGenerateAudio: (value) => setState("audio", value),
          onStyleTemplateEditorOpen: noop, onStyleTemplateDescription: noop, onRestoreStyleTemplateDescription: noop,
          onRecipeMainPrompt: noop, onRecipeExtraPrompt: noop,
          onSubmit: () => setState("submitted", (value) => value + 1), onKeyDown: noop,
          onPickFile: noop, onPickVideoFrame: noop, onPasteImage: noop,
          onDropFiles: noop, onDropImageUrl: noop, onRemoveAsset: noop, onRemoveVideoFrame: noop, onSwapVideoFrames: noop,
          onDoodleEdit: (asset) => setState("doodleAssets", (items) => [...items, asset]),
          onExitRecommendation: () => setState("enabled", false),
        })
      },
    }), container)
    return { container, state, setState, mode, inputApi, dispose: () => { unmount(); container.remove(); telemetry.mockRestore(); dispose() } }
  })
}

test.each(["conversation", "board"] as const)("%s video composer toggles audio and appends preset text", (entryMode) => {
  const value = setup()
  try {
    value.setState("enabled", false)
    value.setState("entryMode", entryMode)
    value.mode.select("video.generate")
    const audio = value.container.querySelector<HTMLButtonElement>(".studio-composer-audio-toggle")!
    audio.click()
    expect(value.state.audio).toBe(true)
    audio.querySelector(".studio-composer-audio-info")!.dispatchEvent(new MouseEvent("mouseenter"))
    value.container.querySelector<HTMLButtonElement>(".studio-composer-audio-chip")!.click()
    expect(value.state.prompt).toBe("一只猫，背景播放轻快的电子音乐。")
    audio.click()
    expect(value.state.audio).toBe(false)
    expect(value.container.querySelector(".studio-composer-audio-popover")).toBeNull()
  } finally { value.dispose() }
})

test("canvas home exposes the shared dictation button in image and video modes", () => {
  const value = setup()
  try {
    value.setState("enabled", false)
    value.setState("entryMode", "board")
    expect(value.container.querySelector<HTMLButtonElement>('[data-action="prompt-voice"]')?.disabled).toBe(false)
    button(value.container, "图片生成").click()
    button(value.container, "视频生成").click()
    expect(value.container.querySelector<HTMLButtonElement>('[data-action="prompt-voice"]')?.disabled).toBe(false)
  } finally { value.dispose() }
})

test("the real composer serializes same-name references independently and restores them by image", () => {
  const value = setup("seedream-5-pro")
  try {
    value.setState("enabled", false)
    value.setState("assets", studioReferenceNames([
      { id: "a", name: "person@home.png", mime: "image/png", dataUrl: "https://example.test/a.png" },
      { id: "b", name: "person@home.png", mime: "image/png", dataUrl: "https://example.test/b.png" },
    ]))
    value.state.assets.forEach((_, index) => {
      value.container.querySelector<HTMLButtonElement>(".studio-composer-icon-at")!.click()
      value.container.querySelectorAll<HTMLElement>(".studio-at-menu-item")[index]
        .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))
    })
    const snapshot = value.inputApi.snapshot()
    expect(snapshot.prompt).toContain("@person@home_1\u200B")
    expect(snapshot.prompt).toContain("@person@home_2\u200B")
    expect(snapshot.mentionImages).toEqual({ "person@home_1": "https://example.test/a.png", "person@home_2": "https://example.test/b.png" })
    value.setState("assets", (items) => items.toReversed())
    expect(value.inputApi.snapshot()).toEqual(snapshot)
    const html = value.inputApi.serialize()
    value.setState("assets", (items) => items.map((asset) => ({ ...asset, id: `restored-${asset.id}` })))
    value.inputApi.restore(html)
    expect(value.inputApi.snapshot()).toEqual(snapshot)
  } finally { value.dispose() }
})

function button(container: HTMLElement, label: string) {
  const node = Array.from(container.querySelectorAll("button")).find((node) => node.textContent?.trim() === label)
  if (!node) throw new Error(`Missing button: ${label}`)
  return node
}

test("the capability menu lists layer separation above upscale with its configured icon", () => {
  const value = setup()
  try {
    value.setState("menu", "capability")
    const options = Array.from(value.container.querySelectorAll<HTMLButtonElement>(".studio-capability-option"))
    expect(options.map((option) => option.querySelector(".studio-capability-label")?.textContent)).toEqual([
      "图片生成",
      "视频生成",
      "图层分离",
      "变清晰",
      "抠图",
      "智能重绘",
      "扩图",
      "场景融合",
    ])
    expect(options[2]?.querySelector(".studio-capability-icon")?.classList.contains("studio-capability-icon-layer-separation")).toBe(true)
    expect(options[2]?.disabled).toBe(false)
    expect(options[2]?.title).toBe("智能分离画面中的主体与图层")
    expect(options[3]?.querySelector(".studio-capability-icon")?.classList.contains("studio-capability-icon-3")).toBe(true)
  } finally {
    value.dispose()
  }
})

test("the capability menu only shows layer separation in conversation with a Seedream model", () => {
  const value = setup("seedream-5-lite")
  try {
    value.setState("menu", "capability")
    expect(Array.from(value.container.querySelectorAll(".studio-capability-label")).map((node) => node.textContent)).toContain("图层分离")
    value.setState("model", "qwen")
    expect(Array.from(value.container.querySelectorAll(".studio-capability-label")).map((node) => node.textContent)).not.toContain("图层分离")
    value.setState("model", "seedream-5-pro")
    expect(Array.from(value.container.querySelectorAll(".studio-capability-label")).map((node) => node.textContent)).toContain("图层分离")
    value.setState("entryMode", "board")
    expect(value.container.querySelector(".studio-capability-option")).not.toBeNull()
    expect(value.container.textContent).not.toContain("图层分离")
  } finally {
    value.dispose()
  }
})

test("selecting layer separation opens the shared-style image settings popup with resolution options", async () => {
  const value = setup()
  try {
    value.setState("enabled", false)
    button(value.container, "图片生成").click()
    button(value.container, "图层分离").click()
    expect(value.mode.capability()).toBe("image.layer-separation")
    expect(button(value.container, "图层分离")).not.toBeNull()
    expect(value.container.querySelector('.studio-composer-ref-slot button[aria-label="上传参考图"]')).not.toBeNull()
    expect(value.container.querySelector(".studio-composer-toolbar-item--settings .studio-composer-icon-tool-ratio-icon.custom")).not.toBeNull()
    expect(
      Array.from(value.container.querySelectorAll(".studio-composer-toolbar-item--settings .studio-composer-icon-tool-text")).map((node) =>
        node.textContent?.trim(),
      ),
    ).toEqual(["智能", "智能"])
    value.container.querySelector<HTMLButtonElement>('.studio-composer-toolbar-item--settings button')!.click()
    const menu = value.container.querySelector(".studio-layer-separation-settings-menu")
    expect(menu).not.toBeNull()
    expect(menu?.querySelector(".studio-image-settings-title")?.textContent).toBe("图片设置")
    expect(Array.from(menu?.querySelectorAll(".studio-image-settings-label") ?? []).map((node) => node.textContent)).toEqual(["图片比例", "选择分辨率"])
    const ratioButtons = Array.from(menu?.querySelectorAll<HTMLButtonElement>(".studio-image-settings-ratios .studio-image-settings-ratio") ?? [])
    expect(ratioButtons.map((node) => node.textContent?.trim())).toEqual(["1:1", "2:3", "3:4", "9:16", "3:2", "4:3", "16:9", "智能"])
    expect(
      ratioButtons
        .slice(0, 7)
        .every((node) => node.disabled && !node.hasAttribute("title") && node.closest('[data-component="tooltip-trigger"]')),
    ).toBe(true)
    const lockedRatioTrigger = ratioButtons[3]?.closest<HTMLElement>('[data-component="tooltip-trigger"]')
    expect(ratioButtons[7]?.classList.contains("active")).toBe(true)
    expect(ratioButtons[7]?.querySelector(".studio-image-settings-ratio-icon.custom .studio-image-settings-ratio-icon-l")).not.toBeNull()
    const smartRatioTrigger = ratioButtons[7]?.closest<HTMLElement>('[data-component="tooltip-trigger"]')
    expect(smartRatioTrigger?.textContent?.trim()).toBe("智能")
    expect(smartRatioTrigger?.querySelector(".studio-image-settings-ratio-text")?.classList.contains("studio-layer-separation-smart-text")).toBe(false)
    const resolutionButtons = Array.from(menu?.querySelectorAll<HTMLButtonElement>(".studio-video-settings-quality .studio-image-settings-count") ?? [])
    expect(resolutionButtons.map((node) => node.textContent?.trim())).toEqual(["智能", "1K", "1.5K", "2K"])
    expect(resolutionButtons[0]?.classList.contains("active")).toBe(true)
    const smartResolutionTrigger = resolutionButtons[0]?.querySelector<HTMLElement>('[data-component="tooltip-trigger"]')
    expect(smartResolutionTrigger?.textContent?.trim()).toBe("智能")
    expect(smartResolutionTrigger?.querySelector("span")?.classList.contains("studio-layer-separation-smart-text")).toBe(false)
    expect(resolutionButtons.slice(1).every((node) => !node.querySelector('[data-component="tooltip-trigger"]'))).toBe(true)
    for (const [index, resolution] of [[1, "1K"], [2, "1.5K"], [3, "2K"], [0, "auto"]] as const) {
      resolutionButtons[index]?.click()
      expect(value.state.layerSeparationResolution).toBe(resolution)
      expect(resolutionButtons[index]?.classList.contains("active")).toBe(true)
      expect(resolutionButtons.filter((node) => node.classList.contains("active"))).toHaveLength(1)
      expect(ratioButtons[7]?.classList.contains("active")).toBe(true)
      expect(
        Array.from(value.container.querySelectorAll(".studio-composer-toolbar-item--settings .studio-composer-icon-tool-text")).map((node) => node.textContent),
      ).toEqual(["智能", resolution === "auto" ? "智能" : resolution])
    }
    resolutionButtons[3]?.click()
    expect(value.state.layerSeparationResolution).toBe("2K")
    expect(value.container.querySelector(".studio-composer-toolbar-item--settings")?.textContent).toContain("2K")

    lockedRatioTrigger?.dispatchEvent(new PointerEvent("pointerenter"))
    await Bun.sleep(20)
    expect(Array.from(document.querySelectorAll('[data-component="tooltip"][data-expanded]')).map((node) => node.textContent)).toEqual([
      "根据输入图片智能匹配比例，不支持调整",
    ])
    smartRatioTrigger?.dispatchEvent(new PointerEvent("pointerenter"))
    await Bun.sleep(20)
    expect(Array.from(document.querySelectorAll('[data-component="tooltip"][data-expanded]')).map((node) => node.textContent)).toEqual([
      "根据上传图片尺寸，智能匹配最佳比例",
    ])
    smartResolutionTrigger?.dispatchEvent(new PointerEvent("pointerenter"))
    await Bun.sleep(20)
    expect(Array.from(document.querySelectorAll('[data-component="tooltip"][data-expanded]')).map((node) => node.textContent)).toEqual([
      "输出尺寸将根据上传图片和所选分辨率自动调整",
    ])

    const summaryTriggers = Array.from(
      value.container.querySelectorAll<HTMLElement>(".studio-composer-toolbar-item--settings [data-component='tooltip-trigger']"),
    )
    expect(value.container.querySelector(".studio-composer-toolbar-item--settings .studio-composer-icon-tool-ratio-icon.custom")).not.toBeNull()
    expect(summaryTriggers.map((node) => node.textContent?.trim())).toEqual(["智能"])
    summaryTriggers[0]?.dispatchEvent(new PointerEvent("pointerenter"))
    await Bun.sleep(20)
    expect(Array.from(document.querySelectorAll('[data-component="tooltip"][data-expanded]')).map((node) => node.textContent)).toEqual([
      "根据上传图片尺寸，智能匹配最佳比例",
    ])
  } finally {
    value.dispose()
  }
})

test("layer separation adapts the image ratio setting to the uploaded image", () => {
  const value = setup()
  try {
    value.setState("enabled", false)
    button(value.container, "图片生成").click()
    button(value.container, "图层分离").click()
    value.container.querySelector<HTMLButtonElement>(".studio-composer-toolbar-item--settings button")!.click()
    const ratioButtons = () =>
      Array.from(value.container.querySelectorAll<HTMLButtonElement>(".studio-layer-separation-ratios .studio-image-settings-ratio"))
    const summaryTexts = () =>
      Array.from(value.container.querySelectorAll(".studio-composer-toolbar-item--settings .studio-composer-icon-tool-text")).map(
        (node) => node.textContent,
      )

    value.setState("assets", [
      { id: "four-three", name: "four-three.png", mime: "image/png", dataUrl: "data:image/png;base64,AA==", width: 400, height: 300 },
    ])
    expect(ratioButtons()[5]?.textContent?.trim()).toBe("4:3")
    expect(ratioButtons()[5]?.classList.contains("active")).toBe(true)
    expect(ratioButtons()[5]?.disabled).toBe(true)
    expect(ratioButtons()[7]?.classList.contains("active")).toBe(false)
    expect(ratioButtons()[7]?.disabled).toBe(true)
    expect(summaryTexts()).toEqual(["4:3", "智能"])
    expect(
      value.container.querySelector<HTMLElement>(".studio-composer-toolbar-item--settings .studio-composer-icon-tool-ratio-icon")?.style.getPropertyValue("--icon-w"),
    ).toBe("11.68px")
    expect(
      value.container.querySelector<HTMLElement>(".studio-composer-toolbar-item--settings .studio-composer-icon-tool-ratio-icon")?.style.getPropertyValue("--icon-h"),
    ).toBe("10.5px")
    expect(
      Array.from(
        value.container.querySelectorAll<HTMLElement>(".studio-composer-toolbar-item--settings [data-component='tooltip-trigger']"),
      ).map((node) => node.textContent?.trim()),
    ).toEqual(["智能"])

    value.setState("assets", [
      { id: "unmatched", name: "unmatched.png", mime: "image/png", dataUrl: "data:image/png;base64,AA==", width: 500, height: 400 },
    ])
    expect(ratioButtons()[7]?.classList.contains("active")).toBe(true)
    expect(ratioButtons()[7]?.disabled).toBe(false)
    expect(ratioButtons().slice(0, 7).every((node) => !node.classList.contains("active"))).toBe(true)
    expect(summaryTexts()).toEqual(["智能", "智能"])
    expect(
      value.container.querySelector(".studio-composer-toolbar-item--settings .studio-composer-icon-tool-ratio-icon.custom .studio-composer-icon-tool-ratio-icon-l"),
    ).not.toBeNull()
    expect(
      Array.from(
        value.container.querySelectorAll<HTMLElement>(".studio-composer-toolbar-item--settings [data-component='tooltip-trigger']"),
      ).map((node) => node.textContent?.trim()),
    ).toEqual(["智能", "智能"])

    value.setState("assets", [])
    expect(ratioButtons()[7]?.classList.contains("active")).toBe(true)
    expect(summaryTexts()).toEqual(["智能", "智能"])
  } finally {
    value.dispose()
  }
})

test("the real composer suspends its recommendation chip and send label in video, then restores them", () => {
  const value = setup()
  try {
    expect(value.container.querySelector("[data-studio-recommendation-chip]")).not.toBeNull()
    expect(value.container.querySelector(".studio-composer-send")?.getAttribute("title")).toBe("图片提示词扩写")
    button(value.container, "图片生成").click()
    button(value.container, "视频生成").click()
    expect(value.mode.capability()).toBe("video.generate")
    expect(value.state.enabled).toBe(true)
    expect(value.container.querySelector("[data-studio-recommendation-chip]")).toBeNull()
    expect(value.container.querySelector(".studio-composer-send")?.getAttribute("title")).toBe("生成")
    expect(value.container.querySelector(".studio-composer-video-frames")).not.toBeNull()
    value.container.querySelector<HTMLButtonElement>(".studio-composer-send")?.click()
    expect(value.state.submitted).toBe(1)
    button(value.container, "视频生成").click()
    button(value.container, "图片生成").click()
    expect(value.container.querySelector("[data-studio-recommendation-chip]")).not.toBeNull()
    expect(value.container.querySelector(".studio-composer-send")?.getAttribute("title")).toBe("图片提示词扩写")
  } finally { value.dispose() }
})

test.each(["seedream-5-lite", "seedream-5-pro"])("recommendation leaves %s selectors usable while restricting templates and mentions", (model) => {
  const value = setup(model)
  try {
    expect(button(value.container, "图片生成").disabled).toBe(false)
    expect(button(value.container, "风格模板").disabled).toBe(true)
    expect(value.container.querySelector(".studio-composer-icon-at")).toBeNull()
    const selector = value.container.querySelector<HTMLButtonElement>(".studio-composer-toolbar-item--style button")
    expect(selector?.disabled).toBe(false)
    selector?.click()
    const option = value.container.querySelector<HTMLButtonElement>(".studio-style-option:not(.active)")
    expect(option).not.toBeNull()
    option?.click()
    expect(value.state.model).not.toBe(model)
    expect(value.state.enabled).toBe(true)
    value.setState("model", model)
    value.setState("menu", null)
    value.setState("enabled", false)
    expect(button(value.container, "风格模板").disabled).toBe(false)
    expect(value.container.querySelector(".studio-composer-icon-at")).not.toBeNull()
  } finally { value.dispose() }
})

test("the ordinary composer keeps the shared mention popup and rich reference insertion", () => {
  const value = setup("seedream-5-pro")
  try {
    value.setState("enabled", false)
    value.container.querySelector<HTMLButtonElement>(".studio-composer-icon-at")!.click()
    expect(value.container.querySelector(".studio-at-menu-empty-text")?.textContent).toBe("你还没有添加图片")
    expect(value.container.querySelector<HTMLElement>(".studio-at-menu")?.style.height).toBe("150px")
    value.setState("assets", [
      { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
    ])
    expect(value.container.querySelector<HTMLElement>(".studio-at-menu")?.style.height).toBe("120px")
    expect(value.container.querySelector(".studio-at-menu-name")?.textContent).toBe("portrait.final")
    value.container
      .querySelector<HTMLElement>(".studio-at-menu-item")!
      .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))
    expect(value.container.querySelector(".studio-at-menu")).toBeNull()
    const chip = value.container.querySelector<HTMLElement>(".studio-composer-at-chip")!
    expect(chip.getAttribute("data-mention")).toBe("portrait.final")
    expect(chip.querySelector("img")?.getAttribute("src")).toBe("https://example.test/portrait.png")
    expect(chip.closest('[contenteditable="true"]')).toBe(document.activeElement)
    expect(value.inputApi.snapshot().prompt).toContain("@portrait.final\u200B")
    expect(value.inputApi.snapshot().mentionImages).toEqual({ "portrait.final": "https://example.test/portrait.png" })
    chip.nextSibling?.remove()
    expect(value.inputApi.snapshot().prompt).toContain("@portrait.final\u200B")
  } finally {
    value.dispose()
  }
})

test("uploaded reference images carry the Seedream 5.0 Pro edit badge only on Pro", () => {
  const value = setup("seedream-5-pro")
  try {
    value.setState("enabled", false)
    value.setState("assets", [
      { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
    ])
    const badge = value.container.querySelector<HTMLElement>(".studio-composer-ref-item .studio-composer-ref-edit-badge")!
    expect(badge).not.toBeNull()
    expect(badge.querySelector("img")?.getAttribute("class")).toBe("studio-composer-ref-edit-badge-icon")
    expect(badge.querySelector("img")?.getAttribute("src")).toContain("edit_badge_star.png")
    value.setState("model", "seedream-5-lite")
    expect(value.container.querySelector(".studio-composer-ref-edit-badge")).toBeNull()
    value.setState("model", "qwen")
    expect(value.container.querySelector(".studio-composer-ref-edit-badge")).toBeNull()
    value.setState("model", "seedream-5-pro")
    expect(value.container.querySelector(".studio-composer-ref-edit-badge")).not.toBeNull()
  } finally { value.dispose() }
})

test("hovering the Seedream 5.0 Pro badge opens the doodle-edit popover and it survives moving into it", async () => {
  const value = setup("seedream-5-pro")
  try {
    value.setState("enabled", false)
    value.setState("assets", [
      { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
    ])
    const badge = value.container.querySelector<HTMLElement>(".studio-composer-ref-edit-badge")!
    badge.dispatchEvent(new MouseEvent("mouseenter"))
    const popover = value.container.querySelector<HTMLElement>(".studio-composer-ref-edit-popover")!
    expect(popover).not.toBeNull()
    expect(popover.querySelector(".studio-composer-ref-edit-popover-arrow")).not.toBeNull()
    const image = popover.querySelector<HTMLImageElement>(".studio-composer-ref-edit-popover-image")!
    expect(image.getAttribute("src")).toBe("https://example.test/portrait.png")
    const button = popover.querySelector<HTMLButtonElement>(".studio-composer-ref-edit-popover-button")!
    expect(button.textContent).toBe("涂鸦编辑")
    // 从徽标移入弹框本体：延迟收起被取消
    badge.dispatchEvent(new MouseEvent("mouseleave"))
    popover.dispatchEvent(new MouseEvent("mouseenter"))
    await Bun.sleep(200)
    expect(value.container.querySelector(".studio-composer-ref-edit-popover")).not.toBeNull()
    // 移出弹框本体后延迟收起
    popover.dispatchEvent(new MouseEvent("mouseleave"))
    await Bun.sleep(200)
    expect(value.container.querySelector(".studio-composer-ref-edit-popover")).toBeNull()
    // 风格模型切换时弹出框同步收起
    badge.dispatchEvent(new MouseEvent("mouseenter"))
    expect(value.container.querySelector(".studio-composer-ref-edit-popover")).not.toBeNull()
    value.setState("model", "seedream-5-lite")
    expect(value.container.querySelector(".studio-composer-ref-edit-popover")).toBeNull()
  } finally { value.dispose() }
})

test("the doodle-edit popover keeps the uploaded reference images expanded while the pointer moves up into it", async () => {
  const value = setup("seedream-5-pro")
  try {
    value.setState("enabled", false)
    value.setState("assets", [
      { id: "a", name: "a.png", mime: "image/png", dataUrl: "https://example.test/a.png" },
      { id: "b", name: "b.png", mime: "image/png", dataUrl: "https://example.test/b.png" },
    ])
    const stack = value.container.querySelector<HTMLElement>(".studio-composer-ref-stack")!
    expect(stack.classList.contains("expanded")).toBe(false)
    // 悬停第二张图片的徽标：图片展开并显示涂鸦编辑弹框
    const badge = value.container.querySelectorAll<HTMLElement>(".studio-composer-ref-edit-badge")[1]!
    badge.dispatchEvent(new MouseEvent("mouseenter"))
    expect(stack.classList.contains("expanded")).toBe(true)
    expect(value.container.querySelector(".studio-composer-ref-edit-popover")).not.toBeNull()
    expect(value.container.querySelector(".studio-composer-ref-upload-float")).toBeNull()
    // 鼠标从图片往上移向弹出框时会离开 stack：弹出框打开期间图片保持展开，位置不会对不上
    stack.dispatchEvent(new PointerEvent("pointerleave", { bubbles: false }))
    expect(stack.classList.contains("expanded")).toBe(true)
    expect(value.container.querySelector(".studio-composer-ref-edit-popover")).not.toBeNull()
    expect(value.container.querySelector(".studio-composer-ref-add")).not.toBeNull()
    // 移出弹出框后延迟收起，图片才收回
    value.container.querySelector<HTMLElement>(".studio-composer-ref-edit-popover")!.dispatchEvent(new MouseEvent("mouseleave"))
    await Bun.sleep(200)
    expect(value.container.querySelector(".studio-composer-ref-edit-popover")).toBeNull()
    expect(stack.classList.contains("expanded")).toBe(false)
    expect(value.container.querySelector(".studio-composer-ref-upload-float")).not.toBeNull()
  } finally { value.dispose() }
})

test("clicking the doodle-edit button hands the reference image to the host page", () => {
  const value = setup("seedream-5-pro")
  try {
    value.setState("enabled", false)
    value.setState("assets", [
      { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
    ])
    value.container.querySelector<HTMLElement>(".studio-composer-ref-edit-badge")!.dispatchEvent(new MouseEvent("mouseenter"))
    value.container.querySelector<HTMLButtonElement>(".studio-composer-ref-edit-popover-button")!.click()
    expect(value.state.doodleAssets).toHaveLength(1)
    expect(value.state.doodleAssets[0].id).toBe("portrait")
    expect(value.container.querySelector(".studio-composer-ref-edit-popover")).toBeNull()
  } finally { value.dispose() }
})

test("the doodle dialog renders the title/close header, the reference image, the left nav over the canvas and the prompt input below it", async () => {
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
    }), container)
    try {
      expect(container.querySelector(".studio-doodle-edit-header .studio-doodle-edit-title")?.textContent).toBe("涂鸦编辑")
      const close = container.querySelector<HTMLButtonElement>(".studio-doodle-edit-header .studio-doodle-edit-close")
      expect(close).not.toBeNull()
      expect(close?.getAttribute("aria-label")).toBe("关闭涂鸦编辑")
      expect(container.querySelector(".studio-doodle-edit-body .studio-doodle-edit-canvas")).not.toBeNull()
      // 图片容器（小方格背景）位于画布下方
      expect(container.querySelector(".studio-doodle-edit-stage")?.firstElementChild?.classList.contains("studio-doodle-edit-image-container")).toBe(true)
      // 导航栏与画布同处画布层，悬浮在画布左侧
      const stage = container.querySelector(".studio-doodle-edit-body .studio-doodle-edit-stage")
      expect(stage?.querySelector(":scope > .studio-doodle-edit-canvas")).not.toBeNull()
      expect(stage?.querySelector(":scope > .studio-doodle-edit-nav")).not.toBeNull()
      // 缩放控件与导航栏同处画布层，悬浮在画布左下角
      expect(stage?.querySelector(":scope > .studio-doodle-edit-zoom")).not.toBeNull()
      // 缩放控件的子元素依次为缩小按钮、分割线、百分比输入区、分割线、放大按钮：分割线有且只有两条，分别紧邻百分比输入区的左右两侧
      const zoomChildren = Array.from(stage?.querySelector(".studio-doodle-edit-zoom")?.children ?? [])
      expect(zoomChildren.map((node) => node.classList.contains("studio-doodle-edit-zoom-divider"))).toEqual([false, true, false, true, false])
      // 中间是可以直接输入缩放百分比的输入框
      expect(zoomChildren[2]?.querySelector(":scope > input.studio-doodle-edit-zoom-input")).not.toBeNull()
      // 画布下方（body 内、画布层之后）是提示词输入框一行：输入框和占位提示（空内容时显示）放在同一个容器里
      // （单行时占位提示不会超出输入框、排到右侧的按钮下面）；控件行（图片设置、分辨率下拉、发送按钮）与这个容器并列，
      // 永不与文字重叠
      const promptRow = container.querySelector(".studio-doodle-edit-body > .studio-doodle-edit-prompt-row")
      const field = promptRow?.querySelector(":scope > .studio-doodle-edit-prompt-field")
      const prompt = field?.querySelector<HTMLElement>(":scope > [contenteditable].studio-doodle-edit-prompt")
      expect(prompt).not.toBeNull()
      expect(field?.querySelector(":scope > .studio-doodle-edit-prompt-placeholder")?.textContent).toBe("描述你想如何调整图片")
      const controls = promptRow?.querySelector(".studio-doodle-edit-prompt-controls")!
      // 控件行里从左到右依次是：图片设置、分辨率下拉、发送按钮
      expect(
        Array.from(controls.children).map((node) => [node.classList.contains("studio-doodle-edit-image-settings"), node.classList.contains("studio-doodle-edit-resolution")]),
      ).toEqual([
        [true, false],
        [false, true],
        [false, false],
      ])
      const send = controls.querySelector<HTMLButtonElement>(":scope > button.studio-doodle-edit-prompt-send")
      expect(send).not.toBeNull()
      expect(send?.getAttribute("aria-label")).toBe("发送")
      // 分辨率下拉：默认 1K，展开后是 1K、1.5K、2K 三个选项，选择后收起并更新触发器显示。
      // 点击后的界面刷新是异步的，与文件里其他交互测试一致，等待后再断言
      const resolution = promptRow?.querySelector(".studio-doodle-edit-resolution")!
      const resolutionTrigger = promptRow?.querySelector<HTMLButtonElement>(".studio-doodle-edit-resolution-trigger")!
      expect(resolutionTrigger.getAttribute("aria-label")).toBe("分辨率")
      expect(resolutionTrigger.getAttribute("aria-expanded")).toBe("false")
      expect(resolutionTrigger.querySelector(".studio-doodle-edit-resolution-value")?.textContent).toBe("1K")
      resolutionTrigger.click()
      await Bun.sleep(20)
      expect(resolutionTrigger.getAttribute("aria-expanded")).toBe("true")
      const options = Array.from(resolution.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-resolution-option"))
      expect(options.map((option) => option.textContent)).toEqual(["1K", "1.5K", "2K"])
      expect(options.map((option) => option.getAttribute("aria-selected"))).toEqual(["true", "false", "false"])
      options[2]!.click()
      await Bun.sleep(20)
      expect(resolutionTrigger.querySelector(".studio-doodle-edit-resolution-value")?.textContent).toBe("2K")
      expect(resolution.querySelector(".studio-doodle-edit-resolution-menu")).toBeNull()
      // 导航栏图标自上而下依次为 location_north_up_right.png、AI_area.png、AI_help_write.png、eraser_line.png、title_character.png、square.png、upload.png、undo.png、redo.png，且每个图标都在外框内
      const icons = Array.from(stage?.querySelectorAll(".studio-doodle-edit-nav-item > img.studio-doodle-edit-nav-icon") ?? []).map((img) => img.getAttribute("src"))
      expect(icons).toEqual([
        expect.stringContaining("location_north_up_right.png"),
        expect.stringContaining("AI_area.png"),
        expect.stringContaining("AI_help_write.png"),
        expect.stringContaining("eraser_line.png"),
        expect.stringContaining("title_character.png"),
        expect.stringContaining("square.png"),
        expect.stringContaining("upload.png"),
        expect.stringContaining("undo.png"),
        expect.stringContaining("redo.png"),
      ])
      // 分割线有且只有一条，位于第 7、8 个图标之间
      const navChildren = Array.from(stage?.querySelector(".studio-doodle-edit-nav")?.children ?? [])
      expect(navChildren.filter((node) => node.classList.contains("studio-doodle-edit-nav-divider"))).toHaveLength(1)
      expect(navChildren[7]?.classList.contains("studio-doodle-edit-nav-divider")).toBe(true)
      // 第一个图标是可点击的“选择”工具（按钮）
      expect(container.querySelector(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item img")?.getAttribute("src")).toContain("location_north_up_right.png")
    } finally {
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("clicking the doodle select tool keeps it active", async () => {
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
    }), container)
    try {
      const select = container.querySelector<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item")!
      // 默认未选中
      expect(select.classList.contains("active")).toBe(false)
      // 点击后保持选中（再次点击不会取消）
      select.click()
      await Bun.sleep(20)
      expect(select.classList.contains("active")).toBe(true)
      expect(select.getAttribute("aria-pressed")).toBe("true")
      select.click()
      await Bun.sleep(20)
      expect(select.classList.contains("active")).toBe(true)
    } finally {
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("uploading an image in the doodle dialog switches to the select tool, so the image is framed and dragging it moves it even after another tool was active", async () => {
  // happy-dom 不会真正加载图片：用固定尺寸（301×201）的图片替身，并在设置 src 后触发 load
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Image")!
  Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: class extends descriptor.value {
      get width() {
        return 301
      }
      get height() {
        return 201
      }
      set src(_value: string) {
        queueMicrotask(() => this.dispatchEvent(new Event("load")))
      }
    },
  })
  try {
    await createRoot(async (dispose) => {
      const container = document.createElement("div")
      document.body.append(container)
      const unmount = render(() => createComponent(StudioDoodleEditDialog, {
        image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
        onClose: () => {},
      }), container)
      // 记录上传图片被画在底图上的位置（上传的图片按原图区域的 82% 绘制，宽高都小于参考图的 301×201，不会混进来），
      // 并补上测试环境缺少的绘制方法
      const uploads: number[][] = []
      const getContext = HTMLCanvasElement.prototype.getContext
      const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
        const context = getContext.call(this, type, options) as CanvasRenderingContext2D
        return new Proxy(context, {
          get: (target, property) =>
            property === "drawImage"
              ? (...args: unknown[]) => {
                  if (typeof args[3] === "number" && typeof args[4] === "number" && args[3] < 301 && args[4] < 201) uploads.push([args[1] as number, args[2] as number])
                }
              : typeof property === "string" && !(property in target)
                ? () => {}
                : Reflect.get(target, property),
        })
      } as typeof getContext)
      try {
        const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
        // 测试环境不支持指针捕获，也没有真实布局：给画布一个与实际一致的尺寸和位置
        canvas.setPointerCapture = () => {}
        canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
        // 导航栏的按钮依次为：选择、矩形框选、笔触、橡皮擦、文字、矩形、上传、撤销、重做
        const [select, rectSelect] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
        // 上传之前正在使用矩形框选工具：在这个工具下，按在画布上是开始框选主体物
        rectSelect!.click()
        await Bun.sleep(20)
        expect(rectSelect!.classList.contains("active")).toBe(true)

        // 通过隐藏的文件选择框上传一张 301×201 的图片
        const input = container.querySelector<HTMLInputElement>('input[type="file"]')!
        const file = new File(["image"], "upload.png", { type: "image/png" })
        Object.defineProperty(input, "files", { configurable: true, value: [file] })
        input.dispatchEvent(new Event("change"))
        // 参考图和上传的图片在这个测试里都是 301×201，上传完成后工具会切到选择工具
        for (let attempt = 0; attempt < 60 && !select!.classList.contains("active"); attempt++) await Bun.sleep(20)
        // 参考图是 301×201，在最大 588×500 的图片容器里按原尺寸居中显示：x (588-301)/2、y (500-201)/2。
        // 上传的图片不放大，最大占参考图区域（图片容器）宽高的 82%，并在这个区域中央显示
        const uploadWidth = 301 * 0.82
        const uploadHeight = 201 * 0.82
        const uploadX = (588 - 301) / 2 + (301 - uploadWidth) / 2
        const uploadY = (500 - 201) / 2 + (201 - uploadHeight) / 2
        expect(uploads.at(-1)![0]).toBeCloseTo(uploadX)
        expect(uploads.at(-1)![1]).toBeCloseTo(uploadY)
        // 上传后切换到选择工具：图片处于选中状态，显示选中框和缩放手柄
        expect(select!.classList.contains("active")).toBe(true)
        expect(rectSelect!.classList.contains("active")).toBe(false)

        // 按住图片中央拖动 20×10：图片跟着移动（画布在页面上的位置是 (100,100)，图片容器在画布内偏移 90px）
        const pressX = 100 + 90 + 588 / 2
        const pressY = 100 + 500 / 2
        const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
        at("pointerdown", pressX, pressY)
        at("pointermove", pressX + 20, pressY + 10)
        at("pointerup", pressX + 20, pressY + 10)
        at("lostpointercapture", pressX + 20, pressY + 10)
        await Bun.sleep(20)
        expect(uploads.at(-1)![0]).toBeCloseTo(uploadX + 20)
        expect(uploads.at(-1)![1]).toBeCloseTo(uploadY + 10)
      } finally {
        canvasContext.mockRestore()
        unmount()
        container.remove()
        dispose()
      }
    })
  } finally {
    Object.defineProperty(globalThis, "Image", descriptor)
  }
})

test("layer separation layers show in the doodle dialog as uploaded image elements that can be dragged", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Image")!
  Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: class extends descriptor.value {
      get width() {
        return 300
      }
      get height() {
        return 200
      }
      set src(_value: string) {
        queueMicrotask(() => this.dispatchEvent(new Event("load")))
      }
    },
  })
  try {
    await createRoot(async (dispose) => {
      const container = document.createElement("div")
      document.body.append(container)
      const draws: number[][] = []
      const getContext = HTMLCanvasElement.prototype.getContext
      // 只记录图层（90×80）的绘制位置：原图是 300×200
      const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
        const context = getContext.call(this, type, options) as CanvasRenderingContext2D
        return new Proxy(context, {
          get: (target, property) =>
            property === "drawImage"
              ? (...args: unknown[]) => {
                  if (args[3] === 90 && args[4] === 80) draws.push([args[1] as number, args[2] as number])
                }
              : typeof property === "string" && !(property in target)
                ? () => {}
                : Reflect.get(target, property),
        })
      } as typeof getContext)
      const unmount = render(() => createComponent(StudioDoodleEditDialog, {
        image: { id: "base", name: "base.png", mime: "image/png", dataUrl: "data:image/png;base64,BASE" },
        // 原图 300×200 在图片容器里显示范围是 x 144~444、y 150~350；图层在 (10%, 20%)、大小 30%×40%
        initialImages: [{ src: "data:image/png;base64,LAYER", left: 10, top: 20, width: 30, height: 40, name: "素材 1" }],
        onClose: () => {},
      }), container)
      try {
        const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
        canvas.setPointerCapture = () => {}
        canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
        await Bun.sleep(40)
        // 图层按原图里的位置和大小画出来：x = 144 + 300×10%、y = 150 + 200×20%、宽 300×30%、高 200×40%
        expect(draws.at(-1)).toEqual([174, 190])
        // 按住图层中央拖动 20×10：像上传的图片一样跟着移动
        const pressX = 100 + 90 + 174 + 45
        const pressY = 100 + 190 + 40
        const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
        at("pointerdown", pressX, pressY)
        at("pointermove", pressX + 20, pressY + 10)
        at("pointerup", pressX + 20, pressY + 10)
        at("lostpointercapture", pressX + 20, pressY + 10)
        await Bun.sleep(20)
        expect(draws.at(-1)).toEqual([194, 200])
        // 选中的图层可以像上传的图片一样用删除键删除
        const layerDraws = draws.length
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete" }))
        await Bun.sleep(20)
        expect(draws.length).toBe(layerDraws)
      } finally {
        canvasContext.mockRestore()
        unmount()
        container.remove()
        dispose()
      }
    })
  } finally {
    Object.defineProperty(globalThis, "Image", descriptor)
  }
})

// 打开弹框时预先放入的图层还在加载时，导出的图片会缺少这些图层：发送要等它们加载完成
test("the doodle editor waits for preset images to load before sending", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Image")!
  const layers: Array<() => void> = []
  const track = spyOn(tracker, "interaction").mockImplementation(() => {})
  Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: class extends descriptor.value {
      get width() {
        return 300
      }
      get height() {
        return 200
      }
      set src(value: string) {
        // 底图立即加载完成；预先放入的图层等测试触发加载完成
        if (value === "data:image/png;base64,LAYER") {
          layers.push(() => this.dispatchEvent(new Event("load")))
          return
        }
        queueMicrotask(() => this.dispatchEvent(new Event("load")))
      }
    },
  })
  try {
    await createRoot(async (dispose) => {
      const container = document.createElement("div")
      document.body.append(container)
      const getContext = HTMLCanvasElement.prototype.getContext
      const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
        const context = getContext.call(this, type, options) as CanvasRenderingContext2D
        for (const name of ["setLineDash", "roundRect", "strokeRect", "fillRect"]) if (!(name in context)) Object.assign(context, { [name]: () => {} })
        return context
      } as typeof getContext)
      const requests: DoodleSendRequest[] = []
      const unmount = render(() => createComponent(StudioDoodleEditDialog, {
        image: { id: "base", name: "base.png", mime: "image/png", dataUrl: "data:image/png;base64,BASE" },
        initialImages: [{ src: "data:image/png;base64,LAYER", left: 10, top: 20, width: 30, height: 40 }],
        onClose: () => {},
        onSend: (request) => {
          requests.push(request)
        },
      }), container)
      try {
        const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
        canvas.setPointerCapture = () => {}
        canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
        await Bun.sleep(40)
        const prompt = container.querySelector<HTMLElement>(".studio-doodle-edit-prompt[contenteditable]")!
        const sendButton = container.querySelector<HTMLButtonElement>("button.studio-doodle-edit-prompt-send")!
        prompt.appendChild(document.createTextNode("换成红色"))
        prompt.dispatchEvent(new Event("input", { bubbles: true }))
        // 图层还在加载：回车发送不生效并提示，发送按钮不可点
        prompt.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
        expect([requests.length, sendButton.disabled, container.querySelector(".studio-doodle-edit-notice")?.textContent])
          .toEqual([0, true, "图片加载中，请稍后再发送"])
        // 图层加载完成：可以发送
        layers[0]!()
        await Bun.sleep(20)
        expect(sendButton.disabled).toBe(false)
        sendButton.click()
        expect(requests).toHaveLength(1)
      } finally {
        canvasContext.mockRestore()
        unmount()
        container.remove()
        dispose()
      }
    })
  } finally {
    Object.defineProperty(globalThis, "Image", descriptor)
    track.mockRestore()
  }
})

test("the doodle brush draws a stroke that can be undone and redone", async () => {
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
    }), container)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      // 测试环境不支持指针捕获，也没有真实布局：给画布一个与实际一致的尺寸和位置
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      // 导航栏的按钮依次为：选择、矩形框选、笔触、橡皮擦、文字、矩形、上传、撤销、重做
      const [select, , brush, eraser, , , , undo, redo] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
      // 没有编辑时撤销、重做都不可用（等界面完成初次刷新后再读取）
      await Bun.sleep(20)
      expect([undo!.disabled, redo!.disabled]).toEqual([true, true])
      brush!.click()
      await Bun.sleep(20)
      expect(brush!.classList.contains("active")).toBe(true)
      at("pointerdown", 490, 400)
      at("pointermove", 540, 420)
      at("lostpointercapture", 540, 420)
      await Bun.sleep(20)
      expect([undo!.disabled, redo!.disabled]).toEqual([false, true])
      undo!.click()
      await Bun.sleep(20)
      expect([undo!.disabled, redo!.disabled]).toEqual([true, false])
      redo!.click()
      await Bun.sleep(20)
      expect([undo!.disabled, redo!.disabled]).toEqual([false, true])
      // 切换工具后，之前选中的工具取消选中
      eraser!.click()
      await Bun.sleep(20)
      expect([brush!.classList.contains("active"), eraser!.classList.contains("active")]).toEqual([false, true])
      // 用选择工具点击笔画后，笔画被选中，并且画布上绘制了选中框
      const frames: number[][] = []
      const getContext = canvas.getContext.bind(canvas)
      canvas.getContext = ((type: string) => {
        const context = getContext(type as "2d") as CanvasRenderingContext2D
        context.strokeRect = (...args: number[]) => {
          frames.push(args)
        }
        // 测试环境的画布不支持设置虚线
        context.setLineDash = () => {}
        return context
      }) as typeof canvas.getContext
      select!.click()
      await Bun.sleep(20)
      // 笔画位于容器坐标 (300,300) 到 (350,320)，点击它的中点
      at("pointerdown", 515, 410)
      at("pointerup", 515, 410)
      at("lostpointercapture", 515, 410)
      await Bun.sleep(20)
      expect(select!.classList.contains("active")).toBe(true)
      expect(frames.length).toBeGreaterThan(0)
    } finally {
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("clicking the doodle brush icon opens the brush size panel and new strokes use the chosen size", async () => {
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
    }), container)
    // 测试环境的画布上下文是普通对象：用代理拦截线宽和画笔颜色的赋值，以此获知笔画使用的粗细和颜色；
    // 同时记录画线时经过的坐标，用来确认拖动的过程中笔画已经画到画布上
    const widths: number[] = []
    const colors: string[] = []
    const fills: string[] = []
    const lines: number[][] = []
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      return new Proxy(context, {
        get: (target, property) =>
          property === "lineTo"
            ? (...args: number[]) => {
                lines.push(args)
                Reflect.apply(target.lineTo, target, args)
              }
            : property === "roundRect" && !(property in target)
              ? () => {}
              : Reflect.get(target, property),
        set: (target, property, value) => {
          if (property === "lineWidth") widths.push(value as number)
          if (property === "strokeStyle") colors.push(value as string)
          if (property === "fillStyle") fills.push(value as string)
          return Reflect.set(target, property, value)
        },
      })
    } as typeof getContext)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      // 测试环境不支持指针捕获，也没有真实布局：给画布一个与实际一致的尺寸和位置
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      // 导航栏的按钮依次为：选择、矩形框选、笔触、橡皮擦、文字、矩形、上传、撤销、重做
      const [, , brush, eraser] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
      const menu = () => document.querySelector<HTMLElement>(".studio-doodle-edit-brush-popover")
      // 测试环境下面板收起后元素可能仍留在页面中，所以是否展开一律按笔触按钮的展开状态判断
      const expanded = () => brush!.getAttribute("aria-expanded")
      await Bun.sleep(20)
      // 粗细面板默认不展开
      expect(expanded()).toBe("false")
      // 点击笔触图标：选中画笔，并弹出笔触粗细面板。面板与参考编辑器一致：滑块在 3、6、9、12、15、18 六档之间切换，默认 6px
      brush!.click()
      await Bun.sleep(20)
      expect([brush!.classList.contains("active"), brush!.getAttribute("aria-pressed"), expanded(), menu() === null]).toEqual([true, "true", "true", false])
      // 选中笔触后，指针进入图片容器时显示与粗细等大的圆圈指针（与参考编辑器一致）；容器之外仍是默认箭头。
      // 图片容器在画布内左右各留 90px，画布的左上角在 (100, 100)
      expect(canvas.style.cursor).toBe("default")
      at("pointermove", 490, 400)
      await Bun.sleep(20)
      expect(canvas.style.cursor).toBe(strokeCursor(6))
      at("pointermove", 40, 250)
      await Bun.sleep(20)
      expect(canvas.style.cursor).toBe("default")
      at("pointermove", 490, 400)
      await Bun.sleep(20)
      expect(canvas.style.cursor).toBe(strokeCursor(6))
      const range = menu()!.querySelector<HTMLInputElement>('input[type="range"]')!
      // 面板上显示的数值和悬浮提示的内容
      const shown = () => [menu()!.querySelector(".studio-doodle-edit-brush-value")!.textContent, menu()!.querySelector(".studio-doodle-edit-brush-tooltip")!.textContent]
      expect([range.getAttribute("aria-label"), range.min, range.max, range.step, range.value, ...shown()]).toEqual(["粗细", "0", "11", "1", "1", "6", "笔触粗细 6px"])
      // 数值右侧有一条分割线
      expect(menu()!.querySelector(".studio-doodle-edit-brush-value + .studio-doodle-edit-brush-divider") !== null).toBe(true)
      // 把滑块移到第四档：画笔变为 12px，之后画的笔画使用新的粗细
      range.value = "3"
      range.dispatchEvent(new Event("input", { bubbles: true }))
      await Bun.sleep(20)
      expect([range.value, ...shown()]).toEqual(["3", "12", "笔触粗细 12px"])
      // 调粗画笔后，圆圈指针随之变大
      expect(canvas.style.cursor).toBe(strokeCursor(12))
      // 最粗的一档是 36px
      range.value = "11"
      range.dispatchEvent(new Event("input", { bubbles: true }))
      await Bun.sleep(20)
      expect([range.value, ...shown(), canvas.style.cursor]).toEqual(["11", "36", "笔触粗细 36px", strokeCursor(36)])
      // 圆圈指针的直径跟着粗细变化：36px 时圆圈的半径是 18，18px 时是 9（此前圆圈最大只到 18px）。
      // 指针是一段经过 URL 编码的 SVG，比较之前先解码
      const cursorSvg = (size: number) => decodeURIComponent(strokeCursor(size))
      expect([cursorSvg(36).includes('r="18"'), cursorSvg(18).includes('r="9"'), strokeCursor(36) !== strokeCursor(18)]).toEqual([true, true, true])
      range.value = "3"
      range.dispatchEvent(new Event("input", { bubbles: true }))
      await Bun.sleep(20)
      // 面板已经打开时再次点击笔触图标，面板保持打开
      brush!.click()
      await Bun.sleep(20)
      expect([expanded(), brush!.classList.contains("active")]).toEqual(["true", true])
      // 分割线右侧是 7 个颜色选项，默认选中第一种颜色；选择蓝色后，新画的笔画使用蓝色
      const swatches = () => Array.from(menu()!.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-brush-color"))
      expect(swatches().map((swatch) => [swatch.getAttribute("aria-label"), swatch.getAttribute("aria-checked")])).toEqual([
        ["#ff1919", "true"],
        ["#ffaf19", "false"],
        ["#73ff19", "false"],
        ["#197fff", "false"],
        ["#191919", "false"],
        ["#7f7f7f", "false"],
        ["#ffffff", "false"],
      ])
      swatches()[3]!.click()
      await Bun.sleep(20)
      expect(swatches().map((swatch) => swatch.getAttribute("aria-checked"))).toEqual(["false", "false", "false", "true", "false", "false", "false"])
      widths.length = 0
      colors.length = 0
      at("pointerdown", 490, 400)
      at("pointermove", 540, 420)
      // 还没有松开鼠标时，画布上就已经画出了移动到的位置（容器坐标 = 指针坐标减去画布位置，再减去图片容器距左边的 90px）
      await Bun.sleep(20)
      expect(lines).toContainEqual([350, 320])
      at("lostpointercapture", 540, 420)
      await Bun.sleep(20)
      expect(widths).toContain(12)
      expect(colors).toContain("#197fff")
      // 切换到橡皮擦后，笔触的面板收起；橡皮擦弹出同样样式的粗细面板，指针是按橡皮擦粗细生成的圆圈
      eraser!.click()
      await Bun.sleep(20)
      expect([expanded(), eraser!.classList.contains("active"), canvas.style.cursor]).toEqual(["false", true, strokeCursor(6)])
      // 面板收起后元素可能仍留在页面中，所以按名称取橡皮擦的面板
      const eraserMenu = () => document.querySelector<HTMLElement>('.studio-doodle-edit-brush-popover[aria-label="橡皮擦粗细"]')!
      const eraserRange = eraserMenu().querySelector<HTMLInputElement>('input[type="range"]')!
      expect([eraserRange.value, eraserMenu().querySelector(".studio-doodle-edit-brush-tooltip")!.textContent]).toEqual(["1", "橡皮擦粗细 6px"])
      // 面板已经打开时再次点击橡皮擦图标，面板保持打开
      eraser!.click()
      await Bun.sleep(20)
      expect(eraser!.getAttribute("aria-expanded")).toBe("true")
      // 把橡皮擦调到最粗的一档 36px（滑块共 12 档，从 3px 到 36px）：提示和圆圈指针随之变化，擦除时使用新的粗细
      expect([eraserRange.min, eraserRange.max]).toEqual(["0", "11"])
      eraserRange.value = "11"
      eraserRange.dispatchEvent(new Event("input", { bubbles: true }))
      await Bun.sleep(20)
      expect([eraserMenu().querySelector(".studio-doodle-edit-brush-tooltip")!.textContent, canvas.style.cursor]).toEqual(["橡皮擦粗细 36px", strokeCursor(36)])
      widths.length = 0
      at("pointerdown", 490, 400)
      at("pointermove", 540, 420)
      at("lostpointercapture", 540, 420)
      await Bun.sleep(20)
      expect(widths).toContain(36)
      // 橡皮擦面板里也有同样的颜色选择，并且与笔触面板共用同一个选中的颜色（之前在笔触面板里选了蓝色）
      const eraserSwatches = () => Array.from(eraserMenu().querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-brush-color"))
      expect(eraserSwatches().map((swatch) => swatch.getAttribute("aria-checked"))).toEqual(["false", "false", "false", "true", "false", "false", "false"])
      eraserSwatches()[0]!.click()
      await Bun.sleep(20)
      expect(eraserSwatches().map((swatch) => swatch.getAttribute("aria-checked"))).toEqual(["true", "false", "false", "false", "false", "false", "false"])
      // 之后用笔触新画的笔画使用在橡皮擦面板里选的颜色
      colors.length = 0
      brush!.click()
      await Bun.sleep(20)
      at("pointerdown", 490, 400)
      at("pointermove", 540, 420)
      at("lostpointercapture", 540, 420)
      await Bun.sleep(20)
      expect(colors).toContain("#ff1919")
      // 文字工具使用文本指针，并弹出只有颜色选择的面板（没有粗细滑块）；矩形工具使用十字指针，矩形框选和其他工具使用默认箭头
      const [, rectSelect, , , text, rect] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      const cursorAfter = async (tool: HTMLButtonElement | undefined) => {
        tool!.click()
        await Bun.sleep(20)
        return canvas.style.cursor
      }
      expect(await cursorAfter(text)).toBe("text")
      const textMenu = () => document.querySelector<HTMLElement>('.studio-doodle-edit-brush-popover[aria-label="文字颜色"]')!
      const textSwatches = () => Array.from(textMenu().querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-brush-color"))
      expect([textMenu().querySelector('input[type="range"]'), textSwatches().map((swatch) => swatch.getAttribute("aria-label"))]).toEqual([
        null,
        ["#ff1919", "#ffaf19", "#73ff19", "#197fff", "#191919", "#7f7f7f", "#ffffff"],
      ])
      // 颜色与笔触、橡皮擦共用：之前在橡皮擦面板里选了红色，这里显示的选中项也是红色；改选绿色后，新建文字使用绿色
      expect(textSwatches().map((swatch) => swatch.getAttribute("aria-checked"))).toEqual(["true", "false", "false", "false", "false", "false", "false"])
      textSwatches()[2]!.click()
      await Bun.sleep(20)
      fills.length = 0
      at("pointerdown", 300, 150)
      await Bun.sleep(20)
      const area = document.querySelector<HTMLTextAreaElement>(".studio-doodle-edit-text-input")!
      area.value = "你好"
      area.dispatchEvent(new FocusEvent("blur"))
      await Bun.sleep(20)
      expect(fills).toContain("#73ff19")
      expect(await cursorAfter(rect)).toBe("crosshair")
      // 矩形工具也弹出只有颜色选择的面板，显示的选中项与文字面板里选的一致（绿色）；改选蓝色后，新画的矩形使用蓝色
      const rectMenu = () => document.querySelector<HTMLElement>('.studio-doodle-edit-brush-popover[aria-label="矩形颜色"]')!
      const rectSwatches = () => Array.from(rectMenu().querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-brush-color"))
      expect([rectMenu().querySelector('input[type="range"]'), rectSwatches().map((swatch) => swatch.getAttribute("aria-checked"))]).toEqual([
        null,
        ["false", "false", "true", "false", "false", "false", "false"],
      ])
      rectSwatches()[3]!.click()
      await Bun.sleep(20)
      colors.length = 0
      // 在不压着文字的地方画矩形：按在已有的文字上会改为选中那段文字（与参考编辑器一致），不会画出矩形
      at("pointerdown", 500, 350)
      at("pointermove", 600, 450)
      at("lostpointercapture", 600, 450)
      await Bun.sleep(20)
      expect(colors).toContain("#197fff")
      expect(await cursorAfter(rectSelect)).toBe("default")
    } finally {
      unmount()
      container.remove()
      dispose()
      canvasContext.mockRestore()
    }
  })
})

test("the doodle text tool follows the reference editor: Enter breaks a line, Ctrl+Enter finishes, Escape keeps the dialog and existing text can be selected and edited again with any tool", async () => {
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    let closed = 0
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {
        closed++
      },
    }), container)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      // 测试环境不支持指针捕获，也没有真实布局：给画布一个与实际一致的尺寸和位置
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      // 导航栏的按钮依次为：选择、矩形框选、笔触、橡皮擦、文字、矩形、上传、撤销、重做
      const [select, , , , text] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
      const area = () => document.querySelector<HTMLTextAreaElement>(".studio-doodle-edit-text-input")
      await Bun.sleep(20)
      // 文字工具点击画布：新建一个文字并进入编辑
      text!.click()
      await Bun.sleep(20)
      at("pointerdown", 300, 150)
      expect(area()?.value).toBe("")
      // 输入框为空时显示提示文字
      expect(area()?.placeholder).toBe("输入文字")
      // 输入框不能立刻获得焦点：点击画布时浏览器会把焦点移走，立刻聚焦的话输入框会马上失去焦点、空白的文字会被移除；
      // 等这次点击处理完（下一帧）才聚焦
      expect(document.activeElement === area()).toBe(false)
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
      expect(document.activeElement === area()).toBe(true)
      // 输入内容时输入框保持打开，回车只是换行，不结束编辑
      area()!.value = "第一行\n第二行"
      area()!.dispatchEvent(new Event("input", { bubbles: true }))
      area()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      await Bun.sleep(20)
      expect(area()).not.toBeNull()
      // Ctrl/Cmd + 回车结束编辑，文字保留
      area()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }))
      await Bun.sleep(20)
      expect(area()).toBeNull()
      // 选择工具下双击文字进入编辑，编辑框里是这段文字
      select!.click()
      await Bun.sleep(20)
      canvas.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 320, clientY: 160 }))
      await Bun.sleep(20)
      expect(area()?.value).toBe("第一行\n第二行")
      // 编辑时按 Esc 结束编辑，但不关闭弹框
      area()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
      await Bun.sleep(20)
      expect([area() === null, closed]).toEqual([true, 0])
      // 第一次编辑结束后，用文字工具再点这段文字：不新建文字，而是选中它并切换到选择工具（与参考编辑器一致）
      text!.click()
      await Bun.sleep(20)
      at("pointerdown", 320, 160)
      await Bun.sleep(20)
      expect([area() === null, select!.classList.contains("active"), text!.classList.contains("active")]).toEqual([true, true, false])
      // 用文字工具双击这段文字：重新进入编辑，输入框里是原来的内容
      text!.click()
      await Bun.sleep(20)
      at("pointerdown", 320, 160)
      at("pointerup", 320, 160)
      at("lostpointercapture", 320, 160)
      at("pointerdown", 320, 160)
      at("pointerup", 320, 160)
      at("lostpointercapture", 320, 160)
      canvas.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 320, clientY: 160 }))
      await Bun.sleep(20)
      expect(area()?.value).toBe("第一行\n第二行")
      // 结束编辑后焦点不在弹框内：画布上有内容时按 Esc 先弹出退出提示，再按一次取消提示
      area()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }))
      await Bun.sleep(20)
      expect([area() === null, closed]).toEqual([true, 0])
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
      await Bun.sleep(20)
      expect([document.querySelector(".studio-doodle-edit-confirm") !== null, closed]).toEqual([true, 0])
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
      await Bun.sleep(20)
      expect([document.querySelector(".studio-doodle-edit-confirm") !== null, closed]).toEqual([false, 0])
    } finally {
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("clicking a tool icon while typing text ends the text editing, like the reference editor, and so does clicking send", async () => {
  // happy-dom 不会真正加载图片：用固定尺寸的图片替身，并在设置 src 后触发 load
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Image")!
  Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: class extends descriptor.value {
      get width() {
        return 1080
      }
      get height() {
        return 1920
      }
      get naturalWidth() {
        return 1080
      }
      get naturalHeight() {
        return 1920
      }
      set src(_value: string) {
        queueMicrotask(() => this.dispatchEvent(new Event("load")))
      }
    },
  })
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const requests: DoodleSendRequest[] = []
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
      onSend: (request) => {
        requests.push(request)
      },
    }), container)
    // 测试环境的画布上下文是普通对象：补上它缺少的绘制方法
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      for (const name of ["setLineDash", "roundRect", "strokeRect", "fillRect"]) if (!(name in context)) Object.assign(context, { [name]: () => {} })
      return context
    } as typeof getContext)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      // 导航栏的按钮依次为：选择、矩形框选、笔触、橡皮擦、文字、矩形、上传、撤销、重做
      const [, , brush, , text, , , undo] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
      const area = () => document.querySelector<HTMLTextAreaElement>(".studio-doodle-edit-text-input")
      // 用文字工具在画布上空白的位置（避开已有的文字）新建一个文字并输入内容
      const typeText = async (value: string, x: number, y: number) => {
        text!.click()
        await Bun.sleep(20)
        at("pointerdown", x, y)
        area()!.value = value
        area()!.dispatchEvent(new Event("input", { bubbles: true }))
      }
      await Bun.sleep(40)
      // 参考图（1080×1920）在图片容器中水平范围为 x 153.375~434.625，点击位置都在图片范围内
      await typeText("标题", 400, 200)
      expect(area()).not.toBeNull()
      // 点击笔触工具：文字编辑结束，输入框消失；输入的文字保留下来（记入了撤销记录）
      brush!.click()
      await Bun.sleep(20)
      expect([area(), brush!.classList.contains("active"), undo!.disabled]).toEqual([null, true, false])
      // 正在输入时再次点击文字工具本身：同样结束编辑（与方舟一致）
      await typeText("备注", 500, 300)
      text!.click()
      await Bun.sleep(20)
      expect(area()).toBeNull()
      // 正在输入时点击发送：先结束文字编辑再导出图片，正在输入的文字也会出现在图片里
      await typeText("说明", 360, 460)
      container.querySelector<HTMLElement>(".studio-doodle-edit-prompt[contenteditable]")!.appendChild(document.createTextNode("换成蓝色"))
      container.querySelector<HTMLElement>(".studio-doodle-edit-prompt[contenteditable]")!.dispatchEvent(new Event("input", { bubbles: true }))
      container.querySelector<HTMLButtonElement>("button.studio-doodle-edit-prompt-send")!.click()
      expect([area(), requests.length]).toEqual([null, 1])
    } finally {
      canvasContext.mockRestore()
      Object.defineProperty(globalThis, "Image", descriptor)
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("with a single line of text the prompt sits on the left and the resolution select and send button on the right; once the text wraps they move below, and the layout does not flip back and forth while typing", async () => {
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
    }), container)
    try {
      const prompt = container.querySelector<HTMLElement>(".studio-doodle-edit-prompt[contenteditable]")!
      const row = container.querySelector<HTMLElement>(".studio-doodle-edit-prompt-row")!
      const controls = row.querySelector<HTMLElement>(".studio-doodle-edit-prompt-controls")!
      // 测试环境没有真实布局：行的宽度按 768 算，右侧控件占的宽度按 120 算；内容的高度按测量时输入框的宽度给出
      // （单行排列时输入框的宽度是 768 - 120 - 8 = 640，多行排列时输入框占满整行 768）
      Object.defineProperty(row, "clientWidth", { configurable: true, get: () => 768 })
      Object.defineProperty(controls, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ width: 120, height: 32, top: 0, right: 120, bottom: 32, left: 0, x: 0, y: 0, toJSON: () => ({}) }),
      })
      let heights: Record<string, number> = { "640px": 20, "768px": 20 }
      Object.defineProperty(prompt, "scrollHeight", { configurable: true, get: () => heights[prompt.style.width] ?? 20 })
      const single = () => row.classList.contains("single")
      const type = async () => {
        prompt.dispatchEvent(new Event("input", { bubbles: true }))
        await Bun.sleep(0)
      }
      await Bun.sleep(20)
      // 单行：输入框在左，分辨率和发送按钮在右（占实际需要的宽度 120px）；输入框和占位提示在同一个容器里，
      // 所以占位提示不会超出输入框、排到按钮下面
      expect([
        single(),
        prompt.parentElement?.classList.contains("studio-doodle-edit-prompt-field"),
        row.querySelector(".studio-doodle-edit-prompt-placeholder")?.parentElement === prompt.parentElement,
      ]).toEqual([true, true, true])
      // 文字在单行排列的宽度下要占三行：按多行排列，输入框占满整行、高度是 3 行，控件排到输入框的下方
      heights = { "640px": 96, "768px": 96 }
      await type()
      expect([single(), prompt.style.height]).toEqual([false, "96px"])
      // 文字变少后，在整行宽度下能排成一行，但在单行排列的宽度（较窄）下仍要占两行：
      // 保持多行排列（控件在下方），输入框的高度按整行宽度算是 1 行。继续输入也不会回到单行排列，所以不会来回跳动
      heights = { "640px": 64, "768px": 32 }
      await type()
      expect([single(), prompt.style.height]).toEqual([false, "32px"])
      await type()
      expect([single(), prompt.style.height]).toEqual([false, "32px"])
      // 文字在单行排列的宽度下也放得下了：回到单行排列，输入框的高度是 1 行
      heights = { "640px": 20, "768px": 20 }
      await type()
      expect([single(), prompt.style.height]).toEqual([true, "32px"])
      // 测量时临时设置的宽度已经还原
      expect(prompt.style.width).toBe("")
    } finally {
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("the doodle prompt box reports how it is used: focusing, the first input after focusing, pasting, line breaks, removing a subject and sending by button or by Enter", async () => {
  const track = spyOn(tracker, "interaction").mockImplementation(() => {})
  // 本次关心的埋点：名称，以及它附带的信息（没有时为空）
  const events = (name: string) => track.mock.calls.map(([event]) => event).filter((event) => event.name === name).map((event) => event.extend ?? "")
  await createRoot(async (dispose) => {
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      for (const name of ["setLineDash", "roundRect", "strokeRect", "fillRect"]) if (!(name in context)) Object.assign(context, { [name]: () => {} })
      return context
    } as typeof getContext)
    // 粘贴时输入框用 execCommand 插入文字：测试环境没有这个方法，这里只让它不报错
    const execCommand = document.execCommand
    document.execCommand = () => true
    const mount = () => {
      const container = document.createElement("div")
      document.body.append(container)
      const requests: DoodleSendRequest[] = []
      const unmount = render(() => createComponent(StudioDoodleEditDialog, {
        image: { id: "portrait", name: "portrait.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
        onClose: () => {},
        onSend: (request) => {
          requests.push(request)
        },
      }), container)
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      return { container, requests, unmount, canvas, prompt: container.querySelector<HTMLElement>(".studio-doodle-edit-prompt[contenteditable]")! }
    }
    try {
      const first = mount()
      const at = (type: string, x: number, y: number) => first.canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
      const enter = (text: string) => {
        first.prompt.appendChild(document.createTextNode(text))
        first.prompt.dispatchEvent(new Event("input", { bubbles: true }))
      }
      // 输入框获得焦点后输入了两次：「输入内容」只在第一次输入时上报
      first.prompt.dispatchEvent(new FocusEvent("focus"))
      enter("换成")
      enter("蓝色")
      expect(events("doodle-edit-prompt-focus")).toEqual([""])
      expect(events("doodle-edit-prompt-input")).toEqual([""])
      // 粘贴文字：附带粘贴的字数
      const paste = new Event("paste", { bubbles: true, cancelable: true })
      Object.defineProperty(paste, "clipboardData", { value: { getData: () => "粘贴的内容" } })
      first.prompt.dispatchEvent(paste)
      expect(events("doodle-edit-prompt-paste")).toEqual(['{"length":5}'])
      // Shift + 回车换行
      first.prompt.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }))
      expect(events("doodle-edit-prompt-line-break")).toEqual([""])
      // 在画布上点选出一个主体物（它的标记进入输入框），再点标记上的删除按钮：删除方式是 chip，删除后剩 0 个
      first.container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item")[1]!.click()
      await Bun.sleep(20)
      const pick = async () => {
        at("pointerdown", 490, 300)
        at("lostpointercapture", 490, 300)
        await Bun.sleep(20)
      }
      const chips = () => Array.from(first.container.querySelectorAll<HTMLElement>(".studio-doodle-edit-region"))
      await pick()
      expect(chips()).toHaveLength(1)
      chips()[0]!.querySelector<HTMLButtonElement>("button.studio-doodle-edit-region-remove")!.click()
      expect(events("doodle-edit-region-remove")).toEqual(['{"source":"chip","regions":0}'])
      // 再点选出一个主体物，在输入框里用退格删掉它的标记：删除方式是 backspace
      await pick()
      chips()[0]!.remove()
      first.prompt.dispatchEvent(new Event("input", { bubbles: true }))
      expect(events("doodle-edit-region-remove")).toEqual(['{"source":"chip","regions":0}', '{"source":"backspace","regions":0}'])
      // 按回车发送：发送方式是 enter
      first.prompt.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
      expect([first.requests.length, events("doodle-edit-send")]).toEqual([1, ['{"trigger":"enter","regions":0}']])
      first.unmount()
      first.container.remove()
      // 点击发送按钮：发送方式是 button
      const second = mount()
      second.prompt.appendChild(document.createTextNode("换成红色"))
      second.prompt.dispatchEvent(new Event("input", { bubbles: true }))
      second.container.querySelector<HTMLButtonElement>("button.studio-doodle-edit-prompt-send")!.click()
      expect([second.requests.length, events("doodle-edit-send")]).toEqual([1, ['{"trigger":"enter","regions":0}', '{"trigger":"button","regions":0}']])
      second.unmount()
      second.container.remove()
    } finally {
      document.execCommand = execCommand
      canvasContext.mockRestore()
      track.mockRestore()
      dispose()
    }
  })
})

test("pressing Enter in the doodle prompt sends like the send button instead of adding a line break", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Image")!
  Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: class extends descriptor.value {
      get width() {
        return 1080
      }
      get height() {
        return 1920
      }
      get naturalWidth() {
        return 1080
      }
      get naturalHeight() {
        return 1920
      }
      set src(_value: string) {
        queueMicrotask(() => this.dispatchEvent(new Event("load")))
      }
    },
  })
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const requests: DoodleSendRequest[] = []
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
      onSend: (request) => {
        requests.push(request)
      },
    }), container)
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      for (const name of ["setLineDash", "roundRect", "strokeRect", "fillRect"]) if (!(name in context)) Object.assign(context, { [name]: () => {} })
      return context
    } as typeof getContext)
    try {
      const prompt = container.querySelector<HTMLElement>(".studio-doodle-edit-prompt[contenteditable]")!
      const press = (init: KeyboardEventInit) => {
        const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init })
        prompt.dispatchEvent(event)
        return event.defaultPrevented
      }
      await Bun.sleep(40)
      prompt.appendChild(document.createTextNode("换成蓝色"))
      prompt.dispatchEvent(new Event("input", { bubbles: true }))
      // 输入法输入过程中（正在确认输入的内容）按回车：不发送
      expect([press({ isComposing: true }), requests.length]).toEqual([false, 0])
      // Safari：确认候选词的那一下回车之前，输入过程已经结束（isComposing 为 false），按键的 keyCode 是 229。同样不发送
      prompt.dispatchEvent(new Event("compositionstart", { bubbles: true }))
      prompt.dispatchEvent(new Event("compositionend", { bubbles: true }))
      expect([press({ keyCode: 229 }), requests.length]).toEqual([false, 0])
      // 刚结束输入时紧接着按的回车也按输入过程中处理，不发送；稍等片刻后恢复
      expect([press({}), requests.length]).toEqual([false, 0])
      await Bun.sleep(40)
      // Shift + 回车：换行，不发送
      expect([press({ shiftKey: true }), requests.length]).toEqual([false, 0])
      // 回车：与点击发送按钮相同
      expect([press({}), requests.length]).toEqual([true, 1])
      expect(requests[0]?.prompt).toBe("换成蓝色")
    } finally {
      canvasContext.mockRestore()
      Object.defineProperty(globalThis, "Image", descriptor)
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("the conversation bubble shows the subjects of a doodle edit as the same chips as the doodle prompt: thumbnail, selection icon and number", async () => {
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const images = { 主体1: "data:image/png;base64,AAAA", 主体2: "data:image/png;base64,BBBB", 人物: "data:image/png;base64,CCCC" }
    const doodleBubble = document.createElement("div")
    const plainBubble = document.createElement("div")
    container.append(doodleBubble, plainBubble)
    const unmountDoodle = render(() => createComponent(StudioUserBubbleText, { text: "@主体1@主体2换成蓝色", mentionImages: images, doodleEdit: true }), doodleBubble)
    const unmountPlain = render(() => createComponent(StudioUserBubbleText, { text: "@主体1@主体2换成蓝色", mentionImages: images }), plainBubble)
    try {
      const chips = (host: HTMLElement) => Array.from(host.querySelectorAll<HTMLElement>("span.studio-composer-at-chip, span.studio-user-bubble-mention"))
      const shape = (chip: HTMLElement) => ({
        image: chip.querySelector("img:not(.studio-doodle-edit-region-icon)")?.getAttribute("src"),
        icon: chip.querySelector("img.studio-doodle-edit-region-icon") !== null,
        text: chip.querySelector(".studio-composer-at-chip-name, .studio-user-bubble-mention-name")?.textContent,
        doodleChip: chip.classList.contains("studio-doodle-edit-region"),
      })
      // 涂鸦编辑发送的消息：两个相邻的主体物都显示为标记（缩略图 + 框选图标 + 序号），与涂鸦编辑弹框输入框里的相同
      expect(chips(doodleBubble).map(shape)).toEqual([
        { image: images.主体1, icon: true, text: "1", doodleChip: true },
        { image: images.主体2, icon: true, text: "2", doodleChip: true },
      ])
      expect(doodleBubble.textContent).toBe("12换成蓝色")
      // 其他情况保持原有的显示：缩略图 + 名称
      expect(chips(plainBubble).map(shape)).toEqual([
        { image: images.主体1, icon: false, text: "主体1", doodleChip: false },
        { image: images.主体2, icon: false, text: "主体2", doodleChip: false },
      ])
      expect(plainBubble.textContent).toBe("主体1主体2换成蓝色")
    } finally {
      unmountDoodle()
      unmountPlain()
      container.remove()
      dispose()
    }
  })
})

test("doodle undo and redo follow the reference editor: Ctrl+Z and Ctrl+Shift+Z work anywhere, and elements that survive stay selected", async () => {
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
    }), container)
    // 测试环境的画布上下文是普通对象：记录选中框的绘制，并补上它缺少的方法（虚线、圆角矩形）
    const frames: number[][] = []
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      return new Proxy(context, {
        get: (target, property) =>
          property === "strokeRect"
            ? (...args: number[]) => {
                frames.push(args)
              }
            : property === "setLineDash" || (property === "roundRect" && !(property in target))
              ? () => {}
              : Reflect.get(target, property),
      })
    } as typeof getContext)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      // 测试环境不支持指针捕获，也没有真实布局：给画布一个与实际一致的尺寸和位置
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      // 导航栏的按钮依次为：选择、矩形框选、笔触、橡皮擦、文字、矩形、上传、撤销、重做
      const [select, , brush, , , rect, , undo, redo] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
      const press = (init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }))
      await Bun.sleep(20)

      // 先画一笔，再画一个矩形
      brush!.click()
      await Bun.sleep(20)
      at("pointerdown", 400, 300)
      at("pointermove", 460, 320)
      at("lostpointercapture", 460, 320)
      await Bun.sleep(20)
      rect!.click()
      await Bun.sleep(20)
      at("pointerdown", 500, 300)
      at("pointermove", 600, 400)
      at("lostpointercapture", 600, 400)
      await Bun.sleep(20)
      expect([undo!.disabled, redo!.disabled]).toEqual([false, true])

      // 用选择工具点选笔画：笔画被选中，画布上绘制了选中框
      select!.click()
      await Bun.sleep(20)
      at("pointerdown", 430, 310)
      at("pointerup", 430, 310)
      at("lostpointercapture", 430, 310)
      await Bun.sleep(20)
      expect(frames.length).toBeGreaterThan(0)

      // Ctrl+Z 撤销矩形的创建：笔画还在，保持选中
      frames.length = 0
      press({ key: "z", ctrlKey: true })
      await Bun.sleep(20)
      expect([frames.length > 0, redo!.disabled]).toEqual([true, false])
      // 再撤销一步：笔画也被撤销，选中的元素不存在了，选中框消失
      frames.length = 0
      press({ key: "z", ctrlKey: true })
      await Bun.sleep(20)
      expect([frames.length, undo!.disabled]).toEqual([0, true])
      // Ctrl+Shift+Z 重做：笔画回来了，但没有选中框（撤销时选中的元素已经不存在）
      press({ key: "z", ctrlKey: true, shiftKey: true })
      await Bun.sleep(20)
      expect([frames.length, undo!.disabled]).toEqual([0, false])
      // 再重做一步，矩形也回来了
      press({ key: "z", ctrlKey: true, shiftKey: true })
      await Bun.sleep(20)
      expect([frames.length, redo!.disabled]).toEqual([0, true])
    } finally {
      canvasContext.mockRestore()
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("undoing a doodle text edit restores the previous text and the text keeps its layer", async () => {
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
    }), container)
    // 测试环境的画布上下文是普通对象：补上它缺少的方法（虚线、圆角矩形）
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      return new Proxy(context, {
        get: (target, property) => (property === "setLineDash" || (property === "roundRect" && !(property in target)) ? () => {} : Reflect.get(target, property)),
      })
    } as typeof getContext)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      // 测试环境不支持指针捕获，也没有真实布局：给画布一个与实际一致的尺寸和位置
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      // 导航栏的按钮依次为：选择、矩形框选、笔触、橡皮擦、文字、矩形、上传、撤销、重做
      const [select, , , , text, , , undo] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
      const area = () => document.querySelector<HTMLTextAreaElement>(".studio-doodle-edit-text-input")
      // 在画布上写一个文字并结束编辑
      const write = async (value: string, x: number, y: number) => {
        at("pointerdown", x, y)
        await Bun.sleep(20)
        area()!.value = value
        area()!.dispatchEvent(new Event("input", { bubbles: true }))
        area()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }))
        await Bun.sleep(20)
      }
      // 选择工具下双击两个文字重叠的位置
      const dbl = () => canvas.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 308, clientY: 315 }))
      await Bun.sleep(20)

      // 文字工具新建两个文字：先写的在左边，后写的在右边（按在已有的文字上会改为选中它，所以不能直接叠着写）
      text!.click()
      await Bun.sleep(20)
      await write("下面", 300, 300)
      await write("上面", 490, 300)
      // 选择工具下把后写的文字拖到前一个上面：它在上面
      select!.click()
      await Bun.sleep(20)
      at("pointerdown", 495, 310)
      at("pointermove", 307, 310)
      at("lostpointercapture", 307, 310)
      await Bun.sleep(20)
      // 双击重叠处：进入编辑的是上面的文字
      dbl()
      await Bun.sleep(20)
      expect(area()?.value).toBe("上面")
      // 改写后结束编辑：文字仍在原来的层级，双击重叠处进入编辑的仍是它
      area()!.value = "改过"
      area()!.dispatchEvent(new Event("input", { bubbles: true }))
      area()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }))
      await Bun.sleep(20)
      dbl()
      await Bun.sleep(20)
      expect(area()?.value).toBe("改过")
      // 结束编辑后撤销：回到编辑前的内容，而不是把文字删掉
      area()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }))
      await Bun.sleep(20)
      undo!.click()
      await Bun.sleep(20)
      dbl()
      await Bun.sleep(20)
      expect(area()?.value).toBe("上面")
    } finally {
      canvasContext.mockRestore()
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("closing the doodle dialog asks for confirmation when there is unsaved content, like the reference editor", async () => {
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    let closed = 0
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {
        closed++
      },
    }), container)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      // 测试环境不支持指针捕获，也没有真实布局：给画布一个与实际一致的尺寸和位置
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      // 导航栏的按钮依次为：选择、矩形框选、笔触、橡皮擦、文字、矩形、上传、撤销、重做
      const [, , brush, , , , , undo] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      const close = container.querySelector<HTMLButtonElement>(".studio-doodle-edit-close")!
      const overlay = container.querySelector<HTMLElement>(".studio-doodle-edit-overlay")!
      // 断言里只比较布尔值和文字：把 DOM 元素传给 expect 时，断言失败会让测试进程卡死
      const confirm = () => document.querySelector<HTMLElement>(".studio-doodle-edit-confirm")
      const confirmOpen = () => confirm() !== null
      // 调节面板是否展开：看笔触图标上的 aria-expanded（面板渲染在页面最外层，测试环境里收起后节点不会立刻移除）
      const brushButton = container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item")[2]!
      const panelOpen = () => brushButton.getAttribute("aria-expanded") === "true"
      const escape = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
      await Bun.sleep(20)

      // 没有涂鸦内容时，关闭按钮、遮罩和 Esc 都直接关闭
      close.click()
      await Bun.sleep(20)
      expect([confirmOpen(), closed]).toEqual([false, 1])
      overlay.click()
      await Bun.sleep(20)
      expect([confirmOpen(), closed]).toEqual([false, 2])
      escape()
      await Bun.sleep(20)
      expect([confirmOpen(), closed]).toEqual([false, 3])

      // 画一笔之后关闭：先弹出退出提示，之前打开的笔触面板收起
      brush!.click()
      await Bun.sleep(20)
      expect(panelOpen()).toBe(true)
      at("pointerdown", 400, 300)
      at("pointermove", 460, 320)
      at("lostpointercapture", 460, 320)
      await Bun.sleep(20)
      close.click()
      await Bun.sleep(20)
      // 图标里的字母 i 是装饰性的文字，所以分别核对标题、内容和按钮
      expect([
        confirm()?.querySelector(".studio-doodle-edit-confirm-title")?.textContent,
        confirm()?.querySelector(".studio-doodle-edit-confirm-content")?.textContent,
        Array.from(confirm()!.querySelectorAll("button.studio-doodle-edit-confirm-button")).map((button) => button.textContent).join(""),
        panelOpen(),
        closed,
      ]).toEqual(["确定退出吗？", "关闭后，本次涂鸦编辑内容将不会保存。", "取消确定", false, 3])
      // 取消：弹框保持打开
      confirm()!.querySelector<HTMLButtonElement>(".studio-doodle-edit-confirm-button-cancel")!.click()
      await Bun.sleep(20)
      expect([confirmOpen(), closed]).toEqual([false, 3])
      // 点击确认框外面的灰色区域：与「取消」相同，只收起确认提示，弹框保持打开
      close.click()
      await Bun.sleep(20)
      expect(confirmOpen()).toBe(true)
      document.querySelector<HTMLElement>(".studio-doodle-edit-confirm-overlay")!.click()
      await Bun.sleep(20)
      expect([confirmOpen(), closed]).toEqual([false, 3])
      // 点遮罩和按 Esc 同样先提示；提示打开时按 Esc 只取消提示
      overlay.click()
      await Bun.sleep(20)
      expect(confirmOpen()).toBe(true)
      escape()
      await Bun.sleep(20)
      expect([confirmOpen(), closed]).toEqual([false, 3])
      // 确定：关闭弹框
      close.click()
      await Bun.sleep(20)
      confirm()!.querySelector<HTMLButtonElement>(".studio-doodle-edit-confirm-button-ok")!.click()
      await Bun.sleep(20)
      expect(closed).toBe(4)

      // 撤销掉所有内容后再关闭：不再提示
      undo!.click()
      await Bun.sleep(20)
      close.click()
      await Bun.sleep(20)
      expect([confirmOpen(), closed]).toEqual([false, 5])
    } finally {
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("pressing on the doodle canvas closes the open tool panel, a click outside the container deselects, and Escape during a drag keeps the dialog", async () => {
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    let closed = 0
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {
        closed++
      },
    }), container)
    // 测试环境的画布上下文是普通对象：记录选中框的绘制，并补上它缺少的方法
    const frames: number[][] = []
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      return new Proxy(context, {
        get: (target, property) =>
          property === "strokeRect"
            ? (...args: number[]) => {
                frames.push(args)
              }
            : property === "setLineDash" || (property === "roundRect" && !(property in target))
              ? () => {}
              : Reflect.get(target, property),
      })
    } as typeof getContext)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      // 测试环境不支持指针捕获，也没有真实布局：给画布一个与实际一致的尺寸和位置
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      // 导航栏的按钮依次为：选择、矩形框选、笔触、橡皮擦、文字、矩形、上传、撤销、重做
      const [select, , brush, , , , , undo] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
      await Bun.sleep(20)

      // 打开笔触面板后在画布上按下：面板收起（与参考编辑器一致）
      brush!.click()
      await Bun.sleep(20)
      expect(brush!.getAttribute("aria-expanded")).toBe("true")
      at("pointerdown", 400, 300)
      at("pointermove", 460, 320)
      await Bun.sleep(20)
      expect(brush!.getAttribute("aria-expanded")).toBe("false")
      // 拖动过程中按 Esc：不关闭弹框，拖动继续
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
      await Bun.sleep(20)
      expect(closed).toBe(0)
      at("lostpointercapture", 460, 320)
      await Bun.sleep(20)
      expect(undo!.disabled).toBe(false)

      // 选择工具选中笔画后，点在容器外的灰色区域：取消选中（与参考编辑器一致）
      select!.click()
      await Bun.sleep(20)
      at("pointerdown", 430, 310)
      at("pointerup", 430, 310)
      at("lostpointercapture", 430, 310)
      await Bun.sleep(20)
      expect(frames.length).toBeGreaterThan(0)
      frames.length = 0
      at("pointerdown", 150, 300)
      at("pointerup", 150, 300)
      at("lostpointercapture", 150, 300)
      await Bun.sleep(20)
      expect(frames.length).toBe(0)
    } finally {
      canvasContext.mockRestore()
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("the doodle rect tool follows the reference editor: drag to create, at least 12px in both directions, clamped to the container and left unselected", async () => {
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
    }), container)
    // 测试环境的画布上下文是普通对象：记录矩形的绘制（位置、宽高、圆角），并补上它缺少的方法。
    // 底图是离屏画布（不在页面里）：只有画在它上面的矩形才是已经生成的，正在拖动的草稿画在主画布上
    const rects: number[][] = []
    const frames: number[][] = []
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      const committed = !this.isConnected
      return new Proxy(context, {
        get: (target, property) =>
          property === "roundRect"
            ? (...args: number[]) => {
                if (committed) rects.push(args)
              }
            : property === "strokeRect"
              ? (...args: number[]) => {
                  frames.push(args)
                }
              : property === "setLineDash"
                ? () => {}
                : Reflect.get(target, property),
      })
    } as typeof getContext)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      // 测试环境不支持指针捕获，也没有真实布局：给画布一个与实际一致的尺寸和位置
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      // 导航栏的按钮依次为：选择、矩形框选、笔触、橡皮擦、文字、矩形、上传、撤销、重做
      const [, , , , , rect, , undo] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
      // 从 (x1,y1) 拖到 (x2,y2) 画一个矩形
      const draw = async (x1: number, y1: number, x2: number, y2: number) => {
        at("pointerdown", x1, y1)
        at("pointermove", x2, y2)
        at("lostpointercapture", x2, y2)
        await Bun.sleep(20)
      }
      await Bun.sleep(20)
      rect!.click()
      await Bun.sleep(20)

      // 宽高都不小于 12px 才生成：拖出一个 100×80 的矩形（容器坐标从 (210,200) 到 (310,280)），圆角 2px，画完后不选中
      rects.length = 0
      frames.length = 0
      await draw(400, 300, 500, 380)
      expect([rects.at(-1), frames.length, undo!.disabled]).toEqual([[210, 200, 100, 80, 2], 0, false])

      // 宽或高小于 12px 不生成
      rects.length = 0
      await draw(300, 300, 308, 340)
      await draw(300, 300, 340, 308)
      expect([rects.length, undo!.disabled]).toEqual([0, false])

      // 拖出容器时，矩形贴着容器边缘（容器坐标从 (410,200) 拖到右下角之外，停在 (588,500)）
      rects.length = 0
      await draw(600, 300, 800, 600)
      expect(rects.at(-1)).toEqual([410, 200, 178, 300, 2])
    } finally {
      canvasContext.mockRestore()
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("a doodle text stays selected after it is committed, like the reference editor", async () => {
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
    }), container)
    // 测试环境的画布上下文是普通对象：记录选中框的绘制，并补上它缺少的方法
    const frames: number[][] = []
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      return new Proxy(context, {
        get: (target, property) =>
          property === "strokeRect"
            ? (...args: number[]) => {
                frames.push(args)
              }
            : property === "setLineDash" || (property === "roundRect" && !(property in target))
              ? () => {}
              : Reflect.get(target, property),
      })
    } as typeof getContext)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      // 测试环境不支持指针捕获，也没有真实布局：给画布一个与实际一致的尺寸和位置
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      // 导航栏的按钮依次为：选择、矩形框选、笔触、橡皮擦、文字、矩形、上传、撤销、重做
      const [select, , , , text] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
      const area = () => document.querySelector<HTMLTextAreaElement>(".studio-doodle-edit-text-input")
      const clickAt = async (x: number, y: number) => {
        at("pointerdown", x, y)
        at("pointerup", x, y)
        at("lostpointercapture", x, y)
        await Bun.sleep(20)
      }
      await Bun.sleep(20)

      // 文字工具新建文字、输入内容、结束编辑：文字工具下不画选中框；切到选择工具时选中状态保留，选中框出现
      text!.click()
      await Bun.sleep(20)
      at("pointerdown", 300, 150)
      await Bun.sleep(20)
      area()!.value = "你好"
      area()!.dispatchEvent(new Event("input", { bubbles: true }))
      area()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }))
      await Bun.sleep(20)
      expect(frames.length).toBe(0)
      frames.length = 0
      select!.click()
      await Bun.sleep(20)
      expect(frames.length).toBeGreaterThan(0)

      // 选择工具下再点一下这段文字：选中；点空白处：取消选中
      frames.length = 0
      await clickAt(310, 155)
      expect(frames.length).toBeGreaterThan(0)
      frames.length = 0
      await clickAt(500, 400)
      expect(frames.length).toBe(0)

      // 没有输入内容就被移除的文字不再选中：切到选择工具后也没有选中框
      text!.click()
      await Bun.sleep(20)
      at("pointerdown", 300, 300)
      await Bun.sleep(20)
      expect(area() !== null).toBe(true)
      area()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }))
      await Bun.sleep(20)
      frames.length = 0
      select!.click()
      await Bun.sleep(20)
      expect(frames.length).toBe(0)
    } finally {
      canvasContext.mockRestore()
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("the doodle text editor: Escape stops editing and removes an empty text, and a selected text shows six handles and can be resized", async () => {
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
    }), container)
    // 测试环境的画布上下文是普通对象：记录手柄（填充矩形）、选中框和文字的字号，并补上它缺少的方法
    const fills: number[][] = []
    const frames: number[][] = []
    const fonts: string[] = []
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      return new Proxy(context, {
        get: (target, property) =>
          property === "fillRect"
            ? (...args: number[]) => {
                fills.push(args)
              }
            : property === "strokeRect"
              ? (...args: number[]) => {
                  frames.push(args)
                }
              : property === "setLineDash" || (property === "roundRect" && !(property in target))
                ? () => {}
                : Reflect.get(target, property),
        set: (target, property, value) => {
          if (property === "font") fonts.push(value as string)
          return Reflect.set(target, property, value)
        },
      })
    } as typeof getContext)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      // 测试环境不支持指针捕获，也没有真实布局：给画布一个与实际一致的尺寸和位置
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      // 导航栏的按钮依次为：选择、矩形框选、笔触、橡皮擦、文字、矩形、上传、撤销、重做
      const [select, , , , text] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
      const area = () => document.querySelector<HTMLTextAreaElement>(".studio-doodle-edit-text-input")
      await Bun.sleep(20)

      // 文字工具新建文字，不输入内容直接按 Esc：编辑结束，空白的文本框被移除（与失去焦点时相同，不留下看不见的空文本框）
      text!.click()
      await Bun.sleep(20)
      at("pointerdown", 300, 150)
      await Bun.sleep(20)
      // 编辑时不画边框和手柄（与参考编辑器一致）
      expect([area() !== null, fills.length, frames.length]).toEqual([true, 0, 0])
      fills.length = 0
      frames.length = 0
      area()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
      await Bun.sleep(20)
      expect([area() === null, fills.length, frames.length]).toEqual([true, 0, 0])
      // 切到选择工具：没有留下任何内容，所以不画选中框
      select!.click()
      await Bun.sleep(20)
      expect([fills.length, frames.length]).toEqual([0, 0])

      // 新建文字并输入内容后按 Esc：编辑结束，文字保留并仍然选中（与参考编辑器一致）
      fills.length = 0
      frames.length = 0
      text!.click()
      await Bun.sleep(20)
      at("pointerdown", 300, 150)
      await Bun.sleep(20)
      // 输入 13 个字：测试环境按每个字 8px 估算宽度，文本框的宽度正好是新建时的 104px，下面用到的手柄位置不变
      area()!.value = "涂鸦文字涂鸦文字涂鸦文字一"
      area()!.dispatchEvent(new Event("input", { bubbles: true }))
      area()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
      await Bun.sleep(20)
      // 编辑结束；文字工具下不画选中框
      expect([area() === null, fills.length, frames.length]).toEqual([true, 0, 0])
      // 切到选择工具时选中状态保留，选中框和手柄随即出现：文字有 4 个角和左右两条边的中点，共 6 个手柄
      fills.length = 0
      frames.length = 0
      select!.click()
      await Bun.sleep(20)
      expect([fills.length, frames.length > 0]).toEqual([6, true])
      // 再点一下这段文字：仍然选中，还是 6 个手柄
      fills.length = 0
      at("pointerdown", 310, 155)
      at("pointerup", 310, 155)
      at("lostpointercapture", 310, 155)
      await Bun.sleep(20)
      expect([fills.length, frames.length > 0]).toEqual([6, true])

      // 拖动右下角：文字等比放大，字号跟着变大
      fonts.length = 0
      at("pointerdown", 404, 180)
      at("pointermove", 504, 280)
      at("lostpointercapture", 504, 280)
      await Bun.sleep(20)
      expect(fonts.some((font) => Number.parseFloat(font) > 24)).toBe(true)
    } finally {
      canvasContext.mockRestore()
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("the doodle rect-select tool picks subjects: marquee and click add numbered thumbnails to the prompt box, up to six, each with a delete icon, and send hands them over", async () => {
  // happy-dom 不会真正加载图片：用固定尺寸的图片替身，并在设置 src 后触发 load
  // （主体物缩略图来自导出画布，依赖参考图的真实尺寸）。图片尺寸与 588×500 的图片容器同比例，
  // 参考图完整占据图片容器，下面的操作坐标都落在图片范围内
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Image")!
  Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: class extends descriptor.value {
      get width() {
        return 1176
      }
      get height() {
        return 1000
      }
      // 图片加载后的真实尺寸：导出画布和主体物的位置按它计算
      get naturalWidth() {
        return 1176
      }
      get naturalHeight() {
        return 1000
      }
      set src(_value: string) {
        queueMicrotask(() => this.dispatchEvent(new Event("load")))
      }
    },
  })
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const requests: DoodleSendRequest[] = []
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
      onSend: (request) => {
        requests.push(request)
      },
    }), container)
    // 测试环境的画布上下文是普通对象：记录画在画布上的序号、线宽和四角的小方块，并补上它缺少的方法
    const numbers: string[] = []
    const widths: number[] = []
    const squares: number[][] = []
    // 最近一次绘制时，标签里图标的位置（x、y）和序号的位置（x、y），以及右上角删除图标的位置
    const icons: number[][] = []
    const numbersAt: number[][] = []
    const deleteIcons: number[][] = []
    // 导出画布上画框选框的描边：位置、尺寸、颜色和线宽
    const strokes: { args: number[]; color: string; width: number }[] = []
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      return new Proxy(context, {
        get: (target, property) =>
          property === "fillText"
            ? (...args: unknown[]) => {
                numbers.push(String(args[0]))
                numbersAt.push([args[1] as number, args[2] as number])
              }
            : property === "fillRect"
              ? (...args: number[]) => {
                  squares.push(args)
                }
            : property === "strokeRect"
              ? (...args: number[]) => {
                  strokes.push({ args, color: String(Reflect.get(target, "strokeStyle")), width: Number(Reflect.get(target, "lineWidth")) })
                }
            : property === "drawImage"
              ? (...args: unknown[]) => {
                  // 画标签里的图标：drawImage(图片, x, y, 14, 14)
                  if (args[3] === 14) icons.push([args[1] as number, args[2] as number])
                  // 画右上角的删除图标：drawImage(图片, x, y, 12, 12)
                  if (args[3] === 12) deleteIcons.push([args[1] as number, args[2] as number])
                }
              : (property === "setLineDash" && !(property in target)) || (property === "roundRect" && !(property in target))
                ? () => {}
                : Reflect.get(target, property),
        set: (target, property, value) => {
          if (property === "lineWidth") widths.push(value as number)
          return Reflect.set(target, property, value)
        },
      })
    } as typeof getContext)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      // 测试环境不支持指针捕获，也没有真实布局：给画布一个与实际一致的尺寸和位置
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      // 导航栏的按钮依次为：选择、矩形框选、笔触、橡皮擦、文字、矩形、上传、撤销、重做
      const [, rectSelect, , , , , , undo, redo] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
      const chips = () => Array.from(container.querySelectorAll<HTMLElement>(".studio-doodle-edit-region"))
      // 标记显示的是序号；名称（主体1、主体2…）用于发送时在内容里引用它
      const labels = () => chips().map((chip) => chip.querySelector(".studio-composer-at-chip-name")?.textContent)
      const names = () => chips().map((chip) => chip.getAttribute("aria-label"))
      const notice = () => container.querySelector(".studio-doodle-edit-notice")?.textContent ?? ""
      // 框选数量达到上限时的浮动提示（与上传图片的提示同一样式）
      const toast = () => container.querySelector(".floating-notice-message")?.textContent ?? ""
      // 最近一次绘制时，各个主体物框选范围四角小方块的中心位置
      const corners = () => squares.slice(-4).map((args) => [args[0] + 3, args[1] + 3])
      // 按住从 (x1,y1) 拖到 (x2,y2) 再松开
      const drag = async (x1: number, y1: number, x2: number, y2: number) => {
        at("pointerdown", x1, y1)
        at("pointermove", x2, y2)
        at("lostpointercapture", x2, y2)
        await Bun.sleep(20)
      }
      const click = async (x: number, y: number) => {
        at("pointerdown", x, y)
        at("lostpointercapture", x, y)
        await Bun.sleep(20)
      }
      await Bun.sleep(20)

      rectSelect!.click()
      await Bun.sleep(20)
      // 没有框选时输入框里没有主体物
      expect(chips()).toHaveLength(0)
      // 框选：按住从 (300,200) 拖到 (420,300)，松开后这块内容作为第 1 个主体物出现在输入框里
      at("pointerdown", 300, 200)
      at("pointermove", 420, 300)
      at("lostpointercapture", 420, 300)
      await Bun.sleep(20)
      expect(labels()).toEqual(["1"])
      // 标签（框选工具的图标 + 序号）默认就显示在框选范围的上方（框在图片容器里的范围是 x 110~230、y 100~200）：
      // 标签与框左边对齐，底部距框的顶边 4px（标签高 24，所以标签顶部在 y 72）；
      // 标签里左边是框选工具的图标（距离标签左边 8px、上边 5px），右边是序号。删除图标要等鼠标悬浮时才出现
      expect([numbers.at(-1), icons.at(-1), numbersAt.at(-1), deleteIcons.length]).toEqual(["1", [118, 77], [139.5, 84.5], 0])
      // 鼠标悬浮在框内（不在标签上）：框的线条不变（不加粗），也不出现删除图标
      widths.length = 0
      at("pointermove", 400, 230)
      await Bun.sleep(20)
      expect([widths.includes(2), deleteIcons.length, canvas.style.cursor]).toEqual([false, 0, "move"])
      // 鼠标悬浮在标签上（图标加序号的蓝色区块，范围是 x 110~152、y 72~96）：标签的右上角出现删除图标（压在标签的右上角上）
      at("pointermove", 320, 184)
      await Bun.sleep(20)
      expect([deleteIcons.at(-1), canvas.style.cursor]).toEqual([[144, 68], "default"])
      // 框选记入撤销记录：可以撤销，还不能重做
      expect([undo!.disabled, redo!.disabled]).toEqual([false, true])
      // 输入框里的标记从左到右依次是：缩略图、框选工具的图标（aid_area.png）、序号、删除图标
      expect(Array.from(chips()[0]!.children).map((child) => [child.tagName, child.className])).toEqual([
        ["IMG", ""],
        ["IMG", "studio-doodle-edit-region-icon"],
        ["SPAN", "studio-composer-at-chip-name"],
        ["BUTTON", "studio-doodle-edit-region-remove"],
      ])
      expect((chips()[0]!.children[1] as HTMLImageElement).src).toContain("aid_area.png")
      // 画布上这个框的四个角上各有一个 6×6 的小方块（框在图片容器里的范围是 x 110~230、y 100~200）
      expect(corners()).toEqual([
        [110, 100],
        [230, 100],
        [110, 200],
        [230, 200],
      ])
      // 按住右下角的小方块拖到 (520,360)：左上角不动，框变成 x 110~330、y 100~260
      await drag(420, 300, 520, 360)
      expect(corners()).toEqual([
        [110, 100],
        [330, 100],
        [110, 260],
        [330, 260],
      ])
      // 按住框内拖动 (30,30)：整个框移动到 x 140~360、y 130~290
      await drag(400, 230, 430, 260)
      expect(corners()).toEqual([
        [140, 130],
        [360, 130],
        [140, 290],
        [360, 290],
      ])
      // 撤销两次：先回到移动前，再回到拖动小方块之前的大小（最初那次框选还在撤销记录里，仍可撤销）
      undo!.click()
      await Bun.sleep(20)
      expect(corners()).toEqual([
        [110, 100],
        [330, 100],
        [110, 260],
        [330, 260],
      ])
      undo!.click()
      await Bun.sleep(20)
      expect([corners(), undo!.disabled]).toEqual([
        [
          [110, 100],
          [230, 100],
          [110, 200],
          [230, 200],
        ],
        false,
      ])
      // 重做：回到拖动小方块之后的大小
      redo!.click()
      await Bun.sleep(20)
      expect(corners()).toEqual([
        [110, 100],
        [330, 100],
        [110, 260],
        [330, 260],
      ])
      // 在已有的框内只点一下（没有拖动）不会新增主体物
      await click(400, 230)
      expect(labels()).toEqual(["1"])
      // 再撤销一步，回到最初框选时的大小
      undo!.click()
      await Bun.sleep(20)
      expect(corners()).toEqual([
        [110, 100],
        [230, 100],
        [110, 200],
        [230, 200],
      ])
      // 点选：只点一下，以点击的位置为中心选中一块，作为第 2 个主体物
      await click(500, 250)
      expect(labels()).toEqual(["1", "2"])
      // 最多 6 个：达到上限后再框选不再加入，并给出提示
      for (const [x, y] of [
        [300, 350],
        [400, 350],
        [500, 350],
        [600, 420],
      ])
        await click(x, y)
      expect(labels()).toEqual(["1", "2", "3", "4", "5", "6"])
      // 达到上限后再框选不再加入，并在弹框上面给出浮动提示（与上传图片的提示同一样式）
      await click(600, 560)
      expect([labels().length, toast(), notice()]).toEqual([6, "框选数量已到上限，请删除后继续框选", ""])
      expect(container.querySelector(".studio-doodle-edit-overlay .studio-doodle-edit-toast .floating-notice") !== null).toBe(true)
      // 窗口高度较小、弹框上方放不下提示时（测试环境没有真实布局，各元素的位置都按 0 计算，相当于放不下）：
      // 提示改到弹框内部，显示在画布容器的顶部居中（与容器顶边的距离是 12px）
      const toastElement = () => container.querySelector<HTMLElement>(".studio-doodle-edit-toast")
      expect([toastElement()?.classList.contains("studio-doodle-edit-toast-inside"), toastElement()?.style.top]).toEqual([true, "12px"])
      // 窗口高度足够时保持原来的位置：弹框的正上方（与弹框顶边的距离是 40px）
      const rect = (top: number) => () => ({ top, bottom: top + 700, left: 0, right: 800, width: 800, height: 700, x: 0, y: top }) as DOMRect
      container.querySelector<HTMLElement>(".studio-doodle-edit-overlay")!.getBoundingClientRect = rect(48)
      container.querySelector<HTMLElement>(".studio-doodle-edit-shell")!.getBoundingClientRect = rect(400)
      container.querySelector<HTMLElement>(".studio-doodle-edit-dialog")!.getBoundingClientRect = rect(416)
      await click(600, 560)
      expect([toastElement()?.classList.contains("studio-doodle-edit-toast-inside"), toastElement()?.style.top]).toEqual([false, ""])
      // 每个主体物上都有删除图标
      expect(chips().every((chip) => chip.querySelector("button.studio-doodle-edit-region-remove") !== null)).toBe(true)
      // 鼠标悬浮在输入框里第 2 个主体物的标记上：画布上对应的框没有变化（不加粗，不重画）
      widths.length = 0
      chips()[1]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }))
      chips()[1]!.dispatchEvent(new MouseEvent("mouseenter"))
      await Bun.sleep(20)
      expect(widths).toEqual([])
      // 删除第 2 个：其余的序号按顺序自动更新
      chips()[1]!.querySelector<HTMLButtonElement>("button.studio-doodle-edit-region-remove")!.click()
      await Bun.sleep(20)
      expect(labels()).toEqual(["1", "2", "3", "4", "5"])
      // 删除同样记入撤销记录：撤销后主体物 2 回来（它的标记排在内容末尾），序号恢复为 1~6；重做后再次删除
      undo!.click()
      await Bun.sleep(20)
      expect([labels(), redo!.disabled]).toEqual([["1", "3", "4", "5", "6", "2"], false])
      redo!.click()
      await Bun.sleep(20)
      expect([labels(), redo!.disabled]).toEqual([["1", "2", "3", "4", "5"], true])

      // 没有输入要修改的内容时不能发送
      const prompt = container.querySelector<HTMLElement>(".studio-doodle-edit-prompt[contenteditable]")!
      const send = container.querySelector<HTMLButtonElement>("button.studio-doodle-edit-prompt-send")!
      send.click()
      await Bun.sleep(20)
      expect([requests.length, notice()]).toEqual([0, "请输入需要修改的内容"])
      // 输入后发送：整张图片、要修改的内容、分辨率和 5 个主体物（序号 1~5）一起交给页面。
      // 输入的文字排在标记后面；内容里的主体物写成 @主体N
      prompt.appendChild(document.createTextNode("把主体换成红色"))
      prompt.dispatchEvent(new Event("input", { bubbles: true }))
      strokes.length = 0
      send.click()
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({ prompt: "@主体1@主体2@主体3@主体4@主体5把主体换成红色", resolution: "1K" })
      // 发给后端的参考图（以及会话里的输入图）在导出画布上把 5 个框选的主体物画成蓝色框线，位置与传给后端的框选范围一致
      expect(strokes).toHaveLength(5)
      expect(strokes.every((stroke) => stroke.color === "#0a59f7" && stroke.width === 4)).toBe(true)
      for (const [index, stroke] of strokes.entries()) {
        const region = requests[0]!.regions[index]!
        expect(Math.abs(stroke.args[0]! - (region.x * 1176 + 2))).toBeLessThan(0.01)
        expect(Math.abs(stroke.args[1]! - (region.y * 1000 + 2))).toBeLessThan(0.01)
        expect(Math.abs(stroke.args[2]! - (region.width * 1176 - 4))).toBeLessThan(0.01)
        expect(Math.abs(stroke.args[3]! - (region.height * 1000 - 4))).toBeLessThan(0.01)
      }
      // 发给模型的提示词里，主体物用坐标指定（图1<bbox>左 上 右 下</bbox>），不再是 @主体N
      expect([requests[0]!.editPrompt.includes("@主体"), (requests[0]!.editPrompt.match(/<bbox>\d+ \d+ \d+ \d+<\/bbox>/g) ?? []).length]).toEqual([false, 5])
      expect(requests[0]!.regions.map((region) => [region.index, region.name])).toEqual([
        [1, "主体1"],
        [2, "主体2"],
        [3, "主体3"],
        [4, "主体4"],
        [5, "主体5"],
      ])
      expect(names()).toEqual(["主体1", "主体2", "主体3", "主体4", "主体5"])
      // 在输入框里用退格删掉了第 1 个主体物的标记（内容里只剩 4 个）：这个主体物一并删除，其余的序号更新
      chips()[0]!.remove()
      prompt.dispatchEvent(new Event("input", { bubbles: true }))
      await Bun.sleep(20)
      expect([labels(), chips()[0]?.getAttribute("aria-label")]).toEqual([["1", "2", "3", "4"], "主体1"])
      // 焦点在输入框里时按 Ctrl+Z 同样撤销编辑器里的记录：主体物 1 回来（它的标记排在内容末尾）；
      // Ctrl+Shift+Z 重做，再次删除
      prompt.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }))
      await Bun.sleep(20)
      expect([names(), labels()]).toEqual([
        ["主体2", "主体3", "主体4", "主体5", "主体1"],
        ["2", "3", "4", "5", "1"],
      ])
      prompt.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
      await Bun.sleep(20)
      expect([names(), labels()]).toEqual([
        ["主体1", "主体2", "主体3", "主体4"],
        ["1", "2", "3", "4"],
      ])
      // 框靠近图片容器的顶边时（点选 y=20 的位置，30×30 的框从 y=5 开始），上面放不下标签：
      // 鼠标悬浮在框里时，标签画在框内的左上角（框的范围是 x 395~425、y 5~35）
      await click(600, 120)
      at("pointermove", 600, 125)
      await Bun.sleep(20)
      expect([labels().length, numbers.at(-1), icons.at(-1), numbersAt.at(-1)]).toEqual([5, "5", [403, 10], [424.5, 17.5]])
      // 鼠标悬浮在另一个框内（第 3 个主体物，框的范围是 x 295~325、y 235~265）：框的线条不变，不出现删除图标；
      // 悬浮在它的标签上（标签在框的上方，范围是 x 295~337、y 207~231）时，标签的右上角出现删除图标
      // （压在标签的右上角上，范围是 x 329~341、y 203~215）
      deleteIcons.length = 0
      widths.length = 0
      at("pointermove", 500, 350)
      await Bun.sleep(20)
      expect([widths.includes(2), deleteIcons.length, canvas.style.cursor]).toEqual([false, 0, "move"])
      at("pointermove", 500, 319)
      await Bun.sleep(20)
      expect([deleteIcons.at(-1), canvas.style.cursor]).toEqual([[329, 203], "default"])
      // 停在删除图标上：鼠标样式是小手；点击它删除这个主体物（记入撤销记录）
      at("pointermove", 525, 309)
      await Bun.sleep(20)
      expect(canvas.style.cursor).toBe("pointer")
      at("pointerdown", 525, 309)
      await Bun.sleep(20)
      expect([labels().length, undo!.disabled]).toEqual([4, false])
      // 指针移出画布：不再悬浮
      canvas.dispatchEvent(new Event("pointerleave"))
      await Bun.sleep(20)
      expect(canvas.style.cursor).toBe("default")
      // 触屏上没有鼠标悬浮：直接按在删除图标上（按下之前指针没有在画布上移动过）同样删除这个主体物。
      // 靠近顶边的那个主体物（框的范围是 x 395~425、y 5~35）的标签画在框内的左上角，删除图标在 x 429~441、y 1~13
      // （图片容器的坐标）；换成屏幕坐标要加上画布在页面上的位置（左边 100）和容器在画布内的偏移（左边 90、顶部 0）
      at("pointerdown", 625, 107)
      await Bun.sleep(20)
      expect(labels().length).toBe(3)
    } finally {
      canvasContext.mockRestore()
      Object.defineProperty(globalThis, "Image", descriptor)
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("deleting all selected subjects in the doodle prompt leaves no extra line when another subject is picked", async () => {
  const restoreImage = mockImage(1176, 1000)
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const requests: DoodleSendRequest[] = []
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
      onSend: (request) => {
        requests.push(request)
      },
    }), container)
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      for (const name of ["setLineDash", "roundRect", "strokeRect", "fillRect"]) if (!(name in context)) Object.assign(context, { [name]: () => {} })
      return context
    } as typeof getContext)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      const prompt = container.querySelector<HTMLElement>(".studio-doodle-edit-prompt[contenteditable]")!
      const chips = () => Array.from(container.querySelectorAll<HTMLElement>(".studio-doodle-edit-region"))
      const click = async (x: number, y: number) => {
        canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
        canvas.dispatchEvent(new PointerEvent("lostpointercapture", { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
        await Bun.sleep(20)
      }
      await Bun.sleep(20)
      container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item")[1]!.click()
      await Bun.sleep(20)
      await click(300, 200)
      expect(chips()).toHaveLength(1)
      // 全选输入框里的标记并用删除键删掉：浏览器会在空的 contenteditable 里留下占位的 <br>
      prompt.replaceChildren(document.createElement("br"))
      prompt.dispatchEvent(new Event("input", { bubbles: true }))
      await Bun.sleep(20)
      expect([chips().length, prompt.querySelector("br")]).toEqual([0, null])
      // 再框选一个主体物：标记从第一行开始，前面不能有占位换行，发送的内容里也没有换行
      await click(400, 300)
      expect(chips()).toHaveLength(1)
      expect([prompt.firstElementChild?.classList.contains("studio-doodle-edit-region"), prompt.querySelector("br")]).toEqual([true, null])
      prompt.appendChild(document.createTextNode("换成蓝色"))
      prompt.dispatchEvent(new Event("input", { bubbles: true }))
      container.querySelector<HTMLButtonElement>("button.studio-doodle-edit-prompt-send")!.click()
      expect([requests.length, requests[0]?.prompt]).toEqual([1, "@主体1换成蓝色"])
    } finally {
      canvasContext.mockRestore()
      restoreImage()
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("deleting a subject with Backspace in the doodle prompt leaves no placeholder line break before the remaining or next subject", async () => {
  const restoreImage = mockImage(1176, 1000)
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const requests: DoodleSendRequest[] = []
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
      onSend: (request) => {
        requests.push(request)
      },
    }), container)
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      for (const name of ["setLineDash", "roundRect", "strokeRect", "fillRect"]) if (!(name in context)) Object.assign(context, { [name]: () => {} })
      return context
    } as typeof getContext)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      const prompt = container.querySelector<HTMLElement>(".studio-doodle-edit-prompt[contenteditable]")!
      const chips = () => Array.from(container.querySelectorAll<HTMLElement>(".studio-doodle-edit-region"))
      const names = () => chips().map((chip) => chip.getAttribute("aria-label"))
      const click = async (x: number, y: number) => {
        canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
        canvas.dispatchEvent(new PointerEvent("lostpointercapture", { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
        await Bun.sleep(20)
      }
      const input = () => {
        prompt.dispatchEvent(new Event("input", { bubbles: true }))
      }
      await Bun.sleep(20)
      container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item")[1]!.click()
      await Bun.sleep(20)
      await click(300, 200)
      await click(400, 300)
      expect(names()).toEqual(["主体1", "主体2"])
      // 在输入框里选中第 1 个标记连同它后面的零宽字符按退格：浏览器会在剩下的标记前留下占位的 <br>
      prompt.replaceChildren(document.createElement("br"), chips()[1]!, document.createTextNode("\u200B"))
      input()
      await Bun.sleep(20)
      expect([chips().length, prompt.querySelector("br"), prompt.firstElementChild?.getAttribute("aria-label")]).toEqual([1, null, "主体1"])
      // 再框选一个主体物：新标记跟在前一个后面（同一行），中间不能多出换行
      await click(500, 400)
      expect([names(), prompt.querySelector("br")]).toEqual([["主体1", "主体2"], null])
      // 光标停在末尾按退格：浏览器删掉末尾的零宽字符后留下一个占位的 <br>
      prompt.replaceChildren(chips()[0]!, document.createTextNode("\u200B"), chips()[1]!, document.createElement("br"))
      input()
      await Bun.sleep(20)
      expect([chips().length, prompt.querySelector("br")]).toEqual([2, null])
      await click(600, 300)
      expect([names(), prompt.querySelector("br")]).toEqual([["主体1", "主体2", "主体3"], null])
      // 用户自己按 Shift + 回车换行（行尾两个连续的 <br>）：换行保留；再框选主体物时只在换行后的下一行追加标记
      prompt.replaceChildren(document.createTextNode("ab"), document.createElement("br"), document.createElement("br"))
      input()
      await Bun.sleep(20)
      expect(prompt.querySelectorAll("br")).toHaveLength(2)
      await click(500, 400)
      expect([prompt.querySelectorAll("br").length, chips().length, chips()[0]?.previousSibling?.nodeName]).toEqual([1, 1, "BR"])
      prompt.appendChild(document.createTextNode("换成蓝色"))
      input()
      container.querySelector<HTMLButtonElement>("button.studio-doodle-edit-prompt-send")!.click()
      expect([requests.length, requests[0]?.prompt]).toEqual([1, "ab\n@主体1换成蓝色"])
    } finally {
      canvasContext.mockRestore()
      restoreImage()
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("doodle subject recognition: switching to the rect-select tool starts recognition, picking inside a recognized layer selects that layer, and picking elsewhere falls back to a fixed-size pick", async () => {
  // happy-dom 不会真正加载图片：用固定尺寸的图片替身，并在设置 src 后触发 load
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Image")!
  Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: class extends descriptor.value {
      get width() {
        return 1080
      }
      get height() {
        return 1920
      }
      // 图片加载后的真实尺寸：导出画布和主体物的位置按它计算
      get naturalWidth() {
        return 1080
      }
      get naturalHeight() {
        return 1920
      }
      set src(_value: string) {
        queueMicrotask(() => this.dispatchEvent(new Event("load")))
      }
    },
  })
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    // 主体识别由页面提供：这里手动结束它，模拟接口返回
    let finish!: (layers: DoodleLayer[]) => void
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
      onRecognize: () => new Promise<DoodleLayer[]>((resolve) => {
        finish = resolve
      }),
    }), container)
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      for (const name of ["setLineDash", "roundRect", "strokeRect", "fillRect"]) if (!(name in context)) Object.assign(context, { [name]: () => {} })
      return context
    } as typeof getContext)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
      const notice = () => container.querySelector(".studio-doodle-edit-notice")?.textContent ?? ""
      const chips = () => Array.from(container.querySelectorAll<HTMLElement>(".studio-doodle-edit-region"))
      await Bun.sleep(20)
      // 还没有切到矩形框选工具：不识别
      expect(notice()).toBe("")
      container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item")[1]!.click()
      await Bun.sleep(20)
      expect(notice()).toBe("主体识别中…")
      // 识别出的主体：归一化坐标 [500, 400, 1000, 800]，是图片右侧的一半、竖直方向 40%~80% 的位置。
      // 参考图是 1080×1920 的竖图，在图片容器（588×500）里显示为 281.25×500、水平居中（容器的 x 153.375~434.625），
      // 所以这个主体在容器里是 x 294~434.625、y 200~400
      finish([{ image: "https://example.test/toast.png", name: "左侧弹尤克里里吐司角色", bbox: [500, 400, 1000, 800] }])
      await Bun.sleep(20)
      expect(notice()).toBe("")
      // 点在这个主体上（图片容器的 (400, 300)）：框选的就是它，标记的缩略图是它的图片，悬浮时显示它的名称
      at("pointerdown", 590, 400)
      at("lostpointercapture", 590, 400)
      await Bun.sleep(20)
      expect([chips().length, chips()[0]?.title, chips()[0]?.querySelector("img")?.getAttribute("src")]).toEqual([1, "左侧弹尤克里里吐司角色", "https://example.test/toast.png"])
      // 点在图片范围内、但不属于任何已识别主体的位置（图片容器的 (220, 100)）：没有按住主体物的范围，所以以点击的位置
      // 为中心选中一块固定大小（没有名称）
      at("pointerdown", 410, 200)
      at("lostpointercapture", 410, 200)
      await Bun.sleep(20)
      expect(chips().map((chip) => chip.title)).toEqual(["左侧弹尤克里里吐司角色", ""])
      // 点在图片之外（图片容器的 (500, 300)，图片水平范围是 x 153.375~434.625）：不响应，不会框选
      at("pointerdown", 690, 400)
      at("lostpointercapture", 690, 400)
      await Bun.sleep(20)
      expect(chips()).toHaveLength(2)
    } finally {
      canvasContext.mockRestore()
      Object.defineProperty(globalThis, "Image", descriptor)
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("a failed subject recognition shows no notice and picking falls back to a fixed-size pick", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Image")!
  Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: class extends descriptor.value {
      get width() {
        return 1080
      }
      get height() {
        return 1920
      }
      // 图片加载后的真实尺寸：导出画布和主体物的位置按它计算
      get naturalWidth() {
        return 1080
      }
      get naturalHeight() {
        return 1920
      }
      set src(_value: string) {
        queueMicrotask(() => this.dispatchEvent(new Event("load")))
      }
    },
  })
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    let fail!: (error: Error) => void
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
      onRecognize: () => new Promise<DoodleLayer[]>((_resolve, reject) => {
        fail = reject
      }),
    }), container)
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      for (const name of ["setLineDash", "roundRect", "strokeRect", "fillRect"]) if (!(name in context)) Object.assign(context, { [name]: () => {} })
      return context
    } as typeof getContext)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
      const notice = () => container.querySelector(".studio-doodle-edit-notice")?.textContent ?? ""
      container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item")[1]!.click()
      await Bun.sleep(20)
      expect(notice()).toBe("主体识别中…")
      // 识别失败：不提示，之后点选按固定大小（30×30）框选
      fail(new Error("network"))
      await Bun.sleep(20)
      expect(notice()).toBe("")
      // 点在图片范围内（画布逻辑坐标 (250, 250)）：以点击的位置为中心框选一块（没有名称）
      at("pointerdown", 440, 350)
      at("lostpointercapture", 440, 350)
      await Bun.sleep(20)
      expect([container.querySelectorAll(".studio-doodle-edit-region").length, container.querySelector<HTMLElement>(".studio-doodle-edit-region")?.title]).toEqual([1, ""])
    } finally {
      canvasContext.mockRestore()
      Object.defineProperty(globalThis, "Image", descriptor)
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("the image settings popover left of the resolution selector shows the same content as the conversation and its choices are sent with the doodle edit", async () => {
  // happy-dom 不会真正加载图片：用固定尺寸（1080×1920）的图片替身，并在设置 src 后触发 load
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Image")!
  Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: class extends descriptor.value {
      get width() {
        return 1080
      }
      get height() {
        return 1920
      }
      get naturalWidth() {
        return 1080
      }
      get naturalHeight() {
        return 1920
      }
      set src(_value: string) {
        queueMicrotask(() => this.dispatchEvent(new Event("load")))
      }
    },
  })
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const requests: DoodleSendRequest[] = []
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
      onSend: (request) => {
        requests.push(request)
      },
    }), container)
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      for (const name of ["setLineDash", "roundRect", "strokeRect", "fillRect"]) if (!(name in context)) Object.assign(context, { [name]: () => {} })
      return context
    } as typeof getContext)
    try {
      const prompt = container.querySelector<HTMLElement>(".studio-doodle-edit-prompt[contenteditable]")!
      const send = container.querySelector<HTMLButtonElement>("button.studio-doodle-edit-prompt-send")!
      const popover = () => container.querySelector(".studio-doodle-edit-image-settings-popover")
      const trigger = container.querySelector<HTMLButtonElement>(".studio-doodle-edit-image-settings button")!
      const activeRatio = () => popover()?.querySelector(".studio-image-settings-ratio[aria-pressed='true']")?.textContent?.trim()
      // 按钮上显示的文字（与会话区相同）：比例（选了自定义尺寸时显示宽×高）和数量
      const triggerText = () => Array.from(trigger.querySelectorAll(".studio-composer-icon-tool-text")).map((text) => text.textContent)
      // 原图的尺寸符合模型的自定义尺寸范围时，默认选中「自定义」并填入原图的尺寸；否则选中与原图的宽高比最接近的预设比例
      const customSizeValid = isStudioCustomSizeValid("seedream-5-pro", 1080, 1920)
      await Bun.sleep(40)
      expect(popover()).toBeNull()
      expect([trigger.querySelector(".studio-composer-icon-tool-ratio-icon") !== null, triggerText()]).toEqual([
        !customSizeValid,
        customSizeValid ? ["1080×1920", "1"] : ["9:16", "1"],
      ])
      trigger.click()
      await Bun.sleep(20)
      // 弹框里的内容与会话区的图片设置相同：选择比例（7 个预设比例加自定义）、图片数量（1~4 张）、尺寸
      expect([
        popover()!.querySelector(".studio-image-settings-title")?.textContent,
        Array.from(popover()!.querySelectorAll(".studio-image-settings-label")).map((label) => label.firstChild?.textContent?.trim()),
        popover()!.querySelectorAll(".studio-image-settings-ratio").length,
        Array.from(popover()!.querySelectorAll(".studio-image-settings-count")).map((button) => button.textContent?.trim()),
        popover()!.querySelectorAll(".studio-image-settings-size-field").length,
      ]).toEqual(["图片设置", ["选择比例", "图片数量", "尺寸"], 8, ["1张", "2张", "3张", "4张"], 2])
      // 默认值
      const sizeInputs = () => Array.from(popover()!.querySelectorAll<HTMLInputElement>(".studio-image-settings-size-field")).map((input) => input.value)
      expect([activeRatio(), customSizeValid ? sizeInputs() : undefined, popover()!.querySelector(".studio-image-settings-count[aria-pressed='true']")?.textContent?.trim()]).toEqual([
        customSizeValid ? "自定义" : "9:16",
        customSizeValid ? ["1080", "1920"] : undefined,
        "1张",
      ])
      // 选择 1:1 和 2 张
      Array.from(popover()!.querySelectorAll<HTMLButtonElement>(".studio-image-settings-ratio")).find((button) => button.textContent?.trim() === "1:1")!.click()
      Array.from(popover()!.querySelectorAll<HTMLButtonElement>(".studio-image-settings-count"))[1]!.click()
      expect([activeRatio(), popover()!.querySelector(".studio-image-settings-count[aria-pressed='true']")?.textContent?.trim()]).toEqual(["1:1", "2张"])
      // 点击弹框外部（画布）：收起
      container.querySelector("canvas")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1 }))
      await Bun.sleep(20)
      expect(popover()).toBeNull()
      // 收起后按钮上显示的是刚选的比例和数量
      expect([trigger.querySelector(".studio-composer-icon-tool-ratio-icon") !== null, triggerText()]).toEqual([true, ["1:1", "2"]])
      // 发送：图片设置随请求交给页面
      prompt.appendChild(document.createTextNode("换成蓝色"))
      prompt.dispatchEvent(new Event("input", { bubbles: true }))
      send.click()
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({ count: 2, aspectRatio: "1:1", isCustom: false, resolution: "1K", width: 1024, height: 1024 })
    } finally {
      canvasContext.mockRestore()
      Object.defineProperty(globalThis, "Image", descriptor)
      unmount()
      container.remove()
      dispose()
    }
  })
})

// happy-dom 不会真正加载图片：用固定尺寸（默认 1080×1920）的图片替身，并在设置 src 后触发 load。返回恢复原状的方法
function mockImage(imageWidth = 1080, imageHeight = 1920) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Image")!
  Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: class extends descriptor.value {
      source = ""
      get width() {
        return imageWidth
      }
      get height() {
        return imageHeight
      }
      get naturalWidth() {
        return imageWidth
      }
      get naturalHeight() {
        return imageHeight
      }
      get src() {
        return this.source
      }
      set src(value: string) {
        this.source = value
        queueMicrotask(() => this.dispatchEvent(new Event("load")))
      }
    },
  })
  return () => Object.defineProperty(globalThis, "Image", descriptor)
}

test("the doodle resolution selector and the image settings width and height stay in sync", async () => {
  const restoreImage = mockImage(1080, 1920)
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const requests: DoodleSendRequest[] = []
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "data:image/png;base64,AAAA" },
      onClose: () => {},
      onSend: (request) => {
        requests.push(request)
      },
    }), container)
    try {
      await Bun.sleep(40)
      const prompt = container.querySelector<HTMLElement>(".studio-doodle-edit-prompt[contenteditable]")!
      const send = container.querySelector<HTMLButtonElement>("button.studio-doodle-edit-prompt-send")!
      const trigger = container.querySelector<HTMLButtonElement>(".studio-doodle-edit-image-settings button")!
      const popover = () => container.querySelector(".studio-doodle-edit-image-settings-popover")
      const openSettings = async () => {
        if (popover()) return
        trigger.click()
        await Bun.sleep(20)
      }
      const resolutionValue = () => container.querySelector(".studio-doodle-edit-resolution-value")?.textContent
      const activeRatio = () => popover()?.querySelector(".studio-image-settings-ratio[aria-pressed='true']")?.textContent?.trim()
      const sizeInputs = () => Array.from(popover()!.querySelectorAll<HTMLInputElement>(".studio-image-settings-size-field")).map((input) => input.value)
      const selectResolution = async (label: string) => {
        container.querySelector<HTMLButtonElement>(".studio-doodle-edit-resolution-trigger")!.click()
        await Bun.sleep(20)
        Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-resolution-option"))
          .find((option) => option.textContent === label)!
          .click()
        await Bun.sleep(20)
        await openSettings()
      }
      const selectRatio = async (label: string) => {
        await openSettings()
        Array.from(popover()!.querySelectorAll<HTMLButtonElement>(".studio-image-settings-ratio"))
          .find((button) => button.textContent?.trim() === label)!
          .click()
        await Bun.sleep(20)
      }
      const typeSize = async (index: number, value: string) => {
        const input = popover()!.querySelectorAll<HTMLInputElement>(".studio-image-settings-size-field")[index]!
        input.value = value
        input.dispatchEvent(new Event("input", { bubbles: true }))
        await Bun.sleep(20)
      }
      // 原图 1080×1920 不符合分辨率映射表里的尺寸，默认是自定义尺寸
      await openSettings()
      expect([resolutionValue(), activeRatio(), sizeInputs()]).toEqual(["1K", "自定义", ["1080", "1920"]])
      // 选择 1.5K：按原图宽高比最接近的 9:16 同步宽高为 1152×2048，并切回预设比例
      await selectResolution("1.5K")
      expect([resolutionValue(), activeRatio(), sizeInputs()]).toEqual(["1.5K", "9:16", ["1152", "2048"]])
      // 切换比例：宽高按当前分辨率 1.5K 与所选比例 16:9 同步为 2048×1152
      await selectRatio("16:9")
      expect([activeRatio(), sizeInputs()]).toEqual(["16:9", ["2048", "1152"]])
      // 修改宽高：先变成自定义，再输入 1776×2368 时匹配到 2K 3:4，反向同步分辨率和比例
      await typeSize(0, "1776")
      expect([resolutionValue(), activeRatio(), sizeInputs()]).toEqual(["1.5K", "自定义", ["1776", ""]])
      await typeSize(1, "2368")
      expect([resolutionValue(), activeRatio(), sizeInputs()]).toEqual(["2K", "3:4", ["1776", "2368"]])
      // 点击自定义并输入不匹配映射表的 1280×720：保持自定义，分辨率不变
      await selectRatio("自定义")
      await typeSize(0, "1280")
      await typeSize(1, "720")
      expect([resolutionValue(), activeRatio(), sizeInputs()]).toEqual(["2K", "自定义", ["1280", "720"]])
      // 自定义状态下选择 1K：按宽高比最接近的 16:9 同步为 1424×800
      await selectResolution("1K")
      expect([resolutionValue(), activeRatio(), sizeInputs()]).toEqual(["1K", "16:9", ["1424", "800"]])
      // 发送：预设尺寸和分辨率随请求交给页面
      prompt.appendChild(document.createTextNode("换成蓝色"))
      prompt.dispatchEvent(new Event("input", { bubbles: true }))
      send.click()
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({ resolution: "1K", aspectRatio: "16:9", isCustom: false, width: 1424, height: 800 })
      expect(requests[0]!.state).toMatchObject({ resolution: "1K", aspectRatio: "16:9", isCustom: false, width: 1424, height: 800 })
    } finally {
      restoreImage()
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("re-editing reopens the doodle dialog with the state from before sending: canvas content, subjects, prompt, resolution and image settings", async () => {
  const restoreImage = mockImage()
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const requests: DoodleSendRequest[] = []
    const image = "data:image/png;base64,AAAA"
    const rect = { id: "r1", type: "rect" as const, x: 10, y: 10, width: 100, height: 80, color: "#ff0000" }
    // 画布上上传的一张图片
    const upload = "data:image/png;base64,BBBB"
    const state = {
      version: 2,
      image,
      elements: [rect, { id: "i1", type: "image" as const, x: 0, y: 0, width: 40, height: 30, src: upload }],
      regions: [
        { x: 100, y: 100, width: 120, height: 100, name: "左侧人物" },
        { x: 300, y: 150, width: 60, height: 60 },
      ],
      // 内容里的换行在恢复后仍然显示为换行
      prompt: "@主体1把\n@主体2换成蓝色",
      resolution: "2K",
      aspectRatio: "1:1",
      count: 2 as const,
      isCustom: false,
      width: 2048,
      height: 2048,
      x: 20,
      y: -30,
      zoom: 150,
    }
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: image },
      restore: state,
      onClose: () => {},
      onSend: (request) => {
        requests.push(request)
      },
    }), container)
    // 画到画布上的图片（记录图片的地址）
    const drawn: string[] = []
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      for (const name of ["setLineDash", "roundRect", "strokeRect", "fillRect"]) if (!(name in context)) Object.assign(context, { [name]: () => {} })
      Object.assign(context, {
        drawImage: (item: CanvasImageSource) => {
          if (item instanceof HTMLImageElement) drawn.push(item.src)
        },
      })
      return context
    } as typeof getContext)
    try {
      await Bun.sleep(60)
      const prompt = container.querySelector<HTMLElement>(".studio-doodle-edit-prompt[contenteditable]")!
      // 画布上上传的图片恢复后重新加载，并画到画布上
      expect(drawn).toContain(upload)
      // 输入框里的内容恢复成发送前的样子：主体物的标记排在原来的文字位置上
      expect(
        Array.from(prompt.childNodes)
          .map((node) =>
            node instanceof HTMLElement ? (node.tagName === "BR" ? "换行" : `标记(${node.getAttribute("aria-label")})`) : (node.textContent ?? "").replace(/\u200B/g, ""),
          )
          .filter((part) => part !== ""),
      ).toEqual(["标记(主体1)", "把", "换行", "标记(主体2)", "换成蓝色"])
      // 两个主体物各有一个标记（缩略图从原图上重新截取；测试环境不能真正绘制，所以这里不检查图片）
      expect(prompt.querySelectorAll(".studio-doodle-edit-region")).toHaveLength(2)
      // 分辨率和图片设置也恢复
      expect([
        container.querySelector(".studio-doodle-edit-resolution-value")?.textContent,
        Array.from(container.querySelectorAll(".studio-doodle-edit-image-settings .studio-composer-icon-tool-text")).map((text) => text.textContent),
      ]).toEqual(["2K", ["1:1", "2"]])
      // 图片在画布上的缩放也恢复。偏移作用在画布的绘制上，测试环境不能真正绘制，
      // 所以偏移通过「不做修改直接发送时保存的内容」来检查（见下面 state 的比较）
      expect(container.querySelector<HTMLInputElement>(".studio-doodle-edit-zoom-input")?.value).toBe("150")
      // 恢复的内容就是起始状态：撤销记录为空；关闭时因为有内容会先提示
      const [, , , , , , , undo] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      expect(undo!.disabled).toBe(true)
      // 不做任何修改直接发送：请求里保存的状态与恢复时的内容一致
      container.querySelector<HTMLButtonElement>("button.studio-doodle-edit-prompt-send")!.click()
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({ prompt: state.prompt, resolution: "2K", count: 2, aspectRatio: "1:1", isCustom: false, width: 2048, height: 2048 })
      expect(requests[0]!.state).toEqual(state)
      expect(requests[0]!.regions.map((region) => [region.index, region.name])).toEqual([
        [1, "主体1"],
        [2, "主体2"],
      ])
    } finally {
      canvasContext.mockRestore()
      restoreImage()
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("re-editing a legacy 200×100 doodle record remaps its drawings and regions into the new image display", async () => {
  const restoreImage = mockImage(200, 100)
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const requests: DoodleSendRequest[] = []
    const image = "data:image/png;base64,AAAA"
    // 旧版本（坐标版本为 1、没有版本号的旧记录解析后也是 1）的记录：200×100 的图片当时被放大到 588×294，显示在图片容器的 (0,103)
    const state = {
      version: 1,
      image,
      elements: [
        { id: "r1", type: "rect" as const, x: 60, y: 130, width: 294, height: 147, color: "#ff0000" },
        { id: "t1", type: "text" as const, x: 294, y: 103, width: 147, height: 73.5, text: "标题", color: "#000000", fontSize: 24 },
      ],
      regions: [{ x: 294, y: 103, width: 294, height: 147, name: "左侧人物" }],
      prompt: "@主体1换成蓝色",
      resolution: "1K",
      aspectRatio: "1:1",
      count: 1 as const,
      isCustom: false,
      width: 1024,
      height: 1024,
      x: 0,
      y: 0,
      zoom: 100,
    }
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "photo", name: "photo.png", mime: "image/png", dataUrl: image },
      restore: state,
      onClose: () => {},
      onSend: (request) => {
        requests.push(request)
      },
    }), container)
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      for (const name of ["setLineDash", "roundRect", "strokeRect", "fillRect"]) if (!(name in context)) Object.assign(context, { [name]: () => {} })
      return context
    } as typeof getContext)
    try {
      await Bun.sleep(60)
      // 恢复后不做任何修改直接发送：保存的状态已经换算到 200×100 的新显示范围（x 194~394、y 200~300）
      container.querySelector<HTMLButtonElement>("button.studio-doodle-edit-prompt-send")!.click()
      expect(requests).toHaveLength(1)
      const sent = requests[0]!
      const ratio = 200 / 588
      const mapX = (value: number) => 194 + value * ratio
      const mapY = (value: number) => 200 + (value - 103) * ratio
      const rect = sent.state.elements[0]!
      expect(sent.state.version).toBe(2)
      expect(rect.type).toBe("rect")
      if (rect.type !== "rect") return
      expect(rect.x).toBeCloseTo(mapX(60), 6)
      expect(rect.y).toBeCloseTo(mapY(130), 6)
      expect(rect.width).toBeCloseTo(294 * ratio, 6)
      expect(rect.height).toBeCloseTo(147 * ratio, 6)
      // 换算后的矩形完整落在新图片的显示范围内
      expect([rect.x >= 194, rect.x + rect.width <= 394, rect.y >= 200, rect.y + rect.height <= 300]).toEqual([true, true, true, true])
      expect(sent.state.elements[1]).toMatchObject({
        x: mapX(294),
        y: mapY(103),
        width: 147 * ratio,
        height: 73.5 * ratio,
        fontSize: 24 * ratio,
      })
      expect(sent.state.regions[0]).toMatchObject({
        x: mapX(294),
        y: mapY(103),
        width: 294 * ratio,
        height: 147 * ratio,
        name: "左侧人物",
      })
      // 主体物的范围按换算后的坐标重新生成：在原图里的归一化位置是 x 0.5~1、y 0~0.5，提示词里的 bbox 也一致
      expect(sent.regions).toHaveLength(1)
      expect(sent.regions[0]).toMatchObject({ index: 1, name: "主体1" })
      expect(sent.regions[0]!.x).toBeCloseTo(0.5, 6)
      expect(sent.regions[0]!.y).toBeCloseTo(0, 6)
      expect(sent.regions[0]!.width).toBeCloseTo(0.5, 6)
      expect(sent.regions[0]!.height).toBeCloseTo(0.5, 6)
      expect(sent.editPrompt).toBe("图1<bbox>500 0 999 500</bbox>换成蓝色")
    } finally {
      canvasContext.mockRestore()
      restoreImage()
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("dragging the picture or an element follows the pointer when the canvas is displayed smaller than its logical size", async () => {
  // 窗口较矮时画布按比例缩小显示（这里显示为逻辑宽度的一半）：拖动的位移按显示比例换算，被拖动的对象始终跟住指针
  const innerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight")
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 466 })
  // 参考图尺寸与图片容器（588×500）同比例，填满图片容器，矩形画在图片范围内
  const restoreImage = mockImage(1176, 1000)
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const requests: DoodleSendRequest[] = []
    const image = "data:image/png;base64,AAAA"
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: image },
      onClose: () => {},
      onSend: (request) => {
        requests.push(request)
      },
    }), container)
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      for (const name of ["setLineDash", "roundRect", "strokeRect", "fillRect"]) if (!(name in context)) Object.assign(context, { [name]: () => {} })
      return context
    } as typeof getContext)
    try {
      await Bun.sleep(60)
      const canvas = container.querySelector<HTMLCanvasElement>(".studio-doodle-edit-canvas")!
      // 测试环境不支持指针捕获，也没有真实布局：画布的显示大小按 fitCanvas 计算的结果给出（384×250，是逻辑尺寸 768×500 的一半）
      canvas.setPointerCapture = () => {}
      expect([canvas.style.width, canvas.style.height]).toEqual(["384px", "250px"])
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 384, height: 250 }) as DOMRect
      // 导航栏的按钮依次为：选择、矩形框选、笔触、橡皮擦、文字、矩形、上传、撤销、重做
      const [select, , , , , rect] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      // 按画布的逻辑坐标触发指针事件：画布显示为原来的一半，所以屏幕坐标是逻辑坐标的一半
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: 100 + x / 2, clientY: 100 + y / 2 }))
      const drag = (x1: number, y1: number, x2: number, y2: number) => {
        at("pointerdown", x1, y1)
        at("pointermove", x2, y2)
        at("pointerup", x2, y2)
        at("lostpointercapture", x2, y2)
      }
      // 图片容器在画布内的偏移：左边 90px。用矩形工具在图片容器的 (20,20) 到 (120,100) 画出一个矩形
      rect!.click()
      await Bun.sleep(20)
      drag(90 + 20, 20, 90 + 120, 100)
      // 切换到选择工具，按住矩形拖动：指针在屏幕上移动了 60、40 个像素，也就是画布逻辑坐标上的 120、80
      select!.click()
      await Bun.sleep(20)
      drag(90 + 70, 60, 90 + 70 + 120, 60 + 80)
      // 按住原图上没有元素的位置（画布中心）拖动，指针同样移动 60、40 个像素
      drag(384, 250, 384 + 120, 250 + 80)
      // 输入内容后发送：保存的状态里，矩形和原图都在画布的逻辑坐标上移动了 120、80，也就是始终跟住指针
      const prompt = container.querySelector<HTMLElement>(".studio-doodle-edit-prompt[contenteditable]")!
      prompt.appendChild(document.createTextNode("换成蓝色"))
      prompt.dispatchEvent(new Event("input", { bubbles: true }))
      container.querySelector<HTMLButtonElement>("button.studio-doodle-edit-prompt-send")!.click()
      expect(requests).toHaveLength(1)
      expect(requests[0]!.state.elements[0]).toMatchObject({ type: "rect", x: 140, y: 100 })
      expect([requests[0]!.state.x, requests[0]!.state.y]).toEqual([120, 80])
    } finally {
      canvasContext.mockRestore()
      restoreImage()
      if (innerHeight) Object.defineProperty(window, "innerHeight", innerHeight)
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("the brush size is the real size: a 36px stroke is 36px wide and the cursor circle is 36px across, and both follow the zoom and the canvas size", async () => {
  // 横图 1920×1080。笔迹的粗细不再随原图的尺寸变化：粗细档位上的数值就是笔迹实际的像素数
  const restoreImage = mockImage(1920, 1080)
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "landscape", name: "landscape.png", mime: "image/png", dataUrl: "data:image/png;base64,AAAA" },
      onClose: () => {},
    }), container)
    // 记录画笔的粗细（画布上下文的 lineWidth）
    const widths: number[] = []
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      for (const name of ["setLineDash", "roundRect", "strokeRect", "fillRect"]) if (!(name in context)) Object.assign(context, { [name]: () => {} })
      return new Proxy(context, {
        get: (target, property) => Reflect.get(target, property),
        set: (target, property, value) => {
          if (property === "lineWidth") widths.push(value as number)
          return Reflect.set(target, property, value)
        },
      })
    } as typeof getContext)
    const innerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight")
    try {
      await Bun.sleep(60)
      const canvas = container.querySelector<HTMLCanvasElement>(".studio-doodle-edit-canvas")!
      // 测试环境不支持指针捕获，也没有真实布局：给画布一个与实际一致的尺寸和位置
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
      const brush = container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item")[2]!
      const zoomInput = container.querySelector<HTMLInputElement>(".studio-doodle-edit-zoom-input")!
      // 圆圈指针应有的样子：直径是笔迹在屏幕上的宽度（粗细 × 图片的缩放比例 × 画布的显示比例）
      const circle = (size: number, zoom: number, viewScale = 1) => strokeCursor(Math.round((size * zoom / 100) * viewScale))
      brush.click()
      await Bun.sleep(20)
      const range = document.querySelector<HTMLInputElement>('.studio-doodle-edit-brush-popover[aria-label="笔触粗细"] input[type="range"]')!
      // 调到最粗的一档 36px，并把指针移到图片容器里：圆圈的直径是 36px
      range.value = "11"
      range.dispatchEvent(new Event("input", { bubbles: true }))
      at("pointermove", 590, 400)
      await Bun.sleep(20)
      expect([canvas.style.cursor, decodeURIComponent(canvas.style.cursor).includes('r="18"')]).toEqual([circle(36, 100), true])
      // 画一笔：笔迹的粗细就是 36
      widths.length = 0
      at("pointerdown", 490, 400)
      at("pointermove", 540, 420)
      at("lostpointercapture", 540, 420)
      await Bun.sleep(20)
      expect(widths).toContain(36)
      // 图片放大到 200%：笔迹在屏幕上变宽到 72px，圆圈跟着变大
      zoomInput.value = "200"
      zoomInput.dispatchEvent(new Event("input", { bubbles: true }))
      await Bun.sleep(20)
      expect([canvas.style.cursor, decodeURIComponent(canvas.style.cursor).includes('r="36"')]).toEqual([circle(36, 200), true])
      // 窗口变矮、画布缩小显示：笔迹在屏幕上变窄，圆圈跟着变小
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 466 })
      window.dispatchEvent(new Event("resize"))
      await Bun.sleep(20)
      const viewScale = Number.parseFloat(canvas.style.width) / 768
      expect(viewScale < 1).toBe(true)
      expect(canvas.style.cursor).toBe(circle(36, 200, viewScale))
    } finally {
      if (innerHeight) Object.defineProperty(window, "innerHeight", innerHeight)
      canvasContext.mockRestore()
      restoreImage()
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("hovering a doodle resize handle changes the canvas cursor, which returns to default away from the handles", async () => {
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
    }), container)
    // 测试环境的画布缺少部分绘制方法。底图是离屏画布，所以补在原型上
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      for (const name of ["setLineDash", "roundRect", "strokeRect", "fillRect"]) if (!(name in context)) Object.assign(context, { [name]: () => {} })
      return context
    } as typeof getContext)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>(".studio-doodle-edit-canvas")!
      // 测试环境不支持指针捕获，也没有真实布局：给画布一个与实际一致的尺寸和位置
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      // 导航栏的按钮依次为：选择、矩形框选、笔触、橡皮擦、文字、矩形、上传、撤销、重做
      const [select, , , , , rect] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
      // 容器坐标 = 指针坐标减去画布位置，再减去图片容器在画布内的偏移（左边 90px）
      const hover = (x: number, y: number) => at("pointermove", 190 + x, 100 + y)
      await Bun.sleep(20)
      expect(canvas.style.cursor).toBe("default")
      // 用矩形工具从 (300,200) 拖到 (400,300) 画出一个矩形
      rect!.click()
      await Bun.sleep(20)
      at("pointerdown", 490, 300)
      at("pointermove", 590, 400)
      at("pointerup", 590, 400)
      at("lostpointercapture", 590, 400)
      // 切换到选择工具并点击矩形内部，把它选中
      select!.click()
      await Bun.sleep(20)
      at("pointerdown", 540, 350)
      at("pointerup", 540, 350)
      at("lostpointercapture", 540, 350)
      await Bun.sleep(20)
      // 四个角的箭头沿该角所在的对角线方向，四条边的中点沿该边方向（与参考编辑器一致）
      const handles: [number, number, string][] = [
        [300, 200, "nwse-resize"],
        [400, 300, "nwse-resize"],
        [400, 200, "nesw-resize"],
        [300, 300, "nesw-resize"],
        [350, 300, "ns-resize"],
        [350, 200, "ns-resize"],
        [400, 250, "ew-resize"],
        [300, 250, "ew-resize"],
      ]
      for (const [x, y, cursor] of handles) {
        hover(x, y)
        await Bun.sleep(0)
        expect(canvas.style.cursor).toBe(cursor)
      }
      // 离开手柄后恢复为选择工具的指针（白底、深色描边的箭头）
      hover(350, 250)
      await Bun.sleep(0)
      expect(canvas.style.cursor).toBe(toolCursor("select", 6, 6))
    } finally {
      canvasContext.mockRestore()
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("the doodle reference image fits inside the 588×500 container without upscaling small images", () => {
  // 超过容器的图片按长边适配容器，保持宽高比
  expect(fitImageSize(1920, 1080).width).toBeCloseTo(588)
  expect(fitImageSize(1920, 1080).height).toBeCloseTo(330.75)
  expect(fitImageSize(1080, 1920).height).toBeCloseTo(500)
  expect(fitImageSize(1080, 1920).width).toBeCloseTo(281.25)
  // 小于容器最大宽高的图片直接显示原图尺寸，不放大
  expect(fitImageSize(300, 200)).toEqual({ width: 300, height: 200 })
  expect(fitImageSize(588, 500)).toEqual({ width: 588, height: 500 })
  // 只有一边超出容器时按超出的一边适配
  expect(fitImageSize(300, 600)).toEqual({ width: 250, height: 500 })
  expect(fitImageSize(800, 400)).toEqual({ width: 588, height: 294 })
})

test("hovering doodle nav icons 2-6 shows their tooltips and the other icons have none", async () => {
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
    }), container)
    try {
      // 只有第 2~6 个图标是悬浮提示的触发元素
      const triggers = Array.from(container.querySelectorAll('[data-component="tooltip-trigger"]'))
      expect(triggers.map((trigger) => trigger.querySelector("img")?.getAttribute("src")?.split(/[\\/]/).pop())).toEqual([
        "AI_area.png",
        "AI_help_write.png",
        "eraser_line.png",
        "title_character.png",
        "square.png",
      ])
      for (const [index, text] of ["矩形框选", "笔触", "橡皮擦", "文字", "矩形"].entries()) {
        triggers[index].dispatchEvent(new PointerEvent("pointerenter"))
        await Bun.sleep(20)
        // 只检查打开状态的提示框（上一个提示框可能还在关闭过程中）
        expect(Array.from(document.querySelectorAll('[data-component="tooltip"][data-expanded]')).map((node) => node.textContent)).toEqual([text])
      }
    } finally {
      unmount()
      container.remove()
      dispose()
    }
  })
})

test.each([
  // 横构图：宽度适配 588px
  [1920, 1080, 588, 330.75],
  // 竖构图：高度适配 500px
  [1080, 1920, 281.25, 500],
  [1000, 1000, 500, 500],
  // 接近正方形的横构图：按宽度适配会超出容器高度，因此改为高度适配 500px
  [1100, 1000, 550, 500],
  // 小于容器的图片按原图尺寸显示，不放大
  [300, 200, 300, 200],
  [588, 500, 588, 500],
])("the doodle image %i×%i keeps its aspect ratio inside the 588×500 image container without upscaling small images", (imageWidth, imageHeight, width, height) => {
  const painted = fitImageSize(imageWidth, imageHeight)
  expect(painted.width).toBeCloseTo(width)
  expect(painted.height).toBeCloseTo(height)
})

test("the checkerboard background covers exactly the space the reference image occupies", async () => {
  for (const [imageWidth, imageHeight] of [[300, 200], [1080, 1920], [1920, 1080]] as const) {
    const restoreImage = mockImage(imageWidth, imageHeight)
    await createRoot(async (dispose) => {
      const container = document.createElement("div")
      document.body.append(container)
      const getContext = HTMLCanvasElement.prototype.getContext
      const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
        const context = getContext.call(this, type, options) as CanvasRenderingContext2D
        for (const name of ["setLineDash", "roundRect", "strokeRect", "fillRect"]) if (!(name in context)) Object.assign(context, { [name]: () => {} })
        return context
      } as typeof getContext)
      const unmount = render(() => createComponent(StudioDoodleEditDialog, {
        image: { id: "photo", name: "photo.png", mime: "image/png", dataUrl: "https://example.test/photo.png" },
        onClose: () => {},
      }), container)
      try {
        await Bun.sleep(40)
        const canvas = container.querySelector<HTMLElement>(".studio-doodle-edit-canvas")!
        const background = container.querySelector<HTMLElement>(".studio-doodle-edit-image-container")!
        // 画布的显示宽度 ÷ 逻辑宽度 = 显示比例；小方格背景的宽高是图片实际显示的宽高乘以这个比例
        const scale = parseFloat(canvas.style.width) / 768
        const painted = fitImageSize(imageWidth, imageHeight)
        expect(parseFloat(background.style.width)).toBeCloseTo(painted.width * scale)
        expect(parseFloat(background.style.height)).toBeCloseTo(painted.height * scale)
      } finally {
        canvasContext.mockRestore()
        unmount()
        container.remove()
        dispose()
      }
    })
    restoreImage()
  }
})

test("doodle drawing, text, moving and selecting stay inside the space the reference image occupies", async () => {
  // 参考图 300×200，比图片容器（588×500）小：按原图尺寸居中显示在 x 144~444、y 150~350
  const restoreImage = mockImage(300, 200)
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const requests: DoodleSendRequest[] = []
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "photo", name: "photo.png", mime: "image/png", dataUrl: "https://example.test/photo.png" },
      onClose: () => {},
      onSend: (request) => {
        requests.push(request)
      },
    }), container)
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      for (const name of ["setLineDash", "roundRect", "strokeRect", "fillRect"]) if (!(name in context)) Object.assign(context, { [name]: () => {} })
      return context
    } as typeof getContext)
    try {
      await Bun.sleep(40)
      const canvas = container.querySelector<HTMLCanvasElement>(".studio-doodle-edit-canvas")!
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      // 传入图片容器内的坐标：画布在页面上的左边是 100、图片容器在画布里距左边 90px
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: 190 + x, clientY: 100 + y }))
      const drag = (x1: number, y1: number, x2: number, y2: number) => {
        at("pointerdown", x1, y1)
        at("pointermove", x2, y2)
        at("pointerup", x2, y2)
        at("lostpointercapture", x2, y2)
      }
      const nav = () => Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      // 笔触：从图片内拖到图片外，超出部分停在图片的右下角 (444, 350)
      nav()[2]!.click()
      await Bun.sleep(20)
      drag(300, 250, 560, 480)
      // 矩形：在图片内画一个 100×80 的矩形，切到选择工具把它往右下拖出图片：停在图片的右下角
      nav()[5]!.click()
      await Bun.sleep(20)
      drag(200, 200, 300, 280)
      nav()[0]!.click()
      await Bun.sleep(20)
      drag(250, 240, 650, 640)
      // 文字：点在靠近图片右下角的位置，文本框往左上移，完整留在图片里
      nav()[4]!.click()
      await Bun.sleep(20)
      at("pointerdown", 430, 340)
      at("lostpointercapture", 430, 340)
      await Bun.sleep(20)
      const area = container.querySelector<HTMLTextAreaElement>(".studio-doodle-edit-text-input")!
      area.value = "字"
      area.dispatchEvent(new Event("input", { bubbles: true }))
      await Bun.sleep(20)
      nav()[0]!.click()
      await Bun.sleep(20)
      // 矩形框选：从图片内拖到图片外，框选范围停在图片的右下角；点图片外的留白不响应，不会框选
      nav()[1]!.click()
      await Bun.sleep(20)
      drag(200, 200, 560, 480)
      at("pointerdown", 500, 400)
      at("lostpointercapture", 500, 400)
      await Bun.sleep(20)
      expect(container.querySelectorAll(".studio-doodle-edit-region")).toHaveLength(1)
      // 输入内容后发送，检查保存下来的画布内容
      const prompt = container.querySelector<HTMLElement>(".studio-doodle-edit-prompt[contenteditable]")!
      prompt.appendChild(document.createTextNode("修改"))
      prompt.dispatchEvent(new Event("input", { bubbles: true }))
      container.querySelector<HTMLButtonElement>("button.studio-doodle-edit-prompt-send")!.click()
      expect(requests).toHaveLength(1)
      const state = requests[0]!.state
      const stroke = state.elements.find((element) => element.type === "stroke")
      expect(stroke?.type).toBe("stroke")
      if (stroke?.type === "stroke") {
        expect(stroke.points.slice(-2)).toEqual([444, 350])
        for (let index = 0; index < stroke.points.length; index += 2) {
          expect(stroke.points[index]!).toBeGreaterThanOrEqual(144)
          expect(stroke.points[index]!).toBeLessThanOrEqual(444)
          expect(stroke.points[index + 1]!).toBeGreaterThanOrEqual(150)
          expect(stroke.points[index + 1]!).toBeLessThanOrEqual(350)
        }
      }
      expect(state.elements.find((element) => element.type === "rect")).toMatchObject({ type: "rect", x: 344, y: 270, width: 100, height: 80 })
      expect(state.elements.find((element) => element.type === "text")).toMatchObject({ type: "text", x: 340, y: 320 })
      expect(state.regions[0]).toMatchObject({ x: 200, y: 200, width: 244, height: 150 })
    } finally {
      canvasContext.mockRestore()
      restoreImage()
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("the doodle send button is disabled while the current session task is generating and works again after it ends or is canceled", async () => {
  const [busy, setBusy] = createSignal(true)
  const restoreImage = mockImage()
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const requests: DoodleSendRequest[] = []
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      get busy() {
        return busy()
      },
      onClose: () => {},
      onSend: (request) => {
        requests.push(request)
      },
    }), container)
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      for (const name of ["setLineDash", "roundRect", "strokeRect", "fillRect"]) if (!(name in context)) Object.assign(context, { [name]: () => {} })
      return context
    } as typeof getContext)
    try {
      await Bun.sleep(40)
      const prompt = container.querySelector<HTMLElement>(".studio-doodle-edit-prompt[contenteditable]")!
      prompt.appendChild(document.createTextNode("换成蓝色"))
      prompt.dispatchEvent(new Event("input", { bubbles: true }))
      const send = container.querySelector<HTMLButtonElement>("button.studio-doodle-edit-prompt-send")!
      // 当前会话的任务正在生成中：发送按钮禁用，点击或按回车都不能发送，弹框保持打开
      expect([send.disabled, send.title]).toEqual([true, "当前任务生成中，请等待完成或取消后再发送"])
      send.click()
      prompt.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
      await Bun.sleep(20)
      expect([requests.length, container.querySelector(".studio-doodle-edit-dialog") !== null]).toEqual([0, true])
      // 任务结束或取消后可以正常发送
      setBusy(false)
      await Bun.sleep(20)
      expect([send.disabled, send.title]).toEqual([false, "发送"])
      send.click()
      expect(requests).toHaveLength(1)
    } finally {
      canvasContext.mockRestore()
      restoreImage()
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("Backspace and Delete remove a selected doodle rect, text or uploaded image, and typing in the prompt does not delete them", async () => {
  const restoreImage = mockImage(1176, 1000)
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
    }), container)
    // 记录画在底图（离屏画布，没有连到页面上）上的矩形、文字和图片
    const rects: unknown[][] = []
    const texts: string[] = []
    const images: number[] = []
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      const base = !this.isConnected
      return new Proxy(context, {
        get: (target, property) => {
          if (property === "roundRect")
            return (...args: unknown[]) => {
              if (base) rects.push(args)
            }
          if (property === "fillText")
            return (...args: unknown[]) => {
              if (base) texts.push(String(args[0]))
            }
          if (property === "drawImage")
            return (...args: unknown[]) => {
              if (base) images.push(args.length)
            }
          return typeof property === "string" && !(property in target) ? () => {} : Reflect.get(target, property)
        },
      })
    } as typeof getContext)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      // 测试环境不支持指针捕获，也没有真实布局：给画布一个与实际一致的尺寸和位置
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      // 导航栏的按钮依次为：选择、矩形框选、笔触、橡皮擦、文字、矩形、上传、撤销、重做
      const [select, , , , textTool, rectTool, , undo] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      // 画布显示在 (100,100)，图片容器相对画布左边偏移 90px，参考图（1176×1000）正好填满图片容器
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: 190 + x, clientY: 100 + y }))
      const press = (key: string) => window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))
      await Bun.sleep(40)

      // 矩形：用矩形工具画一个矩形，切到选择工具点选后按 Backspace 删除，撤销后回来
      rectTool!.click()
      await Bun.sleep(20)
      at("pointerdown", 210, 200)
      at("pointermove", 310, 280)
      at("lostpointercapture", 310, 280)
      await Bun.sleep(20)
      expect(rects.at(-1)!.slice(0, 4)).toEqual([210, 200, 100, 80])
      select!.click()
      await Bun.sleep(20)
      at("pointerdown", 260, 240)
      at("pointerup", 260, 240)
      at("lostpointercapture", 260, 240)
      await Bun.sleep(20)
      rects.length = 0
      press("Backspace")
      await Bun.sleep(20)
      expect(rects).toEqual([])
      undo!.click()
      await Bun.sleep(20)
      expect(rects.at(-1)!.slice(0, 4)).toEqual([210, 200, 100, 80])

      // 文字：新建文字并结束编辑，文字保持选中；在提示词输入框里按退格不会删除它，按 Delete 才删除
      textTool!.click()
      await Bun.sleep(20)
      at("pointerdown", 110, 50)
      await Bun.sleep(20)
      const area = container.querySelector<HTMLTextAreaElement>(".studio-doodle-edit-text-input")!
      area.value = "标题"
      area.dispatchEvent(new Event("input", { bubbles: true }))
      area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }))
      await Bun.sleep(20)
      expect(texts).toContain("标题")
      const prompt = container.querySelector<HTMLElement>(".studio-doodle-edit-prompt[contenteditable]")!
      prompt.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }))
      await Bun.sleep(20)
      // 刷新画布（放大图片会重画底图）：文字仍在
      texts.length = 0
      container.querySelector<HTMLButtonElement>('button[aria-label="放大图片"]')!.click()
      await Bun.sleep(20)
      expect(texts).toContain("标题")
      texts.length = 0
      press("Delete")
      await Bun.sleep(20)
      expect(texts).toEqual([])

      // 上传的图片：上传后自动选中，按 Delete 删除；底图上只剩原图
      const input = container.querySelector<HTMLInputElement>('input[type="file"]')!
      const file = new File(["image"], "upload.png", { type: "image/png" })
      Object.defineProperty(input, "files", { configurable: true, value: [file] })
      input.dispatchEvent(new Event("change"))
      for (let attempt = 0; attempt < 60 && !select!.classList.contains("active"); attempt++) await Bun.sleep(20)
      expect(select!.classList.contains("active")).toBe(true)
      images.length = 0
      press("Delete")
      await Bun.sleep(20)
      expect(images).toHaveLength(1)
    } finally {
      canvasContext.mockRestore()
      restoreImage()
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("choosing a color in the doodle text and rect panels recolors the selected element and can be undone", async () => {
  const restoreImage = mockImage(1176, 1000)
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
    }), container)
    // 记录画在底图上的描边和填充颜色：矩形用描边色、文字用填充色
    const colors: string[] = []
    const getContext = HTMLCanvasElement.prototype.getContext
    const canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
      const context = getContext.call(this, type, options) as CanvasRenderingContext2D
      const base = !this.isConnected
      return new Proxy(context, {
        get: (target, property) => (typeof property === "string" && !(property in target) ? () => {} : Reflect.get(target, property)),
        set: (target, property, value) => {
          if (base && (property === "fillStyle" || property === "strokeStyle")) colors.push(String(value))
          return Reflect.set(target, property, value)
        },
      })
    } as typeof getContext)
    try {
      const canvas = container.querySelector<HTMLCanvasElement>("canvas")!
      // 测试环境不支持指针捕获，也没有真实布局：给画布一个与实际一致的尺寸和位置
      canvas.setPointerCapture = () => {}
      canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 768, height: 500 }) as DOMRect
      // 导航栏的按钮依次为：选择、矩形框选、笔触、橡皮擦、文字、矩形、上传、撤销、重做
      const [select, , , , textTool, rectTool, , undo, redo] = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-nav button.studio-doodle-edit-nav-item"))
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: 190 + x, clientY: 100 + y }))
      await Bun.sleep(40)

      // 画一个矩形，用选择工具点选它，再点矩形工具打开颜色面板
      rectTool!.click()
      await Bun.sleep(20)
      at("pointerdown", 210, 200)
      at("pointermove", 310, 280)
      at("lostpointercapture", 310, 280)
      await Bun.sleep(20)
      select!.click()
      await Bun.sleep(20)
      at("pointerdown", 260, 240)
      at("pointerup", 260, 240)
      at("lostpointercapture", 260, 240)
      await Bun.sleep(20)
      rectTool!.click()
      await Bun.sleep(20)
      const rectMenu = () => document.querySelector<HTMLElement>('.studio-doodle-edit-brush-popover[aria-label="矩形颜色"]')!
      const rectSwatches = () => Array.from(rectMenu().querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-brush-color"))
      // 面板里选中的是矩形当前的颜色（红色）
      expect(rectSwatches().map((swatch) => swatch.getAttribute("aria-checked"))).toEqual(["true", "false", "false", "false", "false", "false", "false"])
      // 改选蓝色：选中的矩形变成蓝色，选中项也变成蓝色
      colors.length = 0
      rectSwatches()[3]!.click()
      await Bun.sleep(20)
      expect(colors).toContain("#197fff")
      expect(rectSwatches().map((swatch) => swatch.getAttribute("aria-checked"))).toEqual(["false", "false", "false", "true", "false", "false", "false"])
      // 改颜色记入撤销历史：撤销后恢复红色，重做后回到蓝色
      colors.length = 0
      undo!.click()
      await Bun.sleep(20)
      expect(colors).toContain("#ff1919")
      colors.length = 0
      redo!.click()
      await Bun.sleep(20)
      expect(colors).toContain("#197fff")

      // 新建一个文字并结束编辑（文字保持选中，颜色是当前选中的蓝色）；点文字工具打开颜色面板，面板显示它的颜色
      textTool!.click()
      await Bun.sleep(20)
      at("pointerdown", 110, 50)
      await Bun.sleep(20)
      const area = container.querySelector<HTMLTextAreaElement>(".studio-doodle-edit-text-input")!
      area.value = "标题"
      area.dispatchEvent(new Event("input", { bubbles: true }))
      area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }))
      await Bun.sleep(20)
      textTool!.click()
      await Bun.sleep(20)
      const textMenu = () => document.querySelector<HTMLElement>('.studio-doodle-edit-brush-popover[aria-label="文字颜色"]')!
      const textSwatches = () => Array.from(textMenu().querySelectorAll<HTMLButtonElement>(".studio-doodle-edit-brush-color"))
      expect(textSwatches().map((swatch) => swatch.getAttribute("aria-checked"))).toEqual(["false", "false", "false", "true", "false", "false", "false"])
      // 改选绿色：已添加的文字变成绿色
      colors.length = 0
      textSwatches()[2]!.click()
      await Bun.sleep(20)
      expect(colors).toContain("#73ff19")
      expect(textSwatches().map((swatch) => swatch.getAttribute("aria-checked"))).toEqual(["false", "false", "true", "false", "false", "false", "false"])
    } finally {
      canvasContext.mockRestore()
      restoreImage()
      unmount()
      container.remove()
      dispose()
    }
  })
})

test("the doodle zoom control starts at 100%, steps by 25% between 25% and 400%, and its percentage button resets the image", async () => {
  // happy-dom 不会真正加载图片：用固定尺寸的图片替身，并在设置 src 后触发 load
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Image")!
  Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: class extends descriptor.value {
      get width() {
        return 1080
      }
      get height() {
        return 1920
      }
      // 图片加载后的真实尺寸：导出画布和主体物的位置按它计算
      get naturalWidth() {
        return 1080
      }
      get naturalHeight() {
        return 1920
      }
      set src(_value: string) {
        queueMicrotask(() => this.dispatchEvent(new Event("load")))
      }
    },
  })
  await createRoot(async (dispose) => {
    const container = document.createElement("div")
    document.body.append(container)
    const unmount = render(() => createComponent(StudioDoodleEditDialog, {
      image: { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
      onClose: () => {},
    }), container)
    let canvasContext: ReturnType<typeof spyOn> | undefined
    try {
      // happy-dom 没有布局也不会真正绘制：给出画布尺寸，并记录绘制过程。
      // 参考图和已完成的内容画在一块离屏底图上（其他画布的上下文），画布每次刷新时复制底图（主画布的上下文）
      const canvas = container.querySelector<HTMLCanvasElement>(".studio-doodle-edit-canvas")!
      Object.defineProperty(canvas, "clientWidth", { value: 768 })
      Object.defineProperty(canvas, "clientHeight", { value: 500 })
      // 画布在页面上的位置和显示大小（与尺寸一致，即没有缩放显示）
      canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 768, height: 500 }) as DOMRect
      canvas.setPointerCapture = () => {}
      // 底图每次绘制中的缩放比例、平移和参考图的绘制参数，以及画布的刷新次数
      const scales: number[] = []
      const moves: number[][] = []
      const draws: number[][] = []
      let refreshes = 0
      const getContext = HTMLCanvasElement.prototype.getContext
      canvasContext = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
        const context = getContext.call(this, type, options) as CanvasRenderingContext2D
        if (this === canvas) {
          context.clearRect = () => {
            refreshes++
          }
          return context
        }
        context.scale = (x: number) => {
          scales.push(x)
        }
        context.translate = (x: number, y: number) => {
          moves.push([x, y])
        }
        context.drawImage = (...args: unknown[]) => {
          draws.push(args.slice(1) as number[])
        }
        return context
      } as typeof getContext)
      // 缩放时原图和所有内容一起以容器中心为基准变化：参考图始终按内容坐标画在 (153.375, 0) 起、281.25×500，
      // 由缩放比例控制大小；平移是内容中心在画布上的位置，即容器中心 (384, 250) 加上整体偏移。
      // 位置或缩放每变化一次，底图重新绘制一次：缩放一次、平移两次（先移到内容在画布上的中心，再移回容器的左上角），并画一次参考图
      const expectView = (count: number, zoom: number, offsetX = 0, offsetY = 0) => {
        expect(scales).toHaveLength(count)
        expect(moves).toHaveLength(count * 2)
        expect(scales[count - 1]).toBeCloseTo(zoom / 100, 6)
        expect(moves[(count - 1) * 2]).toEqual([384 + offsetX, 250 + offsetY])
        ;[153.375, 0, 281.25, 500].forEach((value, index) => expect(draws[draws.length - 1][index]).toBeCloseTo(value, 6))
        scales.length = 0
        moves.length = 0
        draws.length = 0
      }
      const zoom = container.querySelector<HTMLElement>(".studio-doodle-edit-zoom")!
      const [zoomOut, zoomIn] = Array.from(zoom.querySelectorAll<HTMLButtonElement>("button"))
      const zoomInput = zoom.querySelector<HTMLInputElement>("input")!
      await Bun.sleep(20)
      // 初始为 100%：首次渲染时刷新两次画布，图片加载完成后再刷新一次；底图随之绘制两次
      expect([zoomOut!.disabled, zoomInput.value, zoomIn!.disabled]).toEqual([false, "100", false])
      expectView(2, 100)
      expect(refreshes).toBe(3)
      // 每次缩小 10%（x 坐标包含图片容器在画布内距左边的 90px）
      zoomOut!.click()
      await Bun.sleep(20)
      expect(zoomInput.value).toBe("90")
      expectView(1, 90)
      for (let count = 0; count < 8; count++) zoomOut!.click()
      await Bun.sleep(20)
      // 最小缩到 10%，到达后缩小按钮禁用
      expect([zoomInput.value, zoomOut!.disabled]).toEqual(["10", true])
      expectView(8, 10)
      zoomIn!.click()
      await Bun.sleep(20)
      // 从最小值开始每次放大 10%
      expect(zoomInput.value).toBe("20")
      expectView(1, 20)
      // 放大不设上限：超过 400% 后放大按钮仍然可用
      for (let count = 0; count < 39; count++) zoomIn!.click()
      await Bun.sleep(20)
      expect([zoomInput.value, zoomIn!.disabled]).toEqual(["410", false])
      expectView(39, 410)
      // 在输入框中直接输入比例：输入 100 后缩放比例变为 100%
      const type = (value: string) => {
        zoomInput.value = value
        zoomInput.dispatchEvent(new Event("input", { bubbles: true }))
      }
      type("100")
      await Bun.sleep(20)
      expect(zoomInput.value).toBe("100")
      expectView(1, 100)
      // 放大不设上限：输入超过 400% 的比例同样生效
      type("2000")
      await Bun.sleep(20)
      expect(zoomInput.value).toBe("2000")
      expectView(1, 2000)
      type("100")
      await Bun.sleep(20)
      expectView(1, 100)
      // 小于 10% 或不是整数的输入不生效，失焦后恢复显示当前比例
      for (const invalid of ["5", "60.5"]) type(invalid)
      await Bun.sleep(20)
      expect(scales).toHaveLength(0)
      zoomInput.dispatchEvent(new FocusEvent("blur"))
      expect(zoomInput.value).toBe("100")
      // 拖动图片后输入比例：只改变缩放，图片停留在拖动后的位置。
      // 按在图片容器里 (300, 250) 的位置（画布上的 x 要加上容器距画布左边的 90px），拖动 (40, 50)
      const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y }))
      at("pointerdown", 390, 250)
      at("pointermove", 430, 300)
      at("pointerup", 430, 300)
      at("lostpointercapture", 430, 300)
      await Bun.sleep(20)
      // 拖动图片时位置变化，底图按新的位置重新绘制一次
      expectView(1, 100, 40, 50)
      type("50")
      await Bun.sleep(20)
      expectView(1, 50, 40, 50)
    } finally {
      unmount()
      container.remove()
      dispose()
      canvasContext?.mockRestore()
      Object.defineProperty(globalThis, "Image", descriptor)
    }
  })
})
test("the badge popover stays open when upstream rebuilds the assets array with new objects of the same id", async () => {
  const value = setup("seedream-5-pro")
  try {
    value.setState("enabled", false)
    value.setState("assets", [
      { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
    ])
    value.container.querySelector<HTMLElement>(".studio-composer-ref-edit-badge")!.dispatchEvent(new MouseEvent("mouseenter"))
    expect(value.container.querySelector(".studio-composer-ref-edit-popover")).not.toBeNull()
    // 上游(草稿恢复/推荐态同步)会以「同 id 新对象」替换 assets 数组,弹框不应被误判收起
    value.setState("assets", [
      { id: "portrait", name: "portrait.final.png", mime: "image/png", dataUrl: "https://example.test/portrait.png" },
    ])
    await Bun.sleep(200)
    expect(value.container.querySelector(".studio-composer-ref-edit-popover")).not.toBeNull()
    // id 真正消失(图片被删)时弹框收起
    value.setState("assets", [])
    await Bun.sleep(200)
    expect(value.container.querySelector(".studio-composer-ref-edit-popover")).toBeNull()
  } finally { value.dispose() }
})

test("the model menu hides retired Lite and filters Pro by permission", () => {
  const value = setup("seedream-5-pro")
  try {
    value.setState("menu", "style")
    expect(Array.from(value.container.querySelectorAll(".studio-style-option")).slice(0, 2).map((node) => node.getAttribute("title")))
      .toEqual(["Seedream 5.0 Pro", "千问"])
    expect(value.container.querySelector('[title="Seedream 5.0 Lite"].studio-style-option')).toBeNull()
    value.setState("seedream", false)
    expect(value.container.querySelector('[title="Seedream 5.0 Pro"].studio-style-option')).toBeNull()
    expect(value.container.querySelector('[title="Seedream 5.0 Lite"].studio-style-option')).toBeNull()
    expect(value.container.querySelector('[title="千问"].studio-style-option')).not.toBeNull()
  } finally { value.dispose() }
})

test.each([
  ["seedream-5-pro", true],
  ["seedream-5-lite", false],
] as const)("the real %s settings validate and commit 1280 × 720", async (model, valid) => {
  const value = setup(model)
  try {
    value.setState("enabled", false)
    value.setState("menu", "settings")
    button(value.container, "自定义").click()
    const width = value.container.querySelector<HTMLInputElement>('input[placeholder="宽"]')!
    const height = value.container.querySelector<HTMLInputElement>('input[placeholder="高"]')!
    width.value = "1280"
    width.dispatchEvent(new Event("input", { bubbles: true }))
    height.value = "720"
    height.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(650)
    const warning = value.container.querySelector<HTMLElement>(".studio-image-settings-size-warn-text")!
    expect(warning.style.visibility).toBe(valid ? "hidden" : "visible")
    if (!valid) expect(warning.textContent).toContain("2560×1440")
    value.setState("menu", null)
    expect(value.state.isCustom).toBe(valid)
    if (valid) {
      expect(value.state.customWidth).toBe(1280)
      expect(value.state.customHeight).toBe(720)
      expect(value.container.textContent).toContain("1280×720")
    }
  } finally { value.dispose() }
})

test("Pro settings use their own warning and integer range when correcting dimensions on blur", async () => {
  const value = setup("seedream-5-pro")
  try {
    value.setState("enabled", false)
    value.setState("menu", "settings")
    button(value.container, "自定义").click()
    const width = value.container.querySelector<HTMLInputElement>('input[placeholder="宽"]')!
    const height = value.container.querySelector<HTMLInputElement>('input[placeholder="高"]')!
    width.value = "1280"
    width.dispatchEvent(new Event("input", { bubbles: true }))
    height.value = "719"
    height.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(650)
    const warning = value.container.querySelector<HTMLElement>(".studio-image-settings-size-warn-text")!
    expect(warning.style.visibility).toBe("visible")
    expect(warning.textContent).toContain("1280×720, 2048×2048×1.1025")
    height.dispatchEvent(new FocusEvent("blur"))
    expect(height.value).toBe("720")
    value.setState("menu", null)
    expect(value.state.isCustom).toBe(true)
    expect(value.state.customHeight).toBe(720)
  } finally { value.dispose() }
})

test("the toolbar does not retain a Lite-only custom label after selecting Pro", () => {
  const value = setup("seedream-5-lite")
  try {
    value.setState({ enabled: false, customWidth: 3072, customHeight: 3072, isCustom: true })
    expect(value.container.textContent).toContain("3072×3072")
    value.setState("model", "seedream-5-pro")
    expect(value.container.textContent).not.toContain("3072×3072")
  } finally { value.dispose() }
})


test("user bubbles render old and boundary-free references with their own thumbnails", () => {
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => [
    createComponent(StudioUserBubbleText, { text: "@人物\u200B制作海报", mentionImages: { 人物: "https://example.test/first.png" } }),
    createComponent(StudioUserBubbleText, { text: "@人物制作海报", mentionImages: { 人物: "https://example.test/second.png" } }),
    createComponent(StudioUserBubbleText, { text: "@人物制作海报", mentionImages: {} }),
  ], container)
  try {
    const chips = container.querySelectorAll<HTMLElement>(".studio-user-bubble-mention")
    expect(chips).toHaveLength(2)
    expect(chips[0].querySelector("img")?.getAttribute("src")).toBe("https://example.test/first.png")
    expect(chips[1].querySelector("img")?.getAttribute("src")).toBe("https://example.test/second.png")
    expect(container.textContent).toContain("@人物制作海报")
    chips[1].dispatchEvent(new MouseEvent("mouseenter"))
    expect(document.querySelector(".studio-composer-ref-preview img")?.getAttribute("src")).toBe("https://example.test/second.png")
    chips[1].dispatchEvent(new MouseEvent("mouseleave"))
    expect(document.querySelector(".studio-composer-ref-preview")).toBeNull()
  } finally {
    dispose()
    container.remove()
  }
})


test("ordinary references keep a stable identity through renaming and use shared atomic deletion", () => {
  const value = setup("seedream-5-pro")
  try {
    value.setState("enabled", false)
    value.setState("assets", [{ id: "person", name: "人物.png", mime: "image/png", dataUrl: "https://example.test/person.png" }])
    value.container.querySelector<HTMLButtonElement>(".studio-composer-icon-at")!.click()
    value.container.querySelector<HTMLElement>(".studio-at-menu-item")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))
    const input = value.container.querySelector<HTMLElement>('[contenteditable="true"]')!
    const chip = input.querySelector<HTMLElement>(".studio-composer-at-chip")!
    expect(chip.dataset.mentionId).toBe("person")
    value.setState("assets", 0, "name", "人物1.png")
    expect(input.querySelector(".studio-composer-at-chip")).toBe(chip)
    expect(value.inputApi.snapshot().prompt).toContain("@人物1\u200B")
    const range = document.createRange()
    range.setStart(chip.nextSibling!, 1)
    range.collapse(true)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    const event = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })
    input.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(input.querySelector(".studio-composer-at-chip")).toBeNull()
    expect(value.inputApi.snapshot().mentionImages).toEqual({})
  } finally { value.dispose() }
})


test("restoring references rebinds historical IDs once and keeps unloaded thumbnails", () => {
  const value = setup("seedream-5-pro")
  try {
    value.setState("enabled", false)
    value.setState("assets", [{ id: "new-person", name: "人物.png", mime: "image/png", dataUrl: "https://example.test/new-person.png" }])
    value.inputApi.restore('<span class="studio-composer-at-chip" contenteditable="false" data-mention="人物" data-mention-id="old-person"><img src="https://example.test/old-person.png"><span class="studio-composer-at-chip-name">人物</span></span>\u200B<span class="studio-composer-at-chip" contenteditable="false" data-mention="背景" data-mention-id="old-background"><img src="https://example.test/background.png"><span class="studio-composer-at-chip-name">背景</span></span>\u200B')
    const chips = value.container.querySelectorAll<HTMLElement>(".studio-composer-at-chip")
    expect(chips).toHaveLength(2)
    expect(chips[0].dataset.mentionId).toBe("new-person")
    expect(chips[0].querySelector("img")?.src).toBe("https://example.test/new-person.png")
    expect(chips[1].querySelector("img")?.src).toBe("https://example.test/background.png")
    expect(value.inputApi.snapshot().mentionImages).toEqual({ 人物: "https://example.test/new-person.png", 背景: "https://example.test/background.png" })
    value.setState("assets", (items) => [...items, { id: "new-background", name: "背景.png", mime: "image/png", dataUrl: "https://example.test/background.png" }])
    expect(chips[1].isConnected).toBe(true)
    expect(chips[1].dataset.mentionId).toBe("new-background")
  } finally { value.dispose() }
})

test("the ordinary recipe keeps inline main and extra fields in the shared layout", () => {
  const value = setup("qwen", {
    idx: 1, title: "配方", usage_instructions: "", example_images: [],
    template_type: "preset_recipe", play_description: "前【主体】后", fixed_reference_images: [],
    allowed_user_ids: null, creator_user_id: "user", permission_type: "all_users",
    prompt_setting: "optional", reference_image_setting: "optional", reference_image_count: 3,
  })
  try {
    value.setState("enabled", false)
    const recipe = value.container.querySelector<HTMLElement>(".studio-composer-recipe-input")!
    const main = recipe.querySelector<HTMLElement>(".studio-composer-recipe-main")!
    const extra = recipe.querySelector<HTMLElement>(".studio-composer-recipe-extra")!
    expect(main.tagName).toBe("SPAN")
    expect(extra.tagName).toBe("SPAN")
    expect(main.getAttribute("data-placeholder")).toBe("主体")
    expect(extra.getAttribute("data-placeholder")).toBe("可选输入补充提示词")
    expect(recipe.textContent).toBe("")
    recipe.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(main)
  } finally { value.dispose() }
})
