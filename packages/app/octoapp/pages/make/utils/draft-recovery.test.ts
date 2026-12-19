import { describe, expect, test } from "bun:test"
import { resolveComposerDraft } from "./draft-recovery"

describe("resolveComposerDraft", () => {
  const recovery = {
    docJSON: { type: "doc", content: [{ type: "text", text: "revert" }] },
    attachments: [{ id: "old-attachment" }],
    updatedAt: 100,
    transactionId: "tx-1",
  }

  test("没有普通草稿时使用恢复记录并绑定事务", () => {
    expect(resolveComposerDraft(null, recovery)).toMatchObject({
      source: "recovery",
      docJSON: recovery.docJSON,
      attachments: recovery.attachments,
      recoveryTransactionId: "tx-1",
    })
  })

  test("空白普通草稿不覆盖唯一恢复记录", () => {
    const empty = { docJSON: { type: "doc", content: [{ type: "paragraph" }] }, attachments: [], updatedAt: 200 }
    expect(resolveComposerDraft(empty, recovery).source).toBe("recovery")
  })

  test("用户后编辑的普通草稿整体优先，不混入旧恢复附件且不绑定未消费事务", () => {
    const edited = {
      docJSON: { type: "doc", content: [{ type: "text", text: "edited" }] },
      attachments: [],
      updatedAt: 300,
    }
    expect(resolveComposerDraft(edited, recovery)).toMatchObject({
      source: "normal",
      docJSON: edited.docJSON,
      attachments: [],
    })
    expect(resolveComposerDraft(edited, recovery).recoveryTransactionId).toBeUndefined()
  })

  test("由恢复记录物化后的普通草稿仍保留事务绑定", () => {
    const materialized = {
      docJSON: recovery.docJSON,
      attachments: recovery.attachments,
      updatedAt: 300,
      recoveryTransactionId: "tx-1",
    }
    const resolved = resolveComposerDraft(materialized, recovery)
    expect(resolved.source).toBe("normal")
    expect(resolved.recoveryTransactionId).toBe("tx-1")
  })

  test("用户主动删除全部附件但保留正文后，切换会话不恢复旧附件", () => {
    const normal = {
      docJSON: { type: "doc", content: [{ type: "text", text: "keep text" }] },
      attachments: [],
      updatedAt: 300,
    }
    const resolved = resolveComposerDraft(normal, recovery)
    expect(resolved.source).toBe("normal")
    expect(resolved.attachments).toEqual([])
    expect(resolved.docJSON).toBe(normal.docJSON)
  })

  test("普通草稿早于恢复记录时采用恢复记录", () => {
    const old = {
      docJSON: { type: "doc", content: [{ type: "text", text: "old" }] },
      attachments: [],
      updatedAt: 50,
    }
    expect(resolveComposerDraft(old, recovery).source).toBe("recovery")
  })
})
