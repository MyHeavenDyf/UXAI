import { expect, test } from "bun:test"
import {
  BoardDocument,
  BoardSnapshot,
  boardDraftReferences,
  boardEdgeError,
  boardGenerationError,
  emptyBoard,
  newBoardCard,
} from "../src/studio-board"
import { boardEdit, copyBoardCards, undoBoardEdit } from "../src/studio-board-edit"

test.each([499, 500, 501])("NC-074 document node boundary %s", (count) => {
  expect(BoardDocument.safeParse({
    ...emptyBoard(),
    cards: Array.from({ length: count }, (_, index) => newBoardCard(`card-${index}`, "image")),
  }).success).toBe(count <= 500)
})

test.each(["图片 A <> & 😀", "a".repeat(200), "a".repeat(201)])("NC-024 node title schema %s", (title) => {
  expect(BoardDocument.safeParse({ ...emptyBoard(), cards: [{ ...newBoardCard("a", "image"), title }] }).success)
    .toBe(title.length <= 200)
})

test.each(["编组 一", "g".repeat(200), "g".repeat(201), "   "])("NC-054 group title schema %s", (title) => {
  expect(BoardDocument.safeParse({ ...emptyBoard(), cards: [newBoardCard("a", "image")],
    groups: [{ id: "g", title, cardIDs: ["a"] }],
  }).success).toBe(title.trim().length > 0 && title.length <= 200)
})

test("NC-036 rejects self duplicate reverse and long cycle connections", () => {
  const cards = ["a", "b", "c", "d"].map((id) => newBoardCard(id, "image"))
  const document = { ...emptyBoard(), cards, draftEdges: [
    { id: "ab", sourceID: "a", targetID: "b", role: "reference" as const },
    { id: "bc", sourceID: "b", targetID: "c", role: "reference" as const },
    { id: "cd", sourceID: "c", targetID: "d", role: "reference" as const },
  ] }
  expect(boardEdgeError(document, "a", "a")).toContain("自身")
  expect(boardEdgeError(document, "a", "b")).toContain("已存在")
  expect(boardEdgeError(document, "b", "a")).toContain("循环")
  expect(boardEdgeError(document, "d", "a")).toContain("循环")
  expect(boardEdgeError(document, "a", "d")).toBeUndefined()
})

test("NC-032 moving graph nodes never rewrites an existing reference direction", () => {
  const a = newBoardCard("a", "image", { x: 0, y: 0 })
  const b = newBoardCard("b", "image", { x: 400, y: 0 })
  const document = { ...emptyBoard(), cards: [a, b], draftEdges: [
    { id: "ab", sourceID: a.id, targetID: b.id, role: "reference" as const },
  ] }
  const before = structuredClone(document)
  a.position.x = 800
  expect(BoardDocument.parse(document).draftEdges).toEqual(before.draftEdges)
  expect(undoBoardEdit(document, boardEdit(before, document)).draftEdges).toEqual(before.draftEdges)
})

test.each(["seedream-5-pro", "qwen", "portrait"])("NC-039 %s reference count boundary", (model) => {
  const limit = model === "seedream-5-pro" ? 4 : model === "qwen" ? 3 : 1
  ;[limit - 1, limit, limit + 1].forEach((count) => {
    const snapshot = BoardSnapshot.parse({ prompt: "参考图边界", settings: { styleModel: model },
      references: Array.from({ length: count }, (_, index) => ({
        sourceID: String(index), generationID: "task", mediaID: String(index), title: "参考",
        image: `https://example.test/${index}.png`, role: "reference",
      })),
    })
    expect(boardGenerationError("image", snapshot)).toBe(count > limit ? "参考图数量超过模型上限" : undefined)
  })
})

test("NC-040 draft references follow the current image while submitted snapshots remain frozen", () => {
  const a = newBoardCard("a", "image")
  a.cover = { generationID: "source-task", mediaID: "a1" }
  const b = newBoardCard("b", "image")
  const document = { ...emptyBoard(), cards: [a, b], draftEdges: [
    { id: "ab", sourceID: "a", targetID: "b", role: "reference" as const },
  ] }
  const snapshot = BoardSnapshot.parse({ prompt: "B1", settings: b.draft.settings,
    references: boardDraftReferences(document, b.id, () => "https://example.test/a1.png"),
  })
  a.preview = { generationID: "source-task", mediaID: "a2" }
  expect(boardDraftReferences(document, b.id, () => "https://example.test/a2.png")[0].mediaID).toBe("a2")
  expect(snapshot.references[0].mediaID).toBe("a1")
  document.draftEdges = []
  expect(boardDraftReferences(document, b.id, () => undefined)).toEqual([])
  expect(snapshot.references[0].mediaID).toBe("a1")
})

test("NC-063 copies complete groups and internal edges without dangling members", () => {
  const document = { ...emptyBoard(), cards: ["a", "b", "outside"].map((id) => newBoardCard(id, "image")),
    groups: [{ id: "complete", title: "完整组", cardIDs: ["a", "b"] },
      { id: "partial", title: "部分组", cardIDs: ["outside"] }],
    draftEdges: [{ id: "ab", sourceID: "a", targetID: "b", role: "reference" as const },
      { id: "external", sourceID: "b", targetID: "outside", role: "reference" as const }],
  }
  const copied = copyBoardCards(document, ["a", "b"], { x: 80, y: 90 })
  expect(copied.cards).toHaveLength(2)
  expect(copied.edges).toHaveLength(1)
  expect(copied.groups).toHaveLength(1)
  expect(copied.groups[0].cardIDs).toEqual(copied.cards.map((card) => card.id))
  expect(copied.edges[0]).toMatchObject({ sourceID: copied.cards[0].id, targetID: copied.cards[1].id })
  copied.cards[0].draft.prompt = "独立草稿"
  expect(document.cards[0].draft.prompt).toBe("")
})

test.each(["position", "title", "draft", "preview", "cover"] as const)("NC-066 NC-068 undo %s preserves later task state", (field) => {
  const before = { ...emptyBoard(), cards: [newBoardCard("a", "image")] }
  const after = structuredClone(before)
  if (field === "position") after.cards[0].position = { x: 30, y: 70 }
  if (field === "title") after.cards[0].title = "新名称"
  if (field === "draft") after.cards[0].draft.prompt = "新提示词"
  if (field === "preview" || field === "cover") after.cards[0][field] = { generationID: "g", mediaID: "m" }
  const current = structuredClone(after)
  current.cards[0].currentGenerationID = "new-task"
  current.cards[0].taskLinks = [{ generationID: "new-task", submissionID: "new-submission", visible: true,
    snapshot: { prompt: "已提交", settings: current.cards[0].draft.settings, references: [] } }]
  const restored = undoBoardEdit(current, boardEdit(before, after))
  expect(restored.cards[0][field]).toEqual(before.cards[0][field])
  expect(restored.cards[0].currentGenerationID).toBe("new-task")
  expect(restored.cards[0].taskLinks).toEqual(current.cards[0].taskLinks)
})

test("NC-068 undo canvas cover leaves unrelated edits intact", () => {
  const before = { ...emptyBoard(), cards: [newBoardCard("a", "image")] }
  const after = { ...structuredClone(before), canvasCover: { cardID: "a", generationID: "g", mediaID: "m" } }
  after.cards[0].position = { x: 100, y: 200 }
  const current = structuredClone(after)
  current.cards[0].draft.prompt = "稍后编辑"
  const restored = undoBoardEdit(current, boardEdit(before, after))
  expect(restored.canvasCover).toBeUndefined()
  expect(restored.cards[0].position).toEqual(before.cards[0].position)
  expect(restored.cards[0].draft.prompt).toBe("稍后编辑")
})

test.each(["3", "4", "15", "16", "4.5", "invalid"])("NC-094 video duration boundary %s", (duration) => {
  expect(BoardSnapshot.safeParse({ prompt: "视频", settings: { duration }, references: [] }).success)
    .toBe(["4", "15"].includes(duration))
})

test("NC-109 legacy migration retains graph content and rejects malformed viewports", () => {
  const original = { ...emptyBoard(), schemaVersion: 1, cards: [newBoardCard("legacy", "image")],
    viewport: { x: -45, y: 200, zoom: 0.5 } }
  const result = BoardDocument.parse(original)
  expect(result.schemaVersion).toBe(2)
  expect(result.cards).toEqual(original.cards)
  expect(result.viewport).toEqual(original.viewport)
  expect(BoardDocument.safeParse({ ...original, viewport: { x: Infinity, y: 0, zoom: 1 } }).success).toBe(false)
})
