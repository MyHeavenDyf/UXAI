import { describe, expect, test } from "bun:test"
import type { Session } from "@opencode-ai/sdk/v2/client"
import { orderRecentIds, recentAnchor, reinsertRecent } from "./use-session-pin"

function session(id: string, input: { pinned?: boolean; order?: number; updated?: number } = {}) {
  return {
    id,
    pinned: input.pinned ?? false,
    sort_order: input.order ?? 0,
    time: { created: 0, updated: input.updated ?? 0 },
  } as Session
}

describe("sidebar session pin/sort baseline", () => {
  test("recent ordering excludes pinned/grouped sessions and keeps manual sort_order first", () => {
    const ids = orderRecentIds(
      [
        session("pinned", { pinned: true, updated: 100 }),
        session("grouped", { updated: 100 }),
        session("manual-2", { order: 2, updated: 1 }),
        session("manual-1a", { order: 1, updated: 10 }),
        session("manual-1b", { order: 1, updated: 20 }),
      ],
      (id) => id === "grouped",
    )
    expect(ids).toEqual(["manual-1b", "manual-1a", "manual-2"])
  })

  test("unpinning can restore the remembered neighbour slot", () => {
    const ids = ["a", "b", "c"]
    const anchor = recentAnchor(ids, "b")
    expect(anchor).toEqual({ nextId: "c", atEnd: false })
    expect(reinsertRecent(["a", "c"], "b", anchor)).toEqual(["a", "b", "c"])
    expect(reinsertRecent(["a"], "b", { atEnd: true })).toEqual(["a", "b"])
  })
})
