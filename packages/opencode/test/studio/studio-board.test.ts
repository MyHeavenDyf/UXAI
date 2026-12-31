import { boardTemplateContent } from "@opencode-ai/core/studio-board-template"
import { boardEdit, undoBoardEdit } from "@opencode-ai/core/studio-board-edit"
import { expect, test } from "bun:test"
import path from "node:path"
import { BoardSnapshot, BOARD_UPSCALE_PROMPT, BOARD_CUTOUT_PROMPT, boardEdgeError, boardDraftReferences, changeBoardVideoInputMode, recoverBoardDraft, emptyBoard, newBoardCard, type BoardSubmission } from "@opencode-ai/core/studio-board"
import { Database, eq, inArray, sql } from "@/storage/db"
import { Instance } from "@/project/instance"
import { SessionID, MessageID, PartID } from "@/session/schema"
import { SessionTable } from "@/session/session.sql"
import { Session } from "@/session/session"
import { createGeneration, cancelGeneration, rebootGeneration, refreshGeneration } from "@/studio/studio-service"
import { StudioGenerationTable } from "@/studio/studio-generation.sql"
import { backfillStudioHistory, listStudioHistoryMedia, flushStudioHistoryMaintenance, materializeStudioGeneration } from "@/studio/studio-history-service"
import { StudioBoardOperationTable, StudioBoardTable } from "@/studio/studio-board.sql"
import { boardRebootBaseline, boardRebootFailedAgain } from "@/studio/studio-board-reboot"
import {
  getBoard,
  importBoardGeneration,
  saveBoard,
  validateBoardSubmission,
  attachBoardGeneration,
  previousBoardSubmission,
  boardRebootOperation,
  finishBoardReboot,
  boardCovers,
} from "@/studio/studio-board-service"
import { provideTestInstance, tmpdir } from "../fixture/fixture"
import { boardPrompt, boardReferenceNames } from "@opencode-ai/core/studio-board-mention"
import { withStudioSubmission, isStudioSessionGenerating, hasActiveStudioSubmissions } from "@/studio/prompt-recommendation-state"

function session(mode?: "board" | "conversation") {
  const id = SessionID.descending()
  Database.use((db) =>
    db
      .insert(SessionTable)
      .values({
        id,
        project_id: Instance.project.id,
        slug: id,
        directory: Instance.directory,
        title: "Studio board test",
        version: "test",
        agent: "octo_studio",
        studio_mode: mode,
        time_created: Date.now(),
        time_updated: Date.now(),
      })
      .run(),
  )
  return id
}
function task(sessionID: SessionID, id: string, status: typeof StudioGenerationTable.$inferInsert.status = "failed") {
  Database.use((db) =>
    db
      .insert(StudioGenerationTable)
      .values({
        id,
        session_id: sessionID,
        directory: Instance.directory,
        assistant_message_id: MessageID.ascending(),
        tool_part_id: PartID.ascending(),
        provider: "internel",
        capability: "image.generate",
        status,
        request: { input: { prompt: "原始输入" } },
        result: status === "succeeded" ? { images: [{ id: "image-1", url: "https://example.test/image.png" }] } : null,
        next_poll_at: Number.MAX_SAFE_INTEGER,
        time_created: Date.now(),
        time_updated: Date.now(),
      })
      .run(),
  )
}

test.each(["prompt", "settings", "assets", "references", "mentions", "edges", "continuation"])(
  "asset import rejects an existing unsubmitted %s without modifying the board", async (field) => {
    await using dir = await tmpdir()
    await provideTestInstance({ directory: dir.path, fn: async () => {
      using cleanup = { [Symbol.dispose]() {
        Database.use((db) => db.delete(SessionTable).where(eq(SessionTable.directory, dir.path)).run())
      } }
      const id = session("board")
      task(session("conversation"), `nonblank-${field}`, "succeeded")
      const card = newBoardCard("edited", "image")
      saveBoard(id, 0, { ...emptyBoard(), cards: [card] })
      const document = getBoard(id).document
      const target = document.cards[0]
      if (field === "prompt") target.draft.prompt = "未提交的输入"
      if (field === "settings") target.draft.settings.count = 3
      if (field === "assets") target.draft.assets = [{ id: "ref", name: "ref.png", url: "ref.png", role: "reference" }]
      if (field === "references") target.draft.references = [{ sourceID: "source", generationID: "g", mediaID: "m", title: "ref", image: "ref.png", role: "reference" }]
      if (field === "mentions") target.draft.mentions = [{ sourceID: "source", generationID: "g", mediaID: "m", start: 0, end: 3 }]
      if (field === "edges") {
        document.cards.push(newBoardCard("source", "image"))
        document.draftEdges.push({ id: "edge", sourceID: "source", targetID: card.id, role: "reference" })
      }
      if (field === "continuation") target.continuation = { ...target.draft, prompt: "旧版草稿" }
      Database.use((db) => db.update(StudioBoardTable).set({ document }).where(eq(StudioBoardTable.session_id, id)).run())
      const before = getBoard(id)
      expect(() => importBoardGeneration(id, { revision: 1, cardID: card.id, submissionID: crypto.randomUUID(),
        generationID: `nonblank-${field}`, mediaID: "image-1" })).toThrow("空白")
      expect(getBoard(id)).toEqual(before)
      expect(Database.use((db) => db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.session_id, id)).all())).toHaveLength(0)
      await flushStudioHistoryMaintenance(dir.path)
    } })
  },
)

test("same-name reference aliases validate after persistence while legacy numbered submissions remain accepted", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    using cleanup = { [Symbol.dispose]() {
      Database.use((db) => db.delete(SessionTable).where(eq(SessionTable.directory, dir.path)).run())
    } }
    const id = session("board")
    const card = newBoardCard("same-name-target", "image")
    card.draft.assets = await Promise.all(["a", "b"].map(async (key) => {
      const url = path.join(dir.path, ".octo", id, "uploads", `${key}.png`)
      await Bun.write(url, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=", "base64"))
      return { id: key, name: "person@home.png", url, role: "reference" as const }
    }))
    const document = { ...emptyBoard(), cards: [card] }
    const raw = boardDraftReferences(document, card.id, () => undefined)
    Object.assign(card.draft, boardPrompt({ prompt: "使用@参考图2和@参考图1" }, raw, true))
    saveBoard(id, 0, document)
    const references = boardReferenceNames(card.draft, raw)
    expect(references.map((reference) => reference.title)).toEqual(["person@home_1.png", "person@home_2.png"])
    const submission = { cardID: card.id, submissionID: crypto.randomUUID(), revision: 1,
      snapshot: { prompt: card.draft.prompt, settings: card.draft.settings, references } }
    expect(validateBoardSubmission(id, submission).card.draft.mentions?.map((mention) => mention.mediaID)).toEqual(["b", "a"])
    expect(validateBoardSubmission(id, { ...submission, snapshot: { ...submission.snapshot,
      prompt: "使用@参考图2和@参考图1", references: raw } }).card.id).toBe(card.id)
    expect(() => validateBoardSubmission(id, { ...submission, snapshot: { ...submission.snapshot,
      references: references.map((reference) => ({ ...reference, image: "other.png" })) } })).toThrow("参考图已变化")
    await flushStudioHistoryMaintenance(dir.path)
  } })
})

test("uploaded cards persist without entering assets, reject generation and validate file ownership and type", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const source = newBoardCard("uploaded", "image")
    source.uploadedImage = { id: "photo", name: "photo.png", url: path.join(dir.path, ".octo", id, "uploads/photo.png"),
      mime: "image/png", width: 1, height: 1 }
    await Bun.write(source.uploadedImage.url, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=", "base64"))
    const document = { ...emptyBoard(), cards: [source] }
    saveBoard(id, 0, document)
    expect(getBoard(id).document.cards[0]).toEqual(source)
    expect(listStudioHistoryMedia(dir.path).items).toEqual([])
    expect(Database.use((db) => db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.session_id, id)).all())).toEqual([])
    expect(() => validateBoardSubmission(id, {
      cardID: source.id, revision: 1, submissionID: crypto.randomUUID(),
      snapshot: { prompt: "生成", settings: source.draft.settings, references: [] },
    })).toThrow("上传图片卡片不支持生成任务")
    expect(() => saveBoard(id, 1, { ...document, cards: [{ ...source, uploadedImage: { ...source.uploadedImage!, url: "/other.png" } }] })).toThrow("不能由保存操作改写")
    expect(() => saveBoard(id, 1, { ...document, cards: [{ ...source, draft: { ...source.draft, prompt: "不允许输入" } }] })).toThrow("不能包含生成任务或输入草稿")
    const invalid = newBoardCard("invalid", "image")
    invalid.uploadedImage = { ...source.uploadedImage, url: path.join(dir.path, "outside.png") }
    expect(() => saveBoard(id, 1, { ...document, cards: [source, invalid] })).toThrow("不属于当前会话")
    invalid.uploadedImage.url = path.join(dir.path, ".octo", id, "uploads/fake.png")
    await Bun.write(invalid.uploadedImage.url, "not an image")
    expect(() => saveBoard(id, 1, { ...document, cards: [source, invalid] })).toThrow("PNG、JPG 或 WebP")
    await flushStudioHistoryMaintenance(dir.path)
  } })
})

test.each([
  ["PNG", "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII="],
  ["WebP", "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA"],
])("uploaded %s images declared as JPEG can be saved and saved again", async (_format, content) => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const source = newBoardCard("uploaded", "image")
    source.uploadedImage = { id: "photo", name: "photo.jpg", url: path.join(dir.path, ".octo", id, "uploads/photo.jpg"),
      mime: "image/jpeg", width: 1, height: 1 }
    await Bun.write(source.uploadedImage.url, Buffer.from(content, "base64"))
    const document = { ...emptyBoard(), cards: [source] }
    expect(saveBoard(id, 0, document).revision).toBe(1)
    expect(getBoard(id).document.cards[0]).toEqual(source)
    source.position.x += 100
    expect(saveBoard(id, 1, document).revision).toBe(2)
    expect(getBoard(id).document.cards[0]).toEqual(source)
    await flushStudioHistoryMaintenance(dir.path)
  } })
})

test.each([
  ["GIF", Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64")],
  ["empty", Buffer.alloc(0)],
  ["oversized PNG", Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(10 * 1024 * 1024)])],
])("uploaded %s files declared as JPEG are still rejected", async (_format, content) => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const source = newBoardCard("uploaded", "image")
    source.uploadedImage = { id: "photo", name: "photo.jpg", url: path.join(dir.path, ".octo", id, "uploads/photo.jpg"),
      mime: "image/jpeg", width: 1, height: 1 }
    await Bun.write(source.uploadedImage.url, content)
    expect(() => saveBoard(id, 0, { ...emptyBoard(), cards: [source] })).toThrow("PNG、JPG 或 WebP")
    expect(getBoard(id).revision).toBe(0)
    expect(getBoard(id).document.cards).toEqual([])
    await flushStudioHistoryMaintenance(dir.path)
  } })
})

test.each(["image.upscale", "image.cutout", "image.inpaint", "image.outpaint"] as const)(
  "%s accepts uploaded sources and keeps its snapshot after the source card is deleted", async (capability) => {
    await using dir = await tmpdir()
    await provideTestInstance({ directory: dir.path, fn: async () => {
      const id = session("board")
      const source = newBoardCard("uploaded", "image")
      source.uploadedImage = { id: "photo", name: "photo.jpg", url: path.join(dir.path, ".octo", id, "uploads/photo.jpg"),
        mime: "image/jpeg", width: 600, height: 400 }
      await Bun.write(source.uploadedImage.url, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=", "base64"))
      const reference = { sourceID: source.id, generationID: "", mediaID: "photo", title: source.title,
        image: source.uploadedImage.url, role: "reference" as const }
      const child = newBoardCard("derived", "image")
      child.operation = { source: reference, sourceImage: source.uploadedImage.url,
        ...(capability === "image.upscale" ? { capability, mode: "restoration" as const }
          : capability === "image.cutout" ? { capability }
          : capability === "image.inpaint" ? { capability, generateMode: "erase" as const,
            compositeImage: source.uploadedImage.url, brushSize: 40, hasDrawing: true }
          : { capability, sourceWidth: 600, sourceHeight: 400, left: 100, right: 100, top: 0, bottom: 0,
            realWidth: 800, realHeight: 400 }) }
      child.draft.prompt = capability === "image.upscale" ? BOARD_UPSCALE_PROMPT : capability === "image.cutout" ? BOARD_CUTOUT_PROMPT : "编辑图片"
      const target = newBoardCard("target", "image")
      target.draft.prompt = "使用参考图生成"
      const video = newBoardCard("video", "video")
      video.draft.prompt = "镜头缓慢推进"
      const document = { ...emptyBoard(), cards: [source, child, target, video], draftEdges: [
        { id: "derived", sourceID: source.id, targetID: child.id, role: "reference" as const, purpose: "derivation" as const },
        { id: "ref", sourceID: source.id, targetID: target.id, role: "reference" as const },
        { id: "video-ref", sourceID: source.id, targetID: video.id, role: "firstFrame" as const,
          reference: { ...reference, role: "firstFrame" as const } },
      ] }
      saveBoard(id, 0, document)
      expect(validateBoardSubmission(id, { cardID: child.id, submissionID: crypto.randomUUID(), revision: 1,
        snapshot: { ...child.draft, references: [], operation: child.operation } }).card.id).toBe(child.id)
      expect(validateBoardSubmission(id, { cardID: target.id, submissionID: crypto.randomUUID(), revision: 1,
        snapshot: { ...target.draft, references: [reference] } }).card.id).toBe(target.id)
      expect(validateBoardSubmission(id, { cardID: video.id, submissionID: crypto.randomUUID(), revision: 1,
        snapshot: { ...video.draft, references: [{ ...reference, role: "firstFrame" }] } }).card.id).toBe(video.id)
      expect(() => saveBoard(id, 1, { ...document, draftEdges: document.draftEdges.map((edge) =>
        edge.reference ? { ...edge, reference: { ...edge.reference, image: "/wrong.png" } } : edge) })).toThrow("来源图片不一致")
      const removed = { ...document, cards: [child, target, video], draftEdges: [] }
      saveBoard(id, 1, removed)
      expect(saveBoard(id, 2, removed).document.cards[0].operation).toEqual(child.operation)
      const snapshot = BoardSnapshot.parse({ ...child.draft, references: [], operation: child.operation })
      const generationID = `derived-${crypto.randomUUID()}`
      task(id, generationID, "succeeded")
      attachBoardGeneration(id, { cardID: child.id, submissionID: crypto.randomUUID(), revision: 3, snapshot }, generationID)
      const regenerated = newBoardCard("regenerated", "image")
      regenerated.operation = child.operation
      regenerated.regeneration = { sourceID: child.id, generationID, snapshot }
      regenerated.draft = { prompt: snapshot.prompt, settings: snapshot.settings, assets: [], references: [] }
      const board = getBoard(id)
      expect(saveBoard(id, board.revision, { ...board.document, cards: [...board.document.cards, regenerated] })
        .document.cards.at(-1)?.regeneration?.snapshot.operation).toEqual(child.operation)
    } })
  },
)

test("failed reboot reconciliation requires evidence of a new execution", () => {
  const query = (raw: unknown) => ({
    provider: "internel" as const,
    model: "seedream",
    status: "failed" as const,
    rawStatus: 3,
    progress: 0,
    images: [],
    raw,
  })
  const old = { execution_id: "old", status: 3, timestamp: { start: Date.now() - 60000 } }
  const baseline = boardRebootBaseline(query({ result: { results_v2: [old] } }))
  const failed = (execution: typeof old) => query({ result: { results_v2: [execution] } })
  expect(boardRebootFailedAgain(failed(old), baseline)).toBe(false)
  expect(boardRebootFailedAgain(query({}), baseline)).toBe(false)
  expect(boardRebootFailedAgain(failed({ ...old, execution_id: "new" }), null)).toBe(false)
  expect(boardRebootFailedAgain(failed({ ...old, execution_id: "new" }), baseline)).toBe(true)
  expect(boardRebootFailedAgain(failed({ ...old, timestamp: { start: old.timestamp.start + 1 } }), baseline)).toBe(
    false,
  )
  expect(boardRebootFailedAgain(failed({ ...old, timestamp: { start: baseline.capturedAt + 1000 } }), baseline)).toBe(
    true,
  )
  expect(boardRebootFailedAgain(failed({ ...old, status: 1, execution_id: "new" }), baseline)).toBe(false)
  const missing = boardRebootBaseline(query({}))
  expect(boardRebootFailedAgain(failed(old), missing)).toBe(false)
  expect(boardRebootFailedAgain(failed({ ...old, timestamp: { start: missing.capturedAt + 1000 } }), missing)).toBe(
    true,
  )
  expect(
    boardRebootFailedAgain(failed({ ...old, timestamp: { start: Math.ceil(missing.capturedAt / 1000) + 1 } }), missing),
  ).toBe(true)
})

test("unsupported templates reject uploaded references despite a positive stored reference count", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const card = newBoardCard("target", "image")
    card.draft.settings.styleModel = "seedream-5-pro"
    card.draft.styleTemplate = { definition: { idx: 1, title: "不支持参考图", usage_instructions: "", example_images: [],
      template_type: "extract_style", style_description: { overview: "水彩" }, prompt_setting: "optional",
      reference_image_setting: "not_supported", reference_image_count: 3 }, input: { custom: "", mainPrompt: "", extraPrompt: "" } }
    const initial = saveBoard(id, 0, { ...emptyBoard(), cards: [card] })
    const legacy = structuredClone(initial.document)
    legacy.cards[0].draft.assets = [{ id: "old", name: "旧图.png", role: "reference",
      url: path.join(dir.path, ".octo", id, "uploads", "old.png") }]
    expect(() => saveBoard(id, initial.revision, legacy)).toThrow("参考图数量超过当前模板上限")
    Database.use((db) => db.update(StudioBoardTable).set({ document: legacy }).where(eq(StudioBoardTable.session_id, id)).run())
    const kept = saveBoard(id, initial.revision, legacy)
    expect(kept.document.cards[0].draft.assets).toHaveLength(1)
    const cleaned = structuredClone(kept.document)
    cleaned.cards[0].draft.assets = []
    const saved = saveBoard(id, kept.revision, cleaned)
    expect(() => saveBoard(id, saved.revision, legacy)).toThrow("参考图数量超过当前模板上限")
    expect(getBoard(id).document.cards[0].draft.assets).toHaveLength(0)
  } })
})

test.each(["image", "video"] as const)("existing %s connections do not exempt new uploaded references from capacity checks", async (kind) => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const sources = Array.from({ length: 4 }, (_, index) => newBoardCard(`source-${index}`, "image"))
    const target = newBoardCard("target", kind)
    target.draft.settings.styleModel = "seedream-5-pro"
    target.draft.settings.videoInputMode = "multi-reference"
    const saved = saveBoard(id, 0, { ...emptyBoard(), cards: [...sources, target], draftEdges: sources.map((source, index) => ({
      id: `edge-${index}`, sourceID: source.id, targetID: target.id, role: "reference" as const,
    })) })
    const changed = structuredClone(saved.document)
    changed.cards.at(-1)!.draft.assets.push({ id: "new-upload", name: "new.png", role: "reference",
      url: path.join(dir.path, ".octo", id, "uploads", "new.png") })
    expect(() => saveBoard(id, saved.revision, changed)).toThrow("参考图数量超过当前模型上限")
    expect(getBoard(id).revision).toBe(saved.revision)
    changed.draftEdges = changed.draftEdges.slice(1)
    const accepted = saveBoard(id, saved.revision, changed)
    expect(accepted.document.draftEdges).toHaveLength(3)
    expect(accepted.document.cards.at(-1)!.draft.assets).toHaveLength(1)
  } })
})

test.each(["image", "video"] as const)("legacy over-capacity %s boards save and recover without allowing new excess connections or generation", async (kind) => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const generationID = `legacy-capacity-${id}`
    task(id, generationID, "succeeded")
    const sources = Array.from({ length: 6 }, (_, index) => {
      const card = newBoardCard(`source-${index}`, "image")
      card.initialMedia = { sourceID: card.id, generationID, mediaID: "image-1", title: card.title,
        image: "https://example.test/image.png", role: "reference" }
      return card
    })
    const target = newBoardCard("target", kind)
    target.draft.prompt = "旧版草稿"
    target.draft.settings.styleModel = "seedream-5-pro"
    target.draft.settings.videoInputMode = "multi-reference"
    const initial = saveBoard(id, 0, { ...emptyBoard(), cards: [...sources, target] })
    const document = { ...initial.document, draftEdges: sources.slice(0, 5).map((source, index) => ({
      id: `edge-${index}`, sourceID: source.id, targetID: target.id, role: "reference" as const,
    })) }
    expect(() => saveBoard(id, initial.revision, document)).toThrow("参考图数量超过当前模型上限")
    // Persist the over-capacity connections as an older application could.
    Database.use((db) => db.update(StudioBoardTable).set({ document }).where(eq(StudioBoardTable.session_id, id)).run())
    const edited = structuredClone(document)
    edited.cards.at(-1)!.position.x = 400
    const saved = saveBoard(id, initial.revision, edited)
    expect(saved.document.draftEdges).toEqual(document.draftEdges)
    const recovered = recoverBoardDraft(saved.document, edited)
    expect(recovered.draftEdges).toEqual(document.draftEdges)
    const restored = saveBoard(id, saved.revision, undoBoardEdit(recovered, boardEdit(document, edited)))
    expect(restored.document.cards.at(-1)!.position).toEqual(target.position)
    expect(restored.document.draftEdges).toEqual(document.draftEdges)
    const uploaded = structuredClone(restored.document)
    uploaded.cards.at(-1)!.draft.assets.push({ id: "new-upload", name: "new.png", role: "reference",
      url: path.join(dir.path, ".octo", id, "uploads", "new.png") })
    expect(() => saveBoard(id, restored.revision, uploaded)).toThrow("参考图数量超过当前模型上限")
    const references = boardDraftReferences(restored.document, target.id, () => "https://example.test/image.png")
    expect(references).toHaveLength(5)
    expect(() => validateBoardSubmission(id, { cardID: target.id, revision: restored.revision,
      submissionID: crypto.randomUUID(), snapshot: { ...target.draft, references } })).toThrow("参考图数量超过模型上限")
    const added = { ...restored.document, draftEdges: [...restored.document.draftEdges,
      { id: "added", sourceID: sources[5].id, targetID: target.id, role: "reference" as const }] }
    expect(() => saveBoard(id, restored.revision, added)).toThrow("参考图数量超过当前模型上限")
    const rebound = { ...restored.document, draftEdges: restored.document.draftEdges.map((edge, index) =>
      index ? edge : { ...edge, sourceID: sources[5].id }) }
    expect(() => saveBoard(id, restored.revision, rebound)).toThrow("参考图数量超过当前模型上限")
    const removed = saveBoard(id, restored.revision, { ...restored.document, draftEdges: restored.document.draftEdges.slice(1) })
    expect(removed.document.draftEdges).toHaveLength(4)
    expect(() => saveBoard(id, removed.revision, restored.document)).toThrow("参考图数量超过当前模型上限")
    const fresh = newBoardCard("fresh", kind)
    fresh.draft.settings = target.draft.settings
    expect(() => saveBoard(id, removed.revision, { ...removed.document, cards: [...removed.document.cards, fresh],
      draftEdges: document.draftEdges.map((edge) => ({ ...edge, targetID: fresh.id })) })).toThrow("参考图数量超过当前模型上限")
    expect(getBoard(id).revision).toBe(removed.revision)
    const stale = { ...restored.document, archivedReferenceInputs: [{ token: crypto.randomUUID(), cardID: target.id, inputs: {} }],
      restoreReferenceRequests: [{ token: crypto.randomUUID(), cardID: target.id }] }
    expect(() => saveBoard(id, removed.revision, stale)).toThrow("参考图数量超过当前模型上限")
    expect(Object.keys(removed.document)).not.toContain("archivedReferenceInputs")
    expect(Object.keys(removed.document)).not.toContain("archivedEdges")
    const recoveredSave = saveBoard(id, removed.revision, recoverBoardDraft(removed.document, restored.document))
    expect(recoveredSave.document.draftEdges).toHaveLength(4)
    const sourceRemoved = saveBoard(id, recoveredSave.revision, { ...recoveredSave.document,
      cards: recoveredSave.document.cards.filter((card) => card.id !== sources[0].id) })
    const draft = recoverBoardDraft(sourceRemoved.document, restored.document)
    expect(saveBoard(id, sourceRemoved.revision, draft).document.draftEdges).toHaveLength(4)
  } })
})

test.each(["image", "video"] as const)("cleaned legacy excess %s uploads cannot be reintroduced using obsolete credentials", async (kind) => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const card = newBoardCard("target", kind)
    card.draft.settings.styleModel = "seedream-5-pro"
    card.draft.settings.videoInputMode = "multi-reference"
    const initial = saveBoard(id, 0, { ...emptyBoard(), cards: [card] })
    const original = structuredClone(initial.document)
    original.cards[0].draft.assets = Array.from({ length: 5 }, (_, index) => ({ id: `upload-${index}`, name: `${index}.png`,
      url: path.join(dir.path, ".octo", id, "uploads", `${index}.png`), role: "reference" as const }))
    Database.use((db) => db.update(StudioBoardTable).set({ document: original }).where(eq(StudioBoardTable.session_id, id)).run())
    const changed = structuredClone(original)
    changed.cards[0].draft.assets.pop()
    const saved = saveBoard(id, initial.revision, changed)
    expect(() => saveBoard(id, saved.revision, original)).toThrow("参考图数量超过当前模型上限")
    expect(Object.keys(saved.document)).not.toContain("archivedReferenceInputs")
    expect(getBoard(id).document.cards[0].draft.assets).toHaveLength(4)
    expect(saveBoard(id, saved.revision, recoverBoardDraft(saved.document, original)).document.cards[0].draft.assets).toHaveLength(4)
  } })
})

test.each(["image", "video"] as const)("ordinary card restore credentials do not restore legacy excess %s inputs", async (kind) => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const card = newBoardCard("target", kind)
    card.draft.settings.styleModel = "seedream-5-pro"
    card.draft.settings.videoInputMode = "multi-reference"
    const initial = saveBoard(id, 0, { ...emptyBoard(), cards: [card] })
    const original = structuredClone(initial.document)
    original.cards[0].draft.assets = Array.from({ length: 5 }, (_, index) => ({ id: `upload-${index}`, name: `${index}.png`,
      url: path.join(dir.path, ".octo", id, "uploads", `${index}.png`), role: "reference" as const }))
    Database.use((db) => db.update(StudioBoardTable).set({ document: original }).where(eq(StudioBoardTable.session_id, id)).run())
    const deleted = saveBoard(id, initial.revision, { ...original, cards: [] })
    const archived = deleted.document.archivedCards[0]
    const restored = { ...deleted.document, cards: [archived.card], restoreRequests: [{ cardID: card.id, token: archived.token }] }
    expect(() => saveBoard(id, deleted.revision, restored)).toThrow("参考图数量超过当前模型上限")
    const cleaned = structuredClone(restored)
    cleaned.cards[0].draft.assets.pop()
    expect(saveBoard(id, deleted.revision, cleaned).document.cards[0].draft.assets).toHaveLength(4)
  } })
})

function legacyFrameBoard(id: SessionID, reversed = false, pinned = false) {
  const source = newBoardCard("legacy-source", "image")
  const target = newBoardCard("legacy-target", "video")
  target.draft.prompt = "旧版视频草稿"
  target.draft.settings.videoInputMode = "first-last-frame"
  const initial = saveBoard(id, 0, { ...emptyBoard(), cards: [source, target] })
  const generationID = `legacy-source-${id}`
  task(id, generationID, "succeeded")
  if (pinned) Database.use((db) => db.update(StudioGenerationTable).set({ result: { images: [
    { id: "image-1", url: "https://example.test/image.png" },
    { id: "image-2", url: "https://example.test/last.png" },
  ] } }).where(eq(StudioGenerationTable.id, generationID)).run())
  attachBoardGeneration(id, { cardID: source.id, revision: initial.revision, submissionID: crypto.randomUUID(),
    snapshot: { prompt: "旧版上游", settings: source.draft.settings, references: [] } }, generationID)
  const board = getBoard(id)
  board.document.cards[0].cover = { generationID, mediaID: "image-1" }
  board.document.cards[0].preview = board.document.cards[0].cover
  const references = (["firstFrame", "lastFrame"] as const).map((role) => ({ sourceID: source.id,
    generationID, mediaID: pinned && role === "lastFrame" ? "image-2" : "image-1", title: source.title,
    image: pinned && role === "lastFrame" ? "https://example.test/last.png" : "https://example.test/image.png", role }))
  const historyID = `legacy-video-${id}`
  task(id, historyID)
  Database.use((db) => db.update(StudioGenerationTable).set({ capability: "video.generate" }).where(eq(StudioGenerationTable.id, historyID)).run())
  board.document.cards[1].currentGenerationID = historyID
  board.document.cards[1].taskLinks = [{ generationID: historyID, submissionID: crypto.randomUUID(), visible: true,
    snapshot: { prompt: "旧版任务提示词", settings: target.draft.settings, references } }]
  board.document.draftEdges = (reversed ? references.toReversed() : references).map((reference) => ({
    id: `legacy-${reference.role}`, sourceID: source.id, targetID: target.id, role: reference.role,
    ...(pinned ? { reference } : {}),
  }))
  // Seed the stored document as an older application would have saved it.
  Database.use((db) => db.update(StudioBoardTable).set({ document: board.document }).where(eq(StudioBoardTable.session_id, id)).run())
  return getBoard(id)
}

test.each([false, true].flatMap((reversed) => [false, true].map((pinned) => ({ reversed, pinned }))))(
  "legacy dual-frame boards remain editable and reject new duplicate edges ($reversed, $pinned)", async ({ reversed, pinned }) => {
    await using dir = await tmpdir()
    await provideTestInstance({ directory: dir.path, fn: async () => {
      const id = session("board")
      const original = legacyFrameBoard(id, reversed, pinned)
      const history = structuredClone(original.document.cards[1].taskLinks)
      const edited = structuredClone(original.document)
      edited.viewport.x = 120
      edited.cards[1].position.x = 400
      edited.cards[1].draft.prompt = "修改后的旧画布提示词"
      const saved = saveBoard(id, original.revision, edited)
      expect(saved.document.draftEdges).toEqual(original.document.draftEdges)
      expect(getBoard(id).document.cards[1].taskLinks).toEqual(history)
      const references = boardDraftReferences(saved.document, "legacy-target", () => "https://example.test/image.png")
      expect(validateBoardSubmission(id, { cardID: "legacy-target", revision: saved.revision, submissionID: crypto.randomUUID(),
        snapshot: { ...saved.document.cards[1].draft, references } }).input.snapshot.references).toEqual(references)
      Array.of(false, true).forEach((prepend) => {
        const changed = structuredClone(saved.document)
        const originalEdge = changed.draftEdges[0]
        const edge = { ...originalEdge, id: "new-duplicate", role: "reference" as const,
          ...(originalEdge.reference ? { reference: { ...originalEdge.reference, role: "reference" as const } } : {}) }
        changed.draftEdges = prepend ? [edge, ...changed.draftEdges] : [...changed.draftEdges, edge]
        expect(() => saveBoard(id, saved.revision, changed)).toThrow("参考连接已存在")
      })
      const reassigned = structuredClone(saved.document)
      reassigned.cards.push(newBoardCard("different-source", "image"))
      reassigned.draftEdges = reassigned.draftEdges.map((edge) => ({ ...edge, sourceID: "different-source" }))
      expect(() => saveBoard(id, saved.revision, reassigned)).toThrow("参考连接已存在")
      expect(getBoard(id).revision).toBe(saved.revision)
      if (pinned) {
        const tampered = structuredClone(saved.document)
        tampered.draftEdges[0].reference!.image = "https://example.test/forged.png"
        expect(() => saveBoard(id, saved.revision, tampered)).toThrow("参考连接已存在")
      }
      const swapped = structuredClone(saved.document)
      swapped.draftEdges = swapped.draftEdges.map((edge) => {
        const role = edge.role === "firstFrame" ? "lastFrame" as const : "firstFrame" as const
        return { ...edge, role, ...(edge.reference ? { reference: { ...edge.reference, role } } : {}) }
      })
      expect(saveBoard(id, saved.revision, swapped).document.cards[1].taskLinks).toEqual(history)
    } })
  },
)

test("deleted legacy duplicate edges cannot be restored with obsolete credentials", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const original = legacyFrameBoard(id)
    const changed = { ...original.document, draftEdges: original.document.draftEdges.slice(0, 1) }
    const saved = saveBoard(id, original.revision, changed)
    expect(Object.keys(saved.document)).not.toContain("archivedEdges")
    const plain = { ...saved.document, draftEdges: original.document.draftEdges }
    expect(() => saveBoard(id, saved.revision, plain)).toThrow("参考连接已存在")
    const token = crypto.randomUUID()
    const forged = { ...plain, archivedEdges: [{ token, edge: original.document.draftEdges[1], peers: [] }],
      restoreEdgeRequests: [{ edgeID: "legacy-lastFrame", token }] }
    expect(() => saveBoard(id, saved.revision, forged)).toThrow("参考连接已存在")
    const recovered = recoverBoardDraft(saved.document, plain)
    expect(recovered.draftEdges).toEqual(changed.draftEdges)
    expect(saveBoard(id, saved.revision, recovered).document.draftEdges).toEqual(changed.draftEdges)
  } })
})

test("legacy mode conversion permanently merges duplicate sources", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const original = legacyFrameBoard(id, true, true)
    const converted = changeBoardVideoInputMode(original.document, "legacy-target", "multi-reference",
      boardDraftReferences(original.document, "legacy-target", () => "https://example.test/image.png"))
    const saved = saveBoard(id, original.revision, converted)
    expect(saved.document.draftEdges).toHaveLength(1)
    expect(saved.document.draftEdges[0]).toMatchObject({ id: "legacy-firstFrame", role: "reference" })
    expect(() => saveBoard(id, saved.revision, undoBoardEdit(saved.document, boardEdit(original.document, converted))))
      .toThrow("参考连接已存在")
    expect(getBoard(id).document.cards[1].taskLinks).toEqual(original.document.cards[1].taskLinks)
  } })
})

test.each(["firstFrame", "lastFrame"] as const)("saving rejects duplicate card connections across a %s and another frame port", async (role) => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const source = newBoardCard("source", "image")
    const other = newBoardCard("other", "image")
    const target = newBoardCard("target", "video")
    target.draft.settings.videoInputMode = "first-last-frame"
    const saved = saveBoard(id, 0, { ...emptyBoard(), cards: [source, other, target],
      draftEdges: [{ id: "existing", sourceID: source.id, targetID: target.id, role }] })
    const next = role === "firstFrame" ? "lastFrame" : "firstFrame"
    const changed = structuredClone(saved.document)
    changed.draftEdges.push({ id: "duplicate", sourceID: source.id, targetID: target.id, role: next })
    expect(() => saveBoard(id, saved.revision, changed)).toThrow("参考连接已存在")
    expect(getBoard(id).revision).toBe(saved.revision)
    changed.draftEdges[1].sourceID = other.id
    expect(saveBoard(id, saved.revision, changed).document.draftEdges).toHaveLength(2)
  } })
})

test("board revision, immutable card types, ownership and duplicate IDs", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({
    directory: dir.path,
    fn: async () => {
      const id = session("board")
      const draft = { ...emptyBoard(), cards: [newBoardCard("card-a", "image")] }
      expect(saveBoard(id, 0, draft).revision).toBe(1)
      expect(() => saveBoard(id, 0, draft)).toThrow("其他窗口")
      expect(() => saveBoard(id, 1, { ...draft, cards: [{ ...draft.cards[0], kind: "video" }] })).toThrow("卡片类型")
      expect(getBoard(id).document.cards[0].kind).toBe("image")
      expect(() => getBoard(session("conversation"))).toThrow("画布会话不存在")
      expect(() => saveBoard(id, 1, { ...draft, cards: [...draft.cards, draft.cards[0]] })).toThrow("重复标识")
    },
  })
})

test("saving canvas edits updates its recent-session timestamp, rejected writes do not", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    Database.use((db) => db.update(SessionTable).set({ time_updated: 1 }).where(eq(SessionTable.id, id)).run())
    saveBoard(id, 0, { ...emptyBoard(), cards: [newBoardCard("card", "image")] })
    const updated = Database.use((db) => db.select().from(SessionTable).where(eq(SessionTable.id, id)).get()!.time_updated)
    expect(updated).toBeGreaterThan(1)
    expect(() => saveBoard(id, 0, emptyBoard())).toThrow("其他窗口")
    expect(Database.use((db) => db.select().from(SessionTable).where(eq(SessionTable.id, id)).get()!.time_updated)).toBe(updated)
  } })
})

test.each([0.1, 2, 8])("board zoom %s saves and reloads", async (zoom) => {
  await using dir = await tmpdir()
  await provideTestInstance({
    directory: dir.path,
    fn: async () => {
      const id = session("board")
      const document = { ...emptyBoard(), viewport: { x: 320, y: -160, zoom } }
      expect(saveBoard(id, 0, document).document).toEqual(document)
      expect(getBoard(id).document).toEqual(document)
    },
  })
})

test.each([
  { model: "qwen", width: undefined, height: undefined, valid: false },
  { model: "qwen", width: 1280, height: undefined, valid: false },
  { model: "qwen", width: 2200, height: 2200, valid: false },
  { model: "qwen", width: 1280, height: 1280, valid: true },
  { model: "seedream-5-pro", width: 1280, height: 720, valid: true },
  { model: "seedream-5-pro", width: 3000, height: 3000, valid: false },
  { model: "seedream-5-pro", width: 120, height: 30000, valid: false },
])("board custom size submission validates $model $width x $height", async (size) => {
  await using dir = await tmpdir()
  await provideTestInstance({
    directory: dir.path,
    fn: async () => {
      const id = session("board")
      const card = newBoardCard("size-card", "image")
      card.draft.prompt = "尺寸校验"
      card.draft.settings = {
        ...card.draft.settings,
        styleModel: size.model,
        isCustom: true,
        width: size.width,
        height: size.height,
      }
      // Draft storage remains readable for legacy data; validation happens at submission.
      saveBoard(id, 0, { ...emptyBoard(), cards: [card] })
      const submission: BoardSubmission = {
        cardID: card.id,
        submissionID: crypto.randomUUID(),
        revision: 1,
        snapshot: { prompt: card.draft.prompt, settings: card.draft.settings, references: [] },
      }
      if (size.valid) {
        expect(validateBoardSubmission(id, submission).input.snapshot.settings.width).toBe(size.width)
        return
      }
      expect(() => validateBoardSubmission(id, submission)).toThrow("自定义尺寸")
    },
  })
})

test("new submissions hide only the failed association and preserve original snapshots", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({
    directory: dir.path,
    fn: async () => {
      const id = session("board")
      const card = newBoardCard("card-a", "image")
      card.draft.prompt = "红色汽车"
      saveBoard(id, 0, { ...emptyBoard(), cards: [card] })
      const first: BoardSubmission = {
        cardID: card.id,
        submissionID: crypto.randomUUID(),
        revision: 1,
        snapshot: { prompt: "红色汽车", settings: { ...card.draft.settings }, references: [] },
      }
      expect(validateBoardSubmission(id, first).card.id).toBe(card.id)
      task(id, "task-old")
      attachBoardGeneration(id, first, "task-old")
      const board = getBoard(id)
      board.document.cards[0].draft.prompt = "蓝色汽车"
      saveBoard(id, board.revision, board.document)
      const second: BoardSubmission = {
        ...first,
        submissionID: crypto.randomUUID(),
        revision: 3,
        replacedGenerationID: "task-old",
        snapshot: { ...first.snapshot, prompt: "蓝色汽车" },
      }
      expect(validateBoardSubmission(id, second).input.snapshot.prompt).toBe("蓝色汽车")
      task(id, "task-new")
      attachBoardGeneration(id, second, "task-new")
      expect(getBoard(id).document.cards).toHaveLength(1)
      const links = getBoard(id).document.cards[0].taskLinks
      expect(links.map((link) => [link.generationID, link.visible])).toEqual([
        ["task-old", false],
        ["task-new", true],
      ])
      expect(links[0].snapshot.prompt).toBe("红色汽车")
      expect(previousBoardSubmission(id, second)).toBe("task-new")
      expect(() =>
        previousBoardSubmission(id, { ...second, snapshot: { ...second.snapshot, prompt: "篡改" } }),
      ).toThrow("同一提交标识")
      expect(() =>
        saveBoard(id, 4, { ...getBoard(id).document, cards: [{ ...getBoard(id).document.cards[0], taskLinks: [] }] }),
      ).toThrow("任务历史")
    },
  })
})

test("retired board tasks reject new work without leaving reboot locks and still replay accepted operations", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({
    directory: dir.path,
    fn: async () => {
      const id = session("board")
      const card = newBoardCard("retired", "image")
      card.draft.prompt = "旧画布任务"
      card.draft.settings.styleModel = "seedream-5-lite"
      saveBoard(id, 0, { ...emptyBoard(), cards: [card] })
      const board: BoardSubmission = {
        cardID: card.id,
        submissionID: crypto.randomUUID(),
        revision: 1,
        snapshot: { prompt: card.draft.prompt, settings: card.draft.settings, references: [] },
      }
      const input = { sessionID: id, capability: "image.generate" as const, prompt: "外层参数", styleModel: "qwen", board }
      await expect(createGeneration(input)).rejects.toThrow("模型已下架或不可用")
      expect(Database.use((db) => db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.session_id, id)).all())).toHaveLength(0)
      task(id, "retired-board-task")
      Database.use((db) => db.update(StudioGenerationTable).set({
        provider_task_id: "retired-provider-task",
        request: { input: { ...input, prompt: card.draft.prompt, styleModel: "seedream-5-lite" } },
      }).where(eq(StudioGenerationTable.id, "retired-board-task")).run())
      attachBoardGeneration(id, board, "retired-board-task")
      const before = getBoard(id)
      expect((await createGeneration(input)).id).toBe("retired-board-task")
      await expect(rebootGeneration("retired-board-task", crypto.randomUUID())).rejects.toMatchObject({
        status: 400,
        message: expect.stringContaining("模型已下架或不可用"),
      })
      expect(getBoard(id)).toEqual(before)
      expect(Database.use((db) => db.select().from(StudioBoardOperationTable).where(eq(StudioBoardOperationTable.session_id, id)).all())).toHaveLength(0)
      const operationID = crypto.randomUUID()
      boardRebootOperation(id, "retired-board-task", "retired-provider-task", operationID)
      finishBoardReboot(operationID)
      expect((await rebootGeneration("retired-board-task", operationID)).id).toBe("retired-board-task")
      expect(getBoard(id).pendingReboots).toHaveLength(0)
    },
  })
})

test("references validate original media membership before submission", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({
    directory: dir.path,
    fn: async () => {
      const id = session("board")
      const source = newBoardCard("source", "image")
      source.draft.prompt = "来源图片"
      const target = newBoardCard("target", "image")
      target.draft.prompt = "新图片"
      saveBoard(id, 0, { ...emptyBoard(), cards: [source, target] })
      const submission: BoardSubmission = {
        cardID: source.id,
        submissionID: crypto.randomUUID(),
        revision: 1,
        snapshot: { prompt: source.draft.prompt, settings: source.draft.settings, references: [] },
      }
      task(id, "success", "succeeded")
      attachBoardGeneration(id, submission, "success")
      const board = getBoard(id)
      board.document.cards[0].cover = { generationID: "success", mediaID: "image-1" }
      board.document.draftEdges.push({ id: "edge", sourceID: "source", targetID: "target", role: "reference" })
      saveBoard(id, board.revision, board.document)
      const next: BoardSubmission = {
        ...submission,
        cardID: target.id,
        submissionID: crypto.randomUUID(),
        revision: 3,
        snapshot: {
          prompt: target.draft.prompt,
          settings: target.draft.settings,
          references: [
            {
              sourceID: "source",
              title: source.title,
              generationID: "success",
              mediaID: "image-1",
              image: "https://example.test/image.png",
              role: "reference",
            },
          ],
        },
      }
      expect(validateBoardSubmission(id, next).input.snapshot.references[0].mediaID).toBe("image-1")
      expect(() => validateBoardSubmission(id, { ...next, snapshot: { ...next.snapshot, references: [] } })).toThrow(
        "参考图已变化",
      )
      const invalid = getBoard(id)
      invalid.document.cards[1].cover = { generationID: "success", mediaID: "image-1" }
      expect(() => saveBoard(id, invalid.revision, invalid.document)).toThrow("媒体不属于当前卡片")
      Database.use((db) =>
        db
          .update(StudioGenerationTable)
          .set({ result: { images: [{ id: "image-1", url: "" }] } })
          .where(eq(StudioGenerationTable.id, "success"))
          .run(),
      )
      expect(() => validateBoardSubmission(id, { ...next, snapshot: { ...next.snapshot, references: [] } })).toThrow(
        "引用媒体不可用",
      )
    },
  })
})

test.each(["firstFrame", "lastFrame"] as const)(
  "%s rejects mixed upload and edge sources without changing the saved revision",
  async (role) => {
    await using dir = await tmpdir()
    await provideTestInstance({
      directory: dir.path,
      fn: async () => {
        const id = session("board")
        const source = newBoardCard("source", "image")
        source.draft.prompt = "来源图片"
        saveBoard(id, 0, { ...emptyBoard(), cards: [source, newBoardCard("target", "video")] })
        const generationID = crypto.randomUUID()
        task(id, generationID, "succeeded")
        attachBoardGeneration(
          id,
          {
            cardID: source.id,
            submissionID: crypto.randomUUID(),
            revision: 1,
            snapshot: { prompt: source.draft.prompt, settings: source.draft.settings, references: [] },
          },
          generationID,
        )
        const board = getBoard(id)
        board.document.cards[0].cover = { generationID, mediaID: "image-1" }
        board.document.cards[1].draft.assets.push({
          id: "frame",
          name: "frame.png",
          url: `${dir.path}/.octo/${id}/uploads/frame.png`,
          role,
        })
        const uploaded = saveBoard(id, board.revision, board.document)
        expect(boardEdgeError(uploaded.document, "source", "target", role)).toBe("该帧已有引用，请先移除")
        uploaded.document.draftEdges.push({ id: "frame-edge", sourceID: "source", targetID: "target", role })
        expect(() => saveBoard(id, uploaded.revision, uploaded.document)).toThrow("同一帧槽位不能存在多个来源")
        expect(getBoard(id).revision).toBe(uploaded.revision)
        uploaded.document.draftEdges[0].role = role === "firstFrame" ? "lastFrame" : "firstFrame"
        const valid = saveBoard(id, uploaded.revision, uploaded.document)
        expect(valid.document.cards[1].draft.assets).toHaveLength(1)
        expect(valid.document.draftEdges).toHaveLength(1)
        valid.document.cards[1].draft.assets.push({
          id: "duplicate",
          name: "duplicate.png",
          url: `${dir.path}/.octo/${id}/uploads/duplicate.png`,
          role: valid.document.draftEdges[0].role,
        })
        expect(() => saveBoard(id, valid.revision, valid.document)).toThrow("同一帧槽位不能存在多个来源")
        expect(getBoard(id).revision).toBe(valid.revision)
      },
    })
  },
)

test("video mode changes carry frame edges into references and restore their roles", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({
    directory: dir.path,
    fn: async () => {
      const id = session("board")
      const source = newBoardCard("source", "image")
      source.draft.prompt = "来源图片"
      const target = newBoardCard("target", "video")
      target.draft.prompt = "视频"
      target.draft.settings.videoInputMode = "first-last-frame"
      saveBoard(id, 0, { ...emptyBoard(), cards: [source, target] })
      task(id, "source-task", "succeeded")
      attachBoardGeneration(
        id,
        {
          cardID: source.id,
          submissionID: crypto.randomUUID(),
          revision: 1,
          snapshot: { prompt: source.draft.prompt, settings: source.draft.settings, references: [] },
        },
        "source-task",
      )
      const board = getBoard(id)
      board.document.cards[0].cover = { generationID: "source-task", mediaID: "image-1" }
      board.document.draftEdges.push({ id: "frame", sourceID: source.id, targetID: target.id, role: "firstFrame" })
      board.document.cards[1].draft.settings.videoInputMode = "multi-reference"
      const saved = saveBoard(id, board.revision, board.document)
      expect(saved.document.draftEdges).toHaveLength(1)
      const reference = {
        sourceID: source.id,
        generationID: "source-task",
        mediaID: "image-1",
        title: source.title,
        image: "https://example.test/image.png",
        role: "reference" as const,
      }
      const snapshot = { prompt: target.draft.prompt, settings: saved.document.cards[1].draft.settings, references: [reference] }
      expect(
        validateBoardSubmission(id, {
          cardID: target.id,
          submissionID: crypto.randomUUID(),
          revision: saved.revision,
          snapshot,
        }).input.snapshot.references,
      ).toEqual([reference])
      expect(() =>
        validateBoardSubmission(id, {
          cardID: target.id,
          submissionID: crypto.randomUUID(),
          revision: saved.revision,
          snapshot: { ...snapshot, references: [] },
        }),
      ).toThrow("参考图已变化")
      saved.document.cards[1].draft.settings.videoInputMode = "first-last-frame"
      const restored = saveBoard(id, saved.revision, saved.document)
      expect(boardDraftReferences(restored.document, target.id, () => "https://example.test/image.png")).toMatchObject([
        { sourceID: source.id, role: "firstFrame" },
      ])
    },
  })
})

test("uploaded references are compared by canonical fields and altered uploads are rejected", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({
    directory: dir.path,
    fn: async () => {
      const id = session("board")
      const card = newBoardCard("upload-card", "image")
      card.draft.prompt = "参考上传图片"
      card.draft.assets.push({
        id: "upload",
        name: "photo.png",
        url: `${dir.path}/.octo/${id}/uploads/photo.png`,
        role: "reference",
      })
      saveBoard(id, 0, { ...emptyBoard(), cards: [card] })
      const submission: BoardSubmission = {
        cardID: card.id,
        submissionID: crypto.randomUUID(),
        revision: 1,
        snapshot: {
          prompt: card.draft.prompt,
          settings: card.draft.settings,
          references: [
            {
              sourceID: "upload:upload",
              title: "photo.png",
              generationID: "",
              mediaID: "upload",
              image: card.draft.assets[0].url,
              role: "reference",
            },
          ],
        },
      }
      expect(validateBoardSubmission(id, submission).input.snapshot.references[0].mediaID).toBe("upload")
      expect(() =>
        validateBoardSubmission(id, {
          ...submission,
          snapshot: {
            ...submission.snapshot,
            references: [{ ...submission.snapshot.references[0], image: "https://example.test/other.png" }],
          },
        }),
      ).toThrow("参考图已变化")
    },
  })
})

test.each(["board", "conversation", undefined] as const)("%s submissions use card locks only for canvas sessions", async (mode) => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session(mode)
    using cleanup = { [Symbol.dispose]() {
      Database.use((db) => db.delete(SessionTable).where(eq(SessionTable.id, id)).run())
    } }
    expect(await withStudioSubmission(id, async () => {
      expect(await isStudioSessionGenerating(id)).toBe(true)
      expect(await hasActiveStudioSubmissions()).toBe(true)
      await expect(withStudioSubmission(id, async () => "duplicate", "first")).rejects.toThrow("SESSION_BUSY")
      await expect(withStudioSubmission(id, async () => "exclusive")).rejects.toThrow("SESSION_BUSY")
      if (mode === "board") {
        expect(await withStudioSubmission(id, async () => "second", "second")).toBe("second")
        await expect(withStudioSubmission(id, async () => { throw new Error("provider rejected") }, "second")).rejects.toThrow("provider rejected")
        expect(await withStudioSubmission(id, async () => "retry", "second")).toBe("retry")
      }
      if (mode !== "board")
        await expect(withStudioSubmission(id, async () => "second", "second")).rejects.toThrow("SESSION_BUSY")
      expect(await isStudioSessionGenerating(id)).toBe(true)
      return "first"
    }, "first")).toBe("first")
    expect(await isStudioSessionGenerating(id)).toBe(false)
    await withStudioSubmission(id, async () => {
      await expect(withStudioSubmission(id, async () => "card", "second")).rejects.toThrow("SESSION_BUSY")
    })
  } })
})

test.each(["creating", "queued", "running", "abnormal"] as const)("%s tasks block only their own canvas card", async (status) => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    using cleanup = { [Symbol.dispose]() {
      Database.use((db) => db.delete(SessionTable).where(eq(SessionTable.directory, dir.path)).run())
    } }
    const cards = [newBoardCard("active", "image"), newBoardCard("available", "image")]
    cards.forEach((card) => { card.draft.prompt = "并行生成" })
    saveBoard(id, 0, { ...emptyBoard(), cards })
    task(id, `active-task-${status}`, status)
    task(id, `failed-task-${status}`)
    cards.forEach((card, index) => attachBoardGeneration(id, {
      cardID: card.id, submissionID: crypto.randomUUID(), revision: getBoard(id).revision,
      snapshot: { prompt: card.draft.prompt, settings: card.draft.settings, references: [] },
    }, index === 0 ? `active-task-${status}` : `failed-task-${status}`))
    const submission = (card: typeof cards[number]) => ({
      cardID: card.id, submissionID: crypto.randomUUID(), revision: getBoard(id).revision,
      snapshot: { prompt: card.draft.prompt, settings: card.draft.settings, references: [] },
    })
    expect(() => validateBoardSubmission(id, submission(cards[0]))).toThrow("活动任务")
    expect(validateBoardSubmission(id, submission(cards[1])).card.id).toBe("available")
    expect(() => boardRebootOperation(id, `active-task-${status}`, "provider-active", crypto.randomUUID())).toThrow("活动任务")
    expect(boardRebootOperation(id, `failed-task-${status}`, "provider-failed", crypto.randomUUID())).toBe("new")
    expect(() => validateBoardSubmission(id, submission(cards[0]))).toThrow("活动任务")
    expect(() => validateBoardSubmission(session("conversation"), submission(cards[1]))).toThrow("画布会话不存在")
  } })
})

test("unresolved reboots block only the linked card until definitively resolved", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({
    directory: dir.path,
    fn: async () => {
      const id = session("board")
      const cards = [newBoardCard("first", "image"), newBoardCard("second", "image")]
      cards.forEach((card) => {
        card.draft.prompt = "再次生成"
      })
      saveBoard(id, 0, { ...emptyBoard(), cards })
      cards.forEach((card) => {
        task(id, card.id)
        attachBoardGeneration(
          id,
          {
            cardID: card.id,
            submissionID: crypto.randomUUID(),
            revision: getBoard(id).revision,
            snapshot: { prompt: card.draft.prompt, settings: card.draft.settings, references: [] },
          },
          card.id,
        )
      })
      const submission: BoardSubmission = {
        cardID: cards[1].id,
        submissionID: crypto.randomUUID(),
        revision: getBoard(id).revision,
        snapshot: { prompt: cards[1].draft.prompt, settings: cards[1].draft.settings, references: [] },
      }
      const operationID = crypto.randomUUID()
      expect(boardRebootOperation(id, "first", "provider-first", operationID)).toBe("new")
      expect(boardRebootOperation(id, "first", "provider-first", operationID)).toBe("pending")
      expect(() => validateBoardSubmission(id, { ...submission, cardID: "first" })).toThrow("等待核对")
      expect(() => boardRebootOperation(id, "first", "provider-first", crypto.randomUUID())).toThrow("等待核对")
      expect(validateBoardSubmission(id, submission).card.id).toBe("second")
      const parallel = crypto.randomUUID()
      expect(boardRebootOperation(id, "second", "provider-second", parallel)).toBe("new")
      expect(() => validateBoardSubmission(id, submission)).toThrow("等待核对")
      finishBoardReboot(parallel)
      finishBoardReboot(operationID, "明确拒绝")
      expect(() => boardRebootOperation(id, "first", "provider-first", operationID)).toThrow("明确拒绝")
      expect(validateBoardSubmission(id, submission).card.id).toBe("second")
      const next = crypto.randomUUID()
      expect(boardRebootOperation(id, "second", "provider-second", next)).toBe("new")
      finishBoardReboot(next)
      expect(boardRebootOperation(id, "second", "provider-second", next, false)).toBe("replay")
      expect(validateBoardSubmission(id, submission).card.id).toBe("second")
    },
  })
})

test("type filtering precedes pagination and old Studio sessions remain conversations", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({
    directory: dir.path,
    fn: async () => {
      const old = session()
      const conversation = session("conversation")
      const board = session("board")
      expect(
        [
          ...Session.listGlobal({
            directory: Instance.directory,
            agent: "octo_studio",
            studio_mode: "board",
            limit: 1,
          }),
        ].map((item) => item.id),
      ).toEqual([board])
      expect(
        [...Session.listGlobal({ directory: Instance.directory, studio_mode: "conversation", limit: 20 })]
          .map((item) => item.id)
          .sort(),
      ).toEqual([old, conversation].sort())
      Database.use((db) => db.delete(SessionTable).where(eq(SessionTable.id, board)).run())
      expect(() => getBoard(board)).toThrow("画布会话不存在")
    },
  })
})

test.each(["stored", "legacy"])(
  "board generation and %s reboot baselines reconcile without duplicate provider calls",
  async (mode) => {
    const requests: {
      task_type?: string
      user?: { idx?: string }
      args?: {
        customer_prompt?: string
        prompt?: string
        mode?: string
        duration?: string
        resolution?: string
        count?: number
        image_list?: { image: string }[]
      }
    }[] = []
    const reboots: { user?: { idx?: string } }[] = []
    const upstreamState = {
      rebootUnknown: true,
      queryStatus: 1,
      queryUnavailable: false,
      executionID: "original-execution",
      executionStart: Date.now() - 60000,
    }
    using upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const route = new URL(request.url).pathname
        if (route === "/create") {
          requests.push((await request.json()) as (typeof requests)[number])
          return Response.json({ resp_code: 200, task_id: "provider-original" })
        }
        if (route === "/reboot") {
          reboots.push((await request.json()) as (typeof reboots)[number])
          if (upstreamState.rebootUnknown) return Response.json({ error: "response lost" }, { status: 503 })
          return Response.json({ resp_code: 200, task_id: "provider-rebooted" })
        }
        if (route === "/cancel") return Response.json({ resp_code: 200, result: true })
        if (route === "/history") return Response.json({ resp_code: 200, result: [] })
        if (upstreamState.queryUnavailable) return Response.json({ error: "unavailable" }, { status: 503 })
        return Response.json({
          resp_code: 200,
          result: {
            status: upstreamState.queryStatus,
            progress: 20,
            error_message: "新一轮执行失败",
            results_v2: [
              {
                execution_id: upstreamState.executionID,
                status: upstreamState.queryStatus,
                timestamp: { start: upstreamState.executionStart },
              },
            ],
            ...(upstreamState.queryStatus === 2
              ? {
                  results: [
                    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
                  ],
                }
              : {}),
          },
        })
      },
    })
    const values = {
      IMAGE_CREATE_TASK_URL: new URL("/create", upstream.url).href,
      IMAGE_QUERY_TASK_BASE_URL: new URL("/query/", upstream.url).href,
      IMAGE_GET_HISTORY_URL: new URL("/history", upstream.url).href,
      IMAGE_CANCEL_TASK_URL: new URL("/cancel", upstream.url).href,
      IMAGE_REBOOT_TASK_URL: new URL("/reboot", upstream.url).href,
      IMAGE_USER_IDX: "board-test",
    }
    const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]))
    using environment = {
      [Symbol.dispose]() {
        Object.entries(previous).forEach(([key, value]) => {
          if (value === undefined) {
            delete process.env[key]
            return
          }
          process.env[key] = value
        })
      },
    }
    Object.entries(values).forEach(([key, value]) => {
      process.env[key] = value
    })
    await using dir = await tmpdir()
    await provideTestInstance({
      directory: dir.path,
      fn: async () => {
        const id = session("board")
        task(id, `previous-unrelated-${mode}`, "succeeded")
        const card = newBoardCard("card-direct", "image")
        card.draft.prompt = "用户输入的原文"
        saveBoard(id, 0, { ...emptyBoard(), cards: [card] })
        const board: BoardSubmission = {
          cardID: card.id,
          submissionID: crypto.randomUUID(),
          revision: 1,
          snapshot: { prompt: card.draft.prompt, settings: card.draft.settings, references: [] },
        }
        const input = {
          sessionID: id,
          capability: "image.generate" as const,
          styleModel: "seedream-5-lite",
          prompt: card.draft.prompt,
          effectivePrompt: "不得继承的旧扩写",
          extra: { userIdx: "current-board-user", studioContext: "不得继承的对话上下文" },
          board,
        }
        const accepted = await createGeneration(input)
        expect((await createGeneration(input)).id).toBe(accepted.id)
        for (const attempt of Array.from({ length: 80 }, (_, index) => index)) {
          const row = Database.use((db) =>
            db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.id, accepted.id)).get(),
          )
          if (row?.provider_task_id) break
          if (attempt === 79) throw new Error("Provider creation did not finish")
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
        expect(requests).toHaveLength(1)
        expect(requests[0].user?.idx).toBe("current-board-user")
        expect(requests[0].args?.customer_prompt).toBe(card.draft.prompt)
        expect(requests[0].args?.prompt).toBe(card.draft.prompt)
        expect(requests[0].args?.mode).toBe("performance")
        const cancelled = await cancelGeneration(accepted.id)
        expect(cancelled.status).toBe("failed")
        upstreamState.queryUnavailable = true
        await expect(rebootGeneration(accepted.id, crypto.randomUUID())).rejects.toMatchObject({ status: 400 })
        expect(getBoard(id).pendingReboots).toHaveLength(0)
        expect(reboots).toHaveLength(0)
        upstreamState.queryUnavailable = false
        upstreamState.queryStatus = 4
        const operationID = crypto.randomUUID()
        const unresolved = rebootGeneration(accepted.id, operationID)
        await expect(unresolved).rejects.toThrow("尚未确认")
        await expect(unresolved).rejects.toMatchObject({ status: 409 })
        expect(getBoard(id).pendingReboots).toEqual([{ cardID: card.id, generationID: accepted.id, operationID }])
        const persisted = Database.use((db) => db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.id, accepted.id)).get())!
        Database.use((db) => db.update(StudioGenerationTable).set({
          request: { ...persisted.request, input: { ...input, styleModel: "seedream-5-lite" } },
        }).where(eq(StudioGenerationTable.id, accepted.id)).run())
        await expect(rebootGeneration(accepted.id, operationID)).rejects.toThrow("上游尚未确认")
        expect(reboots).toHaveLength(1)
        expect(getBoard(id).pendingReboots).toHaveLength(1)
        Database.use((db) => db.update(StudioGenerationTable).set({ request: persisted.request }).where(eq(StudioGenerationTable.id, accepted.id)).run())
        const before = getBoard(id)
        expect(() => saveBoard(id, before.revision, { ...before.document, cards: [] })).toThrow("活动任务")
        upstreamState.queryStatus = 4
        await expect(refreshGeneration(accepted.id)).rejects.toThrow("上游尚未确认")
        expect(getBoard(id).pendingReboots).toHaveLength(1)
        upstreamState.queryUnavailable = true
        await expect(refreshGeneration(accepted.id)).rejects.toMatchObject({ status: 409 })
        expect(getBoard(id).pendingReboots).toHaveLength(1)
        upstreamState.queryUnavailable = false
        const baseline = Database.use((db) =>
          db.select().from(StudioBoardOperationTable).where(eq(StudioBoardOperationTable.id, operationID)).get(),
        )
        expect(baseline?.execution_baseline?.executions[0].execution_id).toBe("original-execution")
        if (mode === "legacy")
          Database.use((db) =>
            db
              .update(StudioBoardOperationTable)
              .set({ execution_baseline: null })
              .where(eq(StudioBoardOperationTable.id, operationID))
              .run(),
          )
        upstreamState.executionID = "reboot-execution"
        upstreamState.executionStart = Date.now() + 1
        upstreamState.queryStatus = 3
        const failedAgain = await refreshGeneration(accepted.id)
        expect(failedAgain.status).toBe("failed")
        expect(failedAgain.error).toBe("新一轮执行失败")
        expect(Number(failedAgain.rawStatus)).toBe(3)
        expect(failedAgain.completedAt).toBeGreaterThanOrEqual(cancelled.completedAt!)
        expect(getBoard(id).pendingReboots).toHaveLength(0)
        expect(() =>
          validateBoardSubmission(id, {
            ...board,
            revision: getBoard(id).revision,
            submissionID: crypto.randomUUID(),
            replacedGenerationID: accepted.id,
          }),
        ).not.toThrow()
        expect((await rebootGeneration(accepted.id, operationID)).error).toBe("新一轮执行失败")
        expect(reboots).toHaveLength(1)
        const runningID = crypto.randomUUID()
        await expect(rebootGeneration(accepted.id, runningID)).rejects.toThrow("尚未确认")
        upstreamState.queryStatus = 1
        const rebooted = await rebootGeneration(accepted.id, runningID)
        expect(rebooted.id).toBe(accepted.id)
        expect(rebooted.status).toBe("running")
        expect(getBoard(id).pendingReboots).toHaveLength(0)
        expect((await rebootGeneration(accepted.id, runningID)).id).toBe(accepted.id)
        expect(reboots).toHaveLength(2)
        expect(reboots[0].user?.idx).toBe("current-board-user")
        expect(getBoard(id).document.cards).toHaveLength(1)
        expect(getBoard(id).document.cards[0].taskLinks).toHaveLength(1)
        await cancelGeneration(accepted.id)
        const refreshID = crypto.randomUUID()
        await expect(rebootGeneration(accepted.id, refreshID)).rejects.toThrow("尚未确认")
        upstreamState.queryStatus = 6
        expect((await refreshGeneration(accepted.id)).status).toBe("queued")
        expect(getBoard(id).pendingReboots).toHaveLength(0)
        expect(reboots).toHaveLength(3)
        await cancelGeneration(accepted.id)
        upstreamState.rebootUnknown = false
        upstreamState.queryStatus = 1
        const confirmedID = crypto.randomUUID()
        expect((await rebootGeneration(accepted.id, confirmedID)).taskId).toBe("provider-rebooted")
        await rebootGeneration(accepted.id, confirmedID)
        expect(reboots).toHaveLength(4)
        await cancelGeneration(accepted.id)
        const stored = getBoard(id)
        const video = newBoardCard("video", "video")
        video.draft.prompt = "镜头缓慢向湖面推进"
        video.draft.settings.duration = "8"
        video.draft.settings.quality = "1080"
        stored.document.cards.push(video)
        const saved = saveBoard(id, stored.revision, stored.document)
        const next = await createGeneration({
          sessionID: id,
          capability: "video.generate",
          prompt: video.draft.prompt,
          board: {
            cardID: video.id,
            submissionID: crypto.randomUUID(),
            revision: saved.revision,
            snapshot: { prompt: video.draft.prompt, settings: video.draft.settings, references: [] },
          },
        })
        for (const attempt of Array.from({ length: 80 }, (_, index) => index)) {
          const row = Database.use((db) =>
            db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.id, next.id)).get(),
          )
          if (row?.provider_task_id) break
          if (attempt === 79) throw new Error("Video creation did not finish")
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
        expect(requests[1].args).toMatchObject({
          prompt: video.draft.prompt,
          duration: "8",
          resolution: "1080p",
          count: 1,
        })
        await cancelGeneration(next.id)
        const multiBoard = getBoard(id)
        const multi = multiBoard.document.cards.find((card) => card.id === video.id)!
        multi.draft.settings.videoInputMode = "multi-reference"
        multi.draft.settings.videoMode = "first_last_frame"
        multi.draft.settings.styleModel = "portrait"
        multi.draft.assets = ["reference", "reference", "firstFrame"].map((role, index) => ({
          id: `multi-${index}`,
          name: `multi-${index}.png`,
          url: `${dir.path}/.octo/${id}/uploads/multi-${index}.png`,
          role: role as "reference" | "firstFrame",
        }))
        await Promise.all(
          multi.draft.assets.map((asset) =>
            Bun.write(
              asset.url,
              Buffer.from(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
                "base64",
              ),
            ),
          ),
        )
        const multiSaved = saveBoard(id, multiBoard.revision, multiBoard.document)
        const multiTask = await createGeneration({
          sessionID: id,
          capability: "video.generate",
          prompt: multi.draft.prompt,
          board: {
            cardID: multi.id,
            submissionID: crypto.randomUUID(),
            revision: multiSaved.revision,
            snapshot: {
              prompt: multi.draft.prompt,
              settings: multi.draft.settings,
              references: boardDraftReferences(multiSaved.document, multi.id, () => undefined),
            },
          },
        })
        for (const attempt of Array.from({ length: 80 }, (_, index) => index)) {
          const row = Database.use((db) =>
            db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.id, multiTask.id)).get(),
          )
          if (row?.provider_task_id) break
          if (attempt === 79) throw new Error("Multi-reference video creation did not finish")
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
        expect(requests[2].task_type).toBe("multi-i2v_seedance")
        expect(requests[2].args?.image_list).toHaveLength(2)
        expect(getBoard(id).document.cards.find((card) => card.id === multi.id)?.draft.settings.videoInputMode).toBe(
          "multi-reference",
        )
        await cancelGeneration(multiTask.id)
        upstreamState.rebootUnknown = true
        const completedID = crypto.randomUUID()
        await expect(rebootGeneration(accepted.id, completedID)).rejects.toThrow("尚未确认")
        upstreamState.queryStatus = 2
        const completed = await refreshGeneration(accepted.id)
        expect(completed.status).toBe("succeeded")
        expect(completed.images).toHaveLength(1)
        expect(getBoard(id).pendingReboots).toHaveLength(0)
        expect((await rebootGeneration(accepted.id, completedID)).status).toBe("succeeded")
        expect(reboots).toHaveLength(5)
      },
    })
  },
)

test("board image operations pin their source, validate snapshots and send native magnify, remove_bg, inpainting and outpainting requests", async () => {
  const requests: { task_type: string; args: { left?: number; right?: number; top?: number; bottom?: number; mode?: string; prompt?: string; generate_mode?: string; has_drawing?: boolean; image_base64?: string; num_image?: number; image_list?: { mode: string; image_base64: string }[] }; user: { idx: string } }[] = []
  using upstream = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const route = new URL(request.url).pathname
      if (route === "/create") {
        requests.push(await request.json() as (typeof requests)[number])
        return Response.json({ resp_code: 200, task_id: `upscale-${requests.length}` })
      }
      if (route === "/cancel") return Response.json({ resp_code: 200, result: true })
      if (route === "/history") return Response.json({ resp_code: 200, result: [] })
      return Response.json({ resp_code: 200, result: { status: 1, progress: 10 } })
    },
  })
  const values = {
    IMAGE_CREATE_TASK_URL: new URL("/create", upstream.url).href,
    IMAGE_QUERY_TASK_BASE_URL: new URL("/query/", upstream.url).href,
    IMAGE_GET_HISTORY_URL: new URL("/history", upstream.url).href,
    IMAGE_CANCEL_TASK_URL: new URL("/cancel", upstream.url).href,
    IMAGE_USER_IDX: "upscale-test",
  }
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]))
  using environment = {
    [Symbol.dispose]() {
      Object.entries(previous).forEach(([key, value]) => {
        if (value === undefined) { delete process.env[key]; return }
        process.env[key] = value
      })
    },
  }
  Object.entries(values).forEach(([key, value]) => { process.env[key] = value })
  await using dir = await tmpdir()
  await provideTestInstance({
    directory: dir.path,
    fn: async () => {
      const id = session("board")
      const source = newBoardCard("upscale-source", "image")
      source.draft.prompt = "来源图片"
      saveBoard(id, 0, { ...emptyBoard(), cards: [source] })
      task(id, "upscale-original", "succeeded")
      attachBoardGeneration(id, {
        cardID: source.id, submissionID: crypto.randomUUID(), revision: 1,
        snapshot: { prompt: source.draft.prompt, settings: source.draft.settings, references: [] },
      }, "upscale-original")
      const initial = getBoard(id)
      initial.document.cards[0].cover = { generationID: "upscale-original", mediaID: "image-1" }
      saveBoard(id, initial.revision, initial.document)
      const bytes = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
      const sourceImage = `${dir.path}/.octo/${id}/uploads/upscale.png`
      await Bun.write(sourceImage, Buffer.from(bytes, "base64"))
      const compositeImage = `${dir.path}/.octo/${id}/uploads/composite.png`
      const compositeBytes = Buffer.concat([Buffer.from(bytes, "base64"), Buffer.from("painted")]).toString("base64")
      await Bun.write(compositeImage, Buffer.from(compositeBytes, "base64"))
      task(id, "upscale-changed-cover", "succeeded")
      const beforeCover = getBoard(id)
      attachBoardGeneration(id, {
        cardID: source.id, submissionID: crypto.randomUUID(), revision: beforeCover.revision,
        snapshot: { prompt: source.draft.prompt, settings: source.draft.settings, references: [] },
      }, "upscale-changed-cover")
      const changedCover = getBoard(id)
      changedCover.document.cards[0].cover = { generationID: "upscale-changed-cover", mediaID: "image-1" }
      saveBoard(id, changedCover.revision, changedCover.document)
      for (const mode of ["restoration_8k", "restoration", "super_resolution", "cutout", "qwen_image_edit", "erase", "prompt-only", "outpaint"] as const) {
        const inpaint = mode === "qwen_image_edit" || mode === "erase" || mode === "prompt-only"
        const capability = mode === "outpaint" ? "image.outpaint" : inpaint ? "image.inpaint" : mode === "cutout" ? "image.cutout" : "image.upscale"
        const board = getBoard(id)
        const child = newBoardCard(`upscale-${mode}`, "image", { x: 500, y: 100 })
        child.draft.prompt = mode === "outpaint" ? "保留主体，扩展环境" : inpaint ? "修改指定区域" : mode === "cutout" ? "对当前图片进行抠图，移除背景并保留主体" : "将当前图片变清晰，提升分辨率和细节"
        child.draft.settings.styleModel = "seedream-5-lite"
        child.operation = {
          ...(mode === "outpaint" ? {
            capability: "image.outpaint" as const, sourceWidth: 600, sourceHeight: 300,
            left: 100, right: 200, top: 50, bottom: 150, realWidth: 900, realHeight: 500,
          } : mode === "qwen_image_edit" || mode === "erase" || mode === "prompt-only" ? {
            capability: "image.inpaint" as const, generateMode: mode === "erase" ? "erase" as const : "qwen_image_edit" as const,
            compositeImage, hasDrawing: mode !== "prompt-only", brushSize: 40,
          } : mode === "cutout" ? { capability: "image.cutout" as const } : { capability: "image.upscale" as const, mode }), sourceImage,
          source: { sourceID: source.id, generationID: "upscale-original", mediaID: "image-1", title: source.title, image: "https://example.test/image.png", role: "reference" },
        }
        board.document.cards.push(child)
        board.document.draftEdges.push({ id: `edge-${mode}`, sourceID: source.id, targetID: child.id, role: "reference", purpose: "derivation" })
        if (child.operation.capability === "image.inpaint") {
          const foreign = structuredClone(board.document)
          const operation = foreign.cards.at(-1)!.operation!
          if (operation.capability === "image.inpaint") operation.compositeImage = "/foreign/composite.png"
          expect(() => saveBoard(id, board.revision, foreign)).toThrow("合成图不属于当前会话")
        }
        const saved = saveBoard(id, board.revision, board.document)
        const submission: BoardSubmission = {
          cardID: child.id, submissionID: crypto.randomUUID(), revision: saved.revision,
          snapshot: { prompt: child.draft.prompt, settings: child.draft.settings, references: [], operation: child.operation },
        }
        expect(validateBoardSubmission(id, submission).card.operation?.source.generationID).toBe("upscale-original")
        expect(boardDraftReferences(saved.document, child.id, () => "changed-cover")).toEqual([])
        expect(() => validateBoardSubmission(id, {
          ...submission, snapshot: { ...submission.snapshot, operation: { ...child.operation!, sourceImage: "/foreign/source.png" } },
        })).toThrow("快照不一致")
        const changed = structuredClone(saved.document)
        changed.cards.find((card) => card.id === child.id)!.operation = {
          ...child.operation,
          sourceImage: sourceImage + ".changed",
        }
        expect(() => saveBoard(id, saved.revision, changed)).toThrow("任务历史")
        const input = {
          sessionID: id, capability, prompt: child.draft.prompt,
          sourceImage: "https://example.test/wrong-source.png", extra: { left: 999, right: -1, top: 0, bottom: 0, mode: "wrong-mode", generateMode: "wrong-mode", compositeImage: "/foreign/composite.png", hasDrawing: false, userIdx: "current-upscale-user" }, board: submission,
        } satisfies Parameters<typeof createGeneration>[0]
        const accepted = await createGeneration(input)
        expect((await createGeneration(input)).id).toBe(accepted.id)
        for (const attempt of Array.from({ length: 100 }, (_, index) => index)) {
          const row = Database.use((db) => db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.id, accepted.id)).get())
          if (row?.provider_task_id) break
          if (row?.status === "failed" || attempt === 99) throw new Error(`Upscale did not start: ${JSON.stringify(row?.result)}`)
          await Bun.sleep(25)
        }
        expect(requests.at(-1)).toEqual({
          task_type: mode === "outpaint" ? "outpainting" : inpaint ? "inpainting" : mode === "cutout" ? "remove_bg" : "magnify", user: { idx: "current-upscale-user" },
          args: mode === "outpaint"
            ? { prompt: child.draft.prompt, image_base64: `data:image/png;base64,${bytes}`, left: 100, right: 200, top: 50, bottom: 150, num_image: 1 }
            : inpaint
            ? { prompt: child.draft.prompt, has_drawing: mode !== "prompt-only", image_base64: compositeBytes,
                generate_mode: mode === "erase" ? "erase" : "qwen_image_edit", num_image: 1 }
            : mode === "cutout"
            ? { num_image: 1, image_list: [{ mode: "new", image_base64: `data:image/png;base64,${bytes}` }] }
            : { mode, image_base64: `data:image/png;base64,${bytes}` },
        })
        expect(getBoard(id).document.cards.find((card) => card.id === child.id)?.taskLinks[0].snapshot.operation).toEqual(child.operation)
        await cancelGeneration(accepted.id)
        Database.use((db) => db.update(StudioGenerationTable).set({ status: "succeeded",
          result: { images: [{ id: "operation-output", url: "https://example.test/processed.png" }] },
        }).where(eq(StudioGenerationTable.id, accepted.id)).run())
        const replayBoard = getBoard(id)
        const replay = newBoardCard(`${child.id}-regeneration`, "image", { x: 1000, y: 100 })
        replay.operation = child.operation
        replay.regeneration = { sourceID: child.id, generationID: accepted.id, snapshot: BoardSnapshot.parse(submission.snapshot) }
        replay.draft = { prompt: submission.snapshot.prompt, settings: { ...submission.snapshot.settings }, assets: [], references: [] }
        replayBoard.document.cards.push(replay)
        const replaySaved = saveBoard(id, replayBoard.revision, replayBoard.document)
        const expectedRequest = requests.at(-1)
        const rerun = await createGeneration({ sessionID: id, capability, prompt: replay.draft.prompt,
          extra: { userIdx: "current-upscale-user" },
          board: { cardID: replay.id, submissionID: crypto.randomUUID(), revision: replaySaved.revision, snapshot: submission.snapshot },
        })
        for (const attempt of Array.from({ length: 100 }, (_, index) => index)) {
          const row = Database.use((db) => db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.id, rerun.id)).get())
          if (row?.provider_task_id) break
          if (row?.status === "failed" || attempt === 99) throw new Error(`Regeneration did not start: ${JSON.stringify(row?.result)}`)
          await Bun.sleep(25)
        }
        expect(requests.at(-1)).toEqual(expectedRequest)
        expect(replaySaved.document.draftEdges.some((edge) => edge.targetID === replay.id)).toBe(false)
        await cancelGeneration(rerun.id)
      }
      expect(requests).toHaveLength(16)
    },
  })
})

test("video pinned frames validate media ownership and remain stable when their source cover changes", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const source = newBoardCard("source", "image")
    source.draft.prompt = "来源图片"
    saveBoard(id, 0, { ...emptyBoard(), cards: [source] })
    task(id, "original-frame", "succeeded")
    attachBoardGeneration(id, { cardID: source.id, submissionID: crypto.randomUUID(), revision: 1,
      snapshot: { ...source.draft, references: [] } }, "original-frame")
    task(id, "changed-cover", "succeeded")
    attachBoardGeneration(id, { cardID: source.id, submissionID: crypto.randomUUID(), revision: getBoard(id).revision,
      snapshot: { ...source.draft, references: [] } }, "changed-cover")
    const board = getBoard(id)
    board.document.cards[0].cover = { generationID: "changed-cover", mediaID: "image-1" }
    const video = newBoardCard("video", "video")
    video.draft.prompt = "镜头推进"
    video.draft.settings.videoInputMode = "first-last-frame"
    video.draft.settings.videoMode = "first_last_frame"
    const reference = { sourceID: source.id, generationID: "original-frame", mediaID: "image-1", title: "原图",
      image: "https://example.test/image.png", role: "firstFrame" as const }
    board.document.cards.push(video)
    board.document.draftEdges.push({ id: "frame", sourceID: source.id, targetID: video.id, role: "firstFrame", reference })
    const forged = structuredClone(board.document)
    forged.draftEdges[0].reference!.image = "https://example.test/forged.png"
    expect(() => saveBoard(id, board.revision, forged)).toThrow("固定引用图片不一致")
    task(id, "unrelated-frame", "succeeded")
    forged.draftEdges[0].reference = { ...reference, generationID: "unrelated-frame" }
    expect(() => saveBoard(id, board.revision, forged)).toThrow("不属于上游卡片")
    const saved = saveBoard(id, board.revision, board.document)
    const submission = { cardID: video.id, submissionID: crypto.randomUUID(), revision: saved.revision,
      snapshot: { ...video.draft, references: [reference] } }
    expect(validateBoardSubmission(id, submission).input.snapshot.references).toEqual([reference])
    expect(() => validateBoardSubmission(id, { ...submission, snapshot: { ...submission.snapshot,
      references: [{ ...reference, generationID: "changed-cover" }] } })).toThrow("参考图已变化")
    const swapped = structuredClone(saved.document)
    swapped.draftEdges[0].role = "lastFrame"
    expect(() => saveBoard(id, saved.revision, swapped)).toThrow("不一致")
    const multi = structuredClone(saved.document)
    multi.cards[1].draft.settings.videoInputMode = "multi-reference"
    const multiSaved = saveBoard(id, saved.revision, multi)
    expect(validateBoardSubmission(id, { ...submission, revision: multiSaved.revision, snapshot: {
      ...video.draft, settings: multi.cards[1].draft.settings, references: [{ ...reference, role: "reference" }],
    } }).input.snapshot.references).toEqual([{ ...reference, role: "reference" }])
  } })
})


test.each(["image", "video", "upscale", "cutout", "inpaint", "outpaint"] as const)(
  "regeneration %s validates its source snapshot and preserves inputs without a new edge", async (kind) => {
    await using dir = await tmpdir()
    await provideTestInstance({ directory: dir.path, fn: async () => {
      const id = session("board")
      const input = newBoardCard("input", "image")
      saveBoard(id, 0, { ...emptyBoard(), cards: [input] })
      task(id, `regen-input-${kind}`, "succeeded")
      attachBoardGeneration(id, { cardID: input.id, revision: 1, submissionID: crypto.randomUUID(),
        snapshot: { prompt: "原图", settings: input.draft.settings, references: [] } }, `regen-input-${kind}`)
      const before = getBoard(id)
      before.document.cards[0].cover = { generationID: `regen-input-${kind}`, mediaID: "image-1" }
      const origin = newBoardCard("origin", kind === "video" ? "video" : "image")
      const reference = { sourceID: input.id, generationID: `regen-input-${kind}`, mediaID: "image-1", title: input.title,
        image: "https://example.test/image.png", role: kind === "video" ? "firstFrame" as const : "reference" as const }
      const upload = `${dir.path}/.octo/${id}/uploads/source.png`
      const snapshot = BoardSnapshot.parse({ prompt: "原任务提示词", settings: { styleModel: "seedream-5-pro", count: 2,
        ...(kind === "video" ? { videoMode: "first_last_frame", videoInputMode: "first-last-frame", duration: "8", quality: "1080" } : {}) },
        references: [reference, { sourceID: "upload:upload", generationID: "", mediaID: "upload", title: "上传参考图", image: upload,
          role: kind === "video" ? "lastFrame" : "reference" }],
      })
      if (kind !== "image" && kind !== "video") {
        snapshot.references = []
        snapshot.settings.count = 1
        snapshot.prompt = kind === "upscale" ? BOARD_UPSCALE_PROMPT : kind === "cutout" ? BOARD_CUTOUT_PROMPT : "原任务提示词"
        snapshot.operation = {
          ...(kind === "upscale" ? { capability: "image.upscale", mode: "super_resolution" } as const
            : kind === "cutout" ? { capability: "image.cutout" } as const
            : kind === "inpaint" ? { capability: "image.inpaint", compositeImage: upload, generateMode: "erase", hasDrawing: true, brushSize: 64 } as const
            : { capability: "image.outpaint", sourceWidth: 600, sourceHeight: 300, left: 100, right: 200, top: 50, bottom: 150,
              realWidth: 900, realHeight: 500 } as const), sourceImage: upload, source: { ...reference, role: "reference" },
        }
      }
      origin.operation = snapshot.operation
      origin.draft = { prompt: snapshot.prompt, settings: snapshot.settings, assets: snapshot.operation ? [] : [
        { id: "upload", name: "上传参考图", url: upload, role: kind === "video" ? "lastFrame" : "reference" },
      ] }
      before.document.cards.push(origin)
      before.document.draftEdges.push({ id: "original-edge", sourceID: input.id, targetID: origin.id, role: reference.role,
        ...(snapshot.operation ? { purpose: "derivation" } : {}),
      })
      const saved = saveBoard(id, before.revision, before.document)
      const original: BoardSubmission = { cardID: origin.id, revision: saved.revision, submissionID: crypto.randomUUID(), snapshot }
      validateBoardSubmission(id, original)
      task(id, `regen-original-${kind}`, "succeeded")
      attachBoardGeneration(id, original, `regen-original-${kind}`)
      const board = getBoard(id)
      board.document.cards.find((card) => card.id === origin.id)!.draft.prompt = "后来修改的草稿"
      saveBoard(id, board.revision, board.document)
      const current = getBoard(id)
      const replay = newBoardCard("regeneration", origin.kind)
      replay.operation = snapshot.operation
      replay.regeneration = { sourceID: origin.id, generationID: `regen-original-${kind}`, snapshot: BoardSnapshot.parse(snapshot) }
      replay.draft = { prompt: snapshot.prompt, settings: { ...snapshot.settings }, assets: [], references: snapshot.references.map((ref) => ({ ...ref })) }
      current.document.cards.push(replay)
      const forged = structuredClone(current.document)
      forged.cards.at(-1)!.regeneration!.snapshot.prompt = "伪造参数"
      expect(() => saveBoard(id, current.revision, forged)).toThrow("再次生成参数与原任务不一致")
      const foreign = structuredClone(current.document)
      foreign.cards.at(-1)!.regeneration!.generationID = `regen-input-${kind}`
      expect(() => saveBoard(id, current.revision, foreign)).toThrow("再次生成来源任务不可用")
      const savedReplay = saveBoard(id, current.revision, current.document)
      const submission: BoardSubmission = { cardID: replay.id, submissionID: crypto.randomUUID(), revision: savedReplay.revision, snapshot }
      expect(validateBoardSubmission(id, submission).input.snapshot).toEqual(snapshot)
      expect(savedReplay.document.draftEdges.filter((edge) => edge.targetID === replay.id)).toHaveLength(0)
      const changed = structuredClone(savedReplay.document)
      changed.cards.at(-1)!.regeneration!.snapshot.prompt = "改写已保存来源"
      expect(() => saveBoard(id, savedReplay.revision, changed)).toThrow("任务历史")
      if (!snapshot.operation) {
        const tampered = structuredClone(savedReplay.document)
        tampered.cards.at(-1)!.draft.references![0].image = "https://example.test/forged.png"
        expect(() => saveBoard(id, savedReplay.revision, tampered)).toThrow("固定参考图不属于原任务")
        const unverified = structuredClone(savedReplay.document)
        const fake = newBoardCard("unverified", origin.kind)
        fake.draft.references = snapshot.references
        unverified.cards.push(fake)
        expect(() => saveBoard(id, savedReplay.revision, unverified)).toThrow("固定参考图不属于原任务")
      }
      // Frozen inputs and validation survive removing the original graph cards.
      const detached = { ...savedReplay.document, cards: [savedReplay.document.cards.at(-1)!], draftEdges: [] }
      const detachedSaved = saveBoard(id, savedReplay.revision, detached)
      expect(validateBoardSubmission(id, { ...submission, revision: detachedSaved.revision }).input.snapshot).toEqual(snapshot)
      if (kind !== "video") return
      detachedSaved.document.cards[0].draft.references = snapshot.references.map((ref) => ({ ...ref,
        role: ref.role === "firstFrame" ? "lastFrame" : "firstFrame",
      }))
      const swapped = saveBoard(id, detachedSaved.revision, detachedSaved.document)
      const swappedRefs = boardDraftReferences(swapped.document, replay.id, () => undefined)
      expect(swappedRefs.map((ref) => ref.role)).toEqual(["lastFrame", "firstFrame"])
      expect(validateBoardSubmission(id, { ...submission, revision: swapped.revision, snapshot: { ...snapshot, references: swappedRefs } }).input.snapshot.references).toEqual(swappedRefs)
      const converted = changeBoardVideoInputMode(swapped.document, replay.id, "multi-reference", swappedRefs)
      const multi = saveBoard(id, swapped.revision, converted)
      const multiRefs = boardDraftReferences(multi.document, replay.id, () => undefined)
      expect(multiRefs.map((ref) => ref.role)).toEqual(["reference", "reference"])
      expect(multi.document.cards[0].draft.references?.map((ref) => ref.role)).toEqual(["reference", "reference"])
      expect(validateBoardSubmission(id, { ...submission, revision: multi.revision, snapshot: { ...snapshot,
        settings: multi.document.cards[0].draft.settings, references: multiRefs } }).input.snapshot.references).toEqual(multiRefs)
      const convertedBack = changeBoardVideoInputMode(multi.document, replay.id, "first-last-frame", multiRefs)
      const back = saveBoard(id, multi.revision, convertedBack)
      const backRefs = boardDraftReferences(back.document, replay.id, () => undefined)
      expect(backRefs.map((ref) => ref.role)).toEqual(["firstFrame", "lastFrame"])
      expect(back.document.cards[0].regeneration?.snapshot).toEqual(snapshot)
      expect(validateBoardSubmission(id, { ...submission, revision: back.revision, snapshot: { ...snapshot,
        settings: back.document.cards[0].draft.settings, references: backRefs } }).input.snapshot.references).toEqual(backRefs)
      const convertedForgery = structuredClone(back.document)
      convertedForgery.cards[0].draft.references![0].image = "https://example.test/forged.png"
      expect(() => saveBoard(id, back.revision, convertedForgery)).toThrow("固定参考图不属于原任务")
    } })
  },
)

test("deleted task cards require a server-issued restore credential and cannot rewrite task ownership", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const card = newBoardCard("restorable", "image")
    card.draft.prompt = "original"
    saveBoard(id, 0, { ...emptyBoard(), cards: [card] })
    task(id, "restore-task", "succeeded")
    attachBoardGeneration(id, { cardID: card.id, revision: 1, submissionID: crypto.randomUUID(),
      snapshot: { prompt: card.draft.prompt, settings: card.draft.settings, references: [] } }, "restore-task")
    const before = getBoard(id)
    const deleted = saveBoard(id, before.revision, { ...before.document, cards: [] })
    const archive = deleted.document.archivedCards[0]
    expect(archive.card.taskLinks[0].generationID).toBe("restore-task")
    expect(() => saveBoard(id, deleted.revision, { ...before.document })).toThrow()
    expect(() => saveBoard(id, deleted.revision, { ...deleted.document, cards: [archive.card],
      restoreRequests: [{ cardID: card.id, token: crypto.randomUUID() }] })).toThrow("凭据无效")
    expect(() => saveBoard(id, deleted.revision, { ...deleted.document,
      cards: [{ ...archive.card, currentGenerationID: undefined, taskLinks: [] }],
      restoreRequests: [{ cardID: card.id, token: archive.token }] })).toThrow("不能由保存操作改写")
    const restored = saveBoard(id, deleted.revision, { ...deleted.document, cards: [{ ...archive.card, position: { x: 42, y: 16 } }],
      restoreRequests: [{ cardID: card.id, token: archive.token }] })
    expect(restored.document.cards[0].taskLinks).toEqual(archive.card.taskLinks)
    expect(restored.document.removedCardIDs).not.toContain(card.id)
    expect(restored.document.archivedCards).toEqual([])
    expect(restored.document.restoreRequests).toEqual([])
    await flushStudioHistoryMaintenance(dir.path)
  } })
})

test("result assets reference existing session media without gaining generation controls", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    task(id, "asset-task", "succeeded")
    const card = newBoardCard("asset", "image")
    card.mediaSource = { sourceID: "original", generationID: "asset-task", mediaID: "image-1", title: "素材",
      image: "https://example.test/image.png", role: "reference" }
    saveBoard(id, 0, { ...emptyBoard(), cards: [card] })
    expect(getBoard(id).document.cards[0].taskLinks).toEqual([])
    expect(() => validateBoardSubmission(id, { cardID: card.id, revision: 1, submissionID: crypto.randomUUID(),
      snapshot: { prompt: "illegal", settings: card.draft.settings, references: [] } })).toThrow("结果素材不支持生成任务")
    const other = session("board")
    expect(() => saveBoard(other, 0, { ...emptyBoard(), cards: [card] })).toThrow("任务不存在")
    expect(() => saveBoard(id, 1, { ...getBoard(id).document, cards: [{ ...card, mediaSource: { ...card.mediaSource!, image: "https://other.test/forged.png" } }] })).toThrow()
    await flushStudioHistoryMaintenance(dir.path)
  } })
})

test("pending upstream references persist but cannot be silently omitted from submissions", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const source = newBoardCard("pending", "image")
    const target = newBoardCard("output", "image")
    target.draft.prompt = "需要参考图"
    const document = { ...emptyBoard(), cards: [source, target], draftEdges: [{ id: "edge", sourceID: source.id, targetID: target.id, role: "reference" as const }] }
    saveBoard(id, 0, document)
    expect(() => saveBoard(id, 1, { ...document, schemaVersion: 1 })).toThrow("格式已升级")
    expect(() => validateBoardSubmission(id, { cardID: target.id, revision: 1, submissionID: crypto.randomUUID(),
      snapshot: { prompt: target.draft.prompt, settings: target.draft.settings, references: [] } })).toThrow("来源封面不存在")
    expect(() => saveBoard(id, 1, { ...document, groups: [{ id: "g1", title: "一", cardIDs: [source.id] },
      { id: "g2", title: "二", cardIDs: [source.id] }] })).toThrow("编组成员")
    await flushStudioHistoryMaintenance(dir.path)
  } })
})

test("manual board covers resolve uploaded and generated media and stay fixed after a new task", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const card = newBoardCard("cover-source", "image")
    task(id, "cover-task", "succeeded")
    card.mediaSource = { sourceID: "original", generationID: "cover-task", mediaID: "image-1", title: "素材",
      image: "https://example.test/image.png", role: "reference" }
    saveBoard(id, 0, { ...emptyBoard(), cards: [card], canvasCover: { cardID: card.id, generationID: "cover-task", mediaID: "image-1" } })
    expect(boardCovers([id])[id]).toMatchObject({ manual: true, media: { id: "image-1", url: "https://example.test/image.png", kind: "image" } })
    const upload = newBoardCard("local-cover", "image")
    upload.uploadedImage = { id: "local", name: "local.png", url: path.join(dir.path, ".octo", id, "uploads/local.png"), mime: "image/png", width: 1, height: 1 }
    await Bun.write(upload.uploadedImage.url, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=", "base64"))
    saveBoard(id, 1, { ...getBoard(id).document, cards: [card, upload], canvasCover: { cardID: upload.id, generationID: "", mediaID: "local" } })
    expect(boardCovers([id])[id]).toMatchObject({ manual: true, media: { id: "local", url: upload.uploadedImage.url, kind: "image" } })
    task(id, "later-success", "succeeded")
    expect(boardCovers([id])[id]).toMatchObject({ manual: true, media: { url: upload.uploadedImage.url } })
    expect(boardCovers([])).toEqual({})
    expect(() => boardCovers(Array.from({ length: 51 }, () => id))).toThrow("50")
    await flushStudioHistoryMaintenance(dir.path)
  } })
})

test.each([JSON.stringify({ schemaVersion: 999, cards: [] }), "{broken-json"])(
  "bad cover document %s does not poison the batch or overwrite the original",
  async (damaged) => {
    await using dir = await tmpdir()
    await provideTestInstance({ directory: dir.path, fn: async () => {
      const healthy = session("board")
      const broken = session("board")
      const empty = session("board")
      const card = newBoardCard("healthy-cover", "image")
      task(healthy, `healthy-task-${healthy}`, "succeeded")
      card.mediaSource = { sourceID: "original", generationID: `healthy-task-${healthy}`, mediaID: "image-1",
        title: "素材", image: "https://example.test/image.png", role: "reference" }
      saveBoard(healthy, 0, { ...emptyBoard(), cards: [card] })
      saveBoard(broken, 0, emptyBoard())
      Database.use((db) => db.run(sql`UPDATE studio_board SET document = ${damaged} WHERE session_id = ${broken}`))
      const covers = boardCovers([healthy, broken, empty])
      expect(Object.keys(covers)).toHaveLength(3)
      expect(covers[healthy]).toMatchObject({ manual: false, revision: 1 })
      expect(covers[healthy].media?.url).toBe("https://example.test/image.png")
      expect(covers[broken]).toMatchObject({ manual: false, revision: 1 })
      expect(covers[broken].media).toBeUndefined()
      expect(() => getBoard(broken)).toThrow()
      expect(() => saveBoard(broken, 1, emptyBoard())).toThrow()
      expect(Database.use((db) => db.select({ document: sql<string>`${StudioBoardTable.document}` })
        .from(StudioBoardTable).where(eq(StudioBoardTable.session_id, broken)).get())?.document).toBe(damaged)
    } })
  },
)

test("automatic board previews resolve uploads and current visible results without opening messages", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const empty = session("board")
    const other = session("conversation")
    expect(boardCovers([empty, other])).toEqual({ [empty]: { manual: false, revision: 0, updatedAt: expect.any(Number) } })
    const upload = newBoardCard("automatic-upload", "image")
    upload.uploadedImage = { id: "photo", name: "photo.png", url: path.join(dir.path, ".octo", id, "uploads/photo.png"),
      mime: "image/png", width: 1, height: 1 }
    await Bun.write(upload.uploadedImage.url, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=", "base64"))
    saveBoard(id, 0, { ...emptyBoard(), cards: [upload] })
    expect(boardCovers([id])[id]).toMatchObject({ manual: false, revision: 1, media: { url: upload.uploadedImage.url } })
    task(id, "automatic-task", "succeeded")
    task(id, "removed-task", "succeeded")
    const source = newBoardCard("automatic-source", "image")
    source.mediaSource = { sourceID: "original", generationID: "automatic-task", mediaID: "image-1", title: "素材",
      image: "https://example.test/image.png", role: "reference" }
    saveBoard(id, 1, { ...getBoard(id).document, cards: [upload, source] })
    expect(boardCovers([id])[id]).toMatchObject({ manual: false, revision: 2,
      generationID: "automatic-task", mediaIndex: 0, media: { url: "https://example.test/image.png" } })
    saveBoard(id, 2, { ...getBoard(id).document, cards: [upload] })
    expect(boardCovers([id])[id]).toMatchObject({ manual: false, revision: 3, media: { url: upload.uploadedImage.url } })
    saveBoard(id, 3, { ...getBoard(id).document, cards: [] })
    expect(boardCovers([id])[id]).toEqual({ manual: false, revision: 4, updatedAt: expect.any(Number) })
    await flushStudioHistoryMaintenance(dir.path)
  } })
})

test("copied generation cards keep initial media without importing its task history and can submit their own drafts", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    task(id, "seed-task", "succeeded")
    const card = newBoardCard("copied-generation", "image")
    card.draft.prompt = "new draft"
    card.initialMedia = { sourceID: "original", generationID: "seed-task", mediaID: "image-1", title: "复制来源",
      image: "https://example.test/image.png", role: "reference" }
    const document = { ...emptyBoard(), cards: [card] }
    saveBoard(id, 0, document)
    const submission = { cardID: card.id, revision: 1, submissionID: crypto.randomUUID(),
      snapshot: { prompt: card.draft.prompt, settings: card.draft.settings, references: [] } }
    expect(validateBoardSubmission(id, submission).card.taskLinks).toEqual([])
    task(id, "own-task", "succeeded")
    attachBoardGeneration(id, submission, "own-task")
    expect(getBoard(id).document.cards[0].taskLinks.map((link) => link.generationID)).toEqual(["own-task"])
    expect(getBoard(id).document.cards[0].initialMedia).toEqual(card.initialMedia)
    expect(() => saveBoard(id, 2, { ...getBoard(id).document, cards: [{ ...getBoard(id).document.cards[0], initialMedia: undefined }] })).toThrow("不能由保存操作改写")
    await flushStudioHistoryMaintenance(dir.path)
  } })
})


test("image drafts do not auto-reference the displayed media and persist explicit text-only drafts", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const card = newBoardCard("continue", "image")
    card.draft.prompt = "夜景"
    saveBoard(id, 0, { ...emptyBoard(), cards: [card] })
    const original = { cardID: card.id, revision: 1, submissionID: crypto.randomUUID(),
      snapshot: { prompt: card.draft.prompt, settings: card.draft.settings, references: [] } }
    validateBoardSubmission(id, original)
    task(id, "continue-source", "succeeded")
    attachBoardGeneration(id, original, "continue-source")
    const document = getBoard(id).document
    document.cards[0].cover = { generationID: "continue-source", mediaID: "image-1" }
    saveBoard(id, 2, document)
    const reference = { sourceID: card.id, generationID: "continue-source", mediaID: "image-1", title: card.title,
      image: "https://example.test/image.png", role: "reference" as const }
    const textOnly = { ...original, revision: 3, submissionID: crypto.randomUUID() }
    expect(() =>
      validateBoardSubmission(id, { ...textOnly, snapshot: { ...original.snapshot, references: [reference] } }),
    ).toThrow("参考图已变化")
    expect(validateBoardSubmission(id, textOnly).input.snapshot.references).toEqual([])
    expect(getBoard(id).document.cards[0].taskLinks[0].snapshot.references).toEqual([])
    await flushStudioHistoryMaintenance(dir.path)
  } })
})

test("asset import copies a succeeded generation of another session onto a blank draft card that then behaves as a normal generation card", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const origin = session("conversation")
    task(origin, "asset-source", "succeeded")
    const source = Database.use((db) => db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.id, "asset-source")).get())!
    const card = newBoardCard("imported-asset", "image")
    saveBoard(id, 0, { ...emptyBoard(), cards: [card] })

    const imported = importBoardGeneration(id, {
      revision: 1, cardID: card.id, submissionID: crypto.randomUUID(), generationID: "asset-source", mediaID: "image-1",
    })
    expect(imported.revision).toBe(2)
    const copy = Database.use((db) => db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.id, imported.generationID)).get())!
    expect(copy.session_id).toBe(id)
    expect(copy.status).toBe("succeeded")
    expect(copy.result).toMatchObject({ images: [{ id: "image-1" }] })
    // 副本不对应任何对话消息，不能复用原任务的消息标识。
    expect(copy.assistant_message_id).not.toBe(source.assistant_message_id)
    expect(copy.tool_part_id).not.toBe(source.tool_part_id)
    expect(getBoard(id).document.cards[0]).toMatchObject({
      currentGenerationID: imported.generationID,
      taskLinks: [{ generationID: imported.generationID, visible: true, snapshot: { prompt: "原始输入", references: [] } }],
    })

    // 置入之后：设置封面、编辑草稿、追加新任务、基于副本“再次生成”都通过保存校验。
    const document = getBoard(id).document
    document.cards[0].cover = { generationID: imported.generationID, mediaID: "image-1" }
    document.cards[0].draft.prompt = "新提示词"
    saveBoard(id, 2, document)
    task(id, "next-task", "succeeded")
    const submission = { cardID: card.id, revision: 3, submissionID: crypto.randomUUID(),
      snapshot: { prompt: "新提示词", settings: document.cards[0].draft.settings, references: [] } }
    validateBoardSubmission(id, submission)
    attachBoardGeneration(id, submission, "next-task")
    const link = getBoard(id).document.cards[0].taskLinks[0]
    const again = newBoardCard("imported-again", "image")
    again.regeneration = { sourceID: card.id, generationID: link.generationID, snapshot: link.snapshot }
    again.draft = { prompt: link.snapshot.prompt, settings: link.snapshot.settings, assets: [] }
    saveBoard(id, 4, { ...getBoard(id).document, cards: [...getBoard(id).document.cards, again] })
    expect(getBoard(id).document.cards[0].taskLinks.map((item) => item.generationID)).toEqual([imported.generationID, "next-task"])

    // 保存画布仍然拒绝直接引用别的会话的生成任务。
    const foreign = newBoardCard("foreign-asset", "image")
    foreign.cover = { generationID: "asset-source", mediaID: "image-1" }
    expect(() => saveBoard(id, 5, { ...getBoard(id).document, cards: [...getBoard(id).document.cards, foreign] })).toThrow("媒体不属于当前卡片")

    // 副本不会被资产库补录成一条重复的资产。
    backfillStudioHistory(Instance.directory)
    expect(listStudioHistoryMedia(Instance.directory).items.some((item) => item.generationID === imported.generationID)).toBe(false)
    await flushStudioHistoryMaintenance(dir.path)
  } })
})

test("atomic asset import persists a complete card, rejects preparation errors and replays without duplicates", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const origin = session("conversation")
    task(origin, "atomic-source", "succeeded")
    // Ordinary client saves the existing board, not a placeholder card.
    saveBoard(id, 0, emptyBoard())
    const file = path.join(dir.path, ".octo", id, "uploads", "reference.png")
    await Bun.write(file, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=", "base64"))
    const body = { revision: 1, cardID: "atomic-card", submissionID: crypto.randomUUID(),
      generationID: "atomic-source", mediaID: "image-1", position: { x: 120, y: 240 },
      assets: [{ id: "ref", name: "reference.png", url: file, role: "reference" as const }] }
    expect(() => importBoardGeneration(id, { ...body, mediaID: "missing" })).toThrow("引用媒体不可用")
    expect(() => importBoardGeneration(id, { ...body, assets: [{ ...body.assets[0], url: path.join(dir.path, "foreign.png") }] })).toThrow("上传素材不属于当前会话")
    expect(getBoard(id).document.cards).toEqual([])
    expect(getBoard(id).revision).toBe(1)
    expect(Database.use((db) => db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.session_id, id)).all())).toHaveLength(0)
    const imported = importBoardGeneration(id, body)
    const stored = getBoard(id)
    expect(stored.revision).toBe(2)
    expect(stored.document.cards[0]).toMatchObject({ position: body.position,
      draft: { prompt: "原始输入", assets: body.assets },
      cover: { generationID: imported.generationID, mediaID: "image-1" },
      preview: { generationID: imported.generationID, mediaID: "image-1" } })
    expect(stored.document.cards[0].taskLinks[0].snapshot.references).toEqual([{
      sourceID: "upload:ref", generationID: "", mediaID: "ref", title: "reference.png", image: file, role: "reference",
    }])
    expect(importBoardGeneration(id, body)).toEqual({ ...stored, generationID: imported.generationID })
    expect(() => importBoardGeneration(id, { ...body, mediaID: "different" })).toThrow("提交标识已使用")
    expect(() => importBoardGeneration(origin, body)).toThrow("画布会话不存在")
    expect(Database.use((db) => db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.session_id, id)).all())).toHaveLength(1)
    // Replaying an old success must not restore a subsequently deleted card.
    saveBoard(id, 2, { ...stored.document, cards: [] })
    expect(importBoardGeneration(id, body).document.cards).toEqual([])
    expect(getBoard(id).revision).toBe(3)
    const fresh = session("board")
    expect(() => importBoardGeneration(fresh, body)).toThrow("提交标识已使用")
    const initial = importBoardGeneration(fresh, { ...body, revision: 0, submissionID: crypto.randomUUID(), assets: [] })
    expect(getBoard(fresh).revision).toBe(1)
    expect(getBoard(fresh).document.cards[0].currentGenerationID).toBe(initial.generationID)
    await flushStudioHistoryMaintenance(dir.path)
  } })
})

test("legacy continuation persists on uploaded cards and remains subject to upload ownership validation", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const card = newBoardCard("legacy-upload", "image")
    const file = path.join(dir.path, ".octo", id, "uploads", "legacy.png")
    await Bun.write(file, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=", "base64"))
    card.uploadedImage = { id: "legacy", name: "legacy.png", url: file, mime: "image/png", width: 1, height: 1 }
    card.continuation = { prompt: "保留续创", settings: card.draft.settings,
      assets: [{ id: "ref", name: "ref.png", url: file, role: "reference" }] }
    saveBoard(id, 0, { ...emptyBoard(), cards: [card] })
    expect(getBoard(id).document.cards[0].continuation).toEqual(card.continuation)
    const document = getBoard(id).document
    document.cards[0].position.x = 100
    saveBoard(id, 1, document)
    expect(getBoard(id).document.cards[0].continuation).toEqual(card.continuation)
    document.cards[0].continuation!.assets[0].url = "foreign.png"
    expect(() => saveBoard(id, 2, document)).toThrow("上传素材不属于当前会话")
  } })
})

test("asset import rejects stale revisions and non-blank cards, and falls back to the asset history once the source session is gone", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const origin = session("conversation")
    // 历史表的任务 ID 取自结果里的 id，真实记录都带该字段，这里写入完整结构。
    Database.use((db) =>
      db
        .insert(StudioGenerationTable)
        .values({
          id: "asset-source-2",
          session_id: origin,
          directory: Instance.directory,
          assistant_message_id: MessageID.ascending(),
          tool_part_id: PartID.ascending(),
          provider: "internel",
          capability: "image.generate",
          status: "succeeded",
          request: { input: { prompt: "原始输入" } },
          result: { id: "asset-source-2", images: [{ id: "image-1", url: "https://example.test/image.png" }] },
          next_poll_at: Number.MAX_SAFE_INTEGER,
          time_created: Date.now(),
          time_updated: Date.now(),
        })
        .run(),
    )
    materializeStudioGeneration(Instance.directory, "asset-source-2")
    Database.use((db) => db.delete(StudioGenerationTable).where(eq(StudioGenerationTable.id, "asset-source-2")).run())
    const card = newBoardCard("imported-asset-2", "image")
    saveBoard(id, 0, { ...emptyBoard(), cards: [card] })
    const request = { cardID: card.id, submissionID: crypto.randomUUID(), generationID: "asset-source-2", mediaID: "image-1" }
    expect(() => importBoardGeneration(id, { ...request, revision: 9 })).toThrow("画板已被其他窗口更新")
    expect(() => importBoardGeneration(id, { ...request, revision: 1, cardID: "missing-card" })).toThrow("置入目标必须是空白的图片草稿卡片")
    expect(() => importBoardGeneration(id, { ...request, revision: 1, mediaID: "missing-media" })).toThrow("引用媒体不可用")

    const imported = importBoardGeneration(id, { ...request, revision: 1 })
    expect(getBoard(id).document.cards[0].taskLinks[0].snapshot.prompt).toBe("原始输入")
    // The original request is replayable even though its revision is now stale.
    expect(importBoardGeneration(id, { ...request, revision: 1 }).generationID).toBe(imported.generationID)
    expect(() => importBoardGeneration(id, { ...request, submissionID: crypto.randomUUID(), revision: imported.revision })).toThrow("置入目标必须是空白的图片草稿卡片")
    await flushStudioHistoryMaintenance(dir.path)
  } })
})


test("submission resolves persisted mention identities and rejects stale numbered prompts", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const card = newBoardCard("mentions", "image")
    card.draft.assets = ["a", "b"].map((key) => ({ id: key, name: `${key}.png`, url: `${dir.path}/.octo/${id}/uploads/${key}.png`, role: "reference" }))
    const document = { ...emptyBoard(), cards: [card] }
    const original = boardDraftReferences(document, card.id, () => undefined)
    Object.assign(card.draft, boardPrompt({ prompt: "使用@参考图2的人物" }, original))
    card.draft.assets.reverse()
    saveBoard(id, 0, document)
    const references = boardDraftReferences(document, card.id, () => undefined)
    const submission: BoardSubmission = { cardID: card.id, submissionID: crypto.randomUUID(), revision: 1,
      snapshot: { prompt: "使用@参考图1的人物", settings: card.draft.settings, references } }
    expect(validateBoardSubmission(id, submission).input.snapshot.references[0].mediaID).toBe("b")
    expect(() => validateBoardSubmission(id, { ...submission, snapshot: { ...submission.snapshot, prompt: "使用@参考图2的人物" } })).toThrow("提交内容与当前草稿不一致")
    card.draft.assets = card.draft.assets.filter((asset) => asset.id !== "a")
    saveBoard(id, 1, document)
    expect(validateBoardSubmission(id, { ...submission, revision: 2, snapshot: { ...submission.snapshot,
      references: boardDraftReferences(document, card.id, () => undefined) } }).input.snapshot.prompt).toBe("使用@参考图1的人物")
    card.draft.assets = []
    saveBoard(id, 2, document)
    expect(validateBoardSubmission(id, { ...submission, revision: 3, snapshot: { ...submission.snapshot,
      prompt: "使用的人物", references: [] } }).input.snapshot.references).toEqual([])
  } })
})


test.each([false, true])("conversation and board send identical named reference encoding to the provider (legacy duplicates: %s)", async (legacy) => {
  const requests: { args: { prompt: string; customer_prompt: string; ref_img_list: { image_base64: string }[] } }[] = []
  using upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname === "/create") {
      requests.push(await request.json() as (typeof requests)[number])
      return Response.json({ resp_code: 200, task_id: `reference-task-${requests.length}` })
    }
    if (new URL(request.url).pathname === "/history") return Response.json({ resp_code: 200, result: [] })
    return Response.json({ resp_code: 200, result: { status: 1, progress: 10 } })
  } })
  const values = { IMAGE_CREATE_TASK_URL: new URL("/create", upstream.url).href,
    IMAGE_GET_HISTORY_URL: new URL("/history", upstream.url).href, IMAGE_QUERY_TASK_BASE_URL: new URL("/query/", upstream.url).href }
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]))
  using environment = { [Symbol.dispose]() { Object.entries(previous).forEach(([key, value]) => {
    if (value === undefined) { delete process.env[key]; return }
    process.env[key] = value
  }) } }
  Object.entries(values).forEach(([key, value]) => { process.env[key] = value })
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const boardID = session("board")
    const conversationID = session("conversation")
    const card = newBoardCard("shared-reference", "image")
    card.draft.assets = ["人物", "背景"].map((name, index) => ({ id: `${index}`, name: `${legacy ? "same" : name}.png`,
      url: path.join(dir.path, ".octo", boardID, "uploads", `${index}.png`), role: "reference" }))
    await Promise.all(card.draft.assets.map((asset) => Bun.write(asset.url, Buffer.concat([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=", "base64"), Buffer.from(asset.id)]))))
    const document = { ...emptyBoard(), cards: [card] }
    const raw = boardDraftReferences(document, card.id, () => undefined)
    Object.assign(card.draft, legacy ? {
      prompt: "@same\u200B站在@same\u200B前",
      mentions: raw.map((reference, index) => ({ sourceID: reference.sourceID, generationID: reference.generationID,
        mediaID: reference.mediaID, start: index * 8, end: index * 8 + 6 })),
    } : boardPrompt({ prompt: "@人物\u200B站在@背景\u200B前" }, raw, true))
    saveBoard(boardID, 0, document)
    const references = boardReferenceNames(card.draft, raw)
    Object.assign(card.draft, boardPrompt(card.draft, references, true))
    const plain = await createGeneration({ sessionID: conversationID, imageTool: "internel", detailTitle: "引用一致性", capability: "image.generate", prompt: card.draft.prompt,
      styleModel: card.draft.settings.styleModel, aspectRatio: card.draft.settings.aspectRatio, count: card.draft.settings.count,
      referenceImages: references.map((reference) => reference.image), extra: { skipPromptRefine: true } })
    const board = await createGeneration({ sessionID: boardID, detailTitle: "引用一致性", capability: "image.generate", prompt: card.draft.prompt,
      board: { cardID: card.id, submissionID: crypto.randomUUID(), revision: 1,
        snapshot: { prompt: card.draft.prompt, settings: card.draft.settings, references } } })
    for (const attempt of Array.from({ length: 160 }, (_, index) => index)) {
      const rows = Database.use((db) => db.select().from(StudioGenerationTable).where(inArray(StudioGenerationTable.id, [plain.id, board.id])).all())
      if (rows.every((row) => row.provider_task_id)) break
      if (attempt === 159) throw new Error("Provider creation did not finish")
      await Bun.sleep(25)
    }
    expect(requests).toHaveLength(2)
    expect(requests[0].args.prompt).toBe(legacy ? "@same_1\u200B站在@same_2\u200B前" : "@人物\u200B站在@背景\u200B前")
    expect(requests[1].args.prompt).toBe(requests[0].args.prompt)
    expect(requests[1].args.customer_prompt).toBe(requests[0].args.customer_prompt)
    expect(requests[0].args.ref_img_list[0].image_base64).not.toBe(requests[0].args.ref_img_list[1].image_base64)
    expect(requests[1].args.ref_img_list).toEqual(requests[0].args.ref_img_list)
    const record = Database.use((db) => db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.id, board.id)).get())!
    expect((record.request as { input: { extra: { mentionImages: Record<string, string> } } }).input.extra.mentionImages)
      .toEqual(legacy ? { same_1: references[0].image, same_2: references[1].image } : { 人物: references[0].image, 背景: references[1].image })
  } })
}, 30000)

test("board template submission validates the saved usage and preserves recipe metadata and fixed images in provider requests", async () => {
  const requests: { args: { prompt: string; template: { id: number; prompt: Record<string, unknown> }; ref_img_list: unknown[] } }[] = []
  using upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname === "/create") {
      requests.push(await request.json() as (typeof requests)[number])
      return Response.json({ resp_code: 200, task_id: "template-task" })
    }
    return Response.json({ resp_code: 200, result: new URL(request.url).pathname === "/cancel" ? true : [] })
  } })
  const values = { IMAGE_CANCEL_TASK_URL: new URL("/cancel", upstream.url).href, IMAGE_CREATE_TASK_URL: new URL("/create", upstream.url).href, IMAGE_GET_HISTORY_URL: new URL("/history", upstream.url).href, IMAGE_QUERY_TASK_BASE_URL: new URL("/query/", upstream.url).href }
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]))
  using environment = { [Symbol.dispose]() { Object.entries(previous).forEach(([key, value]) => {
    if (value === undefined) { delete process.env[key]; return }
    process.env[key] = value
  }) } }
  Object.entries(values).forEach(([key, value]) => { process.env[key] = value })
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const card = newBoardCard("template", "image")
    card.draft.settings.styleModel = "qwen"
    const fixed = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII="
    card.draft.styleTemplate = {
      definition: { idx: 501, title: "配方", usage_instructions: "", example_images: [], template_type: "preset_recipe", play_description: "前【主体】后", fixed_reference_images: [{ url: fixed }], prompt_setting: "required", reference_image_setting: "optional", reference_image_count: 2 },
      input: { custom: "", mainPrompt: "猫", extraPrompt: "蓝色" },
    }
    saveBoard(id, 0, { ...emptyBoard(), cards: [card] })
    const snapshot = BoardSnapshot.parse({ prompt: boardTemplateContent(card.draft.styleTemplate, []).prompt, styleTemplate: card.draft.styleTemplate, settings: card.draft.settings, references: [] })
    const submission = { cardID: card.id, revision: 1, submissionID: crypto.randomUUID(), snapshot }
    expect(validateBoardSubmission(id, submission).input.snapshot.prompt).toBe("前猫后蓝色")
    expect(() => validateBoardSubmission(id, { ...submission, snapshot: { ...snapshot, prompt: "伪造提示词" } })).toThrow("提交内容与当前草稿不一致")
    expect(() => validateBoardSubmission(id, { ...submission, snapshot: { ...snapshot, styleTemplate: { ...card.draft.styleTemplate!, input: { custom: "", mainPrompt: "狗", extraPrompt: "蓝色" } } } })).toThrow("模板使用参数与当前草稿不一致")
    const generation = await createGeneration({ sessionID: id, detailTitle: "模板测试", capability: "image.generate", prompt: snapshot.prompt, extra: { template: { id: 999, prompt: {} } }, board: submission })
    for (const attempt of Array.from({ length: 160 }, (_, index) => index)) {
      if (Database.use((db) => db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.id, generation.id)).get())?.provider_task_id) break
      if (attempt === 159) throw new Error("Provider creation did not finish")
      await Bun.sleep(25)
    }
    expect(requests[0].args.prompt).toBe("前猫后蓝色")
    expect(requests[0].args.template).toEqual({ id: 501, prompt: { custom: "猫蓝色", mainPrompt: "猫", extraPrompt: "蓝色" } })
    expect(requests[0].args.ref_img_list).toHaveLength(1)
    const record = Database.use((db) => db.select().from(StudioGenerationTable).where(eq(StudioGenerationTable.id, generation.id)).get())!
    expect(record.request.input).toMatchObject({ referenceImages: [fixed], extra: { skipPromptRefine: true, template: { id: 501 } } })
    await cancelGeneration(generation.id)
    await flushStudioHistoryMaintenance(dir.path)
  } })
}, 30000)

test("importing a template generation restores editable fields and its immutable definition without prefix duplication", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const sourceID = session("conversation")
    task(sourceID, "template-import-source", "succeeded")
    const usage = {
      definition: { idx: 501, title: "配方", usage_instructions: "", example_images: [], template_type: "preset_recipe" as const, play_description: "前【主体】后", fixed_reference_images: [{ url: "https://example.test/fixed.png" }], prompt_setting: "optional" as const, reference_image_setting: "optional" as const, reference_image_count: 2 },
      input: { custom: "", mainPrompt: "猫", extraPrompt: "蓝色" },
    }
    Database.use((db) => db.update(StudioGenerationTable).set({ request: { input: { prompt: "前猫后蓝色", styleModel: "qwen", extra: { template: { id: 501, prompt: { custom: "猫蓝色", mainPrompt: "猫", extraPrompt: "蓝色" } } }, board: { snapshot: { styleTemplate: usage } } } } }).where(eq(StudioGenerationTable.id, "template-import-source")).run())
    const id = session("board")
    const imported = importBoardGeneration(id, { revision: 0, cardID: "imported-template", submissionID: crypto.randomUUID(), generationID: "template-import-source", mediaID: "image-1", position: { x: 0, y: 0 }, assets: [], styleTemplate: usage })
    const card = imported.document.cards[0]
    expect(card.draft.styleTemplate?.input).toEqual(usage.input)
    expect(card.draft.prompt).toBe("")
    expect(card.taskLinks[0].snapshot.prompt).toBe("前猫后蓝色")
    expect(boardTemplateContent(card.draft.styleTemplate!, []).prompt).toBe("前猫后蓝色")
    expect(card.taskLinks[0].snapshot.styleTemplate?.definition).toEqual(usage.definition)
    await flushStudioHistoryMaintenance(dir.path)
  } })
})

test("fixed frames and empty groups survive board save and legacy groups remain accepted", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session("board")
    const card = newBoardCard("legacy-member", "image")
    saveBoard(id, 0, { ...emptyBoard(), cards: [card], groups: [{ id: "legacy", title: "旧编组", cardIDs: [card.id] }] })
    expect(getBoard(id).document.groups[0].bounds).toBeUndefined()
    const document = { ...getBoard(id).document, groups: [{ id: "legacy", title: "空编组", cardIDs: [], bounds: { x: -40, y: 50, width: 600, height: 400 } }] }
    saveBoard(id, 1, document)
    expect(getBoard(id).document.groups).toEqual(document.groups)
    await flushStudioHistoryMaintenance(dir.path)
  } })
})
