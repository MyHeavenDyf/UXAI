import { expect, test } from "bun:test"
import { BoardDocument, boardEdgeError, emptyBoard, newBoardCard } from "../src/studio-board"
import { boardEdit, copyBoardCards, undoBoardEdit } from "../src/studio-board-edit"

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
