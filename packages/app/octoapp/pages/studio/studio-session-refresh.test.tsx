import { expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createMemo, createRoot, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { insert, render } from "solid-js/web"
import { createGlobalEmitter } from "@solid-primitives/event-bus"
import { createOpencodeClient, type Event, type Message } from "@opencode-ai/sdk/v2/client"
import { createStudioSessionData } from "./studio-session-data"
import { createPromptRecommendation } from "./studio-prompt-recommendation"
import { createExpansionReview, type ExpansionReviews } from "./studio-prompt-expansion-review"
import { recommendationMessagesCurrent } from "./studio-prompt-state"
import { buildStudioTurns } from "./turns"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "studio-session-refresh-dom-test",
  setup(build) {
    build.onLoad({ filter: /studio-(session-load-state|prompt-expansion-review-view)\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Studio refresh view could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { StudioSessionLoadState } = await import("./studio-session-load-state")
const { StudioPromptExpansionReviewView } = await import("./studio-prompt-expansion-review-view")

function setup(empty = false) {
  return createRoot((dispose) => {
    const scope = crypto.randomUUID()
    const [server, setServer] = createStore({
      guideRevision: 1,
      resultRevision: 1,
      status: "completed" as "completed" | "armed",
    })
    const recommendation = () => ({
      sessionID: "session",
      guideMessageID: "msg_2",
      guidePartID: "guide",
      guideRevision: server.guideRevision,
      assistantMessageID: "msg_4",
      resultRevision: server.resultRevision,
      status: server.status,
    })
    const messages = ["msg_1", "msg_2", "msg_3", "msg_4"].map(
      (id, index): Message =>
        index % 2 === 0
          ? {
              id,
              sessionID: "session",
              role: "user",
              time: { created: index },
              agent: "octo_studio",
              model: { providerID: "test", modelID: "test" },
            }
          : {
              id,
              sessionID: "session",
              role: "assistant",
              parentID: `msg_${index}`,
              time: { created: index },
              agent: "octo_studio",
              mode: "octo_studio",
              providerID: "test",
              modelID: "test",
              path: { cwd: "/tmp", root: "/tmp" },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            },
    )
    let messageResponse: Promise<Response> | undefined
    let postResponse: Promise<Response> | undefined
    const data = createStudioSessionData({
      sessionID: () => "session",
      scope: () => scope,
      globalSDK: {
        event: createGlobalEmitter<{ [key: string]: Event }>(),
        client: createOpencodeClient({
          baseUrl: "http://studio.test",
          fetch: Object.assign(
            async (request: RequestInfo | URL) => {
              if (!new URL(request instanceof Request ? request.url : String(request)).pathname.endsWith("/message"))
                return Response.json({ id: "session", agent: "octo_studio" })
              if (messageResponse) return messageResponse
              return Response.json(
                empty
                  ? []
                  : messages.map((info) => ({
                      info,
                      parts: [
                        {
                          id: info.id === "msg_2" ? "guide" : `part_${info.id}`,
                          sessionID: "session",
                          messageID: info.id,
                          type: "text",
                          text: info.id === "msg_4" ? "扩写正文" : "需求",
                          ...(info.id === "msg_2"
                            ? {
                                metadata: {
                                  studioPromptRecommendation: {
                                    version: 1,
                                    kind: "guide",
                                    revision: server.guideRevision,
                                    status: server.status === "armed" ? "armed" : "consumed",
                                  },
                                },
                              }
                            : {}),
                          ...(info.id === "msg_4"
                            ? {
                                metadata: {
                                  studioPromptExpansion: {
                                    version: 1,
                                    kind: "result",
                                    guidePartID: "guide",
                                    revision: server.resultRevision,
                                    status: "completed",
                                  },
                                },
                              }
                            : {}),
                        },
                      ],
                    })),
              )
            },
            { preconnect: fetch.preconnect },
          ),
        }),
      } as unknown as Parameters<typeof createStudioSessionData>[0]["globalSDK"],
    })
    const api = createPromptRecommendation({
      sessionID: () => "session",
      scope: () => scope,
      revision: () => "",
      snapshotReady: data.snapshotReady,
      messagesCurrent: (state) => recommendationMessagesCurrent(state, data.dataStore.part),
      request: async (_path, body) =>
        body === undefined
          ? Response.json({ stateToken: "token", recommendation: empty ? null : recommendation() })
          : (postResponse ?? Response.json({ ...recommendation(), stateToken: "token" })),
      reload: (sessionID) => data.loadSessionMessages(sessionID, { reason: "recommendation" }),
      uploadImage: async () => ({ path: "/uploaded" }),
      navigate: () => {},
      notice: () => {},
    })
    const turns = createMemo(() =>
      buildStudioTurns({ messages: data.dataStore.message.session ?? [], parts: data.dataStore.part }),
    )
    const [saved, save] = createStore<{ entries: ExpansionReviews }>({ entries: {} })
    const review = createExpansionReview({
      key: () => scope,
      ready: () => {
        const state = api.state()?.state?.recommendation
        return (
          data.hasLoadedSnapshot() &&
          api.ready() &&
          !api.needsRecovery() &&
          !api.busy() &&
          (!state || recommendationMessagesCurrent(state, data.dataStore.part))
        )
      },
      turns,
      entries: () => saved.entries,
      save: (key, id, value) => save("entries", key, (entries) => ({ ...entries, [id]: value })),
    })
    return {
      dispose,
      data,
      api,
      turns,
      review,
      recommendation,
      setServer,
      holdMessages: (value: Promise<Response>) => {
        messageResponse = value
      },
      holdPost: (value: Promise<Response>) => {
        postResponse = value
      },
    }
  })
}

test.each([false, true])(
  "an empty loaded page retains its input, focus and mentions through refresh (failure=%s)",
  async (failure) => {
    const page = setup(true)
    const container = document.createElement("div")
    document.body.append(container)
    await page.data.loadSessionMessages("session", { reason: "sync" })
    const unmount = render(
      () =>
        createComponent(Show, {
          keyed: true,
          get when() {
            return page.data.hasLoadedSnapshot()
          },
          fallback: "首次加载",
          get children() {
            const home = document.createElement("div")
            insert(
              home,
              createComponent(StudioSessionLoadState, {
                state: page.data.loadState,
                hasContent: true,
                onRetry: () => void page.data.retrySessionMessages().catch(() => {}),
              }),
            )
            const input = document.createElement("div")
            input.contentEditable = "true"
            input.tabIndex = 0
            input.innerHTML = '绘制<span contenteditable="false" data-mention="参考图">@参考图</span>海报'
            home.append(input)
            return home
          },
        }),
      container,
    )
    const gate = Promise.withResolvers<Response>()
    try {
      const input = container.querySelector<HTMLElement>('[contenteditable="true"]')!
      const mention = container.querySelector("[data-mention]")
      input.focus()
      const range = document.createRange()
      range.setStart(input.lastChild!, 1)
      range.collapse(true)
      window.getSelection()!.removeAllRanges()
      window.getSelection()!.addRange(range)
      page.holdMessages(gate.promise)
      const refresh = page.api.recover()
      await Bun.sleep(0)
      expect(page.data.snapshotReady()).toBe(false)
      expect(page.data.hasLoadedSnapshot()).toBe(true)
      expect(container.querySelector('[contenteditable="true"]')).toBe(input)
      if (failure) gate.reject(new Error("offline"))
      if (!failure) gate.resolve(Response.json([]))
      await refresh
      expect(container.querySelector('[contenteditable="true"]')).toBe(input)
      expect(container.querySelector("[data-mention]")).toBe(mention)
      expect(document.activeElement).toBe(input)
      expect(window.getSelection()!.anchorNode).toBe(input.lastChild)
      expect(window.getSelection()!.anchorOffset).toBe(1)
      expect(container.querySelectorAll('[role="alert"]')).toHaveLength(failure ? 1 : 0)
      expect(page.data.hasLoadedSnapshot()).toBe(true)
      expect(page.data.snapshotReady()).toBe(!failure)
    } finally {
      gate.resolve(Response.json([]))
      unmount()
      container.remove()
      page.dispose()
    }
  },
)

function mountReview(page: ReturnType<typeof setup>) {
  const container = document.createElement("div")
  document.body.append(container)
  const unmount = render(
    () =>
      createComponent(StudioPromptExpansionReviewView, {
        get turn() {
          return page.turns().at(-1)!
        },
        get text() {
          return page.review.text(page.turns().at(-1)!)
        },
        get editable() {
          return page.review.editable(page.turns().at(-1)!)
        },
        get busy() {
          return page.api.busy()
        },
        canGenerate: true,
        onInput: (text) => page.review.update(page.turns().at(-1)!, text),
        onChoose: (choice) => {
          page.review.choose(page.turns().at(-1)!, choice)
        },
      }),
    container,
  )
  return {
    container,
    dispose: () => {
      unmount()
      container.remove()
    },
  }
}

test.each([false, true])(
  "failed message refresh preserves only a matching expansion version (newVersion=%s)",
  async (newVersion) => {
    const page = setup()
    await page.data.loadSessionMessages("session", { reason: "sync" })
    await Bun.sleep(0)
    const view = mountReview(page)
    const gate = Promise.withResolvers<Response>()
    try {
      const input = view.container.querySelector("textarea")!
      expect(input.readOnly).toBe(false)
      input.value = "编辑后的扩写稿"
      input.dispatchEvent(new Event("input", { bubbles: true }))
      if (newVersion) page.setServer({ guideRevision: 2, resultRevision: 2 })
      page.holdMessages(gate.promise)
      const refresh = page.api.recover()
      await Bun.sleep(0)
      expect(input.readOnly).toBe(newVersion)
      expect(view.container.querySelectorAll("button")).toHaveLength(newVersion ? 0 : 2)
      gate.reject(new Error("offline"))
      await refresh
      expect(page.data.snapshotReady()).toBe(false)
      expect(page.data.hasLoadedSnapshot()).toBe(true)
      expect(page.api.needsRecovery()).toBe(newVersion)
      expect(input.readOnly).toBe(newVersion)
      expect(input.value).toBe("编辑后的扩写稿")
      if (newVersion) return
      view.container.querySelector("button")!.click()
      expect(page.review.editable(page.turns().at(-1)!)).toBe(false)
      expect(input.value).toBe("编辑后的扩写稿")
    } finally {
      gate.resolve(Response.json([]))
      view.dispose()
      page.dispose()
    }
  },
)

test("an existing snapshot never enables expansion editing during a pending recommendation write", async () => {
  const page = setup()
  await page.data.loadSessionMessages("session", { reason: "sync" })
  await Bun.sleep(0)
  const view = mountReview(page)
  const gate = Promise.withResolvers<Response>()
  page.holdPost(gate.promise)
  const operation = page.api.initialize()
  try {
    await Bun.sleep(0)
    expect(page.data.hasLoadedSnapshot()).toBe(true)
    expect(page.api.busy()).toBe(true)
    expect(view.container.querySelector("textarea")!.readOnly).toBe(true)
    expect(view.container.querySelectorAll("button")).toHaveLength(0)
  } finally {
    page.setServer({ guideRevision: 2, status: "armed" })
    gate.resolve(Response.json({ ...page.recommendation(), stateToken: "token" }))
    await operation
    view.dispose()
    page.dispose()
  }
})
