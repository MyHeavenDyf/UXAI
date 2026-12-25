import { describe, expect, test } from "bun:test"
import {
  canEditInboxItem,
  inboxItemAttachments,
  inboxItemText,
  isUserQueueMessage,
  parseRuntimeInbox,
} from "./runtime-inbox"

describe("runtime inbox projection", () => {
  test("reads both queues and keeps message identity/source", () => {
    const inbox = parseRuntimeInbox({
      live: true,
      values: {
        inbox: {
          "next-turn": [
            {
              id: "m1",
              source: { kind: "user", rpcId: "req-1" },
              content: [{ type: "text", text: "hello" }],
            },
            {
              id: "goal-1",
              source: { kind: "goal", round: 2 },
              content: [{ type: "text", text: "<goal_round>internal</goal_round>" }],
            },
          ],
          "next-step": [{ id: "m2", source: { kind: "user" }, content: [{ type: "text", text: "steer" }] }],
        },
      },
    })

    expect(inbox.live).toBe(true)
    expect(inbox.nextTurn.map((item) => item.id)).toEqual(["m1", "goal-1"])
    expect(inbox.nextTurn[0]?.source?.rpcId).toBe("req-1")
    expect(inbox.nextStep.map((item) => item.id)).toEqual(["m2"])
    expect(isUserQueueMessage(inbox.nextTurn[0]!)).toBe(true)
    expect(isUserQueueMessage(inbox.nextTurn[1]!)).toBe(false)
  })

  test("a cold session has no readable queues", () => {
    expect(parseRuntimeInbox({ live: false, values: { inbox: { "next-turn": [{ id: "m1" }] } } })).toEqual({
      live: false,
      nextTurn: [],
      nextStep: [],
    })
  })

  test("malformed rows are dropped instead of rendered", () => {
    const inbox = parseRuntimeInbox({
      live: true,
      values: { inbox: { "next-turn": [{ nope: true }, { id: "m1", content: "not-an-array" }] } },
    })
    expect(inbox.nextTurn).toEqual([{ id: "m1", content: [] }])
  })
})

describe("queued message presentation", () => {
  test("strips the injected artifact prefix and the chip boundary characters", () => {
    const text = inboxItemText([
      {
        type: "text",
        text: "[\u200BArtifact Folder]: /tmp/work\n规则\n\n---\n@design\u200B 请改标题",
      },
    ])
    expect(text).toBe("@design 请改标题")
  })

  test("collapses newlines and whitespace for the one-line preview", () => {
    expect(inboxItemText([{ type: "text", text: "第一行\n\n第二行\t  " }])).toBe("第一行 第二行")
  })

  test("lists image and file labels without exposing binary data", () => {
    const attachments = inboxItemAttachments([
      { type: "image", attachment: { attachmentId: "a1", name: "shot.png" } },
      { type: "file", attachment: { attachmentId: "a2", name: "brief.pdf", bytes: 42 } },
      { type: "text", text: "hello" },
    ])
    expect(attachments).toEqual([
      { kind: "image", name: "shot.png" },
      { kind: "file", name: "brief.pdf", bytes: 42 },
    ])
  })

  test("only text-only content can be edited", () => {
    expect(canEditInboxItem([{ type: "text", text: "hello" }])).toBe(true)
    expect(canEditInboxItem([{ type: "text", text: "hello" }, { type: "image" }])).toBe(false)
  })
})
