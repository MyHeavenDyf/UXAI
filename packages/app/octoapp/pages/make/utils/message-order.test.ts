import { describe, expect, test } from "bun:test"
import type { Message } from "@opencode-ai/sdk/v2/client"
import { assistantMessagesInTurn, sortMessagesByTime } from "./message-order"

const message = (id: string, role: "user" | "assistant", created: number) =>
  ({ id, role, time: { created } }) as unknown as Message

describe("transcript order", () => {
  // DSH ids are UUIDs: this pair is exactly the shape that made a committed
  // reply invisible (the assistant id sorts before the user id).
  const user = message("msg_a7714376-a226-4679-ba13-ca62b4fe3cad", "user", 1_000)
  const assistant = message("msg_a0a74a3b-fb77-4c80-8415-966523e1e55a", "assistant", 2_000)
  const nextUser = message("msg_00000000-0000-4000-8000-000000000000", "user", 3_000)

  test("sorting by time puts the assistant after its user even when its id is smaller", () => {
    expect(sortMessagesByTime([nextUser, assistant, user]).map((item) => item.id)).toEqual([
      user.id,
      assistant.id,
      nextUser.id,
    ])
  })

  test("collects assistant rows between this user message and the next user", () => {
    expect(assistantMessagesInTurn([nextUser, assistant, user], user.id).map((item) => item.id)).toEqual([assistant.id])
  })

  test("returns nothing for an unknown user message", () => {
    expect(assistantMessagesInTurn([user, assistant], "msg_missing")).toEqual([])
  })
})
