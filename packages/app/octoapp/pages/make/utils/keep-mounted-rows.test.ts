import { expect, test } from "bun:test"
import { keepMountedRowIndices } from "./keep-mounted-rows"

test("no expanded rows keeps nothing mounted", () => {
  expect(keepMountedRowIndices([{ key: "t:1" }, { key: "t:2" }], new Set())).toBeUndefined()
})

test("maps expanded turn keys to real row indices including fork markers", () => {
  const rows = [{ key: "t:1" }, { key: "fm:1" }, { key: "t:2" }, { key: "t:3" }]
  expect(keepMountedRowIndices(rows, new Set(["t:2"]))).toEqual([2])
  expect(keepMountedRowIndices(rows, new Set(["t:1", "t:3"]))).toEqual([0, 3])
})

test("stale expanded keys are ignored", () => {
  expect(keepMountedRowIndices([{ key: "t:1" }], new Set(["t:removed"]))).toBeUndefined()
})
