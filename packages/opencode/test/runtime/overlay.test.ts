import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { toWithParts } from "../../src/runtime/memory"
import { MessageOverlay } from "../../src/runtime/overlay"
import { resetDatabase } from "../fixture/db"

const events = [
  { type: "user/message", seq: 1, time: 10, data: { id: "u1", content: [{ type: "text", text: "first" }] } },
  { type: "assistant/message", seq: 2, time: 20, data: { message: { id: "a1", content: [{ type: "text", text: "answer one" }] } } },
  { type: "user/message", seq: 3, time: 30, data: { id: "u2", content: [{ type: "text", text: "second" }] } },
]

const rows = () => toWithParts(events, "ses_overlay")

describe("message overlay (P0-03 display layer)", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("delete hides one message", () => {
    MessageOverlay.deleteMessage("ses_overlay", "msg_u1")
    const visible = MessageOverlay.apply("ses_overlay", rows())
    expect(visible.map((row) => String(row.info.id))).toEqual(["msg_a1", "msg_u2"])
  })

  test("edit replaces part text", () => {
    const target = rows()[0]!
    MessageOverlay.editPart("ses_overlay", target.info.id, target.parts[0]!.id, "edited")
    const visible = MessageOverlay.apply("ses_overlay", rows())
    expect((visible[0]!.parts[0] as { text: string }).text).toBe("edited")
  })

  test("revert hides later messages and unrevert restores only those", () => {
    MessageOverlay.deleteMessage("ses_overlay", "msg_u2")
    MessageOverlay.revert("ses_overlay", ["msg_a1"])
    expect(MessageOverlay.apply("ses_overlay", rows()).map((row) => String(row.info.id))).toEqual(["msg_u1"])

    MessageOverlay.unrevert("ses_overlay")
    // The revert tombstone is gone; the explicit delete stays.
    expect(MessageOverlay.apply("ses_overlay", rows()).map((row) => String(row.info.id))).toEqual(["msg_u1", "msg_a1"])
  })

  test("part delete hides only that part", () => {
    const target = rows()[0]!
    MessageOverlay.deletePart("ses_overlay", target.info.id, target.parts[0]!.id)
    const visible = MessageOverlay.apply("ses_overlay", rows())
    expect(visible[0]!.parts).toEqual([])
    expect(visible).toHaveLength(3)
  })
})
