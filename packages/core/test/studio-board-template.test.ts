import { copyBoardCards } from "../src/studio-board-edit"
import { expect, test } from "bun:test"
import {
  BoardDocument,
  BoardSnapshot,
  boardEdgeError,
  boardGenerationError,
  boardReferenceCapacityError,
  boardClearsLegacyReferences,
  boardReferenceSlots,
  boardDraftReferences,
  emptyBoard,
  newBoardCard,
  recoverBoardDraft,
} from "../src/studio-board"
import { boardTemplateContent, boardTemplateReferenceLimit, changeBoardTemplate } from "../src/studio-board-template"
import {
  effectiveStyleTemplate,
  restoreStyleTemplateUsage,
  styleTemplatePromptPayload,
  supportsStyleTemplate,
  type StudioTemplateDefinition,
} from "../src/studio-style-template"

const style: StudioTemplateDefinition = {
  idx: 1,
  title: "水彩",
  usage_instructions: "描述主体",
  example_images: [],
  template_type: "extract_style",
  style_description: { overview: "水彩", color: "蓝色" },
  prompt_setting: "optional",
  reference_image_setting: "optional",
  reference_image_count: 3,
}
const recipe: StudioTemplateDefinition = {
  ...style,
  idx: 2,
  template_type: "preset_recipe",
  play_description: "前缀【主体】后缀",
  fixed_reference_images: [{ url: "https://example.test/fixed.png" }],
}
const reference = {
  sourceID: "upload:ref",
  generationID: "",
  mediaID: "ref",
  title: "参考.png",
  image: "ref.png",
  role: "reference" as const,
}

test("template reference limits include empty upstream slots and model changes retain only available capacity", () => {
  const sources = Array.from({ length: 4 }, (_, index) => newBoardCard(`source-${index}`, "image"))
  const target = newBoardCard("target", "image")
  target.draft.settings.styleModel = "seedream-5-pro"
  target.draft.styleTemplate = { definition: { ...style, reference_image_count: 2 }, input: { custom: "", mainPrompt: "", extraPrompt: "" } }
  const document = BoardDocument.parse({ ...emptyBoard(), cards: [...sources, target], draftEdges:
    sources.slice(0, 2).map((source, index) => ({ id: `edge-${index}`, sourceID: source.id, targetID: target.id, role: "reference" })) })
  expect(boardEdgeError(document, sources[2].id, target.id)).toBe("参考图数量超过当前模板上限")
  const changed = changeBoardTemplate(document, target.id, [], { ...style, reference_image_count: 1 })
  expect(boardReferenceSlots(changed, target.id, boardDraftReferences(changed, target.id, () => undefined))).toHaveLength(1)
  expect(changed.draftEdges).toHaveLength(1)
  expect(changed.cards).toHaveLength(5)
})

test.each(["seedream-5-pro", "Seedream 5.0 Pro", "qwen", "Qwen-Image", "千问"])(
  "template support recognizes %s",
  (model) => {
    expect(supportsStyleTemplate(model)).toBe(true)
  },
)
test.each(["bd-icon", "portrait", "unknown", ""])("template support excludes %s", (model) => {
  expect(supportsStyleTemplate(model)).toBe(false)
})

test("card template drafts survive parsing, stay isolated and clear when switching to unsupported models", () => {
  const card = newBoardCard("a", "image")
  card.draft.prompt = "小猫"
  card.draft.assets = [{ id: "ref", name: "参考.png", url: "ref.png", role: "reference" }]
  const document = changeBoardTemplate(
    { ...emptyBoard(), cards: [card, newBoardCard("b", "image")] },
    "a",
    [reference],
    style,
  )
  expect(document.cards[0].draft.styleTemplate?.input.custom).toBe("小猫")
  expect(document.cards[1].draft.styleTemplate).toBeUndefined()
  const restored = BoardDocument.parse(JSON.parse(JSON.stringify(document)))
  const qwen = changeBoardTemplate(restored, "a", [reference], undefined, "qwen")
  expect(qwen.cards[0].draft.styleTemplate).toEqual(restored.cards[0].draft.styleTemplate)
  const cleared = changeBoardTemplate(qwen, "a", [reference], undefined, "bd-icon")
  expect(cleared.cards[0].draft).toMatchObject({
    prompt: "",
    assets: [],
    mentions: [],
    settings: { styleModel: "bd-icon" },
  })
  expect(cleared.cards[0].draft.styleTemplate).toBeUndefined()
  expect(changeBoardTemplate(cleared, "a", [], undefined, "qwen").cards[0].draft.styleTemplate).toBeUndefined()
})

test("unsupported references are cleared with input edges without deleting upstream cards", () => {
  const document = {
    ...emptyBoard(),
    cards: [newBoardCard("source", "image"), newBoardCard("target", "image")],
    draftEdges: [{ id: "edge", sourceID: "source", targetID: "target", role: "reference" as const }],
  }
  expect(changeBoardTemplate(document, "target", [], style).draftEdges).toHaveLength(1)
  const updated = changeBoardTemplate(document, "target", [{ ...reference, sourceID: "source" }], {
    ...style,
    reference_image_setting: "not_supported",
    reference_image_count: 0,
  })
  expect(updated.cards).toHaveLength(2)
  expect(updated.draftEdges).toEqual([])
  expect(boardTemplateReferenceLimit(updated.cards[1].draft)).toBe(0)
  expect(boardEdgeError(updated, "source", "target")).toContain("不支持参考图")
})

test.each([0, 1, 3])("unsupported templates have zero capacity even when reference_image_count is %s", (count) => {
  const target = newBoardCard("target", "image")
  target.draft.settings.styleModel = "seedream-5-pro"
  target.draft.styleTemplate = { definition: { ...style, reference_image_setting: "not_supported", reference_image_count: count },
    input: { custom: "", mainPrompt: "", extraPrompt: "" } }
  target.draft.assets = [{ id: "ref", name: "参考.png", url: "ref.png", role: "reference" }]
  const before = BoardDocument.parse({ ...emptyBoard(), cards: [target] })
  expect(boardTemplateReferenceLimit(target.draft)).toBe(0)
  expect(boardReferenceCapacityError(before, target.id)).toBe("参考图数量超过当前模板上限")
  expect(boardReferenceCapacityError(before, target.id, before)).toBeUndefined()
  const cleaned = changeBoardTemplate(before, target.id, [reference], target.draft.styleTemplate.definition)
  expect(cleaned.cards[0].draft.assets).toHaveLength(0)
  expect(boardClearsLegacyReferences(before, cleaned)).toBe(true)
  expect(boardReferenceCapacityError(before, target.id, cleaned)).toBe("参考图数量超过当前模板上限")
  const recovered = recoverBoardDraft(cleaned, before)
  expect(recovered.cards[0].draft.assets).toHaveLength(0)
  expect(boardReferenceCapacityError(recovered, target.id, cleaned)).toBeUndefined()
})

test("style input whitespace is preserved, effective presets apply only to the usage and empty optional input can submit", () => {
  const usage = {
    definition: style,
    input: { custom: "猫 ", mainPrompt: "", extraPrompt: "" },
    descriptionDraft: { overview: "铅笔" },
  }
  expect(boardTemplateContent(usage, []).input.custom).toBe("猫 ")
  expect(boardTemplateContent(usage, []).prompt).toBe('猫{"overview":"铅笔"}')
  expect(style.template_type === "extract_style" && style.style_description.overview).toBe("水彩")
  const snapshot = BoardSnapshot.parse({
    prompt: "",
    settings: newBoardCard("a", "image").draft.settings,
    references: [],
    styleTemplate: { ...usage, input: { custom: "", mainPrompt: "", extraPrompt: "" } },
  })
  expect(boardGenerationError("image", snapshot)).toBeUndefined()
  expect(
    boardGenerationError("image", { ...snapshot, settings: { ...snapshot.settings, styleModel: "bd-icon" } }),
  ).toContain("不支持风格模板")
  expect(boardGenerationError("video", snapshot)).toContain("不支持风格模板")
})

test("recipe dual inputs resolve reference identity before prefixing, enforce total image limits and restore from payload", () => {
  const usage = {
    definition: recipe,
    input: { custom: "", mainPrompt: "@参考\u200B", extraPrompt: "补充" },
    mentions: { mainPrompt: [{ ...reference, start: 0, end: 4 }] },
  }
  const value = boardTemplateContent(usage, [reference], true)
  expect(value.prompt).toBe("前缀@参考\u200B后缀补充")
  const draft = {
    ...newBoardCard("a", "image").draft,
    settings: { ...newBoardCard("a", "image").draft.settings, styleModel: "qwen" },
    styleTemplate: usage,
  }
  expect(boardTemplateReferenceLimit(draft)).toBe(2)
  const snapshot = BoardSnapshot.parse({
    prompt: value.prompt,
    settings: draft.settings,
    references: [reference, { ...reference, mediaID: "2" }, { ...reference, mediaID: "3" }],
    styleTemplate: usage,
  })
  expect(boardGenerationError("image", snapshot)).toContain("最多支持 3 张")
  const restored = restoreStyleTemplateUsage({
    input: {
      board: { snapshot },
      extra: {
        template: {
          id: recipe.idx,
          prompt: styleTemplatePromptPayload(effectiveStyleTemplate(usage), value.submissionInput),
        },
      },
    },
  })
  expect(restored?.input).toEqual(value.submissionInput)
  expect(boardTemplateContent(restored!, [reference]).prompt).toBe(value.prompt)
})

test("template detail restores an input whose board snapshot has no template", () => {
  const restored = restoreStyleTemplateUsage({ input: {
    board: { snapshot: {} },
    extra: { template: { id: style.idx, prompt: { custom: "猫", overview: "水彩" } } },
  } }, style)
  expect(restored?.definition).toEqual(style)
  expect(restored?.input.custom).toBe("猫")
})

test("required inputs and fixed user reference counts are enforced independently of built-in recipe images", () => {
  const card = newBoardCard("a", "image")
  const usage = {
    definition: {
      ...recipe,
      prompt_setting: "required" as const,
      reference_image_setting: "fixed" as const,
      reference_image_count: 1,
    },
    input: { custom: "", mainPrompt: "", extraPrompt: "" },
  }
  const snapshot = BoardSnapshot.parse({
    prompt: "前缀后缀",
    settings: card.draft.settings,
    references: [],
    styleTemplate: usage,
  })
  expect(boardGenerationError("image", snapshot)).toBe("请输入提示词。")
  snapshot.styleTemplate!.input.extraPrompt = "主体"
  expect(boardGenerationError("image", snapshot)).toBe("请上传 1 张参考图。")
  snapshot.references.push(reference)
  expect(boardGenerationError("image", snapshot)).toBeUndefined()
})

test("copying template cards remaps each recipe input reference identity", () => {
  const source = newBoardCard("source", "image")
  const target = newBoardCard("target", "image")
  target.draft.styleTemplate = {
    definition: recipe,
    input: { custom: "", mainPrompt: "@参考\u200B", extraPrompt: "@参考\u200B" },
    mentions: {
      mainPrompt: [{ ...reference, sourceID: source.id, start: 0, end: 4 }],
      extraPrompt: [{ ...reference, sourceID: source.id, start: 0, end: 4 }],
    },
  }
  const copied = copyBoardCards(
    {
      ...emptyBoard(),
      cards: [source, target],
      draftEdges: [{ id: "edge", sourceID: source.id, targetID: target.id, role: "reference" }],
    },
    [source.id, target.id],
    { x: 0, y: 0 },
  )
  expect(copied.cards[1].draft.styleTemplate?.mentions?.mainPrompt?.[0].sourceID).toBe(copied.cards[0].id)
  expect(copied.cards[1].draft.styleTemplate?.mentions?.extraPrompt?.[0].sourceID).toBe(copied.cards[0].id)
})

test.each(["custom", "mainPrompt", "extraPrompt"] as const)(
  "Qwen model switches replace bound template mentions with plain names in %s",
  (field) => {
    const card = newBoardCard("bound-template", "image")
    const prompt = "中文🙂 @参考图1\u200B / @参考图1\u200B user@example.com @literal"
    const plain = "中文🙂 参考图1 / 参考图1 user@example.com @literal"
    const ref = { ...reference, title: "参考图1.png" }
    const mentions = [prompt.indexOf("@参考图1"), prompt.lastIndexOf("@参考图1")].map((start) => ({
      ...ref,
      start,
      end: start + "@参考图1\u200B".length,
    }))
    card.draft.assets = [{ id: ref.mediaID, name: ref.title, url: ref.image, role: "reference" }]
    card.draft.styleTemplate = {
      definition: field === "custom" ? style : recipe,
      input: { custom: "", mainPrompt: "", extraPrompt: "", [field]: prompt },
      mentions: { [field]: mentions },
      descriptionDraft: field === "custom" ? { overview: "临时风格" } : undefined,
    }
    card.draft.prompt = card.draft.styleTemplate.input.custom
    card.draft.mentions = card.draft.styleTemplate.mentions?.custom
    const document = { ...emptyBoard(), cards: [card] }
    expect(
      changeBoardTemplate(document, card.id, [ref], undefined, "seedream-5-pro").cards[0].draft.styleTemplate,
    ).toEqual(card.draft.styleTemplate)
    const changed = changeBoardTemplate(document, card.id, [ref], undefined, "千问").cards[0]
    expect(changed.draft.styleTemplate?.input[field]).toBe(plain)
    expect(changed.draft.styleTemplate?.mentions).toEqual({ custom: [], mainPrompt: [], extraPrompt: [] })
    expect(changed.draft.prompt).toBe(field === "custom" ? plain : "")
    expect(changed.draft.mentions).toEqual([])
    expect(changed.draft.assets).toEqual(card.draft.assets)
    expect(changed.draft.styleTemplate?.definition).toEqual(card.draft.styleTemplate.definition)
    expect(changed.draft.styleTemplate?.descriptionDraft).toEqual(card.draft.styleTemplate.descriptionDraft)
    expect(boardTemplateContent(changed.draft.styleTemplate!, [ref], true).input[field]).toBe(plain)
    expect(card.draft.styleTemplate.input[field]).toBe(prompt)
  },
)
