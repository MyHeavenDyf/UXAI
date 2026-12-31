import { expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { createExpandedTurnRows, updateExpandedTurnRows } from "./expanded-turn-rows"
import { keepMountedRowIndices } from "./keep-mounted-rows"

test("collapsing a row releases its keep-mounted record", () => {
  const expanded = updateExpandedTurnRows(new Set(["t:1", "t:2"]), "t:1", false)
  expect([...expanded]).toEqual(["t:2"])
  expect(keepMountedRowIndices([{ key: "t:1" }, { key: "t:2" }], expanded)).toEqual([1])
})

test("expanding and collapsing different turns does not accumulate stale rows", () => {
  const rows = ["t:1", "t:2", "t:3"]
  let expanded: ReadonlySet<string> = new Set()
  for (const key of rows) expanded = updateExpandedTurnRows(expanded, key, true)
  expect(keepMountedRowIndices(rows.map((key) => ({ key })), expanded)).toEqual([0, 1, 2])
  for (const key of rows) expanded = updateExpandedTurnRows(expanded, key, false)
  expect(expanded.size).toBe(0)
  expect(keepMountedRowIndices(rows.map((key) => ({ key })), expanded)).toBeUndefined()
})

test("switching sessions releases the previous session keep-mounted records", async () => {
  const [sessionID, setSessionID] = createSignal("ses_a")
  const state = createRoot((dispose) => ({
    ...createExpandedTurnRows(sessionID),
    dispose,
  }))
  try {
    state.setTurnExpanded("t:1", true)
    state.setTurnExpanded("t:2", true)
    expect(state.rows().size).toBe(2)

    setSessionID("ses_b")
    await Bun.sleep(0)
    expect(state.rows().size).toBe(0)
    expect(keepMountedRowIndices([{ key: "t:1" }, { key: "t:2" }], state.rows())).toBeUndefined()
  } finally {
    state.dispose()
  }
})
