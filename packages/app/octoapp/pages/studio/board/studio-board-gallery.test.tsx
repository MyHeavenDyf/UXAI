import { expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"
import type { Session } from "@opencode-ai/sdk/v2/client"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "studio-board-gallery-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
import type { BoardSessionPage } from "./studio-board-header"
const { StudioBoardGallery } = await import("./studio-board-gallery")
const { createSessionThumbnailStore } = await import("../session-thumbnail")
const { PlatformProvider } = await import("@/context/platform")

function session(id: string, updated = Date.now() - 150_000): Session {
  return {
    id,
    title: id,
    slug: id,
    projectID: "project",
    directory: "/test",
    version: "test",
    agent: "octo_studio",
    scope: "studio",
    studio_mode: "board",
    pinned: false,
    sort_order: 0,
    time: { created: 1, updated },
  }
}

function setup(load: (cursor?: string) => Promise<BoardSessionPage>) {
  const [state, setState] = createStore({ scope: "one", refreshKey: 0 })
  const actions: string[] = []
  const thumbnails: string[][] = []
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(StudioBoardGallery, {
        get scope() {
          return state.scope
        },
        get refreshKey() {
          return state.refreshKey
        },
        load,
        loadThumbnails: (sessions) => thumbnails.push(sessions.map((item) => item.id)),
        thumbnails: {
          a: { url: "https://example.test/a.png", updatedAt: 1 },
          b: { url: "https://example.test/b.mp4", kind: "video", updatedAt: 1 },
        },
        mediaURL: (value) => value,
        onNew: () => actions.push("new"),
        onOpen: (id) => actions.push(id),
      }),
    container,
  )
  return {
    container,
    actions,
    thumbnails,
    setState,
    dispose: () => {
      dispose()
      container.remove()
    },
  }
}
function click(container: HTMLElement, label: string) {
  const button = Array.from(container.querySelectorAll("button")).find(
    (item) => item.textContent?.trim() === label || item.getAttribute("aria-label") === label,
  )
  if (!button) throw new Error(`Missing button ${label}: ${container.textContent}`)
  button.click()
}

test("board gallery loads more than two boards, shows mixed covers and modification times and opens boards", async () => {
  const value = setup(async () => ({ sessions: [session("c", 1), session("b"), session("a", Date.now())] }))
  try {
    await Bun.sleep(10)
    expect(
      Array.from(value.container.querySelectorAll(".studio-board-gallery-card .studio-board-gallery-title")).map((item) => item.textContent),
    ).toEqual(["a", "b", "c"])
    expect(value.container.querySelector("img")?.src).toBe("https://example.test/a.png")
    expect(value.container.querySelector("video")?.src).toBe("https://example.test/b.mp4")
    expect(value.container.querySelectorAll("time")).toHaveLength(3)
    expect(value.container.textContent).toContain("2分钟前修改")
    expect(value.container.textContent).not.toMatch(/全部|筛选|排序/)
    click(value.container, "新建画布")
    value.container.querySelector<HTMLButtonElement>('.studio-board-gallery-card[title="a"]')!.click()
    expect(value.actions).toEqual(["new", "a"])
    const image = value.container.querySelector("img")!
    image.dispatchEvent(new Event("error"))
    expect(value.container.querySelector("img")).toBeNull()
    expect(value.container.querySelectorAll(".studio-board-gallery-placeholder")).toHaveLength(2)
  } finally {
    value.dispose()
  }
})

test("board gallery retries pagination at the same cursor and deduplicates overlapping pages", async () => {
  const cursors: (string | undefined)[] = []
  let failed = false
  const value = setup(async (cursor) => {
    cursors.push(cursor)
    if (!cursor) return { sessions: [session("a")], nextCursor: "second" }
    if (!failed) {
      failed = true
      throw new Error("Offline")
    }
    return { sessions: [session("a"), session("b")], nextCursor: "second" }
  })
  try {
    await Bun.sleep(10)
    click(value.container, "加载更多画布")
    await Bun.sleep(10)
    expect(value.container.querySelectorAll(".studio-board-gallery-card")).toHaveLength(1)
    click(value.container, "加载失败，重试")
    await Bun.sleep(10)
    expect(cursors).toEqual([undefined, "second", "second"])
    expect(value.container.querySelectorAll(".studio-board-gallery-card")).toHaveLength(2)
    expect(value.container.textContent).not.toContain("加载更多画布")
  } finally {
    value.dispose()
  }
})

test("board gallery drops old directory responses and refreshes when assets are reopened", async () => {
  const first = Promise.withResolvers<BoardSessionPage>()
  let loads = 0
  const value = setup(() =>
    ++loads === 1 ? first.promise : Promise.resolve({ sessions: [session(`current-${loads}`)] }),
  )
  try {
    value.setState("scope", "two")
    await Bun.sleep(10)
    first.resolve({ sessions: [session("stale")], nextCursor: "stale" })
    await Bun.sleep(10)
    expect(value.container.textContent).not.toContain("stale")
    expect(value.container.textContent).toContain("current-2")
    value.setState("refreshKey", 1)
    await Bun.sleep(10)
    expect(value.container.textContent).toContain("current-3")
    expect(value.container.querySelectorAll(".studio-board-gallery-card")).toHaveLength(1)
  } finally {
    value.dispose()
  }
})

test("board gallery first-page error can retry and empty results keep new board available", async () => {
  let loads = 0
  const value = setup(async () => {
    if (++loads === 1) throw new Error("Offline")
    return { sessions: [] }
  })
  try {
    await Bun.sleep(10)
    click(value.container, "加载失败，重试")
    await Bun.sleep(10)
    expect(loads).toBe(2)
    expect(value.container.querySelectorAll(".studio-board-gallery-card")).toHaveLength(0)
    click(value.container, "新建画布")
    expect(value.actions).toEqual(["new"])
  } finally {
    value.dispose()
  }
})

test("board gallery keeps every page's thumbnails queued while earlier requests are pending", async () => {
  const first = Promise.withResolvers<void>()
  const calls: string[] = []
  const directory = `/gallery-thumbnails-${crypto.randomUUID()}`
  const messages: Parameters<
    typeof createSessionThumbnailStore
  >[0]["globalSDK"]["client"]["session"]["messages"] = async ({ sessionID }) => {
    calls.push(sessionID)
    if (sessionID === "a") await first.promise
    return {
      data: [
        {
          info: {
            id: `message-${sessionID}`,
            sessionID,
            role: "assistant",
            parentID: "user",
            modelID: "test",
            providerID: "test",
            mode: "studio",
            agent: "octo_studio",
            path: { cwd: directory, root: directory },
            time: { created: 1 },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          },
          parts: [
            {
              id: `part-${sessionID}`,
              sessionID,
              messageID: `message-${sessionID}`,
              type: "tool",
              callID: `call-${sessionID}`,
              tool: "internel_image_generate",
              state: {
                status: "completed",
                title: "生成图片",
                input: {},
                metadata: {},
                time: { start: 1, end: 2 },
                output: JSON.stringify({ media: [{ kind: "image", url: `https://example.test/${sessionID}.png` }] }),
              },
            },
          ],
        },
      ],
    }
  }
  function Gallery() {
    const thumbnails = createSessionThumbnailStore({
      dir: () => directory,
      globalSDK: {
        url: "http://gallery.test",
        client: { session: { messages } },
        createClient: () => ({ session: { messages } }),
      },
    })
    return createComponent(StudioBoardGallery, {
      scope: directory,
      load: async (cursor) => ({
        sessions: [session(cursor ?? "a", 1)],
        nextCursor: cursor === "c" ? undefined : cursor === "b" ? "c" : "b",
      }),
      loadThumbnails: (sessions) => void thumbnails.loadThumbnails(sessions),
      thumbnails: thumbnails.thumbnails,
      mediaURL: (value) => value,
      onNew: () => {},
      onOpen: () => {},
    })
  }
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(PlatformProvider, {
        value: {
          platform: "web",
          openLink: () => {},
          restart: async () => {},
          back: () => {},
          forward: () => {},
          notify: async () => {},
        },
        get children() {
          return createComponent(Gallery, {})
        },
      }),
    container,
  )
  try {
    await Bun.sleep(10)
    click(container, "加载更多画布")
    await Bun.sleep(10)
    click(container, "加载更多画布")
    await Bun.sleep(10)
    expect(container.querySelectorAll(".studio-board-gallery-card")).toHaveLength(3)
    expect(calls).toEqual(["a"])
    first.resolve()
    await Bun.sleep(10)
    expect(calls).toEqual(["a", "b", "c"])
    expect(
      Array.from(container.querySelectorAll("img"))
        .map((image) => image.src)
        .sort(),
    ).toEqual(["https://example.test/a.png", "https://example.test/b.png", "https://example.test/c.png"])
    expect(container.querySelectorAll(".studio-board-gallery-placeholder")).toHaveLength(0)
  } finally {
    first.resolve()
    dispose()
    container.remove()
  }
})
