import { expect, test } from "bun:test"
import { emptyBoard, newBoardCard } from "@opencode-ai/core/studio-board"
import { Instance } from "@/project/instance"
import { SessionID } from "@/session/schema"
import { SessionTable } from "@/session/session.sql"
import { Database } from "@/storage/db"
import { boardCovers, getBoard, saveBoard } from "@/studio/studio-board-service"
import { provideTestInstance, tmpdir } from "../fixture/fixture"

function session() {
  const id = SessionID.descending()
  Database.use((db) => db.insert(SessionTable).values({
    id, project_id: Instance.project.id, slug: id, directory: Instance.directory,
    title: "Canvas review", version: "test", agent: "octo_studio", studio_mode: "board",
    time_created: Date.now(), time_updated: Date.now(),
  }).run())
  return id
}

test("NC-102 database round-trip retains drafts viewport edges and groups", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session()
    const a = newBoardCard("a", "image", { x: -123.5, y: 456.5 })
    a.draft.prompt = "中文草稿\n第二行"
    a.draft.settings.aspectRatio = "16:9"
    a.draft.settings.count = 4
    const document = { ...emptyBoard(), cards: [a, newBoardCard("b", "image")],
      viewport: { x: -300, y: 150, zoom: 0.5 },
      groups: [{ id: "g", title: "编组中文", cardIDs: ["a", "b"] }],
      draftEdges: [{ id: "ab", sourceID: "a", targetID: "b", role: "reference" as const }],
    }
    saveBoard(id, 0, document)
    expect(getBoard(id).document).toEqual(document)
    expect(getBoard(id).revision).toBe(1)
  } })
})

test("NC-053 server rejects duplicate group ownership and missing members atomically", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session()
    const document = { ...emptyBoard(), cards: [newBoardCard("a", "image")] }
    saveBoard(id, 0, document)
    expect(() => saveBoard(id, 1, { ...document, groups: [
      { id: "one", title: "一", cardIDs: ["a"] }, { id: "two", title: "二", cardIDs: ["a"] },
    ] })).toThrow()
    expect(() => saveBoard(id, 1, { ...document, groups: [{ id: "g", title: "缺失", cardIDs: ["missing"] }] })).toThrow()
    expect(getBoard(id).revision).toBe(1)
    expect(getBoard(id).document).toEqual(document)
  } })
})

test("NC-104 stale saves preserve the winner and never advance revision", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session()
    saveBoard(id, 0, { ...emptyBoard(), cards: [newBoardCard("a", "image")] })
    const first = getBoard(id)
    const second = getBoard(id)
    first.document.cards[0].draft.prompt = "窗口一"
    saveBoard(id, first.revision, first.document)
    second.document.cards[0].draft.prompt = "窗口二"
    expect(() => saveBoard(id, second.revision, second.document)).toThrow()
    expect(getBoard(id).document.cards[0].draft.prompt).toBe("窗口一")
    expect(getBoard(id).revision).toBe(2)
  } })
})

test("NC-109 migrated documents reject downgraded and corrupt writes without data loss", async () => {
  await using dir = await tmpdir()
  await provideTestInstance({ directory: dir.path, fn: async () => {
    const id = session()
    const legacy = { ...emptyBoard(), schemaVersion: 1, cards: [newBoardCard("a", "image")] }
    saveBoard(id, 0, legacy)
    expect(getBoard(id).document.schemaVersion).toBe(2)
    expect(() => saveBoard(id, 1, legacy)).toThrow("格式已升级")
    expect(() => saveBoard(id, 1, { schemaVersion: 2, cards: "corrupt" })).toThrow()
    expect(getBoard(id).document.cards[0].id).toBe("a")
    expect(getBoard(id).revision).toBe(1)
  } })
})

test("NC-110 cover batches cannot expose sessions from another directory", async () => {
  await using first = await tmpdir()
  await using second = await tmpdir()
  const id = await provideTestInstance({ directory: first.path, fn: async () => {
    const id = session()
    saveBoard(id, 0, emptyBoard())
    return id
  } })
  await provideTestInstance({ directory: second.path, fn: async () => {
    expect(() => getBoard(id)).toThrow()
    expect(boardCovers([id])).toEqual({})
    expect(() => saveBoard(id, 0, emptyBoard())).toThrow()
  } })
})
