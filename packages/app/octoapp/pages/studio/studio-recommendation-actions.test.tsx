import { expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createRoot } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"
import { createRecommendationMode } from "./studio-recommendation-mode"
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
const { PlatformProvider } = await import("@/context/platform")

function setup(model = "seedream-5-lite", template?: Parameters<typeof StudioComposer>[0]["selectedStyleTemplate"]) {
  return createRoot((dispose) => {
    const [state, setState] = createStore({
      enabled: true, capability: "image.generate" as StudioCapability,
      entries: {} as Record<string, StudioCapability>,
      menu: null as StudioComposerMenu, model, submitted: 0,
      seedream: true, customWidth: 0, customHeight: 0, isCustom: false,
      assets: [] as StudioAsset[],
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
          selectedStyleTemplate: template,
          inputApi, prompt: "一只猫", get capability() { return mode.capability() },
          get recommendationEnabled() { return mode.active() },
          get styleModel() { return state.model },
          get openMenu() { return state.menu },
          canGenerateVideo: true, get canUseSeedream() { return state.seedream }, canCreateStyleTemplate: false,
          permissionStatus: "ready", onRetryPermission: noop,
          maxReferenceImages: 3, aspectRatio: "3:4", count: 1,
          get customWidth() { return state.customWidth },
          get customHeight() { return state.customHeight },
          get isCustom() { return state.isCustom },
          get assets() { return state.assets }, videoFrames: {}, videoDuration: "5", videoQualityMode: "480", videoMode: "all-reference", videoInputMode: "first-last-frame",
          videoGenerateAudio: false,
          status: "idle", busy: false, canSubmit: true, actionsBlocked: false,
          styleTemplateEditorOpen: false, recipeMainPrompt: "", recipeExtraPrompt: "",
          onPrompt: noop, onCapability: mode.select, onStyleModel: (value) => setState("model", value),
          onOpenMenu: (value) => setState("menu", value),
          onAspectRatio: noop, onCount: noop,
          onCustomWidth: (value) => setState("customWidth", value),
          onCustomHeight: (value) => setState("customHeight", value),
          onIsCustom: (value) => setState("isCustom", value),
           onVideoDuration: noop, onVideoQualityMode: noop, onVideoMode: noop, onVideoInputMode: noop, onVideoGenerateAudio: noop,
          onStyleTemplateEditorOpen: noop, onStyleTemplateDescription: noop, onRestoreStyleTemplateDescription: noop,
          onRecipeMainPrompt: noop, onRecipeExtraPrompt: noop,
          onSubmit: () => setState("submitted", (value) => value + 1), onKeyDown: noop,
          onPickFile: noop, onPickVideoFrame: noop, onPasteImage: noop,
          onDropFiles: noop, onDropImageUrl: noop, onRemoveAsset: noop, onRemoveVideoFrame: noop, onSwapVideoFrames: noop,
          onExitRecommendation: () => setState("enabled", false),
        })
      },
    }), container)
    return { container, state, setState, mode, inputApi, dispose: () => { unmount(); container.remove(); telemetry.mockRestore(); dispose() } }
  })
}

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
