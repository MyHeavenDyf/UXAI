// Regression coverage for compact execution details and degraded task output.
import { expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createSignal } from "solid-js"
import { render } from "solid-js/web"
import { createStore } from "solid-js/store"
import type { Message } from "@opencode-ai/sdk/v2"
import type { DeltaLogEntry, OutputCard } from "./insight-turn"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "insight-turn-subtask-lifecycle-test",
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

const { mock } = await import("bun:test")
mock.module("@/hooks/use-workspace-kind", () => ({
  useWorkspaceKind: () => () => "normal",
}))
mock.module("@/utils/tracker", () => ({
  tracker: { interaction: () => {} },
}))

const desktopWrites: string[] = []
mock.module("../lib/electron-api", () => ({
  getDesktopApi: () => ({
    readFileBuffer: async () => null,
    writeFileBuffer: async (path: string) => {
      desktopWrites.push(path)
    },
  }),
  getArtifactFilename: (filePath: string) => filePath.split(/[/\\]/).pop() || "",
}))

const { InsightTurn } = await import("./insight-turn")
const { DataProvider, DialogProvider, FileComponentProvider } = await import("@opencode-ai/ui/context")
const { LanguageProvider } = await import("@/context/language")
const { PlatformProvider } = await import("@/context/platform")
const { MarkedProvider } = await import("@opencode-ai/ui/context/marked")

const parentSessionID = "ses_parent"
const childSessionID = "ses_child"
const parentUserID = "msg_parent_user"
const parentAssistantID = "msg_parent_assistant"
const childUserID = "msg_child_user"
const childAssistantID = "msg_child_assistant"
const childTextPartID = "prt_child_text"
const secondChildSessionID = "ses_child_second"
const secondChildUserID = "msg_second_child_user"
const secondChildAssistantID = "msg_second_child_assistant"
const otherSessionID = "ses_other"
const otherUserID = "msg_other_user"
const otherAssistantID = "msg_other_assistant"
const reuseUserID = "msg_reuse_user_second"
const reuseAssistantID = "msg_reuse_assistant_second"

type TestData = {
  session: unknown[]
  session_status: Record<string, { type: string }>
  session_diff: Record<string, unknown>
  message: Record<string, Message[]>
  part: Record<string, Array<Record<string, unknown>>>
}

const parentUser = {
  id: parentUserID,
  sessionID: parentSessionID,
  role: "user",
  time: { created: 1 },
  agent: "octo_make",
  model: { providerID: "test", modelID: "test-model" },
} as unknown as Message

const parentAssistant = {
  id: parentAssistantID,
  sessionID: parentSessionID,
  role: "assistant",
  parentID: parentUserID,
  time: { created: 2 },
  modelID: "test-model",
  providerID: "test",
  mode: "primary",
  agent: "octo_make",
  path: { cwd: "/tmp", root: "/tmp" },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  finish: "unknown",
} as unknown as Message

const childUser = {
  id: childUserID,
  sessionID: childSessionID,
  role: "user",
  time: { created: 3 },
  agent: "octo_code",
  model: { providerID: "test", modelID: "test-model" },
} as unknown as Message

const childAssistant = {
  id: childAssistantID,
  sessionID: childSessionID,
  role: "assistant",
  parentID: childUserID,
  time: { created: 4 },
  modelID: "test-model",
  providerID: "test",
  mode: "primary",
  agent: "octo_code",
  path: { cwd: "/tmp", root: "/tmp" },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  finish: "tool-calls",
} as unknown as Message

function taskToolPart(input: {
  id: string
  callID: string
  description: string
  sessionID: string
  childMessageID: string
  status: "running" | "completed"
  taskStatus: string
  output?: string
  time: { start: number; end?: number }
}) {
  return {
    id: input.id,
    messageID: parentAssistantID,
    sessionID: parentSessionID,
    type: "tool",
    tool: "task",
    callID: input.callID,
    state: {
      status: input.status,
      input: { description: input.description, prompt: "写完整报告", subagent_type: "octo_code" },
      metadata: {
        sessionId: input.sessionID,
        childMessageID: input.childMessageID,
        taskStatus: input.taskStatus,
      },
      ...(input.output ? { output: input.output } : {}),
      time: input.time,
    },
  }
}

function makeData(text: string, withReasoning = false): TestData {
  return {
    session: [],
    session_status: {
      [parentSessionID]: { type: "idle" },
      [childSessionID]: { type: "busy" },
    },
    session_diff: {},
    message: {
      [parentSessionID]: [parentUser, parentAssistant],
      [childSessionID]: [childUser, childAssistant],
    },
    part: {
      [parentUserID]: [
        { id: "prt_parent_user", messageID: parentUserID, sessionID: parentSessionID, type: "text", text: "写报告" },
      ],
      [parentAssistantID]: [
        taskToolPart({
          id: "prt_task",
          callID: "call_task_stream",
          description: "流式报告",
          sessionID: childSessionID,
          childMessageID: childUserID,
          status: "running",
          taskStatus: "pending",
          time: { start: 2 },
        }),
      ],
      [childUserID]: [
        {
          id: "prt_child_user",
          messageID: childUserID,
          sessionID: childSessionID,
          type: "text",
          text: "写完整报告",
          metadata: { task_call_id: "call_task_stream" },
        },
      ],
      [childAssistantID]: [
        { id: childTextPartID, messageID: childAssistantID, sessionID: childSessionID, type: "text", text },
        ...(withReasoning
          ? [
              {
                id: "prt_child_reasoning",
                messageID: childAssistantID,
                sessionID: childSessionID,
                type: "reasoning",
                text: "正在分析报告结构",
              },
            ]
          : []),
      ],
    },
  }
}

function makeTwoChildData(secondText: string): TestData {
  const secondUser = {
    id: secondChildUserID,
    sessionID: secondChildSessionID,
    role: "user",
    time: { created: 5 },
    agent: "octo_code",
    model: { providerID: "test", modelID: "test-model" },
  } as unknown as Message
  const secondAssistant = {
    id: secondChildAssistantID,
    sessionID: secondChildSessionID,
    role: "assistant",
    parentID: secondChildUserID,
    time: { created: 6 },
    modelID: "test-model",
    providerID: "test",
    mode: "primary",
    agent: "octo_code",
    path: { cwd: "/tmp", root: "/tmp" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    finish: "tool-calls",
  } as unknown as Message
  return {
    session: [],
    session_status: {
      [parentSessionID]: { type: "idle" },
      [childSessionID]: { type: "idle" },
      [secondChildSessionID]: { type: "busy" },
    },
    session_diff: {},
    message: {
      [parentSessionID]: [parentUser, parentAssistant],
      [childSessionID]: [childUser, childAssistant],
      [secondChildSessionID]: [secondUser, secondAssistant],
    },
    part: {
      [parentUserID]: [
        { id: "prt_parent_user", messageID: parentUserID, sessionID: parentSessionID, type: "text", text: "写两个报告" },
      ],
      [parentAssistantID]: [
        taskToolPart({
          id: "prt_task_first",
          callID: "call_task_first",
          description: "第一个任务",
          sessionID: childSessionID,
          childMessageID: childUserID,
          status: "completed",
          taskStatus: "complete",
          output: "<task_result>第一个子任务完成</task_result>",
          time: { start: 1, end: 2 },
        }),
        taskToolPart({
          id: "prt_task_second",
          callID: "call_task_second",
          description: "第二个任务",
          sessionID: secondChildSessionID,
          childMessageID: secondChildUserID,
          status: "running",
          taskStatus: "pending",
          time: { start: 3 },
        }),
      ],
      [childUserID]: [
        {
          id: "prt_child_user",
          messageID: childUserID,
          sessionID: childSessionID,
          type: "text",
          text: "第一个任务提示词",
          metadata: { task_call_id: "call_task_first" },
        },
      ],
      [childAssistantID]: [
        { id: childTextPartID, messageID: childAssistantID, sessionID: childSessionID, type: "text", text: "第一个子任务报告" },
      ],
      [secondChildUserID]: [
        {
          id: "prt_second_child_user",
          messageID: secondChildUserID,
          sessionID: secondChildSessionID,
          type: "text",
          text: "第二个任务提示词",
          metadata: { task_call_id: "call_task_second" },
        },
      ],
      [secondChildAssistantID]: [
        {
          id: "prt_second_child_text",
          messageID: secondChildAssistantID,
          sessionID: secondChildSessionID,
          type: "text",
          text: secondText,
        },
      ],
    },
  }
}

function makeSwitchData(childText: string): TestData {
  const base = makeData(childText)
  const otherUser = {
    id: otherUserID,
    sessionID: otherSessionID,
    role: "user",
    time: { created: 10 },
    agent: "octo_make",
    model: { providerID: "test", modelID: "test-model" },
  } as unknown as Message
  const otherAssistant = {
    id: otherAssistantID,
    sessionID: otherSessionID,
    role: "assistant",
    parentID: otherUserID,
    time: { created: 11, completed: 12 },
    modelID: "test-model",
    providerID: "test",
    mode: "primary",
    agent: "octo_make",
    path: { cwd: "/tmp", root: "/tmp" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    finish: "stop",
  } as unknown as Message
  return {
    ...base,
    session_status: {
      ...base.session_status,
      [otherSessionID]: { type: "idle" },
    },
    message: {
      ...base.message,
      [otherSessionID]: [otherUser, otherAssistant],
    },
    part: {
      ...base.part,
      [otherUserID]: [
        { id: "prt_other_user", messageID: otherUserID, sessionID: otherSessionID, type: "text", text: "另一个对话" },
      ],
      [otherAssistantID]: [
        {
          id: "prt_other_assistant",
          messageID: otherAssistantID,
          sessionID: otherSessionID,
          type: "text",
          text: "另一个对话的回复",
        },
      ],
    },
  }
}

function makeReuseData(secondText: string): TestData {
  const reuseUser = {
    id: reuseUserID,
    sessionID: childSessionID,
    role: "user",
    time: { created: 7 },
    agent: "octo_code",
    model: { providerID: "test", modelID: "test-model" },
  } as unknown as Message
  const reuseAssistant = {
    id: reuseAssistantID,
    sessionID: childSessionID,
    role: "assistant",
    parentID: reuseUserID,
    time: { created: 8 },
    modelID: "test-model",
    providerID: "test",
    mode: "primary",
    agent: "octo_code",
    path: { cwd: "/tmp", root: "/tmp" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    finish: "tool-calls",
  } as unknown as Message
  return {
    session: [],
    session_status: {
      [parentSessionID]: { type: "idle" },
      [childSessionID]: { type: "busy" },
    },
    session_diff: {},
    message: {
      [parentSessionID]: [parentUser, parentAssistant],
      [childSessionID]: [childUser, childAssistant, reuseUser, reuseAssistant],
    },
    part: {
      [parentUserID]: [
        { id: "prt_parent_user", messageID: parentUserID, sessionID: parentSessionID, type: "text", text: "复用任务" },
      ],
      [parentAssistantID]: [
        taskToolPart({
          id: "prt_reuse_task_1",
          callID: "call_reuse_first",
          description: "复用的任务 1",
          sessionID: childSessionID,
          childMessageID: childUserID,
          status: "completed",
          taskStatus: "complete",
          output: "<task_result>复用任务第一轮完成</task_result>",
          time: { start: 1, end: 2 },
        }),
        taskToolPart({
          id: "prt_reuse_task_2",
          callID: "call_reuse_second",
          description: "复用的任务 2",
          sessionID: childSessionID,
          childMessageID: reuseUserID,
          status: "running",
          taskStatus: "pending",
          time: { start: 3 },
        }),
      ],
      [childUserID]: [
        {
          id: "prt_child_user",
          messageID: childUserID,
          sessionID: childSessionID,
          type: "text",
          text: "第一轮提示词",
          metadata: { task_call_id: "call_reuse_first" },
        },
      ],
      [childAssistantID]: [
        { id: childTextPartID, messageID: childAssistantID, sessionID: childSessionID, type: "text", text: "第一轮报告" },
      ],
      [reuseUserID]: [
        {
          id: "prt_reuse_child_user",
          messageID: reuseUserID,
          sessionID: childSessionID,
          type: "text",
          text: "第二轮提示词",
          metadata: { task_call_id: "call_reuse_second" },
        },
      ],
      [reuseAssistantID]: [
        {
          id: "prt_reuse_child_text",
          messageID: reuseAssistantID,
          sessionID: childSessionID,
          type: "text",
          text: secondText,
        },
      ],
    },
  }
}

function collectMatches(node: Node, selector: string, target: Set<Element>) {
  if (node instanceof DocumentFragment) {
    for (const child of node.childNodes) collectMatches(child, selector, target)
    return
  }
  if (!(node instanceof Element)) return
  if (node.matches(selector)) target.add(node)
  for (const el of node.querySelectorAll(selector)) target.add(el)
}

function mount(
  initialText: string,
  options: {
    reasoning?: boolean
    data?: TestData
    childSessionIDs?: string[]
    onChildSession?: (sessionID: string) => void
    collapsibleDetails?: boolean
    onOpenResult?: (card: OutputCard) => void
    projectDir?: string
    onArtifactSaved?: (filePath: string) => void
    onHtmlArtifactSaved?: (card: OutputCard, filePath: string, sessionID: string) => void
    active?: boolean
    status?: { type: string }
    sessionStatusReady?: boolean
    deltaLog?: DeltaLogEntry[]
  } = {},
) {
  const [store, setStore] = createStore<TestData>(options.data ?? makeData(initialText, options.reasoning))
  const [view, setView] = createSignal({
    sessionID: parentSessionID,
    messageID: parentUserID,
    mainSessionID: parentSessionID,
    childSessionIDs: options.childSessionIDs ?? [childSessionID],
  })
  const parseCount = { value: 0 }
  const container = document.createElement("div")
  document.body.append(container)
  const mutations = {
    cardsAdded: new Set<Element>(),
    cardsRemoved: new Set<Element>(),
    childTurnsAdded: new Set<Element>(),
    childTurnsRemoved: new Set<Element>(),
    markdownAdded: new Set<Element>(),
    markdownRemoved: new Set<Element>(),
  }
  const childTurnSelector = `[data-turn-id="${childUserID}"]`
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        collectMatches(node, "[data-subtask-key]", mutations.cardsAdded)
        collectMatches(node, childTurnSelector, mutations.childTurnsAdded)
        collectMatches(node, '[data-component="markdown"]', mutations.markdownAdded)
      }
      for (const node of record.removedNodes) {
        collectMatches(node, "[data-subtask-key]", mutations.cardsRemoved)
        collectMatches(node, childTurnSelector, mutations.childTurnsRemoved)
        collectMatches(node, '[data-component="markdown"]', mutations.markdownRemoved)
      }
    }
  })
  observer.observe(container, { childList: true, subtree: true })
  const nativeParser = async (markdown: string) => {
    parseCount.value++
    const safe = markdown.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>")
    return `<p>${safe}</p>`
  }
  const dispose = render(
    () =>
      createComponent(PlatformProvider, {
        value: { platform: "web", openLink: () => {}, restart: async () => {}, back: () => {}, forward: () => {}, notify: async () => {} },
        get children() {
          return createComponent(LanguageProvider, {
            locale: "zh",
            get children() {
              return createComponent(DialogProvider, {
            get children() {
              return createComponent(FileComponentProvider, {
            component: () => null,
            get children() {
              return createComponent(MarkedProvider, {
                nativeParser,
                get children() {
                  return createComponent(DataProvider, {
                    data: store as never,
                    directory: "/tmp",
                    get children() {
                      return createComponent(InsightTurn, {
                        get sessionID() { return view().sessionID },
                        get messageID() { return view().messageID },
                        status: (options.status ?? { type: "idle" }) as never,
                        active: options.active ?? false,
                        sessionStatusReady: options.sessionStatusReady,
                        get mainSessionID() { return view().mainSessionID },
                        get childSessionIDs() { return view().childSessionIDs },
                        collapsibleDetails: options.collapsibleDetails,
                        onOpenResult: options.onOpenResult ?? (() => {}),
                        onChildSession: options.onChildSession,
                        projectDir: options.projectDir,
                        onArtifactSaved: options.onArtifactSaved,
                        onHtmlArtifactSaved: options.onHtmlArtifactSaved,
                        deltaLog: options.deltaLog,
                      })
                    },
                  })
                },
              })
            },
          })
        },
      })
        },
      })
        },
      }),
    container,
  )
  return { container, dispose, setStore, setView, parseCount, store, observer, mutations }
}

test("streaming child content keeps task card, child turn and markdown mounted", async () => {
  const childSessionCalls: string[] = []
  const mounted = mount("第1段", { onChildSession: (id) => childSessionCalls.push(id) })
  try {
    await Bun.sleep(10)
    const taskCards = new Set<Element>()
    const childTurns = new Set<Element>()
    const markdownRoots = new Set<Element>()
    const taskCard = mounted.container.querySelector<HTMLElement>("[data-subtask-key]")
    expect(taskCard).not.toBeNull()
    taskCards.add(taskCard!)
    const initialChildTurn = mounted.container.querySelector(`[data-turn-id="${childUserID}"]`)
    expect(initialChildTurn).not.toBeNull()
    childTurns.add(initialChildTurn!)
    const initialMarkdown = initialChildTurn!.querySelector('[data-component="markdown"]')
    expect(initialMarkdown).not.toBeNull()
    markdownRoots.add(initialMarkdown!)

    let text = "第1段"
    const chunk = "子 Agent 流式正文增量输出，保持内容完整。".repeat(2)
    for (let i = 0; i < 1000; i++) {
      text += chunk
      mounted.setStore("part", childAssistantID, 0, "text", text)
      const currentCard = mounted.container.querySelector("[data-subtask-key]")
      const currentChildTurn = mounted.container.querySelector(`[data-turn-id="${childUserID}"]`)
      const currentMarkdown = currentChildTurn?.querySelector('[data-component="markdown"]')
      if (currentCard) taskCards.add(currentCard)
      if (currentChildTurn) childTurns.add(currentChildTurn)
      if (currentMarkdown) markdownRoots.add(currentMarkdown)
    }
    await Bun.sleep(20)

    expect(text.length).toBeGreaterThan(30000)
    expect(taskCards.size).toBe(1)
    expect(childTurns.size).toBe(1)
    expect(markdownRoots.size).toBe(1)
    expect(mounted.container.querySelector("[data-subtask-key]")).toBe(taskCard)
    expect(mounted.container.querySelector(`[data-turn-id="${childUserID}"]`)).toBe(initialChildTurn)
    expect(
      mounted.container.querySelector(`[data-turn-id="${childUserID}"] [data-component='markdown']`),
    ).toBe(initialMarkdown)
    expect(mounted.mutations.cardsAdded.size).toBe(1)
    expect(mounted.mutations.cardsRemoved.size).toBe(0)
    expect(mounted.mutations.childTurnsAdded.size).toBe(1)
    expect(mounted.mutations.childTurnsRemoved.size).toBe(0)
    expect(mounted.mutations.markdownAdded.size).toBe(1)
    expect(mounted.mutations.markdownRemoved.size).toBe(0)
    expect(mounted.parseCount.value).toBe(1001)
    expect(childSessionCalls).toEqual([childSessionID])
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
}, 120_000)

test("reasoning, code/table content, collapse and final render keep mounted nodes stable", async () => {
  const markdownReport =
    "# 报告标题\n\n| 名称 | 数值 |\n| --- | --- |\n| A | 1 |\n| B | 2 |\n\n```ts\nconst answer = 42\n```\n\n"
  let opened: OutputCard | undefined
  const mounted = mount(markdownReport, {
    reasoning: true,
    onOpenResult: (card) => {
      opened = card
    },
  })
  try {
    await Bun.sleep(10)
    const card = mounted.container.querySelector<HTMLElement>("[data-subtask-key]")
    const childTurn = mounted.container.querySelector(`[data-turn-id="${childUserID}"]`)
    const markdownRoot = childTurn!.querySelector('[data-component="markdown"]')
    expect(card).not.toBeNull()
    expect(markdownRoot).not.toBeNull()

    let text = markdownReport
    let reasoning = "正在分析报告结构"
    for (let i = 0; i < 200; i++) {
      text += `\n段落 ${i}：代码与表格内容继续输出。`
      reasoning += "…"
      mounted.setStore("part", childAssistantID, 0, "text", text)
      mounted.setStore("part", childAssistantID, 1, "text", reasoning)
    }
    expect(mounted.container.querySelector("[data-subtask-key]")).toBe(card)
    expect(mounted.container.querySelector(`[data-turn-id="${childUserID}"]`)).toBe(childTurn)
    expect(
      mounted.container.querySelector(`[data-turn-id="${childUserID}"] [data-component='markdown']`),
    ).toBe(markdownRoot)

    const header = card!.querySelector<HTMLButtonElement>("button")!
    expect(header.getAttribute("aria-expanded")).toBe("false")
    expect(childTurn!.textContent ?? "").not.toContain("正在分析报告结构")
    header.click()
    expect(header.getAttribute("aria-expanded")).toBe("true")
    expect(childTurn!.textContent ?? "").toContain("正在分析报告结构")
    mounted.setStore("part", childAssistantID, 0, "text", `${text}\n展开期间继续输出`)
    expect(mounted.container.querySelector("[data-subtask-key]")).toBe(card)
    expect(mounted.container.querySelector(`[data-turn-id="${childUserID}"]`)).toBe(childTurn)
    expect(
      mounted.container.querySelector(`[data-turn-id="${childUserID}"] [data-component='markdown']`),
    ).toBe(markdownRoot)

    header.click()
    expect(header.getAttribute("aria-expanded")).toBe("false")
    expect(childTurn!.textContent ?? "").not.toContain("正在分析报告结构")
    expect(
      mounted.container.querySelector(`[data-turn-id="${childUserID}"] [data-component='markdown']`),
    ).toBe(markdownRoot)
    mounted.setStore(
      "part",
      childAssistantID,
      0,
      "text",
      `${text}\n展开后继续输出\n<artifact title="report.html" type="html"><div>artifact</div></artifact>`,
    )

    // 结束时 streaming=false 会触发一次完整渲染，但不得重建 Markdown 根节点。
    const parsesBeforeFinal = mounted.parseCount.value
    mounted.setStore("session_status", childSessionID, "type", "idle")
    await Bun.sleep(10)
    expect(mounted.parseCount.value).toBe(parsesBeforeFinal + 1)
    expect(mounted.container.querySelector("[data-subtask-key]")).toBe(card)
    expect(
      mounted.container.querySelector(`[data-turn-id="${childUserID}"] [data-component='markdown']`),
    ).toBe(markdownRoot)
    expect(mounted.container.textContent ?? "").toContain("report.html")
    const artifactButton = Array.from(mounted.container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("report.html"),
    )
    expect(artifactButton).toBeDefined()
    artifactButton!.click()
    expect(opened?.title).toBe("report.html")
    expect(opened?.type).toBe("html")
    expect(mounted.mutations.cardsRemoved.size).toBe(0)
    expect(mounted.mutations.childTurnsRemoved.size).toBe(0)
    expect(mounted.mutations.markdownRemoved.size).toBe(0)
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("sequential child tasks keep distinct cards and mounted nodes", async () => {
  const mounted = mount("", {
    data: makeTwoChildData("第二个任务开始"),
    childSessionIDs: [childSessionID, secondChildSessionID],
  })
  try {
    await Bun.sleep(10)
    const cards = Array.from(mounted.container.querySelectorAll<HTMLElement>("[data-subtask-key]"))
    expect(cards.length).toBe(2)
    const firstCard = mounted.container.querySelector('[data-subtask-key="call_task_first"]')
    const secondCard = mounted.container.querySelector('[data-subtask-key="call_task_second"]')
    const firstTurn = mounted.container.querySelector(`[data-turn-id="${childUserID}"]`)
    const secondTurn = mounted.container.querySelector(`[data-turn-id="${secondChildUserID}"]`)
    const firstMarkdown = firstTurn!.querySelector('[data-component="markdown"]')
    const secondMarkdown = secondTurn!.querySelector('[data-component="markdown"]')
    expect(firstCard).not.toBeNull()
    expect(secondCard).not.toBeNull()
    expect(firstMarkdown).not.toBeNull()
    expect(secondMarkdown).not.toBeNull()
    const turnNodes = new Set<Element>([firstTurn!, secondTurn!])
    const markdownNodes = new Set<Element>([firstMarkdown!, secondMarkdown!])

    let text = "第二个任务开始"
    for (let i = 0; i < 300; i++) {
      text += `第二个子 Agent 的大段正文 ${i}。`
      mounted.setStore("part", secondChildAssistantID, 0, "text", text)
      for (const turn of mounted.container.querySelectorAll(
        `[data-turn-id="${childUserID}"], [data-turn-id="${secondChildUserID}"]`,
      )) {
        turnNodes.add(turn)
        const markdown = turn.querySelector('[data-component="markdown"]')
        if (markdown) markdownNodes.add(markdown)
      }
    }
    await Bun.sleep(20)

    expect(turnNodes.size).toBe(2)
    expect(markdownNodes.size).toBe(2)
    expect(mounted.container.querySelectorAll("[data-subtask-key]").length).toBe(2)
    expect(mounted.container.querySelector('[data-subtask-key="call_task_first"]')).toBe(firstCard)
    expect(mounted.container.querySelector('[data-subtask-key="call_task_second"]')).toBe(secondCard)
    expect(mounted.container.querySelector(`[data-turn-id="${childUserID}"]`)).toBe(firstTurn)
    expect(mounted.container.querySelector(`[data-turn-id="${secondChildUserID}"]`)).toBe(secondTurn)
    expect(mounted.container.querySelector(`[data-turn-id="${secondChildUserID}"] [data-component='markdown']`)).toBe(
      secondMarkdown,
    )
    const body = mounted.container.textContent ?? ""
    expect(body).toContain("第一个子任务报告")
    expect(body).toContain("第二个子 Agent 的大段正文 299")
    expect(mounted.mutations.cardsAdded.size).toBe(2)
    expect(mounted.mutations.cardsRemoved.size).toBe(0)
    expect(mounted.mutations.childTurnsRemoved.size).toBe(0)
    expect(mounted.mutations.markdownAdded.size).toBe(2)
    expect(mounted.mutations.markdownRemoved.size).toBe(0)
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("child keeps streaming across session switch and restores on return", async () => {
  const mounted = mount("", {
    data: makeSwitchData("切换前正文"),
    childSessionIDs: [childSessionID],
  })
  try {
    await Bun.sleep(10)
    const originalCard = mounted.container.querySelector('[data-subtask-key="call_task_stream"]')
    expect(originalCard).not.toBeNull()
    expect(mounted.container.querySelector(`[data-turn-id="${childUserID}"]`)).not.toBeNull()

    mounted.setView({
      sessionID: otherSessionID,
      messageID: otherUserID,
      mainSessionID: otherSessionID,
      childSessionIDs: [],
    })
    await Bun.sleep(10)
    expect(mounted.container.querySelector("[data-subtask-key]")).toBeNull()
    expect(mounted.container.textContent ?? "").toContain("另一个对话的回复")

    let text = "切换前正文"
    for (let i = 0; i < 200; i++) {
      text += `切换期间继续输出 ${i}。`
      mounted.setStore("part", childAssistantID, 0, "text", text)
    }
    await Bun.sleep(10)

    mounted.setView({
      sessionID: parentSessionID,
      messageID: parentUserID,
      mainSessionID: parentSessionID,
      childSessionIDs: [childSessionID],
    })
    await Bun.sleep(20)
    expect(mounted.container.querySelectorAll('[data-subtask-key="call_task_stream"]').length).toBe(1)
    expect(mounted.container.querySelectorAll(`[data-turn-id="${childUserID}"]`).length).toBe(1)
    const body = mounted.container.textContent ?? ""
    expect(body).toContain("切换期间继续输出 199")
    expect(mounted.container.querySelector(`[data-turn-id="${childUserID}"] [data-component='markdown']`)).not.toBeNull()
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("same task_id reused in another call keeps both cards and streaming stable", async () => {
  const mounted = mount("", { data: makeReuseData("第二轮任务开始") })
  try {
    await Bun.sleep(10)
    expect(mounted.container.querySelectorAll('[data-subtask-key="call_reuse_first"]').length).toBe(1)
    expect(mounted.container.querySelectorAll('[data-subtask-key="call_reuse_second"]').length).toBe(1)
    const firstCard = mounted.container.querySelector('[data-subtask-key="call_reuse_first"]')
    const secondCard = mounted.container.querySelector('[data-subtask-key="call_reuse_second"]')
    const firstTurn = mounted.container.querySelector(`[data-turn-id="${childUserID}"]`)
    const secondTurn = mounted.container.querySelector(`[data-turn-id="${reuseUserID}"]`)
    expect(firstTurn).not.toBeNull()
    expect(secondTurn).not.toBeNull()
    const turnNodes = new Set<Element>([firstTurn!, secondTurn!])

    let text = "第二轮任务开始"
    for (let i = 0; i < 300; i++) {
      text += `复用子会话继续输出 ${i}。`
      mounted.setStore("part", reuseAssistantID, 0, "text", text)
      for (const turn of mounted.container.querySelectorAll(
        `[data-turn-id="${childUserID}"], [data-turn-id="${reuseUserID}"]`,
      )) {
        turnNodes.add(turn)
      }
    }
    await Bun.sleep(20)
    expect(turnNodes.size).toBe(2)
    expect(mounted.container.querySelectorAll('[data-subtask-key="call_reuse_first"]').length).toBe(1)
    expect(mounted.container.querySelectorAll('[data-subtask-key="call_reuse_second"]').length).toBe(1)
    expect(mounted.container.querySelector('[data-subtask-key="call_reuse_first"]')).toBe(firstCard)
    expect(mounted.container.querySelector('[data-subtask-key="call_reuse_second"]')).toBe(secondCard)
    expect(mounted.container.querySelector(`[data-turn-id="${childUserID}"]`)).toBe(firstTurn)
    expect(mounted.container.querySelector(`[data-turn-id="${reuseUserID}"]`)).toBe(secondTurn)
    const body = mounted.container.textContent ?? ""
    expect(body).toContain("第一轮报告")
    expect(body).toContain("复用子会话继续输出 299")
    expect(mounted.mutations.cardsRemoved.size).toBe(0)
    expect(mounted.mutations.childTurnsRemoved.size).toBe(0)
    expect(mounted.mutations.markdownRemoved.size).toBe(0)
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("collapsible parent details default closed and keep child results visible", async () => {
  const data = makeData("子任务结果正文")
  data.part[parentAssistantID] = [
    ...data.part[parentAssistantID],
    {
      id: "prt_parent_reasoning",
      messageID: parentAssistantID,
      sessionID: parentSessionID,
      type: "reasoning",
      text: "父轮次思考内容",
    },
  ]
  const mounted = mount("", { data, collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    const detailsButton = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(detailsButton).not.toBeNull()
    expect(detailsButton!.textContent ?? "").toContain("流式报告")
    expect(detailsButton!.getAttribute("aria-expanded")).toBe("false")
    expect(mounted.container.querySelector("[data-subtask-key] button")).toBeNull()
    expect(mounted.container.textContent ?? "").not.toContain("思考过程")
    expect(mounted.container.textContent ?? "").toContain("子任务结果正文")

    detailsButton!.click()
    expect(detailsButton!.getAttribute("aria-expanded")).toBe("true")
    expect(mounted.container.textContent ?? "").toContain("思考过程")

    detailsButton!.click()
    expect(detailsButton!.getAttribute("aria-expanded")).toBe("false")
    expect(mounted.container.textContent ?? "").not.toContain("思考过程")
    expect(mounted.container.textContent ?? "").toContain("子任务结果正文")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("degraded task output keeps artifact type instead of forcing html", async () => {
  const data = makeData("")
  data.message[childSessionID] = []
  const taskPart = data.part[parentAssistantID][0] as { state: Record<string, unknown> }
  taskPart.state.status = "completed"
  taskPart.state.output =
    '<task_result>\n<artifact title="图标" type="svg"><svg viewBox="0 0 1 1"></svg></artifact>\n</task_result>'
  taskPart.state.metadata = {
    ...(taskPart.state.metadata as Record<string, unknown>),
    taskStatus: "complete",
  }
  let opened: OutputCard | undefined
  const mounted = mount("", {
    data,
    onOpenResult: (card) => {
      opened = card
    },
  })
  try {
    await Bun.sleep(10)
    const cardButton = Array.from(mounted.container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("图标"),
    )
    expect(cardButton).toBeDefined()
    cardButton!.click()
    expect(opened?.type).toBe("svg")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

function findButtonByText(container: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.includes(text))
}

function markTaskDone(data: TestData) {
  const taskPart = data.part[parentAssistantID][0] as { state: Record<string, unknown> }
  taskPart.state.status = "completed"
  taskPart.state.output = "<task_result>完成</task_result>"
  taskPart.state.metadata = {
    ...(taskPart.state.metadata as Record<string, unknown>),
    taskStatus: "complete",
  }
}

function markDegradedTask(data: TestData, output: string) {
  data.message[childSessionID] = []
  const taskPart = data.part[parentAssistantID][0] as { state: Record<string, unknown> }
  taskPart.state.status = "completed"
  taskPart.state.output = output
  taskPart.state.metadata = {
    childMessageID: childUserID,
    taskStatus: "complete",
  }
}

test("missing subSessionID keeps artifact prose and hides svg/html source", async () => {
  const data = makeData("")
  const taskPart = data.part[parentAssistantID][0] as { state: Record<string, unknown> }
  taskPart.state.status = "completed"
  taskPart.state.output = [
    "<task_result>",
    "前说明",
    '<artifact title="矢量图" type="svg"><svg viewBox="0 0 1 1"><circle cx="0.5" cy="0.5" r="0.4"></circle></svg></artifact>',
    "中间说明",
    '<artifact title="页面" type="html"><div class="secret">页面内容</div></artifact>',
    "后说明",
    "</task_result>",
  ].join("\n")
  taskPart.state.metadata = { childMessageID: childUserID, taskStatus: "complete" }
  const opened: OutputCard[] = []
  const mounted = mount("", { data, onOpenResult: (card) => opened.push(card) })
  try {
    await Bun.sleep(10)
    const body = mounted.container.textContent ?? ""
    expect(body).toContain("前说明")
    expect(body).toContain("中间说明")
    expect(body).toContain("后说明")
    expect(body).not.toContain("<artifact")
    expect(body).not.toContain("<svg")
    expect(body).not.toContain('<div class="secret">')
    const svgButton = findButtonByText(mounted.container, "矢量图")
    const htmlButton = findButtonByText(mounted.container, "页面")
    expect(svgButton).toBeDefined()
    expect(htmlButton).toBeDefined()
    svgButton!.click()
    htmlButton!.click()
    expect(opened.map((card) => card.type)).toEqual(["svg", "html"])
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("degraded bare html artifact is not duplicated as prose", async () => {
  const data = makeData("")
  data.message[childSessionID] = []
  const taskPart = data.part[parentAssistantID][0] as { state: Record<string, unknown> }
  taskPart.state.status = "completed"
  taskPart.state.output = '<task_result><div class="bare">裸HTML内容</div></task_result>'
  taskPart.state.metadata = {
    ...(taskPart.state.metadata as Record<string, unknown>),
    taskStatus: "complete",
  }
  const opened: OutputCard[] = []
  const mounted = mount("", { data, onOpenResult: (card) => opened.push(card) })
  try {
    await Bun.sleep(10)
    const body = mounted.container.textContent ?? ""
    expect(body).toContain("HTML 片段")
    expect(body).not.toContain('<div class="bare">')
    const button = findButtonByText(mounted.container, "HTML 片段")
    expect(button).toBeDefined()
    button!.click()
    expect(opened[0]?.type).toBe("html")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("identifier-less degraded artifacts keep distinct stable ids", async () => {
  const data = makeData("")
  data.message[childSessionID] = []
  const taskPart = data.part[parentAssistantID][0] as { state: Record<string, unknown> }
  taskPart.state.status = "completed"
  taskPart.state.output =
    '<task_result>\n<artifact title="第一" type="html"><div>one</div></artifact>\n<artifact title="第二" type="html"><div>two</div></artifact>\n</task_result>'
  taskPart.state.metadata = {
    ...(taskPart.state.metadata as Record<string, unknown>),
    taskStatus: "complete",
  }
  const opened: OutputCard[] = []
  const mounted = mount("", { data, onOpenResult: (card) => opened.push(card) })
  try {
    await Bun.sleep(10)
    const firstButton = findButtonByText(mounted.container, "第一")
    const secondButton = findButtonByText(mounted.container, "第二")
    expect(firstButton).toBeDefined()
    expect(secondButton).toBeDefined()
    firstButton!.click()
    secondButton!.click()
    expect(opened).toHaveLength(2)
    const firstId = opened[0]!.id
    const secondId = opened[1]!.id
    expect(firstId).toBeTruthy()
    expect(secondId).toBeTruthy()
    expect(firstId).not.toBe(secondId)
    firstButton!.click()
    secondButton!.click()
    expect(opened[2]?.id).toBe(firstId)
    expect(opened[3]?.id).toBe(secondId)
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("ict_pattern text-only turn remains reachable through details", async () => {
  const data = makeData("")
  const baseAssistant = data.message[childSessionID][1] as Record<string, unknown>
  data.message[childSessionID] = [
    data.message[childSessionID][0],
    { ...baseAssistant, agent: "ict_pattern" } as unknown as Message,
  ]
  data.part[childAssistantID] = [
    {
      id: childTextPartID,
      messageID: childAssistantID,
      sessionID: childSessionID,
      type: "text",
      text: "只有普通文本的特殊 Agent 内容",
    },
  ]
  const mounted = mount("", { data })
  try {
    await Bun.sleep(10)
    const card = mounted.container.querySelector<HTMLElement>("[data-subtask-key]")
    const childTurn = mounted.container.querySelector(`[data-turn-id="${childUserID}"]`)
    expect(card).not.toBeNull()
    expect(childTurn).not.toBeNull()
    const header = card!.querySelector<HTMLButtonElement>("button")!
    expect(header.getAttribute("aria-expanded")).toBe("false")
    expect(childTurn!.textContent ?? "").not.toContain("只有普通文本的特殊 Agent 内容")
    header.click()
    expect(header.getAttribute("aria-expanded")).toBe("true")
    expect(childTurn!.textContent ?? "").toContain("只有普通文本的特殊 Agent 内容")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("unresolved tool errors surface on task title without marking recovered errors", async () => {
  const toolError = {
    id: "prt_child_tool_error",
    messageID: childAssistantID,
    sessionID: childSessionID,
    type: "tool",
    tool: "bash",
    callID: "call_bash_error",
    state: { status: "error", error: "failed", input: { command: "false" }, time: { start: 1 } },
  }
  const toolNonZeroExit = {
    id: "prt_child_tool_exit",
    messageID: childAssistantID,
    sessionID: childSessionID,
    type: "tool",
    tool: "bash",
    callID: "call_bash_exit",
    state: {
      status: "completed",
      input: { command: "false" },
      metadata: { exit: 1 },
      time: { start: 1, end: 2 },
    },
  }
  const cases = [
    {
      name: "unresolved",
      parts: [toolError],
      assistantError: undefined,
      expectBadge: true,
    },
    {
      name: "completed command with non-zero exit",
      parts: [toolNonZeroExit],
      assistantError: undefined,
      expectBadge: true,
    },
    {
      name: "recovered by final text",
      parts: [
        toolError,
        {
          id: "prt_child_text",
          messageID: childAssistantID,
          sessionID: childSessionID,
          type: "text",
          text: "已处理该错误并完成",
        },
      ],
      assistantError: undefined,
      expectBadge: false,
    },
    {
      name: "recovered by later successful tool",
      parts: [
        toolError,
        {
          id: "prt_child_tool_success",
          messageID: childAssistantID,
          sessionID: childSessionID,
          type: "tool",
          tool: "bash",
          callID: "call_bash_success",
          state: { status: "completed", input: { command: "true" }, time: { start: 2, end: 3 } },
        },
      ],
      assistantError: undefined,
      expectBadge: false,
    },
    {
      name: "assistant error already present",
      parts: [toolError],
      assistantError: { name: "UnknownError", data: { message: "子会话失败" } },
      expectBadge: false,
    },
  ]
  for (const testCase of cases) {
    const data = makeData("")
    markTaskDone(data)
    data.session_status[childSessionID] = { type: "idle" }
    data.part[childAssistantID] = testCase.parts
    const baseAssistant = data.message[childSessionID][1] as Record<string, unknown>
    const childAssistant = { ...baseAssistant }
    if (testCase.assistantError) childAssistant.error = testCase.assistantError
    else delete childAssistant.error
    data.message[childSessionID] = [
      data.message[childSessionID][0],
      childAssistant as unknown as Message,
    ]
    const mounted = mount("", { data })
    try {
      await Bun.sleep(10)
      const header = mounted.container.querySelector<HTMLButtonElement>("[data-subtask-key] button")
      expect(header).not.toBeNull()
      const text = header!.textContent ?? ""
      expect(text.includes("存在异常"), testCase.name).toBe(testCase.expectBadge)
      expect(text.includes("完成"), testCase.name).toBe(!testCase.expectBadge)
      expect(text.includes("工具失败"), testCase.name).toBe(false)
    } finally {
      mounted.observer.disconnect()
      mounted.dispose()
      mounted.container.remove()
    }
  }
})

test("turn status prefers a running tool and ignores other-session reasoning", async () => {
  for (const toolStatus of ["running", "completed"] as const) {
    const data = makeData("")
    data.part[parentAssistantID] = [
      {
        id: "prt_parent_text",
        messageID: parentAssistantID,
        sessionID: parentSessionID,
        type: "text",
        text: "历史文本",
      },
      {
        id: "prt_parent_tool",
        messageID: parentAssistantID,
        sessionID: parentSessionID,
        type: "tool",
        tool: "bash",
        callID: "call_parent_bash",
        state: { status: toolStatus, input: { command: "sleep 1" }, time: { start: 1 } },
      },
    ]
    const deltaLog: DeltaLogEntry[] = [
      {
        timestamp: 1,
        eventType: "message.part.updated",
        sessionID: "ses_other",
        messageID: "msg_other",
        partID: "part_other",
        field: "reasoning",
        delta: "其他会话推理",
      },
    ]
    const mounted = mount("", {
      data,
      collapsibleDetails: true,
      active: true,
      status: { type: "busy" },
      deltaLog,
    })
    try {
      await Bun.sleep(10)
      const entry = findButtonByText(mounted.container, "执行详情")
      expect(entry).toBeDefined()
      const text = entry!.textContent ?? ""
      if (toolStatus === "running") {
        expect(text).toContain("执行工具中")
        expect(text).not.toContain("深度思考中")
        expect(text).not.toContain("生成中")
      } else {
        expect(text).toContain("生成中")
        expect(text).not.toContain("执行工具中")
        expect(text).not.toContain("深度思考中")
      }
    } finally {
      mounted.observer.disconnect()
      mounted.dispose()
      mounted.container.remove()
    }
  }
})

test("repeated details toggles keep child turn mounted and do not re-trigger saves", async () => {
  desktopWrites.length = 0
  const data = makeData("")
  data.session_status[childSessionID] = { type: "idle" }
  data.part[childAssistantID] = [
    {
      id: childTextPartID,
      messageID: childAssistantID,
      sessionID: childSessionID,
      type: "text",
      text: '<artifact title="自动保存.html" type="html"><div>auto-save</div></artifact>',
    },
    {
      id: "prt_child_reasoning",
      messageID: childAssistantID,
      sessionID: childSessionID,
      type: "reasoning",
      text: "思考",
    },
  ]
  let artifactSaved = 0
  let htmlSaved = 0
  const mounted = mount("", {
    data,
    collapsibleDetails: true,
    projectDir: "/tmp/octo-auto-save-test",
    onArtifactSaved: () => {
      artifactSaved++
    },
    onHtmlArtifactSaved: () => {
      htmlSaved++
    },
  })
  try {
    await Bun.sleep(30)
    const card = mounted.container.querySelector<HTMLElement>("[data-subtask-key]")
    const childTurn = mounted.container.querySelector(`[data-turn-id="${childUserID}"]`)
    expect(card).not.toBeNull()
    expect(childTurn).not.toBeNull()
    expect(artifactSaved).toBe(1)
    expect(htmlSaved).toBe(1)
    expect(desktopWrites.length).toBe(1)
    const header = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')!
    expect(header).not.toBeNull()
    for (let i = 0; i < 10; i++) {
      header.click()
      await Bun.sleep(5)
    }
    expect(header.getAttribute("aria-expanded")).toBe("false")
    expect(mounted.container.querySelector(`[data-turn-id="${childUserID}"]`)).toBe(childTurn)
    expect(mounted.container.textContent ?? "").toContain("自动保存.html")
    expect(artifactSaved).toBe(1)
    expect(htmlSaved).toBe(1)
    expect(desktopWrites.length).toBe(1)
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("reused task_id keeps artifacts scoped to their own round", async () => {
  const data = makeReuseData(
    '第二轮报告 <artifact title="第二轮.html" type="html"><div>second</div></artifact>',
  )
  data.part[childAssistantID][0].text =
    '第一轮报告 <artifact title="第一轮.html" type="html"><div>first</div></artifact>'
  data.session_status[childSessionID] = { type: "idle" }
  const mounted = mount("", { data })
  try {
    await Bun.sleep(10)
    const firstCard = mounted.container.querySelector('[data-subtask-key="call_reuse_first"]')
    const secondCard = mounted.container.querySelector('[data-subtask-key="call_reuse_second"]')
    expect(firstCard).not.toBeNull()
    expect(secondCard).not.toBeNull()
    expect(firstCard!.textContent ?? "").toContain("第一轮.html")
    expect(firstCard!.textContent ?? "").not.toContain("第二轮.html")
    expect(secondCard!.textContent ?? "").toContain("第二轮.html")
    expect(secondCard!.textContent ?? "").not.toContain("第一轮.html")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("text-only child task does not show an invalid details arrow", async () => {
  const data = makeData("只有最终回答")
  const mounted = mount("", { data })
  try {
    await Bun.sleep(10)
    const header = mounted.container.querySelector<HTMLButtonElement>("[data-subtask-key] button")
    expect(header).not.toBeNull()
    expect(header!.getAttribute("aria-expanded")).toBeNull()
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("degraded task output keeps a complete markdown code block without a trailing newline", async () => {
  const data = makeData("")
  markDegradedTask(
    data,
    '<task_result>\n```html\n<div class="only-code">代码块正文</div>\n```</task_result>',
  )
  const mounted = mount("", { data })
  try {
    await Bun.sleep(10)
    const body = mounted.container.textContent ?? ""
    expect(body).toContain("代码块正文")
    expect(body).toContain("```html")
    expect(body).not.toContain("<artifact")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("degraded task output keeps prose before a complete markdown code block", async () => {
  const data = makeData("")
  markDegradedTask(
    data,
    "<task_result>说明文字\n```js\nconst answer = 42\n```</task_result>",
  )
  const mounted = mount("", { data })
  try {
    await Bun.sleep(10)
    const body = mounted.container.textContent ?? ""
    expect(body).toContain("说明文字")
    expect(body).toContain("const answer = 42")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("degraded task output keeps a markdown code block after an svg artifact", async () => {
  const data = makeData("")
  markDegradedTask(
    data,
    '<task_result><artifact title="图标" type="svg"><svg viewBox="0 0 1 1"><circle cx="0.5" cy="0.5" r="0.4"></circle></svg></artifact>\n```md\n# 使用说明\n```</task_result>',
  )
  const opened: OutputCard[] = []
  const mounted = mount("", { data, onOpenResult: (card) => opened.push(card) })
  try {
    await Bun.sleep(10)
    const body = mounted.container.textContent ?? ""
    expect(body).toContain("图标")
    expect(body).toContain("# 使用说明")
    expect(body).not.toContain("<svg")
    const svgButton = findButtonByText(mounted.container, "图标")
    expect(svgButton).toBeDefined()
    svgButton!.click()
    expect(opened[0]?.type).toBe("svg")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("unsupported artifact type keeps readable content through a fallback card", async () => {
  const data = makeData("")
  markDegradedTask(
    data,
    '<task_result>\n<artifact type="custom-widget">\n# 登录页面设计方案\n</artifact>\n</task_result>',
  )
  const opened: OutputCard[] = []
  const mounted = mount("", { data, onOpenResult: (card) => opened.push(card) })
  try {
    await Bun.sleep(10)
    const body = mounted.container.textContent ?? ""
    expect(body).toContain("登录页面设计方案")
    expect(body).not.toContain("<artifact")
    const fallbackButton = findButtonByText(mounted.container, "登录页面设计方案")
    expect(fallbackButton).toBeDefined()
    fallbackButton!.click()
    expect(opened[0]?.type).toBe("text")
    expect(opened[0]?.content).toContain("# 登录页面设计方案")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("markdown artifact type is shown as a markdown document card", async () => {
  const data = makeData("")
  markDegradedTask(
    data,
    '<task_result>\n<artifact type="markdown" title="设计说明">\n# 标题\n</artifact>\n</task_result>',
  )
  const opened: OutputCard[] = []
  const mounted = mount("", { data, onOpenResult: (card) => opened.push(card) })
  try {
    await Bun.sleep(10)
    const body = mounted.container.textContent ?? ""
    expect(body).toContain("设计说明")
    expect(body).toContain("标题")
    const button = findButtonByText(mounted.container, "设计说明")
    expect(button).toBeDefined()
    button!.click()
    expect(opened[0]?.type).toBe("markdown-document")
    expect(opened[0]?.content).toContain("# 标题")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("design-plan and plan- prefixed artifacts stay hidden from task output", async () => {
  const outputs = [
    '<task_result>\n<artifact type="text/design-plan" identifier="plan-login" title="PLAN_TITLE">设计规划正文</artifact>\n</task_result>',
    '<task_result>\n<artifact type="markdown" identifier="plan-login" title="PLAN_TITLE">设计规划正文</artifact>\n</task_result>',
  ]
  for (const output of outputs) {
    const data = makeData("")
    markDegradedTask(data, output)
    const mounted = mount("", { data })
    try {
      await Bun.sleep(10)
      const body = mounted.container.textContent ?? ""
      expect(body).not.toContain("设计规划正文")
      expect(body).not.toContain("PLAN_TITLE")
    } finally {
      mounted.observer.disconnect()
      mounted.dispose()
      mounted.container.remove()
    }
  }
})

test("completed tool with a non-zero exit code is not shown as successful", async () => {
  for (const exit of [1, 0]) {
    const data = makeData("")
    data.part[parentAssistantID] = [
      {
        id: "prt_parent_bash",
        messageID: parentAssistantID,
        sessionID: parentSessionID,
        type: "tool",
        tool: "bash",
        callID: "call_parent_bash_exit",
        state: {
          status: "completed",
          input: { command: "false" },
          metadata: { exit },
          time: { start: 1, end: 2 },
        },
      },
    ]
    const mounted = mount("", { data, collapsibleDetails: true })
    try {
      await Bun.sleep(10)
      const detailsButton = findButtonByText(mounted.container, "执行详情")
      expect(detailsButton).toBeDefined()
      detailsButton!.click()
      await Bun.sleep(10)
      const body = mounted.container.textContent ?? ""
      expect(body).toContain("执行命令")
      if (exit === 0) {
        expect(body).toContain("完成")
        expect(body).not.toContain("错误")
        expect(mounted.container.querySelector('[title*="退出码"]')).toBeNull()
      } else {
        expect(body).toContain("错误")
        expect(body).not.toContain("完成")
        expect(mounted.container.querySelector('[title*="退出码"]')?.getAttribute("title")).toContain("退出码 1")
      }
    } finally {
      mounted.observer.disconnect()
      mounted.dispose()
      mounted.container.remove()
    }
  }
})

test("degraded task output does not leak an incomplete artifact as prose", async () => {
  const data = makeData("")
  markDegradedTask(
    data,
    '<task_result><artifact type="html"><div class="secret">未完成产物</div></task_result>',
  )
  const mounted = mount("", { data })
  try {
    await Bun.sleep(10)
    const body = mounted.container.textContent ?? ""
    expect(body).not.toContain("未完成产物")
    expect(body).not.toContain("<artifact")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})
