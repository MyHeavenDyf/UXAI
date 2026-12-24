import { expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"
import { createGlobalEmitter } from "@solid-primitives/event-bus"
import type { Session } from "@opencode-ai/sdk/v2/client"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "studio-board-recent-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { StudioBoardRecent } = await import("./studio-board-recent")

function session(id: string, updated: number, mode: Session["studio_mode"] = "board"): Session {
  return {
    id,
    title: id,
    slug: id,
    projectID: "project",
    directory: "/test",
    version: "test",
    agent: "octo_studio",
    scope: "studio",
    studio_mode: mode,
    pinned: false,
    sort_order: 0,
    time: { created: 1, updated },
  }
}

test("deleting recent boards refills cards and updates more through consecutive deletions", async () => {
  const event = createGlobalEmitter<{ [key: string]: Session }>()
  const boards = [session("latest", 4), session("second", 3), session("third", 2), session("fourth", 1)]
  const deleted = new Set<string>()
  const thumbnails: string[][] = []
  let loads = 0
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => createComponent(StudioBoardRecent, {
    scope: "server:/test",
    active: true,
    subscribeDeleted: (listener) => event.on("/test", listener),
    load: async () => {
      loads++
      return boards.filter((board) => !deleted.has(board.id)).slice(0, 3)
    },
    loadThumbnails: (sessions) => thumbnails.push(sessions.map((item) => item.id)),
    thumbnails: {},
    mediaURL: (value) => value,
    onNew: () => {},
    onOpen: () => {},
    onMore: () => {},
  }), container)
  const cards = () => Array.from(container.querySelectorAll(".studio-board-recent-card"), (card) => card.textContent)
  try {
    await Bun.sleep(10)
    expect(cards()).toEqual(["latest", "second"])
    event.emit("/other", boards[0])
    event.emit("/test", session("conversation", 5, "conversation"))
    expect(loads).toBe(1)
    deleted.add("latest")
    event.emit("/test", boards[0])
    await Bun.sleep(10)
    expect(cards()).toEqual(["second", "third"])
    expect(container.querySelector(".studio-board-recent-more")).not.toBeNull()
    deleted.add("second")
    event.emit("/test", boards[1])
    await Bun.sleep(10)
    expect(cards()).toEqual(["third", "fourth"])
    expect(container.querySelector(".studio-board-recent-more")).toBeNull()
    deleted.add("third")
    event.emit("/test", boards[2])
    await Bun.sleep(10)
    expect(cards()).toEqual(["fourth"])
    expect(thumbnails.at(-1)).toEqual(["fourth"])
    expect(loads).toBe(4)
  } finally {
    dispose()
    container.remove()
  }
  event.emit("/test", boards[3])
  expect(loads).toBe(4)
})

test("recent boards show the latest two edited boards and provide new, open and more actions", async () => {
  const actions: string[] = []
  const thumbnails: string[][] = []
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(StudioBoardRecent, {
        scope: "one",
        active: true,
        load: async () => [
          session("older", 1),
          session("latest", 8),
          session("second", 4),
          session("conversation", 99, "conversation"),
        ],
        loadThumbnails: (sessions) => thumbnails.push(sessions.map((item) => item.id)),
        thumbnails: { latest: { url: "https://example.test/cover.png", updatedAt: 8 } },
        mediaURL: (value) => value,
        onNew: () => actions.push("new"),
        onOpen: (id) => actions.push(id),
        onMore: () => actions.push("more"),
      }),
    container,
  )
  try {
    await Bun.sleep(10)
    const cards = Array.from(container.querySelectorAll<HTMLButtonElement>(".studio-board-recent-card"))
    expect(cards.map((card) => card.textContent)).toEqual(["latest", "second"])
    expect(thumbnails).toEqual([["latest", "second"]])
    expect(container.querySelector("img")?.src).toBe("https://example.test/cover.png")
    container.querySelector<HTMLButtonElement>(".studio-board-recent-new")!.click()
    cards[0].click()
    const more = container.querySelector<HTMLButtonElement>(".studio-board-recent-more")!
    expect(more.disabled).toBe(false)
    more.click()
    expect(actions).toEqual(["new", "latest", "more"])
  } finally {
    dispose()
    container.remove()
  }
})

test.each([0, 1, 2, 3])("recent boards only show more when there are over two boards (%i)", async (count) => {
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () => createComponent(StudioBoardRecent, {
      scope: "one",
      active: true,
      load: async () => [
        ...Array.from({ length: count }, (_, index) => session(`board-${index}`, index)),
        session("conversation", 99, "conversation"),
        { ...session("archived", 100), time: { created: 1, updated: 100, archived: 101 } },
      ],
      loadThumbnails: () => {},
      thumbnails: {},
      mediaURL: (value) => value,
      onNew: () => {},
      onOpen: () => {},
      onMore: () => {},
    }),
    container,
  )
  try {
    await Bun.sleep(10)
    expect(container.querySelectorAll(".studio-board-recent-card")).toHaveLength(Math.min(count, 2))
    expect(Boolean(container.querySelector(".studio-board-recent-more"))).toBe(count > 2)
  } finally {
    dispose()
    container.remove()
  }
})

test("recent boards refresh on return and discard responses from another directory", async () => {
  const [state, setState] = createStore({ scope: "one", active: true })
  const first = Promise.withResolvers<Session[]>()
  let loads = 0
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(StudioBoardRecent, {
        get scope() {
          return state.scope
        },
        get active() {
          return state.active
        },
        load: () => (++loads === 1 ? first.promise : Promise.resolve([session(state.scope, loads)])),
        loadThumbnails: () => {},
        thumbnails: {},
        mediaURL: (value) => value,
        onNew: () => {},
        onOpen: () => {},
        onMore: () => {},
      }),
    container,
  )
  try {
    setState("scope", "two")
    await Bun.sleep(10)
    first.resolve([session("stale", 100)])
    await Bun.sleep(10)
    expect(container.querySelector(".studio-board-recent-card")?.textContent).toBe("two")
    setState("active", false)
    expect(loads).toBe(2)
    setState("active", true)
    await Bun.sleep(10)
    expect(loads).toBe(3)
  } finally {
    dispose()
    container.remove()
  }
})

test("recent boards retry a failed list and do not invent missing boards", async () => {
  let loads = 0
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(StudioBoardRecent, {
        scope: "one",
        active: true,
        load: async () => {
          if (++loads === 1) throw new Error("Offline")
          return []
        },
        loadThumbnails: () => {},
        thumbnails: {},
        mediaURL: (value) => value,
        onNew: () => {},
        onOpen: () => {},
        onMore: () => {},
      }),
    container,
  )
  try {
    await Bun.sleep(10)
    const retry = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "加载失败，重试",
    )!
    retry.click()
    await Bun.sleep(10)
    expect(loads).toBe(2)
    expect(container.querySelectorAll(".studio-board-recent-card")).toHaveLength(0)
    expect(container.textContent).not.toContain("加载失败")
    expect(container.textContent).toContain("新建画布")
  } finally {
    dispose()
    container.remove()
  }
})
