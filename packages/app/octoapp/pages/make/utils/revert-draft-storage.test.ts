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
    const draft = {
      docJSON: { type: "doc", content: [{ type: "paragraph" }] },
      attachments: [{ id: "a1", filename: "a.png", mime: "image/png", size: 1, status: "done", source: "local", path: "/tmp/a.png" }],
    }
    expect(drafts.savePending("ses_1", "tx-1", draft)).toBe(true)
    expect(drafts.hasPending("ses_1")).toBe(true)
    expect(drafts.readPending("ses_1")).toMatchObject({ transactionId: "tx-1", ...draft })
    expect(drafts.readPending("ses_1")).toMatchObject({ transactionId: "tx-1", ...draft })
    expect(drafts.hasPending("ses_1")).toBe(true)
    drafts.clearPending("ses_1", "tx-1")
    expect(drafts.hasPending("ses_1")).toBe(false)
  })

  test("旧事务确认不能清理新事务的恢复记录", () => {
    const storage = memoryStorage()
    const drafts = createRevertDraftStorage(storage)
    drafts.savePending("ses_1", "tx-old", { docJSON: { type: "doc", tag: "old" }, attachments: [] })
    drafts.savePending("ses_1", "tx-new", { docJSON: { type: "doc", tag: "new" }, attachments: [] })
    drafts.clearPending("ses_1", "tx-old")
    expect(drafts.readPending("ses_1")?.docJSON.tag).toBe("new")
    drafts.clearPending("ses_1", "tx-new")
    expect(drafts.readPending("ses_1")).toBeNull()
  })

  test("持久化失败返回 false，调用方据此阻止破坏性回退", () => {
    const storage = memoryStorage()
    storage.setItem = () => { throw new Error("QuotaExceededError") }
    const drafts = createRevertDraftStorage(storage)
    expect(drafts.savePending("ses_1", "tx-1", { docJSON: { type: "doc" }, attachments: [] })).toBe(false)
    expect(drafts.saveNewChatRecovery("/dir", "tx-1", { docJSON: { type: "doc" }, attachments: [] })).toBe(false)
  })

  test("新会话恢复记录读取不删除，按目录隔离且旧事务清理不影响新事务", () => {
    const storage = memoryStorage()
    const drafts = createRevertDraftStorage(storage)
    expect(drafts.saveNewChatRecovery("/dir-a", "tx-a", { docJSON: { type: "doc", tag: "A" }, attachments: [{ id: "a", filename: "a.png", mime: "image/png", size: 1, status: "done", source: "local", path: "/tmp/a.png" }] })).toBe(true)
    expect(drafts.saveNewChatRecovery("/dir-b", "tx-b", { docJSON: { type: "doc", tag: "B" }, attachments: [] })).toBe(true)
    expect(drafts.readNewChatRecovery("/dir-b")?.docJSON.tag).toBe("B")
    expect(drafts.readNewChatRecovery("/dir-a")).toMatchObject({
      transactionId: "tx-a",
      docJSON: { type: "doc", tag: "A" },
      attachments: [{ id: "a", filename: "a.png", mime: "image/png", size: 1, status: "done", source: "local", path: "/tmp/a.png" }],
    })
    drafts.clearNewChatRecovery("/dir-a", "tx-old")
    expect(drafts.readNewChatRecovery("/dir-a")?.transactionId).toBe("tx-a")
    drafts.clearNewChatRecovery("/dir-a", "tx-a")
    expect(drafts.readNewChatRecovery("/dir-a")).toBeNull()
    expect(drafts.readNewChatRecovery("/dir-b")?.docJSON.tag).toBe("B")
  })
})
