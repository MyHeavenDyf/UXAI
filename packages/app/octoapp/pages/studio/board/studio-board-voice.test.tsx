import { afterEach, beforeEach, expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"
import { emptyBoard, newBoardCard, type BoardCard, type BoardReference } from "@opencode-ai/core/studio-board"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "studio-board-voice-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.(svg|png)$/ }, (args) => ({ contents: `export default ${JSON.stringify(args.path)}`, loader: "js" }))
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid transform failed")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { StudioBoardComposer } = await import("./studio-board-composer")
const { LanguageProvider } = await import("@/context/language")
const { PlatformProvider } = await import("@/context/platform")

function LocalizedComposer(props: Parameters<typeof StudioBoardComposer>[0]) {
  const noop = () => {}
  return createComponent(PlatformProvider, {
    value: { platform: "web", openLink: noop, restart: async () => {}, back: noop, forward: noop, notify: async () => {} },
    get children() {
      return createComponent(LanguageProvider, {
        locale: "zh",
        get children() { return createComponent(StudioBoardComposer, props) },
      })
    },
  })
}

type Transcript = { type: "transcript"; sn: number; sentenceType: number; text: string }
const handlers = new Set<(event: Transcript) => void>()
const cleanups: (() => void)[] = []
const descriptors = {
  api: Object.getOwnPropertyDescriptor(window, "api"),
  audio: Object.getOwnPropertyDescriptor(globalThis, "AudioContext"),
  media: Object.getOwnPropertyDescriptor(navigator, "mediaDevices"),
}
beforeEach(() => {
  Object.defineProperty(window, "api", { configurable: true, value: {
    getMicAccess: async () => true,
    askMicAccess: async () => true,
    startAsr: async () => ({ ok: true }),
    feedAsrChunk: async () => {},
    finishAsr: async () => {},
    onAsrResult: (handler: (event: Transcript) => void) => {
      handlers.add(handler)
      return () => handlers.delete(handler)
    },
  } })
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
    getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
  } })
  Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: class {
    destination = {}
    createMediaStreamSource() { return { connect() {}, disconnect() {} } }
    createAnalyser() { return { fftSize: 512, connect() {}, disconnect() {}, getByteTimeDomainData() {} } }
    createScriptProcessor() { return { connect() {}, disconnect() {}, onaudioprocess: null } }
    createGain() { return { gain: { value: 0 }, connect() {}, disconnect() {} } }
    close() { return Promise.resolve() }
  } })
})
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  handlers.clear()
  if (descriptors.api) Object.defineProperty(window, "api", descriptors.api)
  if (!descriptors.api) Reflect.deleteProperty(window, "api")
  if (descriptors.audio) Object.defineProperty(globalThis, "AudioContext", descriptors.audio)
  if (!descriptors.audio) Reflect.deleteProperty(globalThis, "AudioContext")
  if (descriptors.media) Object.defineProperty(navigator, "mediaDevices", descriptors.media)
  if (!descriptors.media) Reflect.deleteProperty(navigator, "mediaDevices")
})

function setup(card = newBoardCard("card", "image"), mentions = false) {
  const [state, setState] = createStore({ card, hidden: false, blocked: false, mentions, sends: 0, menu: "" })
  const container = document.createElement("div")
  document.body.append(container)
  const references: BoardReference[] = [{ sourceID: "ref", generationID: "generation", mediaID: "media", title: "参考图", image: "https://example.test/ref.png", role: "reference" }]
  const noop = () => {}
  const dispose = render(() => createComponent(LocalizedComposer, {
    get card() { return state.card },
    document: emptyBoard(), references, anchor: { left: 0, top: 0, width: 554 },
    get hidden() { return state.hidden },
    get blocked() { return state.blocked },
    canGenerate: true, menusBlocked: false, demo: true,
    get menuTab() { return state.menu },
    get showMentionEntry() { return state.mentions },
    mediaURL: (value) => value,
    elements: { composer: noop, uploadInput: noop, dropdown: noop, menuButton: noop },
    onUpload: noop, onDropUpload: noop, onSwapFrames: noop, onPickUpload: noop, onRemoveReference: noop,
    onPrompt: (value, mentions) => setState("card", "draft", { prompt: value, mentions }),
    onTemplateInput: (field, value, mentions) => {
      setState("card", "draft", "styleTemplate", "input", field, value)
      setState("card", "draft", "styleTemplate", "mentions", (current) => ({ ...current, [field]: mentions }))
    },
    onMenuTab: (tab) => setState("menu", tab), onStyleModel: noop, onSetting: noop,
    onGenerate: () => setState("sends", (value) => value + 1), onRetryPermission: noop,
  }), container)
  cleanups.push(() => { dispose(); container.remove() })
  const mic = () => container.querySelector<HTMLButtonElement>('[data-action="prompt-voice"]')!
  const start = async () => {
    mic().click()
    await Bun.sleep(20)
    expect(mic().dataset.recording).toBe("true")
    expect(container.querySelector('[data-action="voice-wave"]')).not.toBeNull()
  }
  const emit = (text: string, sn = 1) => handlers.forEach((handler) => handler({ type: "transcript", sn, sentenceType: 1, text }))
  return { container, state, setState, mic, start, emit }
}

function template(recipe = false): BoardCard {
  return { ...newBoardCard("template", "image"), draft: { ...newBoardCard("template", "image").draft, styleTemplate: {
    definition: recipe
      ? { idx: 1, title: "配方", usage_instructions: "", example_images: [], template_type: "preset_recipe", play_description: "前【主体】后", fixed_reference_images: [], prompt_setting: "optional", reference_image_setting: "optional", reference_image_count: 3 }
      : { idx: 2, title: "水彩", usage_instructions: "", example_images: [], template_type: "extract_style", style_description: { overview: "水彩" }, prompt_setting: "optional", reference_image_setting: "optional", reference_image_count: 3 },
    input: { custom: "", mainPrompt: "", extraPrompt: "" },
  } } }
}

test.each(["image", "video"] as const)("%s card dictation replaces the selection and submission rejects late transcripts", async (kind) => {
  const card = newBoardCard("card", kind)
  card.draft.prompt = "前替换后"
  const value = setup(card)
  value.container.querySelector("textarea")!.setSelectionRange(1, 3)
  await value.start()
  value.emit("听写")
  expect(value.state.card.draft.prompt).toBe("前听写后")
  value.container.querySelector<HTMLButtonElement>(".studio-board-generate")!.click()
  expect(value.state.sends).toBe(1)
  expect(value.mic().dataset.recording).toBeUndefined()
  value.emit("迟到", 2)
  expect(value.state.card.draft.prompt).toBe("前听写后")
})

test("dictation preserves @ references and their saved identity", async () => {
  const value = setup(newBoardCard("card", "image"), true)
  value.container.querySelector<HTMLButtonElement>(".studio-composer-icon-at")!.click()
  value.container.querySelector(".studio-at-menu-item")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))
  await value.start()
  value.emit("听写")
  expect(value.state.card.draft.prompt).toContain("听写")
  expect(value.state.card.draft.mentions?.[0].mediaID).toBe("media")
  expect(value.container.querySelectorAll(".studio-composer-at-chip")).toHaveLength(1)
})

test.each([false, true])("template dictation follows the selected field (recipe=%s)", async (recipe) => {
  const value = setup(template(recipe))
  if (recipe) value.container.querySelector<HTMLElement>(".studio-composer-recipe-extra")!.focus()
  await value.start()
  value.emit("听写")
  expect(value.state.card.draft.styleTemplate?.input[recipe ? "extraPrompt" : "custom"]).toBe("听写")
  expect(value.state.card.draft.styleTemplate?.input.mainPrompt).toBe("")
})

test("unsupported templates disable dictation", () => {
  const card = template()
  card.draft.styleTemplate!.definition.prompt_setting = "not_supported"
  expect(setup(card).mic().disabled).toBe(true)
})

test("recipe dictation defaults to the main field and follows focus to the extra field", async () => {
  const value = setup(template(true))
  await value.start()
  value.emit("主体")
  value.container.querySelector<HTMLElement>(".studio-composer-recipe-extra")!.focus()
  value.emit("补充", 2)
  expect(value.state.card.draft.styleTemplate?.input).toMatchObject({ mainPrompt: "主体", extraPrompt: "补充" })
})

test("template dictation also works in the rich editor when references are enabled", async () => {
  const value = setup(template(), true)
  await value.start()
  value.emit("听写")
  expect(value.state.card.draft.styleTemplate?.input.custom).toBe("听写")
})

test.each(["hidden", "blocked", "card", "template"] as const)("changing %s stops dictation and rejects late transcripts", async (change) => {
  const value = setup()
  await value.start()
  if (change === "hidden" || change === "blocked") value.setState(change, true)
  if (change === "card") value.setState("card", newBoardCard("other", "image"))
  if (change === "template") value.setState("card", template())
  expect(value.mic().dataset.recording).toBeUndefined()
  value.emit("迟到")
  expect(value.state.card.draft.prompt).toBe("")
  expect(value.state.card.draft.styleTemplate?.input.custom ?? "").toBe("")
})
