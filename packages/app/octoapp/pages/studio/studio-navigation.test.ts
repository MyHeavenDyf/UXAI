import { expect, test } from "bun:test"
import {
  studioCollection,
  studioCollectionReturn,
  studioCollectionURL,
  studioNewBoard,
  startStudioBoard,
} from "./studio-navigation"
import { consumePendingGroup } from "@/context/pending-group"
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

test.each(["conversation", "existing-board"])("new board leaves %s and retains its group until creation", (session) => {
  const urls: string[] = []
  startStudioBoard({
    base,
    directory: "/test",
    current: { pathname: `${base}/${session}`, search: "" },
    groupID: "board-group",
    navigate: (url) => {
      urls.push(url)
    },
  })
  const url = new URL(urls[0], "http://local")
  expect(url.pathname).toBe(base)
  expect(url.searchParams.has("hint")).toBe(true)
  expect(studioNewBoard(url.search)).toBe(true)
  expect(consumePendingGroup("studio", "/test", [{ id: "board-group", name: "画布分组", created_at: 0 }])).toBe(
    "board-group",
  )
  expect(consumePendingGroup("studio", "/test", [{ id: "board-group", name: "画布分组", created_at: 0 }])).toBeNull()
})

test("repeated new board entries have distinct identities and clear abandoned group intent", () => {
  const urls: string[] = []
  const navigate = (url: string) => {
    urls.push(url)
  }
  startStudioBoard({
    base,
    directory: "/test",
    current: { pathname: base, search: "" },
    groupID: "abandoned",
    navigate,
  })
  startStudioBoard({
    base,
    directory: "/test",
    current: { pathname: base, search: new URL(urls[0], "http://local").search },
    navigate,
  })
  expect(urls[0]).not.toBe(urls[1])
  expect(consumePendingGroup("studio", "/test", [{ id: "abandoned", name: "old", created_at: 0 }])).toBeNull()
})

test("new boards preserve the board collection return destination, including header creation", () => {
  const urls: string[] = []
  const list = `${base}?list=board&returnTo=${encodeURIComponent(`${base}/source`)}`
  startStudioBoard({
    base,
    directory: "/test",
    current: { pathname: base, search: new URL(list, "http://local").search },
    navigate: (url) => {
      urls.push(url)
    },
  })
  const search = new URL(urls[0], "http://local").search
  expect(studioCollectionReturn(base, search)).toBe(list)
  expect(new URLSearchParams(search).get("from")).toBe("assets")
  startStudioBoard({
    base,
    directory: "/test",
    current: { pathname: `${base}/saved-board`, search },
    navigate: (url) => {
      urls.push(url)
    },
  })
  expect(studioCollectionReturn(base, new URL(urls[1], "http://local").search)).toBe(list)
})

test("board exit and list routes never reopen a new board", () => {
  expect(studioNewBoard("?hint=exit&entry=board")).toBe(false)
  expect(studioNewBoard("?list=board")).toBe(false)
  expect(studioNewBoard("?history=1&tab=board")).toBe(false)
})
