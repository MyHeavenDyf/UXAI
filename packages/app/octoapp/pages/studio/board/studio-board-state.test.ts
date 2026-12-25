import { boardFrameSourceCount, boardReferenceSlots, recoverBoardDraft } from "@opencode-ai/core/studio-board"
import { describe, expect, test } from "bun:test"
import { createStore } from "solid-js/store"
import {
  boardConnectionError,
  boardReferences,
  boardReferencesPending,
  boardMedia,
  boardCover,
  boardDisplayedMedia,
  boardRebootable,
  boardCardSize,
  boardNextCardPosition,
  boardWheelZoom,
  boardDocumentJSON,
  boardDocumentSnapshot,
  boardCanGenerate,
  emptyBoard,
  newBoardCard,
  type BoardDocument,
  type BoardResults,
} from "./studio-board-state"

test("uploaded images display and connect without a generation and cannot generate on the source card", () => {
  const source = newBoardCard("uploaded", "image")
  source.uploadedImage = { id: "local-image", name: "photo.png", url: ".octo/session/uploads/photo.png",
    mime: "image/png", width: 1200, height: 800 }
  const target = newBoardCard("target", "image")
  const document = { ...emptyBoard(), cards: [source, target] }
  expect(boardDisplayedMedia(source, {})).toBe(source.uploadedImage)
  expect(boardCover(source, {})).toBe(source.uploadedImage)
  expect(boardMedia(source, {})).toEqual([{ generationID: "", mediaID: "local-image", media: source.uploadedImage }])
  expect(boardCanGenerate(source, { status: "ready", seedream: true, video: true })).toBe(false)
  expect(boardConnectionError(document, {}, source.id, target.id)).toBeUndefined()
})

test("new cards skip occupied space to the right using measured bounds and keep the source row", () => {
  const source = { x: -100, y: -80, width: 500, height: 700 }
  expect(boardNextCardPosition(source, [source])).toEqual({ x: 520, y: -80 })
  const obstacles = [source,
    { x: 1000, y: -60, width: 800, height: 600 },
    { x: 520, y: -200, width: 380, height: 500 },
    { x: 1920, y: 500, width: 1000, height: 330 },
  ]
  expect(boardNextCardPosition(source, obstacles)).toEqual({ x: 1920, y: -80 })
  expect(obstacles[1].x).toBe(1000)
})

test("card geometry fixes the shortest side at 300 and preserves the actual media ratio", () => {
  expect(boardCardSize()).toEqual({ width: 300, height: 300 })
  expect(boardCardSize(1200, 800)).toEqual({ width: 450, height: 300 })
  expect(boardCardSize(800, 1200)).toEqual({ width: 300, height: 450 })
  expect(boardCardSize(1920, 1080).width).toBeCloseTo(533.3333333333334)
  expect(boardCardSize(1920, 1080).height).toBe(300)
  expect(boardCardSize(0, 1080)).toEqual({ width: 300, height: 300 })
  expect(boardCardSize(Number.NaN, 1080)).toEqual({ width: 300, height: 300 })
  expect(boardCardSize(undefined, 1080)).toEqual({ width: 300, height: 300 })
})

test.each([[1, 1], [2, 3], [3, 4], [9, 16], [3, 2], [4, 3], [16, 9], [21, 9], [1, 16], [16, 1]])(
  "card geometry normalizes %s:%s regardless of media resolution",
  (width, height) => {
    const size = boardCardSize(width, height)
    expect(Math.min(size.width, size.height)).toBe(300)
    expect(size.width / size.height).toBeCloseTo(width / height)
    expect(boardCardSize(width * 100, height * 100)).toEqual(size)
  },
)

test.each([[undefined, undefined], [-1, 100], [100, 0], [100, Number.POSITIVE_INFINITY], [100, Number.NaN]])(
  "missing or invalid media dimensions %s x %s use a square placeholder",
  (width, height) => expect(boardCardSize(width, height)).toEqual({ width: 300, height: 300 }),
)

test("new cards use their own width and height to skip obstacles", () => {
  const source = { x: 0, y: 0, width: 300 }
  expect(boardNextCardPosition(source, [{ x: 800, y: 0, width: 300, height: 300 }], boardCardSize(21, 9)))
    .toEqual({ x: 1220, y: 0 })
  expect(boardNextCardPosition(source, [{ x: 420, y: 400, width: 300, height: 300 }], boardCardSize(9, 16)))
    .toEqual({ x: 840, y: 0 })
  expect(boardNextCardPosition(source, [{ x: 420, y: 600, width: 300, height: 300 }], boardCardSize(9, 16)))
    .toEqual({ x: 420, y: 0 })
})

test.each([
  { delta: 60, expected: 0.02 },
  { delta: -60, expected: 30 },
])("wheel zoom remains serializable through the $expected boundary", ({ delta, expected }) => {
  const document = Array.from({ length: 100 }).reduce<BoardDocument>((document) => {
    const snapshot = boardDocumentSnapshot({
      ...document,
      viewport: { ...document.viewport, zoom: boardWheelZoom(document.viewport.zoom, delta, 0, 800) },
    })
    expect(boardDocumentSnapshot(JSON.parse(boardDocumentJSON(snapshot)))).toEqual(snapshot)
    return snapshot
  }, { ...emptyBoard(), viewport: { x: 320, y: -160, zoom: 1 } })
  expect(document.viewport).toEqual({ x: 320, y: -160, zoom: expected })
})

function fixture() {
  const a = newBoardCard("a", "image")
  const b = newBoardCard("b", "image")
  a.taskLinks = ["t1", "t2"].map((generationID) => ({
    generationID,
    submissionID: generationID,
    visible: true,
    snapshot: { prompt: "旧提示词", settings: { ...a.draft.settings }, references: [] },
  }))
  a.cover = { generationID: "t1", mediaID: "m1" }
  a.currentGenerationID = "t2"
  const results: BoardResults = {
    t1: {
      id: "t1",
      status: "succeeded",
      capability: "image.generate",
      prompt: "旧提示词",
      provider: "internel",
      model: "seedream-5-pro",
      aspectRatio: "1:1",
      images: [{ id: "m1", url: "https://example.test/a.png" }],
      createdAt: 1,
    },
    t2: {
      id: "t2",
      status: "failed",
      capability: "image.generate",
      prompt: "新提示词",
      provider: "internel",
      model: "seedream-5-pro",
      aspectRatio: "1:1",
      taskId: "provider-2",
      images: [],
      createdAt: 2,
    },
  }
  return { document: { ...emptyBoard(), cards: [a, b] }, results, a, b }
}

describe("board task and draft boundaries", () => {
  test("image and video permissions are independent", () => {
    const image = newBoardCard("image", "image")
    const video = newBoardCard("video", "video")
    const permission = { status: "ready", seedream: false, video: true }
    expect(boardCanGenerate(video, permission)).toBe(true)
    expect(boardCanGenerate(image, permission)).toBe(false)
    expect(boardCanGenerate(video, { ...permission, video: false, seedream: true })).toBe(false)
    expect(boardCanGenerate(image, { ...permission, seedream: true })).toBe(true)
    expect(boardCanGenerate(video, { ...permission, status: "loading" })).toBe(false)
    image.draft.settings.styleModel = "qwen"
    expect(boardCanGenerate(image, permission)).toBe(true)
  })
  test("save comparisons ignore property insertion order after a task attaches media", () => {
    const card = newBoardCard("image", "image")
    card.currentGenerationID = "task"
    card.cover = { generationID: "task", mediaID: "image" }
    card.preview = card.cover
    const document = { ...emptyBoard(), cards: [card] }
    const saved = {
      ...document,
      cards: [
        { ...newBoardCard("image", "image"), cover: card.cover, preview: card.preview, currentGenerationID: "task" },
      ],
    }
    expect(JSON.stringify(document)).not.toBe(JSON.stringify(saved))
    expect(boardDocumentJSON(document)).toBe(boardDocumentJSON(saved))
  })
  test("document snapshots detach nested drafts, settings and task inputs from the live store", () => {
    const value = fixture()
    const [document, setDocument] = createStore(value.document)
    const snapshot = boardDocumentSnapshot(document)
    setDocument("cards", 0, "draft", "prompt", "保存请求之后的新输入")
    setDocument("cards", 0, "draft", "settings", "count", 2)
    setDocument("cards", 0, "taskLinks", 0, "snapshot", "prompt", "变更后的任务输入")
    expect(snapshot.cards[0].draft.prompt).toBe("")
    expect(snapshot.cards[0].draft.settings.count).toBe(1)
    expect(snapshot.cards[0].taskLinks[0].snapshot.prompt).toBe("旧提示词")
    expect(boardDocumentJSON(document)).not.toBe(boardDocumentJSON(snapshot))
  })
  test("latest failure preserves the previous successful cover and permits a new draft connection", () => {
    const { document, results } = fixture()
    expect(boardConnectionError(document, results, "a", "b")).toBeUndefined()
    expect(boardMedia(document.cards[0], results).map((item) => item.mediaID)).toEqual(["m1"])
  })
  test.each(["draft", "running", "failed", "create_failed"] as const)("allows a %s source with a pending reference slot", (status) => {
    const value = fixture()
    value.a.cover = undefined
    value.a.taskLinks = status === "draft" ? [] : value.a.taskLinks.filter((link) => link.generationID === "t2")
    if (status !== "draft") value.results.t2.status = status
    expect(boardConnectionError(value.document, value.results, "a", "b")).toBeUndefined()
    value.document.draftEdges.push({ id: "pending", sourceID: "a", targetID: "b", role: "reference" })
    expect(boardReferenceSlots(value.document, "b", boardReferences(value.document, "b", value.results))).toMatchObject([{ sourceID: "a", pending: true }])
  })
  test.each(["running", "failed", "create_failed"] as const)("existing references retain successful media during a later %s task and after serialization", (status) => {
    const value = fixture()
    value.a.currentGenerationID = "t1"
    value.a.preview = value.a.cover
    value.document.draftEdges.push({ id: "ab", sourceID: "a", targetID: "b", role: "reference" })
    const references = boardReferences(value.document, "b", value.results)
    value.a.currentGenerationID = "t2"
    value.results.t2.status = status
    expect(boardReferences(value.document, "b", value.results)).toEqual(references)
    expect(boardReferencesPending(value.document, value.b, value.results)).toBe(false)
    const restored = boardDocumentSnapshot(JSON.parse(boardDocumentJSON(value.document)))
    expect(boardReferences(restored, "b", value.results)).toEqual(references)
    value.results.t2 = { ...value.results.t2, status: "succeeded", images: [{ id: "m2", url: "https://example.test/new.png" }] }
    value.a.preview = { generationID: "t2", mediaID: "m2" }
    expect(boardReferences(value.document, "b", value.results)[0]).toMatchObject({ generationID: "t2", mediaID: "m2", image: "https://example.test/new.png" })
    expect(references[0]).toMatchObject({ generationID: "t1", mediaID: "m1", image: "https://example.test/a.png" })
  })
  test("rejects self, duplicates, cycles, video outputs and active target edits", () => {
    const { document, results, a, b } = fixture()
    expect(boardConnectionError(document, results, "a", "a")).toBeDefined()
    document.draftEdges.push({ id: "ab", sourceID: "a", targetID: "b", role: "reference" })
    expect(boardConnectionError(document, results, "a", "b")).toBeDefined()
    b.cover = a.cover
    b.taskLinks = a.taskLinks
    expect(boardConnectionError(document, results, "b", "a")).toBe("不能创建循环连接")
    document.draftEdges = []
    a.kind = "video"
    expect(boardConnectionError(document, results, "a", "b")).toBeDefined()
    a.kind = "image"
    b.currentGenerationID = "t2"
    results.t2.status = "running"
    expect(boardConnectionError(document, results, "a", "b")).toBe("请等待目标任务结束后修改引用")
  })
  test("new draft references follow the cover; saved snapshots remain unchanged", () => {
    const { document, results, a } = fixture()
    document.draftEdges.push({ id: "ab", sourceID: "a", targetID: "b", role: "reference" })
    const snapshot = boardReferences(document, "b", results)
    results.t1.images.push({ id: "m2", url: "https://example.test/b.png" })
    a.cover = { generationID: "t1", mediaID: "m2" }
    expect(boardReferences(document, "b", results)[0].mediaID).toBe("m2")
    expect(snapshot[0].mediaID).toBe("m1")
    expect(snapshot[0].image).toBe("https://example.test/a.png")
  })
  test.each(["firstFrame", "lastFrame"] as const)("%s occupancy includes uploads and unresolved edges", (role) => {
    const { document, results, b } = fixture()
    b.kind = "video"
    b.draft.assets.push({ id: "frame", name: "frame.png", url: "/uploads/frame.png", role })
    expect(boardFrameSourceCount(document, b.id, role)).toBe(1)
    expect(boardConnectionError(document, results, "a", b.id, role)).toBe("该帧已有引用，请先移除")
    expect(
      boardConnectionError(document, results, "a", b.id, role === "firstFrame" ? "lastFrame" : "firstFrame"),
    ).toBeUndefined()
    b.draft.assets = []
    document.draftEdges.push({ id: "unloaded", sourceID: "unloaded-source", targetID: b.id, role })
    expect(boardReferences(document, b.id, results)).toEqual([])
    expect(boardFrameSourceCount(document, b.id, role)).toBe(1)
    expect(boardConnectionError(document, results, "a", b.id, role)).toBe("该帧已有引用，请先移除")
    document.draftEdges = []
    expect(boardFrameSourceCount(document, b.id, role)).toBe(0)
    expect(boardConnectionError(document, results, "a", b.id, role)).toBeUndefined()
  })
  test("video connection roles follow the selected input mode", () => {
    const { document, results, b } = fixture()
    b.kind = "video"
    b.draft.settings.videoInputMode = "first-last-frame"
    expect(boardConnectionError(document, results, "a", b.id, "reference")).toContain("输入模式不匹配")
    expect(boardConnectionError(document, results, "a", b.id, "firstFrame")).toBeUndefined()
    b.draft.settings.videoInputMode = "multi-reference"
    expect(boardConnectionError(document, results, "a", b.id, "firstFrame")).toContain("输入模式不匹配")
    expect(boardConnectionError(document, results, "a", b.id, "reference")).toBeUndefined()
  })
  test("only capable provider tasks reboot; cancelled created tasks remain eligible", () => {
    const { results } = fixture()
    expect(boardRebootable(results.t2)).toBe(true)
    expect(boardRebootable({ ...results.t2, rawStatus: 4 })).toBe(true)
    expect(boardRebootable({ ...results.t2, status: "create_failed" })).toBe(false)
    expect(boardRebootable({ ...results.t2, taskId: undefined })).toBe(false)
    expect(boardRebootable({ ...results.t2, provider: "jimeng" })).toBe(false)
    expect(boardRebootable({ ...results.t2, model: "seedream-5-lite" })).toBe(false)
    expect(boardRebootable({ ...results.t2, model: "removed-style" })).toBe(false)
    expect(boardRebootable({ ...results.t2, model: "txt2img_jimeng_v2", request: { input: { styleModel: "seedream-5-lite" } } })).toBe(false)
  })
  test("retired drafts preserve their model and require a new selection before generation", () => {
    const card = newBoardCard("retired", "image")
    card.draft.settings.styleModel = "seedream-5-lite"
    const restored = boardDocumentSnapshot({ ...emptyBoard(), cards: [card] })
    expect(restored.cards[0].draft.settings.styleModel).toBe("seedream-5-lite")
    expect(boardCanGenerate(restored.cards[0], { status: "ready", seedream: true, video: true })).toBe(false)
  })
  test("hidden failure links do not contribute media or remove earlier success", () => {
    const { a, results } = fixture()
    a.taskLinks[1].visible = false
    expect(boardMedia(a, results).map((item) => item.generationID)).toEqual(["t1"])
  })
  test("wheel uses physical distance, respects units and clamps extreme increments", () => {
    expect(boardWheelZoom(1, 0, 0, 800)).toBe(1)
    expect(boardWheelZoom(1, 1, 1, 800)).toBe(boardWheelZoom(1, 16, 0, 800))
    expect(Math.abs(boardWheelZoom(1, 1, 0, 800) - 1)).toBeCloseTo(1 - Math.exp(-0.012))
    expect(boardWheelZoom(1, 10000, 0, 800)).toBeCloseTo(Math.exp(-0.72))
    expect(boardWheelZoom(0.02, 100, 0, 800)).toBe(0.02)
    expect(boardWheelZoom(30, -100, 0, 800)).toBe(30)
    expect(boardWheelZoom(0.35, 100, 0, 800)).toBeLessThan(0.35)
    expect(boardWheelZoom(1.8, -100, 0, 800)).toBeGreaterThan(1.8)
  })
})

test("recovering an old draft retains authoritative tasks and never resurrects removed cards", () => {
  const source = newBoardCard("source", "image")
  const local = { ...emptyBoard(), cards: [source, newBoardCard("removed", "image"), newBoardCard("new", "image")] }
  local.cards[0].draft.prompt = "本地未保存输入"
  const remoteSource = newBoardCard("source", "image")
  remoteSource.currentGenerationID = "accepted-task"
  remoteSource.taskLinks = [
    {
      generationID: "accepted-task",
      submissionID: "request-1",
      visible: true,
      snapshot: { prompt: "实际提交输入", settings: { ...remoteSource.draft.settings }, references: [] },
    },
  ]
  const restored = recoverBoardDraft({ ...emptyBoard(), cards: [remoteSource], removedCardIDs: ["removed"] }, local)
  expect(restored.cards.map((card) => card.id)).toEqual(["source", "new"])
  expect(restored.cards[0].draft.prompt).toBe("本地未保存输入")
  expect(restored.cards[0].currentGenerationID).toBe("accepted-task")
  expect(restored.cards[0].taskLinks[0].snapshot.prompt).toBe("实际提交输入")
})
