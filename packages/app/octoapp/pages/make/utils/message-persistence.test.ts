import { describe, expect, test } from "bun:test"
import { isTargetUserMessagePersisted } from "./message-persistence"

describe("isTargetUserMessagePersisted", () => {
  test("只认目标 messageId 的 user 消息，历史消息更新不会误确认", () => {
    const history = [
      { id: "msg-old", role: "user" },
      { id: "msg-target", role: "assistant" },
    ]
    expect(isTargetUserMessagePersisted(history, "msg-new")).toBe(false)
    expect(isTargetUserMessagePersisted(history, "msg-old")).toBe(true)
    expect(isTargetUserMessagePersisted([{ id: "msg-new", role: "user" }], "msg-new")).toBe(true)
    expect(isTargetUserMessagePersisted([{ id: "msg-new", role: "user" }], "msg-target")).toBe(false)
  })

  test("缺少目标 id 时不确认", () => {
    expect(isTargetUserMessagePersisted([{ id: "msg-1", role: "user" }], "")).toBe(false)
    expect(isTargetUserMessagePersisted(undefined, "msg-1")).toBe(false)
  })
})
