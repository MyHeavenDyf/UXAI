import { STUDIO_OUTPAINT_PROMPT } from "../src/studio-outpaint"
import { expect, test } from "bun:test"
import { STUDIO_STYLE_MODEL_CONFIG, defaultStudioStyleModel } from "../src/studio/model-availability"
import {
  BoardDocument,
  BoardSnapshot,
  BOARD_UPSCALE_PROMPT,
  BOARD_CUTOUT_PROMPT,
  boardEdgeError,
  boardSavedEdgeError,
  boardReferenceCapacityError,
  boardDraftReferences,
  boardReferenceSlots,
  changeBoardVideoInputMode,
  boardFrameSourceCount,
  boardGenerationError,
  uniqueBoardReferences,
  emptyBoard,
  newBoardCard,
  recoverBoardDraft,
  boardImageUploadError,
} from "../src/studio-board"
import { copyBoardCards, boardEdit, undoBoardEdit } from "../src/studio-board-edit"

test.each(["image", "video"] as const)("legacy over-capacity %s edges survive edits and recovery while new edges remain limited", (kind) => {
  const sources = Array.from({ length: 6 }, (_, index) => newBoardCard(`source-${index}`, "image"))
  const target = newBoardCard("target", kind)
  target.draft.settings.styleModel = "seedream-5-pro"
  target.draft.settings.videoInputMode = "multi-reference"
  const original = BoardDocument.parse({ ...emptyBoard(), cards: [...sources, target], draftEdges:
    sources.slice(0, 5).map((source, index) => ({ id: `edge-${index}`, sourceID: source.id, targetID: target.id, role: "reference" })) })
  const edited = BoardDocument.parse(original)
  edited.cards.at(-1)!.position.x = 400
  expect(edited.draftEdges.map((edge) => boardSavedEdgeError(edited, edge, original.draftEdges)))
    .toEqual(Array(5).fill(undefined))
  expect(recoverBoardDraft(original, edited).draftEdges).toEqual(original.draftEdges)
  expect(boardReferenceCapacityError(edited, target.id, original)).toBeUndefined()
  expect(boardReferenceCapacityError(edited, target.id)).toBe("参考图数量超过当前模型上限")
  const uploaded = BoardDocument.parse(edited)
  uploaded.cards.at(-1)!.draft.assets.push({ id: "added-upload", name: "added.png", url: "/added.png", role: "reference" })
  expect(boardReferenceCapacityError(uploaded, target.id, original)).toBe("参考图数量超过当前模型上限")
  expect(boardReferenceCapacityError(uploaded, target.id, uploaded)).toBeUndefined()
  const fixed = BoardDocument.parse(edited)
  fixed.cards.at(-1)!.draft.references = [{ sourceID: "fixed", generationID: "g", mediaID: "m", title: "固定参考",
    image: "/fixed.png", role: "reference" }]
  expect(boardReferenceCapacityError(fixed, target.id, original)).toBe("参考图数量超过当前模型上限")
  expect(boardReferenceCapacityError(fixed, target.id, fixed)).toBeUndefined()
  expect(undoBoardEdit(edited, boardEdit(original, edited)).draftEdges).toEqual(original.draftEdges)
  expect(boardEdgeError(edited, sources[5].id, target.id)).toBe("参考图数量超过当前模型上限")
  const added = { ...edited, draftEdges: [...edited.draftEdges,
    { id: "added", sourceID: sources[5].id, targetID: target.id, role: "reference" as const }] }
  expect(boardSavedEdgeError(added, added.draftEdges.at(-1)!, original.draftEdges)).toBe("参考图数量超过当前模型上限")
  expect(recoverBoardDraft(original, added).draftEdges).toEqual(original.draftEdges)
  const removed = { ...edited, draftEdges: edited.draftEdges.slice(1) }
  expect(removed.draftEdges.every((edge) => !boardSavedEdgeError(removed, edge, original.draftEdges))).toBe(true)
  expect(boardSavedEdgeError(edited, edited.draftEdges[0], removed.draftEdges)).toBe("参考图数量超过当前模型上限")
  const rebound = { ...edited, draftEdges: edited.draftEdges.map((edge, index) => index ? edge : { ...edge, sourceID: sources[5].id }) }
  expect(boardSavedEdgeError(rebound, rebound.draftEdges[0], original.draftEdges)).toBe("参考图数量超过当前模型上限")
  const cyclic = { ...edited, draftEdges: [...edited.draftEdges,
    { id: "cycle", sourceID: target.id, targetID: sources[0].id, role: "reference" as const }] }
  expect(boardSavedEdgeError(cyclic, cyclic.draftEdges[0], original.draftEdges)).toBe("不能创建循环连接")
})

test.each(["image", "video"] as const)("empty %s reference connections count towards capacity and resolve without duplicate slots", (kind) => {
  const sources = Array.from({ length: 5 }, (_, index) => newBoardCard(`source-${index}`, "image"))
  const target = newBoardCard("target", kind)
  target.draft.settings.styleModel = "seedream-5-pro"
  target.draft.settings.videoInputMode = "multi-reference"
  target.draft.assets = [{ id: "uploaded", name: "uploaded.png", url: "/uploaded.png", role: "reference" }]
  const document = BoardDocument.parse({ ...emptyBoard(), cards: [...sources, target], draftEdges:
    sources.slice(0, 3).map((source, index) => ({ id: `edge-${index}`, sourceID: source.id, targetID: target.id, role: "reference" })) })
  expect(boardReferenceSlots(document, target.id, boardDraftReferences(document, target.id, () => undefined))).toHaveLength(4)
  expect(boardEdgeError(document, sources[3].id, target.id)).toBe("参考图数量超过当前模型上限")
  document.cards[0].cover = { generationID: "success", mediaID: "image" }
  const ready = boardDraftReferences(document, target.id, (source) => source?.id === sources[0].id ? "/success.png" : undefined)
  const slots = boardReferenceSlots(document, target.id, ready)
  expect(ready).toHaveLength(2)
  expect(slots).toHaveLength(4)
  expect(slots.filter((slot) => "pending" in slot)).toHaveLength(2)
  expect(boardEdgeError(document, sources[3].id, target.id)).toBe("参考图数量超过当前模型上限")
  document.draftEdges = document.draftEdges.slice(1)
  expect(boardEdgeError(document, sources[3].id, target.id)).toBeUndefined()
})

test.each(["firstFrame", "lastFrame"] as const)("a %s connection prevents a second connection between the same cards on another port", (role) => {
  const source = newBoardCard("source", "image")
  const other = newBoardCard("other", "image")
  const target = newBoardCard("target", "video")
  target.draft.settings.videoInputMode = "first-last-frame"
  const document = BoardDocument.parse({ ...emptyBoard(), cards: [source, other, target],
    draftEdges: [{ id: "existing", sourceID: source.id, targetID: target.id, role }] })
  const next = role === "firstFrame" ? "lastFrame" : "firstFrame"
  expect(boardEdgeError(document, source.id, target.id, next)).toBe("参考连接已存在")
  expect(boardEdgeError(document, other.id, target.id, next)).toBeUndefined()
  document.cards[2].draft.settings.videoInputMode = "multi-reference"
  expect(boardEdgeError(document, source.id, target.id, "reference")).toBe("参考连接已存在")
  expect(boardEdgeError(document, other.id, target.id, "reference")).toBeUndefined()
})

test.each([false, true])("video mode changes convert slots in order and drop excess edges (pending: %s)", (pending) => {
  const sources = Array.from({ length: 4 }, (_, index) => {
    const card = newBoardCard(`source-${index}`, "image")
    if (!pending) card.uploadedImage = { id: `image-${index}`, name: `${index}.png`, url: `/${index}.png`, mime: "image/png", width: 300, height: 300 }
    return card
  })
  const target = newBoardCard("target", "video")
  target.draft.settings.videoInputMode = "multi-reference"
  const document = BoardDocument.parse({ ...emptyBoard(), cards: [...sources, target], draftEdges:
    sources.map((source, index) => ({ id: `edge-${index}`, sourceID: source.id, targetID: target.id, role: "reference" })) })
  const frames = changeBoardVideoInputMode(document, target.id, "first-last-frame", boardDraftReferences(document, target.id, (source) => source?.uploadedImage?.url))
  expect(frames.draftEdges.map((edge) => [edge.id, edge.role])).toEqual([["edge-0", "firstFrame"], ["edge-1", "lastFrame"]])
  expect(boardReferenceSlots(frames, target.id, boardDraftReferences(frames, target.id, (source) => source?.uploadedImage?.url))).toHaveLength(2)
  const multi = changeBoardVideoInputMode(frames, target.id, "multi-reference", boardDraftReferences(frames, target.id, (source) => source?.uploadedImage?.url))
  expect(multi.draftEdges.map((edge) => [edge.id, edge.role])).toEqual([["edge-0", "reference"], ["edge-1", "reference"]])
  expect(multi.cards).toHaveLength(5)
  expect(undoBoardEdit(frames, boardEdit(document, frames))).toEqual(document)
  expect(document.draftEdges).toHaveLength(4)
})

test("video mode conversion treats uploads, pinned references and pending edges as one capacity", () => {
  const source = newBoardCard("source", "image")
  const target = newBoardCard("target", "video")
  target.draft.settings.videoInputMode = "multi-reference"
  target.draft.references = [{ sourceID: "historical", generationID: "old", mediaID: "image", title: "历史图片", image: "/old.png", role: "reference" }]
  target.draft.assets = [{ id: "upload", name: "upload.png", url: "/upload.png", role: "reference" }]
  const document = BoardDocument.parse({ ...emptyBoard(), cards: [source, target],
    draftEdges: [{ id: "pending", sourceID: source.id, targetID: target.id, role: "reference" }] })
  const frames = changeBoardVideoInputMode(document, target.id, "first-last-frame", boardDraftReferences(document, target.id, () => undefined))
  expect(frames.cards[1].draft.references?.map((ref) => ref.role)).toEqual(["firstFrame"])
  expect(frames.cards[1].draft.assets.map((asset) => asset.role)).toEqual(["lastFrame"])
  expect(frames.draftEdges).toHaveLength(0)
})

test("a pinned frame converts its stored edge and reference roles without changing media provenance", () => {
  const source = newBoardCard("source", "image")
  const target = newBoardCard("target", "video")
  target.draft.settings.videoInputMode = "first-last-frame"
  const reference = { sourceID: source.id, generationID: "old", mediaID: "image", title: "固定首帧", image: "/old.png", role: "firstFrame" as const }
  const document = BoardDocument.parse({ ...emptyBoard(), cards: [source, target],
    draftEdges: [{ id: "pinned", sourceID: source.id, targetID: target.id, role: "firstFrame", reference }] })
  const multi = changeBoardVideoInputMode(document, target.id, "multi-reference", boardDraftReferences(document, target.id, () => undefined))
  expect(multi.draftEdges[0]).toMatchObject({ id: "pinned", role: "reference", reference: { ...reference, role: "reference" } })
  expect(changeBoardVideoInputMode(multi, target.id, "first-last-frame", boardDraftReferences(multi, target.id, () => undefined)).draftEdges).toEqual(document.draftEdges)
})

test("video conversion discards legacy inactive uploads and never resurrects hidden material", () => {
  const target = newBoardCard("target", "video")
  target.draft.settings.videoInputMode = "first-last-frame"
  target.draft.assets = [
    { id: "first", name: "first.png", url: "/first.png", role: "firstFrame" },
    ...Array.from({ length: 4 }, (_, index) => ({ id: String(index), name: `${index}.png`, url: `/${index}.png`, role: "reference" as const })),
  ]
  const document = BoardDocument.parse({ ...emptyBoard(), cards: [target] })
  const multi = changeBoardVideoInputMode(document, target.id, "multi-reference", boardDraftReferences(document, target.id, () => undefined))
  expect(multi.cards[0].draft.assets.map((asset) => [asset.id, asset.role])).toEqual([["first", "reference"]])
  expect(changeBoardVideoInputMode(multi, target.id, "first-last-frame", boardDraftReferences(multi, target.id, () => undefined)).cards[0].draft.assets).toEqual([target.draft.assets[0]])
})

test("legacy material continuation survives parsing, recovery, copying, archives and undo", () => {
  const card = newBoardCard("legacy", "image")
  card.continuation = { prompt: "尚未发送的续创 @参考图2", settings: card.draft.settings,
    assets: [{ id: "ref", name: "ref.png", url: ".octo/session/uploads/ref.png", role: "reference" }] }
  const before = BoardDocument.parse({ ...emptyBoard(), cards: [card],
    archivedCards: [{ token: crypto.randomUUID(), card }] })
  expect(before.cards[0].continuation).toEqual(card.continuation)
  expect(before.archivedCards[0].card.continuation).toEqual(card.continuation)
  expect(recoverBoardDraft(before, { ...before, cards: [{ ...card, continuation: undefined }] }).cards[0].continuation).toEqual(card.continuation)
  expect(copyBoardCards(before, [card.id], { x: 10, y: 20 }).cards[0].continuation).toEqual(card.continuation)
  const after = { ...before, cards: [{ ...card, continuation: undefined }] }
  expect(undoBoardEdit(after, boardEdit(before, after)).cards[0].continuation).toEqual(card.continuation)
})

test("board image uploads allow ten files and reject excess, unsupported, empty or oversized files", () => {
  const files = Array.from({ length: 10 }, () => ({ type: "image/png", size: 10 * 1024 * 1024 }))
  expect(boardImageUploadError(files, 490)).toBeUndefined()
  expect(boardImageUploadError([...files, files[0]], 0)).toContain("一次最多上传 10 张")
  expect(boardImageUploadError(files, 491)).toContain("500 张")
  expect(boardImageUploadError([{ type: "video/mp4", size: 100 }], 0)).toContain("PNG、JPG 或 WebP")
  expect(boardImageUploadError([{ type: "image/png", size: 0 }], 0)).toBeDefined()
  expect(boardImageUploadError([{ type: "image/jpeg", size: 10 * 1024 * 1024 + 1 }], 0)).toBeDefined()
})

test("uploaded cards round-trip, recover and supply references without generated media", () => {
  const source = newBoardCard("uploaded", "image")
  source.uploadedImage = { id: "local-image", name: "photo.png", url: ".octo/session/uploads/photo.png",
    mime: "image/png", width: 1200, height: 800 }
  const target = newBoardCard("target", "image")
  const document = { ...emptyBoard(), cards: [source, target],
    draftEdges: [{ id: "reference", sourceID: source.id, targetID: target.id, role: "reference" as const }] }
  expect(BoardDocument.parse(JSON.parse(JSON.stringify(document)))).toEqual(document)
  expect(recoverBoardDraft(emptyBoard(), document).cards[0]).toEqual(source)
  expect(boardEdgeError({ ...document, draftEdges: [] }, source.id, target.id)).toBeUndefined()
  expect(boardDraftReferences(document, target.id, (card) => card?.uploadedImage?.url)).toEqual([{
    sourceID: source.id, generationID: "", mediaID: "local-image", title: source.title,
    image: source.uploadedImage.url, role: "reference",
  }])
  target.cover = { generationID: "task", mediaID: "generated" }
  expect(boardEdgeError({ ...document, draftEdges: [] }, target.id, source.id)).toBe("上传图片卡片不接受输入连线")
})

test.each([0.02, 0.1, 0.35, 1, 1.8, 2, 8, 30])("board documents preserve zoom %s", (zoom) => {
  const document = { ...emptyBoard(), viewport: { x: 320, y: -160, zoom } }
  expect(BoardDocument.parse(JSON.parse(JSON.stringify(document)))).toEqual(document)
})

test.each([0.019, 30.001, NaN, Infinity, -Infinity])("board documents reject zoom %s", (zoom) => {
  expect(BoardDocument.safeParse({ ...emptyBoard(), viewport: { x: 0, y: 0, zoom } }).success).toBe(false)
})

test.each([
  { model: "seedream-5-pro", limit: 4 },
  { model: "qwen", limit: 3 },
  { model: "portrait", limit: 1 },
])("$model permits references up to its limit and rejects an additional image", ({ model, limit }) => {
  const snapshot = BoardSnapshot.parse({
    prompt: "生成图片",
    settings: { styleModel: model },
    references: Array.from({ length: limit }, (_, index) => ({
      sourceID: `source-${index}`,
      generationID: "task",
      mediaID: `image-${index}`,
      title: "参考图",
      image: `https://example.test/${index}.png`,
    })),
  })
  expect(boardGenerationError("image", snapshot)).toBeUndefined()
  snapshot.references.push({ ...snapshot.references[0], mediaID: "extra", image: "https://example.test/extra.png" })
  expect(boardGenerationError("image", snapshot)).toBe("参考图数量超过模型上限")
})

test("new cards follow the active configuration while retired drafts remain readable", () => {
  const retired = BoardSnapshot.parse({ prompt: "旧任务", settings: { styleModel: "seedream-5-lite" }, references: [] })
  expect(retired.settings.styleModel).toBe("seedream-5-lite")
  expect(boardGenerationError("image", retired)).toContain("模型已下架或不可用")
  expect(boardGenerationError("video", retired)).toBeUndefined()
  const model = STUDIO_STYLE_MODEL_CONFIG.shift()!
  try {
    expect(newBoardCard("new", "image").draft.settings.styleModel).toBe(defaultStudioStyleModel())
    expect(newBoardCard("new", "image").draft.settings.styleModel).not.toBe(model.id)
    expect(
      STUDIO_STYLE_MODEL_CONFIG.find((model) => model.id === defaultStudioStyleModel(false))
        ?.requiresSeedreamPermission,
    ).not.toBe(true)
    expect(
      boardGenerationError("image", { ...retired, settings: { ...retired.settings, styleModel: model.id } }),
    ).toContain("模型已下架或不可用")
  } finally {
    STUDIO_STYLE_MODEL_CONFIG.unshift(model)
  }
})

test("video frame and 4K rules allow valid snapshots and keep image rules independent", () => {
  const snapshot = BoardSnapshot.parse({
    prompt: "镜头缓慢推进",
    settings: {},
    references: [
      {
        sourceID: "source",
        generationID: "task",
        mediaID: "image",
        title: "尾帧",
        image: "https://example.test/last.png",
        role: "lastFrame",
      },
    ],
  })
  expect(boardGenerationError("video", snapshot)).toBe("请先添加首帧图片")
  snapshot.references.push({ ...snapshot.references[0], mediaID: "first", role: "firstFrame" })
  expect(boardGenerationError("video", snapshot)).toBeUndefined()
  snapshot.settings.quality = "4k"
  snapshot.settings.count = 2
  expect(boardGenerationError("video", snapshot)).toBe("4K 视频仅支持一次生成一份")
  expect(boardGenerationError("image", { ...snapshot, references: [] })).toBeUndefined()
  snapshot.settings.count = 1
  expect(boardGenerationError("video", snapshot)).toBeUndefined()
  // Videos may send without a prompt when they carry frames/references; images still require one.
  expect(boardGenerationError("video", { ...snapshot, prompt: "  " })).toBeUndefined()
  expect(boardGenerationError("image", { ...snapshot, prompt: "  ", references: [] })).toBe("请输入提示词")
})

test("draft references preserve distinct sources sharing a URL and leave unavailable media handling to the caller", () => {
  const source = newBoardCard("source", "image")
  source.cover = { generationID: "task", mediaID: "image" }
  const target = newBoardCard("target", "video")
  target.draft.assets = [
    { id: "same", name: "same.png", url: "https://example.test/source.png", role: "reference" },
    { id: "frame", name: "frame.png", url: "https://example.test/source.png", role: "firstFrame" },
  ]
  const document = {
    ...emptyBoard(),
    cards: [source, target],
    draftEdges: [{ id: "edge", sourceID: source.id, targetID: target.id, role: "reference" as const }],
  }
  const references = boardDraftReferences(document, target.id, () => "https://example.test/source.png")
  expect(references).toEqual([
    {
      sourceID: source.id,
      generationID: "task",
      mediaID: "image",
      title: source.title,
      image: "https://example.test/source.png",
      role: "reference",
    },
    {
      sourceID: "upload:same",
      generationID: "",
      mediaID: "same",
      title: "same.png",
      image: "https://example.test/source.png",
      role: "reference",
    },
    {
      sourceID: "upload:frame",
      generationID: "",
      mediaID: "frame",
      title: "frame.png",
      image: "https://example.test/source.png",
      role: "firstFrame",
    },
  ])
  expect(boardDraftReferences(document, target.id, () => undefined).map((ref) => ref.sourceID)).toEqual([
    "upload:same",
    "upload:frame",
  ])
  expect(() =>
    boardDraftReferences(document, target.id, () => {
      throw new Error("引用媒体不可用")
    }),
  ).toThrow("引用媒体不可用")
  source.cover.mediaID = "new-image"
  expect(references[0].mediaID).toBe("image")
})

test("reference identity includes source, generation, media and role rather than image URL", () => {
  const reference = {
    sourceID: "a",
    generationID: "task",
    mediaID: "image",
    title: "图片",
    image: "/same.png",
    role: "reference" as const,
  }
  const references = [
    reference,
    { ...reference, sourceID: "b" },
    { ...reference, generationID: "other-task" },
    { ...reference, mediaID: "other-image" },
    { ...reference, role: "firstFrame" as const },
  ]
  expect(uniqueBoardReferences([...references, { ...reference, image: "/refreshed-url.png" }])).toEqual(references)
})

test("video input modes keep inactive material but freeze only active references", () => {
  const card = newBoardCard("video", "video")
  card.draft.settings.videoInputMode = "multi-reference"
  card.draft.assets = [
    { id: "multi", name: "multi.png", url: "/multi.png", role: "reference" },
    { id: "frame", name: "frame.png", url: "/frame.png", role: "firstFrame" },
  ]
  const document = {
    ...emptyBoard(),
    cards: [card],
    draftEdges: [{ id: "inactive", sourceID: "missing", targetID: card.id, role: "lastFrame" as const }],
  }
  expect(
    boardDraftReferences(document, card.id, () => {
      throw new Error("inactive source read")
    }),
  ).toMatchObject([{ role: "reference", image: "/multi.png" }])
  card.draft.settings.videoInputMode = "first-last-frame"
  document.draftEdges = []
  expect(boardDraftReferences(document, card.id, () => undefined)).toMatchObject([
    { role: "firstFrame", image: "/frame.png" },
  ])
  expect(card.draft.assets).toHaveLength(2)
  delete card.draft.settings.videoInputMode
  expect(boardDraftReferences(document, card.id, () => undefined)).toHaveLength(2)
})

test("video references use their own limit and reject material from the wrong mode", () => {
  const snapshot = BoardSnapshot.parse({
    prompt: "视频",
    settings: { styleModel: "portrait", videoInputMode: "multi-reference" },
    references: Array.from({ length: 4 }, (_, index) => ({
      sourceID: `s${index}`,
      generationID: "",
      mediaID: `${index}`,
      title: "参考",
      image: `/image-${index}.png`,
      role: "reference",
    })),
  })
  expect(boardGenerationError("video", snapshot)).toBeUndefined()
  expect(
    boardGenerationError("video", {
      ...snapshot,
      references: [...snapshot.references, { ...snapshot.references[0], image: "/extra.png" }],
    }),
  ).toBe("参考图数量超过模型上限")
  snapshot.settings.videoInputMode = "first-last-frame"
  expect(boardGenerationError("video", snapshot)).toBe("参考图与当前视频输入模式不匹配")
  const frame = { ...snapshot.references[0], role: "firstFrame" as const }
  expect(boardGenerationError("video", { ...snapshot, references: [frame, { ...frame, image: "/second.png" }] })).toBe(
    "每个首尾帧槽位仅支持一张图片",
  )
})

test.each(["image.upscale", "image.cutout", "image.inpaint", "image.outpaint"] as const)("%s provenance survives parsing and recovery without becoming a live reference", (capability) => {
  const name = capability === "image.upscale" ? "变清晰" : capability === "image.cutout" ? "抠图" : capability === "image.outpaint" ? "扩图" : "智能重绘"
  const source = newBoardCard("source", "image")
  source.cover = { generationID: "changed-cover", mediaID: "new-image" }
  const child = newBoardCard("derived", "image")
  child.operation = {
    ...(capability === "image.outpaint" ? {
      capability, sourceWidth: 800, sourceHeight: 600, left: 0, right: 100, top: 100, bottom: 100, realWidth: 900, realHeight: 800,
    } : capability === "image.inpaint" ? {
      capability, generateMode: "erase" as const, brushSize: 40, hasDrawing: true,
      compositeImage: ".octo/session/uploads/composite.png",
    } : capability === "image.upscale" ? { capability, mode: "restoration_8k" as const } : { capability }),
    source: { sourceID: source.id, generationID: "original", mediaID: "original-image", title: "来源", image: "https://example.test/original.png", role: "reference" },
    sourceImage: ".octo/session/uploads/prepared.jpg",
  }
  child.draft.prompt = capability === "image.outpaint" ? STUDIO_OUTPAINT_PROMPT : capability === "image.inpaint" ? "消除涂抹区域内的物体" : capability === "image.upscale" ? BOARD_UPSCALE_PROMPT : BOARD_CUTOUT_PROMPT
  child.draft.settings.styleModel = "seedream-5-lite"
  const document = BoardDocument.parse({
    ...emptyBoard(), cards: [source, child],
    draftEdges: [{ id: "derived-edge", sourceID: source.id, targetID: child.id, role: "reference", purpose: "derivation" }],
  })
  expect(boardDraftReferences(document, child.id, () => "https://example.test/new.png")).toEqual([])
  expect(boardEdgeError({ ...document, draftEdges: [] }, source.id, child.id)).toBe("派生卡片不接受参考图连线")
  expect(recoverBoardDraft(document, structuredClone(document)).draftEdges).toEqual(document.draftEdges)
  expect(document.cards[1].operation).toEqual(child.operation)
  const snapshot = BoardSnapshot.parse({ ...child.draft, references: [], operation: child.operation })
  expect(boardGenerationError("image", snapshot)).toBeUndefined()
  expect(boardGenerationError("video", snapshot)).toBe(`${name}只能生成图片卡片`)
  expect(boardGenerationError("image", { ...snapshot, settings: { ...snapshot.settings, count: 2 } })).toBe(`${name}仅支持单张源图`)
  if (capability !== "image.inpaint" && capability !== "image.outpaint")
    expect(boardGenerationError("image", { ...snapshot, prompt: "其他提示词" })).toBe(`${name}任务提示词不一致`)
  if (capability === "image.inpaint") {
    expect(boardGenerationError("image", { ...snapshot, prompt: "修改指定对象" })).toBeUndefined()
    expect(boardGenerationError("image", { ...snapshot, prompt: " " })).toContain("提示词")
    expect(boardGenerationError("image", { ...snapshot, prompt: "字".repeat(2001) })).toContain("2000")
    expect(BoardSnapshot.safeParse({ ...snapshot, operation: { ...child.operation, generateMode: "invalid" } }).success).toBe(false)
    expect(BoardSnapshot.safeParse({ ...snapshot, operation: { ...child.operation, brushSize: 127 } }).success).toBe(false)
    expect(BoardSnapshot.safeParse({ ...snapshot, operation: { ...child.operation, compositeImage: "" } }).success).toBe(false)
  }
  if (capability === "image.outpaint" && snapshot.operation?.capability === "image.outpaint") {
    expect(boardGenerationError("image", { ...snapshot, prompt: " " })).toContain("提示词")
    expect(boardGenerationError("image", { ...snapshot, prompt: "字".repeat(2001) })).toContain("2000")
    expect(boardGenerationError("image", { ...snapshot, operation: { ...snapshot.operation, realWidth: 901 } })).toContain("不一致")
    expect(boardGenerationError("image", { ...snapshot, operation: { ...snapshot.operation, sourceWidth: 299 } })).toContain("尺寸")
    expect(boardGenerationError("image", { ...snapshot, operation: { ...snapshot.operation, left: 0, right: 0, top: 0, bottom: 0 } })).toContain("至少")
    expect(BoardSnapshot.safeParse({ ...snapshot, operation: { ...snapshot.operation, right: -1 } }).success).toBe(false)
    expect(BoardSnapshot.safeParse({ ...snapshot, operation: { ...snapshot.operation, right: 1.5 } }).success).toBe(false)
  }
  if (capability === "image.upscale")
    expect(BoardSnapshot.safeParse({ ...snapshot, operation: { ...child.operation, mode: "invalid" } }).success).toBe(false)
  if (capability === "image.cutout") expect(snapshot.operation).not.toHaveProperty("mode")
})

test("video frame edges freeze the displayed media independently of later covers and survive recovery", () => {
  const source = newBoardCard("source", "image")
  source.cover = { generationID: "later", mediaID: "cover" }
  const video = newBoardCard("video", "video")
  video.draft.settings.videoInputMode = "first-last-frame"
  const reference = { sourceID: source.id, generationID: "original", mediaID: "preview", title: "当前图片",
    image: "/original.png", role: "firstFrame" as const }
  const edge = { id: "frame", sourceID: source.id, targetID: video.id, role: "firstFrame" as const, reference }
  const document = BoardDocument.parse({ ...emptyBoard(), cards: [source, video], draftEdges: [edge] })
  expect(boardDraftReferences(document, video.id, () => { throw new Error("Must not resolve the changed cover") })).toEqual([reference])
  expect(recoverBoardDraft(document, structuredClone(document)).draftEdges).toEqual([edge])
  expect(boardEdgeError({ ...document, draftEdges: [] }, source.id, video.id, "lastFrame", undefined, reference)).toContain("不一致")
  expect(boardEdgeError({ ...document, draftEdges: [] }, source.id, source.id, "firstFrame", undefined, reference)).toBeDefined()
  document.cards[1].draft.settings.videoInputMode = "multi-reference"
  expect(boardDraftReferences(document, video.id, () => undefined)).toEqual([{ ...reference, role: "reference" }])
  document.cards[1].draft.settings.videoInputMode = "first-last-frame"
  expect(boardDraftReferences(document, video.id, () => undefined)).toEqual([reference])
  expect(document.draftEdges[0]).toEqual(edge)
  delete document.cards[0].cover
  expect(boardEdgeError({ ...document, draftEdges: [] }, source.id, video.id, "firstFrame", undefined, reference)).toBeUndefined()
})


test("regeneration references survive serialization without graph sources and retain frame roles across modes", () => {
  const card = newBoardCard("replay", "video")
  card.draft.settings.videoInputMode = "first-last-frame"
  card.draft.references = [{ sourceID: "removed", generationID: "old-task", mediaID: "old-image", title: "原始参考图",
    image: "https://example.test/frozen.png", role: "firstFrame" }]
  card.regeneration = { sourceID: "old-card", generationID: "original-task",
    snapshot: { prompt: "原提示词", settings: { ...card.draft.settings }, references: card.draft.references.map((ref) => ({ ...ref })) } }
  const document = BoardDocument.parse(JSON.parse(JSON.stringify({ ...emptyBoard(), cards: [card] })))
  expect(boardDraftReferences(document, card.id, () => { throw new Error("Should not resolve removed sources") })).toEqual(card.draft.references)
  expect(boardFrameSourceCount(document, card.id, "firstFrame")).toBe(1)
  document.cards[0].draft.settings.videoInputMode = "multi-reference"
  expect(boardDraftReferences(document, card.id, () => undefined)[0].role).toBe("reference")
  document.cards[0].draft.settings.videoInputMode = "first-last-frame"
  expect(boardDraftReferences(document, card.id, () => undefined)[0].role).toBe("firstFrame")
  document.cards[0].draft.references = []
  expect(boardDraftReferences(document, card.id, () => undefined)).toEqual([])
  expect(document.cards[0].regeneration?.snapshot.references).toEqual(card.draft.references)
})


test("image drafts do not auto-reference the current media and keep explicit replay inputs", () => {
  const card = newBoardCard("current", "image")
  card.cover = { generationID: "task", mediaID: "cover" }
  card.preview = { generationID: "task", mediaID: "preview" }
  const document = { ...emptyBoard(), cards: [card] }
  const current = { sourceID: card.id, generationID: "task", mediaID: "preview", title: card.title,
    image: "https://example.test/current.png", role: "reference" as const }
  expect(boardDraftReferences(document, card.id, () => current.image)).toEqual([])
  card.draft.assets.push({ id: "extra", name: "extra.png", url: "https://example.test/extra.png", role: "reference" })
  expect(boardDraftReferences(document, card.id, () => current.image).map(ref => ref.mediaID)).toEqual(["extra"])
  card.draft.references = []
  expect(boardDraftReferences(document, card.id, () => current.image).map(ref => ref.mediaID)).toEqual(["extra"])
  card.draft.assets = []
  expect(boardDraftReferences(document, card.id, () => current.image)).toEqual([])
  card.draft.references = [current]
  expect(boardDraftReferences(document, card.id, () => current.image)).toEqual([current])
  card.draft.references = undefined
  document.draftEdges.push({ id: "pending", sourceID: "not-ready", targetID: card.id, role: "reference" })
  expect(boardDraftReferences(document, card.id, () => undefined)).toEqual([])
  document.draftEdges = []
  card.kind = "video"
  expect(boardDraftReferences(document, card.id, () => current.image)).toEqual([])
})
