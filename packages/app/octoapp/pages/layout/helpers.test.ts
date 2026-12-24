import { describe, expect, test } from "bun:test"
import type { Session } from "@opencode-ai/sdk/v2/client"
import { roots } from "./helpers"

function session(id: string, input: { directory?: string; parentID?: string; archived?: number } = {}) {
  return {
    id,
    directory: input.directory ?? "/tmp/project",
    parentID: input.parentID,
    time: { created: 0, updated: 0, archived: input.archived },
  } as Session
}

describe("legacy directory sidebar baseline", () => {
  test("roots keeps only visible root sessions for the directory", () => {
    const result = roots({
      session: [
        session("visible"),
        session("archived", { archived: 1 }),
        session("child", { parentID: "visible" }),
        session("other-project", { directory: "/tmp/other" }),
      ],
      path: { directory: "/tmp/project" },
    })
    expect(result.map((item) => item.id)).toEqual(["visible"])
  })
})
