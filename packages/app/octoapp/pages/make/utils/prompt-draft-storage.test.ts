import { describe, expect, test } from "bun:test"
import { createPromptDraftStorage } from "./prompt-draft-storage"

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) },
  }
}

describe("createPromptDraftStorage", () => {
  test("正文与附件作为同一草稿版本原子保存/读取", () => {
    const storage = memoryStorage()
    const drafts = createPromptDraftStorage(storage)
    const doc = { type: "doc", tag: "v1" }
    const attachment = { id: "a1", filename: "a.png", mime: "image/png", size: 1, status: "done", source: "local", path: "/tmp/a.png" }
    expect(drafts.save("ses_1", "/dir", doc, [attachment])).toBe(true)
    const loaded = drafts.load("ses_1", "/dir")
    expect(loaded?.docJSON).toEqual(doc)
    expect(loaded?.attachments).toEqual([attachment])
    expect(loaded?.updatedAt).toEqual(expect.any(Number))
  })

  test("用户删除附件后的普通草稿版本保留空附件，下次读取不混入旧记录", () => {
    const storage = memoryStorage()
    const drafts = createPromptDraftStorage(storage)
    drafts.save("ses_1", "/dir", { type: "doc", tag: "v2" }, [])
    expect(drafts.load("ses_1", "/dir")).toMatchObject({
      docJSON: { type: "doc", tag: "v2" },
      attachments: [],
    })
  })

  test("客户端重启后仍保留恢复事务绑定与附件版本", () => {
    const storage = memoryStorage()
    const first = createPromptDraftStorage(storage)
    const attachment = { id: "keep", filename: "k.png", mime: "image/png", size: 1, status: "done", source: "local", path: "/tmp/k.png" }
    first.save("ses_1", "/dir", { type: "doc", tag: "restart" }, [attachment], "tx-1")
    const restarted = createPromptDraftStorage(storage)
    expect(restarted.load("ses_1", "/dir")).toMatchObject({
      docJSON: { type: "doc", tag: "restart" },
      attachments: [attachment],
      recoveryTransactionId: "tx-1",
    })
  })

  test("持久化失败返回 false 且保留旧草稿", () => {
    const storage = memoryStorage()
    const drafts = createPromptDraftStorage(storage)
    drafts.save("ses_1", "/dir", { type: "doc", tag: "old" }, [])
    storage.setItem = () => { throw new Error("QuotaExceededError") }
    expect(drafts.save("ses_1", "/dir", { type: "doc", tag: "new" }, [])).toBe(false)
    expect(drafts.load("ses_1", "/dir")?.docJSON).toEqual({ type: "doc", tag: "old" })
  })

  test("旧全局 __draft__ 仅一次性迁移到当前目录，不覆盖其他目录草稿", () => {
    const storage = memoryStorage({
      "octo:make:prompt:__draft__": JSON.stringify({ v: 2, doc: { type: "doc", tag: "legacy" } }),
    })
    const drafts = createPromptDraftStorage(storage)
    const migrated = drafts.load(undefined, "/dir-a")
    expect(migrated?.docJSON).toEqual({ type: "doc", tag: "legacy" })
    expect(migrated?.updatedAt).toBe(0)
    expect(storage.data.has("octo:make:prompt:__draft__")).toBe(false)
    expect(drafts.load(undefined, "/dir-a")?.docJSON).toEqual({ type: "doc", tag: "legacy" })

    drafts.save(undefined, "/dir-b", { type: "doc", tag: "B" }, [])
    expect(drafts.load(undefined, "/dir-a")?.docJSON).toEqual({ type: "doc", tag: "legacy" })
    expect(drafts.load(undefined, "/dir-b")?.docJSON).toEqual({ type: "doc", tag: "B" })
  })
})
