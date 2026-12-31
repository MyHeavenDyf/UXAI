import { expect, test } from "bun:test"
import { BoardDocument, boardClearsLegacyReferences, boardReferenceCapacityError, boardEdgeError, boardSavedEdgeError, changeBoardVideoInputMode, boardDraftReferences, emptyBoard, newBoardCard, recoverBoardDraft } from "../src/studio-board"
import { boardEdit, copyBoardCards, undoBoardEdit } from "../src/studio-board-edit"

test.each([false, true])("legacy dual-frame edges survive edits and recovery without allowing new duplicates (reversed: %s)", (reversed) => {
  const source = newBoardCard("source", "image")
  const target = newBoardCard("target", "video")
  target.draft.settings.videoInputMode = "first-last-frame"
  const roles = reversed ? ["lastFrame", "firstFrame"] : ["firstFrame", "lastFrame"]
  const original = BoardDocument.parse({ ...emptyBoard(), cards: [source, target],
    draftEdges: roles.map((role, index) => ({ id: `legacy-${index}`, sourceID: source.id, targetID: target.id, role })) })
  const edited = BoardDocument.parse(original)
  edited.cards[1].draft.prompt = "编辑旧画布"
  expect(edited.draftEdges.map((edge) => boardSavedEdgeError(edited, edge, original.draftEdges))).toEqual([undefined, undefined])
  expect(boardEdgeError(edited, source.id, target.id, "reference")).toBe("参考连接已存在")
  const local = BoardDocument.parse(edited)
  local.draftEdges.unshift({ id: "new-duplicate", sourceID: source.id, targetID: target.id, role: "reference" })
  expect(boardSavedEdgeError(local, local.draftEdges[0], original.draftEdges)).toBe("参考连接已存在")
  expect(recoverBoardDraft(original, local).draftEdges).toEqual(original.draftEdges)
  local.draftEdges = [original.draftEdges[0]]
  expect(recoverBoardDraft(original, local).draftEdges).toEqual(local.draftEdges)
  const switched = BoardDocument.parse(original)
  switched.cards[1].draft.settings.videoInputMode = "multi-reference"
  const recoveredSwitch = recoverBoardDraft(original, switched)
  expect(recoveredSwitch.draftEdges).toHaveLength(1)
  expect(recoveredSwitch.draftEdges[0].role).toBe("reference")
  const multi = changeBoardVideoInputMode(original, target.id, "multi-reference", boardDraftReferences(original, target.id, () => undefined))
  expect(multi.draftEdges).toHaveLength(1)
  expect(multi.draftEdges[0].role).toBe("reference")
  expect(multi.draftEdges[0].id).toBe(original.draftEdges.find((edge) => edge.role === "firstFrame")!.id)
  const copied = copyBoardCards(original, [source.id, target.id], { x: 0, y: 0 })
  expect(copied.edges).toHaveLength(1)
  expect(copied.edges[0].role).toBe("firstFrame")
})

test.each(["edges", "assets", "references"] as const)("cleaning legacy excess %s establishes an undo boundary while ordinary edits remain undoable", (kind) => {
  const sources = Array.from({ length: 5 }, (_, index) => newBoardCard(`source-${index}`, "image"))
  const card = newBoardCard("target", "image")
  card.draft.settings.styleModel = "seedream-5-pro"
  if (kind === "assets") card.draft.assets = sources.map((source) => ({ id: source.id, name: source.id, url: `/${source.id}.png`, role: "reference" }))
  if (kind === "references") card.draft.references = sources.map((source) => ({ sourceID: source.id, generationID: "g", mediaID: source.id,
    title: source.id, image: `/${source.id}.png`, role: "reference" }))
  const before = BoardDocument.parse({ ...emptyBoard(), cards: [...sources, card], draftEdges: kind === "edges"
    ? sources.map((source) => ({ id: source.id, sourceID: source.id, targetID: card.id, role: "reference" })) : [] })
  const after = BoardDocument.parse(before)
  if (kind === "edges") after.draftEdges.pop()
  if (kind === "assets") after.cards.at(-1)!.draft.assets.pop()
  if (kind === "references") after.cards.at(-1)!.draft.references!.pop()
  expect(boardClearsLegacyReferences(before, after)).toBe(true)
  const recovered = recoverBoardDraft(after, before)
  expect(boardReferenceCapacityError(recovered, card.id, after)).toBeUndefined()
  expect(boardClearsLegacyReferences(before, recovered)).toBe(true)
  const moved = BoardDocument.parse(before)
  moved.cards.at(-1)!.position.x = 400
  expect(boardClearsLegacyReferences(before, moved)).toBe(false)
  const normal = BoardDocument.parse(after)
  normal.cards.at(-1)!.position.x = 400
  expect(boardClearsLegacyReferences(after, normal)).toBe(false)
  expect(undoBoardEdit(normal, boardEdit(after, normal))).toEqual(after)
  const parsed = BoardDocument.parse({ ...after, archivedEdges: [], restoreEdgeRequests: [], archivedReferenceInputs: [], restoreReferenceRequests: [] })
  expect(Object.keys(parsed)).not.toContain("archivedEdges")
  expect(Object.keys(parsed)).not.toContain("restoreEdgeRequests")
  expect(Object.keys(parsed)).not.toContain("archivedReferenceInputs")
  expect(Object.keys(parsed)).not.toContain("restoreReferenceRequests")
})

test("legacy documents migrate with editor metadata defaults", () => {
  const document = BoardDocument.parse({
    schemaVersion: 1,
    viewport: { x: -10, y: 20, zoom: 1 },
    cards: [],
    draftEdges: [],
  })
  expect(document.schemaVersion).toBe(2)
  expect(document.groups).toEqual([])
  expect(document.archivedCards).toEqual([])
  expect(document.restoreRequests).toEqual([])
})

test("undoing a move preserves task results that arrived after the edit", () => {
  const card = newBoardCard("source", "image")
  const before = { ...emptyBoard(), cards: [card] }
  const after = BoardDocument.parse({ ...before, cards: [{ ...card, position: { x: 90, y: 100 } }] })
  const current = BoardDocument.parse(after)
  current.cards[0].currentGenerationID = "new-task"
  current.cards[0].draft.prompt = "edited after moving"
  current.cards[0].preview = { generationID: "new-task", mediaID: "new-image" }
  current.cards[0].taskLinks = [
    {
      generationID: "new-task",
      submissionID: "submission",
      visible: true,
      snapshot: { prompt: "submitted", settings: card.draft.settings, references: [] },
    },
  ]
  const result = undoBoardEdit(current, boardEdit(before, after))
  expect(result.cards[0].position).toEqual(card.position)
  expect(result.cards[0].currentGenerationID).toBe("new-task")
  expect(result.cards[0].taskLinks).toEqual(current.cards[0].taskLinks)
  expect(result.cards[0].draft.prompt).toBe("edited after moving")
  expect(result.cards[0].preview).toEqual(current.cards[0].preview)
})

test("undo deletion requests the current server credential and preserves archived task ownership", () => {
  const card = newBoardCard("deleted", "image")
  const before = { ...emptyBoard(), cards: [card] }
  const after = { ...emptyBoard(), removedCardIDs: [card.id] }
  const token = crypto.randomUUID()
  const current = { ...after, archivedCards: [{ token, card }] }
  const restored = undoBoardEdit(current, boardEdit(before, after))
  expect(restored.cards).toEqual([card])
  expect(restored.restoreRequests).toEqual([{ cardID: card.id, token }])
  expect(() => undoBoardEdit(after, boardEdit(before, after))).toThrow("删除记录已失效")
})

test("copy remaps internal edges and complete groups without importing task control", () => {
  const source = newBoardCard("source", "image")
  source.mediaSource = {
    sourceID: "original",
    generationID: "task",
    mediaID: "image",
    title: "来源",
    image: "/image.png",
    role: "reference",
  }
  const target = newBoardCard("target", "image", { x: 300, y: 40 })
  target.draft.prompt = "continue"
  const outside = newBoardCard("outside", "image")
  const document = BoardDocument.parse({
    ...emptyBoard(),
    cards: [source, target, outside],
    draftEdges: [
      { id: "internal", sourceID: source.id, targetID: target.id },
      { id: "external", sourceID: outside.id, targetID: target.id },
    ],
    groups: [{ id: "group", title: "编组", cardIDs: [source.id, target.id] }],
  })
  const copied = copyBoardCards(document, [source.id, target.id], { x: -200, y: 80 })
  expect(copied.cards[0].position).toEqual({ x: -200, y: 80 })
  expect(copied.cards[1].position).toEqual({ x: 100, y: 120 })
  expect(copied.cards.every((card) => !card.currentGenerationID && !card.taskLinks.length)).toBe(true)
  expect(copied.cards[0].mediaSource).toEqual(source.mediaSource)
  expect(copied.edges).toHaveLength(1)
  expect(copied.edges[0]).toMatchObject({ sourceID: copied.cards[0].id, targetID: copied.cards[1].id })
  expect(copied.groups[0].cardIDs).toEqual(copied.cards.map((card) => card.id))
})

test("empty upstream nodes can be connected while longer cycles and video sources stay invalid", () => {
  const cards = [
    newBoardCard("a", "image"),
    newBoardCard("b", "image"),
    newBoardCard("c", "image"),
    newBoardCard("video", "video"),
  ]
  const document = BoardDocument.parse({
    ...emptyBoard(),
    cards,
    draftEdges: [
      { id: "ab", sourceID: "a", targetID: "b" },
      { id: "bc", sourceID: "b", targetID: "c" },
    ],
  })
  expect(boardEdgeError({ ...document, draftEdges: [] }, "a", "b")).toBeUndefined()
  expect(boardEdgeError(document, "c", "a")).toBe("不能创建循环连接")
  expect(boardEdgeError(document, "video", "a")).toBeDefined()
})

test("copies of generated drafts preserve internal fixed-frame references without adopting their source tasks", () => {
  const source = newBoardCard("source", "image")
  source.initialMedia = {
    sourceID: "origin",
    generationID: "old-task",
    mediaID: "image",
    title: "来源",
    image: "/image.png",
    role: "reference",
  }
  const video = newBoardCard("video", "video", { x: 300, y: 0 })
  video.draft.prompt = "animate"
  const copied = copyBoardCards(
    BoardDocument.parse({
      ...emptyBoard(),
      cards: [source, video],
      draftEdges: [
        {
          id: "frame",
          sourceID: source.id,
          targetID: video.id,
          role: "firstFrame",
          reference: { ...source.initialMedia, sourceID: source.id, role: "firstFrame" },
        },
      ],
    }),
    [source.id, video.id],
    { x: 100, y: 100 },
  )
  expect(copied.cards[0].initialMedia).toEqual(source.initialMedia)
  expect(copied.cards[1].draft.prompt).toBe("animate")
  expect(copied.edges[0].reference?.sourceID).toBe(copied.cards[0].id)
  expect(copied.edges[0].reference?.generationID).toBe("old-task")
  expect(copied.cards[0].taskLinks).toEqual([])
})

test("fixed group frames and empty groups round trip while legacy groups remain readable", () => {
  const card = newBoardCard("legacy", "image")
  const document = BoardDocument.parse({ ...emptyBoard(), cards: [card], groups: [
    { id: "legacy", title: "旧编组", cardIDs: [card.id] },
    { id: "empty", title: "空编组", cardIDs: [], bounds: { x: -20, y: 40, width: 600, height: 400 } },
  ] })
  expect(BoardDocument.parse(JSON.parse(JSON.stringify(document)))).toEqual(document)
  expect(document.groups[0].bounds).toBeUndefined()
  expect(BoardDocument.safeParse({ ...document, groups: [{ ...document.groups[1], bounds: { x: 0, y: 0, width: 0, height: 100 } }] }).success).toBe(false)
})

test("undo restores group membership and fixed bounds atomically with a card move", () => {
  const card = newBoardCard("member", "image", { x: 100, y: 100 })
  const before = BoardDocument.parse({ ...emptyBoard(), cards: [card], groups: [
    { id: "group", title: "编组", cardIDs: [card.id], bounds: { x: 80, y: 80, width: 500, height: 400 } },
  ] })
  const moved = BoardDocument.parse({ ...before, cards: [{ ...card, position: { x: 900, y: 100 } }], groups: [{ ...before.groups[0], cardIDs: [] }] })
  expect(undoBoardEdit(moved, boardEdit(before, moved))).toEqual(before)
  const resized = BoardDocument.parse({ ...before, groups: [{ ...before.groups[0], bounds: { x: 20, y: 30, width: 800, height: 600 } }] })
  expect(undoBoardEdit(resized, boardEdit(before, resized))).toEqual(before)
})

test("copy translates fixed group frames and only copies explicitly selected empty groups", () => {
  const card = newBoardCard("member", "image", { x: 100, y: 100 })
  const document = BoardDocument.parse({ ...emptyBoard(), cards: [card], groups: [
    { id: "group", title: "编组", cardIDs: [card.id], bounds: { x: 80, y: 80, width: 500, height: 400 } },
    { id: "empty", title: "空编组", cardIDs: [], bounds: { x: 20, y: 30, width: 320, height: 240 } },
  ] })
  const copied = copyBoardCards(document, [card.id], { x: 300, y: 400 })
  expect(copied.groups).toHaveLength(1)
  expect(copied.groups[0].bounds).toEqual({ x: 300, y: 400, width: 500, height: 400 })
  expect(copied.cards[0].position).toEqual({ x: 320, y: 420 })
  const explicit = copyBoardCards(document, [], { x: 300, y: 400 }, undefined, ["group"])
  expect(explicit.cards).toHaveLength(1)
  expect(explicit.groups[0].cardIDs).toEqual([explicit.cards[0].id])
  const empty = copyBoardCards(document, [], { x: 900, y: 800 }, undefined, ["empty"])
  expect(empty.cards).toEqual([])
  expect(empty.groups[0]).toMatchObject({ cardIDs: [], bounds: { x: 900, y: 800, width: 320, height: 240 } })
  expect(empty.groups[0].id).not.toBe("empty")
})


test("draft recovery retains empty groups and their manually sized frames", () => {
  const local = BoardDocument.parse({ ...emptyBoard(), groups: [{ id: "empty", title: "草稿空编组", cardIDs: [], bounds: { x: -100, y: 20, width: 900, height: 700 } }] })
  expect(recoverBoardDraft(emptyBoard(), local).groups).toEqual(local.groups)
})
