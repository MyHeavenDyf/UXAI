import { STUDIO_OUTPAINT_PROMPT } from "@opencode-ai/core/studio-outpaint"
import { StudioTemplateDefinition, type StudioTemplateUsage } from "@opencode-ai/core/studio-style-template"
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import { createStore } from "solid-js/store"
import { BoardDocument, BoardImport, BoardSnapshot, BOARD_CUTOUT_PROMPT, BOARD_UPSCALE_PROMPT, emptyBoard, newBoardCard, type BoardSubmission } from "@opencode-ai/core/studio-board"
import { STUDIO_STYLE_MODEL_CONFIG, defaultStudioStyleModel } from "@opencode-ai/core/studio/model-availability"
import { studioReferenceNames } from "@opencode-ai/core/studio-mentions"
import { styleModelLabel } from "../data"
import { boardFailed } from "./studio-board-state"
import { clearStudioPermissionCache, ensureStudioPermission } from "../studio-permission-store"
import type { BoardGenerationRequest } from "./studio-board-api"
import type { StudioGenerationResult } from "../types"
import type { BoardOperation } from "./studio-board-operations"
import { resolveStudioMediaUrl } from "../studio-media"
import { composerText } from "../studio-recommendation-input"
import { createBoardSettings } from "./studio-board-settings"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "studio-board-submission-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.(svg|png)$/ }, (args) => ({
      contents: `export default ${JSON.stringify(args.path)}`,
      loader: "js",
    }))
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})
const { default: StudioBoard } = await import("./studio-board")
const { StudioBoardCardView } = await import("./studio-board-card")
const { StudioBoardResults } = await import("./studio-board-results")
const { boardResultsLayout } = await import("./studio-board-results-layout")
const { StudioResultCard } = await import("../studio-result-card")
const { PlatformProvider } = await import("@/context/platform")
const { FloatingNoticeHost, showFloatingNotice } = await import("@/components/floating-notice")

// Happy DOM has SVG points but does not implement their matrix transform.
const pointPrototype = Object.getPrototypeOf(
  document.createElementNS("http://www.w3.org/2000/svg", "svg").createSVGPoint(),
)
// Happy DOM exposes SVG className as a string; browsers expose SVGAnimatedString.
const svgClassName = Object.getOwnPropertyDescriptor(SVGElement.prototype, "className")
// Happy DOM has no hit testing; these canvas tests have no overlays at the drop point.
const elementsFromPoint = Object.getOwnPropertyDescriptor(document, "elementsFromPoint")
Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [] })
Object.defineProperty(SVGElement.prototype, "className", {
  configurable: true,
  get(this: SVGElement) {
    const element = this
    return { get baseVal() { return element.getAttribute("class") ?? "" }, set baseVal(value: string) { element.setAttribute("class", value) } }
  },
})
Object.defineProperty(pointPrototype, "matrixTransform", {
  configurable: true,
  value(this: DOMPoint, matrix: DOMMatrix) {
    return new DOMPoint(
      matrix.a * this.x + matrix.c * this.y + matrix.e,
      matrix.b * this.x + matrix.d * this.y + matrix.f,
    )
  },
})
afterAll(() => {
  if (elementsFromPoint) Object.defineProperty(document, "elementsFromPoint", elementsFromPoint)
  if (!elementsFromPoint) Reflect.deleteProperty(document, "elementsFromPoint")
  delete pointPrototype.matrixTransform
  if (svgClassName) Object.defineProperty(SVGElement.prototype, "className", svgClassName)
  if (!svgClassName) Reflect.deleteProperty(SVGElement.prototype, "className")
})

// Happy DOM does not decode image data; uploads decode dimensions through this default mock.
const defaultImageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "Image")!
const defaultNativeImage = globalThis.Image
beforeEach(() => {
  Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: class extends defaultNativeImage {
      get naturalWidth() { return 1200 }
      get naturalHeight() { return 800 }
      set src(_value: string) { queueMicrotask(() => this.dispatchEvent(new Event("load"))) }
    },
  })
})
afterEach(() => {
  Object.defineProperty(globalThis, "Image", defaultImageDescriptor)
})

async function setup(
  options: {
    templates?: Parameters<typeof StudioBoard>[0]["onListStyleTemplates"]
    templateDetails?: Record<string, Response>
    failure?: boolean
    reject?: number | "save" | "network"
    seedream?: boolean
    video?: boolean
    audioBadge?: Parameters<typeof StudioBoard>[0]["audioBadge"]
    backup?: boolean
    accepted?: boolean
    acceptedResult?: StudioGenerationResult
    acceptedResults?: StudioGenerationResult[]
    concurrent?: boolean
    reboot?: boolean
    running?: boolean
    rebootResponse?: Promise<Response>
    fresh?: boolean
    demo?: boolean
    initialCard?: Parameters<typeof StudioBoard>[0]["initialCard"]
    document?: BoardDocument
    results?: Record<string, StudioGenerationResult>
    media?: Record<string, Response>
    revision?: number
    userIdx?: string
    createResponse?: Promise<string | undefined>
    creationFailures?: number
    saveFailures?: number
    saveResponse?: Promise<void>
    loadFailures?: number
    acceptResponse?: Promise<void>
    readbackFailures?: number
    acceptedRunning?: boolean
    backupReboot?: boolean
    backupValue?: string
    backupReadFailures?: number
    uploadResponses?: Promise<Response>[]
    historyPages?: { items: { id: string; url: string; capability?: string; generationID?: string; kind?: "image" | "video"; sessionID?: string; mediaIndex?: number; createdAt?: number }[]; nextCursor?: string }[]
    historyFailures?: number
    failSecondPageOnce?: boolean
    importFailure?: "reject" | "lost" | "network" | "empty"
    unmountOnExit?: boolean
    header?: Pick<Parameters<typeof StudioBoard>[0], "title" | "loadSessions" | "onRenameSession" | "onSelectSession" | "onThumbnail" | "onBoardThumbnail" | "thumbnails">
  } = {},
) {
  const requests: BoardGenerationRequest[] = []
  const acceptedResults = new Map<string, StudioGenerationResult>()
  const saves: { revision: number; document: BoardDocument }[] = []
  const rebootRequests: string[] = []
  const creations: string[] = []
  const bindings: string[] = []
  const exits: string[] = []
  const uploads: string[] = []
  const imports: ReturnType<typeof BoardImport.parse>[] = []
  const loads: string[] = []
  const downloads: string[] = []
  const historyRequests: string[] = []
  let historyFailures = options.historyFailures ?? 0
  let creationFailures = options.creationFailures ?? 0
  let saveFailures = options.saveFailures ?? 0
  let loadFailures = options.loadFailures ?? 0
  let readbackFailures = options.readbackFailures ?? 0
  let backupReadFailures = options.backupReadFailures ?? 0
  const operationID = crypto.randomUUID()
  const stored = { document: options.document ?? emptyBoard(), revision: options.revision ?? 0 }
  const failed = {
    id: "old-failed",
    status: "failed",
    capability: "image.generate",
    provider: "internel",
    model: "seedream-5-pro",
    taskId: "provider-old",
    prompt: "原始提示词",
    error: "原任务失败原因",
    images: [],
    createdAt: 1,
  }
  if (options.failure) {
    const card = newBoardCard("failed-card", "image")
    card.draft.prompt = "新提示词"
    card.currentGenerationID = failed.id
    card.taskLinks.push({
      generationID: failed.id,
      submissionID: crypto.randomUUID(),
      visible: true,
      snapshot: { prompt: failed.prompt, settings: { ...card.draft.settings }, references: [] },
    })
    stored.document.cards.push(card)
  }
  const fetch = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const media = options.media?.[String(input)]
        if (media) {
          downloads.push(String(input))
          return media.clone()
        }
        const path = new URL(String(input), "http://board.test").pathname
        if (options.templateDetails?.[path]) return options.templateDetails[path].clone()
        const generation = acceptedResults.get(path.replace("/studio/generations/", "")) ?? options.results?.[path.replace("/studio/generations/", "")]
        if (generation && (!init?.method || init.method === "GET")) return Response.json(generation)
        if (path.endsWith("/permissions/check"))
          return Response.json({ code: 200, data: [options.video ?? true, options.seedream ?? true, false] })
        if (path === "/studio/history" && options.historyPages) {
          const url = new URL(String(input), "http://board.test")
          historyRequests.push(url.search)
          if (historyFailures > 0 || (options.failSecondPageOnce && historyRequests.length === 2)) {
            historyFailures--
            return Response.json({ error: "素材列表暂不可用" }, { status: 503 })
          }
          return Response.json(options.historyPages[url.searchParams.has("cursor") ? 1 : 0])
        }
        if (path.endsWith("/board")) {
          if (init?.method !== "PUT") loads.push(path)
          if (init?.method !== "PUT" && loadFailures > 0) {
            loadFailures--
            return Response.json({ error: "画板读取失败" }, { status: 503 })
          }
          if (init?.method !== "PUT" && requests.length && readbackFailures > 0) {
            readbackFailures--
            return Response.json({ error: "任务关联读取失败" }, { status: 503 })
          }
          if (init?.method === "PUT") {
            if (options.saveResponse) await options.saveResponse
            if (saveFailures > 0) {
              saveFailures--
              return Response.json({ error: "画板写入失败" }, { status: 503 })
            }
            if (options.reject === "save") return Response.json({ error: "保存冲突" }, { status: 409 })
            const body = JSON.parse(String(init.body)) as { revision: number; document: BoardDocument }
            saves.push(body)
            if (body.revision !== stored.revision) return Response.json({ error: "画板版本冲突" }, { status: 409 })
            stored.document = BoardDocument.parse(body.document)
            stored.revision++
          }
          return Response.json({
            sessionID: "test-board",
            ...stored,
            pendingReboots:
              options.reboot &&
              rebootRequests.length === 0 &&
              stored.document.cards.some((card) => card.id === "failed-card")
                ? [{ cardID: "failed-card", generationID: failed.id, operationID }]
                : [],
          })
        }
        if (path === "/studio/generations") {
          requests.push(JSON.parse(String(init?.body)) as (typeof requests)[number])
          if (options.reject === "network") throw new TypeError("网络中断")
          if (options.accepted) {
            const submission = requests.at(-1)!.board
            const result = options.acceptedResults?.[requests.findIndex((request) => request.board.submissionID === submission.submissionID)]
            const previous = stored.document.cards.some((card) =>
              card.taskLinks.some((link) => link.submissionID === submission.submissionID),
            )
            if (previous)
              return Response.json({
                ...failed,
                id: "accepted-new",
                status: options.acceptedRunning ? "running" : "failed",
                ...options.acceptedResult,
                ...result,
              })
            if (submission.revision !== stored.revision)
              return Response.json({ error: "提交版本冲突" }, { status: 409 })
            const card = stored.document.cards.find((card) => card.id === submission.cardID)!
            card.currentGenerationID = result?.id ?? "accepted-new"
            card.taskLinks = card.taskLinks.map((link) =>
              link.generationID === submission.replacedGenerationID ? { ...link, visible: false } : link,
            )
            card.taskLinks.push({
              generationID: result?.id ?? "accepted-new",
              submissionID: submission.submissionID,
              visible: true,
              snapshot: submission.snapshot,
            })
            stored.revision++
            if (result) acceptedResults.set(result.id, result)
            if (options.concurrent) {
              card.draft.prompt = "其他窗口的提示词"
              card.position = { x: 400, y: 500 }
              stored.revision++
            }
            if (options.acceptResponse) await options.acceptResponse
            return Response.json({
              ...failed,
              id: "accepted-new",
              status: options.acceptedRunning ? "running" : "failed",
              ...options.acceptedResult,
              ...result,
            })
          }
          return Response.json(
            { error: "测试拒绝" },
            { status: typeof options.reject === "number" ? options.reject : 400 },
          )
        }
        if (path === "/studio/generations/old-failed")
          return Response.json(options.running ? { ...failed, status: "running", progress: 20 } : failed)
        if (path === "/studio/generations/accepted-new")
          return Response.json({
            ...failed,
            id: "accepted-new",
            status: options.acceptedRunning ? "running" : "failed",
            ...options.acceptedResult,
          })
        if (path === "/studio/generations/source-success")
          return Response.json({
            ...failed,
            id: "source-success",
            status: "succeeded",
            images: [{ id: "source-image", url: "https://example.test/source.png" }],
          })
        if (path === "/studio/generations/old-failed/reboot") {
          rebootRequests.push(new URL(String(input)).searchParams.get("operationID") ?? "")
          if (options.rebootResponse) return options.rebootResponse
          return Response.json(failed)
        }
        if (path === "/artifact/upload") {
          uploads.push(String(init?.body))
          return (
            options.uploadResponses?.[uploads.length - 1] ??
            Response.json({ path: String(init?.body).includes("inpaint-composite")
              ? "/test/.octo/test-board/uploads/composite.png" : "/test/.octo/test-board/uploads/frame.png" })
          )
        }
        // 资产库置入用到的图片下载：参考图与修图产物都返回一张 PNG。
        if (/^\/(reference-|cut\.png)/.test(path)) return new Response(new Blob(["image"], { type: "image/png" }))
        // Atomic import, including idempotent response-loss reconciliation.
        if (path === "/studio/sessions/test-board/board/imports" && init?.method === "POST") {
          const body = BoardImport.parse(JSON.parse(String(init.body)))
          imports.push(body)
          if (options.importFailure === "reject") return Response.json({ error: "引用媒体不可用" }, { status: 400 })
          if (options.importFailure === "network") throw new TypeError("网络中断")
          if (stored.document.cards.some((card) => card.taskLinks.some((link) => link.submissionID === body.submissionID)))
            return Response.json({ sessionID: "test-board", ...stored, generationID: "imported-copy" })
          if (body.revision !== stored.revision) return Response.json({ error: "画板已被其他窗口更新" }, { status: 409 })
          const card = newBoardCard(body.cardID, "image", body.position)
          card.draft = { prompt: "雨夜城市街景", settings: { ...card.draft.settings, styleModel: "seedream-5-pro" }, assets: body.assets }
          card.cover = { generationID: "imported-copy", mediaID: "img-one" }
          card.preview = card.cover
          card.currentGenerationID = "imported-copy"
          card.taskLinks.push({
            generationID: "imported-copy",
            submissionID: body.submissionID,
            visible: true,
            snapshot: { prompt: "雨夜城市街景", settings: { ...card.draft.settings, styleModel: "seedream-5-pro" }, references: [] },
          })
          stored.document.cards.push(card)
          stored.revision++
          if (options.importFailure === "lost") throw new TypeError("响应丢失")
          if (options.importFailure === "empty") return new Response(null, { status: 400, headers: { "Content-Type": "application/json" } })
          return Response.json({ sessionID: "test-board", revision: stored.revision, document: stored.document, generationID: "imported-copy" })
        }
        if (path === "/studio/generations/imported-copy")
          return Response.json({
            ...options.results?.["gen-one"],
            id: "imported-copy",
            images: [{ id: "img-one", url: "https://example.test/one.png", remoteUrl: "https://example.test/one.png" }],
          })
        return Response.json({})
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  )
  localStorage.clear()
  if (options.backup) {
    const document = structuredClone(stored.document)
    document.cards[0].draft.prompt = "未保存的本地草稿"
    localStorage.setItem(
      `studio.board.backup:http://board.test:/test:${options.fresh ? "new" : "test-board"}`,
      JSON.stringify({
        creationID: crypto.randomUUID(),
        revision: 0,
        document,
        suppressed: [],
        reboots: options.backupReboot ? [{ cardID: "failed-card", operationID }] : [],
        pending: [],
      }),
    )
  }
  if (options.backupValue)
    localStorage.setItem(
      `studio.board.backup:http://board.test:/test:${options.fresh ? "new" : "test-board"}`,
      options.backupValue,
    )
  clearStudioPermissionCache()
  await ensureStudioPermission({ url: "http://board.test" }, "current-user")
  const getItem = localStorage.getItem
  if (options.backupReadFailures)
    Object.defineProperty(localStorage, "getItem", {
      configurable: true,
      writable: true,
      value: (key: string) => {
        if (
          key === `studio.board.backup:http://board.test:/test:${options.fresh ? "new" : "test-board"}` &&
          backupReadFailures > 0
        ) {
          backupReadFailures--
          throw new DOMException("Storage temporarily unavailable", "SecurityError")
        }
        return getItem.call(localStorage, key)
      },
    })
  const container = document.createElement("div")
  document.body.append(container)
  showFloatingNotice({ type: "info", message: "", duration: 0 })()
  const noticeContainer = document.createElement("div")
  document.body.append(noticeContainer)
  const unmountNotice = render(() => createComponent(FloatingNoticeHost, {}), noticeContainer)
  const noop = () => {}
  const unmount = render(
    () =>
      createComponent(PlatformProvider, {
        value: {
          platform: "web",
          openLink: noop,
          restart: async () => {},
          back: noop,
          forward: noop,
          notify: async () => {},
        },
        get children() {
          return createComponent(StudioBoard, {
            ...options.header,
            audioBadge: options.audioBadge,
            onListStyleTemplates: options.templates,
            directory: "/test",
            http: { url: "http://board.test" },
            sessionID: options.fresh ? undefined : "test-board",
            demo: options.demo,
            initialCard: options.initialCard,
            get userIdx() {
              return options.userIdx ?? "current-user"
            },
            createSession: async (id) => {
              creations.push(id)
              if (creationFailures > 0) {
                creationFailures--
                throw new Error("创建画布会话失败")
              }
              return options.createResponse ?? "test-board"
            },
            onSessionCreated: (id) => bindings.push(id),
            onExit: () => {
              exits.push(localStorage.getItem("studio.board.backup:http://board.test:/test:test-board") ?? "")
              if (options.unmountOnExit) unmount()
            },
            onRetryPermission: noop,
          })
        },
      }),
    container,
  )
  await Bun.sleep(30)
  return {
    container,
    requests,
    stored,
    saves,
    rebootRequests,
    operationID,
    creations,
    bindings,
    exits,
    uploads,
    imports,
    loads,
    downloads,
    historyRequests,
    dispose: () => {
      unmount()
      showFloatingNotice({ type: "info", message: "", duration: 0 })()
      unmountNotice()
      noticeContainer.remove()
      container.remove()
      if (options.backupReadFailures)
        Object.defineProperty(localStorage, "getItem", { configurable: true, writable: true, value: getItem })
      fetch.mockRestore()
      clearStudioPermissionCache()
      localStorage.clear()
    },
  }
}

function button(container: HTMLElement, label: string) {
  const value = Array.from(container.querySelectorAll("button")).find(
    (node) =>
      node.getAttribute("aria-label") === label ||
      node.getAttribute("title") === label ||
      node.textContent?.trim() === label,
  )
  if (!value) throw new Error(`Missing button: ${label}. ${container.textContent}`)
  return value
}

test.each(["image", "video"] as const)("homepage %s generation imports a draft and references and submits exactly once", async (kind) => {
  const card = newBoardCard("homepage-card", kind)
  card.draft.prompt = "使用 @参考图1 创作"
  card.draft.settings = { ...card.draft.settings, aspectRatio: "3:2", count: 4,
    ...(kind === "video" ? { videoInputMode: "first-last-frame", videoMode: "first_last_frame", generateAudio: true } : {}) }
  card.draft.assets = [{ id: "reference", name: "reference.png", url: "data:image/png;base64,YWJj", role: kind === "video" ? "firstFrame" : "reference" }]
  const value = await setup({ fresh: true, initialCard: card })
  try {
    await Bun.sleep(50)
    expect(value.creations).toHaveLength(1)
    expect(value.bindings).toEqual(["test-board"])
    expect(value.uploads).toHaveLength(1)
    expect(value.requests).toHaveLength(1)
    expect(value.requests[0].capability).toBe(`${kind}.generate`)
    expect(value.requests[0].board.snapshot.prompt).toBe(kind === "image" ? "使用 @reference\u200B 创作" : card.draft.prompt)
    expect(value.requests[0].board.snapshot.settings).toEqual(card.draft.settings)
    expect(value.requests[0].board.snapshot.references).toMatchObject([{ image: "/test/.octo/test-board/uploads/frame.png", role: card.draft.assets[0].role }])
    expect(value.stored.document.cards).toHaveLength(1)
    expect(value.stored.document.cards[0].uploadedImage).toBeUndefined()
    expect(value.stored.document.cards[0].draft.assets[0].url).toBe("/test/.octo/test-board/uploads/frame.png")
    await Bun.sleep(100)
    expect(value.requests).toHaveLength(1)
  } finally { value.dispose() }
})

test.each([
  { kind: "image", seedream: true },
  { kind: "image", seedream: false },
  { kind: "video", seedream: true },
] as const)("card Enter submits a generation with %j", async (options) => {
  const card = newBoardCard("keyboard-card", options.kind)
  card.draft.settings.styleModel = options.seedream ? "seedream-5-pro" : "qwen"
  const value = await setup({ seedream: options.seedream, document: { ...emptyBoard(), cards: [card] } })
  try {
    const node = value.container.querySelector('[data-cell-id="keyboard-card"]')!
    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    const input = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    setPrompt(input, "键盘发送生成任务")
    input.dispatchEvent(new Event("input", { bubbles: true }))
    ;[{ shiftKey: true }, { isComposing: true }, { keyCode: 229 }].forEach((options) => {
      const event = new KeyboardEvent("keydown", { ...options, key: "Enter", bubbles: true, cancelable: true })
      input.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
      expect(value.requests).toHaveLength(0)
    })
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
    input.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    const deadline = Date.now() + 2000
    while (!value.requests.length && Date.now() < deadline) await Bun.sleep(10)
    expect(value.requests).toHaveLength(1)
    expect(value.requests[0]).toMatchObject({ capability: `${options.kind}.generate`, prompt: "键盘发送生成任务" })
  } finally { value.dispose() }
})

test("homepage same-name references submit their assigned names and images independently of new IDs", async () => {
  const card = newBoardCard("homepage-names", "image")
  const names = studioReferenceNames([{ id: "a", name: "same.png" }, { id: "b", name: "same.png" }])
  card.draft.prompt = "@same_2\u200B使用@same_1\u200B"
  card.draft.assets = names.map((item, index) => ({ id: index ? "y" : "z", name: item.name,
    url: "data:image/png;base64,YWJj", role: "reference" }))
  const value = await setup({ fresh: true, initialCard: card, uploadResponses: [
    Promise.resolve(Response.json({ path: "/test/.octo/test-board/uploads/a.png" })),
    Promise.resolve(Response.json({ path: "/test/.octo/test-board/uploads/b.png" })),
  ] })
  try {
    await Bun.sleep(50)
    expect(value.requests).toHaveLength(1)
    expect(value.requests[0].board.snapshot.prompt).toBe(card.draft.prompt)
    expect(value.requests[0].board.snapshot.references).toMatchObject([
      { sourceID: "upload:z", title: "same_1.png", image: "/test/.octo/test-board/uploads/a.png" },
      { sourceID: "upload:y", title: "same_2.png", image: "/test/.octo/test-board/uploads/b.png" },
    ])
    expect(value.stored.document.cards[0].draft.mentions?.map((mention) => mention.mediaID)).toEqual(["y", "z"])
  } finally { value.dispose() }
})

test("homepage reference upload failure can retry without duplicating the session or generation", async () => {
  const card = newBoardCard("homepage-retry", "image")
  card.draft.prompt = "参考图创作"
  card.draft.assets = [{ id: "reference", name: "reference.png", url: "data:image/png;base64,YWJj", role: "reference" }]
  const value = await setup({ fresh: true, initialCard: card, uploadResponses: [Promise.resolve(Response.json({ error: "参考图上传失败" }, { status: 503 }))] })
  try {
    expect(value.container.textContent).toContain("参考图上传失败")
    expect(value.requests).toHaveLength(0)
    button(value.container, "重试").click()
    await Bun.sleep(70)
    expect(value.creations).toHaveLength(1)
    expect(value.uploads).toHaveLength(2)
    expect(value.requests).toHaveLength(1)
    expect(value.stored.document.cards).toHaveLength(1)
  } finally { value.dispose() }
})

test.each([1, 10])("uploading %s images creates persistent independent cards without generation or an input area", async (count) => {
  const originalImage = Object.getOwnPropertyDescriptor(globalThis, "Image")!
  const NativeImage = globalThis.Image
  // Happy DOM does not decode image data; exercise file reading, upload and card registration with decoded dimensions.
  Object.defineProperty(globalThis, "Image", { configurable: true, value: class extends NativeImage {
    get naturalWidth() { return 1200 }
    get naturalHeight() { return 800 }
    set src(_value: string) { queueMicrotask(() => this.dispatchEvent(new Event("load"))) }
  } })
  let value = await setup({ fresh: true })
  try {
    const input = value.container.querySelector<HTMLInputElement>('input[aria-label="上传画布图片"]')!
    const click = spyOn(input, "click")
    button(value.container, "上传素材").click()
    expect(click).toHaveBeenCalledTimes(1)
    click.mockRestore()
    expect(input.accept).toBe("image/png,image/jpeg,image/webp")
    expect(input.multiple).toBe(true)
    const transfer = new DataTransfer()
    Array.from({ length: count }, (_, index) => transfer.items.add(new File(["png-data"], `photo-${index}.png`, { type: "image/png" })))
    input.files = transfer.files
    input.dispatchEvent(new Event("change", { bubbles: true }))
    expect(input.value).toBe("")
    expect(button(value.container, "上传素材").disabled).toBe(true)
    await Bun.sleep(150)
    expect(value.uploads).toHaveLength(count)
    expect(value.creations).toHaveLength(1)
    expect(value.stored.document.cards).toHaveLength(count)
    expect(value.requests).toHaveLength(0)
    expect(new Set(value.stored.document.cards.map((card) => `${card.position.x}:${card.position.y}`)).size).toBe(count)
    value.stored.document.cards.forEach((card, index) => {
      expect(card.title).toBe(`photo-${index}.png`)
      expect(card.uploadedImage).toMatchObject({ name: card.title, width: 1200, height: 800, mime: "image/png" })
      expect(card.uploadedImage!.url.startsWith("data:")).toBe(false)
      expect(card.taskLinks).toEqual([])
      expect(card.currentGenerationID).toBeUndefined()
    })
    expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(count)
    value.container.querySelectorAll<HTMLElement>(".studio-board-card").forEach((card) => {
      expect(card.style.width).toBe("450px")
      expect(card.style.height).toBe("300px")
    })
    value.stored.document.cards.forEach((card, index) => {
      value.stored.document.cards.slice(index + 1).forEach((other) => {
        expect(
          card.position.x + 450 <= other.position.x ||
          other.position.x + 450 <= card.position.x ||
          card.position.y + 300 <= other.position.y ||
          other.position.y + 300 <= card.position.y,
        ).toBe(true)
      })
    })
    expect(!!value.container.querySelector(".studio-board-composer")).toBe(false)
    expect(button(value.container, "再次生成").disabled).toBe(true)
    expect(button(value.container, "下载").disabled).toBe(false)
    expect(value.container.querySelector(".studio-board-card footer button")).toBeNull()
    const uploadedID = value.stored.document.cards[0].id
    const restored = structuredClone(value.stored)
    value.dispose()
    value = await setup(restored)
    const node = value.container.querySelector(`[data-cell-id="${uploadedID}"]`)!
    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    expect(!!value.container.querySelector(".studio-board-composer")).toBe(false)
    expect(button(value.container, "再次生成").disabled).toBe(true)
    button(value.container, "新建图片卡片").click()
    expect(value.container.querySelector(".studio-board-composer")).not.toBeNull()
  } finally {
    Object.defineProperty(globalThis, "Image", originalImage)
    value.dispose()
  }
})

test("board upload rejects more than ten images and non-image files before uploading", async () => {
  const value = await setup({ fresh: true })
  try {
    const input = value.container.querySelector<HTMLInputElement>('input[aria-label="上传画布图片"]')!
    const transfer = new DataTransfer()
    Array.from({ length: 11 }, (_, index) => transfer.items.add(new File(["image"], `${index}.png`, { type: "image/png" })))
    input.files = transfer.files
    input.dispatchEvent(new Event("change", { bubbles: true }))
    expect(value.container.textContent).toContain("一次最多上传 10 张图片")
    transfer.items.clear()
    transfer.items.add(new File(["video"], "video.mp4", { type: "video/mp4" }))
    input.files = transfer.files
    input.dispatchEvent(new Event("change", { bubbles: true }))
    expect(value.container.textContent).toContain("PNG、JPG 或 WebP")
    expect(value.creations).toHaveLength(0)
    expect(value.uploads).toHaveLength(0)
    expect(value.stored.document.cards).toHaveLength(0)
  } finally { value.dispose() }
})

test("board upload retains successful files when another image cannot decode and exit waits for registration", async () => {
  const originalImage = Object.getOwnPropertyDescriptor(globalThis, "Image")!
  const NativeImage = globalThis.Image
  Object.defineProperty(globalThis, "Image", { configurable: true, value: class extends NativeImage {
    get naturalWidth() { return 1200 }
    get naturalHeight() { return 800 }
    set src(value: string) { queueMicrotask(() => this.dispatchEvent(new Event(value.endsWith(btoa("broken")) ? "error" : "load"))) }
  } })
  const response = Promise.withResolvers<Response>()
  const value = await setup({ fresh: true, uploadResponses: [response.promise], unmountOnExit: true })
  try {
    const input = value.container.querySelector<HTMLInputElement>('input[aria-label="上传画布图片"]')!
    const transfer = new DataTransfer()
    transfer.items.add(new File(["image"], "good.png", { type: "image/png" }))
    transfer.items.add(new File(["broken"], "broken.png", { type: "image/png" }))
    input.files = transfer.files
    input.dispatchEvent(new Event("change", { bubbles: true }))
    await Bun.sleep(60)
    expect(value.uploads).toHaveLength(1)
    button(value.container, "退出画布").click()
    await Bun.sleep(20)
    expect(value.exits).toHaveLength(0)
    response.resolve(Response.json({ path: "/test/.octo/test-board/uploads/good.png" }))
    await Bun.sleep(100)
    expect(value.exits).toHaveLength(1)
    expect(value.stored.document.cards).toHaveLength(1)
    expect(value.stored.document.cards[0].title).toBe("good.png")
    expect(value.requests).toHaveLength(0)
  } finally {
    response.resolve(Response.json({ path: "/test/.octo/test-board/uploads/good.png" }))
    Object.defineProperty(globalThis, "Image", originalImage)
    value.dispose()
  }
})

test.each(["image", "video"] as const)("%s card uses real task status without changing selection", (kind) => {
  const [state, setState] = createStore({
    card: { ...newBoardCard(`status-${kind}`, kind), currentGenerationID: "studio_gen_status" as string | undefined },
    result: {
      id: "studio_gen_status",
      status: "queued",
      capability: kind === "image" ? "image.generate" : "video.generate",
      provider: "internel",
      taskId: "provider-task",
      model: "seedream-5-pro",
      prompt: "状态测试",
      aspectRatio: "1:1",
      images: [],
      order: 5,
      progress: 0,
      createdAt: 1,
    } as StudioGenerationResult,
    operation: undefined as BoardOperation | undefined,
  })
  const actions: string[] = []
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(StudioBoardCardView, {
        get card() {
          return state.card
        },
        get results() {
          return {
            [state.result.id]: state.result,
            "status-history": {
              ...state.result,
              id: "status-history",
              status: "succeeded" as const,
              images: [{ id: "first", kind, url: "https://example.test/first" }],
            },
          }
        },
        get operation() {
          return state.operation
        },
        get locked() {
          return (
            !!state.operation ||
            (["creating", "queued", "running", "abnormal"].includes(state.result.status) &&
              !!state.card.currentGenerationID)
          )
        },
        get editingBlocked() {
          return this.locked
        },
        selected: false,
        get showFailure() {
          return !state.operation && boardFailed(state.result)
        },
        rebootBlocked: false,
        mediaURL: (url) => url,
        onOperate: (action) => actions.push(action),
        onRefresh: () => actions.push("refresh"),
        onRemove: () => actions.push("remove"),
        onResults: () => actions.push("results"),
        onPlay: () => {},
      }),
    container,
  )
  const conversation = document.createElement("div")
  const disposeConversation = render(
    () =>
      createComponent(StudioResultCard, {
        get turn() {
          return {
            id: "status-turn",
            userText: "",
            assistantText: "",
            result: state.result,
            createdAt: 1,
            isLatest: true,
          }
        },
        busy: false,
        actionBusy: false,
        cancelling: false,
        rebooting: false,
        refreshing: false,
        onCancelGeneration: () => {},
        onEditGeneration: () => {},
        onRebootGeneration: () => {},
        onRefreshGeneration: () => {},
        onSelectImage: () => {},
      }),
    conversation,
  )
  try {
    const toolbar = () => container.querySelector(".studio-board-card-task-actions")!
    const title = () => container.querySelector(".studio-board-card-task-title")?.textContent
    expect(toolbar().textContent).toContain("当前排队 5 人")
    expect(container.textContent).not.toContain("预计")
    expect(title()).toBe("正在创作中")
    setState("result", "order", 0)
    expect(toolbar().textContent).toContain("当前排队 0 人")
    expect(conversation.querySelector(".studio-result-queue-count")?.textContent).toBe("当前排队 0 人")
    setState("result", "order", undefined)
    expect(toolbar().textContent).toContain("排队中")
    expect(toolbar().textContent).not.toContain("人")
    expect(conversation.querySelector(".studio-result-queue-count")?.textContent).toBe("排队中")
    setState("result", { status: "running", progress: 49.6 })
    expect(toolbar().textContent).toContain("50%")
    expect(conversation.querySelector(".studio-result-progress-percent")?.textContent).toBe("50%")
    setState("result", "progress", 150)
    expect(toolbar().textContent).toContain("100%")
    setState("result", "progress", undefined)
    expect(toolbar().textContent).not.toContain("%")
    button(container, "取消生成").click()
    expect(actions).toEqual(["cancel"])
    setState("operation", "cancelling")
    expect(button(container, "取消生成").disabled).toBe(true)
    expect(title()).toBe("取消中…")
    expect(container.textContent).not.toContain("生成失败")
    setState("operation", "unknown")
    expect(title()).toBe("请求结果待核对")
    expect(container.textContent).not.toContain("生成失败")
    button(container, "刷新状态").click()
    expect(actions).toEqual(["cancel", "refresh"])
    setState("operation", undefined)
    setState("result", { status: "abnormal", error: "轮询原始错误不应作为失败展示" })
    expect(container.textContent).not.toContain("轮询原始错误不应作为失败展示")
    expect(title()).toBe("请求结果待核对")
    setState("result", { taskId: undefined, error: "上游受理结果未知，请勿重复提交" })
    expect(container.querySelector(".studio-board-card-task-reason")?.textContent).toBe("上游受理结果未知，请勿重复提交")
    expect(conversation.querySelector(".studio-result-error")?.textContent?.trim()).toBe("上游受理结果未知，请勿重复提交")
    expect(container.textContent).not.toContain("重新生成")
    expect(container.querySelector("footer")?.classList.contains("empty")).toBe(true)
    setState("card", "taskLinks", [{
      generationID: "status-history", submissionID: "status-history-submission", visible: true,
      snapshot: { prompt: "历史成功结果", settings: state.card.draft.settings, references: [] },
    }])
    setState("result", { status: "failed", taskId: "provider-task", error: "供应商返回的实际失败原因" })
    expect(title()).toBe("生成失败")
    expect(container.querySelector(".studio-board-card-task-reason")?.textContent).toBe("供应商返回的实际失败原因")
    expect(conversation.querySelector(".studio-result-error")?.textContent?.trim()).toBe("供应商返回的实际失败原因")
    button(container, "重新生成").click()
    expect(actions).toEqual(["cancel", "refresh", "reboot"])
    expect(container.querySelector("footer")?.classList.contains("empty")).toBe(false)
    button(container, "查看结果 1").click()
    expect(actions).toEqual(["cancel", "refresh", "reboot", "results"])
    setState("result", "rawStatus", "4")
    expect(container.querySelector(".studio-board-card-task-reason")?.textContent).toBe("用户取消生成")
    expect(conversation.querySelector(".studio-result-error")?.textContent?.trim()).toBe("用户取消生成")
    button(container, "重新生成").click()
    expect(container.querySelector("footer")?.classList.contains("empty")).toBe(false)
    button(container, "查看结果 1").click()
    expect(actions).toEqual(["cancel", "refresh", "reboot", "results", "reboot", "results"])
    setState("result", { status: "create_failed", taskId: undefined })
    expect(container.querySelector(".studio-board-card-task-actions")).toBeNull()
    expect(container.querySelector(".studio-board-card-task-reason")?.textContent).toBe("用户取消生成")
    expect(container.querySelector(".studio-board-card")?.classList.contains("selected")).toBe(false)
    expect(container.querySelector("footer")?.classList.contains("empty")).toBe(false)
    setState("result", "status", "succeeded")
    expect(container.querySelector("footer")?.classList.contains("empty")).toBe(true)
    setState("card", "currentGenerationID", undefined)
    expect(container.querySelector(".studio-board-card-task")).toBeNull()
    expect(container.querySelector(".studio-board-card-placeholder")).not.toBeNull()
    expect(container.querySelector(".studio-board-card-placeholder img")?.getAttribute("src")).toBe(
      `/studio/board-empty-${kind}.svg`,
    )
  } finally {
    disposeConversation()
    dispose()
    container.remove()
  }
})

test.each(["image", "video"] as const)(
  "%s card resizes the graph to decoded media and follows cover changes",
  async (kind) => {
    const card = newBoardCard("actual-ratio", kind, { x: 100, y: 100 })
    card.currentGenerationID = "real-size"
    card.cover = { generationID: "real-size", mediaID: "wide" }
    card.taskLinks = [
      {
        generationID: "real-size",
        submissionID: crypto.randomUUID(),
        visible: true,
        snapshot: { prompt: "真实尺寸", settings: card.draft.settings, references: [] },
      },
    ]
    const value = await setup({
      document: { ...emptyBoard(), cards: [card] },
      results: {
        "real-size": {
          id: "real-size",
          status: "succeeded",
          capability: kind === "image" ? "image.generate" : "video.generate",
          provider: "internel",
          model: "seedream-5-pro",
          prompt: "真实尺寸",
          aspectRatio: "1:1",
          width: 1024,
          height: 1024,
          createdAt: 1,
          images: ["wide", "tall"].map((id) => ({
            id,
            kind,
            url: `https://example.test/${id}.${kind === "video" ? "mp4" : "png"}`,
            thumbnailUrl: "https://example.test/square-thumbnail.png",
          })),
        },
      },
    })
    try {
      const node = value.container.querySelector('[data-cell-id="actual-ratio"]')!
      node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
      const decode = (width: number, height: number) => {
        const media = node.querySelector(kind === "image" ? "img" : "video")!
        Object.defineProperties(
          media,
          kind === "image"
            ? {
                naturalWidth: { configurable: true, value: width },
                naturalHeight: { configurable: true, value: height },
              }
            : {
                videoWidth: { configurable: true, value: width },
                videoHeight: { configurable: true, value: height },
              },
        )
        media.dispatchEvent(new Event(kind === "image" ? "load" : "loadedmetadata"))
      }
      expect(node.querySelector(kind === "image" ? "img" : "video")?.getAttribute("src")).toContain("/wide.")
      decode(1200, 800)
      await Bun.sleep(30)
      expect(node.querySelector("foreignObject")?.getAttribute("width")).toBe("450")
      expect(node.querySelector("foreignObject")?.getAttribute("height")).toBe("300")
      expect(node.querySelector(".x6-port-input")?.getAttribute("transform")).toBe("matrix(1,0,0,1,-21,150)")
      const cover = async (index: number) => {
        node.querySelector<HTMLButtonElement>("footer button")!.click()
        const figure = value.container.querySelectorAll<HTMLElement>(".studio-board-results figure")[index]
        if (kind === "video") {
          figure.querySelector("video")!.click()
          await Bun.sleep(180)
          expect(value.container.querySelector(".studio-board-results")).toBeNull()
          return
        }
        button(figure, "选择当前图片").click()
        await Bun.sleep(180)
        expect(value.container.querySelector(".studio-board-results")).toBeNull()
      }
      await cover(1)
      expect(node.querySelector(kind === "image" ? "img" : "video")?.getAttribute("src")).toContain("/tall.")
      decode(800, 1200)
      await Bun.sleep(30)
      expect(node.querySelector("foreignObject")?.getAttribute("width")).toBe("300")
      expect(node.querySelector("foreignObject")?.getAttribute("height")).toBe("450")
      expect(Number.parseFloat(value.container.querySelector<HTMLDivElement>(".studio-board-composer")!.style.top)).toBeGreaterThanOrEqual(76)
      await cover(0)
      await Bun.sleep(30)
      expect(node.querySelector("foreignObject")?.getAttribute("width")).toBe("450")
      expect(node.querySelector("foreignObject")?.getAttribute("height")).toBe("300")
      expect(value.stored.document.cards[0].draft.settings.aspectRatio).toBe("1:1")
    } finally {
      value.dispose()
    }
  },
)

test("history layout fits recent landscape pairs and scales them down in narrow viewports", () => {
  const media = [0, 1].map(() => ({ generationID: "latest", width: 1600, height: 900 }))
  const normal = boardResultsLayout(media)
  expect(normal.width).toBeCloseTo(1106.6666667)
  expect(normal.rows[0].sizes[0].height).toBe(300)
  for (const gap of [8, 18]) {
    const narrow = boardResultsLayout(media, 400, gap)
    expect(narrow.rows[0].sizes.reduce((sum, item) => sum + item.width, gap)).toBeCloseTo(400)
    expect(narrow.rows[0].sizes[0].width / narrow.rows[0].sizes[0].height).toBeCloseTo(16 / 9)
    expect(narrow.rows[0].sizes[0].height).toBeLessThan(300)
  }
})

test.each([[1000, 1000], [1600, 900], [900, 1600]])("history layout keeps matching ratios at the recent size (%s x %s)", (width, height) => {
  const media = ["latest", "latest", "older", "older", "oldest"].map((generationID, index) => ({
    generationID, width: width * (index + 1), height: height * (index + 1),
  }))
  for (const available of [400, 608, 1600]) {
    for (const gap of [8, 18]) {
      const layout = boardResultsLayout(media, available, gap)
      const recent = layout.rows[0].sizes[0]
      expect(layout.count).toBe(2)
      expect(layout.rows.flatMap((row) => row.sizes)).toHaveLength(5)
      layout.rows.slice(1).forEach((row) => {
        expect(row.sizes.reduce((sum, size) => sum + size.width, gap * (row.sizes.length - 1))).toBeLessThanOrEqual(available + 0.001)
        row.sizes.forEach((size) => {
          expect(size.width).toBeCloseTo(recent.width)
          expect(size.height).toBeCloseTo(recent.height)
        })
      })
    }
  }
})

test.each([false, true])("history expands for mixed ratios without resizing recent pairs (video %s)", (video) => {
  const ratios = [1, 1, 16 / 9, 16 / 9, 9 / 16, 9 / 16, 1, 16 / 9, 1]
  const media = ratios.map((width, index) => ({ generationID: index < 4 ? "latest" : "older", width, height: 1 }))
  const recent = boardResultsLayout(media.slice(0, 4))
  const layout = boardResultsLayout(media, undefined, 8, video)
  expect(layout.width).toBeGreaterThan(640)
  expect(layout.width).toBeLessThanOrEqual(800)
  const measured = boardResultsLayout(media, layout.width - 32, 8, video)
  expect(measured).toEqual(layout)
  expect(measured.rows.slice(0, 2)).toEqual(recent.rows)
  expect(measured.rows[2].sizes).toHaveLength(4)
  for (const gap of [8, 18]) {
    for (const width of [400, 608, layout.width - 32]) {
      const rows = boardResultsLayout(media, width, gap, video).rows.slice(2)
      expect(rows.flatMap((row) => row.sizes)).toHaveLength(5)
      for (const row of rows) {
        const used = row.sizes.reduce((sum, item) => sum + item.width, gap * (row.sizes.length - 1))
        expect(used).toBeLessThanOrEqual(width + 0.001)
        row.sizes.forEach((item, index) => {
          expect(item.width / item.height).toBeCloseTo(ratios[row.start + index])
          if (video) expect(item.width).toBeGreaterThanOrEqual(92)
        })
      }
    }
  }
})

test("history layout packs earlier mixed ratios in order and keeps the final row small", () => {
  const layout = boardResultsLayout([
    { generationID: "latest", width: 900, height: 1600 },
    ...[2, 0.5, 1, 1].map((ratio) => ({ generationID: "older", width: ratio * 1000, height: 1000 })),
  ], 600)
  expect(layout.count).toBe(1)
  expect(layout.width).toBe(640)
  expect(layout.rows.map((row) => row.start)).toEqual([0, 1, 4])
  expect(layout.rows[1].sizes.reduce((sum, size) => sum + size.width, 16)).toBeCloseTo(600)
  expect(layout.rows[1].sizes[1].width / layout.rows[1].sizes[1].height).toBe(0.5)
  expect(layout.rows[2].sizes).toEqual([{ width: 200, height: 200 }])
})

test.each([2, 4, 6])("history preview shows two rows and a third-row peek with %s recent results", (recent) => {
  const layout = boardResultsLayout(Array.from({ length: 8 }, (_, index) => ({
    generationID: index < recent ? "latest" : "earlier", width: 1000, height: 1000,
  })))
  expect(layout.rows).toHaveLength(4)
  // Include the earlier label when it precedes either the second or the third row.
  expect(layout.previewHeight).toBe(recent <= 4 ? 712 : 676)
  expect(layout.previewHeight!).toBeLessThan(900)
})

test("history preview leaves short histories intact and accommodates two tall rows", () => {
  const media = Array.from({ length: 6 }, () => ({ generationID: "latest", width: 900, height: 1600 }))
  const layout = boardResultsLayout(media)
  expect(layout.previewHeight!).toBeGreaterThan(layout.rows[0].sizes[0].height * 2)
  expect(layout.previewHeight!).toBeLessThan(layout.rows[0].sizes[0].height * 3)
  expect(boardResultsLayout(media.slice(0, 2)).previewHeight).toBeCloseTo(1600 / 3)
  expect(boardResultsLayout([]).previewHeight).toBeUndefined()
})

test("history layout keeps two single-result generations in separate single rows", () => {
  for (const gap of [8, 18]) {
    const layout = boardResultsLayout([
      { generationID: "latest", width: 900, height: 1600 },
      { generationID: "older", width: 1600, height: 900 },
    ], 600, gap)
    expect(layout.count).toBe(1)
    expect(layout.width).toBe(332)
    expect(layout.rows.map((row) => row.sizes.length)).toEqual([1, 1])
    expect(layout.rows[1].sizes[0].height).toBe(300)
  }
})

test.each(["image", "video"] as const)("%s history results preserve ratios and align each recent pair in normal and fullscreen layouts", (kind) => {
  const card = newBoardCard("history-size", kind)
  card.cover = { generationID: "history-size-task", mediaID: "wide" }
  card.taskLinks = [{
    generationID: "history-size-task", submissionID: "history-size-submission", visible: true,
    snapshot: { prompt: "历史尺寸", settings: card.draft.settings, references: [] },
  }]
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => createComponent(StudioBoardResults, {
    card, blocked: false,
    results: {
      "history-size-task": {
        id: "history-size-task", status: "succeeded", capability: kind === "image" ? "image.generate" : "video.generate",
        provider: "internel", model: "model", prompt: "历史尺寸", aspectRatio: "1:1", createdAt: 1,
        images: [
          { id: "wide", width: 1200, height: 800 },
          { id: "tall", width: 800, height: 1200 },
          { id: "unknown" },
        ].map((media) => ({ ...media, kind, url: `https://example.test/${media.id}.${kind === "image" ? "png" : "mp4"}`, thumbnailUrl: "https://example.test/square-thumbnail.png" })),
      },
    },
    mediaURL: (url) => url,
    onCover: () => {}, onInspect: () => {}, onClose: () => {}, onPreview: () => {}, onAdd: () => {}, onDownload: () => {},
  }), container)
  try {
    const figures = container.querySelectorAll<HTMLElement>(".studio-board-history-grid figure")
    expect(figures[0].querySelector(".studio-board-history-current")?.textContent).toBe(kind === "video" ? "当前视频" : "当前图片")
    const sizes = () => Array.from(figures, (figure) => [figure.style.width, figure.style.height])
    expect(sizes()).toEqual([["450px", "300px"], ["200px", "300px"], ["300px", "300px"]])
    button(container, "全屏查看").click()
    expect(container.querySelector(".studio-board-results.fullscreen")).not.toBeNull()
    expect(figures[0].querySelector(".studio-board-history-current")?.textContent).toBe(kind === "video" ? "当前视频" : "当前图片")
    expect(sizes()).toEqual([["450px", "300px"], ["200px", "300px"], ["300px", "300px"]])
    const media = figures[2].querySelector(kind === "image" ? "img" : "video")!
    expect(media.getAttribute("src")).toContain("/unknown.")
    Object.defineProperties(media, kind === "image"
      ? { naturalWidth: { value: 400 }, naturalHeight: { value: 800 } }
      : { videoWidth: { value: 400 }, videoHeight: { value: 800 } })
    media.dispatchEvent(new Event(kind === "image" ? "load" : "loadedmetadata"))
    expect(sizes()[2]).toEqual(["300px", "600px"])
    container.querySelector(".studio-board-results")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    expect(sizes()).toEqual([["450px", "300px"], ["200px", "300px"], ["300px", "600px"]])
  } finally {
    dispose()
    container.remove()
  }
})

test.each([false, true])("history video controls never select a cover and surface selection respects blocked=%s", (blocked) => {
  const card = newBoardCard("history-click", "video")
  card.cover = { generationID: "history-click-task", mediaID: "first" }
  card.taskLinks = [{
    generationID: "history-click-task", submissionID: "history-click-submission", visible: true,
    snapshot: { prompt: "选择视频", settings: card.draft.settings, references: [] },
  }]
  const events: string[] = []
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => createComponent(StudioBoardResults, {
    card, blocked,
    results: {
      "history-click-task": {
        id: "history-click-task", status: "succeeded", capability: "video.generate", provider: "internel",
        model: "video", prompt: "选择视频", aspectRatio: "1:1", createdAt: 1,
        images: ["first", "second"].map((id) => ({ id, kind: "video" as const, url: `https://example.test/${id}.mp4` })),
      },
    },
    mediaURL: (url) => url,
    onCover: (ref) => events.push(`cover:${ref.mediaID}`),
    onInspect: () => events.push("inspect"),
    onClose: () => events.push("close"),
    onPreview: () => events.push("preview"),
    onAdd: () => events.push("add"),
    onDownload: () => events.push("download"),
  }), container)
  try {
    expect(container.querySelector(".studio-board-history-video-select")).toBeNull()
    const figure = container.querySelectorAll<HTMLElement>("figure")[1]
    const video = figure.querySelector("video")!
    const surface = figure.querySelector<HTMLElement>(".studio-video-player")!
    surface.dispatchEvent(new MouseEvent("mouseenter"))
    button(surface, "暂停").querySelector("path")!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    expect(video.paused).toBe(true)
    button(surface, "播放").querySelector("path")!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    expect(video.paused).toBe(false)
    video.dispatchEvent(new Event("volumechange"))
    button(surface, "取消静音").querySelector("path")!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    expect(video.muted).toBe(false)
    expect(events).toEqual([])
    button(surface, "进入全屏").querySelector("path")!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    expect(events).toEqual(["preview"])
    events.length = 0
    video.click()
    expect(events).toEqual(blocked ? [] : ["cover:second", "inspect", "close"])
    expect(video.paused).toBe(false)
    events.length = 0
    figure.querySelector<HTMLElement>(".studio-board-history-video")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    expect(events).toEqual(blocked ? [] : ["cover:second", "inspect", "close"])
  } finally {
    dispose()
    container.remove()
  }
})

test.each(["image", "video"] as const)(
  "%s result preview is full-screen and only choosing a cover changes the card",
  async (kind) => {
    const card = newBoardCard("preview-source", kind)
    card.draft.prompt = "尚未提交的新输入"
    card.currentGenerationID = "preview-result"
    card.cover = { generationID: "preview-result", mediaID: "first" }
    card.preview = { ...card.cover }
    card.taskLinks = [
      {
        generationID: "preview-result",
        submissionID: crypto.randomUUID(),
        visible: true,
        snapshot: { prompt: "这次生成的输入", settings: { ...card.draft.settings }, references: [] },
      },
    ]
    const target = newBoardCard("preview-target", "image", { x: 500, y: 0 })
    if (kind === "video") {
      target.currentGenerationID = "active-task"
      target.taskLinks = [{
        generationID: "active-task", submissionID: crypto.randomUUID(), visible: true,
        snapshot: { prompt: "生成中", settings: target.draft.settings, references: [] },
      }]
    }
    const value = await setup({
      document: {
        ...emptyBoard(),
        cards: [card, target],
        draftEdges:
          kind === "image"
            ? [{ id: "preview-edge", sourceID: card.id, targetID: "preview-target", role: "reference" }]
            : [],
      },
      results: {
        "active-task": {
          id: "active-task", status: "running", capability: "image.generate", provider: "internel",
          model: "seedream-5-pro", prompt: "生成中", aspectRatio: "1:1", images: [], createdAt: 1,
        },
        "preview-result": {
          id: "preview-result",
          status: "succeeded",
          capability: kind === "image" ? "image.generate" : "video.generate",
          provider: "internel",
          model: "seedream-5-pro",
          prompt: "这次生成的输入",
          aspectRatio: "1:1",
          createdAt: 1,
          images: ["first", "second"].map((id) => ({
            id,
            kind,
            url: `https://example.test/${id}.${kind === "video" ? "mp4" : "png"}`,
            remoteUrl: `https://example.test/original-${id}.${kind === "video" ? "mp4" : "png"}`,
            thumbnailUrl: `https://example.test/thumb-${id}.png`,
          })),
        },
      },
    })
    try {
      const cardMedia = () =>
        value.container.querySelector(".studio-board-card-media")!.querySelector(kind === "image" ? "img" : "video")!
      const initial = cardMedia().getAttribute("src")
      const source = value.container.querySelector('[data-cell-id="preview-source"]')!
      const loading = value.container.querySelector<HTMLVideoElement>(".studio-board-card-task-video")
      if (kind === "video") {
        // Happy DOM needs an explicit start for the autoplaying task animation.
        await loading!.play()
        const surface = source.querySelector(".studio-video-player")!
        surface.dispatchEvent(new MouseEvent("mouseenter"))
        expect(source.querySelector("video")!.paused).toBe(false)
        surface.dispatchEvent(new MouseEvent("mouseleave"))
        expect(loading!.paused).toBe(false)
      }
      source.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      source.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
      const open = () => button(value.container, "查看结果 2").click()
      open()
      const figures = value.container.querySelectorAll<HTMLElement>(".studio-board-results figure")
      if (kind === "video") {
        figures.forEach((figure) => {
          expect(figure.querySelector("video")!.paused).toBe(true)
          expect(figure.querySelector(".studio-video-player-center-play")).not.toBeNull()
          expect(figure.querySelector(".studio-video-player-card-controls")).toBeNull()
        })
      }
      button(value.container, "历史记录更多操作").click()
      expect(Array.from(value.container.querySelectorAll(".studio-board-history-actions button"), (node) => node.textContent?.trim()))
        .toEqual(["全部添加至画布", "下载全部"])
      button(value.container, "全屏查看").click()
      await Bun.sleep(0)
      const previewButton = figures[1].querySelector<HTMLButtonElement>(".studio-board-history-image")
      if (previewButton) previewButton.click()
      if (!previewButton) {
        const player = figures[1].querySelector<HTMLVideoElement>("video")!
        const surface = figures[1].querySelector<HTMLElement>(".studio-video-player")!
        expect(player.controls).toBe(false)
        expect(surface.querySelector(".studio-video-player-center-play")).not.toBeNull()
        expect(surface.querySelector(".studio-video-player-card-controls")).toBeNull()
        const cardVideo = source.querySelector("video")!
        source.querySelector(".studio-video-player")!.dispatchEvent(new MouseEvent("mouseenter"))
        expect(cardVideo.paused).toBe(false)
        surface.dispatchEvent(new MouseEvent("mouseenter"))
        expect(player.paused).toBe(false)
        expect(cardVideo.paused).toBe(true)
        expect(loading!.paused).toBe(false)
        expect(player.muted).toBe(true)
        expect(surface.querySelector(".studio-video-player-card-controls")).not.toBeNull()
        expect(surface.querySelector("input")).toBeNull()
        player.currentTime = 2
        surface.dispatchEvent(new MouseEvent("mouseleave"))
        expect(player.paused).toBe(true)
        expect(player.currentTime).toBe(2)
        expect(surface.querySelector(".studio-video-player-center-play")).not.toBeNull()
        surface.dispatchEvent(new MouseEvent("mouseenter"))
        button(surface, "进入全屏").click()
        expect(player.paused).toBe(true)
        expect(loading!.paused).toBe(false)
      }
      const preview =
        kind === "image"
          ? value.container.querySelector(".studio-fullscreen-image")!
          : value.container.querySelector(".studio-video-player.fullscreen video")!
      expect(preview.getAttribute("src")).toContain("/original-second.")
      await Bun.sleep(0)
      expect(cardMedia().getAttribute("src")).toBe(initial)
      preview.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, shiftKey: true, clientX: 30, clientY: 30 }))
      document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 200, clientY: 200 }))
      expect(value.container.querySelector(".studio-board-marquee")).toBeNull()
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }))
      value.container.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }))
      expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(2)
      if (kind === "video") await (preview as HTMLVideoElement).play()
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
      expect(value.container.querySelector(".studio-fullscreen-image, .studio-video-player.fullscreen")).toBeNull()
      expect(value.container.querySelector(".studio-board-results")).not.toBeNull()
      if (kind === "video") expect((preview as HTMLVideoElement).paused).toBe(true)
      await Bun.sleep(550)
      expect(value.saves).toHaveLength(0)
      expect(value.stored.document.cards[0]).toMatchObject({
        cover: card.cover,
        preview: card.preview,
        draft: card.draft,
      })

      value.container.querySelector(".studio-board-results")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
      if (kind === "video") {
        figures[1].querySelector(".studio-video-player")!.dispatchEvent(new MouseEvent("mouseleave"))
      }
      if (kind === "video") {
        expect(figures[1].querySelector("video")!.paused).toBe(true)
        expect(figures[1].querySelector(".studio-video-player-center-play")).not.toBeNull()
        expect(figures[1].querySelector(".studio-video-player-card-controls")).toBeNull()
        figures[1].querySelector("video")!.click()
        await Bun.sleep(180)
        expect(value.container.querySelector(".studio-board-results")).toBeNull()
      }
      if (kind === "image") {
        button(figures[1], "选择当前图片").click()
        await Bun.sleep(180)
        expect(value.container.querySelector(".studio-board-results")).toBeNull()
      }
      expect(cardMedia().getAttribute("src")).toContain("/second.")
      await Bun.sleep(550)
      expect(value.stored.document.cards[0]).toMatchObject({
        cover: { generationID: "preview-result", mediaID: "second" },
        preview: { generationID: "preview-result", mediaID: "second" },
        currentGenerationID: "preview-result",
        draft: card.draft,
      })
      if (kind === "image") {
        const node = value.container.querySelector('[data-cell-id="preview-target"]')!
        node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
        node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
        expect(value.container.querySelector(".studio-board-composer img")?.getAttribute("src")).toContain(
          "/original-second.",
        )
      }
    } finally {
      value.dispose()
    }
  },
)

test.each(
  (["image", "video"] as const).flatMap((kind) =>
    (["saved", "cancelled", "fetch-failed", "write-failed"] as const).map((outcome) => [kind, outcome] as const),
  ),
)(
  "%s toolbar download follows the displayed original media and handles %s",
  async (kind, outcome) => {
    const card = newBoardCard("download-card", kind)
    card.currentGenerationID = "download-result"
    card.cover = { generationID: "download-result", mediaID: "cover" }
    card.preview = outcome === "cancelled" ? undefined : { generationID: "download-result", mediaID: "preview" }
    card.taskLinks = [{
      generationID: "download-result",
      submissionID: crypto.randomUUID(),
      visible: true,
      snapshot: { prompt: "图片下载", settings: { ...card.draft.settings }, references: [] },
    }]
    const extension = kind === "video" ? "mp4" : "png"
    const filename = kind === "video" ? "original.mp4" : "original.webp"
    const source = outcome === "cancelled"
      ? `http://board.test/artifact/serve?directory=%2Ftest&path=cover.${extension}&sessionId=test-board`
      : `https://example.test/original-preview.${extension}`
    const value = await setup({
      document: { ...emptyBoard(), cards: [card] },
      results: {
        "download-result": {
          id: "download-result",
          status: "succeeded",
          capability: kind === "video" ? "video.generate" : "image.generate",
          provider: "internel",
          model: "seedream-5-pro",
          prompt: "图片下载",
          aspectRatio: "1:1",
          createdAt: 1,
          images: [
            { id: "cover", kind, url: `.octo/test-board/cover.${extension}` },
            { id: "preview", kind, url: `https://example.test/cached-preview.${extension}`, remoteUrl: source },
          ],
        },
      },
      media: {
        [source]: new Response(outcome === "fetch-failed" ? null : new Uint8Array([1, 2, 3]), {
          status: outcome === "fetch-failed" ? 503 : 200,
          headers: {
            "content-type": kind === "video" ? "video/mp4" : "image/webp",
            "content-disposition": `attachment; filename="${filename}"`,
          },
        }),
      },
    })
    const api = Object.getOwnPropertyDescriptor(window, "api")
    const picks: string[] = []
    const writes: { path: string; bytes: number[] }[] = []
    const links: { href: string; label: string }[] = []
    const click = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      links.push({ href: this.href, label: this.download })
    })
    Object.defineProperty(window, "api", {
      configurable: true,
      value: {
        saveFilePicker: async (options: { defaultPath: string }) => {
          picks.push(options.defaultPath)
          return outcome === "cancelled" ? null : `/downloads/${filename}`
        },
        writeFileBuffer: async (path: string, buffer: ArrayBuffer) => {
          if (outcome === "write-failed") throw new Error("Disk unavailable")
          writes.push({ path, bytes: [...new Uint8Array(buffer)] })
        },
      },
    })
    try {
      const node = value.container.querySelector(".x6-node")!
      node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
      const toolbar = value.container.querySelector<HTMLElement>(".studio-board-media-toolbar")!
      expect(toolbar.getAttribute("aria-label")).toBe(kind === "video" ? "视频操作" : "图片操作")
      expect([...toolbar.querySelectorAll("button")].map((item) => item.textContent)).toEqual(
        kind === "video" ? ["再次生成", "下载"]
          : ["再次生成", "视频生成", "变清晰", "抠图", "智能重绘", "扩图", "下载"],
      )
      expect(value.downloads).toEqual([])
      button(toolbar, "下载").click()
      await Bun.sleep(30)
      expect(value.downloads).toEqual([source])
      expect(picks).toEqual(outcome === "fetch-failed" ? [] : [filename])
      expect(writes).toEqual(outcome === "saved" ? [{ path: `/downloads/${filename}`, bytes: [1, 2, 3] }] : [])
      expect(links).toEqual(
        outcome === "fetch-failed" || outcome === "write-failed"
          ? [{ href: source, label: outcome === "fetch-failed" ? `original-preview.${extension}` : filename }]
          : [],
      )
      expect(value.container.querySelector(".studio-board-notice")?.textContent ?? "").toBe(
        outcome === "saved" ? "下载成功"
          : outcome === "cancelled" ? ""
          : "部分文件无法保存，已转交浏览器下载，请注意浏览器下载列表",
      )
      expect(value.container.querySelector(".studio-board-composer")).not.toBeNull()
      expect(value.requests).toEqual([])
      expect(value.saves).toEqual([])
    } finally {
      if (api) Object.defineProperty(window, "api", api)
      if (!api) Reflect.deleteProperty(window, "api")
      click.mockRestore()
      value.dispose()
    }
  },
)

test.each(["image", "video"] as const)("reopening a %s card preserves its chosen historical cover", async (kind) => {
  const card = newBoardCard("saved-cover", kind)
  card.currentGenerationID = "latest"
  card.cover = { generationID: "historical", mediaID: "historical" }
  card.preview = { ...card.cover }
  card.taskLinks = ["historical", "latest"].map((generationID) => ({
    generationID,
    submissionID: crypto.randomUUID(),
    visible: true,
    snapshot: { prompt: generationID, settings: { ...card.draft.settings }, references: [] },
  }))
  const value = await setup({
    document: { ...emptyBoard(), cards: [card] },
    results: Object.fromEntries(
      ["historical", "latest"].map((id) => [
        id,
        {
          id,
          status: "succeeded",
          capability: kind === "image" ? "image.generate" : "video.generate",
          provider: "internel",
          model: "seedream-5-pro",
          prompt: id,
          aspectRatio: "1:1",
          createdAt: id === "latest" ? 2 : 1,
          images: [{ id, kind, url: `https://example.test/${id}.${kind === "video" ? "mp4" : "png"}` }],
        },
      ]),
    ),
  })
  try {
    expect(
      value.container
        .querySelector(".studio-board-card-media")
        ?.querySelector(kind === "image" ? "img" : "video")
        ?.getAttribute("src"),
    ).toContain("/historical.")
    expect(value.stored.document.cards[0].cover).toEqual(card.cover)
    expect(value.stored.document.cards[0].preview).toEqual(card.preview)
  } finally {
    value.dispose()
  }
})

test("a new empty board shows its default title without loading or creating a session, and can exit", async () => {
  const value = await setup({ fresh: true })
  try {
    expect(value.container.textContent).toContain("未命名画布")
    expect(value.container.textContent).not.toContain("画布会话不存在")
    expect(value.loads).toEqual([])
    expect(value.creations).toEqual([])
    expect(value.bindings).toEqual([])
    button(value.container, "退出画布").click()
    await Bun.sleep(30)
    expect(value.exits).toHaveLength(1)
    expect(value.creations).toEqual([])
  } finally {
    value.dispose()
  }
})

test.each(["other-board", undefined])("switching to %s waits for current card edits to save", async (id) => {
  const response = Promise.withResolvers<void>()
  const selected: { id?: string; prompt: string }[] = []
  const value = await setup({
    document: { ...emptyBoard(), cards: [newBoardCard("switch-card", "image")] },
    saveResponse: response.promise,
    header: {
      title: "当前画布",
      loadSessions: async () => ({
        sessions: [
          {
            id: "other-board",
            title: "其他画布",
            slug: "other",
            projectID: "test",
            directory: "/test",
            version: "test",
            agent: "octo_studio",
            studio_mode: "board",
            pinned: false,
            sort_order: 0,
            time: { created: 1, updated: 2 },
          },
        ],
      }),
      onSelectSession: (next) => {
        selected.push({ id: next, prompt: value.stored.document.cards[0].draft.prompt })
      },
    },
  })
  try {
    value.container.querySelector(".x6-node")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    setPrompt(prompt, "切换之前必须保存的内容")
    prompt.dispatchEvent(new Event("input", { bubbles: true }))
    button(value.container, "切换画布").click()
    await Bun.sleep(0)
    button(value.container, id ? "其他画布" : "新建画布").click()
    await Bun.sleep(30)
    expect(selected).toEqual([])
    expect(value.container.querySelector<HTMLElement>(".studio-board")?.inert).toBe(true)
    response.resolve()
    await Bun.sleep(30)
    expect(selected).toEqual([{ id, prompt: "切换之前必须保存的内容" }])
    expect(value.container.querySelector<HTMLElement>(".studio-board")?.inert).toBe(false)
  } finally {
    response.resolve()
    value.dispose()
  }
})

test("a failed save prevents board switching and can be retried without losing edits", async () => {
  const selected: string[] = []
  const value = await setup({
    document: { ...emptyBoard(), cards: [newBoardCard("switch-card", "image")] },
    saveFailures: 1,
    header: {
      loadSessions: async () => ({
        sessions: [
          {
            id: "other-board",
            title: "其他画布",
            slug: "other",
            projectID: "test",
            directory: "/test",
            version: "test",
            agent: "octo_studio",
            studio_mode: "board",
            pinned: false,
            sort_order: 0,
            time: { created: 1, updated: 2 },
          },
        ],
      }),
      onSelectSession: (id) => {
        if (id) selected.push(id)
      },
    },
  })
  try {
    value.container.querySelector(".x6-node")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    setPrompt(prompt, "失败时也保留")
    prompt.dispatchEvent(new Event("input", { bubbles: true }))
    button(value.container, "切换画布").click()
    await Bun.sleep(0)
    button(value.container, "其他画布").click()
    await Bun.sleep(30)
    expect(selected).toEqual([])
    expect(promptText(prompt)).toBe("失败时也保留")
    expect(value.container.querySelector<HTMLElement>(".studio-board")?.inert).toBe(false)
    expect(value.container.textContent).toContain("无法离开画布")
    button(value.container, "切换画布").click()
    await Bun.sleep(0)
    button(value.container, "其他画布").click()
    await Bun.sleep(30)
    expect(selected).toEqual(["other-board"])
    expect(value.stored.document.cards[0].draft.prompt).toBe("失败时也保留")
  } finally {
    value.dispose()
  }
})

test("renaming a fresh empty board creates and binds one session before persisting its title", async () => {
  const renamed: string[][] = []
  const value = await setup({
    fresh: true,
    header: {
      onRenameSession: async (id, title) => {
        renamed.push([id, title])
      },
    },
  })
  try {
    value.container.querySelector<HTMLButtonElement>(".studio-board-name")!.click()
    await Bun.sleep(0)
    const title = value.container.querySelector<HTMLInputElement>('[aria-label="画布名称"]')!
    title.value = "空画布也可以命名"
    title.dispatchEvent(new Event("input", { bubbles: true }))
    title.blur()
    await Bun.sleep(30)
    expect(value.creations).toHaveLength(1)
    expect(value.bindings).toEqual(["test-board"])
    expect(renamed).toEqual([["test-board", "空画布也可以命名"]])
    expect(value.container.querySelector(".studio-board-name")?.textContent).toBe("空画布也可以命名")
  } finally {
    value.dispose()
  }
})

test.each([false, true])(
  "switching waits for a pending title update and preserves a failed edit=%s",
  async (failure) => {
    const rename = Promise.withResolvers<void>()
    const selected: string[] = []
    const value = await setup({
      header: {
        loadSessions: async () => ({
          sessions: [
            {
              id: "other-board",
              title: "其他画布",
              slug: "other",
              projectID: "test",
              directory: "/test",
              version: "test",
              agent: "octo_studio",
              studio_mode: "board",
              pinned: false,
              sort_order: 0,
              time: { created: 1, updated: 2 },
            },
          ],
        }),
        onRenameSession: () => rename.promise,
        onSelectSession: (id) => {
          if (id) selected.push(id)
        },
      },
    })
    try {
      value.container.querySelector<HTMLButtonElement>(".studio-board-name")!.click()
      await Bun.sleep(0)
      const title = value.container.querySelector<HTMLInputElement>('[aria-label="画布名称"]')!
      title.value = "等待保存的名称"
      title.dispatchEvent(new Event("input", { bubbles: true }))
      title.blur()
      button(value.container, "切换画布").click()
      await Bun.sleep(0)
      button(value.container, "其他画布").click()
      await Bun.sleep(10)
      expect(selected).toEqual([])
      if (failure) rename.reject(new Error("名称保存失败"))
      if (!failure) rename.resolve()
      await Bun.sleep(30)
      expect(selected).toEqual(failure ? [] : ["other-board"])
      expect(value.container.querySelector<HTMLElement>(".studio-board")?.inert).toBe(false)
      if (failure) {
        expect(title.value).toBe("等待保存的名称")
        expect(value.container.textContent).toContain("名称保存失败")
      }
    } finally {
      rename.resolve()
      value.dispose()
    }
  },
)

test("board header thumbnail notifications keep the last successful completion when the latest task fails", async () => {
  const card = newBoardCard("thumbnail", "image")
  card.currentGenerationID = "failure"
  card.taskLinks = ["slow", "fast", "failure"].map((generationID) => ({
    generationID,
    submissionID: generationID,
    visible: true,
    snapshot: { prompt: "thumbnail", settings: card.draft.settings, references: [] },
  }))
  const thumbnails: string[] = []
  const value = await setup({
    document: { ...emptyBoard(), cards: [card] },
    results: Object.fromEntries(
      ["slow", "fast", "failure"].map((id) => [
        id,
        {
          id,
          status: id === "failure" ? "failed" : "succeeded",
          capability: "image.generate",
          provider: "internel",
          model: "seedream-5-pro",
          prompt: "thumbnail",
          aspectRatio: "1:1",
          createdAt: id === "slow" ? 1 : 10,
          completedAt: id === "slow" ? 30 : 20,
          images: id === "failure" ? [] : [{ id, url: `https://example.test/${id}.png` }],
        },
      ]),
    ),
    header: {
      onThumbnail: (_, result) => {
        thumbnails.push(result.id)
      },
    },
  })
  try {
    expect(thumbnails.at(-1)).toBe("slow")
    expect(thumbnails).not.toContain("failure")
  } finally {
    value.dispose()
  }
})

test("board preview notifications include uploaded-only canvases and clear the cover when their card is removed", async () => {
  const uploaded = newBoardCard("uploaded-preview", "image")
  uploaded.uploadedImage = { id: "photo", name: "photo.png", url: "/test/.octo/test-board/uploads/photo.png", mime: "image/png", width: 1, height: 1 }
  const covers: import("@opencode-ai/core/studio-board-thumbnail").BoardThumbnail[] = []
  const value = await setup({ document: { ...emptyBoard(), cards: [uploaded] },
    header: { onBoardThumbnail: (_, cover) => covers.push(cover) } })
  try {
    expect(covers.at(-1)).toMatchObject({ manual: false, media: { url: uploaded.uploadedImage.url } })
    button(value.container, `移除${uploaded.title}`).click()
    await Bun.sleep(40)
    expect(covers.at(-1)).toEqual({ manual: false })
    expect(value.requests).toEqual([])
  } finally { value.dispose() }
})

test("image composer shows flat reference thumbnails, upload and live parameter summary", async () => {
  const card = newBoardCard("stack", "image")
  card.draft.assets = [
    { id: "first", name: "first.png", url: "/first.png", role: "reference" },
    { id: "second", name: "second.png", url: "/second.png", role: "reference" },
  ]
  card.draft.settings.aspectRatio = "3:4"
  card.draft.settings.count = 2
  const value = await setup({ document: { ...emptyBoard(), cards: [card] } })
  try {
    value.container
      .querySelector(".x6-node")!
      .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const row = value.container.querySelector(".studio-composer-input-row.with-reference")!
    expect(row.querySelector("textarea, .studio-board-prompt")).not.toBeNull()
    expect(row.querySelectorAll(".studio-composer-ref-image")).toHaveLength(2)
    expect(row.querySelectorAll(".studio-composer-ref-item")).toHaveLength(2)
    expect(button(row as HTMLElement, "继续上传参考图").disabled).toBe(false)
    const pick = spyOn(value.container.querySelector<HTMLInputElement>('input[type="file"]')!, "click")
    button(row as HTMLElement, "继续上传参考图").click()
    expect(pick).toHaveBeenCalledTimes(1)
    pick.mockRestore()
    button(row as HTMLElement, "删除参考图 first.png").click()
    expect(row.querySelectorAll(".studio-composer-ref-image")).toHaveLength(1)
    button(row as HTMLElement, "删除参考图 second.png").click()
    expect(row.querySelectorAll(".studio-composer-ref-item")).toHaveLength(0)
    expect(button(row as HTMLElement, "上传参考图").disabled).toBe(false)
    const settings = button(value.container, "图片设置")
    expect(settings.textContent).toBe("3:42")
    expect(settings.querySelector(".studio-composer-icon-tool-ratio-icon")).not.toBeNull()
    settings.click()
    button(value.container, "16:9").click()
    button(value.container, "4张").click()
    expect(settings.textContent).toBe("16:94")
    button(value.container, "自定义").click()
    const width = value.container.querySelector<HTMLInputElement>('input[placeholder="宽"]')!
    const height = value.container.querySelector<HTMLInputElement>('input[placeholder="高"]')!
    width.value = "2100"
    width.dispatchEvent(new Event("input", { bubbles: true }))
    height.value = "2100"
    height.dispatchEvent(new Event("input", { bubbles: true }))
    expect(settings.textContent).toBe("16:94")
    settings.click()
    expect(settings.textContent).toBe("2100×21004")
    expect(settings.querySelector(".studio-composer-icon-tool-ratio-icon")).toBeNull()
  } finally {
    value.dispose()
  }
})

test.each(["image", "first-last-frame", "multi-reference"] as const)(
  "%s composer dismisses popups for prompt and uploads while preserving menu interactions and settings",
  async (mode) => {
    const card = newBoardCard("popup-card", mode === "image" ? "image" : "video")
    if (mode !== "image") card.draft.settings.videoInputMode = mode
    card.draft.prompt = "保留输入内容"
    const value = await setup({ document: { ...emptyBoard(), cards: [card] } })
    try {
      const node = value.container.querySelector(".x6-node")!
      node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
      const composer = value.container.querySelector<HTMLElement>(".studio-board-composer")!
      const prompt = composer.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
      const dialog = () => composer.querySelector<HTMLElement>('[role="dialog"]')
      const activate = (element: HTMLElement) => {
        element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))
        element.focus()
        element.click()
      }
      const settings = button(composer, mode === "image" ? "图片设置" : "视频设置")
      const primary = button(
        composer,
        mode === "image"
          ? styleModelLabel(card.draft.settings.styleModel)
          : mode === "multi-reference"
            ? "多图参考"
            : "首尾帧",
      )
      const menus = mode === "image" ? [primary, settings, button(composer, "引用参考")] : [primary, settings]
      menus.forEach((trigger) => {
        activate(trigger)
        expect(dialog()).not.toBeNull()
        dialog()!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))
        expect(dialog()).not.toBeNull()
        prompt.focus()
        expect(dialog()).toBeNull()
        trigger.click()
        expect(dialog()).not.toBeNull()
        prompt.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))
        expect(dialog()).toBeNull()
        activate(trigger)
        activate(trigger)
        expect(dialog()).toBeNull()
      })
      activate(settings)
      activate(button(dialog()!, "16:9"))
      expect(dialog()).not.toBeNull()
      expect(settings.textContent).toContain("16:9")
      activate(primary)
      expect(dialog()?.getAttribute("aria-label")).toBe(mode === "image" ? "风格模型" : "视频输入方式")
      activate(primary)
      expect(dialog()).toBeNull()
      if (mode === "image") {
        activate(settings)
        activate(button(dialog()!, "自定义"))
        const width = dialog()!.querySelector<HTMLInputElement>('input[placeholder="宽"]')!
        const height = dialog()!.querySelector<HTMLInputElement>('input[placeholder="高"]')!
        width.focus()
        width.value = "2100"
        width.dispatchEvent(new Event("input", { bubbles: true }))
        height.focus()
        height.value = "2100"
        height.dispatchEvent(new Event("input", { bubbles: true }))
        expect(dialog()).not.toBeNull()
        prompt.focus()
        expect(dialog()).toBeNull()
        expect(settings.textContent).toContain("2100×2100")
        activate(settings)
        expect(dialog()!.querySelector<HTMLInputElement>('input[placeholder="宽"]')?.value).toBe("2100")
        expect(dialog()!.querySelector<HTMLInputElement>('input[placeholder="高"]')?.value).toBe("2100")
        prompt.focus()
      }
      const pick = spyOn(composer.querySelector<HTMLInputElement>('input[type="file"]')!, "click").mockImplementation(
        () => {
          expect(dialog()).toBeNull()
        },
      )
      try {
        menus.forEach((trigger) => {
          const uploads = mode === "first-last-frame" ? ["上传首帧", "上传尾帧"] : ["上传参考图"]
          uploads.forEach((label) => {
            activate(trigger)
            activate(button(composer, label))
            expect(dialog()).toBeNull()
          })
        })
        expect(pick).toHaveBeenCalledTimes(menus.length * (mode === "first-last-frame" ? 2 : 1))
        if (mode === "image") {
          activate(button(composer, "引用参考"))
          expect(dialog()?.textContent).toContain("你还没有添加图片")
          expect(dialog()?.querySelector("button")).toBeNull()
          prompt.focus()
          expect(dialog()).toBeNull()
          expect(pick).toHaveBeenCalledTimes(menus.length)
        }
      } finally {
        pick.mockRestore()
      }
      expect(promptText(prompt)).toBe("保留输入内容")
      expect(composer.isConnected).toBe(true)
      activate(settings)
      value.container
        .querySelector(".studio-board-graph")!
        .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))
      expect(dialog()).toBeNull()
    } finally {
      value.dispose()
    }
  },
)

test("board mention popup matches the shared empty state and lists each uploaded or connected reference", async () => {
  const sources = [1, 2].map((index) => {
    const card = newBoardCard(`mention-source-${index}`, "image")
    card.title = `来源图片 ${index}`
    card.cover = { generationID: "source-success", mediaID: "source-image" }
    card.taskLinks = [
      {
        generationID: "source-success",
        submissionID: crypto.randomUUID(),
        visible: true,
        snapshot: { prompt: "source", settings: card.draft.settings, references: [] },
      },
    ]
    return card
  })
  const target = newBoardCard("mention-target", "image")
  target.draft.prompt = "保留原来的描述"
  target.draft.assets = [
    { id: "upload", name: "portrait.final.png", url: "https://example.test/upload.png", role: "reference" },
  ]
  const value = await setup({
    document: {
      ...emptyBoard(),
      cards: [...sources, target, newBoardCard("empty-mention", "image")],
      draftEdges: sources.map((card) => ({
        id: `mention-${card.id}`,
        sourceID: card.id,
        targetID: target.id,
        role: "reference",
      })),
    },
  })
  try {
    const select = async (id: string) => {
      const deadline = Date.now() + 2000
      while (!value.container.querySelector(`[data-cell-id="${id}"]`) && Date.now() < deadline)
        await Bun.sleep(10)
      const node = value.container.querySelector(`[data-cell-id="${id}"]`)
      if (!node) throw new Error(`Canvas node did not render before selection: ${id}`)
      node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    }
    await select("empty-mention")
    button(value.container, "引用参考").click()
    const empty = value.container.querySelector<HTMLElement>(".studio-at-menu")!
    expect(empty.style.width).toBe("200px")
    expect(empty.style.height).toBe("150px")
    expect(empty.querySelector(".studio-material-title")?.textContent).toBe("可能@的内容")
    expect(empty.querySelector(".studio-at-menu-empty-text")?.textContent).toBe("你还没有添加图片")
    expect(empty.querySelector(".studio-at-menu-empty-img")).not.toBeNull()
    expect(empty.querySelector("button")).toBeNull()
    await select(target.id)
    button(value.container, "引用参考").click()
    const popup = value.container.querySelector<HTMLElement>(".studio-at-menu")!
    expect(popup.style.width).toBe("200px")
    expect(popup.style.height).toBe("120px")
    expect(popup.querySelector(".scroll-view__viewport")).not.toBeNull()
    expect(popup.querySelector(".studio-at-menu-empty")).toBeNull()
    expect(Array.from(popup.querySelectorAll(".studio-at-menu-name")).map((item) => item.textContent)).toEqual([
      "来源图片 1",
      "来源图片 2",
      "portrait.final",
    ])
    expect(Array.from(popup.querySelectorAll(".studio-at-menu-thumb")).map((item) => item.getAttribute("src"))).toEqual(
      ["https://example.test/source.png", "https://example.test/source.png", "https://example.test/upload.png"],
    )
    const row = popup.querySelectorAll<HTMLElement>(".studio-at-menu-item")[1]
    const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true })
    row.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(value.container.querySelector(".studio-at-menu")).toBeNull()
    const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    expect(promptText(prompt)).toBe("保留原来的描述来源图片 2")
    expect(document.activeElement).toBe(prompt)
    expect(window.getSelection()?.anchorNode?.previousSibling).toBe(prompt.querySelector(".studio-composer-at-chip"))
    button(value.container, "引用参考").click()
    value.container
      .querySelectorAll<HTMLElement>(".studio-at-menu-item")[2]
      .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))
    expect(promptText(prompt)).toBe("保留原来的描述来源图片 2portrait.final")
    expect(value.container.querySelector(".studio-at-menu")).toBeNull()
  } finally {
    value.dispose()
  }
})

test.each([false, true])("exit waits for every reference upload, including when one fails=%s", async (failure) => {
  const response = Promise.withResolvers<Response>()
  const value = await setup({
    uploadResponses: [
      Promise.resolve(
        failure
          ? Response.json({ error: "第一张上传失败" }, { status: 503 })
          : Response.json({ path: "/test/.octo/test-board/uploads/first.png" }),
      ),
      response.promise,
    ],
    unmountOnExit: true,
  })
  const saved = await (async () => {
    try {
      button(value.container, "新建图片卡片").click()
      await Bun.sleep(30)
      button(value.container, "引用参考").click()
      button(value.container, "上传参考图").click()
      const input = value.container.querySelector<HTMLInputElement>('input[type="file"]')!
      const transfer = new DataTransfer()
      transfer.items.add(new File(["first"], "first.png", { type: "image/png" }))
      transfer.items.add(new File(["second"], "second.png", { type: "image/png" }))
      input.files = transfer.files
      input.dispatchEvent(new Event("change", { bubbles: true }))
      const deadline = Date.now() + 2000
      while (value.uploads.length < 2 && Date.now() < deadline) await Bun.sleep(10)
      expect(value.uploads).toHaveLength(2)
      expect(value.container.textContent).toContain("上传中")
      const exit = button(value.container, "退出画布")
      exit.click()
      exit.click()
      input.dispatchEvent(new Event("change", { bubbles: true }))
      await Bun.sleep(30)
      expect(exit.disabled).toBe(true)
      expect(value.exits).toHaveLength(0)
      expect(value.uploads).toHaveLength(2)
      response.resolve(Response.json({ path: "/test/.octo/test-board/uploads/second.png" }))
      await Bun.sleep(50)
      expect(value.exits).toHaveLength(1)
      expect(value.container.children).toHaveLength(0)
      const assets = value.stored.document.cards[0].draft.assets
      expect(assets).toHaveLength(failure ? 1 : 2)
      expect(assets.some((asset) => asset.url.endsWith("/second.png"))).toBe(true)
      expect(JSON.parse(value.exits[0]).document.cards[0].draft.assets).toEqual(assets)
      return structuredClone(value.stored.document)
    } finally {
      response.resolve(Response.json({ path: "/test/.octo/test-board/uploads/second.png" }))
      value.dispose()
    }
  })()
  const reopened = await setup({ document: saved })
  try {
    reopened.container
      .querySelector(".x6-node")!
      .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    expect(reopened.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(failure ? 1 : 2)
  } finally {
    reopened.dispose()
  }
})

test("video frame upload finishes registration before exit saves and unmounts", async () => {
  const response = Promise.withResolvers<Response>()
  const value = await setup({ uploadResponses: [response.promise], unmountOnExit: true })
  try {
    button(value.container, "新建视频卡片").click()
    button(value.container, "上传首帧").click()
    const input = value.container.querySelector<HTMLInputElement>('input[type="file"]')!
    const transfer = new DataTransfer()
    transfer.items.add(new File(["frame"], "frame.png", { type: "image/png" }))
    input.files = transfer.files
    input.dispatchEvent(new Event("change", { bubbles: true }))
    await Bun.sleep(30)
    button(value.container, "退出画布").click()
    await Bun.sleep(30)
    expect(value.exits).toHaveLength(0)
    response.resolve(Response.json({ path: "/test/.octo/test-board/uploads/frame.png" }))
    await Bun.sleep(50)
    expect(value.exits).toHaveLength(1)
    expect(value.stored.document.cards[0].draft).toMatchObject({
      assets: [{ role: "firstFrame" }],
      settings: { videoMode: "first_last_frame" },
    })
  } finally {
    response.resolve(Response.json({}))
    value.dispose()
  }
})

test("an unresolved frame edge still disables uploading into the same slot", async () => {
  const source = newBoardCard("unloaded-source", "image")
  source.cover = { generationID: "unloaded-generation", mediaID: "unloaded-image" }
  const value = await setup({
    document: {
      ...emptyBoard(),
      cards: [source, newBoardCard("video", "video")],
      draftEdges: [{ id: "frame-edge", sourceID: source.id, targetID: "video", role: "firstFrame" }],
    },
  })
  try {
    // X6 mounts nodes asynchronously; wait for the expected DOM under load.
    for (let attempt = 0; attempt < 50 && value.container.querySelectorAll(".x6-node").length < 2; attempt++)
      await Bun.sleep(10)
    expect(value.container.querySelectorAll(".x6-node")).toHaveLength(2)
    value.container
      .querySelectorAll(".x6-node")[1]
      .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    expect(value.container.querySelectorAll(".studio-board-references img")).toHaveLength(0)
    expect(button(value.container, "上传首帧").disabled).toBe(true)
    expect(button(value.container, "上传尾帧").disabled).toBe(false)
    expect(value.uploads).toHaveLength(0)
  } finally {
    value.dispose()
  }
})

test("full-screen preview preserves failure until choosing a historical cover restores normal card actions", async () => {
  const card = newBoardCard("history-card", "image")
  card.currentGenerationID = "old-failed"
  card.cover = { generationID: "source-success", mediaID: "source-image" }
  card.taskLinks = ["source-success", "old-failed"].map((generationID) => ({
    generationID,
    submissionID: crypto.randomUUID(),
    visible: true,
    snapshot: { prompt: "原始提示词", settings: { ...card.draft.settings }, references: [] },
  }))
  const value = await setup({ document: { ...emptyBoard(), cards: [card] } })
  try {
    expect(button(value.container, "重新生成").disabled).toBe(false)
    expect(value.container.querySelector(".studio-board-card footer")?.classList.contains("empty")).toBe(false)
    button(value.container, "查看结果 1").click()
    button(value.container, "全屏查看").click()
    button(value.container, "选择当前图片").click()
    expect(value.container.querySelector(".studio-fullscreen-image")).not.toBeNull()
    expect(value.container.textContent).toContain("原任务失败原因")
    button(value.container, "关闭全屏").click()
    value.container.querySelector(".studio-board-results")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    button(value.container, "选择当前图片").click()
    await Bun.sleep(180)
    expect(value.container.querySelector(".studio-board-results")).toBeNull()
    expect(value.container.querySelector(".studio-board-card-media img")).not.toBeNull()
    expect(value.container.textContent).not.toContain("原任务失败原因")
    expect(value.container.querySelector(".studio-board-card-task-actions")).toBeNull()
    expect(value.container.querySelector(".studio-board-card footer")?.classList.contains("empty")).toBe(true)
    expect(value.rebootRequests).toHaveLength(0)
    expect(value.requests).toHaveLength(0)
    expect(value.stored.document.cards[0].currentGenerationID).toBe("old-failed")
  } finally {
    value.dispose()
  }
})

test.each((["image", "video"] as const).flatMap((kind) =>
  [1, 3].flatMap((count) => [false, true].map((cancelled) => [kind, count, cancelled] as const)),
))("%s history cover selection survives reopening with %s results, cancelled=%s", async (kind, count, cancelled) => {
  const card = newBoardCard("restore-history", kind)
  card.draft.prompt = "新的生成输入"
  card.currentGenerationID = "history-failure"
  card.cover = { generationID: "history-success", mediaID: "success-0" }
  card.preview = { ...card.cover }
  card.taskLinks = ["history-success", "history-failure"].map((generationID) => ({
    generationID, submissionID: crypto.randomUUID(), visible: true,
    snapshot: { prompt: card.draft.prompt, settings: card.draft.settings, references: [] },
  }))
  const results: Record<string, StudioGenerationResult> = {
    "history-failure": {
      id: "history-failure", status: "failed", taskId: "failed-task", provider: "internel", model: "seedream-5-pro",
      capability: kind === "image" ? "image.generate" : "video.generate", prompt: card.draft.prompt,
      aspectRatio: "1:1", createdAt: 2, images: [], rawStatus: cancelled ? "4" : undefined, error: "本次失败",
    },
    "history-success": {
      id: "history-success", status: "succeeded", provider: "internel", model: "seedream-5-pro",
      capability: kind === "image" ? "image.generate" : "video.generate", prompt: "成功任务",
      aspectRatio: "1:1", createdAt: 1,
      images: Array.from({ length: count }, (_, index) => ({ id: `success-${index}`, kind, url: `https://example.test/success-${index}` })),
    },
  }
  let value = await setup({ document: { ...emptyBoard(), cards: [card] }, results, accepted: true,
    acceptedResult: { ...results["history-failure"], id: "accepted-new", rawStatus: undefined, error: "下一次失败" } })
  try {
    expect(button(value.container, "重新生成").disabled).toBe(false)
    expect(value.container.querySelector(".studio-board-card footer.empty")).toBeNull()
    button(value.container, `查看结果 ${count}`).click()
    const choice = value.container.querySelectorAll<HTMLElement>(".studio-board-history-grid figure")[count - 1]
    if (kind === "image") button(choice, "选择当前图片").querySelector("img")!.click()
    if (kind === "video") choice.querySelector("video")!.click()
    await Bun.sleep(180)
    expect(value.container.querySelector(".studio-board-results")).toBeNull()
    expect(value.container.querySelector(".studio-board-card-task-actions")).toBeNull()
    expect(value.container.querySelector(".studio-board-card-task")).toBeNull()
    expect(value.container.querySelector(".studio-board-card footer")?.classList.contains("empty")).toBe(count === 1)
    if (count > 1) button(value.container, "保存").click()
    await Bun.sleep(40)
    expect(value.stored.document.cards[0].currentGenerationID).toBe("history-failure")
    expect(value.stored.document.cards[0].cover?.mediaID).toBe(`success-${count - 1}`)
    const saved = structuredClone(value.stored)
    const backupValue = localStorage.getItem("studio.board.backup:http://board.test:/test:test-board")!
    expect(JSON.parse(backupValue).historyCovers[card.id]).toEqual({
      generationID: "history-failure", cover: { generationID: "history-success", mediaID: `success-${count - 1}` },
    })
    value.dispose()
    value = await setup({ ...saved, results, backupValue, accepted: true,
      acceptedResult: { ...results["history-failure"], id: "accepted-new", rawStatus: undefined, error: "下一次失败" } })
    expect(value.container.querySelector(".studio-board-card-task-actions")).toBeNull()
    expect(value.container.querySelector(".studio-board-card-task")).toBeNull()
    expect(value.container.querySelector(".studio-board-card-media")?.querySelector(kind === "image" ? "img" : "video")?.getAttribute("src")).toContain(`success-${count - 1}`)
    const node = value.container.querySelector('[data-cell-id="restore-history"]')!
    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    button(value.container, "发送新任务").click()
    await Bun.sleep(50)
    expect(value.requests).toHaveLength(1)
    expect(value.stored.document.cards[0].currentGenerationID).toBe("accepted-new")
    expect(value.container.querySelector(".studio-board-card-task-reason")?.textContent).toBe("下一次失败")
    expect(button(value.container, "重新生成").disabled).toBe(false)
    expect(value.container.querySelector(".studio-board-card footer.empty")).toBeNull()
  } finally {
    value.dispose()
  }
})

test.each(["图片", "视频"])(
  "creating the first empty %s card saves and can reopen without generating",
  async (kind) => {
    const value = await setup({ fresh: true })
    const document = await (async () => {
      try {
        await Bun.sleep(550)
        expect(value.creations).toEqual([])
        expect(value.saves).toEqual([])
        button(value.container, `新建${kind}卡片`).click()
        await Bun.sleep(30)
        expect(value.creations).toHaveLength(1)
        expect(value.bindings).toEqual(["test-board"])
        expect(value.saves).toHaveLength(1)
        expect(value.stored.document.cards).toHaveLength(1)
        expect(value.stored.document.cards[0].draft.prompt).toBe("")
        expect(value.stored.document.cards[0].taskLinks).toEqual([])
        expect(value.stored.document.cards[0].kind).toBe(kind === "图片" ? "image" : "video")
        expect(value.requests).toEqual([])
        expect(localStorage.getItem("studio.board.backup:http://board.test:/test:new")).toBeNull()
        return structuredClone(value.stored.document)
      } finally {
        value.dispose()
      }
    })()
    const reopened = await setup({ document })
    try {
      expect(reopened.container.querySelectorAll(".x6-node")).toHaveLength(1)
      expect(reopened.stored.document).toEqual(document)
      expect(reopened.creations).toEqual([])
      expect(reopened.requests).toEqual([])
    } finally {
      reopened.dispose()
    }
  },
)

test.each([
  { entry: "sidebar", near: false },
  { entry: "sidebar", near: true },
  { entry: "menu", near: false },
  { entry: "menu", near: true },
])("$entry creation stays at its anchor and staggers near-identical positions=$near", async ({ entry, near }) => {
  const origin = { x: entry === "menu" ? 600 : 450, y: entry === "menu" ? 400 : 330 }
  const value = await setup({
    document: {
      ...emptyBoard(),
      cards: [newBoardCard("existing", "image", {
        x: origin.x + (near ? 5 : -100),
        y: origin.y + (near ? -4 : -80),
      })],
    },
  })
  try {
    value.container.querySelector<HTMLElement>(".studio-board")!.getBoundingClientRect =
      () => new DOMRect(100, 80, 1000, 800)
    for (const index of [0, 1, 2]) {
      if (entry === "menu") {
        value.container.querySelector(".x6-graph")!.dispatchEvent(new MouseEvent("dblclick", {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: 600,
          clientY: 400,
        }))
        button(value.container.querySelector<HTMLElement>('[role="menu"]')!, "图片生成").click()
      }
      if (entry === "sidebar") button(value.container, "新建图片卡片").click()
      await Bun.sleep(30)
      const card = value.stored.document.cards.at(-1)!
      expect(card.position).toEqual({
        x: origin.x + (index + Number(near)) * 24,
        y: origin.y + (index + Number(near)) * 24,
      })
      expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(1)
      expect(value.container.querySelector(".studio-board-card.selected")?.closest(".x6-node")?.getAttribute("data-cell-id"))
        .toBe(card.id)
      expect(value.container.querySelectorAll(".x6-node").item(value.stored.document.cards.length - 1)?.getAttribute("data-cell-id"))
        .toBe(card.id)
      expect(value.stored.document.viewport).toEqual({ x: 0, y: 0, zoom: 1 })
    }
    expect(value.requests).toHaveLength(0)
  } finally {
    value.dispose()
  }
})

test.each([{}, { ctrlKey: true }, { metaKey: true }])("canvas wheel pans on both axes or zooms continuously with Ctrl or Command with %j", async (modifier) => {
  const { Graph } = await import("@antv/x6")
  const addNode = spyOn(Graph.prototype, "addNode")
  const value = await setup({ document: { ...emptyBoard(), cards: [newBoardCard("a", "image", { x: 100, y: 100 })] } })
  try {
    const result = addNode.mock.results[0]
    if (result.type !== "return") throw new Error("Expected a real X6 node")
    const graph = result.value.model!.graph
    const canvas = value.container.querySelector(".studio-board-graph")!
    const node = value.container.querySelector('[data-cell-id="a"]')!
    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    const wheel = (deltaY: number, deltaMode = 0, deltaX = 0) => {
      const event = new WheelEvent("wheel", { deltaX, deltaY, deltaMode, bubbles: true, cancelable: true })
      // Happy DOM's WheelEvent omits its inherited MouseEvent fields.
      Object.defineProperties(event, {
        ctrlKey: { value: "ctrlKey" in modifier }, metaKey: { value: "metaKey" in modifier },
        clientX: { value: 320 }, clientY: { value: 240 },
      })
      canvas.dispatchEvent(event)
      return event
    }
    const position = graph.translate()
    const event = wheel(-8)
    await Bun.sleep(30)
    expect(event.defaultPrevented).toBe(true)
    if (!("ctrlKey" in modifier) && !("metaKey" in modifier)) {
      expect(graph.zoom()).toBe(1)
      expect(graph.translate()).toEqual({ tx: position.tx, ty: position.ty + 8 })
      wheel(20)
      expect(graph.translate()).toEqual({ tx: position.tx, ty: position.ty - 12 })
      expect(wheel(0, 0, 24).defaultPrevented).toBe(true)
      expect(graph.translate()).toEqual({ tx: position.tx - 24, ty: position.ty - 12 })
      wheel(0, 0, -48)
      expect(graph.translate()).toEqual({ tx: position.tx + 24, ty: position.ty - 12 })
      wheel(6, 0, 8)
      expect(graph.translate()).toEqual({ tx: position.tx + 16, ty: position.ty - 18 })
      wheel(-0.05, 0, 0.05)
      expect(graph.translate().tx).toBeCloseTo(position.tx + 15.95, 6)
      expect(graph.translate().ty).toBeCloseTo(position.ty - 17.95, 6)
      const before = graph.translate()
      expect(wheel(0).defaultPrevented).toBe(false)
      expect(graph.translate()).toEqual(before)
      graph.zoomTo(0.5)
      graph.translate(27, 42)
      wheel(2, 1, -3)
      expect(graph.translate()).toEqual({ tx: 75, ty: 10 })
      Object.defineProperties(value.container.querySelector(".studio-board")!, {
        clientWidth: { value: 800 }, clientHeight: { value: 600 },
      })
      wheel(-0.5, 2, 0.25)
      expect(graph.translate()).toEqual({ tx: -125, ty: 310 })
      expect(graph.zoom()).toBe(0.5)
      expect(graph.getCellById("a")?.getBBox().topLeft.toJSON()).toEqual({ x: 100, y: 100 })
      expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(1)
      return
    }
    expect(graph.zoom()).toBeGreaterThan(1)
    expect(graph.zoom()).toBeLessThan(1.11)
    const first = graph.zoom()
    const before = graph.translate()
    expect(wheel(0, 0, 40).defaultPrevented).toBe(false)
    await Bun.sleep(30)
    expect(graph.zoom()).toBe(first)
    expect(graph.translate()).toEqual(before)
    wheel(-8)
    await Bun.sleep(30)
    expect(graph.zoom()).toBeGreaterThan(first)
    wheel(8)
    await Bun.sleep(30)
    expect(graph.zoom()).toBeCloseTo(first, 6)
    graph.zoomTo(29.99)
    wheel(-600)
    await Bun.sleep(30)
    expect(graph.zoom()).toBe(30)
    graph.zoomTo(0.0201)
    wheel(600)
    await Bun.sleep(30)
    expect(graph.zoom()).toBe(0.02)
    expect(graph.getCellById("a")?.getBBox().topLeft.toJSON()).toEqual({ x: 100, y: 100 })
    expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(1)
  } finally {
    value.dispose()
    addNode.mockRestore()
  }
})

test("zoom controls expose presets and fit, close accessibly and omit unsupported shortcut hints", async () => {
  const { Graph } = await import("@antv/x6")
  const addNode = spyOn(Graph.prototype, "addNode")
  const value = await setup({ document: { ...emptyBoard(), cards: [
    newBoardCard("a", "image", { x: 100, y: 100 }), newBoardCard("b", "image", { x: 6000, y: 100 }),
  ] } })
  try {
    const result = addNode.mock.results[0]
    if (result.type !== "return") throw new Error("Expected a real X6 node")
    const graph = result.value.model!.graph
    graph.resize(1000, 800)
    const board = value.container.querySelector<HTMLElement>(".studio-board")!
    const trigger = button(value.container, "缩放选项")
    expect(trigger.textContent).toBe("100%")
    expect(value.container.querySelectorAll(".studio-board-zoom-controls button")).toHaveLength(3)
    expect(button(value.container, "小地图").closest(".studio-board-zoom")).toBe(value.container.querySelector(".studio-board-zoom"))
    trigger.click()
    const menu = value.container.querySelector<HTMLElement>('[aria-label="画布缩放选项"]')!
    expect(menu.querySelectorAll('[role="menuitem"]')).toHaveLength(6)
    expect(menu.querySelectorAll("kbd")).toHaveLength(2)
    expect(button(menu, "显示画布所有元素").querySelector("kbd")).toBeNull()
    expect(button(menu, "缩放至100%").querySelector("kbd")).toBeNull()
    button(menu, "缩放至50%").click()
    expect(graph.zoom()).toBe(0.5)
    await Bun.sleep(30)
    expect(trigger.textContent).toBe("50%")
    expect(trigger.getAttribute("aria-expanded")).toBe("false")
    expect(document.activeElement).toBe(trigger)
    trigger.click()
    button(value.container, "缩放至200%").click()
    expect(graph.zoom()).toBe(2)
    trigger.click()
    button(value.container, "缩放至100%").click()
    expect(graph.zoom()).toBe(1)
    trigger.click()
    button(value.container, "显示画布所有元素").click()
    expect(graph.zoom()).toBeLessThan(1)
    expect(graph.zoom()).toBeGreaterThanOrEqual(0.02)
    graph.zoomTo(1)
    board.dispatchEvent(new KeyboardEvent("keydown", { key: "+", ctrlKey: true, bubbles: true, cancelable: true }))
    expect(graph.zoom()).toBeCloseTo(1.25)
    board.dispatchEvent(new KeyboardEvent("keydown", { key: "-", metaKey: true, bubbles: true, cancelable: true }))
    expect(graph.zoom()).toBeCloseTo(1)
    graph.zoomTo(2)
    board.dispatchEvent(new KeyboardEvent("keydown", { key: "1", ctrlKey: true, bubbles: true }))
    board.dispatchEvent(new KeyboardEvent("keydown", { key: "!", shiftKey: true, bubbles: true }))
    expect(graph.zoom()).toBe(2)
    trigger.click()
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }))
    expect(document.activeElement?.getAttribute("role")).toBe("menuitem")
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    expect(trigger.getAttribute("aria-expanded")).toBe("false")
    expect(document.activeElement).toBe(trigger)
    trigger.click()
    value.container.querySelector(".studio-board-graph")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }))
    expect(trigger.getAttribute("aria-expanded")).toBe("false")
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    graph.zoomTo(0.02)
    await Bun.sleep(30)
    expect(button(value.container, "缩小画布").disabled).toBe(true)
    graph.zoomTo(30)
    await Bun.sleep(30)
    expect(button(value.container, "放大画布").disabled).toBe(true)
  } finally {
    value.dispose()
    addNode.mockRestore()
  }
})

test("board tools switch tools from the operation menu and ignore shortcuts while typing", async () => {
  const value = await setup()
  try {
    const board = value.container.querySelector<HTMLElement>(".studio-board")!
    expect(value.container.querySelectorAll(".studio-board-tools > button")).toHaveLength(5)
    expect(button(value.container, "素材库").disabled).toBe(false)
    expect(button(value.container, "上传素材").disabled).toBe(false)
    expect(board.dataset.tool).toBe("select")
    const trigger = button(value.container, "操作工具")
    trigger.click()
    await Bun.sleep(0)
    expect(value.container.querySelector('[aria-label="操作工具选项"]')).not.toBeNull()
    expect(board.dataset.tool).toBe("select")
    button(value.container, "平移画布").click()
    await Bun.sleep(0)
    expect(value.container.querySelector('[aria-label="操作工具选项"]')).toBeNull()
    expect(board.dataset.tool).toBe("pan")
    expect(trigger.querySelector("img")?.getAttribute("src")).toBe("/studio/board-tool-pan.svg")
    trigger.click()
    button(value.container, "选择").click()
    await Bun.sleep(0)
    expect(board.dataset.tool).toBe("select")
    button(value.container, "新建图片卡片").click()
    const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    prompt.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }))
    board.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", ctrlKey: true, bubbles: true }))
    board.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", isComposing: true, bubbles: true }))
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }))
    expect(board.dataset.tool).toBe("select")
    ;["v", "V", "h", "H"].forEach((key) => board.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })))
    expect(board.dataset.tool).toBe("select")
    board.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }))
    expect(board.dataset.tool).toBe("pan")
    expect(trigger.querySelector("img")?.getAttribute("src")).toBe("/studio/board-tool-pan.svg")
    document.dispatchEvent(new KeyboardEvent("keyup", { key: " ", code: "Space", bubbles: true }))
    expect(board.dataset.tool).toBe("select")
    expect(trigger.querySelector("img")?.getAttribute("src")).toBe("/studio/board-tool-select.svg")
    button(value.container, "新建视频卡片").click()
    expect(board.dataset.tool).toBe("select")
    await Bun.sleep(30)
    expect(value.container.querySelectorAll(".studio-board-card-video")).toHaveLength(1)
    trigger.click()
    expect(value.container.querySelector('[aria-label="操作工具选项"]')).not.toBeNull()
    expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(1)
    board.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    expect(value.container.querySelector('[aria-label="操作工具选项"]')).toBeNull()
    expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(1)
  } finally {
    value.dispose()
  }
})

test.each([{ demo: true }, { video: false }])("board tools retain a disabled video entry with %j", async (options) => {
  const value = await setup(options)
  try {
    expect(value.container.querySelectorAll(".studio-board-tools > button")).toHaveLength(5)
    expect(button(value.container, "新建视频卡片").disabled).toBe(true)
    button(value.container, "新建视频卡片").click()
    expect(value.container.querySelectorAll(".studio-board-card-video")).toHaveLength(0)
  } finally {
    value.dispose()
  }
})

test.each(["blank", "node", "port", "edge", "middle"])(
  "board pan gestures on %s move only the viewport",
  async (target) => {
    const { Graph } = await import("@antv/x6")
    const addNode = spyOn(Graph.prototype, "addNode")
    const value = await setup({
      document: {
        ...emptyBoard(),
        cards: [newBoardCard("a", "image", { x: 100, y: 100 }), newBoardCard("b", "image", { x: 600, y: 100 })],
        draftEdges: [{ id: "a-b", sourceID: "a", targetID: "b", role: "reference" }],
      },
    })
    try {
      const result = addNode.mock.results[0]
      if (result.type !== "return") throw new Error("Expected a real X6 node")
      const graph = result.value.model!.graph
      const board = value.container.querySelector<HTMLElement>(".studio-board")!
      const node = value.container.querySelector('[data-cell-id="a"]')!
      node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
      const element =
        target === "blank"
          ? value.container.querySelector(".studio-board-graph")!
          : target === "port"
            ? node.querySelector('[port="output"]')!
            : target === "edge"
              ? value.container.querySelector('[data-cell-id="a-b"]')!
              : node
      if (target !== "middle") board.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }))
      const button = target === "middle" ? 1 : 0
      element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button, clientX: 40, clientY: 40 }))
      element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button, clientX: 40, clientY: 40 }))
      expect(board.dataset.tool).toBe("pan")
      expect(board.hasAttribute("data-grabbing")).toBe(target === "middle")
      expect(value.container.querySelector(".studio-board-tool-current img")?.getAttribute("src")).toBe("/studio/board-tool-pan.svg")
      expect(graph.findViewByCell("a")?.can("nodeMovable")).toBe(false)
      expect(graph.findViewByCell("a")?.can("magnetConnectable")).toBe(false)
      document.body.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, button, clientX: 100, clientY: 90 }))
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button, clientX: 100, clientY: 90 }))
      document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button, clientX: 100, clientY: 90 }))
      expect(graph.translate()).toEqual({ tx: 60, ty: 50 })
      expect(graph.getCellById("a")?.getBBox().topLeft.toJSON()).toEqual({ x: 100, y: 100 })
      expect(
        value.container.querySelector(".studio-board-card.selected")?.closest(".x6-node")?.getAttribute("data-cell-id"),
      ).toBe("a")
      expect(graph.getEdges()).toHaveLength(1)
      expect(value.container.querySelector(".studio-board-marquee")).toBeNull()
      expect(board.dataset.tool).toBe(target === "middle" ? "select" : "pan")
      expect(board.hasAttribute("data-grabbing")).toBe(false)
      element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button, clientX: 100, clientY: 90 }))
      element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button, clientX: 100, clientY: 90 }))
      document.body.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, button, clientX: 120, clientY: 110 }))
      document.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, button }))
      document.body.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, button, clientX: 150, clientY: 140 }))
      expect(graph.translate()).toEqual({ tx: 80, ty: 70 })
      expect(board.dataset.tool).toBe("select")
      expect(graph.options.panning.eventTypes).toEqual(["mouseWheelDown"])
      expect(graph.findViewByCell("a")?.can("nodeMovable")).toBe(false)
    } finally {
      value.dispose()
      addNode.mockRestore()
    }
  },
)

test.each(["keyup", "pointercancel", "blur"])(
  "holding Space pans until %s, preserves selection and stops the active drag on release",
  async (end) => {
    const { Graph } = await import("@antv/x6")
    const addNode = spyOn(Graph.prototype, "addNode")
    const value = await setup({ document: { ...emptyBoard(), cards: [newBoardCard("a", "image", { x: 100, y: 100 })] } })
    const outside = document.createElement("input")
    document.body.append(outside)
    try {
      const result = addNode.mock.results[0]
      if (result.type !== "return") throw new Error("Expected a real X6 node")
      const graph = result.value.model!.graph
      const board = value.container.querySelector<HTMLElement>(".studio-board")!
      const node = value.container.querySelector('[data-cell-id="a"]')!
      node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
      const space = new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true, cancelable: true })
      board.dispatchEvent(space)
      expect(space.defaultPrevented).toBe(true)
      expect(board.dataset.tool).toBe("pan")
      node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 40, clientY: 40 }))
      node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 40, clientY: 40 }))
      board.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", repeat: true, bubbles: true }))
      document.body.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, button: 0, clientX: 100, clientY: 90 }))
      expect(graph.translate()).toEqual({ tx: 60, ty: 50 })
      if (end === "keyup") {
        outside.focus()
        outside.dispatchEvent(new KeyboardEvent("keyup", { key: " ", code: "Space", bubbles: true }))
      }
      if (end === "pointercancel") document.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }))
      if (end === "blur") window.dispatchEvent(new Event("blur"))
      expect(board.dataset.tool).toBe("select")
      expect(board.hasAttribute("data-grabbing")).toBe(false)
      expect(graph.options.panning.eventTypes).toEqual(["mouseWheelDown"])
      document.body.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, button: 0, clientX: 150, clientY: 140 }))
      expect(graph.translate()).toEqual({ tx: 60, ty: 50 })
      expect(graph.getCellById("a")?.getBBox().topLeft.toJSON()).toEqual({ x: 100, y: 100 })
      expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(1)
      expect(value.container.querySelector(".studio-board-marquee")).toBeNull()
    } finally {
      outside.remove()
      value.dispose()
      addNode.mockRestore()
    }
  },
)

test.each([
  { first: "middle", release: "middle" },
  { first: "middle", release: "space" },
  { first: "space", release: "middle" },
  { first: "space", release: "space" },
])("overlapping middle and Space holds start with $first and keep panning after releasing $release", async (order) => {
  const value = await setup()
  try {
    const board = value.container.querySelector<HTMLElement>(".studio-board")!
    const canvas = value.container.querySelector(".studio-board-graph")!
    const middle = () => canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 1 }))
    const space = () => board.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }))
    if (order.first === "middle") { middle(); space() }
    if (order.first === "space") { space(); middle() }
    expect(board.dataset.tool).toBe("pan")
    expect(board.hasAttribute("data-grabbing")).toBe(true)
    if (order.release === "middle") {
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 1 }))
      expect(board.hasAttribute("data-grabbing")).toBe(false)
      expect(board.dataset.tool).toBe("pan")
      document.dispatchEvent(new KeyboardEvent("keyup", { key: " ", code: "Space", bubbles: true }))
    }
    if (order.release === "space") {
      document.dispatchEvent(new KeyboardEvent("keyup", { key: " ", code: "Space", bubbles: true }))
      expect(board.hasAttribute("data-grabbing")).toBe(true)
      expect(board.dataset.tool).toBe("pan")
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 1 }))
    }
    expect(board.dataset.tool).toBe("select")
    expect(board.hasAttribute("data-grabbing")).toBe(false)
    expect(value.container.querySelector(".studio-board-tool-current img")?.getAttribute("src")).toBe("/studio/board-tool-select.svg")
  } finally { value.dispose() }
})

test.each(["space", "middle"])("holding %s is temporary and keeps the pan tool chosen from the operation menu", async (hold) => {
  const value = await setup()
  try {
    const board = value.container.querySelector<HTMLElement>(".studio-board")!
    const canvas = value.container.querySelector(".studio-board-graph")!
    button(value.container, "操作工具").click()
    button(value.container, "平移画布").click()
    expect(board.dataset.tool).toBe("pan")
    if (hold === "space") board.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }))
    else canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 1 }))
    expect(board.dataset.tool).toBe("pan")
    if (hold === "space") document.dispatchEvent(new KeyboardEvent("keyup", { key: " ", code: "Space", bubbles: true }))
    else document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 1 }))
    expect(board.dataset.tool).toBe("pan")
    expect(value.container.querySelector(".studio-board-tool-current img")?.getAttribute("src")).toBe("/studio/board-tool-pan.svg")
  } finally { value.dispose() }
})

test.each(["pointerup", "pointercancel", "blur"])(
  "board selection marquee cleans up on %s without enabling left panning",
  async (end) => {
    const value = await setup({
      document: { ...emptyBoard(), cards: [newBoardCard("a", "image", { x: 100, y: 100 })] },
    })
    try {
      const canvas = value.container.querySelector(".studio-board-graph")!
      canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 80, clientY: 80 }))
      document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 450, clientY: 460 }))
      expect(value.container.querySelector(".studio-board-marquee")).not.toBeNull()
      if (end === "blur") window.dispatchEvent(new Event(end))
      if (end !== "blur") document.dispatchEvent(new PointerEvent(end, { bubbles: true }))
      await Bun.sleep(10)
      expect(value.container.querySelector(".studio-board-marquee")).toBeNull()
      expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(end === "pointerup" ? 1 : 0)
      expect(value.container.querySelector<HTMLElement>(".studio-board")?.dataset.tool).toBe("select")
      canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 80, clientY: 80 }))
      document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 450, clientY: 460 }))
      expect(value.container.querySelector(".studio-board-marquee")).not.toBeNull()
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }))
    } finally {
      value.dispose()
    }
  },
)

test("board selection preserves native blank clicks, additive marquee and Escape cancellation", async () => {
  const value = await setup({
    document: {
      ...emptyBoard(),
      cards: [newBoardCard("a", "image", { x: 100, y: 100 }), newBoardCard("b", "image", { x: 600, y: 100 })],
    },
  })
  try {
    const canvas = value.container.querySelector(".studio-board-graph")!
    const board = value.container.querySelector<HTMLElement>(".studio-board")!
    const node = value.container.querySelector('[data-cell-id="a"]')!
    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(1)
    const down = new PointerEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: 950,
      clientY: 50,
    })
    canvas.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(false)
    canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 950, clientY: 50 }))
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    canvas.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0, clientX: 950, clientY: 50 }))
    expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(0)
    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    canvas.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0, shiftKey: true, clientX: 580, clientY: 80 }),
    )
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 930, clientY: 460 }))
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    await Bun.sleep(10)
    expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(2)
    canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 580, clientY: 80 }))
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 930, clientY: 460 }))
    board.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 940, clientY: 470 }))
    expect(value.container.querySelector(".studio-board-marquee")).toBeNull()
    expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(0)
  } finally {
    value.dispose()
  }
})

test("extracted card views keep one composer across selection, then dispose a removed card", async () => {
  const value = await setup()
  try {
    button(value.container, "新建图片卡片").click()
    button(value.container, "新建图片卡片").click()
    await Bun.sleep(30)
    const first = value.container.querySelectorAll(".x6-node")[0]
    const article = first.querySelector("article")!
    expect(first.querySelector("foreignObject")?.getAttribute("width")).toBe("300")
    expect(first.querySelector("foreignObject")?.getAttribute("height")).toBe("300")
    expect(first.querySelector(".x6-port-input")?.getAttribute("transform")).toBe("matrix(1,0,0,1,-21,150)")
    const selectCard = (title: string) => {
      const node = Array.from(value.container.querySelectorAll(".studio-board-card"))
        .find((card) => card.getAttribute("aria-label") === title)!
        .closest(".x6-node")!
      node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    }
    const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    setPrompt(prompt, "第二张卡片的草稿")
    prompt.dispatchEvent(new Event("input", { bubbles: true }))
    first.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }))
    expect(promptText(value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt"))).toBe("第二张卡片的草稿")
    expect(value.container.querySelectorAll(".studio-board-composer")).toHaveLength(1)
    selectCard("图片 01")
    expect(promptText(value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt"))).toBe("")
    button(value.container, "图片设置").click()
    expect(value.container.querySelectorAll(".studio-image-settings-menu")).toHaveLength(1)
    button(value.container, "自定义").click()
    const width = value.container.querySelector<HTMLInputElement>('input[placeholder="宽"]')!
    const height = value.container.querySelector<HTMLInputElement>('input[placeholder="高"]')!
    width.value = "2100"
    width.dispatchEvent(new Event("input", { bubbles: true }))
    height.value = "2100"
    height.dispatchEvent(new Event("input", { bubbles: true }))
    selectCard("图片 02")
    expect(promptText(value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt"))).toBe("第二张卡片的草稿")
    selectCard("图片 01")
    button(value.container, "图片设置").click()
    expect(value.container.querySelector<HTMLInputElement>('input[placeholder="宽"]')?.value).toBe("2100")
    expect(value.container.querySelector<HTMLInputElement>('input[placeholder="高"]')?.value).toBe("2100")
    article.querySelector<HTMLButtonElement>("footer button")!.click()
    expect(value.container.querySelector(".studio-board-results")?.textContent).toContain("暂无成功结果")
    button(value.container, "关闭历史记录").click()
    const removedID = value.stored.document.cards[0].id
    button(value.container, "移除图片 01").click()
    expect(article.isConnected).toBe(false)
    expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(1)
    expect(value.container.querySelectorAll(".studio-board-composer")).toHaveLength(0)
    expect(value.container.querySelector(".studio-image-settings-menu")).toBeNull()
    selectCard("图片 02")
    expect(value.container.querySelectorAll(".studio-board-composer")).toHaveLength(1)
    expect(promptText(value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt"))).toBe("第二张卡片的草稿")
    await Bun.sleep(550)
    expect(value.stored.document.cards).toHaveLength(1)
    expect(value.stored.document.cards[0].draft.prompt).toBe("第二张卡片的草稿")
    expect(value.stored.document.removedCardIDs).toContain(removedID)
  } finally {
    value.dispose()
  }
})

test("adding cards saves immediately while prompt edits remain debounced", async () => {
  const value = await setup({ fresh: true })
  try {
    button(value.container, "新建图片卡片").click()
    await Bun.sleep(30)
    button(value.container, "新建图片卡片").click()
    await Bun.sleep(30)
    expect(value.saves).toHaveLength(2)
    expect(value.stored.document.cards).toHaveLength(2)
    const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    setPrompt(prompt, "连续编辑的第一段")
    prompt.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(250)
    setPrompt(prompt, "连续编辑的最终内容")
    prompt.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(300)
    expect(value.saves).toHaveLength(2)
    await Bun.sleep(250)
    expect(value.saves).toHaveLength(3)
    expect(value.stored.document.cards[1].draft.prompt).toBe("连续编辑的最终内容")
    expect(value.creations).toHaveLength(1)
    expect(value.requests).toEqual([])
  } finally {
    value.dispose()
  }
})

test("edits made while the first board write is in flight are saved after it finishes", async () => {
  const response = Promise.withResolvers<void>()
  const value = await setup({ fresh: true, saveResponse: response.promise })
  try {
    button(value.container, "新建图片卡片").click()
    await Bun.sleep(30)
    const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    setPrompt(prompt, "保存请求期间的修改")
    prompt.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(550)
    expect(value.saves).toEqual([])
    response.resolve()
    await Bun.sleep(30)
    expect(value.saves).toHaveLength(1)
    expect(value.stored.document.cards[0].draft.prompt).toBe("")
    expect(value.container.querySelector(".studio-board-save")?.textContent).toContain("未保存")
    await Bun.sleep(550)
    expect(value.saves).toHaveLength(2)
    expect(value.stored.document.cards[0].draft.prompt).toBe("保存请求期间的修改")
    expect(value.container.querySelector(".studio-board-save")?.textContent).toContain("已保存")
    expect(value.creations).toHaveLength(1)
  } finally {
    response.resolve()
    value.dispose()
  }
})

test("restoring a temporary card draft starts autosave without requiring another card or a generation", async () => {
  const confirm = spyOn(window, "confirm").mockReturnValue(true)
  const value = await setup({
    fresh: true,
    backup: true,
    document: { ...emptyBoard(), cards: [newBoardCard("draft-card", "image")] },
  })
  try {
    await Bun.sleep(600)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(value.creations).toHaveLength(1)
    expect(value.saves).toHaveLength(1)
    expect(value.stored.document.cards[0].id).toBe("draft-card")
    expect(value.stored.document.cards[0].draft.prompt).toBe("未保存的本地草稿")
    expect(value.requests).toEqual([])
  } finally {
    value.dispose()
    confirm.mockRestore()
  }
})

test("cards added and submitted during initial creation share one session and serialized saves", async () => {
  const creation = Promise.withResolvers<string | undefined>()
  const value = await setup({ fresh: true, accepted: true, createResponse: creation.promise })
  try {
    button(value.container, "新建图片卡片").click()
    await Bun.sleep(10)
    button(value.container, "新建图片卡片").click()
    const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    setPrompt(prompt, "会话创建期间编辑并生成")
    prompt.dispatchEvent(new Event("input", { bubbles: true }))
    button(value.container, "发送新任务").click()
    await Bun.sleep(10)
    expect(value.creations).toHaveLength(1)
    expect(value.saves).toEqual([])
    expect(value.requests).toEqual([])
    creation.resolve("test-board")
    await Bun.sleep(30)
    expect(value.creations).toHaveLength(1)
    expect(value.bindings).toEqual(["test-board"])
    expect(value.requests).toHaveLength(1)
    expect(value.stored.document.cards).toHaveLength(2)
    expect(value.stored.document.cards[1].draft.prompt).toBe("会话创建期间编辑并生成")
    expect(value.requests[0].board.cardID).toBe(value.stored.document.cards[1].id)
    expect(value.saves.map((save) => save.revision)).toEqual([0, 1, 2])
    expect(value.requests[0].board.revision).toBe(3)
  } finally {
    creation.resolve("test-board")
    value.dispose()
  }
})

test.each(["creation", "save"])(
  "a failed first %s preserves the card backup and supports explicit retry",
  async (failure) => {
    const value = await setup({
      fresh: true,
      creationFailures: failure === "creation" ? 1 : 0,
      saveFailures: failure === "save" ? 1 : 0,
    })
    try {
      button(value.container, "新建图片卡片").click()
      await Bun.sleep(600)
      expect(value.container.textContent).toContain(failure === "creation" ? "创建画布会话失败" : "画板写入失败")
      expect(value.saves).toEqual([])
      expect(value.creations).toHaveLength(1)
      const key = `studio.board.backup:http://board.test:/test:${failure === "creation" ? "new" : "test-board"}`
      expect(JSON.parse(localStorage.getItem(key)!).document.cards).toHaveLength(1)
      button(value.container, "重试保存").click()
      await Bun.sleep(30)
      expect(value.saves).toHaveLength(1)
      expect(value.stored.document.cards).toHaveLength(1)
      expect(value.bindings).toEqual(["test-board"])
      expect(new Set(value.creations).size).toBe(1)
      expect(value.creations).toHaveLength(failure === "creation" ? 2 : 1)
      expect(value.requests).toEqual([])
    } finally {
      value.dispose()
    }
  },
)

test("adding demo cards stays in memory without creating or saving a session", async () => {
  const value = await setup({ fresh: true, demo: true })
  try {
    button(value.container, "新建图片卡片").click()
    await Bun.sleep(600)
    expect(value.container.querySelectorAll(".x6-node")).toHaveLength(1)
    expect(value.creations).toEqual([])
    expect(value.saves).toEqual([])
    expect(value.requests).toEqual([])
    expect(localStorage.getItem("studio.board.backup:http://board.test:/test:new")).toBeNull()
  } finally {
    value.dispose()
  }
})

test.each(["最多支持同时进行3个生成任务", "当前账号不可用"])("canvas submissions remain independent when a provider rejects a card: %s", async (error) => {
  const gate = Promise.withResolvers<void>()
  const cards = [newBoardCard("parallel-first", "image"), newBoardCard("parallel-second", "image")]
  cards.forEach((card, index) => {
    card.title = `并行卡片 ${index + 1}`
    card.draft.prompt = `任务 ${index + 1}`
    card.position = { x: index * 500, y: 0 }
  })
  const results: StudioGenerationResult[] = cards.map((card, index) => ({
    id: `parallel-generation-${index}`, status: index === 0 ? "running" : "create_failed",
    capability: "image.generate", provider: "internel", model: "seedream-5-pro",
    prompt: card.draft.prompt, aspectRatio: "1:1", images: [], error: index === 1 ? error : undefined, createdAt: 1,
  }))
  const value = await setup({ document: { ...emptyBoard(), cards }, accepted: true, acceptedResults: results, acceptResponse: gate.promise })
  const select = (title: string) => {
    const node = Array.from(value.container.querySelectorAll(".studio-board-card"))
      .find((card) => card.getAttribute("aria-label") === title)!.closest(".x6-node")!
    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
  }
  try {
    select(cards[0].title)
    const send = button(value.container, "发送新任务")
    send.click()
    send.click()
    await Bun.sleep(30)
    expect(value.requests).toHaveLength(1)
    expect(button(value.container, "发送新任务").disabled).toBe(true)
    select(cards[1].title)
    const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    setPrompt(prompt, "提交第一张期间编辑第二张")
    prompt.dispatchEvent(new Event("input", { bubbles: true }))
    expect(button(value.container, "发送新任务").disabled).toBe(false)
    button(value.container, "发送新任务").click()
    button(value.container, "发送新任务").click()
    await Bun.sleep(10)
    expect(value.requests).toHaveLength(1)
    expect(button(value.container, "发送新任务").disabled).toBe(true)
    gate.resolve()
    await Bun.sleep(80)
    expect(value.requests).toHaveLength(2)
    expect(value.requests.map((request) => request.board.cardID)).toEqual(cards.map((card) => card.id))
    expect(value.requests[1].board.snapshot.prompt).toBe("提交第一张期间编辑第二张")
    expect(value.requests[1].board.revision).toBeGreaterThan(value.requests[0].board.revision)
    expect(value.stored.document.cards.map((card) => card.currentGenerationID)).toEqual(results.map((result) => result.id))
    const nodes = value.container.querySelectorAll(".studio-board-card")
    expect(nodes[0].textContent).not.toContain(error)
    expect(nodes[0].querySelector('button[aria-label="取消生成"]')).not.toBeNull()
    expect(nodes[1].querySelector(".studio-board-card-task-reason")?.textContent).toBe(error)
    expect(button(value.container, "发送新任务").disabled).toBe(false)
    select(cards[0].title)
    expect(button(value.container, "发送新任务").disabled).toBe(true)
  } finally {
    gate.resolve()
    value.dispose()
  }
  const restored = await setup({ document: value.stored.document, revision: value.stored.revision,
    results: Object.fromEntries(results.map((result) => [result.id, result])) })
  try {
    expect(restored.container.querySelectorAll(".studio-board-card")[1].querySelector(".studio-board-card-task-reason")?.textContent).toBe(error)
    expect(restored.container.querySelectorAll(".studio-board-card")[0].querySelector('button[aria-label="取消生成"]')).not.toBeNull()
  } finally {
    restored.dispose()
  }
})

test.each(["creating", "queued", "running", "abnormal"] as const)("a %s canvas card does not disable another card's send or reboot", async (status) => {
  const card = newBoardCard("active-card", "image")
  card.draft.prompt = "活动任务"
  card.currentGenerationID = "active-task"
  card.taskLinks = [{ generationID: "active-task", submissionID: "active-submission", visible: true,
    snapshot: { prompt: card.draft.prompt, settings: card.draft.settings, references: [] } }]
  const value = await setup({ failure: true, document: { ...emptyBoard(), cards: [card] }, results: {
    "active-task": { id: "active-task", status, capability: "image.generate", provider: "internel", model: "seedream-5-pro", prompt: card.draft.prompt, aspectRatio: "1:1", images: [], createdAt: 1 },
  } })
  try {
    expect(button(value.container, "重新生成").disabled).toBe(false)
    const nodes = value.container.querySelectorAll(".x6-node")
    nodes[1].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    expect(button(value.container, "发送新任务").disabled).toBe(false)
    button(value.container, "重新生成").click()
    await Bun.sleep(30)
    expect(value.rebootRequests).toHaveLength(1)
    const active = value.container.querySelector('[data-cell-id="active-card"]')!
    active.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    active.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    expect(button(value.container, "发送新任务").disabled).toBe(true)
  } finally {
    value.dispose()
  }
})

test.each(["network", "readback", "reboot"] as const)("a card with %s uncertainty does not block another card's saved submission", async (kind) => {
  const options: NonNullable<Parameters<typeof setup>[0]> = {
    failure: true, accepted: kind !== "network", acceptedRunning: true,
    reject: kind === "network" ? "network" : undefined,
    readbackFailures: kind === "readback" ? 1 : 0, reboot: kind === "reboot",
  }
  const value = await setup(options)
  try {
    if (kind !== "reboot") {
      const first = value.container.querySelector(".x6-node")!
      first.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      first.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
      button(value.container, "发送新任务").click()
      await Bun.sleep(30)
    }
    expect(value.container.textContent).toContain("请求结果待核对")
    options.reject = undefined
    options.accepted = true
    options.acceptedResults = Array.from({ length: 2 }, (_, index) => ({
      id: index === 0 && kind !== "reboot" ? "accepted-new" : "other-generation",
      status: "running", capability: "image.generate", provider: "internel", model: "seedream-5-pro",
      prompt: "其他卡片生成", aspectRatio: "1:1", images: [], createdAt: 1,
    }))
    button(value.container, "新建图片卡片").click()
    const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    setPrompt(prompt, "其他卡片生成")
    prompt.dispatchEvent(new Event("input", { bubbles: true }))
    expect(button(value.container, "发送新任务").disabled).toBe(false)
    button(value.container, "发送新任务").click()
    await Bun.sleep(80)
    expect(value.requests).toHaveLength(kind === "reboot" ? 1 : 2)
    expect(value.stored.document.cards[1].currentGenerationID).toBe("other-generation")
    expect(value.container.querySelectorAll(".studio-board-card")[0].textContent).toContain("请求结果待核对")
    expect(value.container.textContent).not.toContain("画板已被其他窗口更新")
    if (kind === "readback") {
      button(value.container, "刷新状态").click()
      await Bun.sleep(30)
      expect(value.requests).toHaveLength(3)
      expect(value.requests[2]).toEqual(value.requests[0])
      expect(value.container.textContent).not.toContain("请求结果待核对")
      expect(value.container.textContent).not.toContain("画板已被其他窗口更新")
    }
  } finally {
    value.dispose()
  }
})

test("another card's uncertain attachment synchronization still rejects unrelated remote edits", async () => {
  const value = await setup({ failure: true, accepted: true, readbackFailures: 1, concurrent: true })
  try {
    const first = value.container.querySelector(".x6-node")!
    first.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    first.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    button(value.container, "发送新任务").click()
    await Bun.sleep(30)
    button(value.container, "新建图片卡片").click()
    const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    setPrompt(prompt, "不能覆盖的本地草稿")
    prompt.dispatchEvent(new Event("input", { bubbles: true }))
    button(value.container, "发送新任务").click()
    await Bun.sleep(50)
    expect(value.requests).toHaveLength(1)
    expect(value.stored.document.cards).toHaveLength(1)
    expect(value.stored.document.cards[0].draft.prompt).toBe("其他窗口的提示词")
    expect(value.container.textContent).toContain("画板已被其他窗口更新")
    expect(promptText(value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt"))).toBe("不能覆盖的本地草稿")
  } finally {
    value.dispose()
  }
})

test("sending closes the actual settings popup and commits custom dimensions and user identity", async () => {
  const value = await setup()
  try {
    button(value.container, "新建图片卡片").click()
    const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    setPrompt(prompt, "自定义尺寸")
    prompt.dispatchEvent(new Event("input", { bubbles: true }))
    button(value.container, "图片设置").click()
    button(value.container, "自定义").click()
    const width = value.container.querySelector<HTMLInputElement>('input[placeholder="宽"]')!
    const height = value.container.querySelector<HTMLInputElement>('input[placeholder="高"]')!
    width.value = "2100"
    width.dispatchEvent(new Event("input", { bubbles: true }))
    height.value = "2100"
    height.dispatchEvent(new Event("input", { bubbles: true }))
    button(value.container, "发送新任务").click()
    await Bun.sleep(30)
    expect(value.requests).toHaveLength(1)
    expect(value.requests[0].extra?.userIdx).toBe("current-user")
    expect(value.requests[0].board.snapshot.settings).toMatchObject({ isCustom: true, width: 2100, height: 2100 })
    expect(value.container.querySelector('[role="dialog"]')).toBeNull()
    expect(button(value.container, "发送新任务").disabled).toBe(false)
  } finally {
    value.dispose()
  }
})

test.each([400, 409, "save"] as const)(
  "a definitive %s rejection restores the failed task and reboot action",
  async (reject) => {
    const value = await setup({ failure: true, reject })
    try {
      value.container
        .querySelector(".x6-node")!
        .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      expect(value.container.textContent).toContain("原任务失败原因")
      button(value.container, "发送新任务").click()
      await Bun.sleep(30)
      expect(value.requests).toHaveLength(reject === "save" ? 0 : 1)
      expect(value.container.textContent).toContain("原任务失败原因")
      expect(button(value.container, "重新生成").disabled).toBe(false)
      expect(value.container.textContent).not.toContain("请求结果待核对")
      expect(value.stored.document.cards[0].taskLinks[0].visible).toBe(true)
      expect(
        JSON.parse(localStorage.getItem("studio.board.backup:http://board.test:/test:test-board")!).suppressed,
      ).not.toContain("old-failed")
    } finally {
      value.dispose()
    }
  },
)

test("an uncertain submission keeps the old failure suppressed and requires reconciliation", async () => {
  const value = await setup({ failure: true, reject: "network" })
  try {
    value.container.querySelector(".x6-node")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    button(value.container, "发送新任务").click()
    await Bun.sleep(30)
    expect(value.requests).toHaveLength(1)
    expect(value.container.textContent).toContain("请求结果待核对")
    expect(value.container.textContent).not.toContain("原任务失败原因")
    expect(button(value.container, "发送新任务").disabled).toBe(true)
    expect(button(value.container, "刷新状态").disabled).toBe(false)
  } finally {
    value.dispose()
  }
})

test("video-only permission exposes separate frame uploads and submits them without an image mention entry", async () => {
  const value = await setup({ seedream: false })
  const waitForUpload = async (label: string) => {
    const deadline = Date.now() + 2000
    while (!value.container.querySelector(`button[aria-label="${label}"]:not(:disabled)`) && Date.now() < deadline) await Bun.sleep(10)
  }
  try {
    button(value.container, "新建视频卡片").click()
    expect(value.container.querySelector(".studio-composer-icon-at")).toBeNull()
    expect(button(value.container, "上传尾帧").disabled).toBe(false)
    button(value.container, "上传首帧").click()
    const input = value.container.querySelector<HTMLInputElement>('input[type="file"]')!
    const transfer = new DataTransfer()
    transfer.items.add(new File(["frame"], "frame.png", { type: "image/png" }))
    input.files = transfer.files
    input.dispatchEvent(new Event("change", { bubbles: true }))
    await waitForUpload("替换首帧")
    expect(input.multiple).toBe(false)
    expect(button(value.container, "替换首帧").disabled).toBe(false)
    button(value.container, "上传尾帧").click()
    const last = new DataTransfer()
    last.items.add(new File(["last frame"], "last.png", { type: "image/png" }))
    input.files = last.files
    input.dispatchEvent(new Event("change", { bubbles: true }))
    await waitForUpload("替换尾帧")
    const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    setPrompt(prompt, "从首帧开始的视频")
    prompt.dispatchEvent(new Event("input", { bubbles: true }))
    button(value.container, "发送新任务").click()
    await Bun.sleep(30)
    expect(value.requests).toHaveLength(1)
    expect(value.requests[0].board.snapshot.references).toMatchObject([
      { role: "firstFrame", title: "frame.png" },
      { role: "lastFrame", title: "last.png" },
    ])
    expect(value.requests[0].board.snapshot.settings.videoMode).toBe("first_last_frame")
  } finally {
    value.dispose()
  }
})

test.each(["first-last-frame", "multi-reference"] as const)("video audio presets and submission use the selected %s card", async (videoInputMode) => {
  const card = newBoardCard("audio-video", "video")
  card.draft.prompt = "雨夜。"
  card.draft.settings.videoInputMode = videoInputMode
  const other = newBoardCard("other-video", "video", { x: 500, y: 100 })
  const [badge, setBadge] = createStore({ show: true })
  const value = await setup({
    document: { ...emptyBoard(), cards: [card, other] },
    audioBadge: { get show() { return badge.show }, dismiss: () => setBadge("show", false) },
  })
  try {
    const select = (id: string) => {
      const node = value.container.querySelector(`[data-cell-id="${id}"]`)!
      node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    }
    select(card.id)
    const toggle = () => button(value.container, "音频生成")
    expect(toggle().getAttribute("aria-checked")).toBe("false")
    expect(toggle().querySelector(".studio-composer-audio-badge")).not.toBeNull()
    toggle().click()
    expect(toggle().getAttribute("aria-checked")).toBe("true")
    toggle().querySelector(".studio-composer-audio-info")!.dispatchEvent(new MouseEvent("mouseenter"))
    const presets = value.container.querySelectorAll<HTMLButtonElement>(".studio-composer-audio-chip")
    expect(presets).toHaveLength(4)
    presets[1]!.click()
    expect(value.container.querySelector("textarea")!.value).toBe("雨夜，只有雨声，无背景音乐。")
    select(other.id)
    expect(toggle().getAttribute("aria-checked")).toBe("false")
    expect(toggle().querySelector(".studio-composer-audio-badge")).toBeNull()
    select(card.id)
    expect(toggle().getAttribute("aria-checked")).toBe("true")
    button(value.container, "发送新任务").click()
    const deadline = Date.now() + 2000
    while (!value.requests.length && Date.now() < deadline) await Bun.sleep(10)
    expect(value.requests[0]?.board.snapshot).toMatchObject({
      prompt: "雨夜，只有雨声，无背景音乐。",
      settings: { generateAudio: true, videoInputMode },
    })
  } finally { value.dispose() }
})

test("video input modes convert current material in order and discard overflow instead of hiding it", async () => {
  const card = newBoardCard("video-modes", "video")
  card.draft.settings.styleModel = "portrait"
  card.draft.settings.videoInputMode = "first-last-frame"
  const value = await setup({
    document: { ...emptyBoard(), cards: [card] },
    uploadResponses: Array.from({ length: 5 }, (_, index) =>
      Promise.resolve(Response.json({ path: `/test/.octo/test-board/uploads/video-${index}.png` })),
    ),
  })
  try {
    const video = value.container.querySelector(".studio-board-card-video")!.closest(".x6-node")!
    expect(video.querySelector("foreignObject")?.getAttribute("width")).toBe("300")
    expect(video.querySelector("foreignObject")?.getAttribute("height")).toBe("300")
    expect(video.querySelector(".x6-port-output")).toBeNull()
    expect(video.querySelector(".x6-port-input circle")?.getAttribute("r")).toBe("13")
    expect(video.querySelector(".x6-port-input circle")?.getAttribute("stroke")).toBe("#e1e1e1")
    const select = () => {
      const node = value.container.querySelector('.studio-board-card[aria-label="视频"]')!.closest(".x6-node")!
      node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    }
    select()
    expect(value.container.querySelector(".studio-board-composer.video")).not.toBeNull()
    expect(value.container.textContent).not.toContain(styleModelLabel("portrait"))
    expect(value.container.querySelectorAll(".studio-composer-video-frame")).toHaveLength(2)
    expect(button(value.container, "视频设置").textContent).toBe("1:11")
    const upload = async (label: string, names: string[]) => {
      button(value.container, label).click()
      const input = value.container.querySelector<HTMLInputElement>('input[type="file"]')!
      const transfer = new DataTransfer()
      names.forEach((name) => transfer.items.add(new File([name], name, { type: "image/png" })))
      input.files = transfer.files
      input.dispatchEvent(new Event("change", { bubbles: true }))
      await Bun.sleep(40)
    }
    await upload("上传首帧", ["first.png"])
    await upload("上传尾帧", ["last.png"])
    button(value.container, "交换首尾帧").click()
    expect(
      Array.from(value.container.querySelectorAll(".studio-composer-video-image")).map((img) =>
        img.getAttribute("alt"),
      ),
    ).toEqual(["last.png", "first.png"])
    await upload("替换首帧", ["replacement.png"])
    expect(value.container.querySelector(".studio-composer-video-image")?.getAttribute("alt")).toBe("replacement.png")
    button(value.container, "首尾帧").click()
    button(value.container, "多图参考").click()
    expect(value.container.querySelector(".studio-composer-video-frames")).toBeNull()
    await upload("继续上传参考图", ["a.png", "b.png"])
    expect(value.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(4)
    expect(value.container.querySelector(".studio-composer-ref-upload-float")).toBeNull()
    button(value.container, "多图参考").click()
    button(value.container, "首尾帧").click()
    expect(
      Array.from(value.container.querySelectorAll(".studio-composer-video-image")).map((img) =>
        img.getAttribute("alt"),
      ),
    ).toEqual(["replacement.png", "first.png"])
    button(value.container, "新建视频卡片").click()
    expect(value.container.querySelectorAll(".studio-composer-video-image")).toHaveLength(0)
    select()
    button(value.container, "首尾帧").click()
    button(value.container, "多图参考").click()
    const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    setPrompt(prompt, "多图生成视频")
    prompt.dispatchEvent(new Event("input", { bubbles: true }))
    button(value.container, "发送新任务").click()
    await Bun.sleep(50)
    expect(value.requests).toHaveLength(1)
    expect(value.requests[0].board.snapshot.settings).toMatchObject({
      videoInputMode: "multi-reference",
      videoMode: "first_last_frame",
    })
    expect(value.requests[0].board.snapshot.references.map((ref) => ref.role)).toEqual(Array(2).fill("reference"))
    expect(value.stored.document.cards[0].draft.assets).toHaveLength(2)
    expect(value.stored.document.cards[0].draft.settings.videoInputMode).toBe("multi-reference")
  } finally {
    value.dispose()
  }
})

test("same-image source cards display separate video references and each delete removes exactly one edge", async () => {
  const sources = [1, 2, 3].map((index) => {
    const card = newBoardCard(`source-${index}`, "image")
    card.title = `图片 0${index}`
    card.cover = { generationID: "source-success", mediaID: "source-image" }
    card.taskLinks = [
      {
        generationID: "source-success",
        submissionID: crypto.randomUUID(),
        visible: true,
        snapshot: { prompt: "来源图片", settings: card.draft.settings, references: [] },
      },
    ]
    return card
  })
  const target = newBoardCard("multi-video", "video")
  target.title = "多图视频"
  target.draft.prompt = "根据三个来源生成视频"
  target.draft.settings.videoInputMode = "multi-reference"
  const value = await setup({
    document: {
      ...emptyBoard(),
      cards: [...sources, target],
      draftEdges: sources.map((card) => ({
        id: `edge-${card.id}`,
        sourceID: card.id,
        targetID: target.id,
        role: "reference" as const,
      })),
    },
  })
  try {
    for (let attempt = 0; attempt < 50 && value.container.querySelectorAll(".x6-node").length < 4; attempt++)
      await Bun.sleep(10)
    const node = value.container.querySelector('.studio-board-card[aria-label="多图视频"]')!.closest(".x6-node")!
    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    expect(value.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(3)
    expect(
      new Set(
        Array.from(value.container.querySelectorAll(".studio-composer-ref-image")).map((image) =>
          image.getAttribute("src"),
        ),
      ).size,
    ).toBe(1)
    expect(value.container.querySelectorAll(".x6-edge")).toHaveLength(3)
    button(value.container, "删除参考图 图片 02").click()
    await Bun.sleep(30)
    expect(value.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(2)
    expect(value.container.querySelectorAll(".x6-edge")).toHaveLength(2)
    expect(
      Array.from(value.container.querySelectorAll(".studio-composer-ref-image")).map((image) =>
        image.getAttribute("alt"),
      ),
    ).toEqual(["图片 01", "图片 03"])
    button(value.container, "发送新任务").click()
    await Bun.sleep(40)
    expect(value.requests).toHaveLength(1)
    expect(value.requests[0].board.snapshot.references.map((reference) => reference.sourceID)).toEqual([
      "source-1",
      "source-3",
    ])
    expect(value.stored.document.draftEdges.map((edge) => edge.sourceID)).toEqual(["source-1", "source-3"])
    button(value.container, "删除参考图 图片 01").click()
    expect(value.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(1)
    button(value.container, "删除参考图 图片 03").click()
    expect(value.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(0)
    expect(button(value.container, "上传参考图").disabled).toBe(false)
    await Bun.sleep(30)
    expect(value.container.querySelectorAll(".x6-edge")).toHaveLength(0)
  } finally {
    value.dispose()
  }
})

test("loading a board preserves its unsaved backup until the recovery choice is made", async () => {
  const value = await setup({ failure: true, backup: true })
  try {
    expect(value.container.textContent).toContain("发现本地未保存的修改")
    expect(button(value.container, "保存").disabled).toBe(true)
    value.container.querySelector(".x6-node")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    expect(prompt.getAttribute("contenteditable")).toBe("false")
    expect(button(value.container, "图片设置").disabled).toBe(true)
    expect(button(value.container, "引用参考").disabled).toBe(true)
    expect(button(value.container, "移除图片").disabled).toBe(true)
    setPrompt(prompt, "恢复期间不应接受的编辑")
    prompt.dispatchEvent(new Event("input", { bubbles: true }))
    button(value.container, "退出画布").click()
    await Bun.sleep(600)
    expect(value.saves).toHaveLength(0)
    expect(
      JSON.parse(localStorage.getItem("studio.board.backup:http://board.test:/test:test-board")!).document.cards[0]
        .draft.prompt,
    ).toBe("未保存的本地草稿")
  } finally {
    value.dispose()
  }
})

test.each([false, true])("backup read retry initializes the board with an existing session=%s", async (existing) => {
  const value = await setup({ fresh: !existing, backupReadFailures: 1 })
  try {
    expect(value.container.textContent).toContain("本地草稿备份格式异常")
    expect(button(value.container, "新建图片卡片").disabled).toBe(true)
    expect(value.loads).toEqual([])
    const retry = button(value.container, "重试")
    retry.click()
    retry.click()
    await Bun.sleep(30)
    expect(button(value.container, "新建图片卡片").disabled).toBe(false)
    expect(value.container.textContent).not.toContain("本地草稿备份格式异常")
    expect(value.loads).toHaveLength(existing ? 1 : 0)
    expect(value.creations).toEqual([])
    expect(value.saves).toEqual([])
  } finally {
    value.dispose()
  }
})

test("initialization retries preserve a malformed draft until the repaired backup can be read", async () => {
  const confirm = spyOn(window, "confirm").mockReturnValue(false)
  const backup = "{invalid draft"
  const value = await setup({ fresh: true, backupValue: backup })
  try {
    button(value.container, "重试").click()
    await Bun.sleep(30)
    expect(value.container.textContent).toContain("本地草稿备份格式异常")
    expect(button(value.container, "新建图片卡片").disabled).toBe(true)
    expect(localStorage.getItem("studio.board.backup:http://board.test:/test:new")).toBe(backup)
    expect(confirm).not.toHaveBeenCalled()
    localStorage.setItem(
      "studio.board.backup:http://board.test:/test:new",
      JSON.stringify({
        creationID: crypto.randomUUID(),
        revision: 0,
        document: emptyBoard(),
        pending: [],
      }),
    )
    button(value.container, "重试").click()
    await Bun.sleep(30)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(button(value.container, "新建图片卡片").disabled).toBe(false)
    expect(value.container.textContent).not.toContain("本地草稿备份格式异常")
    expect(value.loads).toEqual([])
    expect(value.creations).toEqual([])
    expect(value.saves).toEqual([])
  } finally {
    value.dispose()
    confirm.mockRestore()
  }
})

test("initialization retry restores a temporary draft through the original recovery flow", async () => {
  const confirm = spyOn(window, "confirm").mockReturnValue(true)
  const value = await setup({
    fresh: true,
    backup: true,
    backupReadFailures: 1,
    document: { ...emptyBoard(), cards: [newBoardCard("draft-card", "image")] },
  })
  try {
    const backup = localStorage.getItem("studio.board.backup:http://board.test:/test:new")
    expect(value.container.textContent).toContain("本地草稿备份格式异常")
    expect(confirm).not.toHaveBeenCalled()
    expect(value.creations).toEqual([])
    button(value.container, "重试").click()
    await Bun.sleep(30)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(value.container.querySelectorAll(".x6-node")).toHaveLength(1)
    expect(value.creations).toEqual([])
    expect(value.loads).toEqual([])
    expect(JSON.parse(backup!).document.cards[0].draft.prompt).toBe("未保存的本地草稿")
    await Bun.sleep(600)
    expect(value.creations).toHaveLength(1)
    expect(value.saves).toHaveLength(1)
    expect(value.stored.document.cards[0].draft.prompt).toBe("未保存的本地草稿")
  } finally {
    value.dispose()
    confirm.mockRestore()
  }
})

test.each(["恢复草稿", "保留服务端版本"])(
  "%s deliberately replaces the backup while retaining server task history",
  async (choice) => {
    const value = await setup({ failure: true, backup: true })
    try {
      const history = structuredClone(value.stored.document.cards[0].taskLinks)
      button(value.container, choice).click()
      await Bun.sleep(600)
      const expected = choice === "恢复草稿" ? "未保存的本地草稿" : "新提示词"
      expect(value.container.textContent).not.toContain("发现本地未保存的修改")
      expect(value.stored.document.cards[0].draft.prompt).toBe(expected)
      expect(value.stored.document.cards[0].taskLinks).toEqual(history)
      expect(
        JSON.parse(localStorage.getItem("studio.board.backup:http://board.test:/test:test-board")!).document.cards[0]
          .draft.prompt,
      ).toBe(expected)
      value.container
        .querySelector(".x6-node")!
        .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
      expect(prompt.getAttribute("contenteditable")).toBe("true")
      expect(promptText(prompt)).toBe(expected)
      setPrompt(prompt, "恢复完成后的编辑")
      prompt.dispatchEvent(new Event("input", { bubbles: true }))
      button(value.container, "保存").click()
      await Bun.sleep(30)
      expect(value.stored.document.cards[0].draft.prompt).toBe("恢复完成后的编辑")
    } finally {
      value.dispose()
    }
  },
)

test("a newer revision after acceptance blocks autosave and allows explicit draft recovery", async () => {
  const value = await setup({ failure: true, accepted: true, concurrent: true })
  try {
    value.container.querySelector(".x6-node")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    button(value.container, "发送新任务").click()
    await Bun.sleep(700)
    expect(value.requests).toHaveLength(1)
    expect(value.saves).toHaveLength(1)
    expect(value.stored.document.cards[0].draft.prompt).toBe("其他窗口的提示词")
    expect(value.stored.document.cards[0].position).toEqual({ x: 400, y: 500 })
    expect(value.container.textContent).toContain("画板已被其他窗口更新")
    expect(button(value.container, "发送新任务").disabled).toBe(true)
    button(value.container, "重新加载").click()
    await Bun.sleep(30)
    expect(value.container.textContent).toContain("发现本地未保存的修改")
    expect(
      JSON.parse(localStorage.getItem("studio.board.backup:http://board.test:/test:test-board")!).document.cards[0]
        .draft.prompt,
    ).toBe("新提示词")
    button(value.container, "保留服务端版本").click()
    await Bun.sleep(600)
    expect(value.saves).toHaveLength(1)
    expect(value.stored.document.cards[0].draft.prompt).toBe("其他窗口的提示词")
  } finally {
    value.dispose()
  }
})

test("the expected attachment revision releases submission without creating an extra save", async () => {
  const value = await setup({ failure: true, accepted: true })
  try {
    value.container.querySelector(".x6-node")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    button(value.container, "发送新任务").click()
    await Bun.sleep(700)
    expect(value.requests).toHaveLength(1)
    expect(value.saves).toHaveLength(1)
    expect(value.container.textContent).not.toContain("其他窗口")
    expect(button(value.container, "发送新任务").disabled).toBe(false)
    expect(value.stored.document.cards[0].taskLinks.map((link) => link.visible)).toEqual([false, true])
  } finally {
    value.dispose()
  }
})

test("server pending reboots restore the original reconciliation operation without a local backup", async () => {
  const value = await setup({ failure: true, reboot: true })
  try {
    expect(value.container.textContent).toContain("请求结果待核对")
    button(value.container, "刷新状态").click()
    await Bun.sleep(30)
    expect(value.rebootRequests).toEqual([value.operationID])
    expect(value.container.textContent).not.toContain("请求结果待核对")
    expect(button(value.container, "重新生成").disabled).toBe(false)
  } finally {
    value.dispose()
  }
})

test.each(["reboot", "running", "submission"] as const)(
  "reload drops a removed card's %s lock and allows new work",
  async (kind) => {
    const value = await setup({
      failure: true,
      reboot: kind === "reboot",
      running: kind === "running",
      reject: kind === "submission" ? "network" : undefined,
    })
    try {
      if (kind === "submission") {
        value.container
          .querySelector(".x6-node")!
          .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
        button(value.container, "发送新任务").click()
        await Bun.sleep(30)
        expect(value.container.textContent).toContain("请求结果待核对")
      }
      value.stored.document.cards = []
      value.stored.revision++
      button(value.container, "退出画布").click()
      await Bun.sleep(30)
      button(value.container, "重新加载").click()
      await Bun.sleep(30)
      button(value.container, "保留服务端版本").click()
      expect(value.container.querySelector(".x6-node")).toBeNull()
      expect(value.container.textContent).not.toContain("刷新状态")
      expect(button(value.container, "保存").disabled).toBe(false)
      button(value.container, "新建图片卡片").click()
      const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
      setPrompt(prompt, "删除旧卡片后的新任务")
      prompt.dispatchEvent(new Event("input", { bubbles: true }))
      expect(button(value.container, "发送新任务").disabled).toBe(false)
      button(value.container, "保存").click()
      await Bun.sleep(30)
      const backup = JSON.parse(localStorage.getItem("studio.board.backup:http://board.test:/test:test-board")!)
      expect(backup.pending).toEqual([])
      expect(backup.reboots).toEqual([])
      expect(value.stored.document.cards).toHaveLength(1)
    } finally {
      value.dispose()
    }
  },
)

test("reload retains an existing card's uncertain reboot and original operation ID", async () => {
  const value = await setup({ failure: true, reboot: true })
  try {
    value.stored.revision++
    button(value.container, "退出画布").click()
    await Bun.sleep(30)
    button(value.container, "重新加载").click()
    await Bun.sleep(30)
    expect(value.container.textContent).toContain("请求结果待核对")
    expect(button(value.container, "保存").disabled).toBe(true)
    button(value.container, "刷新状态").click()
    await Bun.sleep(30)
    expect(value.rebootRequests).toEqual([value.operationID])
    expect(button(value.container, "保存").disabled).toBe(false)
  } finally {
    value.dispose()
  }
})

test("a late reboot response cannot restore the lock of a remotely removed card", async () => {
  const response = Promise.withResolvers<Response>()
  const value = await setup({ failure: true, reboot: true, rebootResponse: response.promise })
  try {
    button(value.container, "刷新状态").click()
    await Bun.sleep(10)
    value.stored.document.cards = []
    value.stored.revision++
    button(value.container, "退出画布").click()
    await Bun.sleep(30)
    button(value.container, "重新加载").click()
    await Bun.sleep(30)
    button(value.container, "保留服务端版本").click()
    response.resolve(Response.json({ error: "仍待核对" }, { status: 409 }))
    await Bun.sleep(30)
    expect(button(value.container, "保存").disabled).toBe(false)
    const backup = JSON.parse(localStorage.getItem("studio.board.backup:http://board.test:/test:test-board")!)
    expect(backup.reboots).toEqual([])
  } finally {
    response.resolve(Response.json({}))
    value.dispose()
  }
})

test.each(["恢复草稿", "保留服务端版本"])(
  "a failed initial load preserves the backup until a successful retry and %s",
  async (choice) => {
    const value = await setup({ failure: true, backup: true, loadFailures: 2 })
    try {
      const key = "studio.board.backup:http://board.test:/test:test-board"
      const original = localStorage.getItem(key)
      expect(value.container.textContent).toContain("画板读取失败")
      expect(value.container.textContent).not.toContain("恢复草稿")
      expect(button(value.container, "保存").disabled).toBe(true)
      button(value.container, "新建图片卡片").click()
      button(value.container, "重试").click()
      await Bun.sleep(600)
      expect(value.container.textContent).toContain("画板读取失败")
      expect(value.container.textContent).not.toContain("恢复草稿")
      expect(localStorage.getItem(key)).toBe(original)
      expect(value.saves).toHaveLength(0)
      button(value.container, "重试").click()
      await Bun.sleep(30)
      expect(value.container.textContent).toContain("恢复草稿")
      expect(localStorage.getItem(key)).toBe(original)
      button(value.container, choice).click()
      await Bun.sleep(600)
      expect(value.stored.document.cards[0].draft.prompt).toBe(choice === "恢复草稿" ? "未保存的本地草稿" : "新提示词")
      expect(value.stored.document.cards[0].taskLinks).toHaveLength(1)
    } finally {
      value.dispose()
    }
  },
)

test("a failed initial load retains reboot metadata for reconciliation after retry", async () => {
  const value = await setup({ failure: true, backup: true, backupReboot: true, loadFailures: 1 })
  try {
    button(value.container, "重试").click()
    await Bun.sleep(30)
    expect(value.container.textContent).toContain("请求结果待核对")
    button(value.container, "恢复草稿").click()
    await Bun.sleep(30)
    button(value.container, "刷新状态").click()
    await Bun.sleep(30)
    expect(value.rebootRequests).toEqual([value.operationID])
    expect(value.container.textContent).not.toContain("请求结果待核对")
  } finally {
    value.dispose()
  }
})

test.each([false, true])(
  "adding a card waits for submission attachment, then saves while running=%s",
  async (running) => {
    const accepted = Promise.withResolvers<void>()
    const value = await setup({
      failure: true,
      accepted: true,
      acceptResponse: accepted.promise,
      acceptedRunning: running,
    })
    try {
      value.container
        .querySelector(".x6-node")!
        .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      button(value.container, "发送新任务").click()
      await Bun.sleep(30)
      expect(value.stored.revision).toBe(2)
      button(value.container, "新建图片卡片").click()
      await Bun.sleep(30)
      expect(value.saves).toHaveLength(1)
      expect(value.container.textContent).not.toContain("冲突")
      const backup = JSON.parse(localStorage.getItem("studio.board.backup:http://board.test:/test:test-board")!)
      expect(backup.document.cards).toHaveLength(2)
      accepted.resolve()
      await Bun.sleep(30)
      expect(value.stored.document.cards).toHaveLength(2)
      expect(value.saves.map((save) => save.revision)).toEqual([0, 2])
      expect(value.container.textContent).not.toContain("冲突")
      expect(value.requests).toHaveLength(1)
      expect(value.stored.document.cards[0].currentGenerationID).toBe("accepted-new")
    } finally {
      accepted.resolve()
      value.dispose()
    }
  },
)

test.each(["network", "readback"])(
  "a %s uncertainty defers card writes until the same submission is reconciled",
  async (kind) => {
    const options: NonNullable<Parameters<typeof setup>[0]> = {
      failure: true,
      accepted: kind === "readback",
      reject: kind === "network" ? "network" : undefined,
      readbackFailures: kind === "readback" ? 1 : 0,
      userIdx: "original-user",
    }
    const value = await setup(options)
    try {
      value.container
        .querySelector(".x6-node")!
        .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      button(value.container, "发送新任务").click()
      await Bun.sleep(30)
      expect(value.container.textContent).toContain("请求结果待核对")
      const submissionID = value.requests[0].board.submissionID
      button(value.container, "新建图片卡片").click()
      await Bun.sleep(550)
      expect(value.saves).toHaveLength(1)
      expect(value.container.textContent).not.toContain("冲突")
      options.reject = undefined
      options.accepted = true
      options.userIdx = "another-user"
      button(value.container, "刷新状态").click()
      await Bun.sleep(600)
      expect(value.requests.map((request) => request.board.submissionID)).toEqual([submissionID, submissionID])
      expect(value.requests[1]).toEqual(value.requests[0])
      expect(value.requests[1].extra?.userIdx).toBe("original-user")
      expect(value.stored.document.cards).toHaveLength(2)
      expect(value.stored.document.cards[0].taskLinks).toHaveLength(2)
      expect(value.container.textContent).not.toContain("请求结果待核对")
      expect(value.container.textContent).not.toContain("冲突")
    } finally {
      value.dispose()
    }
  },
)

test("the board model menu reads the shared active configuration", async () => {
  const value = await setup({ seedream: true })
  try {
    button(value.container, "新建图片卡片").click()
    button(value.container, styleModelLabel(defaultStudioStyleModel())).click()
    STUDIO_STYLE_MODEL_CONFIG.forEach((model) => {
      expect(button(value.container, model.label)).toBeDefined()
    })
    expect(value.container.querySelector(".studio-menu")?.textContent).not.toContain("Seedream 5.0 Lite")
    button(value.container, "千问").click()
    const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    setPrompt(prompt, "统一配置模型")
    prompt.dispatchEvent(new Event("input", { bubbles: true }))
    button(value.container, "发送新任务").click()
    await Bun.sleep(30)
    expect(value.requests[0].board.snapshot.settings.styleModel).toBe("qwen")
  } finally {
    value.dispose()
  }
})

test.each([2100, 1280])("switching a %spx custom size to Qwen keeps only valid settings", async (size) => {
  const value = await setup()
  try {
    button(value.container, "新建图片卡片").click()
    const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    setPrompt(prompt, "切换模型后的尺寸")
    prompt.dispatchEvent(new Event("input", { bubbles: true }))
    button(value.container, "图片设置").click()
    button(value.container, "自定义").click()
    const width = value.container.querySelector<HTMLInputElement>('input[placeholder="宽"]')!
    const height = value.container.querySelector<HTMLInputElement>('input[placeholder="高"]')!
    width.value = String(size)
    width.dispatchEvent(new Event("input", { bubbles: true }))
    height.value = String(size)
    height.dispatchEvent(new Event("input", { bubbles: true }))
    button(value.container, "Seedream 5.0 Pro").click()
    button(value.container, "千问").click()
    button(value.container, "发送新任务").click()
    await Bun.sleep(30)
    expect(value.requests).toHaveLength(1)
    expect(value.requests[0].board.snapshot.settings.styleModel).toBe("qwen")
    expect(value.requests[0].board.snapshot.settings.isCustom).toBe(size === 1280)
    expect(value.requests[0].board.snapshot.settings.width).toBe(size === 1280 ? 1280 : undefined)
    expect(value.requests[0].board.snapshot.settings.height).toBe(size === 1280 ? 1280 : undefined)
  } finally {
    value.dispose()
  }
})

test("legacy invalid custom drafts are repaired without rewriting task snapshots", async () => {
  const card = newBoardCard("legacy-card", "image")
  card.draft.settings = { ...card.draft.settings, styleModel: "qwen", isCustom: true }
  card.taskLinks = [
    {
      generationID: "old-failed",
      submissionID: crypto.randomUUID(),
      visible: true,
      snapshot: { prompt: "原始任务", settings: { ...card.draft.settings }, references: [] },
    },
  ]
  const value = await setup({ document: { ...emptyBoard(), cards: [card] } })
  try {
    await Bun.sleep(600)
    expect(value.stored.document.cards[0].draft.settings.isCustom).toBe(false)
    expect(value.stored.document.cards[0].taskLinks[0].snapshot.settings.isCustom).toBe(true)
    expect(value.container.textContent).not.toContain("读取失败")
  } finally {
    value.dispose()
  }
})

test.each(["network", "readback", "reboot"] as const)(
  "exit backs up a %s uncertainty and reopens with the original operation",
  async (kind) => {
    const value = await setup({
      failure: true,
      reject: kind === "network" ? "network" : undefined,
      accepted: kind === "readback",
      readbackFailures: kind === "readback" ? 1 : 0,
      reboot: kind === "reboot",
    })
    const saved = await (async () => {
      try {
        if (kind !== "reboot") {
          value.container
            .querySelector(".x6-node")!
            .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
          button(value.container, "发送新任务").click()
          await Bun.sleep(30)
        }
        expect(value.container.textContent).toContain("请求结果待核对")
        const writes = value.saves.length
        button(value.container, "新建图片卡片").click()
        const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
        setPrompt(prompt, "退出前尚未保存的新卡草稿")
        prompt.dispatchEvent(new Event("input", { bubbles: true }))
        button(value.container, "退出画布").click()
        await Bun.sleep(30)
        expect(value.exits).toHaveLength(1)
        expect(value.saves).toHaveLength(writes)
        expect(value.container.textContent).not.toContain("保存失败")
        const backup = JSON.parse(value.exits[0])
        expect(backup.document.cards[1].draft.prompt).toBe("退出前尚未保存的新卡草稿")
        expect(backup.reboots).toEqual(
          kind === "reboot" ? [{ cardID: "failed-card", operationID: value.operationID }] : [],
        )
        expect(backup.pending.map((item: BoardGenerationRequest) => item.board.submissionID)).toEqual(
          kind === "reboot" ? [] : [value.requests[0].board.submissionID],
        )
        return {
          backup: value.exits[0],
          document: structuredClone(value.stored.document),
          operationID: value.operationID,
        }
      } finally {
        value.dispose()
      }
    })()
    const reopened = await setup({ document: saved.document, backupValue: saved.backup, accepted: true })
    try {
      button(reopened.container, "恢复草稿").click()
      await Bun.sleep(30)
      if (kind !== "readback") {
        expect(reopened.container.textContent).toContain("请求结果待核对")
        button(reopened.container, "刷新状态").click()
        await Bun.sleep(30)
      }
      if (kind === "network")
        expect(reopened.requests[0].board.submissionID).toBe(JSON.parse(saved.backup).pending[0].board.submissionID)
      if (kind === "reboot") expect(reopened.rebootRequests).toEqual([saved.operationID])
      await Bun.sleep(600)
      expect(reopened.container.textContent).not.toContain("请求结果待核对")
      expect(reopened.stored.document.cards[1].draft.prompt).toBe("退出前尚未保存的新卡草稿")
    } finally {
      reopened.dispose()
    }
  },
)

test.each([false, true])(
  "reopening legacy=%s pending requests retries the complete original request",
  async (legacy) => {
    const value = await setup({ failure: true, reject: "network", userIdx: "original-user" })
    const saved = await (async () => {
      try {
        value.container
          .querySelector(".x6-node")!
          .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
        button(value.container, "发送新任务").click()
        await Bun.sleep(30)
        button(value.container, "退出画布").click()
        await Bun.sleep(30)
        expect(value.exits).toHaveLength(1)
        const backup = JSON.parse(value.exits[0])
        expect(backup.pending).toEqual(value.requests)
        if (legacy)
          backup.pending = value.requests.map((body) => ({ cardID: body.board.cardID, body, submission: body.board }))
        return {
          backup: JSON.stringify(backup),
          request: value.requests[0],
          document: structuredClone(value.stored.document),
          revision: value.stored.revision,
        }
      } finally {
        value.dispose()
      }
    })()
    const reopened = await setup({
      document: saved.document,
      revision: saved.revision,
      backupValue: saved.backup,
      accepted: true,
      userIdx: "another-user",
    })
    try {
      expect(reopened.container.textContent).toContain("请求结果待核对")
      button(reopened.container, "刷新状态").click()
      await Bun.sleep(30)
      expect(reopened.requests).toEqual([saved.request])
      expect(reopened.requests[0].extra?.userIdx).toBe("original-user")
      expect(reopened.stored.document.cards[0].currentGenerationID).toBe("accepted-new")
      expect(reopened.container.textContent).not.toContain("请求结果待核对")
    } finally {
      reopened.dispose()
    }
  },
)

test("a conflicting legacy request blocks restore and retry without overwriting the draft backup", async () => {
  const card = newBoardCard("pending-card", "image")
  card.draft.prompt = "应保留的本地输入"
  const submission: BoardSubmission = {
    cardID: card.id,
    submissionID: crypto.randomUUID(),
    revision: 0,
    snapshot: { prompt: card.draft.prompt, settings: card.draft.settings, references: [] },
  }
  const backup = JSON.stringify({
    creationID: crypto.randomUUID(),
    revision: 0,
    document: { ...emptyBoard(), cards: [card] },
    pending: [
      {
        cardID: card.id,
        body: { sessionID: "test-board", capability: "image.generate", prompt: card.draft.prompt, board: submission },
        submission: { ...submission, submissionID: crypto.randomUUID() },
      },
    ],
  })
  const value = await setup({ backupValue: backup })
  try {
    expect(value.container.textContent).toContain("提交信息不一致")
    expect(button(value.container, "新建图片卡片").disabled).toBe(true)
    button(value.container, "重试").click()
    await Bun.sleep(550)
    expect(value.container.textContent).toContain("提交信息不一致")
    expect(value.requests).toEqual([])
    expect(value.saves).toEqual([])
    expect(localStorage.getItem("studio.board.backup:http://board.test:/test:test-board")).toBe(backup)
  } finally {
    value.dispose()
  }
})

test("exit waits for an in-flight submission before backing up its uncertain outcome", async () => {
  const accepted = Promise.withResolvers<void>()
  const value = await setup({ failure: true, accepted: true, acceptResponse: accepted.promise, readbackFailures: 1 })
  try {
    value.container.querySelector(".x6-node")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    button(value.container, "发送新任务").click()
    await Bun.sleep(30)
    button(value.container, "退出画布").click()
    await Bun.sleep(30)
    expect(value.exits).toEqual([])
    accepted.resolve()
    await Bun.sleep(30)
    expect(value.exits).toHaveLength(1)
    expect(JSON.parse(value.exits[0]).pending[0].board.submissionID).toBe(value.requests[0].board.submissionID)
    expect(value.saves).toHaveLength(1)
  } finally {
    accepted.resolve()
    value.dispose()
  }
})

test("an uncertain exit keeps the editor open if its backup cannot be written", async () => {
  const value = await setup({ failure: true, reject: "network" })
  const setItem = localStorage.setItem
  try {
    value.container.querySelector(".x6-node")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    button(value.container, "发送新任务").click()
    await Bun.sleep(30)
    Object.defineProperty(localStorage, "setItem", {
      configurable: true,
      value: () => {
        throw new DOMException("Storage is full", "QuotaExceededError")
      },
    })
    button(value.container, "退出画布").click()
    await Bun.sleep(30)
    expect(value.exits).toEqual([])
    expect(value.container.textContent).toContain("本地草稿备份失败")
    Object.defineProperty(localStorage, "setItem", { configurable: true, value: setItem })
    button(value.container, "退出画布").click()
    await Bun.sleep(30)
    expect(value.exits).toHaveLength(1)
  } finally {
    Object.defineProperty(localStorage, "setItem", { configurable: true, value: setItem })
    value.dispose()
  }
})

test("reboot closes and commits the settings popup before locking draft writes", async () => {
  const response = Promise.withResolvers<Response>()
  const options = { failure: true, rebootResponse: response.promise as Promise<Response> | undefined }
  const value = await setup(options)
  try {
    value.container.querySelector(".x6-node")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    button(value.container, "图片设置").click()
    button(value.container, "自定义").click()
    const width = value.container.querySelector<HTMLInputElement>('input[placeholder="宽"]')!
    const height = value.container.querySelector<HTMLInputElement>('input[placeholder="高"]')!
    width.value = "2100"
    width.dispatchEvent(new Event("input", { bubbles: true }))
    height.value = "2100"
    height.dispatchEvent(new Event("input", { bubbles: true }))
    const ratio = button(value.container, "16:9")
    button(value.container, "重新生成").click()
    expect(value.container.querySelector(".studio-image-settings-menu")).toBeNull()
    await Bun.sleep(30)
    expect(button(value.container, "图片设置").disabled).toBe(true)
    const key = "studio.board.backup:http://board.test:/test:test-board"
    const before = JSON.parse(localStorage.getItem(key)!)
    expect(before.document.cards[0].draft.settings).toMatchObject({ isCustom: true, width: 2100, height: 2100 })
    expect(before.document.cards[0].taskLinks[0].snapshot.settings.isCustom).toBe(false)
    ratio.click()
    await Bun.sleep(30)
    expect(JSON.parse(localStorage.getItem(key)!).document.cards[0].draft.settings).toEqual(
      before.document.cards[0].draft.settings,
    )
    response.resolve(Response.json({ error: "请求结果待核对" }, { status: 409 }))
    await Bun.sleep(30)
    ratio.click()
    await Bun.sleep(30)
    expect(JSON.parse(localStorage.getItem(key)!).document.cards[0].draft.settings).toEqual(
      before.document.cards[0].draft.settings,
    )
    options.rebootResponse = undefined
    button(value.container, "刷新状态").click()
    await Bun.sleep(30)
    expect(value.rebootRequests).toEqual([before.reboots[0].operationID, before.reboots[0].operationID])
    expect(button(value.container, "图片设置").disabled).toBe(false)
    button(value.container, "图片设置").click()
    button(value.container, "16:9").click()
    await Bun.sleep(30)
    const after = JSON.parse(localStorage.getItem(key)!)
    expect(after.document.cards[0].draft.settings.aspectRatio).toBe("16:9")
    expect(after.document.cards[0].taskLinks[0].snapshot).toEqual(before.document.cards[0].taskLinks[0].snapshot)
  } finally {
    response.resolve(Response.json({}))
    value.dispose()
  }
})

test.each([
  ["image", "reference"],
  ["video", "reference"],
  ["video", "firstFrame"],
  ["video", "lastFrame"],
] as const)("completed edges reach the %s card border at %s while a dragged edge uses its port", async (kind, role) => {
  const { Graph } = await import("@antv/x6")
  const captured: { graph?: InstanceType<typeof Graph> } = {}
  const original = Graph.prototype.addNode
  const addNode = spyOn(Graph.prototype, "addNode").mockImplementation(function (
    this: InstanceType<typeof Graph>,
    node: Parameters<InstanceType<typeof Graph>["createNode"]>[0] | Parameters<typeof original>[0],
    options?: Parameters<typeof original>[1],
  ) {
    captured.graph = this
    return Reflect.apply(original, this, [node, options])
  })
  const source = newBoardCard("edge-source", "image", { x: 100, y: 100 })
  source.cover = { generationID: "edge-result", mediaID: "edge-image" }
  source.taskLinks = [
    {
      generationID: "edge-result",
      submissionID: "edge-submission",
      visible: true,
      snapshot: { prompt: "source", settings: source.draft.settings, references: [] },
    },
  ]
  const targets = ["loaded-target", "new-target"].map((id, index) => {
    const card = newBoardCard(id, kind, { x: 600, y: 100 + index * 400 })
    card.draft.settings.videoInputMode = role === "reference" ? "multi-reference" : "first-last-frame"
    return card
  })
  const value = await setup({
    document: {
      ...emptyBoard(),
      cards: [source, ...targets],
      draftEdges: [{ id: "loaded-edge", sourceID: source.id, targetID: targets[0].id, role }],
    },
    results: {
      "edge-result": {
        id: "edge-result",
        status: "succeeded",
        capability: "image.generate",
        provider: "internel",
        model: "seedream-5-pro",
        prompt: "source",
        aspectRatio: "1:1",
        createdAt: 1,
        images: [{ id: "edge-image", url: "https://example.test/source.png" }],
      },
    },
  })
  try {
    const graph = captured.graph!
    const edge = graph.getCellById("loaded-edge")!
    const sourceNode = graph.getCellById(source.id)!
    const targetNode = graph.getCellById(targets[0].id)!
    if (!edge.isEdge() || !sourceNode.isNode() || !targetNode.isNode()) throw new Error("Expected connected cards")
    const view = graph.findViewByCell(edge)!
    if (!view.isEdgeView()) throw new Error("Expected a rendered edge")
    expect(edge.getSource()).toMatchObject({ cell: source.id, port: "output" })
    expect(edge.getTarget()).toMatchObject({ cell: targets[0].id, port: role })
    expect(view.sourcePoint.x).toBe(400)
    expect(view.targetPoint.x).toBe(600)
    Reflect.apply(graph.trigger, graph, ["node:click", { node: targetNode, e: new MouseEvent("click") }])
    expect(view.targetPoint.x).toBe(600)
    Reflect.apply(graph.trigger, graph, ["blank:click", {}])
    expect(view.targetPoint.x).toBe(600)
    sourceNode.resize(204, 330)
    sourceNode.position(150, 130)
    targetNode.resize(304, 50)
    expect(view.sourcePoint.x).toBe(354)
    expect(view.targetPoint.x).toBe(600)
    expect(view.targetPoint.y).toBe(125)
    const temporary = Reflect.apply(graph.options.connecting.createEdge!, graph, [{}])
    if (!temporary?.isEdge()) throw new Error("Expected a temporary edge")
    temporary.setSource({ cell: source.id, port: "output" })
    temporary.setTarget({ x: 550, y: 500 })
    graph.addEdge(temporary)
    expect(temporary.getSource().connectionPoint).toBeUndefined()
    Reflect.apply(graph.trigger, graph, ["edge:mouseenter", { edge: temporary }])
    expect(graph.findViewByCell(temporary)?.container.classList.contains("studio-board-edge-hover")).toBe(false)
    temporary.setTarget({ cell: targets[1].id, port: role })
    expect(temporary.getSource().connectionPoint).toBeUndefined()
    Reflect.apply(graph.trigger, graph, ["edge:connected", { edge: temporary }])
    expect(temporary.getSource()).toMatchObject({
      cell: source.id,
      port: "output",
      connectionPoint: { name: "studio-board-card-border" },
    })
    expect(temporary.getTarget()).toMatchObject({
      cell: targets[1].id,
      port: role,
      connectionPoint: { name: "studio-board-card-border" },
    })
    await Bun.sleep(30)
    const connected = graph.findViewByCell(temporary)!
    if (!connected.isEdgeView()) throw new Error("Expected a completed edge")
    expect(connected.sourcePoint.x).toBe(354)
    expect(connected.targetPoint.x).toBe(600)
    const media = window.matchMedia("(prefers-reduced-motion: reduce)")
    Object.defineProperty(media, "matches", { value: true })
    const matchMedia = spyOn(window, "matchMedia").mockReturnValue(media)
    try {
      const click = (type = "edge:click", button = 0) =>
        Reflect.apply(graph.trigger, graph, [type, { edge: temporary, e: new MouseEvent("click", { button }) }])
      click()
      expect(graph.getCellById(temporary.id)).toBe(temporary)
      Reflect.apply(graph.trigger, graph, ["edge:mouseenter", { edge: temporary }])
      expect(connected.container.classList.contains("studio-board-edge-hover")).toBe(true)
      expect(temporary.attr("line/stroke")).toBe("#2f6bff")
      click("edge:dblclick")
      click("edge:click", 2)
      expect(graph.getCellById(temporary.id)).toBe(temporary)
      Reflect.apply(graph.trigger, graph, ["edge:mouseleave", { edge: temporary }])
      expect(connected.container.classList.contains("studio-board-edge-hover")).toBe(false)
      expect(temporary.attr("line/stroke")).toBe("#2f6bff")
      Reflect.apply(graph.trigger, graph, ["blank:click", {}])
      expect(temporary.attr("line/stroke")).toBe("#C2C2C2")
      Reflect.apply(graph.trigger, graph, ["edge:mouseenter", { edge: temporary }])
      click()
      expect(graph.getCellById(temporary.id)).toBeNull()
      expect(connected.container.classList.contains("studio-board-edge-hover")).toBe(false)
      expect(graph.getCellById(edge.id)).toBe(edge)
      await Bun.sleep(30)
      const backup = JSON.parse(localStorage.getItem("studio.board.backup:http://board.test:/test:test-board")!)
      expect(backup.document.draftEdges.map((item: { id: string }) => item.id)).toEqual([edge.id])
    } finally {
      matchMedia.mockRestore()
    }
  } finally {
    value.dispose()
    addNode.mockRestore()
  }
})

test("card drags hide the composer, retain its draft and restore it with guides cleared on release or interruption", async () => {
  const { Graph } = await import("@antv/x6")
  const captured: { graph?: InstanceType<typeof Graph> } = {}
  const original = Graph.prototype.addNode
  const addNode = spyOn(Graph.prototype, "addNode").mockImplementation(function (
    this: InstanceType<typeof Graph>,
    node: Parameters<InstanceType<typeof Graph>["createNode"]>[0] | Parameters<typeof original>[0],
    options?: Parameters<typeof original>[1],
  ) {
    captured.graph = this
    return Reflect.apply(original, this, [node, options])
  })
  const value = await setup({
    document: {
      ...emptyBoard(),
      cards: [
        newBoardCard("aligned", "image", { x: 100, y: 100 }),
        newBoardCard("moving", "image", { x: 300, y: 300 }),
      ],
    },
  })
  try {
    const graph = captured.graph!
    const node = graph.getCellById("moving")!
    if (!node.isNode()) throw new Error("Expected a card node")
    const element = value.container.querySelector('[data-cell-id="moving"]')!
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    const composer = value.container.querySelector<HTMLDivElement>(".studio-board-composer")!
    const prompt = composer.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    expect(composer.style.visibility).toBe("")
    element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }))
    expect(composer.style.visibility).toBe("")
    setPrompt(prompt, "拖动时保留草稿")
    prompt.dispatchEvent(new Event("input", { bubbles: true }))
    ;["node:moved", "pointerup", "pointercancel", "blur"].forEach((event) => {
      node.position(103, 102)
      Reflect.apply(graph.trigger, graph, ["node:moving", { node }])
      expect(composer.style.visibility).toBe("hidden")
      expect(value.container.querySelectorAll(".studio-board-guide")).toHaveLength(2)
      expect(node.position()).toEqual({ x: 100, y: 100 })
      if (event === "node:moved") Reflect.apply(graph.trigger, graph, [event, { node }])
      if (event === "pointerup" || event === "pointercancel")
        document.dispatchEvent(new PointerEvent(event, { bubbles: true }))
      if (event === "blur") window.dispatchEvent(new Event(event))
      expect(value.container.querySelectorAll(".studio-board-guide")).toHaveLength(0)
      expect(composer.style.visibility).toBe("")
      expect(value.container.querySelector("textarea, .studio-board-prompt")).toBe(prompt)
      expect(promptText(prompt)).toBe("拖动时保留草稿")
    })
    await Bun.sleep(30)
    const backup = JSON.parse(localStorage.getItem("studio.board.backup:http://board.test:/test:test-board")!)
    expect(backup.document.cards.find((card: { id: string }) => card.id === "moving").position).toEqual({
      x: 100,
      y: 100,
    })
  } finally {
    value.dispose()
    addNode.mockRestore()
  }
})

test("X6 rejects references to an operation-locked card and accepts them again after reconciliation", async () => {
  const { Graph } = await import("@antv/x6")
  const captured: { graph?: InstanceType<typeof Graph> } = {}
  const original = Graph.prototype.addNode
  const addNode = spyOn(Graph.prototype, "addNode").mockImplementation(function (
    this: InstanceType<typeof Graph>,
    node: Parameters<InstanceType<typeof Graph>["createNode"]>[0] | Parameters<typeof original>[0],
    options?: Parameters<typeof original>[1],
  ) {
    captured.graph = this
    return Reflect.apply(original, this, [node, options])
  })
  const source = newBoardCard("source-card", "image")
  source.cover = { generationID: "source-success", mediaID: "source-image" }
  source.taskLinks = [
    {
      generationID: "source-success",
      submissionID: crypto.randomUUID(),
      visible: true,
      snapshot: { prompt: "来源图", settings: source.draft.settings, references: [] },
    },
  ]
  const options: NonNullable<Parameters<typeof setup>[0]> = {
    failure: true,
    reject: "network",
    document: { ...emptyBoard(), cards: [source] },
  }
  const value = await setup(options)
  try {
    const graph = captured.graph!
    const target = graph.getCellById("failed-card")
    Reflect.apply(graph.trigger, graph, [
      "node:mousedown",
      { node: target, e: new MouseEvent("mousedown", { button: 0 }) },
    ])
    button(value.container, "发送新任务").click()
    await Bun.sleep(30)
    expect(value.container.querySelector<HTMLElement>(".studio-board-prompt")?.getAttribute("contenteditable")).toBe("false")
    const validate = () =>
      Reflect.apply(graph.options.connecting.validateConnection!, graph, [
        { sourceCell: graph.getCellById(source.id), targetCell: target, sourcePort: "output", targetPort: "reference" },
      ])
    expect(validate()).toBe(false)
    const edge = graph.addEdge({
      source: { cell: source.id, port: "output" },
      target: { cell: "failed-card", port: "reference" },
    })
    Reflect.apply(graph.trigger, graph, ["edge:connected", { edge }])
    expect(graph.getCellById(edge.id)).toBeNull()
    const key = "studio.board.backup:http://board.test:/test:test-board"
    await Bun.sleep(30)
    expect(JSON.parse(localStorage.getItem(key)!).document.draftEdges).toHaveLength(0)
    options.reject = 400
    button(value.container, "刷新状态").click()
    await Bun.sleep(30)
    expect(validate()).toBe(true)
    const next = graph.addEdge({
      source: { cell: source.id, port: "output" },
      target: { cell: "failed-card", port: "reference" },
    })
    Reflect.apply(graph.trigger, graph, ["edge:connected", { edge: next }])
    await Bun.sleep(30)
    expect(JSON.parse(localStorage.getItem(key)!).document.draftEdges).toHaveLength(1)
  } finally {
    value.dispose()
    addNode.mockRestore()
  }
})

test.each([
  ["image.upscale", "uploaded"],
  ["image.cutout", "uploaded"],
  ["image.inpaint", "uploaded"],
  ["image.outpaint", "uploaded"],
  ["image.upscale", "restoration_8k"],
  ["image.upscale", "restoration"],
  ["image.upscale", "super_resolution"],
  ["image.upscale", "uncertain"],
  ["image.upscale", "save-failed"],
  ["image.upscale", "rejected"],
  ["image.cutout", "success"],
  ["image.cutout", "uncertain"],
  ["image.cutout", "save-failed"],
  ["image.cutout", "rejected"],
  ["image.cutout", "prepare-failed"],
  ["image.inpaint", "redraw"],
  ["image.inpaint", "erase"],
  ["image.inpaint", "prompt-only"],
  ["image.inpaint", "uncertain"],
  ["image.inpaint", "save-failed"],
  ["image.inpaint", "rejected"],
  ["image.inpaint", "prepare-failed"],
  ["image.inpaint", "upload-failed"],
  ["image.outpaint", "success"],
  ["image.outpaint", "custom"],
  ["image.outpaint", "uncertain"],
  ["image.outpaint", "save-failed"],
  ["image.outpaint", "rejected"],
  ["image.outpaint", "prepare-failed"],
  ["image.outpaint", "upload-failed"],
] as const)(
  "%s %s creates a connected result card, preserves the source draft and supports further editing",
  async (capability, scenario) => {
    const mode = scenario === "restoration" || scenario === "super_resolution" ? scenario : "restoration_8k"
    const prompt = capability === "image.outpaint" ? scenario === "custom" ? "扩展更多环境" : STUDIO_OUTPAINT_PROMPT : capability === "image.inpaint"
      ? scenario === "erase" ? "消除涂抹区域内的物体" : scenario === "prompt-only" ? "把花瓶改成台灯" : "重绘所选区域"
      : capability === "image.cutout" ? BOARD_CUTOUT_PROMPT : BOARD_UPSCALE_PROMPT
    const source = newBoardCard("upscale-source", "image", { x: 100, y: 100 })
    source.draft.prompt = "保留原来的提示词"
    source.cover = { generationID: "source-result", mediaID: "cover" }
    source.preview = { generationID: "source-result", mediaID: "shown" }
    source.currentGenerationID = "source-result"
    source.taskLinks = [{
      generationID: "source-result", submissionID: crypto.randomUUID(), visible: true,
      snapshot: { prompt: source.draft.prompt, settings: source.draft.settings, references: [] },
    }]
    if (scenario === "uploaded") {
      source.draft.prompt = ""
      source.cover = undefined
      source.preview = undefined
      source.currentGenerationID = undefined
      source.taskLinks = []
      source.uploadedImage = { id: "local-photo", name: "photo.png", mime: "image/png", width: 12000, height: 6000,
        url: "/test/.octo/test-board/uploads/photo.png" }
    }
    const originalSource = source.uploadedImage?.url ?? "https://example.test/original.png"
    const sourceURL = resolveStudioMediaUrl({ value: originalSource, sdkUrl: "http://board.test", directory: "/test" })!
    const originalImage = Object.getOwnPropertyDescriptor(globalThis, "Image")!
    const NativeImage = globalThis.Image
    const images: string[] = []
    const sizes: { width: number; height: number }[] = []
    Object.defineProperty(globalThis, "Image", {
      configurable: true,
      value: class extends NativeImage {
        get naturalWidth() { return 12000 }
        get naturalHeight() { return 6000 }
        set src(value: string) {
          images.push(value)
          queueMicrotask(() => this.dispatchEvent(new Event(scenario === "prepare-failed" ? "error" : "load")))
        }
      },
    })
    const blob = spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback) {
      sizes.push({ width: this.width, height: this.height })
      callback(new Blob(["prepared-source"], { type: "image/jpeg" }))
    })
    const dataURL = spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(`data:image/png;base64,${btoa("composite-image")}`)
    const uploadResponse = Promise.withResolvers<Response>()
    const options: Parameters<typeof setup>[0] = {
      uploadResponses: scenario === "upload-failed" ? [
        ...(capability === "image.outpaint" ? [uploadResponse.promise] : [Promise.resolve(Response.json({ error: "原图上传失败" }, { status: 503 })), uploadResponse.promise]),
      ] : undefined,
      accepted: scenario !== "rejected",
      reject: scenario === "uncertain" ? "network" : undefined,
      saveFailures: scenario === "save-failed" ? 1 : undefined,
      document: { ...emptyBoard(), cards: [source] },
      acceptedResult: {
        id: "accepted-new", status: "succeeded", capability, provider: "internel",
        model: capability === "image.inpaint" ? "inpainting" : capability === "image.cutout" ? "remove_bg" : "magnify", prompt, aspectRatio: "16:9", createdAt: 2,
        images: [{ id: "upscaled-image", url: "https://example.test/upscaled.png", width: 8000, height: 4000 }],
      },
      results: {
        "source-result": {
          id: "source-result", status: "succeeded", capability: "image.generate", provider: "internel",
          model: "seedream-5-pro", prompt: source.draft.prompt, aspectRatio: "16:9", createdAt: 1,
          images: [
            { id: "cover", url: "https://example.test/cover.png" },
            { id: "shown", url: "https://example.test/preview.png", remoteUrl: "https://example.test/original.png" },
          ],
        },
      },
    }
    let value = await setup(options)
    try {
      const node = value.container.querySelector('[data-cell-id="upscale-source"]')!
      node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
      button(value.container, "变清晰").click()
      expect(button(value.container, "变清晰").getAttribute("aria-pressed")).toBe("true")
      expect(value.container.querySelector(".studio-board-composer")).toBeNull()
      if (capability === "image.upscale") {
        const option = value.container.querySelector<HTMLInputElement>(`input[value="${mode}"]`)!
        option.checked = true
        option.dispatchEvent(new Event("change", { bubbles: true }))
        const generate = button(value.container, "生成")
        generate.click()
        generate.click()
      }
      if (capability === "image.cutout") {
        const cutout = button(value.container, "抠图")
        cutout.click()
        expect(cutout.getAttribute("aria-pressed")).toBe("true")
        expect(cutout.disabled).toBe(true)
        expect(button(value.container, "变清晰").getAttribute("aria-pressed")).toBe("false")
        expect(value.container.querySelector(".studio-board-upscale, .studio-board-composer")).toBeNull()
        cutout.click()
      }
      if (capability === "image.inpaint") {
        button(value.container, "智能重绘").click()
        expect(button(value.container, "智能重绘").getAttribute("aria-pressed")).toBe("true")
        expect(button(value.container, "变清晰").getAttribute("aria-pressed")).toBe("false")
        expect(value.container.querySelector(".studio-board-upscale, .studio-board-composer")).toBeNull()
        await Bun.sleep(20)
        if (scenario === "prepare-failed") {
          expect(value.container.querySelector('[role="alert"]')?.textContent).toContain("图片加载失败")
        }
        if (scenario !== "prepare-failed") {
          const generate = button(value.container, "生成")
          expect(generate.disabled).toBe(true)
          const canvas = value.container.querySelector<HTMLCanvasElement>("canvas.studio-inpaint-mask")!
          canvas.setPointerCapture = () => {}
          canvas.hasPointerCapture = () => false
          canvas.getBoundingClientRect = () => new DOMRect(10, 20, 300, 150)
          if (scenario !== "prompt-only") {
            canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 100, clientY: 80 }))
            canvas.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 1, clientX: 150, clientY: 90 }))
            canvas.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, clientX: 150, clientY: 90 }))
            expect(button(value.container, "撤销").disabled).toBe(false)
            button(value.container, "撤销").click()
            expect(generate.disabled).toBe(true)
            button(value.container, "重做").click()
            expect(generate.disabled).toBe(false)
          }
          if (scenario === "prompt-only") {
            const prompt = value.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="智能重绘提示词"]')!
            setPrompt(prompt, "把花瓶改成台灯")
            prompt.dispatchEvent(new Event("input", { bubbles: true }))
          }
          if (scenario === "erase") {
            const erase = value.container.querySelector<HTMLInputElement>('input[value="erase"]')!
            erase.checked = true
            erase.dispatchEvent(new Event("change", { bubbles: true }))
          }
          generate.click()
          generate.click()
        }
      }
      if (capability === "image.outpaint") {
        button(value.container, "扩图").click()
        await Bun.sleep(20)
        expect(button(value.container, "扩图").getAttribute("aria-pressed")).toBe("true")
        expect(button(value.container, "变清晰").getAttribute("aria-pressed")).toBe("false")
        expect(value.container.querySelector(".studio-board-upscale, .studio-board-composer")).toBeNull()
        const generate = button(value.container, "生成")
        expect(generate.disabled).toBe(true)
        if (scenario !== "prepare-failed") {
          expect(value.container.querySelectorAll(".studio-enlarging-handle")).toHaveLength(8)
          button(value.container, "1:1").click()
          expect(generate.disabled).toBe(false)
          // Cancelling a transient expansion must leave the original card untouched.
          button(value.container, "取消").click()
          expect(value.container.querySelector(".studio-board-outpaint-stage")).toBeNull()
          expect(!!value.container.querySelector(".studio-board-composer")).toBe(scenario !== "uploaded")
          button(value.container, "扩图").click()
          await Bun.sleep(20)
          button(value.container, "1:1").click()
          if (scenario === "custom") {
            const promptInput = value.container.querySelector<HTMLInputElement>('[aria-label="扩图提示词"]')!
            promptInput.value = "扩展更多环境"
            promptInput.dispatchEvent(new Event("input", { bubbles: true }))
          }
          button(value.container, "生成").click()
          button(value.container, "处理中…").click()
        }
      }
      await Bun.sleep(80)
      if (scenario === "upload-failed") {
        expect(value.uploads).toHaveLength(capability === "image.outpaint" ? 1 : 2)
        expect(value.requests).toHaveLength(0)
        expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(1)
        expect(button(value.container, "处理中…").disabled).toBe(true)
        uploadResponse.resolve(capability === "image.outpaint" ? Response.json({ error: "原图上传失败" }, { status: 503 }) : Response.json({ path: "/test/.octo/test-board/uploads/composite.png" }))
        await Bun.sleep(50)
        expect(button(value.container, "生成").disabled).toBe(false)
        expect(value.container.querySelector('[role="alert"]')?.textContent).toContain("原图上传失败")
        expect(value.requests).toHaveLength(0)
        expect(value.stored.document.cards).toEqual([source])
        return
      }
      if (scenario === "prepare-failed") {
        expect(value.requests).toHaveLength(0)
        expect(value.uploads).toHaveLength(0)
        expect(value.stored.document.cards).toEqual([source])
        expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(1)
        if (capability === "image.cutout") {
          expect(button(value.container, "抠图").getAttribute("aria-pressed")).toBe("false")
          expect(value.container.querySelector(".studio-board-composer")).not.toBeNull()
        }
        if (capability === "image.inpaint" || capability === "image.outpaint") {
          expect(button(value.container, "生成").disabled).toBe(true)
          button(value.container, "取消").click()
          expect(value.container.querySelector(".studio-board-composer")).not.toBeNull()
        }
        return
      }
      if (scenario === "save-failed" || scenario === "rejected") {
        expect(value.requests).toHaveLength(scenario === "rejected" ? 1 : 0)
        expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(2)
        options.accepted = true
        button(value.container, "重新提交").click()
        await Bun.sleep(80)
      }
      if (scenario === "uncertain") {
        expect(value.requests).toHaveLength(1)
        const pending = structuredClone(value.requests[0])
        expect(JSON.parse(localStorage.getItem("studio.board.backup:http://board.test:/test:test-board")!).pending[0]).toEqual(pending)
        options.reject = undefined
        button(value.container, "刷新状态").click()
        await Bun.sleep(80)
        expect(value.requests[1]).toEqual(pending)
      }
      expect(value.requests).toHaveLength(scenario === "uncertain" || scenario === "rejected" ? 2 : 1)
      expect(value.stored.document.cards).toHaveLength(2)
      expect(images[0]).toBe(sourceURL)
      expect(sizes).toEqual([{ width: 7500, height: 3750 }])
      expect(value.uploads).toHaveLength(capability === "image.inpaint" ? 2 : 1)
      const child = value.stored.document.cards.find((card) => card.id !== source.id)!
      expect(child.position.x).toBeGreaterThan(source.position.x + 304)
      if (capability === "image.outpaint") expect(child.position.y).toBeLessThanOrEqual(source.position.y)
      expect(child.operation).toMatchObject({
        capability, ...(capability === "image.upscale" ? { mode } : {}),
        source: { sourceID: source.id, generationID: scenario === "uploaded" ? "" : "source-result",
          mediaID: source.uploadedImage?.id ?? "shown", image: originalSource },
        sourceImage: "/test/.octo/test-board/uploads/frame.png",
      })
      expect(value.stored.document.draftEdges).toEqual([{
        id: expect.any(String), sourceID: source.id, targetID: child.id, role: "reference", purpose: "derivation",
      }])
      expect(value.requests[0]).toMatchObject({
        capability, prompt,
        board: { cardID: child.id, snapshot: { operation: child.operation, references: [], settings: { count: 1, aspectRatio: capability === "image.outpaint" ? "1:1" : "16:9" } } },
      })
      if (capability === "image.outpaint") expect(child.operation).toMatchObject({
        sourceWidth: 7500, sourceHeight: 3750, left: 0, right: 0, top: 1875, bottom: 1875,
        realWidth: 7500, realHeight: 7500, ratio: "1:1",
      })
      if (capability === "image.cutout") expect(child.operation).not.toHaveProperty("mode")
      if (capability === "image.inpaint") expect(child.operation).toMatchObject({
        generateMode: scenario === "erase" ? "erase" : "qwen_image_edit", brushSize: 40,
        hasDrawing: scenario !== "prompt-only", compositeImage: "/test/.octo/test-board/uploads/composite.png",
      })
      expect(value.stored.document.cards[0]).toEqual(source)
      expect(value.container.querySelector(".studio-board-composer")).toBeNull()
      expect(value.container.querySelector(".studio-board-upscale")).toBeNull()
      expect(value.container.querySelector(".studio-board-media-toolbar")).not.toBeNull()
      if (capability === "image.outpaint") {
        button(value.container, "扩图").click()
        await Bun.sleep(20)
        expect(value.container.querySelector(".studio-board-outpaint")).not.toBeNull()
        button(value.container, "扩图").click()
        expect(value.container.querySelector(".studio-board-outpaint, .studio-board-composer")).toBeNull()
      }
      button(value.container, "变清晰").click()
      expect(value.container.querySelector(".studio-board-upscale")).not.toBeNull()
      button(value.container, "变清晰").click()
      expect(value.container.querySelector(".studio-board-upscale")).toBeNull()
      expect(value.container.querySelector(".studio-board-composer")).toBeNull()
      node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
      expect(promptText(value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt"))).toBe(
        scenario === "uploaded" ? undefined : source.draft.prompt,
      )
      const restored = { ...options, reject: undefined, document: structuredClone(value.stored.document), revision: value.stored.revision }
      value.dispose()
      value = await setup(restored)
      const restoredChild = value.container.querySelector(`[data-cell-id="${child.id}"]`)!
      restoredChild.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      restoredChild.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
      expect(value.container.querySelector(".studio-board-media-toolbar")).not.toBeNull()
      expect(value.container.querySelector(".studio-board-composer, .studio-board-upscale")).toBeNull()
      expect(value.stored.document.cards.find((card) => card.id === child.id)?.operation).toEqual(child.operation)
    } finally {
      Object.defineProperty(globalThis, "Image", originalImage)
      blob.mockRestore()
      dataURL.mockRestore()
      uploadResponse.resolve(Response.json({ path: "/test/.octo/test-board/uploads/composite.png" }))
      value.dispose()
    }
  },
)

test.each(["first-last-frame", "multi-reference"] as const)("image video shortcut restores recent %s settings and keeps the current image", async (videoInputMode) => {
  const source = newBoardCard("recent-video-source", "image")
  source.uploadedImage = { id: "photo", name: "photo.png", mime: "image/png", width: 1200, height: 800, url: "/test/photo.png" }
  const value = await setup({ document: { ...emptyBoard(), cards: [source] } })
  try {
    const preferences = createBoardSettings({ url: "http://board.test", directory: "/test", userIdx: "current-user" })
    preferences.write("video", { ...source.draft.settings, aspectRatio: "16:9", count: 2, duration: "10", quality: "1080", generateAudio: true, videoInputMode })
    preferences.write("image", { ...source.draft.settings, aspectRatio: "3:4", count: 4 })
    const node = value.container.querySelector('[data-cell-id="recent-video-source"]')!
    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    expect(value.container.querySelector(".studio-composer-audio-toggle")).toBeNull()
    button(value.container, "视频生成").click()
    const audio = button(value.container, "音频生成")
    expect(audio.getAttribute("aria-checked")).toBe("true")
    audio.click()
    expect(audio.getAttribute("aria-checked")).toBe("false")
    audio.click()
    const input = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
    expect(promptText(input)).toBe("")
    expect(value.container.querySelectorAll(videoInputMode === "multi-reference" ? ".studio-composer-ref-image" : ".studio-composer-video-image")).toHaveLength(1)
    setPrompt(input, "使用当前图片生成视频")
    input.dispatchEvent(new Event("input", { bubbles: true }))
    button(value.container, "发送新任务").click()
    const deadline = Date.now() + 2000
    while (!value.requests.length && Date.now() < deadline) await Bun.sleep(10)
    expect(value.requests).toHaveLength(1)
    expect(value.requests[0].board.snapshot.settings).toMatchObject({ aspectRatio: "16:9", count: 2, duration: "10", quality: "1080", generateAudio: true, videoInputMode, videoMode: "first_last_frame" })
    expect(value.requests[0].board.snapshot.references).toMatchObject([{ image: source.uploadedImage.url, role: videoInputMode === "multi-reference" ? "reference" : "firstFrame" }])
    expect(value.stored.document.cards[0]).toEqual(source)
    expect(preferences.read("image", true)).toMatchObject({ aspectRatio: "3:4", count: 4 })
  } finally { value.dispose() }
})

test.each(["uploaded", "success", "cancel", "swap", "replace", "multi-reference", "multi-source-only", "remove", "uncertain", "save-failed", "rejected", "no-permission"] as const)(
  "image video shortcut %s uses an independent video draft and pins the displayed source", async (scenario) => {
    const source = newBoardCard("video-source", "image", { x: 100, y: 100 })
    source.draft.prompt = "原图片草稿保持不变"
    source.cover = { generationID: "source-result", mediaID: "cover" }
    source.preview = { generationID: "source-result", mediaID: "shown" }
    source.currentGenerationID = "source-result"
    source.taskLinks = [{ generationID: "source-result", submissionID: crypto.randomUUID(), visible: true,
      snapshot: { prompt: source.draft.prompt, settings: source.draft.settings, references: [] } }]
    if (scenario === "uploaded") {
      source.draft.prompt = ""
      source.cover = undefined
      source.preview = undefined
      source.currentGenerationID = undefined
      source.taskLinks = []
      source.uploadedImage = { id: "local-photo", name: "photo.png", mime: "image/png", width: 1200, height: 800,
        url: "/test/.octo/test-board/uploads/photo.png" }
    }
    const originalSource = source.uploadedImage?.url ?? "https://example.test/original.png"
    const sourceURL = resolveStudioMediaUrl({ value: originalSource, sdkUrl: "http://board.test", directory: "/test" })!
    const options: NonNullable<Parameters<typeof setup>[0]> = {
      document: { ...emptyBoard(), cards: [source] }, video: scenario !== "no-permission", accepted: scenario !== "rejected",
      reject: scenario === "uncertain" ? "network" : undefined, saveFailures: scenario === "save-failed" ? 1 : undefined,
      acceptedResult: { id: "accepted-new", status: "succeeded", capability: "video.generate", provider: "internel",
        model: "seedance", aspectRatio: "1:1", prompt: "镜头向远方推进", createdAt: 2,
        images: [{ id: "video-result", kind: "video", url: "https://example.test/video.mp4" }] },
      results: { "source-result": { id: "source-result", status: "succeeded", capability: "image.generate", provider: "internel",
        model: "seedream-5-pro", aspectRatio: "1:1", prompt: source.draft.prompt, createdAt: 1,
        images: [{ id: "cover", url: "https://example.test/cover.png" },
          { id: "shown", url: "https://example.test/preview.png", remoteUrl: "https://example.test/original.png" }] } },
    }
    let value = await setup(options)
    try {
      const node = value.container.querySelector('[data-cell-id="video-source"]')!
      node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
      const toggle = button(value.container, "视频生成")
      if (scenario === "no-permission") { expect(toggle.disabled).toBe(true); return }
      toggle.click()
      expect(toggle.getAttribute("aria-pressed")).toBe("true")
      expect(value.container.querySelector(".studio-board-composer.video")).not.toBeNull()
      expect(promptText(value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt"))).toBe("")
      expect(value.container.querySelector<HTMLImageElement>(".studio-composer-video-image")?.src).toBe(sourceURL)
      expect(button(value.container, "上传尾帧").disabled).toBe(false)
      expect(button(value.container, "发送新任务").disabled).toBe(false)
      expect(value.stored.document.cards).toEqual([source])
      const prompt = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
      setPrompt(prompt, "镜头向远方推进")
      prompt.dispatchEvent(new Event("input", { bubbles: true }))
      const upload = async (label: string) => {
        button(value.container, label).click()
        const input = value.container.querySelector<HTMLInputElement>('input[type="file"]')!
        const transfer = new DataTransfer()
        transfer.items.add(new File(["frame"], "frame.png", { type: "image/png" }))
        input.files = transfer.files
        input.dispatchEvent(new Event("change", { bubbles: true }))
        await Bun.sleep(60)
      }
      if (scenario === "cancel") {
        button(value.container, "视频设置").click()
        expect(value.container.querySelector('[role="dialog"]')).not.toBeNull()
        prompt.dispatchEvent(new FocusEvent("focusin", { bubbles: true }))
        expect(value.container.querySelector('[role="dialog"]')).toBeNull()
        button(value.container, "视频设置").click()
        prompt.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
        expect(value.container.querySelector('[role="dialog"]')).toBeNull()
        expect(toggle.getAttribute("aria-pressed")).toBe("true")
        toggle.click()
        expect(promptText(value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt"))).toBe(source.draft.prompt)
        expect(value.requests).toHaveLength(0)
        expect(value.stored.document.cards).toEqual([source])
        return
      }
      if (scenario === "swap") {
        button(value.container, "交换首尾帧").click()
        expect(button(value.container, "发送新任务").disabled).toBe(true)
        await upload("上传首帧")
      }
      if (scenario === "replace") await upload("替换首帧")
      if (scenario === "remove") button(value.container, "删除首帧").click()
      if (scenario === "multi-reference" || scenario === "multi-source-only") {
        button(value.container, "首尾帧").click()
        button(value.container, "多图参考").click()
        expect(value.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(1)
        expect(value.container.querySelector<HTMLImageElement>(".studio-composer-ref-image")?.src).toBe(sourceURL)
        button(value.container, "多图参考").click()
        button(value.container, "首尾帧").click()
        expect(value.container.querySelector<HTMLImageElement>(".studio-composer-video-image")?.src).toBe(sourceURL)
        button(value.container, "首尾帧").click()
        button(value.container, "多图参考").click()
        expect(value.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(1)
        if (scenario === "multi-reference") await upload("继续上传参考图")
      }
      const send = button(value.container, "发送新任务")
      expect(send.disabled).toBe(false)
      send.click()
      send.click()
      await Bun.sleep(100)
      if (scenario === "save-failed" || scenario === "rejected") {
        expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(2)
        options.accepted = true
        button(value.container, "重新提交").click()
        await Bun.sleep(100)
      }
      if (scenario === "uncertain") {
        const pending = structuredClone(value.requests[0])
        options.reject = undefined
        button(value.container, "刷新状态").click()
        await Bun.sleep(100)
        expect(value.requests[1]).toEqual(pending)
      }
      expect(value.requests).toHaveLength(scenario === "uncertain" || scenario === "rejected" ? 2 : 1)
      expect(value.stored.document.cards).toHaveLength(2)
      expect(value.stored.document.cards[0]).toEqual(source)
      const child = value.stored.document.cards[1]
      expect(child.kind).toBe("video")
      expect(child.position.x).toBeGreaterThan(source.position.x + 304)
      const refs = value.requests.at(-1)!.board.snapshot.references
      if (scenario === "replace" || scenario === "remove") expect(value.stored.document.draftEdges).toHaveLength(0)
      if (scenario !== "replace" && scenario !== "remove") expect(value.stored.document.draftEdges[0]).toMatchObject({
        sourceID: source.id, targetID: child.id, role: scenario === "swap" ? "lastFrame" : scenario === "multi-reference" || scenario === "multi-source-only" ? "reference" : "firstFrame",
        reference: { mediaID: source.uploadedImage?.id ?? "shown", image: originalSource },
      })
      if (scenario === "multi-reference" || scenario === "multi-source-only") {
        expect(refs).toHaveLength(scenario === "multi-reference" ? 2 : 1)
        expect(refs[0]).toMatchObject({ role: "reference", mediaID: source.uploadedImage?.id ?? "shown", image: originalSource })
      }
      if (scenario === "replace") {
        expect(refs[0].role).toBe("firstFrame")
        expect(refs[0].sourceID.startsWith("upload:")).toBe(true)
      }
      if (scenario === "remove") expect(refs).toHaveLength(0)
      if (!["multi-reference", "multi-source-only", "replace", "remove"].includes(scenario)) expect(refs[0]).toMatchObject({
        sourceID: source.id, generationID: scenario === "uploaded" ? "" : "source-result", mediaID: source.uploadedImage?.id ?? "shown", image: originalSource,
        role: scenario === "swap" ? "lastFrame" : "firstFrame",
      })
      expect(value.requests.at(-1)).toMatchObject({ capability: "video.generate", prompt: "镜头向远方推进",
        board: { snapshot: { settings: { videoInputMode: scenario === "multi-reference" || scenario === "multi-source-only" ? "multi-reference" : "first-last-frame",
          videoMode: scenario === "remove" ? "text" : "first_last_frame", duration: "5", quality: "720", count: 1 } } } })
      expect(value.container.querySelectorAll(".studio-board-media-toolbar button")).toHaveLength(2)
      const restored = { ...options, reject: undefined, document: BoardDocument.parse(value.stored.document), revision: value.stored.revision }
      value.dispose()
      value = await setup(restored)
      expect(value.stored.document.draftEdges).toEqual(restored.document.draftEdges)
      expect(value.stored.document.cards[1].taskLinks[0].snapshot.references).toEqual(refs)
      if (scenario === "success") {
        const deadline = Date.now() + 2000
        while (!value.container.querySelector(`[data-cell-id="${child.id}"]`) && Date.now() < deadline)
          await Bun.sleep(10)
        const childNode = value.container.querySelector(`[data-cell-id="${child.id}"]`)!
        expect(childNode).not.toBeNull()
        childNode.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
        childNode.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
        button(value.container, "首尾帧").click()
        button(value.container, "多图参考").click()
        expect(value.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(1)
        expect(value.container.querySelector<HTMLImageElement>(".studio-composer-ref-image")?.src).toBe(sourceURL)
        expect(value.container.querySelector<SVGElement>(".x6-edge")?.style.display).not.toBe("none")
        button(value.container, "删除参考图 图片").click()
        expect(value.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(0)
        await Bun.sleep(20)
        expect(value.container.querySelectorAll(".x6-edge")).toHaveLength(0)
      }
    } finally { value.dispose() }
  },
)


test.each(["image", "video", "upscale", "cutout", "inpaint", "outpaint", "save-failed", "rejected", "uncertain", "no-permission", "video-edit", "video-replace"] as const)(
  "regenerate %s replays the displayed task without edges or reused task history", async (scenario) => {
    const kind = scenario.startsWith("video") ? "video" : "image"
    const source = newBoardCard("regenerate-source", kind, { x: 100, y: 100 })
    source.draft.prompt = "后来修改的草稿"
    const snapshot = BoardSnapshot.parse({
      prompt: scenario === "upscale" ? BOARD_UPSCALE_PROMPT : scenario === "cutout" ? BOARD_CUTOUT_PROMPT : "原始任务的提示词",
      settings: { styleModel: "seedream-5-pro", count: 2, aspectRatio: "16:9", duration: "8", quality: "1080",
        ...(kind === "video" ? { videoMode: "first_last_frame", videoInputMode: "first-last-frame" } : {}) },
      references: [{ sourceID: "removed-upstream", generationID: "old-reference-task", mediaID: "old-reference", title: "固定原图",
        image: "https://example.test/frozen-reference.png", role: kind === "video" ? "firstFrame" : "reference" }],
    })
    if (["upscale", "cutout", "inpaint", "outpaint"].includes(scenario)) {
      snapshot.settings.count = 1
      snapshot.references = []
      snapshot.operation = {
        ...(scenario === "upscale" ? { capability: "image.upscale", mode: "super_resolution" } as const
          : scenario === "cutout" ? { capability: "image.cutout" } as const
          : scenario === "inpaint" ? { capability: "image.inpaint", compositeImage: "/test/.octo/test-board/uploads/mask.png",
            generateMode: "erase", hasDrawing: true, brushSize: 64 } as const
          : { capability: "image.outpaint", sourceWidth: 600, sourceHeight: 300, left: 100, right: 200, top: 50, bottom: 150,
            realWidth: 900, realHeight: 500 } as const),
        sourceImage: "/test/.octo/test-board/uploads/original.png",
        source: { sourceID: "original-source", generationID: "input-task", mediaID: "input", title: "原始输入",
          image: "https://example.test/input.png", role: "reference" },
      }
      source.operation = snapshot.operation
    }
    source.taskLinks = ["original-result", "latest-result"].map((generationID) => ({
      generationID, submissionID: crypto.randomUUID(), visible: true,
      snapshot: generationID === "original-result" ? snapshot : { ...snapshot, prompt: "较新的历史参数" },
    }))
    source.currentGenerationID = "latest-result"
    source.cover = { generationID: "latest-result", mediaID: "shown" }
    source.preview = { generationID: "original-result", mediaID: "shown" }
    const results = Object.fromEntries(source.taskLinks.map((link) => [link.generationID, {
      id: link.generationID, status: "succeeded", capability: snapshot.operation?.capability ?? (kind === "video" ? "video.generate" : "image.generate"),
      provider: "internel", model: "seedream-5-pro", aspectRatio: "16:9", prompt: link.snapshot.prompt, createdAt: 1,
      images: [{ id: "shown", kind, url: "https://example.test/output.png" }],
    } satisfies StudioGenerationResult]))
    const options: NonNullable<Parameters<typeof setup>[0]> = {
      document: { ...emptyBoard(), cards: [source, newBoardCard("occupied", "image", { x: 524, y: 100 })] }, results,
      accepted: scenario !== "rejected", seedream: scenario !== "no-permission",
      reject: scenario === "uncertain" ? "network" : undefined,
      saveFailures: scenario === "save-failed" ? 1 : undefined,
      acceptedResult: { ...results["original-result"], id: "accepted-new" },
    }
    let value = await setup(options)
    try {
      const node = value.container.querySelector('[data-cell-id="regenerate-source"]')!
      node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
      const regenerate = button(value.container, "再次生成")
      regenerate.click()
      regenerate.click()
      await Bun.sleep(100)
      if (scenario === "no-permission") {
        expect(value.stored.document.cards).toHaveLength(2)
        expect(value.requests).toHaveLength(0)
        return
      }
      if (scenario === "save-failed" || scenario === "rejected") {
        expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(3)
        options.accepted = true
        button(value.container, "重新提交").click()
        await Bun.sleep(100)
      }
      if (scenario === "uncertain") {
        const pending = structuredClone(value.requests[0])
        options.reject = undefined
        button(value.container, "刷新状态").click()
        await Bun.sleep(100)
        expect(value.requests[1]).toEqual(pending)
      }
      expect(value.stored.document.cards).toHaveLength(3)
      expect(value.stored.document.draftEdges).toHaveLength(0)
      expect(value.stored.document.cards[0]).toEqual(source)
      const child = value.stored.document.cards[2]
      expect(child.kind).toBe(kind)
      expect(child.position.y).toBe(source.position.y)
      expect(child.position.x).toBeGreaterThan(524 + 304)
      expect(child.regeneration).toEqual({ sourceID: source.id, generationID: "original-result", snapshot })
      expect(child.taskLinks).toHaveLength(1)
      expect(child.taskLinks[0].generationID).toBe("accepted-new")
      expect(value.requests.at(-1)).toMatchObject({
        capability: snapshot.operation?.capability ?? (kind === "video" ? "video.generate" : "image.generate"),
        prompt: snapshot.prompt, board: { cardID: child.id, snapshot },
      })
      expect(value.requests.at(-1)!.board.replacedGenerationID).toBeUndefined()
      expect(value.requests).toHaveLength(scenario === "uncertain" || scenario === "rejected" ? 2 : 1)
      expect(value.uploads).toHaveLength(0)
      if (scenario !== "video-edit" && scenario !== "video-replace") return
      const restored = { ...options, document: BoardDocument.parse(value.stored.document), revision: value.stored.revision }
      value.dispose()
      value = await setup(restored)
      const childNode = value.container.querySelector(`[data-cell-id="${child.id}"]`)!
      childNode.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      childNode.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
      expect(value.container.querySelector<HTMLImageElement>(".studio-composer-video-image")?.src).toBe(snapshot.references[0].image)
      button(value.container, "首尾帧").click()
      button(value.container, "多图参考").click()
      expect(value.container.querySelector<HTMLImageElement>(".studio-composer-ref-image")?.src).toBe(snapshot.references[0].image)
      button(value.container, "多图参考").click()
      button(value.container, "首尾帧").click()
      if (scenario === "video-replace") {
        button(value.container, "替换首帧").click()
        const input = value.container.querySelector<HTMLInputElement>('input[type="file"]')!
        const transfer = new DataTransfer()
        transfer.items.add(new File(["frame"], "frame.png", { type: "image/png" }))
        input.files = transfer.files
        input.dispatchEvent(new Event("change", { bubbles: true }))
        await Bun.sleep(60)
        const replaced = BoardDocument.parse(JSON.parse(localStorage.getItem("studio.board.backup:http://board.test:/test:test-board")!).document).cards[2]
        expect(replaced.draft.references).toEqual([])
        expect(replaced.draft.assets).toHaveLength(1)
        expect(replaced.regeneration?.snapshot).toEqual(snapshot)
        return
      }
      button(value.container, "交换首尾帧").click()
      await Bun.sleep(40)
      const edited = BoardDocument.parse(JSON.parse(localStorage.getItem("studio.board.backup:http://board.test:/test:test-board")!).document).cards[2]
      expect(edited.draft.references?.[0].role).toBe("lastFrame")
      expect(edited.regeneration?.snapshot).toEqual(snapshot)
      button(value.container, "删除尾帧").click()
      await Bun.sleep(40)
      expect(BoardDocument.parse(JSON.parse(localStorage.getItem("studio.board.backup:http://board.test:/test:test-board")!).document).cards[2].draft.references).toEqual([])
    } finally { value.dispose() }
  },
)

test("Shift selection creates a group and undo removes the group without removing its cards", async () => {
  const value = await setup({ document: { ...emptyBoard(), cards: [
    newBoardCard("group-a", "image", { x: 100, y: 100 }), newBoardCard("group-b", "image", { x: 400, y: 100 }),
  ] } })
  try {
    const select = (id: string, shiftKey = false) => {
      const node = value.container.querySelector(`[data-cell-id="${id}"]`)!
      node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, shiftKey }))
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0, shiftKey }))
    }
    select("group-a")
    select("group-b", true)
    expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(2)
    button(value.container, "创建编组").click()
    await Bun.sleep(40)
    expect(value.container.querySelectorAll('[data-cell-id^="group:"]')).toHaveLength(1)
    button(value.container, "保存").click()
    await Bun.sleep(40)
    expect(value.stored.document.groups[0].cardIDs).toEqual(["group-a", "group-b"])
    value.container.querySelector(".studio-board")!.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }))
    await Bun.sleep(50)
    expect(value.stored.document.groups).toEqual([])
    expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(2)
    expect(value.requests).toHaveLength(0)
  } finally { value.dispose() }
})

test("copy and paste preserve only internal edges and undo preserves newer prompt edits", async () => {
  const a = newBoardCard("copy-a", "image", { x: -100, y: 80 })
  const b = newBoardCard("copy-b", "image", { x: 300, y: 80 })
  const value = await setup({ document: { ...emptyBoard(), cards: [a, b], draftEdges: [
    { id: "copy-edge", sourceID: a.id, targetID: b.id, role: "reference" },
  ] } })
  try {
    const board = value.container.querySelector(".studio-board")!
    const key = (key: string) => board.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true }))
    ;[a, b].forEach((card, index) => {
      const node = value.container.querySelector(`[data-cell-id="${card.id}"]`)!
      node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, shiftKey: !!index }))
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0, shiftKey: !!index }))
    })
    key("c")
    key("v")
    await Bun.sleep(40)
    expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(4)
    button(value.container, "保存").click()
    await Bun.sleep(40)
    expect(value.stored.document.draftEdges).toHaveLength(2)
    expect(value.stored.document.cards.slice(2).map((card) => card.position)).toEqual([{ x: -60, y: 120 }, { x: 340, y: 120 }])
    key("z")
    await Bun.sleep(50)
    expect(value.stored.document.cards.map((card) => card.id)).toEqual([a.id, b.id])
    expect(value.stored.document.draftEdges).toHaveLength(1)
    expect(value.requests).toHaveLength(0)
    button(value.container, "小地图").click()
    expect(value.container.querySelectorAll(".studio-board-minimap svg rect")).toHaveLength(3)
  } finally { value.dispose() }
})

test("the editor retains exactly thirty undo operations within the current open canvas", async () => {
  const value = await setup({ fresh: true, demo: true })
  try {
    const board = value.container.querySelector(".studio-board")!
    const waitForCards = async (count: number) => {
      const deadline = Date.now() + 2000
      while (value.container.querySelectorAll(".studio-board-card").length !== count && Date.now() < deadline)
        await Bun.sleep(10)
      expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(count)
    }
    Array.from({ length: 31 }).forEach(() => button(value.container, "新建图片卡片").click())
    await waitForCards(31)
    await Array.from({ length: 30 }).reduce(async (previous, _, index) => {
      await previous
      board.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }))
      await waitForCards(30 - index)
    }, Promise.resolve())
    expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(1)
    board.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }))
    await Bun.sleep(20)
    expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(1)
    expect(value.requests).toHaveLength(0)
  } finally { value.dispose() }
}, 15000)

test("history extraction creates a read-only result asset without an input area", async () => {
  const source = newBoardCard("extract-source", "image")
  source.cover = { generationID: "extract-task", mediaID: "extract-image" }
  source.taskLinks = [{ generationID: "extract-task", submissionID: "submitted", visible: true,
    snapshot: { prompt: "source", settings: source.draft.settings, references: [] } }]
  const value = await setup({ document: { ...emptyBoard(), cards: [source] }, results: {
    "extract-task": { id: "extract-task", provider: "internel", capability: "image.generate", status: "succeeded", prompt: "source", model: "seedream-5-pro", aspectRatio: "3:2", createdAt: 1,
      images: [{ id: "extract-image", url: "https://example.test/image.png", width: 1200, height: 800 }] },
  } })
  try {
    const node = value.container.querySelector('[data-cell-id="extract-source"]')!
    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    button(value.container, "查看结果 1").click()
    button(value.container, "添加至画布").click()
    button(value.container, "保存").click()
    await Bun.sleep(40)
    const asset = value.stored.document.cards[1]
    expect(asset.mediaSource).toMatchObject({ generationID: "extract-task", mediaID: "extract-image" })
    expect(asset.taskLinks).toEqual([])
    expect(asset.currentGenerationID).toBeUndefined()
    const extracted = value.container.querySelector(`[data-cell-id="${asset.id}"]`)!
    extracted.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    extracted.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    expect(!!value.container.querySelector(".studio-board-composer")).toBe(false)
    expect(button(value.container, "再次生成").disabled).toBe(true)
    expect(value.requests).toHaveLength(0)
  } finally { value.dispose() }
})


test("video card surfaces select and drag while playback and history buttons remain isolated", async () => {
  const card = newBoardCard("video-drag", "video", { x: 100, y: 100 })
  card.currentGenerationID = "video-drag-task"
  card.cover = { generationID: "video-drag-task", mediaID: "video-drag-media" }
  card.taskLinks = [{
    generationID: "video-drag-task", submissionID: "video-drag-submission", visible: true,
    snapshot: { prompt: "视频拖动", settings: card.draft.settings, references: [] },
  }]
  const value = await setup({
    document: { ...emptyBoard(), cards: [card] },
    results: {
      "video-drag-task": {
        id: "video-drag-task", status: "succeeded", capability: "video.generate", provider: "internel",
        model: "video", prompt: "视频拖动", aspectRatio: "1:1", createdAt: 1,
        images: [{ id: "video-drag-media", kind: "video", url: "https://example.test/video-drag.mp4" }],
      },
    },
  })
  try {
    const node = value.container.querySelector<HTMLElement>('[data-cell-id="video-drag"]')!
    const video = node.querySelector("video")!
    const surface = node.querySelector(".studio-video-player")!
    surface.dispatchEvent(new MouseEvent("mouseenter"))
    video.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 110, clientY: 110 }))
    video.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 110, clientY: 110 }))
    video.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    video.click()
    await Bun.sleep(250)
    expect(node.querySelector(".studio-board-card.selected")).not.toBeNull()
    expect(document.activeElement).toBe(value.container.querySelector(".studio-board"))
    expect(video.paused).toBe(false)
    video.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
    expect(value.container.querySelector(".studio-video-player.fullscreen")).toBeNull()
    video.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 110, clientY: 110 }))
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 140, clientY: 130 }))
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    await Bun.sleep(5)
    const pause = button(node, "暂停")
    pause.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 140, clientY: 130 }))
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 200, clientY: 200 }))
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    pause.click()
    expect(video.paused).toBe(true)
    const history = button(node, "查看结果 1")
    history.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 140, clientY: 130 }))
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 200, clientY: 200 }))
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    history.click()
    expect(value.container.querySelector(".studio-board-results")).not.toBeNull()
    button(value.container, "保存").click()
    await Bun.sleep(40)
    expect(value.stored.document.cards[0].position).toEqual({ x: 130, y: 120 })
  } finally {
    value.dispose()
  }
})

test("node drags require five screen pixels, snap near aligned cards and move a selected group member independently", async () => {
  const { Graph } = await import("@antv/x6")
  const addNode = spyOn(Graph.prototype, "addNode")
  const value = await setup({ document: { ...emptyBoard(), cards: [
    newBoardCard("free-a", "image", { x: 101, y: 103 }), newBoardCard("free-b", "image", { x: 401, y: 103 }),
  ], groups: [{ id: "free-group", title: "编组 1", cardIDs: ["free-a", "free-b"] }] } })
  try {
    const result = addNode.mock.results[0]
    if (result.type !== "return") throw new Error("Expected a real node")
    const graph = result.value.model!.graph
    const a = graph.getCellById("free-a")!
    const b = graph.getCellById("free-b")!
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const group = value.container.querySelector('[data-cell-id="group:free-group"]')!
    group.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 90, clientY: 90 }))
    group.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0, clientX: 90, clientY: 90 }))
    expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(0)
    expect(button(value.container, "解除编组")).toBeDefined()
    const node = value.container.querySelector('[data-cell-id="free-a"]')!
    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 110, clientY: 110 }))
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 112, clientY: 112 }))
    expect(a.getBBox().topLeft.toJSON()).toEqual({ x: 101, y: 103 })
    expect(value.container.querySelector<HTMLElement>(".studio-board-composer")?.style.visibility).toBe("")
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 117, clientY: 113 }))
    expect(a.getBBox().topLeft.toJSON()).toEqual({ x: 108, y: 103 })
    expect(value.container.querySelectorAll(".studio-board-guide")).toHaveLength(1)
    expect(b.getBBox().topLeft.toJSON()).toEqual({ x: 401, y: 103 })
    expect(value.container.querySelector<HTMLElement>(".studio-board-composer")?.style.visibility).toBe("hidden")
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    expect(value.container.querySelector<HTMLElement>(".studio-board-composer")?.style.visibility).toBe("")
    document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    await Bun.sleep(5)
    graph.zoomTo(2)
    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 110, clientY: 110 }))
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 123, clientY: 119 }))
    expect(value.container.querySelectorAll(".studio-board-guide")).toHaveLength(0)
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    expect(a.getBBox().topLeft.toJSON()).toEqual({ x: 114.5, y: 107.5 })
    button(value.container, "保存").click()
    await Bun.sleep(40)
    expect(value.stored.document.cards[0].position).toEqual({ x: 114.5, y: 107.5 })
    value.container.querySelector(".studio-board")!.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }))
    await Bun.sleep(40)
    expect(value.stored.document.cards[0].position).toEqual({ x: 108, y: 103 })
    expect(value.requests).toHaveLength(0)
  } finally { value.dispose(); addNode.mockRestore() }
})

test("group drags snap to external cards, release away from alignment and persist relative positions", async () => {
  const value = await setup({ document: { ...emptyBoard(), cards: [
    newBoardCard("snap-a", "image", { x: 100, y: 100 }),
    newBoardCard("snap-b", "image", { x: 400, y: 100 }),
    newBoardCard("snap-target", "image", { x: 420, y: 130 }),
  ], groups: [{ id: "snap-group", title: "编组 1", cardIDs: ["snap-a", "snap-b"] }] } })
  try {
    const group = value.container.querySelector('[data-cell-id="group:snap-group"]')!
    group.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 90, clientY: 90 }))
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 107, clientY: 117 }))
    expect(value.container.querySelectorAll(".studio-board-guide")).toHaveLength(2)
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 140, clientY: 150 }))
    expect(value.container.querySelectorAll(".studio-board-guide")).toHaveLength(0)
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 107, clientY: 117 }))
    expect(value.container.querySelectorAll(".studio-board-guide")).toHaveLength(2)
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    expect(value.container.querySelectorAll(".studio-board-guide")).toHaveLength(0)
    button(value.container, "保存").click()
    await Bun.sleep(40)
    expect(value.stored.document.cards.map(card => card.position)).toEqual([
      { x: 120, y: 130 }, { x: 420, y: 130 }, { x: 420, y: 130 },
    ])
  } finally { value.dispose() }
})

test("dragging group whitespace moves its members together without snapping to each other", async () => {
  const value = await setup({ document: { ...emptyBoard(), cards: [
    newBoardCard("drag-a", "image", { x: 101, y: 103 }), newBoardCard("drag-b", "image", { x: 401, y: 103 }),
  ], groups: [{ id: "drag-group", title: "编组 1", cardIDs: ["drag-a", "drag-b"] }] } })
  try {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const group = value.container.querySelector('[data-cell-id="group:drag-group"]')!
    group.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 90, clientY: 90 }))
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 107, clientY: 113 }))
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    button(value.container, "保存").click()
    await Bun.sleep(40)
    expect(value.stored.document.cards.map(card => card.position)).toEqual([{x:118,y:126},{x:418,y:126}])
  } finally { value.dispose() }
})

test("a video last-frame plus creates a connected upstream draft with a pending frame", async () => {
  const video = newBoardCard("frame-video", "video", { x: 500, y: 200 })
  video.draft.settings.videoInputMode = "first-last-frame"
  const value = await setup({ document: { ...emptyBoard(), cards: [video] } })
  try {
    Object.defineProperty(value.container.querySelector(".studio-board")!, "getBoundingClientRect", { value: () => new DOMRect(0, 0, 1000, 800) })
    const port = value.container.querySelector('[data-cell-id="frame-video"] [port="lastFrame"] circle')!
    port.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: 498, clientY: 350 }))
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 498, clientY: 350 }))
    expect(value.container.querySelector(".studio-board-create-menu")).not.toBeNull()
    await Bun.sleep(30)
    expect(value.container.querySelectorAll(".x6-edge")).toHaveLength(1)
    button(value.container.querySelector<HTMLElement>(".studio-board-create-menu")!, "图片生成").click()
    button(value.container, "保存").click()
    await Bun.sleep(40)
    expect(value.stored.document.cards).toHaveLength(2)
    expect(value.stored.document.draftEdges).toHaveLength(1)
    expect(value.stored.document.draftEdges[0]).toMatchObject({ targetID: video.id, role: "lastFrame" })
    expect(document.querySelector(".floating-notice-message")).toBeNull()
    const node = value.container.querySelector(`[data-cell-id="${video.id}"]`)!
    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    expect(value.container.querySelector(".studio-composer-video-label")?.textContent).toContain("首帧")
    expect(value.container.textContent).toContain("尾帧 · 待生成")
    button(value.container, "删除尾帧").click()
    expect(value.container.textContent).not.toContain("尾帧 · 待生成")
  } finally { value.dispose() }
})

test("trackpad wheel bursts keep reference sensitivity, close creation menus and zoom over the composer", async () => {
  const { Graph } = await import("@antv/x6")
  const addNode = spyOn(Graph.prototype, "addNode")
  const value = await setup({ document: { ...emptyBoard(), cards: [newBoardCard("pinch", "image")] } })
  try {
    const result = addNode.mock.results[0]
    if (result.type !== "return") throw new Error("Expected a real node")
    const graph = result.value.model!.graph
    const canvas = value.container.querySelector(".studio-board-graph")!
    canvas.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, button: 0, clientX: 300, clientY: 300 }))
    expect(value.container.querySelector(".studio-board-create-menu")).not.toBeNull()
    const wheel = (target: Element, deltaY: number) => {
      const event = new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true })
      Object.defineProperties(event, { ctrlKey: {value:true}, clientX:{value:320}, clientY:{value:240} })
      target.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
    }
    wheel(canvas, -8)
    wheel(canvas, -8)
    await Bun.sleep(30)
    expect(graph.zoom()).toBeCloseTo(Math.exp(16 * 0.012))
    expect(value.container.querySelector(".studio-board-create-menu")).toBeNull()
    const node = value.container.querySelector('[data-cell-id="pinch"]')!
    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    wheel(value.container.querySelector(".studio-board-composer")!, 16)
    await Bun.sleep(30)
    expect(graph.zoom()).toBeCloseTo(1)
    const gesture = (type: string, scale: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperties(event, {scale:{value:scale}, clientX:{value:320}, clientY:{value:240}})
      canvas.dispatchEvent(event)
    }
    gesture("gesturestart", 1)
    wheel(canvas, -60)
    gesture("gesturechange", 1.5)
    expect(graph.zoom()).toBeCloseTo(1.5)
    gesture("gestureend", 1.5)
    gesture("gesturestart", 1)
    button(value.container, "素材库").click()
    const end = new Event("gestureend", { bubbles: true, cancelable: true })
    canvas.dispatchEvent(end)
    expect(end.defaultPrevented).toBe(true)
    button(value.container, "关闭资产库").click()
    wheel(canvas, -8)
    await Bun.sleep(30)
    expect(graph.zoom()).toBeCloseTo(1.5 * Math.exp(8 * 0.012))
    expect(value.requests).toHaveLength(0)
  } finally { value.dispose(); addNode.mockRestore() }
})


test("history fullscreen traps focus and returns through image preview; adding all reveals the canvas", async () => {
  const card = newBoardCard("history-focus", "image", {x:100,y:100})
  card.cover = {generationID:"focus-task",mediaID:"focus-0"}
  card.taskLinks = [{generationID:"focus-task",submissionID:"focus-submission",visible:true,snapshot:{prompt:"inputs",settings:card.draft.settings,references:[]}}]
  const value = await setup({document:{...emptyBoard(),cards:[card]},results:{
    "focus-task":{id:"focus-task",status:"succeeded",capability:"image.generate",provider:"internel",model:"seedream-5-pro",prompt:"inputs",aspectRatio:"1:1",createdAt:1,images:[0,1].map(index=>({id:`focus-${index}`,url:`https://example.test/focus-${index}.png`}))}
  }})
  try {
    button(value.container,"查看结果 2").click()
    button(value.container,"历史记录更多操作").click()
    button(value.container,"全屏查看").click()
    await Bun.sleep(0)
    const panel = value.container.querySelector<HTMLElement>(".studio-board-results")!
    expect(panel.getAttribute("aria-modal")).toBe("true")
    expect(panel.querySelectorAll("header button")).toHaveLength(1)
    expect(panel.querySelector('button[aria-label="关闭历史记录"]')).not.toBeNull()
    expect(panel.querySelector('button[aria-label="历史记录更多操作"]')).toBeNull()
    expect(panel.querySelector(".studio-board-history-actions")).toBeNull()
    expect(panel.textContent).not.toContain("返回画布")
    const controls = Array.from(panel.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"))
    controls.at(-1)!.focus()
    controls.at(-1)!.dispatchEvent(new KeyboardEvent("keydown",{key:"Tab",bubbles:true,cancelable:true}))
    expect(document.activeElement).toBe(controls[0])
    const thumbnail = panel.querySelector<HTMLButtonElement>(".studio-board-history-image")!
    thumbnail.focus()
    thumbnail.click()
    await Bun.sleep(0)
    expect(document.activeElement?.getAttribute("aria-label")).toBe("关闭全屏")
    document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))
    expect(document.activeElement).toBe(thumbnail)
    expect(panel.classList.contains("fullscreen")).toBe(true)
    thumbnail.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))
    expect(panel.classList.contains("fullscreen")).toBe(false)
    button(value.container,"历史记录更多操作").click()
    button(value.container,"全部添加至画布").click()
    await Bun.sleep(30)
    await Bun.sleep(180)
    expect(value.container.querySelector(".studio-board-results")).toBeNull()
    expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(3)
    expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(0)
    expect(value.requests).toHaveLength(0)
  } finally {value.dispose()}
})


test("ratio and custom size settings keep an empty canvas node square and incomplete input stays serializable", async () => {
  const { Graph } = await import("@antv/x6")
  const addNode = spyOn(Graph.prototype, "addNode")
  const value = await setup()
  try {
    button(value.container, "新建图片卡片").click()
    const node = addNode.mock.results.find(result => result.type === "return")?.value
    if (!node?.isNode()) throw new Error("Expected an X6 node")
    button(value.container, "图片设置").click()
    button(value.container, "16:9").click()
    expect(node.size()).toEqual({ width: 300, height: 300 })
    button(value.container, "9:16").click()
    expect(node.size()).toEqual({ width: 300, height: 300 })
    button(value.container, "自定义").click()
    const width = value.container.querySelector<HTMLInputElement>('input[placeholder="宽"]')!
    const height = value.container.querySelector<HTMLInputElement>('input[placeholder="高"]')!
    width.value = "2400"
    width.dispatchEvent(new Event("input", { bubbles: true }))
    height.value = "1800"
    height.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(30)
    expect(value.container.querySelector(".studio-image-settings-menu")).not.toBeNull()
    expect(node.size()).toEqual({ width: 300, height: 300 })
    button(value.container, "保存").click()
    await Bun.sleep(30)
    expect(value.stored.document.cards[0].draft.settings).toMatchObject({ isCustom: true, width: 2400, height: 1800 })
    height.value = ""
    height.dispatchEvent(new Event("input", { bubbles: true }))
    await Bun.sleep(30)
    expect(node.size()).toEqual({ width: 300, height: 300 })
    expect(BoardDocument.safeParse(value.stored.document).success).toBe(true)
  } finally { value.dispose(); addNode.mockRestore() }
})

test("group renaming appears over its title and tracks zoom and pan while empty names keep the old title", async () => {
  const { Graph } = await import("@antv/x6")
  const addNode = spyOn(Graph.prototype, "addNode")
  const value = await setup({ document: { ...emptyBoard(), cards: [
    newBoardCard("rename-a", "image", { x: 101, y: 103 }), newBoardCard("rename-b", "image", { x: 401, y: 103 }),
  ], groups: [{ id: "rename-group", title: "原编组", cardIDs: ["rename-a", "rename-b"] }] } })
  try {
    // Groups are laid out after the card nodes and rendered on the following frame.
    await Bun.sleep(30)
    const result = addNode.mock.results[0]
    if (result.type !== "return") throw new Error("Expected a real X6 node")
    const graph = result.value.model!.graph
    const node = graph.getCellById("group:rename-group")!
    expect(node.getAttrs()).toMatchObject({
      label: { fill: "#777", fontSize: 14, refX: 22, refY: -15 },
      iconColor: { floodColor: "#777" },
      groupIcon: { width: 14, height: 14, y: -22, xlinkHref: "/studio/board-group-title.svg" },
    })
    const group = value.container.querySelector('[data-cell-id="group:rename-group"]')!
    group.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    group.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    await Bun.sleep(30)
    expect(node.getAttrs()).toMatchObject({ label: { fill: "#0a59f7" }, iconColor: { floodColor: "#0a59f7" } })
    group.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, button: 0 }))
    await Bun.sleep(0)
    const input = value.container.querySelector<HTMLInputElement>('[aria-label="编组名称"]')!
    const position = () => {
      const box = node.getBBox()
      const point = graph.localToClient(box.x + 22, box.y - 26)
      const bounds = value.container.querySelector(".studio-board")!.getBoundingClientRect()
      return { left: `${point.x - bounds.left}px`, top: `${point.y - bounds.top}px` }
    }
    expect(input.style.left).toBe(position().left)
    expect(input.style.top).toBe(position().top)
    graph.zoomTo(2)
    graph.translate(80, 60)
    await Bun.sleep(30)
    expect(input.style.left).toBe(position().left)
    expect(input.style.top).toBe(position().top)
    expect(input.style.transform).toBe("scale(2)")
    input.value = "  "
    input.dispatchEvent(new Event("input", { bubbles: true }))
    input.dispatchEvent(new FocusEvent("blur"))
    button(value.container, "保存").click()
    await Bun.sleep(40)
    expect(value.stored.document.groups[0].title).toBe("原编组")
    value.container.querySelector(".studio-board")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    await Bun.sleep(30)
    expect(node.getAttrs()).toMatchObject({ label: { fill: "#777" }, iconColor: { floodColor: "#777" } })
  } finally { value.dispose(); addNode.mockRestore() }
})

// Review IDs correspond to script/studio-canvas/catalog.tsv. These exercise the
// production component and real X6 graph; setup controls the HTTP boundary only.
async function canvasReview(options: Parameters<typeof setup>[0] = {}) {
  const { Graph } = await import("@antv/x6")
  const capture = spyOn(Graph.prototype, "addNode")
  using restore = { [Symbol.dispose]: () => capture.mockRestore() }
  const value = await setup({ document: { ...emptyBoard(), cards: [
    newBoardCard("review-a", "image", { x: 100, y: 100 }),
    newBoardCard("review-b", "image", { x: 450, y: 400 }),
  ] }, ...options })
  const first = capture.mock.results.find((result) => result.type === "return")
  const graph = first?.type === "return" ? first.value.model!.graph : undefined
  const board = value.container.querySelector<HTMLElement>(".studio-board")!
  const node = (id: string) => {
    const element = value.container.querySelector<HTMLElement>(`[data-cell-id="${id}"]`)
    if (!element) throw new Error(`Missing review node ${id}`)
    return element
  }
  const select = (id: string, shiftKey = false) => {
    node(id).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, shiftKey }))
    node(id).dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0, shiftKey }))
  }
  const key = (key: string, ctrlKey = false) => board.dispatchEvent(
    new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true }),
  )
  const save = async () => {
    button(value.container, "保存").click()
    await Bun.sleep(40)
  }
  return { ...value, graph, board, node, select, key, save, [Symbol.dispose]: value.dispose }
}

test.each(["copy", "delete", "group"])("marquee replaces a selected group before %s", async (action) => {
  using value = await canvasReview({ document: {
    ...emptyBoard(),
    cards: [
      newBoardCard("old", "image", { x: 100, y: 100 }),
      newBoardCard("b", "image", { x: 600, y: 100 }),
      newBoardCard("c", "image", { x: 600, y: 500 }),
    ],
    groups: [{ id: "original", title: "原编组", cardIDs: ["old"] }],
  } })
  await Bun.sleep(40)
  value.select("group:original")
  expect(value.container.querySelector(".studio-board-group-resize")).not.toBeNull()
  const canvas = value.container.querySelector(".studio-board-graph")!
  canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 580, clientY: 80 }))
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 930, clientY: 850 }))
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  await Bun.sleep(10)
  expect(value.container.querySelector(".studio-board-group-resize")).toBeNull()
  expect(Array.from(value.container.querySelectorAll(".studio-board-card.selected")).map((card) => card.closest("[data-cell-id]")!.getAttribute("data-cell-id")).sort()).toEqual(["b", "c"])
  expect(button(value.container, "创建编组")).toBeDefined()
  if (action === "copy") {
    value.key("c", true)
    value.key("v", true)
  }
  if (action === "delete") value.key("Delete")
  if (action === "group") button(value.container, "创建编组").click()
  await value.save()
  expect(value.stored.document.groups.find((group) => group.id === "original")?.cardIDs).toEqual(["old"])
  if (action === "copy") {
    expect(value.stored.document.groups).toHaveLength(1)
    expect(value.stored.document.cards).toHaveLength(5)
    expect(value.stored.document.cards.slice(3).map((card) => card.title)).toEqual(value.stored.document.cards.slice(1, 3).map((card) => card.title))
  }
  if (action === "delete") expect(value.stored.document.cards.map((card) => card.id)).toEqual(["old"])
  if (action === "group") {
    expect(value.stored.document.groups).toHaveLength(2)
    expect(value.stored.document.groups[1].cardIDs).toEqual(["b", "c"])
  }
})

test("context menu undo of a connected card drag removes old node and edge views", async () => {
  using value = await canvasReview({ document: {
    ...emptyBoard(),
    cards: [
      newBoardCard("review-a", "image", { x: 100, y: 100 }),
      newBoardCard("review-b", "image", { x: 450, y: 400 }),
    ],
    draftEdges: [{ id: "review-edge", sourceID: "review-a", targetID: "review-b", role: "reference" }],
  } })
  const oldNode = value.node("review-a")
  const oldEdge = value.container.querySelector(".x6-edge")!
  expect(oldNode.querySelectorAll(".x6-port")).toHaveLength(2)
  oldNode.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 100, clientY: 100 }))
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 220, clientY: 180 }))
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  await value.save()
  expect(value.stored.document.cards[0].position).toEqual({ x: 220, y: 180 })
  value.graph!.trigger("blank:contextmenu", {
    e: new MouseEvent("contextmenu", { cancelable: true, button: 2, clientX: 700, clientY: 500 }),
  })
  Array.from(value.container.querySelectorAll<HTMLButtonElement>(".studio-board-context button"))
    .find((node) => node.querySelector("span")?.textContent === "撤销")!.click()
  await Bun.sleep(80)
  expect(value.stored.document.cards[0].position).toEqual({ x: 100, y: 100 })
  expect(oldNode.isConnected).toBe(false)
  expect(oldEdge.isConnected).toBe(false)
  expect(value.container.querySelectorAll(".x6-node")).toHaveLength(2)
  expect(value.container.querySelectorAll(".x6-port")).toHaveLength(4)
  expect(value.container.querySelectorAll(".x6-edge")).toHaveLength(1)
})

test("NC-002 NC-004 empty canvas has no nodes and blank drafts cannot send", async () => {
  using value = await canvasReview({ fresh: true, document: emptyBoard() })
  expect(value.container.textContent).toContain("双击画布开启创作")
  expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(0)
  expect(value.creations).toEqual([])
  button(value.container, "新建图片卡片").click()
  await Bun.sleep(40)
  expect(value.container.querySelector<HTMLButtonElement>(".studio-composer-send")!.disabled).toBe(true)
  const input = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
  setPrompt(input, " \n  ")
  input.dispatchEvent(new Event("input", { bubbles: true }))
  expect(value.container.querySelector<HTMLButtonElement>(".studio-composer-send")!.disabled).toBe(true)
  expect(value.requests).toEqual([])
})

test.each(["图片", "视频"])("NC-021 double-click creates one %s draft without generation", async (kind) => {
  using value = await canvasReview()
  const canvas = value.container.querySelector(".studio-board-graph")!
  canvas.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 700, clientY: 500 }))
  button(value.container.querySelector<HTMLElement>(".studio-board-create-menu")!, `${kind}生成`).click()
  await value.save()
  expect(value.stored.document.cards).toHaveLength(3)
  expect(value.stored.document.cards[2].kind).toBe(kind === "图片" ? "image" : "video")
  expect(value.stored.document.cards[2].taskLinks).toEqual([])
  expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(1)
  expect(value.requests).toHaveLength(0)
})

test("NC-017 selected nodes move by the same delta without changing their relative geometry", async () => {
  using value = await canvasReview()
  value.select("review-a")
  value.select("review-b", true)
  value.node("review-a").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 100, clientY: 100 }))
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 123, clientY: 117 }))
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  await value.save()
  expect(value.stored.document.cards.map((card) => card.position)).toEqual([{ x: 123, y: 117 }, { x: 473, y: 417 }])
})

test.each(["review-a", "review-b"])("connected card %s updates edge highlighting when selected, dragged and deselected", async (id) => {
  using value = await canvasReview({ document: {
    ...emptyBoard(),
    cards: [
      newBoardCard("review-a", "image", { x: 100, y: 100 }),
      newBoardCard("review-b", "image", { x: 450, y: 400 }),
    ],
    draftEdges: [{ id: "selection-edge", sourceID: "review-a", targetID: "review-b", role: "reference" }],
  } })
  const edge = value.graph!.getCellById("selection-edge")!
  if (!edge.isEdge()) throw new Error("Expected a connected edge")
  expect(edge.attr<string>("line/stroke")).toBe("#C2C2C2")
  expect(edge.attr<number>("line/strokeWidth")).toBe(1.5)
  value.node(id).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 100, clientY: 100 }))
  expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(1)
  expect(edge.attr<string>("line/stroke")).toBe("#2f6bff")
  expect(edge.attr<number>("line/strokeWidth")).toBe(1.5)
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 123, clientY: 117 }))
  expect(edge.attr<number>("line/strokeWidth")).toBe(1.5)
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  await Bun.sleep(10)
  expect(edge.attr<string>("line/stroke")).toBe("#2f6bff")
  expect(edge.attr<number>("line/strokeWidth")).toBe(1.5)
  Reflect.apply(value.graph!.trigger, value.graph, ["blank:click", { e: new MouseEvent("click", { button: 0 }) }])
  expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(0)
  expect(edge.attr<string>("line/stroke")).toBe("#C2C2C2")
  expect(edge.attr<number>("line/strokeWidth")).toBe(1.5)
})

test("NC-020 minimap tracks graph members and closes without navigation", async () => {
  using value = await canvasReview()
  button(value.container, "小地图").click()
  expect(value.container.querySelectorAll(".studio-board-minimap svg rect")).toHaveLength(3)
  const before = value.graph!.translate()
  value.container.querySelector(".studio-board-minimap svg")!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  expect(value.graph!.translate()).toEqual(before)
  value.select("review-a")
  value.key("Delete")
  expect(value.container.querySelectorAll(".studio-board-minimap svg rect")).toHaveLength(2)
  button(value.container, "小地图").click()
  expect(value.container.querySelector(".studio-board-minimap")).toBeNull()
})

test("legacy card title stays intact when leaving rename without edits", async () => {
  const card = newBoardCard("legacy", "image", { x: 100, y: 100 })
  card.title = "长".repeat(200)
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [card] } })
  const name = value.node(card.id).querySelector<HTMLElement>(".studio-board-card-name")!
  expect(name.title).toBe(card.title)
  expect(name.textContent).toBe(card.title)
  name.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
  value.node(card.id).querySelector(".studio-board-card-title input")!.dispatchEvent(new Event("blur"))
  await value.save()
  expect(value.stored.document.cards[0].title).toBe(card.title)
})

test.each(["新节点 <>& 中文", "", "字".repeat(101)])("NC-024 NC-068 node rename and undo %s", async (title) => {
  using value = await canvasReview()
  const original = value.stored.document.cards[0].title
  value.node("review-a").querySelector(".studio-board-card-title")!
    .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
  const input = value.container.querySelector<HTMLInputElement>('[aria-label="节点名称"]')!
  expect(input.maxLength).toBe(100)
  input.value = title
  input.dispatchEvent(new Event("input", { bubbles: true }))
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  await value.save()
  expect(value.stored.document.cards[0].title).toBe(title ? title.slice(0, 100) : original)
  if (!title) return
  value.key("z", true)
  await Bun.sleep(50)
  expect(value.stored.document.cards[0].title).toBe(original)
})

test("NC-027 separate prompts and parameters survive node switching and multi-select hides input", async () => {
  using value = await canvasReview()
  value.select("review-a")
  const input = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
  setPrompt(input, "A 的草稿")
  input.dispatchEvent(new Event("input", { bubbles: true }))
  button(value.container, "图片设置").click()
  button(value.container, "16:9").click()
  value.select("review-b")
  expect(promptText(value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt"))).toBe("")
  value.select("review-a")
  expect(promptText(value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt"))).toBe("A 的草稿")
  expect(value.container.querySelectorAll(".studio-board-composer")).toHaveLength(1)
  value.select("review-b", true)
  expect(value.container.querySelector(".studio-board-composer")).toBeNull()
  await value.save()
  expect(value.stored.document.cards[0].draft.settings.aspectRatio).toBe("16:9")
  expect(value.stored.document.cards[1].draft.settings.aspectRatio).toBe("1:1")
})

test.each(["Delete", "Backspace", " ", "c", "v", "z", "Enter"])("NC-030 text editing protects graph shortcuts %s", async (key) => {
  using value = await canvasReview()
  value.select("review-a")
  const input = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
  setPrompt(input, "输入法测试")
  input.dispatchEvent(new Event("input", { bubbles: true }))
  input.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true }))
  input.dispatchEvent(new KeyboardEvent("keydown", { key, isComposing: true, bubbles: true, cancelable: true }))
  expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(2)
  expect(value.requests).toHaveLength(0)
  expect(promptText(input)).toBe("输入法测试")
})

test.each(["click", "drag", "reverse", "x6", "blank-edge"] as const)("empty output allows %s connections without a premature notice", async (action) => {
  const source = newBoardCard("empty-source", "image", { x: 100, y: 100 })
  const target = newBoardCard("empty-target", "image", { x: 600, y: 500 })
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [source, target] } })
  Object.defineProperty(value.board, "getBoundingClientRect", { value: () => new DOMRect(0, 0, 1600, 2400) })
  if (action === "x6") {
    expect(Reflect.apply(value.graph!.options.connecting.validateMagnet!, value.graph, [{
      cell: value.graph!.getCellById(source.id), magnet: value.node(source.id).querySelector('[port="output"] circle'),
    }])).toBe(true)
    const edge = value.graph!.addEdge({ source: { cell: source.id, port: "output" }, target: { cell: target.id, port: "reference" } })
    value.graph!.trigger("edge:connected", { edge })
  }
  if (action === "blank-edge") {
    const edge = value.graph!.addEdge({ source: { cell: source.id, port: "output" }, target: { x: 500, y: 500 } })
    value.graph!.trigger("edge:mouseup", { edge })
    await Bun.sleep(10)
  }
  if (action === "click" || action === "drag" || action === "reverse") {
    const start = action === "reverse" ? target : source
    const end = action === "reverse" ? source : target
    const point = value.graph!.localToClient(end.position.x + 150, end.position.y + 150)
    value.node(start.id).querySelector(`[port="${action === "reverse" ? "reference" : "output"}"] circle`)!
      .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: 20, clientY: 20 }))
    if (action !== "click") document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: point.x, clientY: point.y }))
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: point.x, clientY: point.y }))
  }
  expect(document.querySelector(".floating-notice-message")).toBeNull()
  if (action === "click" || action === "blank-edge") {
    expect(value.container.querySelector(".studio-board-create-menu")).not.toBeNull()
    value.key("Escape")
    expect(value.graph!.getEdges()).toHaveLength(0)
    return
  }
  expect(value.graph!.getEdges()).toHaveLength(1)
  expect(value.container.querySelector(".studio-composer-ref-placeholder")?.textContent).toBe("待生成")
  expect(value.container.querySelector(".studio-composer-ref-image")).toBeNull()
  expect(button(value.container, "发送新任务").disabled).toBe(false)
  button(value.container, "发送新任务").click()
  await Bun.sleep(30)
  expect(document.querySelector(".floating-notice-message")?.textContent).toBe("请完成上游生成")
  expect(value.requests).toHaveLength(0)
  await value.save()
  expect(value.stored.document.draftEdges).toHaveLength(1)
  button(value.container, "删除参考图 图片").click()
  expect(value.graph!.getEdges()).toHaveLength(0)
  expect(value.container.querySelector(".studio-composer-ref-placeholder")).toBeNull()
})

test.each([false, true])("switching video reference modes converts roles and disconnects overflow in order (pending: %s)", async (pending) => {
  const sources = Array.from({ length: 5 }, (_, index) => {
    const card = newBoardCard(`mode-source-${index}`, "image", { x: 100, y: index * 400 })
    if (!pending) card.uploadedImage = { id: `image-${index}`, name: `${index}.png`, url: `https://example.test/${index}.png`, mime: "image/png", width: 300, height: 300 }
    return card
  })
  const thumbnail = pending ? ".studio-composer-ref-placeholder" : ".studio-composer-ref-image"
  const frame = pending ? ".studio-composer-video-label" : ".studio-composer-video-image"
  const target = newBoardCard("mode-target", "video", { x: 600, y: 100 })
  target.draft.settings.videoInputMode = "multi-reference"
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [...sources, target],
    draftEdges: sources.slice(0, 4).map((source, index) => ({ id: `mode-edge-${index}`, sourceID: source.id, targetID: target.id, role: "reference" })) } })
  const deadline = Date.now() + 2000
  while (!value.container.querySelector('[data-cell-id="mode-target"]') && Date.now() < deadline) await Bun.sleep(10)
  value.select(target.id)
  expect(value.container.querySelectorAll(thumbnail)).toHaveLength(4)
  button(value.container, "多图参考").click()
  button(value.container, "首尾帧").click()
  expect(value.container.querySelectorAll(frame)).toHaveLength(2)
  expect(value.graph!.getEdges()).toHaveLength(2)
  expect(value.graph!.getEdges().every((edge) => edge.isVisible())).toBe(true)
  expect(value.graph!.getCellById("mode-edge-2")).toBeNull()
  expect(value.graph!.getCellById("mode-edge-3")).toBeNull()
  expect(value.graph!.getEdges().map((edge) => edge.getTargetPortId())).toEqual(["firstFrame", "lastFrame"])
  const connect = (sourceID: string) => {
    const point = value.graph!.localToClient(target.position.x + 10, target.position.y + 150)
    value.node(sourceID).querySelector('[port="output"] circle')!.dispatchEvent(new PointerEvent("pointerdown", {
      bubbles: true, cancelable: true, button: 0, clientX: 20, clientY: 20,
    }))
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: point.x, clientY: point.y }))
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: point.x, clientY: point.y }))
  }
  connect(sources[0].id)
  expect(document.querySelector(".floating-notice-message")?.textContent).toBe("参考连接已存在")
  expect(value.graph!.getEdges()).toHaveLength(2)
  button(value.container, "删除尾帧").click()
  connect(sources[2].id)
  expect(value.graph!.getEdges()).toHaveLength(2)
  expect(value.container.querySelectorAll(frame)).toHaveLength(2)
  button(value.container, "首尾帧").click()
  button(value.container, "多图参考").click()
  expect(value.container.querySelectorAll(thumbnail)).toHaveLength(2)
  expect(value.graph!.getEdges().every((edge) => edge.isVisible() && edge.getTargetPortId() === "reference")).toBe(true)
  await value.save()
  expect(value.stored.document.draftEdges.map((edge) => edge.sourceID)).toEqual([sources[0].id, sources[2].id])
  value.key("z", true)
  await Bun.sleep(30)
  expect(value.graph!.getEdges().map((edge) => edge.getTargetPortId())).toEqual(["firstFrame", "lastFrame"])
  value.select(target.id)
  expect(value.container.querySelectorAll(frame)).toHaveLength(2)
})

test.each([false, true].flatMap((recover) => (["first-last-frame", "multi-reference"] as const).map((mode) => ({ recover, mode }))))(
  "legacy dual-frame cleanup is permanent after loading or recovery ($recover, $mode)", async ({ recover, mode }) => {
  const source = newBoardCard("legacy-ui-source", "image", { x: 100, y: 100 })
  source.cover = { generationID: "source-success", mediaID: "source-image" }
  source.taskLinks = [{ generationID: "source-success", submissionID: crypto.randomUUID(), visible: true,
    snapshot: { prompt: "旧版上游", settings: source.draft.settings, references: [] } }]
  const target = newBoardCard("legacy-ui-target", "video", { x: 600, y: 100 })
  target.draft.prompt = "旧版视频草稿"
  target.draft.settings.videoInputMode = mode
  const thumbnail = mode === "first-last-frame" ? ".studio-composer-video-image" : ".studio-composer-ref-image"
  const count = mode === "first-last-frame" ? 2 : 1
  const edges = (["lastFrame", "firstFrame"] as const).map((role) => ({ id: `legacy-ui-${role}`, sourceID: source.id, targetID: target.id, role }))
  const options = { document: { ...emptyBoard(), cards: [source, target], draftEdges: edges }, backup: recover }
  using value = await canvasReview(options)
  if (recover) {
    const deadline = Date.now() + 2000
    while (!value.container.textContent?.includes("恢复草稿") && Date.now() < deadline) await Bun.sleep(10)
    button(value.container, "恢复草稿").click()
    await Bun.sleep(50)
  }
  const deadline = Date.now() + 2000
  while (!value.container.querySelector('[data-cell-id="legacy-ui-target"]') && Date.now() < deadline) await Bun.sleep(10)
  value.select(target.id)
  expect(value.graph!.getEdges()).toHaveLength(2)
  expect(value.container.querySelectorAll(thumbnail)).toHaveLength(count)
  const input = value.container.querySelector<HTMLElement>("textarea, .studio-board-prompt")!
  setPrompt(input, "编辑历史输入")
  input.dispatchEvent(new Event("input", { bubbles: true }))
  await value.save()
  expect(value.stored.document.draftEdges).toEqual(edges)
button(value.container, mode === "first-last-frame" ? "删除尾帧" : "删除参考图 图片").click()
  expect(document.querySelector(".floating-notice-message")?.textContent).toBe("已清理旧版异常引用，之前的操作记录已清空，无法撤销")
  await value.save()
  const remaining = mode === "first-last-frame" ? 1 : 0
  expect(value.stored.document.draftEdges).toHaveLength(remaining)
  value.key("z", true)
  await Bun.sleep(40)
  expect(value.graph!.getEdges()).toHaveLength(remaining)
  expect(value.stored.document.draftEdges).toHaveLength(remaining)
})

test.each(["firstFrame", "lastFrame"] as const)("canvas rejects duplicate card connections across %s and the other frame port", async (role) => {
  const source = newBoardCard("duplicate-source", "image", { x: 100, y: 100 })
  const target = newBoardCard("duplicate-target", "video", { x: 600, y: 100 })
  target.draft.settings.videoInputMode = "first-last-frame"
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [source, target],
    draftEdges: [{ id: "existing-frame", sourceID: source.id, targetID: target.id, role }] } })
  const deadline = Date.now() + 2000
  while (!value.container.querySelector('[data-cell-id="duplicate-target"]') && Date.now() < deadline) await Bun.sleep(10)
  value.select(target.id)
  const next = role === "firstFrame" ? "lastFrame" : "firstFrame"
  expect(Reflect.apply(value.graph!.options.connecting.validateConnection!, value.graph, [{
    sourceCell: value.graph!.getCellById(source.id), targetCell: value.graph!.getCellById(target.id), sourcePort: "output", targetPort: next,
  }])).toBe(false)
  const edge = value.graph!.addEdge({ source: { cell: source.id, port: "output" }, target: { cell: target.id, port: next } })
  value.graph!.trigger("edge:connected", { edge })
  expect(value.graph!.getCellById(edge.id)).toBeNull()
  expect(value.graph!.getEdges()).toHaveLength(1)
  expect(document.querySelector(".floating-notice-message")?.textContent).toBe("参考连接已存在")
  await value.save()
  expect(value.stored.document.draftEdges).toMatchObject([{ id: "existing-frame", role }])
})

test.each(["missing", "invalid"] as const)("template size inputs recover from %s values when the settings menu closes", async (scenario) => {
  const card = newBoardCard("template-size-input", "image")
  card.draft.settings.styleModel = "qwen"
  card.draft.styleTemplate = { definition: boardStyleTemplate, input: { custom: "主体", mainPrompt: "", extraPrompt: "" } }
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [card] } })
  value.select(card.id)
  button(value.container, "图片设置").click()
  button(value.container, "自定义").click()
  const width = value.container.querySelector<HTMLInputElement>('input[placeholder="宽"]')!
  const height = value.container.querySelector<HTMLInputElement>('input[placeholder="高"]')!
  width.value = scenario === "missing" ? "1200" : "1"
  width.dispatchEvent(new Event("input", { bubbles: true }))
  height.value = scenario === "missing" ? "" : "1"
  height.dispatchEvent(new Event("input", { bubbles: true }))
  expect(button(value.container, "发送新任务").disabled).toBe(false)
  button(value.container, "图片设置").click()
  expect(button(value.container, "发送新任务").disabled).toBe(false)
  await value.save()
  expect(value.stored.document.cards[0].draft.settings.isCustom).toBe(false)
})

test.each(["image", "video"] as const)("pending %s references occupy upload and connection capacity", async (kind) => {
  const sources = Array.from({ length: 5 }, (_, index) => {
    const card = newBoardCard(`pending-${index}`, "image", { x: 100, y: index * 400 })
    card.title = `上游 ${index}`
    return card
  })
  const target = newBoardCard("pending-capacity", kind, { x: 600, y: 100 })
  target.draft.settings.styleModel = "seedream-5-pro"
  target.draft.settings.videoInputMode = "multi-reference"
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [...sources, target],
    draftEdges: sources.slice(0, 4).map((source, index) => ({ id: `pending-edge-${index}`, sourceID: source.id, targetID: target.id, role: "reference" })) } })
  const renderDeadline = Date.now() + 2000
  while (!value.container.querySelector('[data-cell-id="pending-capacity"]') && Date.now() < renderDeadline) await Bun.sleep(10)
  value.select(target.id)
  expect(value.container.querySelectorAll(".studio-composer-ref-placeholder")).toHaveLength(4)
  expect(value.container.querySelector('[aria-label="继续上传参考图"]')).toBeNull()
  const transfer = new DataTransfer()
  transfer.items.add(new File(["image"], "extra.png", { type: "image/png" }))
  const drop = new Event("drop", { bubbles: true, cancelable: true })
  Object.defineProperty(drop, "dataTransfer", { value: transfer })
  value.container.querySelector(".studio-board-composer")!.dispatchEvent(drop)
  expect(document.querySelector(".floating-notice-message")?.textContent).toBe("上传失败：最多上传 4 张参考图。")
  expect(value.uploads).toHaveLength(0)
  const extra = value.graph!.addEdge({ source: { cell: sources[4].id, port: "output" }, target: { cell: target.id, port: "reference" } })
  value.graph!.trigger("edge:connected", { edge: extra })
  expect(value.graph!.getCellById(extra.id)).toBeNull()
  expect(document.querySelector(".floating-notice-message")?.textContent).toBe("参考图数量超过当前模型上限")
  button(value.container, "删除参考图 上游 0").click()
  expect(value.container.querySelectorAll(".studio-composer-ref-placeholder")).toHaveLength(3)
  expect(value.container.querySelector('[aria-label="继续上传参考图"]')).not.toBeNull()
  const allowedDrop = new Event("drop", { bubbles: true, cancelable: true })
  Object.defineProperty(allowedDrop, "dataTransfer", { value: transfer })
  value.container.querySelector(".studio-board-composer")!.dispatchEvent(allowedDrop)
  const deadline = Date.now() + 2000
  while (!value.container.querySelector(".studio-composer-ref-image") && Date.now() < deadline) await Bun.sleep(10)
  expect(value.uploads).toHaveLength(1)
  expect(value.container.querySelectorAll(".studio-composer-ref-placeholder")).toHaveLength(3)
  expect(value.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(1)
  expect(value.container.querySelector('[aria-label="继续上传参考图"]')).toBeNull()
  button(value.container, "发送新任务").click()
  await Bun.sleep(30)
  expect(document.querySelector(".floating-notice-message")?.textContent).toBe("请完成上游生成")
  expect(value.requests).toHaveLength(0)
  if (kind === "image") {
    button(value.container, "Seedream 5.0 Pro").click()
    button(value.container, "千问").click()
    expect(value.container.querySelectorAll(".studio-composer-ref-placeholder")).toHaveLength(2)
    expect(value.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(1)
  }
})

test.each((["image", "video"] as const).flatMap((kind) => [false, true].map((pending) => ({ kind, pending }))))(
  "over-capacity $kind references disable sending and explain the limit (pending: $pending)", async ({ kind, pending }) => {
    const sources = Array.from({ length: 5 }, (_, index) => {
      const card = newBoardCard(`over-capacity-${index}`, "image", { x: 100, y: index * 400 })
      card.title = `上游 ${index}`
      if (!pending) card.uploadedImage = { id: `image-${index}`, name: `${index}.png`, url: `/source-${index}.png`,
        mime: "image/png", width: 300, height: 300 }
      return card
    })
    const target = newBoardCard("over-capacity-target", kind, { x: 600, y: 100 })
    target.draft.prompt = "生成新图片"
    target.draft.settings.styleModel = "seedream-5-pro"
    target.draft.settings.videoInputMode = "multi-reference"
    using value = await canvasReview({ document: { ...emptyBoard(), cards: [...sources, target],
      draftEdges: sources.map((source, index) => ({ id: `over-capacity-edge-${index}`, sourceID: source.id, targetID: target.id, role: "reference" })) } })
    const deadline = Date.now() + 2000
    while (!value.container.querySelector('[data-cell-id="over-capacity-target"]') && Date.now() < deadline) await Bun.sleep(10)
    value.select(target.id)
    const send = button(value.container, "发送新任务")
    expect(send.disabled).toBe(true)
    expect(send.style.pointerEvents).toBe("none")
    // Pointer events hit the wrapper while the native send button stays disabled.
    send.parentElement!.click()
    expect(document.querySelector(".floating-notice-message")?.textContent).toBe("当前模型最多支持 4 张参考图，请移除多余引用")
    const prompt = value.container.querySelector<HTMLElement>(".studio-board-prompt, textarea")!
    prompt.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
    await Bun.sleep(30)
    expect(value.requests).toHaveLength(0)
    expect(document.querySelector(".floating-notice-message")?.textContent).toBe("当前模型最多支持 4 张参考图，请移除多余引用")
    button(value.container, "删除参考图 上游 0").click()
    expect(button(value.container, "发送新任务").disabled).toBe(false)
    button(value.container, "发送新任务").click()
    const sendDeadline = Date.now() + 2000
    while (!pending && !value.requests.length && Date.now() < sendDeadline) await Bun.sleep(10)
    await Bun.sleep(30)
    expect(value.requests).toHaveLength(pending ? 0 : 1)
    if (pending) expect(document.querySelector(".floating-notice-message")?.textContent).toBe("请完成上游生成")
  },
)

test.each((["image", "video"] as const).flatMap((kind) => (["edges", "assets"] as const).flatMap((material) =>
  (["delete", "switch"] as const).map((action) => ({ kind, material, action })),
)))("cleaning excess $kind $material by $action clears prior undo history and starts a fresh boundary", async ({ kind, material, action }) => {
  const sources = Array.from({ length: 5 }, (_, index) => {
    const card = newBoardCard(`cleanup-${index}`, "image", { x: 100, y: index * 400 })
    card.title = `上游 ${index}`
    return card
  })
  const target = newBoardCard("cleanup-target", kind, { x: 600, y: 100 })
  target.draft.prompt = "生成新图片"
  target.draft.settings.styleModel = "seedream-5-pro"
  target.draft.settings.videoInputMode = "multi-reference"
  if (material === "assets") target.draft.assets = sources.map((source) => ({ id: source.id, name: source.title,
    url: `/${source.id}.png`, role: "reference" }))
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [...sources, target], draftEdges: material === "edges"
    ? sources.map((source) => ({ id: `edge-${source.id}`, sourceID: source.id, targetID: target.id, role: "reference" })) : [] } })
  const deadline = Date.now() + 2000
  while (!value.container.querySelector('[data-cell-id="cleanup-target"]') && Date.now() < deadline) await Bun.sleep(10)
  value.select(sources[0].id)
  value.key("c", true)
  value.key("v", true)
  await value.save()
  expect(value.stored.document.cards).toHaveLength(7)
  value.select(target.id)
  expect(button(value.container, "发送新任务").disabled).toBe(true)
  if (action === "delete") button(value.container, "删除参考图 上游 0").click()
  if (action === "switch") {
    button(value.container, kind === "image" ? "Seedream 5.0 Pro" : "多图参考").click()
    button(value.container, kind === "image" ? "千问" : "首尾帧").click()
  }
  expect(document.querySelector(".floating-notice-message")?.textContent).toBe("已清理旧版异常引用，之前的操作记录已清空，无法撤销")
  await value.save()
  const cleaned = structuredClone(value.stored.document)
  value.key("z", true)
  await Bun.sleep(40)
  expect(value.stored.document).toEqual(cleaned)
  expect(value.graph!.getEdges()).toHaveLength(cleaned.draftEdges.length)
  value.select(sources[0].id)
  value.key("c", true)
  value.key("v", true)
  await value.save()
  expect(value.stored.document.cards).toHaveLength(8)
  value.key("z", true)
  const undoDeadline = Date.now() + 2000
  while (value.stored.document.cards.length !== 7 && Date.now() < undoDeadline) await Bun.sleep(10)
  expect(value.stored.document.cards).toHaveLength(7)
  expect(value.stored.document.draftEdges).toEqual(cleaned.draftEdges)
})

test.each((["image", "video"] as const).flatMap((kind) => (["edges", "assets"] as const).map((material) => ({ kind, material }))))(
  "ordinary $kind $material deletion remains undoable", async ({ kind, material }) => {
    const sources = Array.from({ length: 4 }, (_, index) => {
      const card = newBoardCard(`normal-${index}`, "image", { x: 100, y: index * 400 })
      card.title = `上游 ${index}`
      return card
    })
    const target = newBoardCard("normal-target", kind, { x: 600, y: 100 })
    target.draft.settings.styleModel = "seedream-5-pro"
    target.draft.settings.videoInputMode = "multi-reference"
    if (material === "assets") target.draft.assets = sources.map((source) => ({ id: source.id, name: source.title,
      url: `/${source.id}.png`, role: "reference" }))
    using value = await canvasReview({ document: { ...emptyBoard(), cards: [...sources, target], draftEdges: material === "edges"
      ? sources.map((source) => ({ id: `edge-${source.id}`, sourceID: source.id, targetID: target.id, role: "reference" })) : [] } })
    const deadline = Date.now() + 2000
    while (!value.container.querySelector('[data-cell-id="normal-target"]') && Date.now() < deadline) await Bun.sleep(10)
    value.select(target.id)
    const count = () => material === "edges" ? value.stored.document.draftEdges.length
      : value.stored.document.cards.find((card) => card.id === target.id)!.draft.assets.length
    button(value.container, "删除参考图 上游 0").click()
    await value.save()
    expect(count()).toBe(3)
    value.key("z", true)
    const undoDeadline = Date.now() + 2000
    while (count() !== 4 && Date.now() < undoDeadline) await Bun.sleep(10)
    expect(count()).toBe(4)
    expect(document.querySelector(".floating-notice-message")?.textContent).not.toBe("已清理旧版异常引用，之前的操作记录已清空，无法撤销")
  },
)

test.each(["image", "video"] as const)("recovering an obsolete excess %s upload draft discards cleaned references and shows a floating notice", async (kind) => {
  const card = newBoardCard("recovery-target", kind)
  card.draft.prompt = "历史草稿"
  card.draft.settings.styleModel = "seedream-5-pro"
  card.draft.settings.videoInputMode = "multi-reference"
  card.draft.assets = Array.from({ length: 5 }, (_, index) => ({ id: `upload-${index}`, name: `${index}.png`,
    url: `/test/.octo/test-board/uploads/${index}.png`, role: "reference" }))
  const remote = BoardDocument.parse({ ...emptyBoard(), cards: [card] })
  remote.cards[0].draft.assets.pop()
  const token = crypto.randomUUID()
  using value = await canvasReview({ document: remote, backupValue: JSON.stringify({ creationID: crypto.randomUUID(), revision: 0,
    document: { ...emptyBoard(), cards: [card], restoreReferenceRequests: [{ token, cardID: card.id }] }, pending: [] }) })
  const deadline = Date.now() + 2000
  while (!value.container.textContent?.includes("恢复草稿") && Date.now() < deadline) await Bun.sleep(10)
  button(value.container, "恢复草稿").click()
  expect(document.querySelector(".floating-notice-message")?.textContent).toBe("已清理旧版异常引用，之前的操作记录已清空，无法撤销")
  button(value.container, "保存").click()
  await Bun.sleep(40)
  expect(value.stored.document.cards[0].draft.assets).toHaveLength(4)
  expect(Object.keys(value.stored.document)).not.toContain("restoreReferenceRequests")
})

test("pending reference thumbnails become real images when the upstream generation succeeds", async () => {
  const source = newBoardCard("pending-success", "image", { x: 100, y: 100 })
  source.draft.prompt = "生成上游"
  const target = newBoardCard("pending-success-target", "image", { x: 600, y: 100 })
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [source, target],
    draftEdges: [{ id: "pending-success-edge", sourceID: source.id, targetID: target.id, role: "reference" }] },
    accepted: true, acceptedResult: { id: "accepted-new", status: "succeeded", capability: "image.generate", provider: "internel", model: "seedream-5-pro",
      prompt: "生成上游", aspectRatio: "1:1", createdAt: 1, images: [{ id: "new-image", url: "https://example.test/new-image.png" }] } })
  value.select(target.id)
  expect(value.container.querySelectorAll(".studio-composer-ref-placeholder")).toHaveLength(1)
  button(value.container, "引用参考").click()
  expect(value.container.querySelectorAll(".studio-at-menu-item")).toHaveLength(0)
  value.select(source.id)
  button(value.container, "发送新任务").click()
  const deadline = Date.now() + 2000
  while (!value.requests.length && Date.now() < deadline) await Bun.sleep(10)
  await Bun.sleep(100)
  value.select(target.id)
  expect(!!value.container.querySelector(".studio-composer-ref-placeholder")).toBe(false)
  expect(value.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(1)
  expect(value.container.querySelector(".studio-composer-ref-image")?.getAttribute("src")).toBe("https://example.test/new-image.png")
})

test.each((["running", "failed", "succeeded"] as const).flatMap((status) =>
  (["image", "video"] as const).map((kind) => ({ status, kind })),
))("connected $kind references survive source regeneration as $status and reopening", async ({ status, kind }) => {
  const source = newBoardCard("retained-source", "image", { x: 100, y: 100 })
  source.draft.prompt = "重新生成上游"
  source.cover = { generationID: "retained-success", mediaID: "retained-image" }
  source.preview = source.cover
  source.currentGenerationID = "retained-success"
  source.taskLinks = [{ generationID: "retained-success", submissionID: "retained-submission", visible: true,
    snapshot: { prompt: "原成功图片", settings: source.draft.settings, references: [] } }]
  const target = newBoardCard("retained-target", kind, { x: 600, y: 100 })
  target.draft.prompt = "使用上游成功图片"
  const role = kind === "video" ? "firstFrame" : "reference"
  const thumbnail = kind === "video" ? ".studio-composer-video-image" : ".studio-composer-ref-image"
  const success: StudioGenerationResult = {
    id: "retained-success", status: "succeeded", capability: "image.generate", provider: "internel", model: "seedream-5-pro",
    prompt: "原成功图片", aspectRatio: "1:1", createdAt: 1,
    images: [{ id: "retained-image", url: "https://example.test/retained.png" }],
  }
  const latest: StudioGenerationResult = {
    ...success, id: "accepted-new", status, createdAt: 2, error: status === "failed" ? "再次生成失败" : undefined,
    images: status === "succeeded" ? [{ id: "updated-image", url: "https://example.test/updated.png" }] : [],
  }
  let value = await canvasReview({ document: { ...emptyBoard(), cards: [source, target],
    draftEdges: [{ id: "retained-edge", sourceID: source.id, targetID: target.id, role }] },
    results: { [success.id]: success, [latest.id]: latest }, accepted: true,
    acceptedResult: status === "succeeded" ? { ...latest, status: "running", images: [] } : latest })
  try {
    const readyDeadline = Date.now() + 2000
    while (!value.container.querySelector('[data-cell-id="retained-source"]') && Date.now() < readyDeadline) await Bun.sleep(10)
    value.select(source.id)
    button(value.container, "发送新任务").click()
    await Bun.sleep(100)
    expect(value.requests).toHaveLength(1)
    if (status === "failed") expect(value.node(source.id).querySelector(".studio-board-card-placeholder.failure")).not.toBeNull()
    value.select(target.id)
    const expected = status === "succeeded"
      ? { generationID: latest.id, mediaID: "updated-image", image: "https://example.test/updated.png" }
      : { generationID: success.id, mediaID: "retained-image", image: "https://example.test/retained.png" }
    expect(value.container.querySelector(thumbnail)?.getAttribute("src")).toBe(expected.image)
    expect(button(value.container, "发送新任务").disabled).toBe(false)
    await value.save()
    const saved = structuredClone(value.stored.document)
    value.dispose()
    value = await canvasReview({ document: saved, results: { [success.id]: success, [latest.id]: latest },
      accepted: true, acceptedResults: [{ ...latest, id: "downstream-new", status: "succeeded", images: [] }] })
    const reopenDeadline = Date.now() + 2000
    while (!value.container.querySelector('[data-cell-id="retained-target"]') && Date.now() < reopenDeadline) await Bun.sleep(10)
    value.select(target.id)
    expect(value.container.querySelector(thumbnail)?.getAttribute("src")).toBe(expected.image)
    expect(button(value.container, "发送新任务").disabled).toBe(false)
    button(value.container, "发送新任务").click()
    await Bun.sleep(100)
    expect(value.requests).toHaveLength(1)
    expect(value.requests[0].board.snapshot.references).toMatchObject([{ sourceID: source.id, role, ...expected }])
    expect(value.graph!.getCellById("retained-edge")).not.toBeNull()
  } finally { value.dispose() }
})

test.each(
  [100, 450, 800].flatMap((x) => ["output", "reference"].flatMap((port) =>
    (["image", "video"] as const).map((kind) => ({ x, port, kind })),
  )),
)("dragging $port with source x=$x to $kind preserves endpoint direction", async ({ x, port, kind }) => {
  const source = newBoardCard("direction-source", "image", { x, y: 100 })
  source.uploadedImage = { id: "direction-image", name: "source.png", mime: "image/png", width: 300, height: 300, url: "https://example.test/source.png" }
  const target = newBoardCard("direction-target", kind, { x: 450, y: 500 })
  if (kind === "video") target.draft.settings.videoInputMode = "multi-reference"
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [source, target] } })
  const start = port === "output" ? source : target
  const end = port === "output" ? target : source
  const point = value.graph!.localToClient(end.position.x + 10, end.position.y + 150)
  const circle = value.node(start.id).querySelector(`[port="${port}"] circle`)!
  circle.dispatchEvent(new PointerEvent("pointerdown", {
    bubbles: true, cancelable: true, button: 0, clientX: 20, clientY: 20,
  }))
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: point.x, clientY: point.y }))
  expect(value.node(end.id).classList.contains("studio-board-link-target")).toBe(true)
  expect(value.node(end.id).querySelector(".studio-board-card-title")?.getAttribute("data-link-hint"))
    .toBe(port === "output" ? "松开后作为输出" : "松开后作为输入")
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: point.x, clientY: point.y }))
  const edge = value.graph!.getEdges()[0]
  expect(edge.getSource()).toMatchObject({ cell: source.id, port: "output" })
  expect(edge.getTarget()).toMatchObject({ cell: target.id, port: "reference" })
  await value.save()
  expect(value.stored.document.draftEdges).toHaveLength(1)
  expect(value.stored.document.draftEdges[0]).toMatchObject({ sourceID: source.id, targetID: target.id, role: "reference" })
  const view = value.graph!.findViewByCell(edge)!
  if (!view.isEdgeView()) throw new Error("Expected a rendered connection")
  expect(view.sourcePoint.x).toBe(x + 300)
  expect(view.targetPoint.x).toBe(450)
})

test.each([false, true])("right-to-left video connection fills the next frame slot (first occupied: %s)", async (occupied) => {
  const source = newBoardCard("frame-source", "image", { x: 800, y: 100 })
  source.uploadedImage = { id: "frame-image", name: "source.png", mime: "image/png", width: 300, height: 300, url: "https://example.test/source.png" }
  const target = newBoardCard("frame-target", "video", { x: 100, y: 500 })
  target.draft.settings.videoInputMode = "first-last-frame"
  using value = await canvasReview({ document: {
    ...emptyBoard(),
    cards: [source, target, newBoardCard("existing-source", "image", { x: 100, y: 100 })],
    draftEdges: occupied
      ? [{ id: "existing-frame", sourceID: "existing-source", targetID: target.id, role: "firstFrame" }]
      : [],
  } })
  const point = value.graph!.localToClient(110, 650)
  value.node(source.id).querySelector('[port="output"] circle')!.dispatchEvent(new PointerEvent("pointerdown", {
    bubbles: true, cancelable: true, button: 0, clientX: 20, clientY: 20,
  }))
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: point.x, clientY: point.y }))
  expect(value.node(target.id).classList.contains("studio-board-link-target")).toBe(true)
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: point.x, clientY: point.y }))
  await value.save()
  expect(value.stored.document.draftEdges).toHaveLength(occupied ? 2 : 1)
  expect(value.stored.document.draftEdges.at(-1)).toMatchObject({
    sourceID: source.id, targetID: target.id, role: occupied ? "lastFrame" : "firstFrame",
  })
})

test("NC-032 moving an upstream card past its target preserves the rendered edge direction", async () => {
  const a = newBoardCard("review-a", "image", { x: 100, y: 100 })
  const b = newBoardCard("review-b", "image", { x: 450, y: 400 })
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [a, b], draftEdges: [
    { id: "review-edge", sourceID: a.id, targetID: b.id, role: "reference" },
  ] } })
  const source = value.graph!.getCellById(a.id)!
  if (!source.isNode()) throw new Error("Expected source node")
  source.position(900, 100)
  await value.save()
  const edge = value.graph!.getCellById("review-edge")!
  if (!edge.isEdge()) throw new Error("Expected edge")
  expect(edge.getSourceCellId()).toBe(a.id)
  expect(edge.getTargetCellId()).toBe(b.id)
  expect(value.stored.document.draftEdges[0]).toMatchObject({ sourceID: a.id, targetID: b.id })
})

test.each(["reference", "output"])("NC-033 NC-034 clicking %s creates a preview that Escape removes", async (port) => {
  const source = newBoardCard("review-a", "image", { x: 100, y: 100 })
  source.cover = { generationID: "source-success", mediaID: "source-image" }
  source.taskLinks = [{ generationID: "source-success", submissionID: "source-submission", visible: true,
    snapshot: { prompt: "来源图片", settings: source.draft.settings, references: [] } }]
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [source, newBoardCard("review-b", "image", { x: 450, y: 400 })] } })
  value.board.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 800)
  const circle = value.node("review-a").querySelector(`[port="${port}"] circle`)!
  circle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: 200, clientY: 200 }))
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 200, clientY: 200 }))
  expect(value.container.querySelector(".studio-board-create-menu")).not.toBeNull()
  // X6 renders added and removed edge views on its next scheduled frame.
  await Bun.sleep(30)
  expect(value.container.querySelectorAll(".x6-edge")).toHaveLength(1)
  if (port === "reference") expect(value.container.querySelector(".studio-board-create-menu")!.textContent).not.toContain("视频生成")
  value.key("Escape")
  await Bun.sleep(30)
  expect(value.container.querySelector(".studio-board-create-menu")).toBeNull()
  expect(value.container.querySelectorAll(".x6-edge")).toHaveLength(0)
  expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(2)
})

test.each([
  { kind: "image", seedream: true, video: true, limit: 4 },
  { kind: "image", seedream: false, video: false, limit: 3 },
  { kind: "video", seedream: false, video: true, limit: 4 },
] as const)("selection generation %o respects permissions and undoes all links together", async (options) => {
  const cards = [4, 3, 2, 1, 0].map((i) => {
    const card = newBoardCard(String(i), "image", { x: 100, y: i * 350 })
    card.uploadedImage = {
      id: `image-${i}`, name: `${i}.png`, url: `/source-${i}.png`, mime: "image/png", width: 300, height: 300,
    }
    return card
  })
  cards.push(newBoardCard("empty", "image", { x: 450, y: 320 }))
  cards.push(newBoardCard("clip", "video", { x: 450, y: 0 }))
  using value = await canvasReview({ ...options, document: { ...emptyBoard(), cards } })
  await Bun.sleep(50)
  cards.forEach((card, i) => value.select(card.id, i > 0))
  const tools = value.container.querySelector<HTMLElement>(".studio-board-selection-tools")!
  expect(Array.from(tools.querySelectorAll("button"), (item) => item.textContent?.trim())).toEqual(
    options.video ? ["创建编组", "图片生成", "视频生成", "整理"] : ["创建编组", "图片生成", "整理"],
  )
  button(tools, options.kind === "video" ? "视频生成" : "图片生成").click()
  await value.save()
  const document = value.stored.document
  expect(document.cards).toHaveLength(cards.length + 1)
  const target = document.cards.at(-1)!
  expect(target.kind).toBe(options.kind)
  expect(target.position).toEqual({ x: 870, y: 700 })
  if (options.kind === "video") expect(target.draft.settings.videoInputMode).toBe("multi-reference")
  if (options.kind === "image") expect(target.draft.settings.styleModel).toBe(options.seedream ? "seedream-5-pro" : "qwen")
  expect(document.draftEdges.map((edge) => [edge.sourceID, edge.targetID, edge.role])).toEqual(
    Array.from({ length: options.limit }, (_, i) => [String(i), target.id, "reference"]),
  )
  value.key("z", true)
  await Bun.sleep(50)
  expect(value.stored.document.cards).toHaveLength(cards.length)
  expect(value.stored.document.draftEdges).toEqual([])
})

test.each(["queued", "running", "failed", "abnormal"] as const)(
  "selection generation skips a historical cover when task status is %s",
  async (status) => {
    const history = canvasReviewHistory(1)
    const card = history.document.cards[0]
    card.currentGenerationID = "latest"
    card.taskLinks.push({ ...card.taskLinks[0], generationID: "latest", submissionID: crypto.randomUUID() })
    const blank = newBoardCard("blank", "image", { x: 500, y: 100 })
    blank.draft.prompt = "尚未生成"
    using value = await canvasReview({
      document: { ...emptyBoard(), cards: [card, blank] },
      results: {
        ...history.results,
        latest: { ...history.results["history-review-task"], id: "latest", status, images: [] },
      },
    })
    expect(value.node(card.id).querySelector(".studio-board-card-task")).not.toBeNull()
    value.select(card.id)
    value.select(blank.id, true)
    const tools = value.container.querySelector<HTMLElement>(".studio-board-selection-tools")!
    expect(button(tools, "图片生成").disabled).toBe(true)
    expect(button(tools, "视频生成").disabled).toBe(true)
  },
)

test("selection generation connects a displayed result and skips a blank image", async () => {
  const history = canvasReviewHistory(1)
  history.document.cards.push(newBoardCard("blank", "image", { x: 500, y: 100 }))
  using value = await canvasReview(history)
  value.select("history-review")
  value.select("blank", true)
  button(value.container, "图片生成").click()
  await value.save()
  expect(value.stored.document.draftEdges.map((edge) => edge.sourceID)).toEqual(["history-review"])
})

test("NC-051 NC-052 NC-053 NC-057 groups are single-level and ungrouping preserves nodes", async () => {
  using value = await canvasReview()
  expect(value.container.querySelector(".studio-board-selection-tools")).toBeNull()
  value.select("review-a")
  expect(value.container.querySelector(".studio-board-selection-tools")).toBeNull()
  value.select("review-b", true)
  button(value.container, "创建编组").click()
  await value.save()
  const group = value.stored.document.groups[0]
  const bounds = value.graph!.getCellById(`group:${group.id}`)!.getBBox()
  expect(bounds.x).toBe(82)
  expect(bounds.y).toBe(82)
  expect(bounds.right).toBe(768)
  expect(bounds.bottom).toBe(718)
  button(value.container, "解除编组").click()
  await value.save()
  expect(value.stored.document.groups).toEqual([])
  expect(value.stored.document.cards.map((card) => card.id)).toEqual(["review-a", "review-b"])
  value.select("review-a")
  value.select("review-b", true)
  button(value.container, "创建编组").click()
  value.select("review-a")
  value.select("review-b", true)
  const regroup = button(value.container, "创建编组")
  expect(regroup.disabled).toBe(true)
  // Bypass the disabled UI to verify the action also protects group membership.
  regroup.disabled = false
  regroup.click()
  await value.save()
  expect(value.stored.document.groups).toHaveLength(1)
  expect(value.stored.document.groups[0].cardIDs).toEqual(["review-a", "review-b"])
})

test.each(["whole", "partial", "mixed", "cross", "free"] as const)("marquee grouping respects existing membership for %s selections", async (scenario) => {
  const ids = scenario === "whole" ? ["a", "b", "c"] : scenario === "partial" ? ["a", "c"] : scenario === "mixed" ? ["a", "free"] : scenario === "cross" ? ["a", "d"] : ["free", "other"]
  const groups = [
    { id: "first", title: "原编组", cardIDs: ["a", "b", "c"] },
    { id: "second", title: "其他编组", cardIDs: ["d"] },
  ]
  using value = await canvasReview({ document: {
    ...emptyBoard(),
    cards: ["a", "b", "c", "d", "free", "other"].map((id, index) => newBoardCard(id, "image", {
      x: ids.includes(id) ? 100 + ids.indexOf(id) * 400 : 2000 + index * 400,
      y: 100,
    })),
    groups,
  } })
  await value.save()
  const before = structuredClone(value.stored.document.groups)
  const canvas = value.container.querySelector(".studio-board-graph")!
  canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 80, clientY: 80 }))
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 1250, clientY: 450 }))
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  await Bun.sleep(10)
  expect(Array.from(value.container.querySelectorAll(".studio-board-card.selected")).map((card) => card.closest("[data-cell-id]")!.getAttribute("data-cell-id")).sort()).toEqual([...ids].sort())
  const create = button(value.container, "创建编组")
  expect(create.disabled).toBe(scenario !== "free")
  expect(button(value.container, "整理").disabled).toBe(scenario !== "whole" && scenario !== "free")
  create.disabled = false
  create.click()
  await value.save()
  expect(value.stored.document.groups.slice(0, 2)).toEqual(before)
  expect(value.stored.document.groups).toHaveLength(scenario === "free" ? 3 : 2)
  if (scenario === "free") expect(value.stored.document.groups[2].cardIDs).toEqual(ids)
})

test("viewport transforms reuse world geometry and member changes preserve fixed group frames", async () => {
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [
    newBoardCard("perf-a", "image", { x: 100, y: 100 }),
    newBoardCard("perf-b", "image", { x: 500, y: 400 }),
  ], groups: [{ id: "perf-group", title: "性能编组", cardIDs: ["perf-a", "perf-b"] }] } })
  await Bun.sleep(60)
  const graph = value.graph!
  const member = graph.getCellById("perf-a")!
  const group = graph.getCellById("group:perf-group")!
  if (!member.isNode() || !group.isNode()) throw new Error("Missing performance test nodes")
  const reads = spyOn(member, "getBBox")
  const attributes = spyOn(group, "attr")
  const positions = spyOn(group, "position")
  const sizes = spyOn(group, "resize")
  try {
    graph.translate(120, -80)
    graph.zoom(0.2)
    await Bun.sleep(50)
    graph.translate(150, -100)
    await Bun.sleep(50)
    expect(reads).not.toHaveBeenCalled()
    expect(attributes).not.toHaveBeenCalled()
    expect(positions).not.toHaveBeenCalled()
    expect(sizes).not.toHaveBeenCalled()
    member.position(-100, -200)
    await Bun.sleep(50)
    expect(group.getBBox().x).toBe(82)
    expect(group.getBBox().y).toBe(82)
    member.resize(1000, 900)
    await Bun.sleep(50)
    expect(group.getBBox().right).toBe(818)
    expect(group.getBBox().bottom).toBe(718)
    expect(sizes).not.toHaveBeenCalled()
    value.select("group:perf-group")
    await Bun.sleep(50)
    expect(group.getAttrs().body?.stroke).toBe("#1e7bff")
    value.select("perf-a")
    await Bun.sleep(50)
    expect(group.getAttrs().body?.stroke).toBe("transparent")
  } finally {
    reads.mockRestore()
    attributes.mockRestore()
    positions.mockRestore()
    sizes.mockRestore()
  }
})

test.each(["水平排列", "垂直排列"])("NC-058 NC-059 NC-066 arranging %s uses actual dimensions and can undo", async (direction) => {
  const a = newBoardCard("review-a", "image", { x: 100, y: 400 })
  a.draft.settings.aspectRatio = "16:9"
  const b = newBoardCard("review-b", "image", { x: 450, y: 100 })
  b.draft.settings.aspectRatio = "9:16"
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [a, b] } })
  value.select(a.id)
  value.select(b.id, true)
  value.graph!.zoomTo(1.5)
  value.graph!.translate(130, -70)
  const viewport = { zoom: value.graph!.zoom(), translation: value.graph!.translate() }
  button(value.container, "整理").click()
  button(value.container, direction).click()
  await value.save()
  const boxes = [a, b].map((card) => value.graph!.getCellById(card.id)!.getBBox())
  if (direction === "水平排列") {
    expect(boxes[1].x - boxes[0].right).toBe(40)
    expect(boxes[1].y).toBe(boxes[0].y)
  }
  if (direction === "垂直排列") {
    expect(boxes[0].y - boxes[1].bottom).toBe(36)
    expect(boxes[0].x).toBe(boxes[1].x)
  }
  expect(value.graph!.zoom()).toBe(viewport.zoom)
  expect(value.graph!.translate()).toEqual(viewport.translation)
  value.key("z", true)
  await Bun.sleep(50)
  expect(value.stored.document.cards.map((card) => card.position)).toEqual([a.position, b.position])
})

test.each([
  ["水平排列", false], ["垂直排列", false], ["水平排列", true], ["垂直排列", true],
] as const)("marquee %s moves complete groups atomically with free cards (multiple groups: %s)", async (direction, multiple) => {
  const initial = {
    ...emptyBoard(),
    cards: [
      newBoardCard("a", "image", { x: 100, y: 100 }),
      newBoardCard("b", "image", { x: 500, y: 100 }),
      newBoardCard("free", "image", { x: 1100, y: 450 }),
      ...(multiple ? [newBoardCard("c", "image", { x: 100, y: 650 }), newBoardCard("d", "image", { x: 500, y: 650 })] : []),
      newBoardCard("distant", "image", { x: 10000, y: 10000 }),
    ],
    groups: [
      { id: "first", title: "第一组", cardIDs: ["a", "b"], bounds: { x: 80, y: 80, width: 740, height: 360 } },
      ...(multiple ? [{ id: "second", title: "第二组", cardIDs: ["c", "d"], bounds: { x: 80, y: 630, width: 740, height: 360 } }] : []),
      { id: "empty", title: "远处空组", cardIDs: [], bounds: { x: 12000, y: 12000, width: 500, height: 500 } },
    ],
    draftEdges: [{ id: "internal", sourceID: "a", targetID: "b", role: "reference" as const }],
  }
  const value = await canvasReview({ document: initial })
  try {
    const canvas = value.container.querySelector(".studio-board-graph")!
    canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 40, clientY: 40 }))
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 1500, clientY: 1100 }))
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    await Bun.sleep(10)
    expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(multiple ? 5 : 3)
    expect(button(value.container, "整理").disabled).toBe(false)
    value.graph!.zoomTo(1.5)
    value.graph!.translate(130, -70)
    const viewport = { zoom: value.graph!.zoom(), translation: value.graph!.translate() }
    button(value.container, "整理").click()
    button(value.container, direction).click()
    await value.save()
    const saved = BoardDocument.parse(value.stored.document)
    expect(value.graph!.zoom()).toBe(viewport.zoom)
    expect(value.graph!.translate()).toEqual(viewport.translation)
    initial.groups.filter((group) => group.cardIDs.length).forEach((group) => {
      const updated = saved.groups.find((item) => item.id === group.id)!
      expect(updated.cardIDs).toEqual(group.cardIDs)
      expect(updated.bounds!.width).toBe(group.bounds.width)
      expect(updated.bounds!.height).toBe(group.bounds.height)
      group.cardIDs.forEach((id) => {
        const card = saved.cards.find((card) => card.id === id)!
        const before = initial.cards.find((card) => card.id === id)!
        expect(card.position.x - updated.bounds!.x).toBe(before.position.x - group.bounds.x)
        expect(card.position.y - updated.bounds!.y).toBe(before.position.y - group.bounds.y)
      })
      expect(value.graph!.getCellById(`group:${group.id}`)!.getBBox().toJSON()).toEqual(updated.bounds!)
    })
    const boxes = [
      ...saved.groups.filter((group) => group.cardIDs.length).map((group) => group.bounds!),
      value.graph!.getCellById("free")!.getBBox().toJSON(),
    ].sort((a, b) => direction === "水平排列" ? a.x - b.x : a.y - b.y)
    boxes.slice(1).forEach((box, index) => {
      expect(direction === "水平排列" ? box.x - boxes[index].x - boxes[index].width : box.y - boxes[index].y - boxes[index].height).toBe(direction === "水平排列" ? 40 : 36)
      expect(direction === "水平排列" ? box.y : box.x).toBe(direction === "水平排列" ? boxes[0].y : boxes[0].x)
    })
    expect(saved.groups.at(-1)).toEqual(initial.groups.at(-1))
    expect(saved.cards.find((card) => card.id === "distant")!.position).toEqual({ x: 10000, y: 10000 })
    expect(saved.draftEdges).toEqual(initial.draftEdges)
    value.key("z", true)
    await Bun.sleep(80)
    expect(value.stored.document.cards.map((card) => card.position)).toEqual(initial.cards.map((card) => card.position))
    expect(value.stored.document.groups).toEqual(initial.groups)
    value.dispose()
    using reopened = await canvasReview({ document: saved })
    expect(reopened.stored.document.groups).toEqual(saved.groups)
    saved.groups.forEach((group) => expect(reopened.graph!.getCellById(`group:${group.id}`)!.getBBox().toJSON()).toEqual(group.bounds!))
  } finally { value.dispose() }
})

test.each(["水平排列", "垂直排列"])("%s reserves protruding group members while preserving a shrunken frame", async (direction) => {
  const a = newBoardCard("overhang-a", "image", { x: 100, y: 100 })
  a.draft.settings.aspectRatio = "16:9"
  const b = newBoardCard("overhang-b", "image", { x: 320, y: 320 })
  b.draft.settings.aspectRatio = "9:16"
  const initial = { ...emptyBoard(), cards: [
    newBoardCard("before", "image", { x: -400, y: -400 }), a, b,
    newBoardCard("after", "image", { x: 1000, y: 1000 }),
  ], groups: [{ id: "small", title: "缩小组框", cardIDs: [a.id, b.id], bounds: { x: 300, y: 300, width: 64, height: 64 } }] }
  using value = await canvasReview({ document: initial })
  initial.cards.forEach((card, index) => value.select(card.id, index > 0))
  value.graph!.zoomTo(1.5)
  value.graph!.translate(130, -70)
  const viewport = { zoom: value.graph!.zoom(), translation: value.graph!.translate() }
  button(value.container, "整理").click()
  button(value.container, direction).click()
  await value.save()
  const frame = value.graph!.getCellById("group:small")!.getBBox()
  const members = [a, b].map((card) => value.graph!.getCellById(card.id)!.getBBox())
  const before = value.graph!.getCellById("before")!.getBBox()
  const after = value.graph!.getCellById("after")!.getBBox()
  // Members protrude on every side, so both neighbors must clear the entire group.
  expect(Math.min(...members.map((box) => box.x))).toBeLessThan(frame.x)
  expect(Math.min(...members.map((box) => box.y))).toBeLessThan(frame.y)
  expect(Math.max(...members.map((box) => box.right))).toBeGreaterThan(frame.right)
  expect(Math.max(...members.map((box) => box.bottom))).toBeGreaterThan(frame.bottom)
  if (direction === "水平排列") {
    expect(Math.min(...members.map((box) => box.x)) - before.right).toBe(40)
    expect(after.x - Math.max(...members.map((box) => box.right))).toBe(40)
    expect(before.y).toBe(after.y)
    expect(Math.min(...members.map((box) => box.y))).toBe(before.y)
  }
  if (direction === "垂直排列") {
    expect(Math.min(...members.map((box) => box.y)) - before.bottom).toBe(36)
    expect(after.y - Math.max(...members.map((box) => box.bottom))).toBe(36)
    expect(before.x).toBe(after.x)
    expect(Math.min(...members.map((box) => box.x))).toBe(before.x)
  }
  expect(frame.width).toBe(64)
  expect(frame.height).toBe(64)
  members.forEach((box, index) => {
    expect(box.x - frame.x).toBe([a, b][index].position.x - 300)
    expect(box.y - frame.y).toBe([a, b][index].position.y - 300)
  })
  expect(value.stored.document.groups[0]).toEqual({ ...initial.groups[0], bounds: frame.toJSON() })
  expect(value.graph!.zoom()).toBe(viewport.zoom)
  expect(value.graph!.translate()).toEqual(viewport.translation)
  value.key("z", true)
  await Bun.sleep(80)
  expect(value.stored.document.groups).toEqual(initial.groups)
  expect(value.stored.document.cards.map((card) => card.position)).toEqual(initial.cards.map((card) => card.position))
})

test.each(["水平排列", "垂直排列"])("partial group selection rejects %s even when disabled controls are bypassed", async (direction) => {
  const initial = { ...emptyBoard(), cards: [
    newBoardCard("a", "image", { x: 100, y: 100 }),
    newBoardCard("b", "image", { x: 500, y: 400 }),
    newBoardCard("free", "image", { x: 1000, y: 100 }),
  ], groups: [{ id: "original", title: "原组", cardIDs: ["a", "b"], bounds: { x: 80, y: 80, width: 740, height: 640 } }] }
  using value = await canvasReview({ document: initial })
  const canvas = value.container.querySelector(".studio-board-graph")!
  canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 90, clientY: 90 }))
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 1350, clientY: 390 }))
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  await Bun.sleep(10)
  expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(2)
  const arrange = button(value.container, "整理")
  expect(arrange.disabled).toBe(true)
  arrange.disabled = false
  arrange.click()
  // Both the menu and action protect membership if disabled controls are bypassed.
  const action = button(value.container, direction)
  expect(action.disabled).toBe(true)
  action.disabled = false
  action.click()
  await value.save()
  expect(value.stored.document.cards.map((card) => card.position)).toEqual(initial.cards.map((card) => card.position))
  expect(value.stored.document.groups).toEqual(initial.groups)
})

test("NC-060 deleting a group removes its nodes and internal edges", async () => {
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [
    newBoardCard("review-a", "image"), newBoardCard("review-b", "image", { x: 400, y: 0 }),
  ], groups: [{ id: "review-group", title: "组", cardIDs: ["review-a", "review-b"] }],
    draftEdges: [{ id: "review-edge", sourceID: "review-a", targetID: "review-b", role: "reference" }],
  } })
  value.select("group:review-group")
  value.key("Delete")
  await value.save()
  expect(value.stored.document.cards).toEqual([])
  expect(value.stored.document.groups).toEqual([])
  expect(value.stored.document.draftEdges).toEqual([])
  // setup deliberately does not issue server restore credentials. The real
  // restore path is covered in opencode/test/studio/studio-board.test.ts.
})

test("NC-061 NC-062 context menu disables impossible actions and right click preserves selection", async () => {
  using value = await canvasReview()
  const canvas = value.container.querySelector(".studio-board-graph")!
  canvas.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 500, clientY: 500 }))
  const menu = value.container.querySelector<HTMLElement>(".studio-board-context")!
  const item = (label: string) => Array.from(menu.querySelectorAll("button")).find((node) => node.querySelector("span")?.textContent === label)!
  ;["复制", "粘贴", "设置为封面", "下载", "撤销", "删除"].forEach((label) => expect(item(label).disabled).toBe(true))
  value.key("Escape")
  value.select("review-a")
  value.select("review-b", true)
  value.node("review-a").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }))
  expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(2)
  expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(2)
})

test("NC-064 repeated keyboard paste offsets by forty and blank paste aligns to the pointer", async () => {
  using value = await canvasReview()
  value.select("review-a")
  value.key("c", true)
  value.key("v", true)
  value.key("v", true)
  await value.save()
  expect(value.stored.document.cards.slice(2).map((card) => card.position)).toEqual([{ x: 140, y: 140 }, { x: 180, y: 180 }])
  const canvas = value.container.querySelector(".studio-board-graph")!
  const expected = value.graph!.clientToLocal(700, 500)
  canvas.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 700, clientY: 500 }))
  const paste = Array.from(value.container.querySelectorAll<HTMLButtonElement>(".studio-board-context button"))
    .find((node) => node.querySelector("span")?.textContent === "粘贴")!
  paste.click()
  await value.save()
  expect(value.stored.document.cards.at(-1)!.position).toEqual({ x: expected.x, y: expected.y })
})

test("NC-067 reopening an edited canvas starts with an empty undo stack", async () => {
  const options = { fresh: true, demo: true }
  {
    using value = await canvasReview(options)
    button(value.container, "新建图片卡片").click()
    await Bun.sleep(40)
    expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(1)
  }
  using value = await canvasReview(options)
  value.key("z", true)
  expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(0)
})

test("NC-069 bulk deletion is atomic when the selected set contains an active task", async () => {
  const active = newBoardCard("review-b", "image", { x: 450, y: 400 })
  active.currentGenerationID = "active-review"
  active.taskLinks = [{ generationID: "active-review", submissionID: crypto.randomUUID(), visible: true,
    snapshot: { prompt: "执行中", settings: active.draft.settings, references: [] } }]
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [newBoardCard("review-a", "image"), active] },
    results: { "active-review": { id: "active-review", status: "running", capability: "image.generate", provider: "internel",
      model: "seedream-5-pro", aspectRatio: "1:1", prompt: "执行中", createdAt: 1, progress: 30, images: [] } },
  })
  value.select("review-a")
  value.select("review-b", true)
  value.key("Delete")
  expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(2)
  expect(value.container.textContent).toContain("请先确认活动任务结束")
  expect(value.requests).toEqual([])
})

function canvasReviewHistory(count = 4) {
  const card = newBoardCard("history-review", "image", { x: 100, y: 100 })
  card.draft.prompt = "新的未提交草稿"
  card.cover = { generationID: "history-review-task", mediaID: "history-0" }
  card.currentGenerationID = "history-review-task"
  card.taskLinks = [{ generationID: "history-review-task", submissionID: crypto.randomUUID(), visible: true,
    snapshot: { prompt: "历史真实输入", settings: card.draft.settings, references: [] } }]
  return {
    document: { ...emptyBoard(), cards: [card] },
    results: { "history-review-task": {
      id: "history-review-task", status: "succeeded", capability: "image.generate", provider: "internel",
      model: "seedream-5-pro", prompt: "历史真实输入", createdAt: 1,
      images: Array.from({ length: count }, (_, index) => ({ id: `history-${index}`,
        url: `https://example.test/history-${index}.png`, width: 1600, height: 900 })),
    } as StudioGenerationResult },
  }
}

test("history results preserve individual media ratios and cover the card from its top", async () => {
  const options = canvasReviewHistory(3)
  options.results["history-review-task"].images[0].width = 900
  options.results["history-review-task"].images[0].height = 1600
  options.results["history-review-task"].images[1].height = 1600
  options.results["history-review-task"].images[2].width = 0
  options.results["history-review-task"].images[2].height = 0
  using value = await canvasReview(options)
  value.select("history-review")
  await Bun.sleep(40)
  button(value.container, "查看结果 3").click()
  await Bun.sleep(40)
  const images = value.container.querySelectorAll<HTMLImageElement>(".studio-board-history-image img")
  expect(images[0].style.aspectRatio).toBe("900 / 1600")
  expect(images[1].style.aspectRatio).toBe("1600 / 1600")
  Object.defineProperties(images[2], { naturalWidth: { value: 1200 }, naturalHeight: { value: 800 } })
  images[2].dispatchEvent(new Event("load"))
  expect(images[2].style.aspectRatio).toBe("1200 / 800")
  const panel = value.container.querySelector<HTMLElement>(".studio-board-results")!
  const top = value.graph!.localToClient(value.graph!.getCellById("history-review")!.getBBox().topCenter)
  const bounds = value.container.querySelector<HTMLElement>(".studio-board")!.getBoundingClientRect()
  expect(Number.parseFloat(panel.style.top)).toBe(Math.max(76, top.y - bounds.top))
})

test("history replaces the entire node, fits once at high zoom and restores after its exit transition", async () => {
  using value = await canvasReview(canvasReviewHistory(4))
  value.board.getBoundingClientRect = () => new DOMRect(100, 50, 1200, 800)
  const graph = value.graph!
  const screen = spyOn(graph.view.stage, "getScreenCTM").mockImplementation(() =>
    new DOMMatrix([graph.zoom(), 0, 0, graph.zoom(), graph.translate().tx + 100, graph.translate().ty + 50]),
  )
  using restore = { [Symbol.dispose]: () => screen.mockRestore() }
  graph.zoomTo(3)
  graph.translate(1800, 1600)
  value.select("history-review")
  button(value.container, "查看结果 4").click()
  await Bun.sleep(60)
  const node = graph.findViewByCell("history-review")!.container
  expect(node.classList.contains("studio-board-history-replaced")).toBe(true)
  expect(node.querySelector(".studio-board-card-title")).not.toBeNull()
  const panel = value.container.querySelector<HTMLElement>(".studio-board-results")!
  const zoom = graph.zoom()
  expect(zoom).toBeLessThan(3)
  expect(panel.style.transform).toBe(`scale(${zoom})`)
  const width = Number.parseFloat(panel.style.width)
  const left = Number.parseFloat(panel.style.left)
  const top = Number.parseFloat(panel.style.top)
  expect(left).toBeGreaterThanOrEqual(16)
  expect(left + width * zoom).toBeLessThanOrEqual(1184.001)
  expect(top).toBeGreaterThanOrEqual(76)
  const height = Number.parseFloat(panel.querySelector<HTMLElement>(".studio-board-history-body")!.style.maxHeight) + 68
  expect(top + height * zoom).toBeLessThanOrEqual(720.001)
  graph.zoomTo(2)
  graph.translate(-1500, -1000)
  await Bun.sleep(40)
  expect(graph.zoom()).toBe(2)
  expect(graph.translate()).toEqual({ tx: -1500, ty: -1000 })
  expect(panel.style.transform).toBe("scale(2)")
  button(value.container, "全屏查看").click()
  expect(panel.style.transform).toBe("")
  panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  expect(panel.style.transform).toBe("scale(2)")
  button(value.container, "关闭历史记录").click()
  expect(panel.classList.contains("closing")).toBe(true)
  expect(node.classList.contains("studio-board-history-replaced")).toBe(false)
  // Reopening during the exit must cancel removal and perform a fresh fit.
  button(value.container, "查看结果 4").click()
  await Bun.sleep(180)
  expect(panel.isConnected).toBe(true)
  expect(panel.classList.contains("closing")).toBe(false)
  expect(Number.parseFloat(panel.style.left)).toBeGreaterThanOrEqual(16)
  button(value.container, "全屏查看").click()
  button(value.container, "关闭历史记录").click()
  button(value.container, "查看结果 4").click()
  await Bun.sleep(40)
  expect(panel.classList.contains("fullscreen")).toBe(false)
  button(value.container, "关闭历史记录").click()
  await Bun.sleep(180)
  expect(value.container.querySelector(".studio-board-results")).toBeNull()
})

test.each([
  { kind: "image", width: 1600, height: 900, navigation: "none" },
  { kind: "image", width: 900, height: 1600, navigation: "none" },
  { kind: "video", width: 1600, height: 900, navigation: "none" },
  { kind: "image", width: 1600, height: 900, navigation: "pan" },
  { kind: "image", width: 1600, height: 900, navigation: "zoom" },
  { kind: "image", width: 1600, height: 900, navigation: "fullscreen" },
] as const)("history late metadata fits $kind $width/$height without overriding $navigation navigation", async (scenario) => {
  const options = canvasReviewHistory(4)
  options.document.cards[0].kind = scenario.kind
  options.results["history-review-task"].capability = scenario.kind === "video" ? "video.generate" : "image.generate"
  options.results["history-review-task"].images.forEach((image) => {
    image.width = 0
    image.height = 0
    image.kind = scenario.kind
  })
  using value = await canvasReview(options)
  value.board.getBoundingClientRect = () => new DOMRect(0, 0, 1200, 800)
  const graph = value.graph!
  const screen = spyOn(graph.view.stage, "getScreenCTM").mockImplementation(() =>
    new DOMMatrix([graph.zoom(), 0, 0, graph.zoom(), graph.translate().tx, graph.translate().ty]),
  )
  using restore = { [Symbol.dispose]: () => screen.mockRestore() }
  graph.translate(1000, 100)
  value.select("history-review")
  button(value.container, "查看结果 4").click()
  await Bun.sleep(60)
  const panel = value.container.querySelector<HTMLElement>(".studio-board-results")!
  if (scenario.navigation === "pan") graph.translate(-800, -600)
  if (scenario.navigation === "zoom") graph.zoomTo(2)
  if (scenario.navigation === "fullscreen") button(value.container, "全屏查看").click()
  await Bun.sleep(40)
  const position = graph.translate()
  const zoom = graph.zoom()
  const images = panel.querySelectorAll<HTMLImageElement | HTMLVideoElement>(".studio-board-history-image img, figure video")
  for (const image of images) {
    Object.defineProperties(image, scenario.kind === "image"
      ? { naturalWidth: { value: scenario.width }, naturalHeight: { value: scenario.height } }
      : { videoWidth: { value: scenario.width }, videoHeight: { value: scenario.height } })
    image.dispatchEvent(new Event(scenario.kind === "image" ? "load" : "loadedmetadata"))
    // Metadata can arrive in separate frames, rather than as one synchronous batch.
    await Bun.sleep(40)
  }
  if (scenario.navigation === "fullscreen") {
    expect(graph.translate()).toEqual(position)
    expect(graph.zoom()).toBe(zoom)
    panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    await Bun.sleep(60)
  }
  if (scenario.navigation === "pan" || scenario.navigation === "zoom") {
    expect(graph.translate()).toEqual(position)
    expect(graph.zoom()).toBe(zoom)
    button(value.container, "关闭历史记录").click()
    button(value.container, "查看结果 4").click()
    await Bun.sleep(60)
  }
  const left = Number.parseFloat(panel.style.left)
  const top = Number.parseFloat(panel.style.top)
  const height = Number.parseFloat(panel.querySelector<HTMLElement>(".studio-board-history-body")!.style.maxHeight) + 68
  expect(left).toBeGreaterThanOrEqual(16 - 0.001)
  expect(left + Number.parseFloat(panel.style.width) * graph.zoom()).toBeLessThanOrEqual(1184.001)
  expect(top).toBeGreaterThanOrEqual(76 - 0.001)
  expect(top + height * graph.zoom()).toBeLessThanOrEqual(720.001)
})

test.each([1, 2, 4])("NC-041 NC-042 history count %s and composer are mutually exclusive", async (count) => {
  using value = await canvasReview(canvasReviewHistory(count))
  expect(value.container.querySelectorAll(".studio-board-card-media img")).toHaveLength(1)
  expect(value.container.querySelector(".studio-board-results")).toBeNull()
  value.select("history-review")
  expect(value.container.querySelectorAll(".studio-board-composer")).toHaveLength(1)
  button(value.container, `查看结果 ${count}`).click()
  expect(value.container.querySelector<HTMLElement>(".studio-board-composer")!.style.visibility).toBe("hidden")
  expect(value.container.querySelectorAll(".studio-board-history-grid figure")).toHaveLength(count)
  button(value.container, "关闭历史记录").click()
  await Bun.sleep(180)
  expect(value.container.querySelector(".studio-board-results")).toBeNull()
  expect(value.container.querySelectorAll(".studio-board-composer")).toHaveLength(1)
  expect(value.container.querySelector<HTMLElement>(".studio-board-composer")!.style.visibility).toBe("")
})

test.each(["image", "video"] as const)("%s history stays attached to its card while canvas wheel pans and hides quick actions", async (kind) => {
  const options = canvasReviewHistory(2)
  options.document.cards[0].kind = kind
  options.results["history-review-task"].capability = kind === "video" ? "video.generate" : "image.generate"
  options.results["history-review-task"].images.forEach((media) => { media.kind = kind })
  using value = await canvasReview(options)
  value.board.getBoundingClientRect = () => new DOMRect(0, 0, 1600, 1000)
  const graph = value.graph!
  // Happy DOM does not include the canvas transform in SVG screen coordinates.
  const screen = spyOn(graph.view.stage, "getScreenCTM").mockImplementation(() =>
    new DOMMatrix([graph.zoom(), 0, 0, graph.zoom(), graph.translate().tx, graph.translate().ty]),
  )
  using restore = { [Symbol.dispose]: () => screen.mockRestore() }
  graph.translate(500, 300)
  value.select("history-review")
  await Bun.sleep(40)
  const toolbar = value.container.querySelector<HTMLElement>(".studio-board-media-toolbar")!
  expect(toolbar.hidden).toBe(false)
  button(value.container, "查看结果 2").click()
  await Bun.sleep(40)
  expect(toolbar.hidden).toBe(true)
  const panel = value.container.querySelector<HTMLElement>(".studio-board-results")!
  const position = { left: Number.parseFloat(panel.style.left), top: Number.parseFloat(panel.style.top) }
  const localPosition = graph.clientToLocal(position.left, position.top)
  const maxHeight = panel.style.maxHeight
  const canvas = value.container.querySelector(".studio-board-graph")!
  canvas.dispatchEvent(new WheelEvent("wheel", { deltaX: 60, deltaY: 80, bubbles: true, cancelable: true }))
  await Bun.sleep(40)
  expect(graph.translate()).toEqual({ tx: 440, ty: 220 })
  expect(Number.parseFloat(panel.style.left)).toBeCloseTo(position.left - 60)
  expect(Number.parseFloat(panel.style.top)).toBeCloseTo(position.top - 80)
  expect(panel.style.maxHeight).toBe(maxHeight)
  const zoom = graph.zoom()
  for (const ctrlKey of [false, true]) {
    const event = new WheelEvent("wheel", { deltaY: 80, bubbles: true, cancelable: true })
    Object.defineProperty(event, "ctrlKey", { value: ctrlKey })
    panel.dispatchEvent(event)
    await Bun.sleep(30)
    expect(event.defaultPrevented).toBe(ctrlKey)
    expect(graph.translate()).toEqual({ tx: 440, ty: 220 })
    expect(graph.zoom()).toBe(zoom)
  }
  button(value.container, "全屏查看").click()
  expect(toolbar.hidden).toBe(true)
  panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  await Bun.sleep(30)
  expect(Number.parseFloat(panel.style.left)).toBeCloseTo(position.left - 60)
  expect(Number.parseFloat(panel.style.top)).toBeCloseTo(position.top - 80)
  graph.translate(-200, -300)
  await Bun.sleep(40)
  expect(Number.parseFloat(panel.style.left)).toBeCloseTo(position.left - 700)
  expect(Number.parseFloat(panel.style.top)).toBeCloseTo(position.top - 600)
  graph.zoomTo(1.5)
  await Bun.sleep(40)
  expect(panel.style.transform).toBe("scale(1.5)")
  const expected = graph.localToClient(localPosition)
  expect(Number.parseFloat(panel.style.left)).toBeCloseTo(expected.x)
  expect(Number.parseFloat(panel.style.top)).toBeCloseTo(expected.y)
  button(value.container, "关闭历史记录").click()
  expect(toolbar.hidden).toBe(false)
  button(value.container, "查看结果 2").click()
  await Bun.sleep(40)
  const reopened = value.container.querySelector<HTMLElement>(".studio-board-results")!
  expect(Number.parseFloat(reopened.style.top)).toBeGreaterThanOrEqual(76)
})

test.each(["image", "video"] as const)("%s history near the bottom fits the viewport once and then follows its card", async (kind) => {
  const options = canvasReviewHistory(2)
  options.document.cards[0].kind = kind
  options.results["history-review-task"].capability = kind === "video" ? "video.generate" : "image.generate"
  options.results["history-review-task"].images.forEach((media) => { media.kind = kind })
  using value = await canvasReview(options)
  value.board.getBoundingClientRect = () => new DOMRect(0, 0, 1200, 800)
  const graph = value.graph!
  // Happy DOM does not include the canvas transform in SVG screen coordinates.
  const screen = spyOn(graph.view.stage, "getScreenCTM").mockImplementation(() =>
    new DOMMatrix([graph.zoom(), 0, 0, graph.zoom(), graph.translate().tx, graph.translate().ty]),
  )
  using restore = { [Symbol.dispose]: () => screen.mockRestore() }
  for (const top of [100, 740]) {
    graph.translate(0, top - 100)
    value.select("history-review")
    button(value.container, "查看结果 2").click()
    await Bun.sleep(40)
    const panel = value.container.querySelector<HTMLElement>(".studio-board-results")!
    const fittedTop = Number.parseFloat(panel.style.top)
    expect(fittedTop).toBeGreaterThanOrEqual(76)
    expect(fittedTop + 368 * graph.zoom()).toBeLessThanOrEqual(720)
    expect(panel.querySelector<HTMLElement>(".studio-board-history-body")!.style.maxHeight).toBe("300px")
    button(value.container, "全屏查看").click()
    expect(panel.classList.contains("fullscreen")).toBe(true)
    expect(panel.querySelector<HTMLElement>(".studio-board-history-body")!.style.maxHeight).toBe("")
    panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    expect(Number.parseFloat(panel.style.top)).toBeCloseTo(fittedTop)
    expect(panel.querySelector<HTMLElement>(".studio-board-history-body")!.style.maxHeight).toBe("300px")
    graph.translate(0, top - 300)
    await Bun.sleep(40)
    expect(Number.parseFloat(panel.style.top)).toBeCloseTo(top - 200)
    expect(panel.querySelector<HTMLElement>(".studio-board-history-body")!.style.maxHeight).toBe("300px")
    button(value.container, "关闭历史记录").click()
  }
})

test("NC-043 NC-050 NC-078 choosing current media preserves historical input and manual canvas cover", async () => {
  using value = await canvasReview(canvasReviewHistory())
  value.select("history-review")
  value.node("history-review").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }))
  Array.from(value.container.querySelectorAll<HTMLButtonElement>(".studio-board-context button"))
    .find((node) => node.querySelector("span")?.textContent === "设置为封面")!.click()
  await value.save()
  button(value.container, "查看结果 4").click()
  const choices = value.container.querySelectorAll<HTMLButtonElement>('[aria-label="选择当前图片"]')
  choices[2].querySelector("img")!.click()
  expect(value.container.querySelector<HTMLImageElement>(".studio-board-card-media img")!.src).toContain("history-2.png")
  await Bun.sleep(180)
  expect(value.container.querySelector(".studio-board-results")).toBeNull()
  button(value.container, "查看结果 4").click()
  expect(value.container.querySelectorAll(".studio-board-history-grid figure.current")).toHaveLength(1)
  button(value.container, "历史记录更多操作").click()
  expect(Array.from(value.container.querySelectorAll(".studio-board-history-actions button"), (node) => node.textContent?.trim()))
    .toEqual(["全部添加至画布", "下载全部"])
  expect(value.container.querySelector(".studio-board-results details")).toBeNull()
  await value.save()
  expect(value.stored.document.cards[0].preview?.mediaID).toBe("history-2")
  expect(value.stored.document.canvasCover?.mediaID).toBe("history-0")
  expect(value.requests).toEqual([])
})

test("NC-044 history shows newest tasks first and preserves order within each batch", async () => {
  const options = canvasReviewHistory(2)
  const card = options.document.cards[0]
  card.taskLinks.push({ generationID: "later-task", submissionID: crypto.randomUUID(), visible: true,
    snapshot: { prompt: "后续输入", settings: card.draft.settings, references: [] } })
  using value = await canvasReview({ document: options.document, results: {
    "later-task": { ...options.results["history-review-task"], id: "later-task",
      images: [{ id: "later", url: "https://example.test/later.png" }] },
    ...options.results,
  } })
  button(value.container, "查看结果 3").click()
  const images = () => Array.from(value.container.querySelectorAll<HTMLImageElement>(".studio-board-history-image img"))
    .map((image) => new URL(image.src).pathname)
  expect(images()).toEqual(["/later.png", "/history-0.png", "/history-1.png"])
  expect(value.container.querySelectorAll(".studio-board-history-earlier")).toHaveLength(1)
  const earlier = value.container.querySelector(".studio-board-history-earlier")!
  expect(earlier.textContent).toBe("更早")
  expect(earlier.previousElementSibling?.querySelector("img")?.getAttribute("src")).toContain("later.png")
  expect(earlier.nextElementSibling?.querySelector("img")?.getAttribute("src")).toContain("history-0.png")
  button(value.container, "关闭历史记录").click()
  button(value.container, "查看结果 3").click()
  expect(images()).toEqual(["/later.png", "/history-0.png", "/history-1.png"])
  button(value.container, "全屏查看").click()
  expect(value.container.querySelector(".studio-board-results.fullscreen")).not.toBeNull()
  expect(value.container.querySelectorAll(".studio-board-history-earlier")).toHaveLength(1)
  expect(images()).toEqual(["/later.png", "/history-0.png", "/history-1.png"])
})

test("NC-045 individual extraction skips occupied positions to the right", async () => {
  const options = canvasReviewHistory(2)
  options.document.cards.push(newBoardCard("obstacle", "image", { x: 490, y: 100 }))
  using value = await canvasReview(options)
  button(value.container, "查看结果 2").click()
  button(value.container, "添加至画布").click()
  button(value.container, "添加至画布").click()
  await value.save()
  const additions = value.stored.document.cards.filter((card) => card.mediaSource)
  expect(additions).toHaveLength(2)
  const boxes = additions.map((card) => value.graph!.getCellById(card.id)!.getBBox())
  const source = value.graph!.getCellById("history-review")!.getBBox()
  const obstacle = value.graph!.getCellById("obstacle")!.getBBox()
  boxes.forEach((box) => {
    expect(box.x).toBeGreaterThan(source.x + source.width)
    expect(box.y).toBe(source.y)
    expect(box.width).toBeCloseTo(533.3333333333334)
    expect(box.height).toBe(300)
    expect(box.intersectsWithRect(source)).toBeFalsy()
    expect(box.intersectsWithRect(obstacle)).toBeFalsy()
  })
  expect(boxes[0].intersectsWithRect(boxes[1])).toBeFalsy()
  expect(value.stored.document.cards[0].taskLinks).toHaveLength(1)
})

test("NC-076 asset library retries paginates deduplicates and cancels without creating nodes", async () => {
  using value = await canvasReview({ historyFailures: 1, historyPages: [
    { items: [{ id: "one", url: "https://example.test/one.png", generationID: "gen-one", kind: "image", sessionID: "s1", mediaIndex: 0, createdAt: 1 }], nextCursor: "page-2" },
    { items: [
      { id: "one", url: "https://example.test/one.png", generationID: "gen-one", kind: "image", sessionID: "s1", mediaIndex: 0, createdAt: 1 },
      { id: "two", url: "https://example.test/two.png", generationID: "gen-two", kind: "image", sessionID: "s1", mediaIndex: 0, createdAt: 2 },
    ] },
  ] })
  button(value.container, "素材库").click()
  await Bun.sleep(20)
  expect(value.container.querySelector(".studio-board-assets [role=alert]")!.textContent).toContain("素材列表暂不可用")
  button(value.container.querySelector<HTMLElement>(".studio-board-assets")!, "重试").click()
  await Bun.sleep(20)
  expect(value.container.querySelectorAll(".studio-board-assets-grid button")).toHaveLength(1)
  const viewport = value.container.querySelector<HTMLElement>(".studio-board-assets .scroll-view__viewport")!
  expect(viewport.querySelector("header")).toBeNull()
  Object.defineProperties(viewport, { clientHeight: { value: 400 }, scrollHeight: { value: 1000 } })
  viewport.scrollTop = 399
  viewport.dispatchEvent(new Event("scroll"))
  expect(value.historyRequests).toHaveLength(2)
  viewport.scrollTop = 400
  viewport.dispatchEvent(new Event("scroll"))
  viewport.dispatchEvent(new Event("scroll"))
  await Bun.sleep(20)
  expect(value.historyRequests).toEqual(["?kind=image&limit=48", "?kind=image&limit=48", "?kind=image&limit=48&cursor=page-2"])
  expect(value.container.querySelectorAll(".studio-board-assets-grid button")).toHaveLength(2)
  button(value.container, "关闭资产库").click()
  expect(value.container.querySelector(".studio-board-assets")).toBeNull()
  expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(2)
  expect(value.requests).toEqual([])
})

test("asset library skips a full page of layer separations and filters subsequent pages", async () => {
  const layer = { id: "layer", url: "https://example.test/layer.png", capability: "image.layer-separation" }
  using value = await canvasReview({
    historyPages: [
      { items: [layer], nextCursor: "page-2" },
      { items: [{ ...layer, id: "another" }, { id: "one", url: "https://example.test/one.png", capability: "image.generate" }] },
    ],
  })
  button(value.container, "素材库").click()
  const viewport = value.container.querySelector<HTMLElement>(".studio-board-assets .scroll-view__viewport")!
  Object.defineProperties(viewport, { clientHeight: { value: 400 }, scrollHeight: { value: 400 } })
  await Bun.sleep(50)
  expect(Array.from(viewport.querySelectorAll("button img"), (img) => img.getAttribute("src"))).toEqual(["https://example.test/one.png"])
})

test("asset library fills a short viewport and retries only the failed page", async () => {
  using value = await canvasReview({
    failSecondPageOnce: true,
    historyPages: [
      { items: [{ id: "one", url: "https://example.test/one.png" }], nextCursor: "page-2" },
      { items: [{ id: "two", url: "https://example.test/two.png" }] },
    ],
  })
  button(value.container, "素材库").click()
  const panel = value.container.querySelector<HTMLElement>(".studio-board-assets")!
  const viewport = panel.querySelector<HTMLElement>(".scroll-view__viewport")!
  Object.defineProperties(viewport, { clientHeight: { value: 400 }, scrollHeight: { value: 400 } })
  await Bun.sleep(50)
  expect(panel.querySelector<HTMLButtonElement>(".studio-board-assets-grid button")?.disabled).toBe(false)
  viewport.dispatchEvent(new Event("scroll"))
  expect(value.historyRequests).toHaveLength(2)
  button(panel, "重试").click()
  await Bun.sleep(20)
  expect(value.historyRequests.slice(1)).toEqual(Array(2).fill("?kind=image&limit=48&cursor=page-2"))
  expect(panel.querySelectorAll(".studio-board-assets-grid button")).toHaveLength(2)
})

test("asset library image import becomes a normal generation card that shows the image, keeps its task parameters and generates on the same card", async () => {
  using value = await canvasReview({ historyPages: [
    { items: [{ id: "img-one", url: "https://example.test/one.png", generationID: "gen-one", kind: "image", sessionID: "s1", mediaIndex: 0, createdAt: 1 }] },
  ], results: {
    "gen-one": {
      id: "gen-one",
      status: "succeeded",
      capability: "image.generate",
      provider: "internel",
      model: "seedream-5-pro",
      styleModel: "seedream-5-pro",
      prompt: "雨夜城市街景",
      aspectRatio: "3:4",
      referenceImageUrls: ["https://provider.test/reference-a.png", "https://provider.test/reference-b.png"],
      images: [{ id: "img-one", url: "https://example.test/one.png", remoteUrl: "https://example.test/one.png" }],
      createdAt: 1,
    },
  } })
  button(value.container, "素材库").click()
  await Bun.sleep(20)
  value.container.querySelector<HTMLButtonElement>(".studio-board-assets-grid button")!.click()
  await Bun.sleep(150)
  const card = value.stored.document.cards[2]
  // 置入后的卡片是当前会话的普通生成卡片：任务记录指向服务端登记的副本，封面是选中的那张图。
  expect(card.uploadedImage).toBeUndefined()
  expect(card.mediaSource).toBeUndefined()
  expect(card.draft.references).toBeUndefined()
  expect(card.taskLinks).toMatchObject([
    { generationID: "imported-copy", visible: true, snapshot: { prompt: "雨夜城市街景", settings: { styleModel: "seedream-5-pro" } } },
  ])
  expect(card.currentGenerationID).toBe("imported-copy")
  expect(card.cover).toEqual({ generationID: "imported-copy", mediaID: "img-one" })
  expect(value.container.querySelector(`[data-cell-id="${card.id}"]`)!.innerHTML).toContain("one.png")
  // 输入区回填原任务的提示词、风格模型，以及上传到当前会话的参考图。
  expect(card.draft.prompt).toBe("雨夜城市街景")
  expect(card.draft.settings.styleModel).toBe("seedream-5-pro")
  expect(card.draft.assets).toHaveLength(2)
  expect(card.draft.assets.every((asset) => asset.url.startsWith("/test/.octo/test-board/uploads/") && asset.role === "reference")).toBe(true)
  expect(promptText(value.container.querySelector<HTMLElement>(".studio-board-composer textarea, .studio-board-composer .studio-board-prompt"))).toBe("雨夜城市街景")
  expect(value.container.querySelectorAll(".studio-composer-ref-item")).toHaveLength(2)
  expect(button(value.container, "再次生成").disabled).toBe(false)
  expect(value.container.querySelector(".studio-board-assets")).toBeNull()
  // 点击发送在原卡片上生成，不新建卡片。
  button(value.container, "发送新任务").click()
  await Bun.sleep(40)
  expect(value.requests).toHaveLength(1)
  expect(value.requests[0].board.cardID).toBe(card.id)
  expect(value.requests[0].board.snapshot).toMatchObject({ prompt: "雨夜城市街景" })
  expect(value.stored.document.cards).toHaveLength(3)
})

test.each([false, true])("reference-free asset import leaves composer references empty (explicit empty list: %s)", async (explicit) => {
  const fixture = assetImportFixture()
  using value = await canvasReview({ ...fixture, results: { "gen-one": {
    ...fixture.results["gen-one"], restorationInput: explicit ? { referenceImages: [] } : {}, referenceImageUrls: [],
  } } })
  await clickAsset(value)
  expect(value.imports).toHaveLength(1)
  expect(value.imports[0].assets).toEqual([])
  expect(value.uploads).toHaveLength(0)
  expect(value.stored.document.cards[2].draft.assets).toEqual([])
  expect(value.container.querySelectorAll(".studio-composer-ref-item")).toHaveLength(0)
})

test("asset library editor import creates an uploaded image card without an input area", async () => {
  using value = await canvasReview({ historyPages: [
    { items: [{ id: "img-cut", url: "https://example.test/cut.png", generationID: "gen-cut", kind: "image", sessionID: "s1", mediaIndex: 0, createdAt: 1 }] },
  ], results: {
    "gen-cut": {
      id: "gen-cut",
      status: "succeeded",
      capability: "image.cutout",
      provider: "internel",
      model: "internel",
      prompt: "对当前图片进行抠图",
      aspectRatio: "3:4",
      images: [{ id: "img-cut", url: "https://example.test/cut.png", remoteUrl: "https://example.test/cut.png" }],
      createdAt: 1,
    },
  } })
  button(value.container, "素材库").click()
  await Bun.sleep(20)
  value.container.querySelector<HTMLButtonElement>(".studio-board-assets-grid button")!.click()
  await Bun.sleep(120)
  const card = value.stored.document.cards[2]
  expect(card.uploadedImage).toMatchObject({ url: "/test/.octo/test-board/uploads/frame.png" })
  expect(card.taskLinks).toEqual([])
  expect(card.cover).toBeUndefined()
  expect(card.draft.prompt).toBe("")
  const imported = value.container.querySelector(`[data-cell-id="${card.id}"]`)!
  imported.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
  imported.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
  await Bun.sleep(20)
  expect(value.container.querySelector(".studio-board-composer")).toBeNull()
  expect(button(value.container, "再次生成").disabled).toBe(true)
})

function assetImportFixture() {
  return {
    historyPages: [{ items: [{ id: "img-one", url: "https://example.test/one.png", generationID: "gen-one", kind: "image" as const }] }],
    results: { "gen-one": {
      id: "gen-one", status: "succeeded" as const, capability: "image.generate" as const,
      provider: "internel" as const, model: "seedream-5-pro", styleModel: "seedream-5-pro",
      prompt: "雨夜城市街景", aspectRatio: "3:4" as const, createdAt: 1,
      referenceImageUrls: ["https://provider.test/reference-a.png", "https://provider.test/reference-b.png"],
      images: [{ id: "img-one", url: "https://example.test/one.png" }],
    } },
  }
}

test("asset import accepts reference suffix despite generic response MIME", async () => {
  using value = await canvasReview({ ...assetImportFixture(), media: {
    "https://provider.test/reference-b.png": new Response(new Blob(["image"], { type: "application/octet-stream" })),
  } })
  await clickAsset(value)
  expect(value.imports).toHaveLength(1)
  expect(value.imports[0].assets).toHaveLength(2)
})

test.each([
  ["https://provider.test/reference-id?token=.gif", "image/png"],
  ["https://provider.test/reference-id", "application/octet-stream"],
  ["/test/.octo/old/uploads/图 #1%.JPG", "application/octet-stream"],
  ["http://127.0.0.1:10859/artifact/serve?sessionId=old&path=uploads%2Fphoto.JPG", "application/octet-stream"],
] as const)("asset import restores legacy or extensionless reference: %s", async (url, type) => {
  const fixture = assetImportFixture()
  fixture.results["gen-one"].referenceImageUrls[1] = url
  using value = await canvasReview({ ...fixture, media: {
    [resolveStudioMediaUrl({ value: url, sdkUrl: "http://board.test", directory: "/test" })!]:
      new Response(new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type })),
  } })
  await clickAsset(value)
  expect(value.imports).toHaveLength(1)
  expect(value.imports[0].assets).toHaveLength(2)
})

async function clickAsset(value: Awaited<ReturnType<typeof canvasReview>>) {
  button(value.container, "素材库").click()
  await Bun.sleep(20)
  value.container.querySelector<HTMLButtonElement>(".studio-board-assets-grid button")!.click()
  await Bun.sleep(150)
}

test.each(["download", "upload", "missing-path", "limit"] as const)("asset import aborts without a card when reference preparation fails: %s", async (failure) => {
  const fixture = assetImportFixture()
  if (failure === "limit") fixture.results["gen-one"].referenceImageUrls = Array.from({ length: 11 }, (_, i) => `https://provider.test/reference-${i}.png`)
  using value = await canvasReview({ ...fixture,
    ...(failure === "download" ? { media: { "https://provider.test/reference-b.png": new Response("unavailable", { status: 503 }) } } : {}),
    ...(failure === "upload" ? { uploadResponses: [Promise.resolve(Response.json({ error: "上传不可用" }, { status: 503 }))] } : {}),
    ...(failure === "missing-path" ? { uploadResponses: [Promise.resolve(Response.json({}))] } : {}),
  })
  await clickAsset(value)
  expect(document.querySelector(".floating-notice-message")?.textContent).toContain(failure === "limit" ? "超过当前模型上限" : "参考图")
  expect(document.querySelector(".floating-notice-message")?.textContent).toContain(failure === "limit" ? "无法完整导入" : "导入失败")
  expect(value.stored.document.cards).toHaveLength(2)
  expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(2)
  expect(value.imports).toEqual([])
  expect(value.saves.every((save) => save.document.cards.length === 2)).toBe(true)
})

test("asset import definitive rejection leaves no blank card or pending operation", async () => {
  using value = await canvasReview({ ...assetImportFixture(), importFailure: "reject" })
  await clickAsset(value)
  expect(document.querySelector(".floating-notice-message")?.textContent).toContain("引用媒体不可用")
  expect(value.stored.document.cards).toHaveLength(2)
  expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(2)
  expect(JSON.parse(localStorage.getItem("studio.board.backup:http://board.test:/test:test-board")!).pendingImport).toBeUndefined()
})

test.each(["lost", "empty"] as const)("asset import response loss blocks writes and replays the same submission without duplication: %s", async (importFailure) => {
  using value = await canvasReview({ ...assetImportFixture(), importFailure })
  await clickAsset(value)
  expect(value.stored.document.cards).toHaveLength(3)
  expect(value.stored.document.cards[2].draft.assets).toHaveLength(2)
  expect(value.stored.document.cards[2].draft.prompt).toBe("雨夜城市街景")
  expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(2)
  const revision = value.stored.revision
  button(value.container, "新建图片卡片").click()
  value.key("Delete")
  await Bun.sleep(550)
  expect(value.stored.revision).toBe(revision)
  expect(value.saves.every((save) => save.document.cards.length === 2)).toBe(true)
  expect(value.container.textContent).toContain("核对前已暂停编辑和保存")
  button(value.container, "核对导入结果").click()
  await Bun.sleep(80)
  expect(value.imports).toHaveLength(2)
  expect(value.imports[1]).toEqual(value.imports[0])
  expect(value.stored.revision).toBe(revision)
  expect(value.container.querySelectorAll(".studio-board-card")).toHaveLength(3)
  expect(value.container.textContent).not.toContain("核对前已暂停编辑和保存")
})

test.each([false, true])("asset import backup recovers after reopening (server committed: %s)", async (committed) => {
  const value = await canvasReview({ ...assetImportFixture(), importFailure: committed ? "lost" : "network" })
  await clickAsset(value)
  const backupValue = localStorage.getItem("studio.board.backup:http://board.test:/test:test-board")!
  const stored = structuredClone(value.stored)
  const body = value.imports[0]
  value.dispose()
  using reopened = await canvasReview({ ...assetImportFixture(), ...stored, backupValue })
  expect(reopened.container.textContent).not.toContain("发现本地未保存的修改")
  if (!committed) {
    expect(reopened.container.textContent).toContain("核对前已暂停编辑和保存")
    button(reopened.container, "核对导入结果").click()
    await Bun.sleep(80)
    expect(reopened.imports[0]).toEqual(body)
  }
  expect(reopened.stored.document.cards).toHaveLength(3)
  expect(reopened.stored.document.cards[2].draft.prompt).toBe("雨夜城市街景")
  expect(reopened.stored.document.cards[2].draft.assets).toHaveLength(2)
  expect(reopened.container.querySelectorAll(".studio-board-card")).toHaveLength(3)
})

test("legacy material continuation can be restored without auto-generating and undone without losing its inputs", async () => {
  const card = newBoardCard("legacy", "image")
  card.uploadedImage = { id: "photo", name: "photo.png", url: "/test/.octo/test-board/uploads/photo.png", mime: "image/png", width: 10, height: 10 }
  card.continuation = { prompt: "续创 @参考图2", settings: { ...card.draft.settings, aspectRatio: "3:4" },
    assets: [{ id: "extra", name: "extra.png", url: "/test/.octo/test-board/uploads/extra.png", role: "reference" }] }
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [card] } })
  value.select(card.id)
  expect(value.container.textContent).toContain("恢复历史续创草稿")
  button(value.container, "恢复历史续创草稿").click()
  await value.save()
  expect(value.stored.document.cards).toHaveLength(2)
  expect(value.stored.document.cards[1].draft).toEqual({
    ...card.continuation,
    prompt: "续创 @extra\u200B",
    mentions: [{ start: 3, end: 10, sourceID: "upload:extra", generationID: "", mediaID: "extra" }],
  })
  expect(value.stored.document.cards[0].continuation).toBeUndefined()
  expect(value.stored.document.draftEdges).toMatchObject([{ sourceID: "legacy", targetID: value.stored.document.cards[1].id, role: "reference" }])
  expect(value.requests).toEqual([])
  value.key("z", true)
  await Bun.sleep(80)
  expect(value.stored.document.cards).toHaveLength(1)
  expect(value.stored.document.cards[0].continuation).toEqual(card.continuation)
})

test("historical duplicate mentions reopen and submit with unique aliases bound to the original images", async () => {
  const card = newBoardCard("legacy-duplicates", "image")
  card.draft.prompt = "@same\u200B和@same\u200B"
  card.draft.assets = ["a", "b"].map((id) => ({ id, name: "same.png", url: `/test/.octo/test-board/uploads/${id}.png`, role: "reference" }))
  card.draft.mentions = ["b", "a"].map((id, index) => ({ sourceID: `upload:${id}`, generationID: "", mediaID: id,
    start: index * 7, end: index * 7 + 6 }))
  const value = await setup({ document: { ...emptyBoard(), cards: [card] } })
  try {
    value.container.querySelector(".x6-node")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    const input = value.container.querySelector<HTMLElement>(".studio-board-prompt")!
    expect(Array.from(input.querySelectorAll(".studio-composer-at-chip-name"), (chip) => chip.textContent))
      .toEqual(["same_1", "same_2"])
    expect(Array.from(input.querySelectorAll("img"), (image) => image.getAttribute("src")))
      .toEqual([resolveStudioMediaUrl({ value: card.draft.assets[1].url, sdkUrl: "http://board.test", directory: "/test" }) ?? null,
        resolveStudioMediaUrl({ value: card.draft.assets[0].url, sdkUrl: "http://board.test", directory: "/test" }) ?? null])
    button(value.container, "发送新任务").click()
    await Bun.sleep(80)
    expect(value.requests).toHaveLength(1)
    expect(value.requests[0].board.snapshot.prompt).toBe("@same_1\u200B和@same_2\u200B")
    expect(value.requests[0].board.snapshot.references.map((reference) => [reference.mediaID, reference.title]))
      .toEqual([["a", "same_2.png"], ["b", "same_1.png"]])
    expect(value.saves.at(-1)?.document.cards[0].draft.mentions?.map((mention) => mention.mediaID)).toEqual(["b", "a"])
  } finally { value.dispose() }
})

test("board rich mentions keep their image identity through deletion and actual submission", async () => {
  const card = newBoardCard("rich-mention", "image")
  card.draft.prompt = "前@后"
  card.draft.assets = ["a", "b"].map((id) => ({ id, name: `${id}.png`, url: `/test/.octo/test-board/uploads/${id}.png`, role: "reference" }))
  const value = await setup({ document: { ...emptyBoard(), cards: [card] } })
  try {
    value.container.querySelector(".x6-node")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    const input = value.container.querySelector<HTMLElement>(".studio-board-prompt")!
    const range = document.createRange()
    range.setStart(input.firstChild!, 2)
    range.collapse(true)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    input.dispatchEvent(new Event("input", { bubbles: true }))
    expect(value.container.querySelector(".studio-at-menu")).not.toBeNull()
    value.container.querySelectorAll<HTMLElement>(".studio-at-menu-item")[1].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))
    expect(input.querySelector(".studio-composer-at-chip-name")?.textContent).toBe("b")
    button(value.container, "删除参考图 a.png").click()
    button(value.container, "发送新任务").click()
    await Bun.sleep(80)
    expect(value.requests).toHaveLength(1)
    expect(value.requests[0].prompt).toBe("前@b\u200B后")
    expect(value.requests[0].board.snapshot.references.map((reference) => reference.mediaID)).toEqual(["b"])
    expect(value.saves.at(-1)?.document.cards[0].draft.mentions?.[0].mediaID).toBe("b")
  } finally { value.dispose() }
})

function promptText(element: HTMLElement | null | undefined) {
  if (!element) return
  return element instanceof HTMLTextAreaElement ? element.value : composerText(element)
}

function setPrompt(element: HTMLElement, text: string) {
  if (element instanceof HTMLTextAreaElement) { element.value = text; return }
  element.textContent = text
}

test.each(["image", "video"] as const)("canvas %s multi-reference batches reject overflow before upload and hide the full upload entry", async (kind) => {
  const card = newBoardCard("reference-batch", kind)
  card.draft.settings.styleModel = "seedream-5-pro"
  card.draft.settings.videoInputMode = "multi-reference"
  card.draft.assets = [0, 1].map((index) => ({
    id: `existing-${index}`, name: `existing-${index}.png`, url: `https://example.test/${index}.png`, role: "reference",
  }))
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [card] } })
  value.select(card.id)
  button(value.container, "继续上传参考图").click()
  const input = value.container.querySelector<HTMLInputElement>('input[type="file"]')!
  expect(input.multiple).toBe(true)
  const overflow = new DataTransfer()
  Array.from({ length: 3 }, (_, index) => overflow.items.add(new File(["image"], `new-${index}.png`, { type: "image/png" })))
  input.files = overflow.files
  input.dispatchEvent(new Event("change", { bubbles: true }))
  await Bun.sleep(30)
  expect(document.querySelector(".floating-notice-message")?.textContent).toBe("上传失败：最多上传 4 张参考图。")
  expect(value.uploads).toHaveLength(0)
  expect(value.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(2)
  expect(value.container.querySelector(".studio-board-reference-warning")).toBeNull()
  const allowed = new DataTransfer()
  Array.from({ length: 2 }, (_, index) => allowed.items.add(new File(["image"], `new-${index}.png`, { type: "image/png" })))
  input.files = allowed.files
  input.dispatchEvent(new Event("change", { bubbles: true }))
  await Bun.sleep(80)
  expect(value.uploads).toHaveLength(2)
  expect(value.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(4)
  expect(value.container.querySelector('[aria-label="继续上传参考图"]')).toBeNull()
})

test("canvas model changes trim references to the conversation limit", async () => {
  const card = newBoardCard("reference-model", "image")
  card.draft.settings.styleModel = "seedream-5-pro"
  card.draft.prompt = "保留提示词"
  card.draft.assets = [0, 1, 2, 3].map((index) => ({
    id: `reference-${index}`, name: `reference-${index}.png`, url: `https://example.test/${index}.png`, role: "reference",
  }))
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [card] } })
  value.select(card.id)
  button(value.container, "Seedream 5.0 Pro").click()
  button(value.container, "千问").click()
  expect(value.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(3)
  expect(button(value.container, "发送新任务").disabled).toBe(false)
  button(value.container, "千问").click()
  button(value.container, "BDIcon").click()
  expect(value.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(1)
  expect(value.container.querySelector('[aria-label="继续上传参考图"]')).toBeNull()
  expect(value.container.querySelector<HTMLTextAreaElement>('[aria-label="生成提示词"]')?.value).toBe("保留提示词")
})

test("canvas video shortcut rejects overflowing multi-reference batches before upload", async () => {
  const source = newBoardCard("shortcut-reference-batch", "image")
  source.uploadedImage = { id: "source", name: "source.png", mime: "image/png", width: 1200, height: 800, url: "/test/source.png" }
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [source] } })
  createBoardSettings({ url: "http://board.test", directory: "/test", userIdx: "current-user" })
    .write("video", { ...source.draft.settings, videoInputMode: "multi-reference" })
  value.select(source.id)
  button(value.container, "视频生成").click()
  button(value.container, "继续上传参考图").click()
  const input = value.container.querySelector<HTMLInputElement>('input[type="file"]')!
  expect(input.multiple).toBe(true)
  const transfer = new DataTransfer()
  Array.from({ length: 4 }, (_, index) => transfer.items.add(new File(["image"], `new-${index}.png`, { type: "image/png" })))
  input.files = transfer.files
  input.dispatchEvent(new Event("change", { bubbles: true }))
  await Bun.sleep(30)
  expect(document.querySelector(".floating-notice-message")?.textContent).toBe("上传失败：最多上传 4 张参考图。")
  expect(value.uploads).toHaveLength(0)
  expect(value.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(1)
})

test("cleaning an unsupported template's legacy upload clears undo history even with a positive stored count", async () => {
  const source = newBoardCard("template-normal-source", "image", { x: 100, y: 100 })
  const card = newBoardCard("template-legacy-upload", "image", { x: 600, y: 100 })
  card.draft.settings.styleModel = "seedream-5-pro"
  card.draft.styleTemplate = { definition: { ...boardStyleTemplate, reference_image_setting: "not_supported", reference_image_count: 3 },
    input: { custom: "", mainPrompt: "", extraPrompt: "" } }
  card.draft.assets = [{ id: "old", name: "旧图.png", url: "/test/.octo/test-board/uploads/old.png", role: "reference" }]
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [source, card] } })
  const deadline = Date.now() + 2000
  while (!value.container.querySelector('[data-cell-id="template-legacy-upload"]') && Date.now() < deadline) await Bun.sleep(10)
  value.select(source.id)
  value.key("c", true)
  value.key("v", true)
  await value.save()
  expect(value.stored.document.cards).toHaveLength(3)
  value.select(card.id)
  expect(button(value.container, "发送新任务").disabled).toBe(true)
  button(value.container, "发送新任务").parentElement!.click()
  expect(document.querySelector(".floating-notice-message")?.textContent).toBe("当前模型最多支持 0 张参考图，请移除多余引用")
  button(value.container, "删除参考图 旧图.png").click()
  expect(document.querySelector(".floating-notice-message")?.textContent).toBe("已清理旧版异常引用，之前的操作记录已清空，无法撤销")
  await value.save()
  value.key("z", true)
  await Bun.sleep(40)
  expect(value.stored.document.cards).toHaveLength(3)
  expect(value.stored.document.cards.find((item) => item.id === card.id)!.draft.assets).toHaveLength(0)
})

test("canvas unsupported template uploads use the conversation notice before opening the picker", async () => {
  const card = newBoardCard("template-upload-disabled", "image")
  card.draft.settings.styleModel = "seedream-5-pro"
  card.draft.styleTemplate = {
    definition: { ...boardStyleTemplate, reference_image_setting: "not_supported", reference_image_count: 0 },
    input: { custom: "", mainPrompt: "", extraPrompt: "" },
  }
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [card] } })
  value.select(card.id)
  const input = value.container.querySelector<HTMLInputElement>('input[type="file"]')!
  const click = spyOn(input, "click")
  using restore = { [Symbol.dispose]: () => click.mockRestore() }
  expect(button(value.container, "上传参考图").classList.contains("disabled")).toBe(true)
  button(value.container, "上传参考图").click()
  expect(click).not.toHaveBeenCalled()
  expect(document.querySelector(".floating-notice-message")?.textContent).toBe("该风格模板不支持上传参考图")
  expect(value.uploads).toHaveLength(0)
  const transfer = new DataTransfer()
  transfer.items.add(new File(["image"], "paste.png", { type: "image/png" }))
  const drop = new Event("drop", { bubbles: true, cancelable: true })
  Object.defineProperty(drop, "dataTransfer", { value: transfer })
  value.container.querySelector(".studio-board-composer")!.dispatchEvent(drop)
  await Bun.sleep(30)
  expect(value.uploads).toHaveLength(0)
  expect(value.container.querySelectorAll(".studio-composer-ref-image")).toHaveLength(0)
})

test.each(["prompt", "reference"] as const)("canvas template missing required %s keeps generation disabled without an inline warning", async (required) => {
  const card = newBoardCard("template-input-required", "image")
  card.draft.settings.styleModel = "seedream-5-pro"
  card.draft.styleTemplate = {
    definition: {
      ...boardStyleTemplate,
      prompt_setting: required === "prompt" ? "required" : "optional",
      reference_image_setting: required === "reference" ? "fixed" : "optional",
      reference_image_count: 1,
    },
    input: { custom: "", mainPrompt: "", extraPrompt: "" },
  }
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [card] } })
  value.select(card.id)
  expect(button(value.container, "发送新任务").disabled).toBe(true)
  expect(value.container.querySelector(".studio-board-reference-warning")).toBeNull()
  expect(value.requests).toHaveLength(0)
})

const boardStyleTemplate = {
  idx: 501, title: "水彩测试", usage_instructions: "描述主体", example_images: [],
  template_type: "extract_style" as const, style_description: { overview: "水彩" },
  style_images: [], style_keywords: "", allowed_user_ids: null, creator_user_id: "current-user",
  permission_type: "all_users" as const, prompt_setting: "optional" as const,
  reference_image_setting: "optional" as const, reference_image_count: 3 as const,
}

test("canvas template menu is selection-only and optional empty input submits a persisted template snapshot", async () => {
  const lists: number[] = []
  using value = await canvasReview({ seedream: true, templates: async (input) => {
    lists.push(input.only_public)
    return { data: [boardStyleTemplate], total: 1 }
  } })
  value.select("review-a")
  button(value.container, "风格模板").click()
  await Bun.sleep(30)
  const menu = value.container.querySelector<HTMLElement>(".studio-style-template-menu")!
  expect(menu.textContent).not.toContain("创建模板")
  button(menu, "我的模板").click()
  await Bun.sleep(30)
  expect(lists).toEqual([1, 0])
  expect(menu.querySelector('[aria-label="编辑模板"]')).toBeNull()
  expect(menu.querySelector('[aria-label="删除模板"]')).toBeNull()
  expect(menu.querySelector(".editable")).toBeNull()
  menu.querySelector<HTMLButtonElement>(".studio-style-template-card-select")!.click()
  button(value.container, "发送新任务").click()
  await Bun.sleep(100)
  expect(value.requests).toHaveLength(1)
  expect(value.requests[0].prompt).toBe('{"overview":"水彩"}')
  expect(value.requests[0].board.snapshot.styleTemplate?.definition.idx).toBe(501)
  expect(value.stored.document.cards.find((card) => card.id === "review-a")?.draft.styleTemplate?.definition.idx).toBe(501)
})

test("switching template card models preserves supported choices and clears unsupported choices without affecting another card", async () => {
  using value = await canvasReview({ seedream: true, templates: async () => ({ data: [boardStyleTemplate], total: 1 }) })
  value.select("review-a")
  button(value.container, "风格模板").click()
  await Bun.sleep(30)
  value.container.querySelector<HTMLButtonElement>(".studio-style-template-card-select")!.click()
  button(value.container, "Seedream 5.0 Pro").click()
  button(value.container, "千问").click()
  expect(value.container.querySelector(".studio-composer-template-applied")).not.toBeNull()
  button(value.container, "千问").click()
  button(value.container, "BDIcon").click()
  expect(value.container.querySelector(".studio-composer-template-applied")).toBeNull()
  expect(Array.from(value.container.querySelectorAll("button")).some((item) => item.textContent === "风格模板")).toBe(false)
  await value.save()
  const draft = value.stored.document.cards.find((card) => card.id === "review-a")!.draft
  expect(draft.settings.styleModel).toBe("bd-icon")
  expect(draft.styleTemplate).toBeUndefined()
  expect(draft.prompt).toBe("")
  value.key("z", true)
  await Bun.sleep(80)
  value.select("review-a")
  expect(value.container.querySelector(".studio-composer-template-applied")).not.toBeNull()
  button(value.container, "千问").click()
  button(value.container, "BDIcon").click()
  button(value.container, "BDIcon").click()
  button(value.container, "千问").click()
  expect(button(value.container, "风格模板")).toBeDefined()
  expect(value.container.querySelector(".studio-composer-template-applied")).toBeNull()
})

test.each(["qwen", "seedream-5-pro"])("canvas %s recipe uses the conversation inline inputs and sends fixed text once", async (model) => {
  const card = newBoardCard("recipe", "image")
  card.draft.settings.styleModel = model
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [card] }, templates: async () => ({ data: [{
    ...boardStyleTemplate, template_type: "preset_recipe", play_description: "前【主体】后", fixed_reference_images: [{ url: "https://example.test/fixed.png" }],
  }], total: 1 }) })
  value.select("recipe")
  button(value.container, "风格模板").click()
  await Bun.sleep(30)
  value.container.querySelector<HTMLButtonElement>(".studio-style-template-card-select")!.click()
  const recipe = value.container.querySelector<HTMLElement>(".studio-composer-recipe-input")!
  const main = recipe.querySelector<HTMLElement>('[aria-label="模板主体提示词"]')!
  const extra = recipe.querySelector<HTMLElement>('[aria-label="模板补充提示词"]')!
  expect(main.tagName).toBe("SPAN")
  expect(extra.tagName).toBe("SPAN")
  expect(main.className).toBe("studio-composer-recipe-main")
  expect(extra.className).toBe("studio-composer-recipe-extra")
  expect(main.getAttribute("data-placeholder")).toBe("主体")
  expect(extra.getAttribute("data-placeholder")).toBe("可选输入补充提示词")
  expect(recipe.querySelector("textarea")).toBeNull()
  expect(recipe.textContent).toBe("")
  recipe.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))
  expect(document.activeElement).toBe(main)
  const transfer = new DataTransfer()
  transfer.items.add(new File(["image"], "paste.png", { type: "image/png" }))
  const paste = new Event("paste", { bubbles: true, cancelable: true })
  Object.defineProperty(paste, "clipboardData", { value: transfer })
  main.dispatchEvent(paste)
  expect(paste.defaultPrevented).toBe(true)
  expect(value.uploads).toHaveLength(0)
  main.innerText = "猫"
  main.dispatchEvent(new Event("input", { bubbles: true }))
  extra.innerText = "蓝色"
  extra.dispatchEvent(new Event("input", { bubbles: true }))
  extra.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }))
  await Bun.sleep(100)
  expect(value.requests).toHaveLength(1)
  expect(value.requests[0].prompt).toBe("前猫后蓝色")
  expect(value.requests[0].board.snapshot.styleTemplate?.input).toEqual({ custom: "", mainPrompt: "猫", extraPrompt: "蓝色" })
})

test.each([false, true])("template asset import separates built-in references while preserving duplicate user image URLs (restoration input: %s)", async (restoration) => {
  const fixture = assetImportFixture()
  const url = "https://provider.test/reference-a.png"
  const usage = {
    definition: { idx: 501, title: "配方", usage_instructions: "", example_images: [], template_type: "preset_recipe", play_description: "前【主体】后", fixed_reference_images: [{ url }], prompt_setting: "optional", reference_image_setting: "optional", reference_image_count: 2 },
    input: { custom: "", mainPrompt: "猫", extraPrompt: "蓝色" },
  } satisfies StudioTemplateUsage
  const request = { input: {
    board: { snapshot: { styleTemplate: usage } }, referenceImages: [url, url],
    extra: { template: { id: 501, prompt: { custom: "猫蓝色", mainPrompt: "猫", extraPrompt: "蓝色" } } },
  } }
  using value = await canvasReview({ ...fixture, results: { "gen-one": { ...fixture.results["gen-one"], request,
    ...(restoration ? { restorationInput: request.input } : {}), referenceImageUrls: [url] } } })
  await clickAsset(value)
  expect(value.imports).toHaveLength(1)
  expect(value.imports[0].styleTemplate).toMatchObject(usage)
  expect(value.imports[0].assets).toHaveLength(1)
  expect(value.uploads).toHaveLength(1)
})

test.each(["extract_style", "preset_recipe"] as const)("conversation template asset uses restoration input rather than provider request: %s", async (type) => {
  const fixture = assetImportFixture()
  const definition = type === "extract_style" ? boardStyleTemplate : {
    ...boardStyleTemplate, template_type: "preset_recipe" as const, play_description: "前【主体】后", fixed_reference_images: [],
  }
  using value = await canvasReview({ ...fixture,
    templateDetails: { [`/studio/template-detail/${definition.idx}`]: Response.json(definition) },
    results: { "gen-one": { ...fixture.results["gen-one"],
      request: { args: { template: { id: definition.idx, prompt: { custom: "供应商输入" } } } },
      restorationInput: {
        referenceImages: [],
        extra: { template: { id: definition.idx, prompt: { custom: "猫", mainPrompt: "主体", extraPrompt: "蓝色" } } },
      },
    } },
  })
  await clickAsset(value)
  expect(value.imports).toHaveLength(1)
  expect(value.imports[0].styleTemplate?.definition).toEqual(StudioTemplateDefinition.parse(definition))
  expect(value.imports[0].styleTemplate?.input).toEqual(type === "extract_style"
    ? { custom: "猫", mainPrompt: "", extraPrompt: "" }
    : { custom: "", mainPrompt: "主体", extraPrompt: "蓝色" })
})

test.each([403, 404])("unavailable template detail leaves asset import unlocked without submitting: %s", async (status) => {
  const fixture = assetImportFixture()
  using value = await canvasReview({ ...fixture,
    templateDetails: { "/studio/template-detail/999": Response.json({ error: "模板不可用" }, { status }) },
    results: { "gen-one": { ...fixture.results["gen-one"], restorationInput: {
      referenceImages: [], extra: { template: { id: 999, prompt: { custom: "猫" } } },
    } } },
  })
  await clickAsset(value)
  expect(document.querySelector(".floating-notice-message")?.textContent).toContain("模板不可用")
  expect(value.container.querySelector(".studio-board-assets [role='alert']")).toBeNull()
  expect(value.imports).toHaveLength(0)
  expect(value.container.querySelector<HTMLButtonElement>(".studio-board-assets-grid button")!.disabled).toBe(false)
  expect(value.container.textContent).not.toContain("核对前已暂停编辑和保存")
})

test("provider request without restoration input fails before importing instead of dropping its template", async () => {
  const fixture = assetImportFixture()
  using value = await canvasReview({ ...fixture, results: { "gen-one": { ...fixture.results["gen-one"],
    request: { args: { template: { id: 501, prompt: { custom: "猫" } } } },
  } } })
  await clickAsset(value)
  expect(document.querySelector(".floating-notice-message")?.textContent).toContain("原任务缺少可恢复的生成输入")
  expect(value.imports).toHaveLength(0)
  expect(value.container.querySelector<HTMLButtonElement>(".studio-board-assets-grid button")!.disabled).toBe(false)
})

test("unrestorable asset preserves the library and shows a floating notice without a grid error", async () => {
  const fixture = assetImportFixture()
  using value = await canvasReview({ ...fixture, results: { "gen-one": { ...fixture.results["gen-one"],
    restorationError: "原任务生成输入不完整，无法恢复，请选择其他素材",
  } } })
  await clickAsset(value)
  expect(document.querySelector(".floating-notice-message")?.textContent).toBe("原任务生成输入不完整，无法恢复，请选择其他素材")
  expect(value.container.querySelector(".studio-board-assets [role='alert']")).toBeNull()
  expect(value.imports).toHaveLength(0)
  expect(value.container.querySelector<HTMLButtonElement>(".studio-board-assets-grid button")!.disabled).toBe(false)
})

test("template reference cleanup removes X6 edges and undo restores the draft and visible edge", async () => {
  using value = await canvasReview({ document: {
    ...emptyBoard(), cards: [newBoardCard("source", "image"), newBoardCard("target", "image", { x: 400, y: 400 })],
    draftEdges: [{ id: "template-edge", sourceID: "source", targetID: "target", role: "reference" }],
  }, templates: async () => ({ data: [{ ...boardStyleTemplate, reference_image_setting: "not_supported", reference_image_count: 0 }], total: 1 }) })
  value.select("target")
  expect(value.graph!.getCellById("template-edge")).toBeDefined()
  button(value.container, "风格模板").click()
  await Bun.sleep(30)
  value.container.querySelector<HTMLButtonElement>(".studio-style-template-card-select")!.click()
  expect(value.graph!.getCellById("template-edge")).toBeNull()
  await value.save()
  expect(value.stored.document.draftEdges).toEqual([])
  value.key("z", true)
  await Bun.sleep(80)
  expect(value.graph!.getCellById("template-edge")).toBeDefined()
  expect(value.stored.document.cards.find((card) => card.id === "target")?.draft.styleTemplate).toBeUndefined()
})

test("inline recipe reference insertion follows the focused extra field", async () => {
  const card = newBoardCard("recipe-reference", "image")
  card.draft.settings.styleModel = "seedream-5-pro"
  card.draft.assets = [{ id: "reference", name: "cat.png", url: "https://example.test/cat.png", role: "reference" }]
  card.draft.styleTemplate = {
    definition: { idx: 1, title: "配方", usage_instructions: "", example_images: [], template_type: "preset_recipe", play_description: "前【主体】后", fixed_reference_images: [], prompt_setting: "optional", reference_image_setting: "optional", reference_image_count: 3 },
    input: { custom: "", mainPrompt: "猫", extraPrompt: "" },
  }
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [card] } })
  value.select(card.id)
  const extra = value.container.querySelector<HTMLElement>(".studio-composer-recipe-extra")!
  extra.focus()
  const range = document.createRange()
  range.selectNodeContents(extra)
  range.collapse(false)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  extra.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }))
  button(value.container, "引用参考").click()
  value.container.querySelector<HTMLElement>(".studio-at-menu-item")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))
  expect(extra.querySelector(".studio-composer-at-chip")).not.toBeNull()
  expect(value.container.querySelector(".studio-composer-recipe-main .studio-composer-at-chip")).toBeNull()
  button(value.container, "发送新任务").click()
  await Bun.sleep(100)
  expect(value.requests).toHaveLength(1)
  expect(value.requests[0].board.snapshot.styleTemplate?.input.mainPrompt).toBe("猫")
  expect(value.requests[0].board.snapshot.styleTemplate?.input.extraPrompt).toContain("@cat")
  expect(value.requests[0].board.snapshot.styleTemplate?.mentions?.extraPrompt).toHaveLength(1)
})

test.each(["extract_style", "preset_recipe"] as const)("switching a %s template with references to Qwen preserves plain text and can submit", async (type) => {
  const card = newBoardCard("switch-bound-template", "image")
  card.draft.settings.styleModel = "seedream-5-pro"
  card.draft.assets = [{ id: "reference", name: "参考图1.png", url: "https://example.test/reference.png", role: "reference" }]
  const mention = { sourceID: "upload:reference", generationID: "", mediaID: "reference", start: 2, end: 8 }
  card.draft.styleTemplate = {
    definition: type === "extract_style" ? boardStyleTemplate : { ...boardStyleTemplate, template_type: "preset_recipe", play_description: "前【主体】后", fixed_reference_images: [] },
    input: { custom: type === "extract_style" ? "使用@参考图1\u200B" : "", mainPrompt: type === "preset_recipe" ? "使用@参考图1\u200B" : "", extraPrompt: type === "preset_recipe" ? "补充@参考图1\u200B" : "" },
    mentions: { custom: type === "extract_style" ? [mention] : [], mainPrompt: type === "preset_recipe" ? [mention] : [], extraPrompt: type === "preset_recipe" ? [mention] : [] },
  }
  card.draft.prompt = card.draft.styleTemplate.input.custom
  card.draft.mentions = card.draft.styleTemplate.mentions?.custom
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [card] } })
  value.select(card.id)
  expect(value.container.querySelectorAll(".studio-composer-at-chip").length).toBeGreaterThan(0)
  button(value.container, "Seedream 5.0 Pro").click()
  button(value.container, "千问").click()
  expect(value.container.querySelector(".studio-composer-template-applied")).not.toBeNull()
  expect(value.container.querySelectorAll(".studio-composer-at-chip")).toHaveLength(0)
  if (type === "extract_style") expect(value.container.querySelector<HTMLTextAreaElement>('[aria-label="生成提示词"]')!.value).toBe("使用参考图1")
  if (type === "preset_recipe") {
    expect(value.container.querySelector(".studio-composer-recipe-main")!.textContent).toBe("使用参考图1")
    expect(value.container.querySelector(".studio-composer-recipe-extra")!.textContent).toBe("补充参考图1")
  }
  button(value.container, "发送新任务").click()
  await Bun.sleep(100)
  expect(value.requests).toHaveLength(1)
  expect(value.requests[0].board.snapshot.settings.styleModel).toBe("qwen")
  expect(value.requests[0].board.snapshot.styleTemplate?.definition.idx).toBe(501)
  expect(value.requests[0].board.snapshot.styleTemplate?.mentions).toEqual({ custom: [], mainPrompt: [], extraPrompt: [] })
  expect(value.requests[0].board.snapshot.references).toHaveLength(1)
  expect(value.requests[0].prompt).toBe(type === "extract_style" ? '使用参考图1{"overview":"水彩"}' : "前使用参考图1后补充参考图1")
})

test.each(["wheel", "trackpad", "zoom", "gesture"])("marquee and completed selection follow %s viewport changes", async (input) => {
  const { Graph } = await import("@antv/x6")
  const capture = spyOn(Graph.prototype, "addNode")
  const value = await setup({ document: { ...emptyBoard(), cards: [
    newBoardCard("selection-a", "image", { x: 100, y: 100 }),
    newBoardCard("selection-b", "image", { x: 500, y: 100 }),
  ] } })
  const result = capture.mock.results[0]
  if (result.type !== "return") throw new Error("Expected a real X6 node")
  const graph = result.value.model!.graph
  // Happy DOM does not compose SVG transforms into getScreenCTM.
  const ctm = spyOn(graph.view.stage, "getScreenCTM").mockImplementation(() => graph.matrix())
  try {
    graph.zoomTo(1)
    graph.translate(0, 0)
    const canvas = value.container.querySelector(".studio-board-graph")!
    const board = value.container.querySelector(".studio-board")!
    canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 80, clientY: 80 }))
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 450, clientY: 460 }))
    const marquee = value.container.querySelector<HTMLElement>(".studio-board-marquee")!
    expect(marquee.style.width).toBe("370px")
    if (input === "wheel" || input === "trackpad")
      canvas.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: 120, deltaY: input === "trackpad" ? 40.5 : 40 }))
    if (input === "zoom") {
      const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -100 })
      Object.defineProperties(event, { ctrlKey: { value: true }, clientX: { value: 450 }, clientY: { value: 460 } })
      canvas.dispatchEvent(event)
      await Bun.sleep(30)
    }
    if (input === "gesture") {
      for (const [type, scale] of [["gesturestart", 1], ["gesturechange", 1.5], ["gestureend", 1.5]] as const) {
        const event = new Event(type, { bubbles: true, cancelable: true })
        Object.defineProperties(event, { scale: { value: scale }, clientX: { value: 450 }, clientY: { value: 460 } })
        board.dispatchEvent(event)
      }
    }
    const start = graph.localToClient(80, 80)
    expect(parseFloat(marquee.style.left)).toBeCloseTo(Math.min(start.x, 450))
    expect(parseFloat(marquee.style.top)).toBeCloseTo(Math.min(start.y, 460))
    expect(parseFloat(marquee.style.width)).toBeCloseTo(Math.abs(450 - start.x))
    expect(parseFloat(marquee.style.height)).toBeCloseTo(Math.abs(460 - start.y))
    expect(marquee.style.width).not.toBe("370px")
    if (input === "wheel" || input === "trackpad") {
      expect(marquee.style.left).toBe("-40px")
      expect(marquee.style.width).toBe("490px")
    }
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 450, clientY: 460 }))
    await Bun.sleep(10)
    expect(value.container.querySelector(".studio-board-marquee")).toBeNull()
    if (input === "wheel" || input === "trackpad")
      expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(2)
    // Select both nodes at a non-default viewport, then verify pure pans after zoom settles.
    graph.zoomTo(1)
    graph.translate(20, 30)
    canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 80, clientY: 80 }))
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 900, clientY: 500 }))
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    await Bun.sleep(30)
    const rect = value.container.querySelector<HTMLElement>(".studio-board-selection-box")!
    expect(rect.style.left).toBe("112px")
    const width = parseFloat(rect.style.width)
    canvas.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaX: 30, deltaY: 50 }))
    expect(rect.style.left).toBe("82px")
    expect(rect.style.top).toBe("72px")
    board.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: " ", code: "Space" }))
    canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 40, clientY: 40 }))
    canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 40, clientY: 40 }))
    document.body.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, button: 0, clientX: 100, clientY: 90 }))
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
    document.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: " ", code: "Space" }))
    expect(rect.style.left).toBe("142px")
    expect(rect.style.top).toBe("122px")
    graph.zoomTo(2)
    await Bun.sleep(30)
    graph.translate(-60, -70)
    expect(rect.style.left).toBe("132px")
    expect(rect.style.top).toBe("122px")
    expect(parseFloat(rect.style.width)).toBeCloseTo((width - 16) * 2 + 16)
    expect(graph.getCellById("selection-a")!.getBBox().x).toBe(100)
    expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(2)
  } finally { ctm.mockRestore(); value.dispose(); capture.mockRestore() }
})

test.each(["release", "drag", "cancel"])("group selection survives held pointer across frames and %s without selecting member visuals", async (end) => {
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [
    newBoardCard("held-a", "image", { x: 100, y: 100 }),
    newBoardCard("held-b", "image", { x: 500, y: 400 }),
  ], groups: [{ id: "held-group", title: "跨帧编组", cardIDs: ["held-a", "held-b"] }] } })
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  const graph = value.graph!
  const group = graph.getCellById("group:held-group")!
  if (!group.isNode()) throw new Error("Missing held group node")
  const origin = group.position()
  const element = value.node("group:held-group")
  element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 82, clientY: 82 }))
  element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 82, clientY: 82 }))
  // Keep the button held while the scheduled selection refresh actually runs.
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  expect(group.getAttrs()).toMatchObject({ label: { fill: "#0a59f7" }, iconColor: { floodColor: "#0a59f7" }, body: { stroke: "#1e7bff" } })
  expect(group.position()).toEqual(origin)
  expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(0)
  expect(value.container.querySelectorAll(".x6-port").length).toBeGreaterThan(0)
  expect(button(value.container, "解除编组")).toBeDefined()
  if (end === "drag") {
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 1, clientX: 142, clientY: 132 }))
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    expect(group.position()).toEqual({ x: origin.x + 60, y: origin.y + 50 })
    expect(graph.getCellById("held-a")!.getBBox().topLeft.toJSON()).toEqual({ x: 160, y: 150 })
    expect(graph.getCellById("held-b")!.getBBox().topLeft.toJSON()).toEqual({ x: 560, y: 450 })
  }
  document.dispatchEvent(new PointerEvent(end === "cancel" ? "pointercancel" : "pointerup", { bubbles: true, button: 0, clientX: 142, clientY: 132 }))
  document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  expect(group.getAttrs()).toMatchObject({ label: { fill: "#0a59f7" }, body: { stroke: "#1e7bff" } })
  expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(0)
  // Let the drag's synthetic-click suppression expire before starting another click.
  await Bun.sleep(10)
  value.key("Escape")
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  expect(group.getAttrs()).toMatchObject({ label: { fill: "#777" }, iconColor: { floodColor: "#777" }, body: { stroke: "transparent" } })
  value.select("held-a")
  expect(value.node("held-a").querySelector(".studio-board-card.selected")).not.toBeNull()
  expect(value.node("held-b").querySelector(".studio-board-card.selected")).toBeNull()
  value.select("held-b", true)
  expect(value.container.querySelectorAll(".studio-board-card.selected")).toHaveLength(2)
})

const groupFrames = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
async function fixedFrameReview(empty = false) {
  const value = await canvasReview({ document: { ...emptyBoard(), cards: empty ? [] : [
    newBoardCard("frame-a", "image", { x: 100, y: 100 }),
    newBoardCard("frame-b", "image", { x: 500, y: 300 }),
  ], groups: [{ id: "fixed", title: "固定编组", cardIDs: empty ? [] : ["frame-a", "frame-b"], bounds: { x: 80, y: 80, width: 800, height: 600 } }] } })
  await groupFrames()
  value.select("group:fixed")
  const group = value.graph!.getCellById("group:fixed")!
  if (!group.isNode()) throw new Error("Missing fixed group")
  return { ...value, group }
}

test.each([
  ["n", { x: 80, y: 110, width: 800, height: 570 }],
  ["e", { x: 80, y: 80, width: 840, height: 600 }],
  ["s", { x: 80, y: 80, width: 800, height: 630 }],
  ["w", { x: 120, y: 80, width: 760, height: 600 }],
  ["nw", { x: 120, y: 110, width: 760, height: 570 }],
  ["ne", { x: 80, y: 110, width: 840, height: 570 }],
  ["sw", { x: 120, y: 80, width: 760, height: 630 }],
  ["se", { x: 80, y: 80, width: 840, height: 630 }],
] as const)("fixed group %s resize persists and undoes without moving members", async (handle, expected) => {
  using value = await fixedFrameReview()
  const initial = value.group.getBBox().toJSON()
  const control = value.container.querySelector(`[data-handle="${handle}"]`)!
  expect(value.container.querySelectorAll(".studio-board-group-resize-handle")).toHaveLength(8)
  control.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 100 }))
  await groupFrames()
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 1, clientX: 140, clientY: 130 }))
  expect(value.group.getBBox().toJSON()).toEqual(expected)
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  await value.save()
  expect(value.stored.document.groups[0].bounds).toEqual(expected)
  expect(value.stored.document.groups[0].cardIDs).toEqual(["frame-a", "frame-b"])
  expect(value.stored.document.cards.map((card) => card.position)).toEqual([{ x: 100, y: 100 }, { x: 500, y: 300 }])
  value.key("z", true)
  await Bun.sleep(80)
  expect(value.graph!.getCellById("group:fixed")!.getBBox().toJSON()).toEqual(initial)
  expect(value.stored.document.groups[0].bounds).toEqual(initial)
})

test("moving a member preserves the frame and only full exit on release detaches it with undo", async () => {
  using value = await fixedFrameReview()
  const drag = (x: number) => {
    value.node("frame-a").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 100, clientY: 100 }))
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 1, clientX: x, clientY: 100 }))
  }
  drag(850)
  await groupFrames()
  expect(value.group.getBBox().toJSON()).toEqual({ x: 80, y: 80, width: 800, height: 600 })
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }))
  await value.save()
  expect(value.stored.document.groups[0].cardIDs).toContain("frame-a")
  await Bun.sleep(10)
  drag(200)
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  await value.save()
  expect(value.stored.document.groups[0].cardIDs).not.toContain("frame-a")
  value.key("z", true)
  await Bun.sleep(80)
  expect(value.stored.document.groups[0].cardIDs).toContain("frame-a")
  expect(value.stored.document.cards[0].position.x).toBe(850)
})

test("legacy groups acquire fixed bounds once and preserve them across save and reopening", async () => {
  const value = await canvasReview({ document: { ...emptyBoard(), cards: [newBoardCard("old", "image", { x: 100, y: 100 })], groups: [{ id: "legacy", title: "旧编组", cardIDs: ["old"] }] } })
  await groupFrames()
  await value.save()
  expect(value.stored.document.groups[0].bounds).toEqual({ x: 82, y: 82, width: 336, height: 336 })
  const document = BoardDocument.parse(value.stored.document)
  value.dispose()
  using reopened = await canvasReview({ document })
  await groupFrames()
  const member = reopened.graph!.getCellById("old")!
  if (!member.isNode()) throw new Error("Missing legacy member")
  member.position(900, 900)
  await groupFrames()
  expect(reopened.graph!.getCellById("group:legacy")!.getBBox().toJSON()).toEqual(document.groups[0].bounds!)
})

test.each(["pointercancel", "Escape", "blur"])("group resize at nondefault zoom cancels on %s and clamps minimum size", async (end) => {
  using value = await fixedFrameReview()
  const graph = value.graph!
  const ctm = spyOn(graph.view.stage, "getScreenCTM").mockImplementation(() => graph.matrix())
  try {
    graph.zoomTo(2)
    graph.translate(50, 60)
    const initial = value.group.getBBox().toJSON()
    const handle = value.container.querySelector('[data-handle="se"]')!
    handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: 200, clientY: 200 }))
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 1, clientX: 280, clientY: 260 }))
    expect(value.group.size()).toEqual({ width: 840, height: 630 })
    if (end === "Escape") value.key("Escape")
    if (end === "blur") window.dispatchEvent(new Event("blur"))
    if (end === "pointercancel") document.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }))
    expect(value.group.getBBox().toJSON()).toEqual(initial)
    await value.save()
    expect(value.stored.document.groups[0].bounds).toEqual(initial)
    value.select("group:fixed")
    value.container.querySelector('[data-handle="nw"]')!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 200, clientY: 200 }))
    document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 5000, clientY: 5000 }))
    expect(value.group.size()).toEqual({ width: 64, height: 64 })
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    await value.save()
    expect(value.stored.document.groups[0].cardIDs).toEqual(["frame-a", "frame-b"])
  } finally { ctm.mockRestore() }
})

test("empty fixed groups persist, move, copy, paste, delete and undo", async () => {
  using value = await fixedFrameReview(true)
  expect(button(value.container, "整理").disabled).toBe(true)
  value.node("group:fixed").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 80, clientY: 80 }))
  await groupFrames()
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 140, clientY: 130 }))
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }))
  await value.save()
  expect(value.stored.document.groups[0]).toMatchObject({ cardIDs: [], bounds: { x: 140, y: 130, width: 800, height: 600 } })
  value.key("c", true)
  value.key("v", true)
  await value.save()
  expect(value.stored.document.groups).toHaveLength(2)
  expect(value.stored.document.groups[1]).toMatchObject({ cardIDs: [], bounds: { x: 180, y: 170, width: 800, height: 600 } })
  value.key("Delete")
  await value.save()
  expect(value.stored.document.groups).toHaveLength(1)
  value.key("z", true)
  await Bun.sleep(80)
  expect(value.stored.document.groups).toHaveLength(2)
})

test("deleting the last member keeps the empty frame while deleting the selected group removes it", async () => {
  using value = await fixedFrameReview()
  value.select("frame-a")
  value.select("frame-b", true)
  value.key("Delete")
  await value.save()
  expect(value.stored.document.cards).toEqual([])
  expect(value.stored.document.groups[0]).toMatchObject({ cardIDs: [], bounds: { x: 80, y: 80, width: 800, height: 600 } })
  value.select("group:fixed")
  value.key("Delete")
  await value.save()
  expect(value.stored.document.groups).toEqual([])
})

test("resized group bounds survive reopening and the last dragged-out member leaves an empty frame", async () => {
  const value = await canvasReview({ document: { ...emptyBoard(), cards: [newBoardCard("last", "image", { x: 100, y: 100 })], groups: [{ id: "single", title: "单卡编组", cardIDs: ["last"], bounds: { x: 80, y: 80, width: 400, height: 400 } }] } })
  await groupFrames()
  value.select("group:single")
  value.container.querySelector('[data-handle="se"]')!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 100, clientY: 100 }))
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 300, clientY: 200 }))
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  value.node("last").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 100, clientY: 100 }))
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 900, clientY: 100 }))
  // The frame is stable even while the final member is outside, before releasing.
  await groupFrames()
  expect(value.graph!.getCellById("group:single")!.getBBox().toJSON()).toEqual({ x: 80, y: 80, width: 600, height: 500 })
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 100, clientY: 100 }))
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
  await value.save()
  expect(value.stored.document.groups[0].cardIDs).toEqual(["last"])
  await Bun.sleep(10)
  value.node("last").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 100, clientY: 100 }))
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 900, clientY: 100 }))
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
  await value.save()
  expect(value.graph!.getCellById("last")!.getBBox().x).toBe(900)
  const documentValue = BoardDocument.parse(value.stored.document)
  expect(documentValue.groups[0].cardIDs).toEqual([])
  value.dispose()
  using reopened = await canvasReview({ document: documentValue })
  await groupFrames()
  expect(reopened.graph!.getCellById("group:single")!.getBBox().toJSON()).toEqual({ x: 80, y: 80, width: 600, height: 500 })
})

test("restoring an empty-group-only draft creates a session and autosaves the frame", async () => {
  const confirm = spyOn(window, "confirm").mockReturnValue(true)
  const draft = { ...emptyBoard(), groups: [{ id: "empty-draft", title: "空编组草稿", cardIDs: [], bounds: { x: 20, y: 30, width: 900, height: 700 } }] }
  const value = await setup({ fresh: true, backupValue: JSON.stringify({ creationID: crypto.randomUUID(), revision: 0, document: draft, pending: [], reboots: [], suppressed: [] }) })
  try {
    const deadline = Date.now() + 3000
    while (!value.saves.length && Date.now() < deadline) await Bun.sleep(10)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(value.creations).toHaveLength(1)
    expect(value.stored.document.groups).toEqual(draft.groups)
    expect(value.stored.document.cards).toEqual([])
    expect(value.container.querySelector(".studio-board-empty")).toBeNull()
  } finally { value.dispose(); confirm.mockRestore() }
})

async function dropCard(value: Awaited<ReturnType<typeof canvasReview>>, id: string, x: number, y: number) {
  await Bun.sleep(10)
  const box = value.graph!.getCellById(id)!.getBBox()
  value.node(id).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: box.x, clientY: box.y }))
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 1, clientX: x, clientY: y }))
  await groupFrames()
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: x, clientY: y }))
  document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0, clientX: x, clientY: y }))
  await value.save()
}

test("cards can reenter their emptied group and membership survives save, undo and reopening", async () => {
  const value = await canvasReview({ document: { ...emptyBoard(), cards: [newBoardCard("returning", "image", { x: 100, y: 100 })], groups: [
    { id: "home", title: "原编组", cardIDs: ["returning"], bounds: { x: 80, y: 80, width: 500, height: 500 } },
  ] } })
  try {
    await groupFrames()
    await dropCard(value, "returning", 900, 100)
    expect(value.stored.document.groups[0].cardIDs).toEqual([])
    await dropCard(value, "returning", 100, 100)
    expect(value.stored.document.groups[0].cardIDs).toEqual(["returning"])
    expect(value.stored.document.groups[0].bounds).toEqual({ x: 80, y: 80, width: 500, height: 500 })
    value.key("z", true)
    await Bun.sleep(80)
    expect(value.stored.document.groups[0].cardIDs).toEqual([])
    expect(value.stored.document.cards[0].position.x).toBe(900)
    await dropCard(value, "returning", 100, 100)
    const saved = BoardDocument.parse(value.stored.document)
    value.dispose()
    using reopened = await canvasReview({ document: saved })
    await groupFrames()
    expect(reopened.stored.document.groups[0].cardIDs).toEqual(["returning"])
    reopened.select("group:home")
    expect(button(reopened.container, "解除编组")).toBeDefined()
  } finally { value.dispose() }
})

test("ungrouped cards enter on center containment and transfer atomically between fixed groups", async () => {
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [newBoardCard("incoming", "image", { x: 900, y: 100 })], groups: [
    { id: "first", title: "一", cardIDs: [], bounds: { x: 80, y: 80, width: 500, height: 500 } },
    { id: "second", title: "二", cardIDs: [], bounds: { x: 900, y: 600, width: 500, height: 500 } },
  ] } })
  await groupFrames()
  await dropCard(value, "incoming", 550, 100)
  expect(value.stored.document.groups.flatMap((group) => group.cardIDs)).toEqual([])
  await dropCard(value, "incoming", 100, 100)
  expect(value.stored.document.groups.map((group) => group.cardIDs)).toEqual([["incoming"], []])
  await dropCard(value, "incoming", 550, 100)
  expect(value.stored.document.groups.map((group) => group.cardIDs)).toEqual([["incoming"], []])
  await dropCard(value, "incoming", 950, 650)
  expect(value.stored.document.groups.map((group) => group.cardIDs)).toEqual([[], ["incoming"]])
  value.key("z", true)
  await Bun.sleep(80)
  expect(value.stored.document.groups.map((group) => group.cardIDs)).toEqual([["incoming"], []])
})

test("overlapping groups accept a card into only the smallest frame and keep its existing owner", async () => {
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [newBoardCard("incoming", "image", { x: 1200, y: 100 })], groups: [
    { id: "large", title: "大", cardIDs: [], bounds: { x: 0, y: 0, width: 1000, height: 800 } },
    { id: "small", title: "小", cardIDs: [], bounds: { x: 100, y: 100, width: 500, height: 500 } },
  ] } })
  await groupFrames()
  await dropCard(value, "incoming", 150, 150)
  expect(value.stored.document.groups.map((group) => group.cardIDs)).toEqual([[], ["incoming"]])
  await dropCard(value, "incoming", 550, 150)
  expect(value.stored.document.groups.map((group) => group.cardIDs)).toEqual([[], ["incoming"]])
  expect(new Set(value.stored.document.groups.flatMap((group) => group.cardIDs)).size).toBe(1)
})

test("moving an empty group over a card does not adopt it without a card drop", async () => {
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [newBoardCard("outside", "image", { x: 900, y: 100 })], groups: [
    { id: "moving", title: "移动编组", cardIDs: [], bounds: { x: 0, y: 0, width: 500, height: 500 } },
  ] } })
  await groupFrames()
  value.node("group:moving").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 0, clientY: 0 }))
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 850, clientY: 0 }))
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
  await value.save()
  expect(value.stored.document.groups[0].cardIDs).toEqual([])
})

test("group entry preview follows the eventual drop target without changing membership before release", async () => {
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [newBoardCard("preview-card", "image", { x: 1600, y: 100 })], groups: [
    { id: "preview-a", title: "一", cardIDs: [], bounds: { x: 80, y: 80, width: 500, height: 500 } },
    { id: "preview-b", title: "二", cardIDs: [], bounds: { x: 800, y: 80, width: 500, height: 500 } },
  ] } })
  await groupFrames()
  const first = value.graph!.getCellById("group:preview-a")!
  const second = value.graph!.getCellById("group:preview-b")!
  value.node("preview-card").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 1600, clientY: 100 }))
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 1, clientX: 100, clientY: 100 }))
  await groupFrames()
  expect(first.getAttrs()).toMatchObject({ body: { stroke: "#1e7bff", fill: "#edf4ff" }, label: { fill: "#0a59f7" }, iconColor: { floodColor: "#0a59f7" } })
  expect(second.getAttrs().body?.stroke).toBe("transparent")
  expect(value.container.querySelector(".studio-board-group-resize")).toBeNull()
  await value.save()
  expect(value.stored.document.groups.map((group) => group.cardIDs)).toEqual([[], []])
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 1, clientX: 850, clientY: 100 }))
  expect(first.getAttrs()).toMatchObject({ body: { stroke: "transparent", fill: "#fff" }, label: { fill: "#777" } })
  expect(second.getAttrs().body).toMatchObject({ stroke: "#1e7bff", fill: "#edf4ff" })
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 1, clientX: 1400, clientY: 100 }))
  expect(second.getAttrs().body).toMatchObject({ stroke: "transparent", fill: "#fff" })
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 1, clientX: 850, clientY: 100 }))
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
  await value.save()
  expect(value.stored.document.groups.map((group) => group.cardIDs)).toEqual([[], ["preview-card"]])
  expect(second.getAttrs()).toMatchObject({ body: { stroke: "transparent", fill: "#fff" }, label: { fill: "#777" } })
})

test.each(["pointercancel", "blur"])("overlapping group entry preview clears on %s", async (end) => {
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [newBoardCard("preview-card", "image", { x: 1600, y: 100 })], groups: [
    { id: "preview-large", title: "大", cardIDs: [], bounds: { x: 0, y: 0, width: 1000, height: 800 } },
    { id: "preview-small", title: "小", cardIDs: [], bounds: { x: 100, y: 100, width: 500, height: 500 } },
  ] } })
  await groupFrames()
  value.node("preview-card").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 1600, clientY: 100 }))
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 1, clientX: 150, clientY: 150 }))
  await groupFrames()
  expect(value.graph!.getCellById("group:preview-large")!.getAttrs().body?.stroke).toBe("transparent")
  expect(value.graph!.getCellById("group:preview-small")!.getAttrs().body?.stroke).toBe("#1e7bff")
  if (end === "blur") window.dispatchEvent(new Event("blur"))
  if (end === "pointercancel") document.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }))
  await groupFrames()
  expect(value.graph!.getCellById("group:preview-small")!.getAttrs()).toMatchObject({ body: { stroke: "transparent", fill: "#fff" }, label: { fill: "#777" } })
})

test("multi-card entry previews all destinations and whole-group drags do not preview nesting", async () => {
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [
    newBoardCard("preview-a", "image", { x: 1600, y: 100 }), newBoardCard("preview-b", "image", { x: 2400, y: 100 }),
  ], groups: [
    { id: "preview-first", title: "一", cardIDs: [], bounds: { x: 80, y: 80, width: 500, height: 500 } },
    { id: "preview-second", title: "二", cardIDs: [], bounds: { x: 880, y: 80, width: 500, height: 500 } },
  ] } })
  await groupFrames()
  value.select("preview-a")
  value.select("preview-b", true)
  value.node("preview-a").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 1600, clientY: 100 }))
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 1, clientX: 100, clientY: 100 }))
  await groupFrames()
  expect(value.graph!.getCellById("group:preview-first")!.getAttrs().body?.fill).toBe("#edf4ff")
  expect(value.graph!.getCellById("group:preview-second")!.getAttrs().body?.fill).toBe("#edf4ff")
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
  await value.save()
  expect(value.stored.document.groups.map((group) => group.cardIDs)).toEqual([["preview-a"], ["preview-b"]])
  await Bun.sleep(10)
  value.node("group:preview-first").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 80, clientY: 80 }))
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 1, clientX: 880, clientY: 80 }))
  await groupFrames()
  expect(value.graph!.getCellById("group:preview-first")!.getAttrs().body).toMatchObject({ stroke: "#1e7bff", fill: "#fff" })
  expect(value.graph!.getCellById("group:preview-second")!.getAttrs().body).toMatchObject({ stroke: "transparent", fill: "#fff" })
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
})

test.each([
  ["right", 350, 150, { x: 100, y: 100, width: 568, height: 400 }],
  ["left", -30, 150, { x: -48, y: 100, width: 548, height: 400 }],
  ["bottom", 150, 350, { x: 100, y: 100, width: 400, height: 568 }],
  ["top", 150, -30, { x: 100, y: -48, width: 400, height: 548 }],
  ["corner", 350, 350, { x: 100, y: 100, width: 568, height: 568 }],
] as const)("new member dropped across the %s edge expands the frame once and undoes atomically", async (_edge, x, y, expected) => {
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [newBoardCard("entering", "image", { x: 1200, y: 1200 })], groups: [
    { id: "expanding", title: "接纳编组", cardIDs: [], bounds: { x: 100, y: 100, width: 400, height: 400 } },
  ] } })
  await groupFrames()
  const group = value.graph!.getCellById("group:expanding")!
  value.node("entering").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 1200, clientY: 1200 }))
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 1, clientX: x, clientY: y }))
  await groupFrames()
  expect(group.getBBox().toJSON()).toEqual({ x: 100, y: 100, width: 400, height: 400 })
  expect(group.getAttrs().body?.stroke).toBe("#1e7bff")
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
  await value.save()
  expect(value.stored.document.groups[0]).toMatchObject({ cardIDs: ["entering"], bounds: expected })
  expect(group.getBBox().toJSON()).toEqual(expected)
  value.key("z", true)
  await Bun.sleep(80)
  expect(value.stored.document.groups[0]).toMatchObject({ cardIDs: [], bounds: { x: 100, y: 100, width: 400, height: 400 } })
  expect(value.stored.document.cards[0].position).toEqual({ x: 1200, y: 1200 })
})

test("expanded admission frames persist on reopening and never shrink or trap an existing member", async () => {
  const value = await canvasReview({ document: { ...emptyBoard(), cards: [newBoardCard("entering", "image", { x: 1200, y: 100 })], groups: [
    { id: "expanding", title: "接纳编组", cardIDs: [], bounds: { x: 100, y: 100, width: 400, height: 400 } },
  ] } })
  try {
    await groupFrames()
    await dropCard(value, "entering", 350, 150)
    expect(value.stored.document.groups[0].bounds).toEqual({ x: 100, y: 100, width: 568, height: 400 })
    await dropCard(value, "entering", 450, 150)
    expect(value.stored.document.groups[0].bounds).toEqual({ x: 100, y: 100, width: 568, height: 400 })
    await dropCard(value, "entering", 150, 150)
    expect(value.stored.document.groups[0].bounds).toEqual({ x: 100, y: 100, width: 568, height: 400 })
    const saved = BoardDocument.parse(value.stored.document)
    value.dispose()
    using reopened = await canvasReview({ document: saved })
    await groupFrames()
    expect(reopened.graph!.getCellById("group:expanding")!.getBBox().toJSON()).toEqual(saved.groups[0].bounds!)
    await dropCard(reopened, "entering", 900, 150)
    expect(reopened.stored.document.groups[0]).toMatchObject({ cardIDs: [], bounds: { x: 100, y: 100, width: 568, height: 400 } })
  } finally { value.dispose() }
})

test("admitting several cards expands to their union without capturing a neighboring card", async () => {
  using value = await canvasReview({ document: { ...emptyBoard(), cards: [
    newBoardCard("entering-a", "image", { x: 1200, y: 100 }),
    newBoardCard("entering-b", "image", { x: 1400, y: 300 }),
    newBoardCard("neighbor", "image", { x: 600, y: 600 }),
  ], groups: [{ id: "expanding", title: "接纳编组", cardIDs: [], bounds: { x: 100, y: 100, width: 600, height: 600 } }] } })
  await groupFrames()
  value.select("entering-a")
  value.select("entering-b", true)
  value.node("entering-a").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 1200, clientY: 100 }))
  document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 1, clientX: 300, clientY: 300 }))
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }))
  await value.save()
  expect(value.stored.document.groups[0]).toMatchObject({ cardIDs: ["entering-a", "entering-b"], bounds: { x: 100, y: 100, width: 718, height: 718 } })
})

test.each([
  ["水平排列", "large", { x: -300, y: -200, width: 2000, height: 1500 }],
  ["垂直排列", "large", { x: -300, y: -200, width: 2000, height: 1500 }],
  ["水平排列", "small", { x: 300, y: 200, width: 64, height: 64 }],
  ["垂直排列", "small", { x: 300, y: 200, width: 64, height: 64 }],
] as const)("group %s refits a %s manual frame to all arranged cards and undoes as one edit", async (direction, _size, initial) => {
  const a = newBoardCard("arrange-a", "image", { x: 100, y: 400 })
  a.draft.settings.aspectRatio = "16:9"
  const b = newBoardCard("arrange-b", "image", { x: 450, y: 100 })
  b.draft.settings.aspectRatio = "9:16"
  const value = await canvasReview({ document: { ...emptyBoard(), cards: [a, b], groups: [
    { id: "arranged", title: "整理编组", cardIDs: [a.id, b.id], bounds: initial },
    { id: "untouched", title: "其他编组", cardIDs: [], bounds: { x: 3000, y: 3000, width: 800, height: 600 } },
  ] } })
  try {
    await groupFrames()
    value.select("group:arranged")
    value.graph!.zoomTo(1.5)
    value.graph!.translate(130, -70)
    const viewport = { zoom: value.graph!.zoom(), translation: value.graph!.translate() }
    button(value.container, "整理").click()
    button(value.container, direction).click()
    await value.save()
    expect(value.graph!.zoom()).toBe(viewport.zoom)
    expect(value.graph!.translate()).toEqual(viewport.translation)
    const boxes = [a, b].map((card) => value.graph!.getCellById(card.id)!.getBBox())
    const frame = value.graph!.getCellById("group:arranged")!.getBBox()
    expect(frame.x).toBe(initial.x)
    expect(frame.y).toBe(initial.y)
    expect(Math.min(...boxes.map((box) => box.x)) - frame.x).toBe(18)
    expect(Math.min(...boxes.map((box) => box.y)) - frame.y).toBe(18)
    expect(frame.right - Math.max(...boxes.map((box) => box.right))).toBe(18)
    expect(frame.bottom - Math.max(...boxes.map((box) => box.bottom))).toBe(18)
    if (direction === "水平排列") {
      expect(boxes[1].x - boxes[0].right).toBe(40)
      expect(boxes[0].y).toBe(boxes[1].y)
      expect(frame.width).toBe(boxes[0].width + boxes[1].width + 40 + 36)
      expect(frame.height).toBe(Math.max(boxes[0].height, boxes[1].height) + 36)
    }
    if (direction === "垂直排列") {
      expect(boxes[0].y - boxes[1].bottom).toBe(36)
      expect(boxes[0].x).toBe(boxes[1].x)
      expect(frame.height).toBe(boxes[0].height + boxes[1].height + 36 + 36)
      expect(frame.width).toBe(Math.max(boxes[0].width, boxes[1].width) + 36)
    }
    expect(value.stored.document.groups[0].bounds).toEqual(frame.toJSON())
    expect(value.stored.document.groups[0].cardIDs).toEqual([a.id, b.id])
    expect(value.stored.document.groups[1].bounds).toEqual({ x: 3000, y: 3000, width: 800, height: 600 })
    const saved = BoardDocument.parse(value.stored.document)
    value.key("z", true)
    await Bun.sleep(80)
    expect(value.stored.document.groups[0].bounds).toEqual(initial)
    expect(value.stored.document.cards.map((card) => card.position)).toEqual([a.position, b.position])
    value.dispose()
    using reopened = await canvasReview({ document: saved })
    await groupFrames()
    expect(reopened.graph!.getCellById("group:arranged")!.getBBox().toJSON()).toEqual(saved.groups[0].bounds!)
  } finally { value.dispose() }
})
