import { expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"
import { createOpencodeClient, type Session } from "@opencode-ai/sdk/v2/client"
import type { BoardThumbnail } from "@opencode-ai/core/studio-board-thumbnail"
import type { ThumbnailEntry } from "./session-thumbnail"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "studio-session-thumbnail-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { StudioSessionThumbnail } = await import("./studio-session-thumbnail")
const { createSessionThumbnailStore } = await import("./session-thumbnail")
const { PlatformProvider } = await import("@/context/platform")

function preview(entry: ThumbnailEntry) {
  const [state, setState] = createStore({ entry })
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(StudioSessionThumbnail, {
        get entry() {
          return state.entry
        },
        mediaURL: (value) => value,
        fallback: "暂无预览",
      }),
    container,
  )
  return {
    container,
    setState,
    [Symbol.dispose]() {
      dispose()
      container.remove()
    },
  }
}

test("shared sidebar and canvas preview falls back from missing thumbnail to original, then placeholder, and recovers on update", () => {
  using value = preview({
    url: ".octo/ses/thumbnails/old.webp",
    originalUrl: "https://example.test/original.png",
    updatedAt: 1,
  })
  expect(value.container.querySelector("img")?.getAttribute("src")).toBe(".octo/ses/thumbnails/old.webp")
  value.container.querySelector("img")!.dispatchEvent(new Event("error"))
  expect(value.container.querySelector("img")?.src).toBe("https://example.test/original.png")
  value.container.querySelector("img")!.dispatchEvent(new Event("error"))
  expect(value.container.textContent).toBe("暂无预览")
  value.setState("entry", "url", "https://example.test/new.png")
  expect(value.container.querySelector("img")?.src).toBe("https://example.test/new.png")
})

test("video poster renders as an image and can fall back to the original video", () => {
  using value = preview({
    url: ".octo/ses/thumbnails/video.webp",
    originalUrl: "https://example.test/video.mp4",
    kind: "video",
    updatedAt: 1,
  })
  expect(value.container.querySelector("video")).toBeNull()
  value.container.querySelector("img")!.dispatchEvent(new Event("error"))
  expect(value.container.querySelector("video")?.src).toBe("https://example.test/video.mp4")
  value.container.querySelector("video")!.dispatchEvent(new Event("error"))
  expect(value.container.textContent).toBe("暂无预览")
})

async function storeFixture(
  covers: () => Promise<Record<string, BoardThumbnail & { revision: number }>>,
  ensureBoardThumbnail?: Parameters<typeof createSessionThumbnailStore>[0]["ensureBoardThumbnail"],
  platform?: Partial<Parameters<typeof PlatformProvider>[0]["value"]>,
) {
  const requests: string[][] = []
  const directory = `/thumbnail-test-${crypto.randomUUID()}`
  const transport: typeof fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      if (!request.url.endsWith("/studio/boards/covers")) throw new Error(`Unexpected message request: ${request.url}`)
      requests.push(((await request.json()) as { sessionIDs: string[] }).sessionIDs)
      return Response.json(await covers())
    },
    { preconnect: globalThis.fetch.preconnect },
  )
  const client = createOpencodeClient({ baseUrl: "http://thumbnail.test", fetch: transport, throwOnError: true })
  let store!: ReturnType<typeof createSessionThumbnailStore>
  function Probe() {
    store = createSessionThumbnailStore({
      dir: () => directory,
      ensureBoardThumbnail,
      globalSDK: { url: "http://thumbnail.test", client, createClient: () => client },
    })
    return null
  }
  const container = document.createElement("div")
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
          ...platform,
        },
        get children() {
          return createComponent(Probe, {})
        },
      }),
    container,
  )
  await Bun.sleep(10)
  const sessions: Session[] = [
    {
      id: "board",
      title: "画布",
      slug: "board",
      projectID: "test",
      directory,
      version: "test",
      agent: "octo_studio",
      scope: "studio",
      studio_mode: "board",
      pinned: false,
      sort_order: 0,
      time: { created: 1, updated: 1 },
    },
  ]
  return {
    store,
    sessions,
    requests,
    [Symbol.dispose]() {
      dispose()
      container.remove()
    },
  }
}

test("board preview backfills without messages, follows saved changes and clears deleted media", async () => {
  const state = {
    cover: {
      manual: false,
      revision: 1,
      media: { id: "upload", url: "https://example.test/upload.png" },
    } as BoardThumbnail & { revision: number },
  }
  using value = await storeFixture(async () => ({ board: state.cover }))
  await value.store.loadThumbnails(value.sessions)
  expect(value.store.thumbnails.board).toMatchObject({ url: "https://example.test/upload.png", board: true })
  value.store.setThumbnail("board", "https://example.test/removed-result.png", "image", 999)
  expect(value.store.thumbnails.board.url).toBe("https://example.test/upload.png")
  state.cover = { manual: true, revision: 2, media: { id: "manual", url: "https://example.test/manual.png" } }
  await value.store.loadThumbnails(value.sessions)
  expect(value.store.thumbnails.board).toMatchObject({ manual: true, url: "https://example.test/manual.png" })
  state.cover = { manual: false, revision: 3 }
  await value.store.loadThumbnails(value.sessions)
  expect(value.store.thumbnails.board).toBeUndefined()
  expect(value.store.isBoardSession("board")).toBe(true)
  expect(value.requests).toEqual([["board"], ["board"], ["board"]])
})

test("late board reads and thumbnail encoding cannot replace a newly selected cover", async () => {
  const read = Promise.withResolvers<Record<string, BoardThumbnail & { revision: number }>>()
  const encoding = Promise.withResolvers<string | undefined>()
  const generated = {
    manual: false,
    revision: 1,
    generationID: "generation",
    mediaIndex: 0,
    media: { id: "image", url: "https://example.test/original.png", thumbnailStatus: "pending" },
  }
  using value = await storeFixture(
    () => read.promise,
    () => encoding.promise,
  )
  const loading = value.store.loadThumbnails(value.sessions)
  await Bun.sleep(10)
  value.store.setBoardThumbnail("board", generated)
  value.store.setBoardThumbnail("board", { manual: true, media: { id: "new", url: "https://example.test/chosen.png" } })
  read.resolve({ board: generated })
  await loading
  encoding.resolve(".octo/ses/thumbnails/generated.webp")
  await Bun.sleep(10)
  expect(value.store.thumbnails.board).toMatchObject({ manual: true, url: "https://example.test/chosen.png" })
})

test("a missing generated cover is replaced by its persisted WebP when background encoding completes", async () => {
  const encoding = Promise.withResolvers<string | undefined>()
  const cover = {
    manual: false,
    revision: 1,
    generationID: "generation",
    mediaIndex: 0,
    media: { id: "image", url: "https://example.test/image.png", thumbnailStatus: "pending" },
  }
  using value = await storeFixture(
    async () => ({ board: cover }),
    () => encoding.promise,
  )
  await value.store.loadThumbnails(value.sessions)
  expect(value.store.thumbnails.board.fallback).toBe(true)
  encoding.resolve(".octo/ses/thumbnails/generated.webp")
  await Bun.sleep(10)
  expect(value.store.thumbnails.board).toMatchObject({
    url: ".octo/ses/thumbnails/generated.webp",
    originalUrl: "https://example.test/image.png",
    fallback: false,
  })
})

test("the newest board refresh wins when an earlier empty response arrives first", async () => {
  const first = Promise.withResolvers<Record<string, BoardThumbnail & { revision: number }>>()
  const second = Promise.withResolvers<Record<string, BoardThumbnail & { revision: number }>>()
  const requests = [first, second]
  using value = await storeFixture(() => requests.shift()!.promise)
  const loading = value.store.loadThumbnails(value.sessions)
  await Bun.sleep(10)
  const refreshing = value.store.refreshBoardThumbnail("board")
  await Bun.sleep(10)
  first.resolve({ board: { manual: false, revision: 0 } })
  await loading
  second.resolve({
    board: { manual: false, revision: 1, media: { id: "photo", url: "https://example.test/latest.png" } },
  })
  await refreshing
  expect(value.store.thumbnails.board.url).toBe("https://example.test/latest.png")
})

test("unchanged persisted original covers still enqueue missing thumbnails, with at most one active encoding", async () => {
  const encoding = Promise.withResolvers<string | undefined>()
  const cover = {
    manual: false,
    revision: 1,
    generationID: "generation",
    mediaIndex: 0,
    media: { id: "image", url: "https://example.test/original.png", thumbnailStatus: "pending" },
  }
  const calls: string[] = []
  using value = await storeFixture(
    async () => ({ board: cover }),
    async (input) => {
      calls.push(input.generationID!)
      return encoding.promise
    },
  )
  value.store.setBoardThumbnail("board", cover)
  await value.store.loadThumbnails(value.sessions)
  await value.store.refreshBoardThumbnail("board")
  expect(calls).toEqual(["generation"])
  encoding.resolve(undefined)
  await Bun.sleep(10)
  await value.store.refreshBoardThumbnail("board")
  expect(calls).toEqual(["generation", "generation"])
})

test("desktop cache hydration cannot overwrite the newest live board cover", async () => {
  const cached = Promise.withResolvers<string | null>()
  using value = await storeFixture(async () => ({}), undefined, {
    platform: "desktop",
    storage: () => ({ getItem: () => cached.promise, setItem: async () => {}, removeItem: async () => {} }),
  })
  value.store.setBoardThumbnail("board", {
    manual: false,
    media: { id: "old", url: "https://example.test/older-live.png" },
  })
  value.store.setBoardThumbnail("board", {
    manual: true,
    media: { id: "new", url: "https://example.test/latest-live.png" },
  })
  cached.resolve(JSON.stringify({ board: { url: "https://example.test/cached.png", updatedAt: 1, manual: true } }))
  await value.store.ready.promise
  await Bun.sleep(10)
  expect(value.store.thumbnails.board).toMatchObject({
    url: "https://example.test/latest-live.png",
    manual: true,
    board: true,
  })
})
