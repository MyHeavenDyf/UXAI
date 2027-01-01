import { describe, expect, test } from "bun:test"
import type { Session } from "@opencode-ai/sdk/v2/client"
import { sessionAttention } from "./session-attention"

const session = (id: string, parentID?: string) => ({ id, parentID }) as Session

describe("C04 session attention", () => {
  test("a session with its own pending ask is marked", () => {
    expect(sessionAttention([session("a")], { a: [{}] }, {}, "a")).toBe("permission")
    expect(sessionAttention([session("a")], {}, { a: [{}] }, "a")).toBe("question")
  })

  test("a pending ask on a delegated child marks the parent", () => {
    const sessions = [session("root"), session("child", "root"), session("grandchild", "child")]
    expect(sessionAttention(sessions, {}, { grandchild: [{}] }, "root")).toBe("question")
    expect(sessionAttention(sessions, { child: [{}] }, {}, "root")).toBe("permission")
    // The child itself is marked too; the sibling is not.
    expect(sessionAttention(sessions, { child: [{}] }, {}, "child")).toBe("permission")
    expect(sessionAttention([...sessions, session("other")], { child: [{}] }, {}, "other")).toBeUndefined()
  })

  test("a permission outranks a question and an empty bucket means nothing", () => {
    expect(sessionAttention([session("a")], { a: [{}] }, { a: [{}] }, "a")).toBe("permission")
    expect(sessionAttention([session("a")], { a: [] }, { a: [] }, "a")).toBeUndefined()
    expect(sessionAttention([session("a")], {}, {}, "a")).toBeUndefined()
  })

  test("a cyclic parent chain cannot loop", () => {
    const sessions = [session("a", "b"), session("b", "a")]
    expect(sessionAttention(sessions, {}, { b: [{}] }, "a")).toBe("question")
  })
})
