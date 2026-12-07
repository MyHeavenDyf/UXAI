import { expect, test } from "bun:test"
import { studioCollection, studioCollectionReturn, studioCollectionURL } from "./studio-navigation"
const base = "/workspace/studio"
test("collection switches preserve the first source", () => {
  const first = studioCollectionURL(base, "board", { pathname: base, search: "?history=1" })
  expect(studioCollection(new URL(first, "http://local").search)).toBe("board")
  const second = studioCollectionURL(base, "conversation", {
    pathname: base,
    search: new URL(first, "http://local").search,
  })
  expect(studioCollectionReturn(base, new URL(second, "http://local").search)).toBe(`${base}?history=1`)
})
test("collection returns preserve session sources and reject outside destinations", () => {
  const list = studioCollectionURL(base, "conversation", { pathname: `${base}/session`, search: "?from=assets" })
  expect(studioCollectionReturn(base, new URL(list, "http://local").search)).toBe(`${base}/session?from=assets`)
  for (const target of ["https://example.test", "//evil.test", "/workspace/studio-elsewhere", "/elsewhere/studio"])
    expect(studioCollectionReturn(base, `?returnTo=${encodeURIComponent(target)}`)).toBe(`${base}?hint=home`)
})
test("legacy board links resolve to all boards while media assets remain separate", () => {
  expect(studioCollection("?history=1&tab=board")).toBe("board")
  expect(studioCollection("?history=1")).toBeUndefined()
  expect(studioCollection("?list=conversation")).toBe("conversation")
})
