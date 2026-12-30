import { expect, test } from "bun:test"
import {
  exitStudioBoard,
  rememberStudioHome,
  studioCollection,
  studioCollectionReturn,
  studioCollectionURL,
  studioHomeTab,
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

test("exiting a saved board returns to the collection without restoring it on the next Studio visit", () => {
  const directory = "/collection"
  const sessions = new Map([[directory, "board-2"]])
  const list = studioCollectionURL(base, "board", { pathname: base, search: "" })
  const target = exitStudioBoard({
    base,
    directory,
    search: `?from=assets&returnTo=${encodeURIComponent(list)}`,
    sessionID: "board-2",
    setStudio: (dir, id) => sessions.set(dir, id),
  })
  expect(target).toBe(list)
  expect(studioCollectionReturn(base, new URL(list, "http://local").search)).toBe(base)
  expect(sessions.get(directory)).toBe("")
  expect(studioHomeTab(directory, "")).toBe("board")
})

test("exiting while already on the board list clears the last session without navigating", () => {
  const sessions = new Map([["/list", "board-1"]])
  expect(exitStudioBoard({
    base,
    directory: "/list",
    search: "?list=board",
    setStudio: (dir, id) => sessions.set(dir, id),
  })).toBeUndefined()
  expect(sessions.get("/list")).toBe("")
})

test("exiting a board clears the module's session and restores the board tab on a plain Studio route", () => {
  const sessions = new Map([["/project", "board-1"], ["/other", "chat-2"]])
  const target = exitStudioBoard({
    base,
    directory: "/project",
    search: "",
    sessionID: "board-1",
    setStudio: (dir, id) => sessions.set(dir, id),
  })
  expect(target).toMatch(/\/studio\?hint=\d+&entry=board$/)
  expect(sessions.get("/project")).toBe("")
  expect(studioHomeTab("/project", "")).toBe("board")
  expect(studioHomeTab("/other", "")).toBe("conversation")
  expect(sessions.get("/other")).toBe("chat-2")

  sessions.set("/project", "chat-3")
  const fresh = studioHomeTab("/project", "?hint=new")
  expect(fresh).toBe("conversation")
  rememberStudioHome("/project", fresh, (dir, id) => sessions.set(dir, id))
  expect(sessions.get("/project")).toBe("")
  expect(studioHomeTab("/project", "")).toBe("conversation")
})

test("manual Studio home tab changes survive module switches without opening the board editor", () => {
  const sessions = new Map<string, string>()
  for (const tab of ["board", "conversation"] as const) {
    rememberStudioHome("/manual", tab, (dir, id) => sessions.set(dir, id))
    expect(studioHomeTab("/manual", "")).toBe(tab)
    expect(studioNewBoard("")).toBe(false)
    expect(sessions.get("/manual")).toBe("")
  }
})
