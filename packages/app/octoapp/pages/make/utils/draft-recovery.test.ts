import { describe, expect, test } from "bun:test"
import { resolveRecoveredDraft } from "./draft-recovery"

describe("resolveRecoveredDraft", () => {
  const recovery = { docJSON: { type: "doc", content: [{ type: "text", text: "revert" }] } }

  test("没有普通草稿时使用恢复记录", () => {
    expect(resolveRecoveredDraft(undefined, recovery)).toBe(recovery.docJSON)
  })

  test("普通草稿与恢复内容一致时使用恢复记录", () => {
    const normal = { type: "doc", content: [{ type: "text", text: "revert" }] }
    expect(resolveRecoveredDraft(normal, recovery)).toBe(recovery.docJSON)
  })

  test("用户后来编辑的普通草稿不被恢复记录覆盖", () => {
    const edited = { type: "doc", content: [{ type: "text", text: "revert + user edit" }] }
    expect(resolveRecoveredDraft(edited, recovery)).toBe(edited)
  })
})
