import { describe, expect, test } from "bun:test"
import { areExpectedPartsPersisted, isTargetUserMessagePersisted } from "./message-persistence"

describe("isTargetUserMessagePersisted", () => {
  test("仅 messageId + user role 不足以确认，正文未持久化时返回 false", () => {
    const messages = [{ id: "msg-new", role: "user" }]
    expect(
      isTargetUserMessagePersisted(messages, [{ type: "text", text: "partial" }], {
        messageId: "msg-new",
        text: "expected body",
      }),
    ).toBe(false)
  })

  test("历史消息更新不会误确认目标消息", () => {
    const history = [
      { id: "msg-old", role: "user" },
      { id: "msg-target", role: "assistant" },
    ]
    expect(
      isTargetUserMessagePersisted(history, [{ type: "text", text: "expected" }], {
        messageId: "msg-new",
        text: "expected",
      }),
    ).toBe(false)
    expect(
      isTargetUserMessagePersisted([{ id: "msg-target", role: "user" }], [{ type: "text", text: "expected" }], {
        messageId: "msg-target",
        text: "expected",
      }),
    ).toBe(true)
  })

  test("正文、附件清单和图片附件 Part 全部持久化后才确认", () => {
    const messages = [{ id: "msg-1", role: "user" }]
    const parts = [
      { type: "text", text: "body" },
      { type: "text", text: "[附件: a.txt]" },
      { type: "file", filename: "a.png", mime: "image/png" },
      { type: "file", filename: "b.png", mime: "image/png" },
    ]
    const expected = {
      messageId: "msg-1",
      text: "body",
      manifestText: "[附件: a.txt]",
      files: [
        { filename: "a.png", mime: "image/png" },
        { filename: "b.png", mime: "image/png" },
      ],
    }
    expect(isTargetUserMessagePersisted(messages, parts, expected)).toBe(true)
    expect(isTargetUserMessagePersisted(messages, parts.slice(0, 3), expected)).toBe(false)
    expect(
      isTargetUserMessagePersisted(messages, [{ type: "text", text: "body" }, { type: "file", filename: "a.png", mime: "image/png" }], expected),
    ).toBe(false)
  })

  test("重复附件按数量匹配", () => {
    const parts = [{ type: "file", filename: "a.png", mime: "image/png" }]
    expect(
      areExpectedPartsPersisted(parts, {
        files: [
          { filename: "a.png", mime: "image/png" },
          { filename: "a.png", mime: "image/png" },
        ],
      }),
    ).toBe(false)
  })
})
