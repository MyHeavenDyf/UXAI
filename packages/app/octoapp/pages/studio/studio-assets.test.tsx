import { expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "studio-collection-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { StudioCollection } = await import("./studio-assets")
test.each(["conversation", "board"] as const)(
  "%s collection displays a back button and only boards offer creation",
  (mode) => {
    const actions: string[] = []
    const container = document.createElement("div")
    document.body.append(container)
    const dispose = render(
      () =>
        createComponent(StudioCollection, {
          mode,
          onBack: () => actions.push("back"),
          onNew: () => actions.push("new"),
          children: "content",
        }),
      container,
    )
    try {
      expect(container.querySelector("h2")?.textContent).toBe(mode === "board" ? "全部画布" : "全部对话")
      container.querySelector<HTMLButtonElement>('[aria-label="返回进入列表前的页面"]')!.click()
      expect(actions).toEqual(["back"])
      if (mode === "board") {
        container.querySelector<HTMLButtonElement>(".studio-collection-new")!.click()
        expect(actions).toEqual(["back", "new"])
        expect(container.querySelector(".studio-collection-new svg")).not.toBeNull()
      }
      if (mode === "conversation") expect(container.querySelector(".studio-collection-new")).toBeNull()
      expect(container.textContent).toContain("content")
    } finally {
      dispose()
      container.remove()
    }
  },
)

const { StudioSessionGallery } = await import("./studio-session-gallery")
const { createOpencodeClient } = await import("@opencode-ai/sdk/v2/client")
const languageContext = await import("@/context/language")
const { dict: zh } = await import("@/i18n/zh")
spyOn(languageContext, "useLanguage").mockReturnValue({
  t: (key: string, params?: Record<string, string | number>) => {
    const template = (zh as Record<string, string>)[key] ?? key
    return params === undefined
      ? template
      : template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params[name] ?? ""))
  },
  intl: () => "zh-Hans",
} as never)
test("conversation list uses real SDK pagination, retains rows on errors and filters board/archive rows", async () => {
  const session = (id: string, mode = "conversation", archived?: number) => ({
    id,
    title: id,
    studio_mode: mode,
    time: { created: 1, updated: 1, archived },
  })
  const responses = [
    Response.json([session("a"), session("wrong", "board"), session("archived", "conversation", 2)], {
      headers: { "x-next-cursor": "next" },
    }),
    Response.json({ name: "Error", data: { message: "列表暂时不可用" } }, { status: 503 }),
    Response.json([session("a"), session("b")]),
  ]
  const cursors: (string | null)[] = []
  const fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const request = new URL(input instanceof Request ? input.url : String(input))
      cursors.push(request.searchParams.get("cursor"))
      return responses.shift()!
    },
    { preconnect: globalThis.fetch.preconnect },
  )
  const client = createOpencodeClient({ baseUrl: "http://collection.test", fetch })
  const actions: string[] = []
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(StudioSessionGallery, {
        scope: "one",
        refreshKey: 0,
        thumbnails: {},
        loadThumbnails: () => {},
        mediaURL: (value) => value,
        onOpen: (id) => actions.push(id),
        load: async (cursor) => {
          const response = await client.experimental.session.list(
            { agent: "octo_studio", studio_mode: "conversation", cursor },
            { throwOnError: true },
          )
          return {
            sessions: response.data ?? [],
            nextCursor: response.response.headers.get("x-next-cursor") ?? undefined,
          }
        },
      }),
    container,
  )
  const click = (text: string) =>
    Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.trim() === text)!
      .click()
  try {
    await Bun.sleep(20)
    expect(container.querySelectorAll(".studio-session-gallery-row")).toHaveLength(1)
    click("加载更多对话")
    await Bun.sleep(20)
    expect(container.textContent).toContain("列表暂时不可用")
    expect(container.querySelectorAll(".studio-session-gallery-row")).toHaveLength(1)
    click("重试")
    await Bun.sleep(20)
    expect(cursors).toEqual([null, "next", "next"])
    expect(container.querySelectorAll(".studio-session-gallery-row")).toHaveLength(2)
    container.querySelector<HTMLButtonElement>(".studio-session-gallery-row")!.click()
    expect(actions).toEqual(["a"])
  } finally {
    dispose()
    container.remove()
  }
})
