import { describe, expect, test } from "bun:test"
import { createRevertDraftStorage } from "./revert-draft-storage"

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) },
  }
}

describe("createRevertDraftStorage", () => {
  test("readPending 不消费恢复记录，切换会话后仍完整保留文本与附件", () => {
    const storage = memoryStorage()
    const drafts = createRevertDraftStorage(storage)
    const draft = { docJSON: { type: "doc", content: [{ type: "paragraph" }] }, attachments: [{ id: "a1", filename: "a.png" }] }
    expect(drafts.savePending("ses_1", draft)).toBe(true)
    expect(drafts.hasPending("ses_1")).toBe(true)
    expect(drafts.readPending("ses_1")).toEqual(draft)
    expect(drafts.readPending("ses_1")).toEqual(draft)
    expect(drafts.hasPending("ses_1")).toBe(true)
    drafts.clearPending("ses_1")
    expect(drafts.hasPending("ses_1")).toBe(false)
  })

  test("持久化失败返回 false，调用方据此阻止破坏性回退", () => {
    const storage = memoryStorage()
    storage.setItem = () => { throw new Error("QuotaExceededError") }
    const drafts = createRevertDraftStorage(storage)
    expect(drafts.savePending("ses_1", { docJSON: { type: "doc" }, attachments: [] })).toBe(false)
    expect(drafts.saveNewChatRecovery("/dir", { docJSON: { type: "doc" }, attachments: [] })).toBe(false)
  })

  test("首轮删除会话的新会话恢复记录按目录隔离，不覆盖其他工作目录草稿", () => {
    const storage = memoryStorage()
    const drafts = createRevertDraftStorage(storage)
    expect(drafts.saveNewChatRecovery("/dir-a", { docJSON: { type: "doc", tag: "A" }, attachments: [{ id: "a" }] })).toBe(true)
    expect(drafts.saveNewChatRecovery("/dir-b", { docJSON: { type: "doc", tag: "B" }, attachments: [] })).toBe(true)
    expect(drafts.takeNewChatRecovery("/dir-b")).toEqual({ docJSON: { type: "doc", tag: "B" }, attachments: [] })
    expect(drafts.takeNewChatRecovery("/dir-a")).toEqual({
      docJSON: { type: "doc", tag: "A" },
      attachments: [{ id: "a" }],
    })
    expect(drafts.takeNewChatRecovery("/dir-a")).toBeNull()
  })
})
