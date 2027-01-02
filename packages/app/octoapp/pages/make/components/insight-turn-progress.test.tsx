import { expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent, createMemo, createSignal } from "solid-js"
import { render } from "solid-js/web"
import { createStore } from "solid-js/store"
import { Virtualizer } from "virtua/solid"
import type { Message } from "@opencode-ai/sdk/v2"
import type { DeltaLogEntry, OutputCard } from "./insight-turn"
import { createExpandedTurnRows } from "../utils/expanded-turn-rows"
import { keepMountedRowIndices } from "../utils/keep-mounted-rows"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "insight-turn-progress-test",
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
const { MarkedProvider } = await import("@opencode-ai/ui/context/marked")
const { LanguageProvider } = await import("@/context/language")
const { PlatformProvider } = await import("@/context/platform")

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = []
  private targets = new Set<Element>()
  constructor(private callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this)
  }
  observe(target: Element) {
    this.targets.add(target)
  }
  unobserve(target: Element) {
    this.targets.delete(target)
  }
  disconnect() {
    this.targets.clear()
  }
  static reset() {
    FakeResizeObserver.instances = []
  }
  static flush(height: number) {
    for (const observer of FakeResizeObserver.instances) {
      const entries = [...observer.targets].map((target) => ({
        target,
        contentRect: { width: 800, height, top: 0, left: 0, bottom: height, right: 800, x: 0, y: 0 },
      }))
      observer.callback(
        entries as unknown as ResizeObserverEntry[],
        observer as unknown as ResizeObserver,
      )
    }
  }
}

function installVirtualizerDom() {
  const offsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent")
  Object.defineProperty(HTMLElement.prototype, "offsetParent", {
    configurable: true,
    get(this: HTMLElement) {
      return this.parentElement ?? document.body
    },
  })
  const globalObserver = globalThis.ResizeObserver
  const windowObserver = (window as unknown as { ResizeObserver?: unknown }).ResizeObserver
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver
  ;(window as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver
  return () => {
    globalThis.ResizeObserver = globalObserver
    if (windowObserver === undefined) delete (window as unknown as { ResizeObserver?: unknown }).ResizeObserver
    else (window as unknown as { ResizeObserver: unknown }).ResizeObserver = windowObserver
    if (offsetParent) Object.defineProperty(HTMLElement.prototype, "offsetParent", offsetParent)
    else delete (HTMLElement.prototype as unknown as { offsetParent?: unknown }).offsetParent
  }
}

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

function questionFormMarkup(id: string) {
  return `<question-form id="${id}" title="简报">{"questions":[{"id":"output","label":"产出类型","type":"text","required":true}]}</question-form>`
}

function bashProcessTool(input: {
  id: string
  messageID: string
  sessionID: string
  callID: string
  command: string
  time?: { start: number; end?: number }
}) {
  return {
    id: input.id,
    messageID: input.messageID,
    sessionID: input.sessionID,
    type: "tool",
    tool: "bash",
    callID: input.callID,
    state: {
      status: "completed",
      input: { command: input.command },
      time: input.time ?? { start: 1, end: 2 },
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

const thirdChildSessionID = "ses_child_third"
const thirdChildUserID = "msg_third_child_user"
const thirdChildAssistantID = "msg_third_child_assistant"

function addThirdChildTask(data: TestData) {
  const user = {
    id: thirdChildUserID,
    sessionID: thirdChildSessionID,
    role: "user",
    time: { created: 9 },
    agent: "octo_code",
    model: { providerID: "test", modelID: "test-model" },
  } as unknown as Message
  const assistant = {
    id: thirdChildAssistantID,
    sessionID: thirdChildSessionID,
    role: "assistant",
    parentID: thirdChildUserID,
    time: { created: 10 },
    modelID: "test-model",
    providerID: "test",
    mode: "primary",
    agent: "octo_code",
    path: { cwd: "/tmp", root: "/tmp" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    finish: "tool-calls",
  } as unknown as Message
  data.session_status[thirdChildSessionID] = { type: "busy" }
  data.message[thirdChildSessionID] = [user, assistant]
  data.part[thirdChildUserID] = [
    {
      id: "prt_third_child_user",
      messageID: thirdChildUserID,
      sessionID: thirdChildSessionID,
      type: "text",
      text: "第三个任务提示词",
      metadata: { task_call_id: "call_task_third" },
    },
  ]
  data.part[thirdChildAssistantID] = [
    {
      id: "prt_third_child_text",
      messageID: thirdChildAssistantID,
      sessionID: thirdChildSessionID,
      type: "text",
      text: "第三个子任务报告",
    },
    bashProcessTool({
      id: "prt_third_process",
      messageID: thirdChildAssistantID,
      sessionID: thirdChildSessionID,
      callID: "call_third_process",
      command: "third-process-command",
      time: { start: 9, end: 10 },
    }),
  ]
  return taskToolPart({
    id: "prt_task_third",
    callID: "call_task_third",
    description: "第三个任务",
    sessionID: thirdChildSessionID,
    childMessageID: thirdChildUserID,
    status: "running",
    taskStatus: "pending",
    time: { start: 9 },
  })
}

function makeSequentialTaskData() {
  const data = makeTwoChildData("第二个子任务报告")
  const secondTask = data.part[parentAssistantID][1]
  data.part[parentAssistantID] = [data.part[parentAssistantID][0]]
  data.part[childAssistantID].unshift(
    bashProcessTool({
      id: "prt_first_process_1",
      messageID: childAssistantID,
      sessionID: childSessionID,
      callID: "call_first_process_1",
      command: "first-process-command-1",
    }),
    bashProcessTool({
      id: "prt_first_process_2",
      messageID: childAssistantID,
      sessionID: childSessionID,
      callID: "call_first_process_2",
      command: "first-process-command-2",
    }),
  )
  data.part[secondChildAssistantID].unshift(
    bashProcessTool({
      id: "prt_second_process",
      messageID: secondChildAssistantID,
      sessionID: secondChildSessionID,
      callID: "call_second_process",
      command: "second-process-command",
      time: { start: 3, end: 4 },
    }),
  )
  const thirdTask = addThirdChildTask(data)
  return { data, secondTask, thirdTask }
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
    onFormSubmit?: (text: string) => void
    projectDir?: string
    onOpenLocalFile?: (filePath: string) => void
    onArtifactSaved?: (filePath: string) => void
    onHtmlArtifactSaved?: (card: OutputCard, filePath: string, sessionID: string) => void
    active?: boolean
    status?: { type: string }
    sessionStatusReady?: boolean
    deltaLog?: DeltaLogEntry[]
    messageID?: string
    hasQuestionRequest?: boolean
    hasPermissionRequest?: boolean
    blockTime?: number
    onExpandedChange?: (expanded: boolean) => void
    elapsedText?: string
  } = {},
) {
  const [store, setStore] = createStore<TestData>(options.data ?? makeData(initialText, options.reasoning))
  const [view, setView] = createSignal({
    sessionID: parentSessionID,
    messageID: options.messageID ?? parentUserID,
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
                        hasQuestionRequest: options.hasQuestionRequest,
                        hasPermissionRequest: options.hasPermissionRequest,
                        blockTime: options.blockTime,
                        elapsedText: options.elapsedText,
                        onExpandedChange: options.onExpandedChange,
                        onOpenResult: options.onOpenResult ?? (() => {}),
                        onFormSubmit: options.onFormSubmit ?? (() => {}),
                        onChildSession: options.onChildSession,
                        projectDir: options.projectDir,
                        onOpenLocalFile: options.onOpenLocalFile,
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

function markTaskDone(data: TestData) {
  const taskPart = data.part[parentAssistantID][0] as { state: Record<string, unknown> }
  taskPart.state.status = "completed"
  taskPart.state.output = "<task_result>完成</task_result>"
  taskPart.state.metadata = {
    ...(taskPart.state.metadata as Record<string, unknown>),
    taskStatus: "complete",
  }
}

test("running task main row shows current step and elapsed time", async () => {
  const data = makeData("子任务结果正文")
  const mounted = mount("", { data, collapsibleDetails: true, elapsedText: "12秒" })
  try {
    await Bun.sleep(10)
    const main = mounted.container.querySelector<HTMLElement>("[data-turn-progress]")
    expect(main).not.toBeNull()
    expect(main!.textContent ?? "").toContain("流式报告")
    expect(main!.textContent ?? "").toContain("生成中")
    expect(main!.textContent ?? "").toContain("已执行 12秒")
    expect(main!.textContent ?? "").toContain("运行中")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("single task main row opens child process without a second header", async () => {
  const data = makeData("子任务结果正文")
  data.part[childAssistantID].unshift({
    id: "prt_child_tool_process",
    messageID: childAssistantID,
    sessionID: childSessionID,
    type: "tool",
    tool: "bash",
    callID: "call_child_process",
    state: {
      status: "completed",
      input: { command: "child-process-command" },
      time: { start: 1, end: 2 },
    },
  })
  data.session_status[childSessionID] = { type: "idle" }
  markTaskDone(data)
  const mounted = mount("", { data, collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    const main = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(main).not.toBeNull()
    expect(main!.textContent ?? "").toContain("执行详情")
    expect(mounted.container.querySelector("[data-subtask-key] button")).toBeNull()
    expect(mounted.container.textContent ?? "").not.toContain("child-process-command")

    main!.click()
    expect(mounted.container.textContent ?? "").toContain("child-process-command")
    expect(mounted.container.querySelector("[data-subtask-key] button")).toBeNull()
    expect(mounted.container.textContent ?? "").toContain("子任务结果正文")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("multiple tasks aggregate status and keep result attribution when collapsed", async () => {
  const data = makeTwoChildData("第二个子任务报告")
  data.part[childAssistantID].unshift({
    id: "prt_first_tool",
    messageID: childAssistantID,
    sessionID: childSessionID,
    type: "tool",
    tool: "bash",
    callID: "call_first_tool",
    state: {
      status: "completed",
      input: { command: "first-process-command" },
      time: { start: 1, end: 2 },
    },
  })
  data.part[secondChildAssistantID].unshift({
    id: "prt_second_tool",
    messageID: secondChildAssistantID,
    sessionID: secondChildSessionID,
    type: "tool",
    tool: "bash",
    callID: "call_second_tool",
    state: {
      status: "completed",
      input: { command: "second-process-command" },
      time: { start: 3, end: 4 },
    },
  })
  const mounted = mount("", { data, collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    const main = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(main).not.toBeNull()
    expect(main!.textContent ?? "").toContain("正在处理 1 项任务")
    expect(main!.textContent ?? "").toContain("运行中")
    const labels = Array.from(mounted.container.querySelectorAll("[data-subtask-label]")).map(
      (node) => node.textContent ?? "",
    )
    expect(labels).toContain("第一个任务")
    expect(labels).toContain("第二个任务")
    expect(mounted.container.querySelectorAll("[data-subtask-key] button[aria-expanded]").length).toBe(0)

    main!.click()
    await Bun.sleep(10)
    const headers = mounted.container.querySelectorAll("[data-subtask-key] button[aria-expanded]")
    expect(headers.length).toBe(2)
    const firstHeader = mounted.container.querySelector<HTMLButtonElement>(
      '[data-subtask-key="call_task_first"] button',
    )
    expect(firstHeader).not.toBeNull()
    expect(firstHeader!.getAttribute("aria-expanded")).toBe("false")
    firstHeader!.click()
    await Bun.sleep(10)
    expect(mounted.container.textContent ?? "").toContain("first-process-command")
    expect(mounted.container.textContent ?? "").toContain("第二个子任务报告")
    expect(mounted.container.querySelectorAll("[data-subtask-label]").length).toBe(0)
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("multiple running tasks use aggregate progress instead of one task's step", async () => {
  const data = makeTwoChildData("第二个子任务报告")
  const firstTask = data.part[parentAssistantID][0] as { state: Record<string, unknown> }
  firstTask.state = {
    ...firstTask.state,
    status: "running",
    metadata: { ...(firstTask.state.metadata as Record<string, unknown>), taskStatus: "pending" },
  }
  delete firstTask.state.output
  data.session_status[childSessionID] = { type: "busy" }
  data.session_status[secondChildSessionID] = { type: "busy" }
  const mounted = mount("", { data, collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    const main = mounted.container.querySelector<HTMLElement>("[data-turn-progress]")
    expect(main).not.toBeNull()
    expect(main!.textContent ?? "").toContain("正在处理 2 项任务")
    expect(main!.textContent ?? "").toContain("运行中")
    expect(main!.textContent ?? "").not.toContain("生成中")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("collapsed main row surfaces child tool errors", async () => {
  const data = makeData("")
  data.session_status[childSessionID] = { type: "idle" }
  markTaskDone(data)
  data.part[childAssistantID] = [
    {
      id: "prt_child_tool_error",
      messageID: childAssistantID,
      sessionID: childSessionID,
      type: "tool",
      tool: "bash",
      callID: "call_child_error",
      state: { status: "error", error: "failed", input: { command: "false" }, time: { start: 1 } },
    },
  ]
  const mounted = mount("", { data, collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    const main = mounted.container.querySelector<HTMLElement>('[data-turn-progress="toggle"]')
    expect(main).not.toBeNull()
    expect(main!.textContent ?? "").toContain("流式报告")
    expect(main!.textContent ?? "").toContain("存在异常")
    expect(main!.textContent ?? "").not.toContain("完成")
    expect(mounted.container.querySelectorAll("[data-subtask-key] button[aria-expanded]").length).toBe(0)
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("task without description does not echo the prompt in the main row", async () => {
  const data = makeData("")
  const taskPart = data.part[parentAssistantID][0] as {
    state: { input: Record<string, unknown> }
  }
  delete taskPart.state.input.description
  taskPart.state.input.prompt = "秘密提示词"
  const mounted = mount("", { data, collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    const main = mounted.container.querySelector<HTMLElement>('[data-turn-progress="static"]')
    expect(main).not.toBeNull()
    expect(main!.textContent ?? "").toContain("正在处理请求")
    expect(mounted.container.querySelector('[data-turn-progress="toggle"]')).toBeNull()
    expect(mounted.container.textContent ?? "").not.toContain("秘密提示词")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

const latestUserID = "msg_latest_user"
const latestAssistantID = "msg_latest_assistant"

function makeTwoTurnData(): TestData {
  const latestUser = {
    ...parentUser,
    id: latestUserID,
    time: { created: 20 },
  } as unknown as Message
  const latestAssistant = {
    ...parentAssistant,
    id: latestAssistantID,
    parentID: latestUserID,
    time: { created: 21, completed: 22 },
    finish: "stop",
  } as unknown as Message
  return {
    session: [],
    session_status: {
      [parentSessionID]: { type: "idle" },
      [childSessionID]: { type: "idle" },
    },
    session_diff: {},
    message: {
      [parentSessionID]: [parentUser, parentAssistant, latestUser, latestAssistant],
    },
    part: {
      [parentUserID]: [
        { id: "prt_hist_user", messageID: parentUserID, sessionID: parentSessionID, type: "text", text: "第一轮" },
      ],
      [parentAssistantID]: [
        {
          id: "prt_hist_reasoning",
          messageID: parentAssistantID,
          sessionID: parentSessionID,
          type: "reasoning",
          text: "第一轮思考",
        },
      ],
      [latestUserID]: [
        { id: "prt_latest_user", messageID: latestUserID, sessionID: parentSessionID, type: "text", text: "第二轮" },
      ],
      [latestAssistantID]: [
        {
          id: "prt_latest_reasoning",
          messageID: latestAssistantID,
          sessionID: parentSessionID,
          type: "reasoning",
          text: "第二轮思考",
        },
      ],
    },
  }
}

function makeParentToolData(): TestData {
  const data = makeData("")
  data.part[parentAssistantID] = Array.from({ length: 19 }, (_, index) => ({
    id: `prt_parent_bash_${index}`,
    messageID: parentAssistantID,
    sessionID: parentSessionID,
    type: "tool",
    tool: "bash",
    callID: `call_parent_bash_${index}`,
    state:
      index === 0
        ? { status: "error", error: "failed", input: { command: `echo ${index}` }, time: { start: 1, end: 2 } }
        : { status: "completed", input: { command: `echo ${index}` }, time: { start: 1, end: 2 } },
  }))
  return data
}

test("historical turn is not polluted by latest question or retry state", async () => {
  const historical = mount("", {
    data: makeTwoTurnData(),
    collapsibleDetails: true,
    messageID: parentUserID,
    hasQuestionRequest: true,
    status: { type: "retry", message: "retrying" } as { type: string },
  })
  try {
    await Bun.sleep(10)
    const main = historical.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(main).not.toBeNull()
    expect(main!.textContent ?? "").not.toContain("等待确认")
    expect(main!.textContent ?? "").not.toContain("正在继续生成")
  } finally {
    historical.observer.disconnect()
    historical.dispose()
    historical.container.remove()
  }

  const latestQuestion = mount("", {
    data: makeTwoTurnData(),
    collapsibleDetails: true,
    messageID: latestUserID,
    hasQuestionRequest: true,
  })
  try {
    await Bun.sleep(10)
    const main = latestQuestion.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(main).not.toBeNull()
    expect(main!.textContent ?? "").toContain("等待确认")
  } finally {
    latestQuestion.observer.disconnect()
    latestQuestion.dispose()
    latestQuestion.container.remove()
  }

  const latestRetry = mount("", {
    data: makeTwoTurnData(),
    collapsibleDetails: true,
    messageID: latestUserID,
    status: { type: "retry", message: "retrying" } as { type: string },
  })
  try {
    await Bun.sleep(10)
    const main = latestRetry.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(main).not.toBeNull()
    expect(main!.textContent ?? "").toContain("正在继续生成")
  } finally {
    latestRetry.observer.disconnect()
    latestRetry.dispose()
    latestRetry.container.remove()
  }
})

test("permission waiting shows waiting state without a duplicate running badge", async () => {
  const mounted = mount("", {
    data: makeTwoTurnData(),
    collapsibleDetails: true,
    messageID: latestUserID,
    hasPermissionRequest: true,
    active: true,
  })
  try {
    await Bun.sleep(10)
    const main = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(main).not.toBeNull()
    expect(main!.textContent ?? "").toContain("等待授权")
    expect(main!.textContent ?? "").not.toContain("运行中")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("single task expansion and tool group survive a second task arriving", async () => {
  const { data, secondTask } = makeSequentialTaskData()
  const mounted = mount("", { data, collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    const details = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(details).not.toBeNull()
    details!.click()
    await Bun.sleep(10)
    const group = mounted.container.querySelector<HTMLButtonElement>("[data-tool-group-toggle]")
    expect(group).not.toBeNull()
    group!.click()
    const rows = Array.from(mounted.container.querySelectorAll("[data-tool-call-id]"))
    expect(rows.length).toBe(2)
    expect(mounted.container.textContent ?? "").toContain("first-process-command-1")

    mounted.setStore("part", parentAssistantID, 1, secondTask)
    await Bun.sleep(20)
    expect(mounted.container.querySelectorAll("[data-subtask-key]").length).toBe(2)
    expect(mounted.container.querySelector("[data-tool-group-toggle]")).toBe(group)
    expect(group!.getAttribute("aria-expanded")).toBe("true")
    const nextRows = Array.from(mounted.container.querySelectorAll("[data-tool-call-id]"))
    expect(nextRows.slice(0, 2).every((node, index) => node === rows[index])).toBe(true)
    expect(mounted.container.textContent ?? "").toContain("first-process-command-1")
    expect(mounted.container.textContent ?? "").not.toContain("second-process-command")
    const firstHeader = mounted.container.querySelector<HTMLButtonElement>(
      '[data-subtask-key="call_task_first"] button[aria-expanded]',
    )
    const secondHeader = mounted.container.querySelector<HTMLButtonElement>(
      '[data-subtask-key="call_task_second"] button[aria-expanded]',
    )
    expect(firstHeader?.getAttribute("aria-expanded")).toBe("true")
    expect(secondHeader?.getAttribute("aria-expanded")).toBe("false")

    details!.click()
    await Bun.sleep(10)
    expect(mounted.container.querySelector("[data-tool-group-toggle]")).toBeNull()
    details!.click()
    await Bun.sleep(10)
    const restoredGroup = mounted.container.querySelector<HTMLButtonElement>("[data-tool-group-toggle]")
    expect(restoredGroup).not.toBeNull()
    expect(restoredGroup!.getAttribute("aria-expanded")).toBe("true")
    expect(
      mounted.container
        .querySelector('[data-subtask-key="call_task_first"] button[aria-expanded]')
        ?.getAttribute("aria-expanded"),
    ).toBe("true")
    expect(
      mounted.container
        .querySelector('[data-subtask-key="call_task_second"] button[aria-expanded]')
        ?.getAttribute("aria-expanded"),
    ).toBe("false")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("collapsed single task stays collapsed when a second task arrives", async () => {
  const { data, secondTask } = makeSequentialTaskData()
  const mounted = mount("", { data, collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    mounted.setStore("part", parentAssistantID, 1, secondTask)
    await Bun.sleep(20)
    expect(mounted.container.querySelector("[data-tool-group-toggle]")).toBeNull()
    const details = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(details).not.toBeNull()
    details!.click()
    await Bun.sleep(10)
    expect(mounted.container.textContent ?? "").not.toContain("first-process-command-1")
    expect(mounted.container.textContent ?? "").not.toContain("second-process-command")
    const firstHeader = mounted.container.querySelector<HTMLButtonElement>(
      '[data-subtask-key="call_task_first"] button[aria-expanded]',
    )
    const secondHeader = mounted.container.querySelector<HTMLButtonElement>(
      '[data-subtask-key="call_task_second"] button[aria-expanded]',
    )
    expect(firstHeader?.getAttribute("aria-expanded")).toBe("false")
    expect(secondHeader?.getAttribute("aria-expanded")).toBe("false")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("task expansion states stay independent from one to three tasks", async () => {
  const { data, secondTask, thirdTask } = makeSequentialTaskData()
  const mounted = mount("", { data, collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    const details = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(details).not.toBeNull()
    details!.click()
    await Bun.sleep(10)
    const firstGroup = mounted.container.querySelector<HTMLButtonElement>("[data-tool-group-toggle]")
    expect(firstGroup).not.toBeNull()
    firstGroup!.click()
    await Bun.sleep(10)
    expect(mounted.container.textContent ?? "").toContain("first-process-command-1")

    mounted.setStore("part", parentAssistantID, 1, secondTask)
    await Bun.sleep(20)
    const secondHeader = mounted.container.querySelector<HTMLButtonElement>(
      '[data-subtask-key="call_task_second"] button[aria-expanded]',
    )
    expect(secondHeader).not.toBeNull()
    expect(secondHeader!.getAttribute("aria-expanded")).toBe("false")
    expect(mounted.container.textContent ?? "").not.toContain("second-process-command")
    secondHeader!.click()
    await Bun.sleep(10)
    expect(mounted.container.textContent ?? "").toContain("second-process-command")

    mounted.setStore("part", parentAssistantID, 2, thirdTask)
    await Bun.sleep(20)
    const firstHeader = mounted.container.querySelector<HTMLButtonElement>(
      '[data-subtask-key="call_task_first"] button[aria-expanded]',
    )
    const secondHeaderAfter = mounted.container.querySelector<HTMLButtonElement>(
      '[data-subtask-key="call_task_second"] button[aria-expanded]',
    )
    const thirdHeader = mounted.container.querySelector<HTMLButtonElement>(
      '[data-subtask-key="call_task_third"] button[aria-expanded]',
    )
    expect(firstHeader?.getAttribute("aria-expanded")).toBe("true")
    expect(secondHeaderAfter?.getAttribute("aria-expanded")).toBe("true")
    expect(thirdHeader?.getAttribute("aria-expanded")).toBe("false")
    expect(mounted.container.textContent ?? "").toContain("first-process-command-1")
    expect(mounted.container.textContent ?? "").toContain("second-process-command")
    expect(mounted.container.textContent ?? "").not.toContain("third-process-command")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("completed task reusing a busy child session keeps its form interactive while the running task stays locked", async () => {
  const data = makeReuseData("第二轮任务开始")
  data.part[childAssistantID] = [
    {
      id: childTextPartID,
      messageID: childAssistantID,
      sessionID: childSessionID,
      type: "text",
      text: `历史正文 ${questionFormMarkup("historical")}`,
    },
  ]
  data.part[reuseAssistantID] = [
    {
      id: "prt_reuse_child_text",
      messageID: reuseAssistantID,
      sessionID: childSessionID,
      type: "text",
      text: `当前正文 ${questionFormMarkup("current")}`,
    },
  ]
  const mounted = mount("", { data, collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    const main = mounted.container.querySelector<HTMLElement>("[data-turn-progress]")
    expect(main).not.toBeNull()
    expect(main!.textContent ?? "").toContain("正在处理 1 项任务")
    const historical = mounted.container.querySelector(
      `[data-turn-id="${childUserID}"] .quick-brief-form`,
    )
    const current = mounted.container.querySelector(
      `[data-turn-id="${reuseUserID}"] .quick-brief-form`,
    )
    expect(historical).not.toBeNull()
    expect(current).not.toBeNull()
    expect(historical!.classList.contains("quick-brief-form-locked")).toBe(false)
    expect(current!.classList.contains("quick-brief-form-locked")).toBe(true)
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("historical child task keeps form, prose and artifacts stable while its session is busy for a new task", async () => {
  const data = makeData(
    `历史正文 ${questionFormMarkup("historical")} <artifact title="历史产物.html" type="html"><div>hist</div></artifact>`,
  )
  markTaskDone(data)
  data.part[parentAssistantID] = [
    data.part[parentAssistantID][0],
    taskToolPart({
      id: "prt_running_second",
      callID: "call_task_running",
      description: "新运行任务",
      sessionID: childSessionID,
      childMessageID: "msg_running_child_user",
      status: "running",
      taskStatus: "pending",
      time: { start: 100 },
    }),
  ]
  data.session_status[childSessionID] = { type: "busy" }
  const mounted = mount("", { data, collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    const main = mounted.container.querySelector<HTMLElement>("[data-turn-progress]")
    expect(main).not.toBeNull()
    expect(main!.textContent ?? "").toContain("正在处理 1 项任务")
    const historical = mounted.container.querySelector<HTMLElement>(
      `[data-turn-id="${childUserID}"]`,
    )
    expect(historical).not.toBeNull()
    const body = historical!.textContent ?? ""
    expect(body).toContain("历史正文")
    expect(body).toContain("历史产物.html")
    expect(body).not.toContain("生成中")
    const form = historical!.querySelector(".quick-brief-form")
    expect(form).not.toBeNull()
    expect(form!.classList.contains("quick-brief-form-locked")).toBe(false)
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("permission waiting hides model stall hints at 60s and 180s", async () => {
  for (const blockTime of [60, 180]) {
    const mounted = mount("", {
      data: makeTwoTurnData(),
      collapsibleDetails: true,
      messageID: latestUserID,
      hasPermissionRequest: true,
      active: true,
      status: { type: "busy" },
      blockTime,
    })
    try {
      await Bun.sleep(10)
      const body = mounted.container.textContent ?? ""
      expect(body).toContain("等待授权")
      expect(body).not.toContain("模型响应较慢")
      expect(body).not.toContain("没有响应")
      expect(body).not.toContain("建议重新请求")
      expect(body).not.toContain("中止对话")
    } finally {
      mounted.observer.disconnect()
      mounted.dispose()
      mounted.container.remove()
    }
  }

  const control = mount("", {
    data: makeTwoTurnData(),
    collapsibleDetails: true,
    messageID: latestUserID,
    active: true,
    status: { type: "busy" },
    blockTime: 180,
  })
  try {
    await Bun.sleep(10)
    expect(control.container.textContent ?? "").toContain("模型超过")
  } finally {
    control.observer.disconnect()
    control.dispose()
    control.container.remove()
  }
})

test("reused child session counts only the running task", async () => {
  const mounted = mount("", {
    data: makeReuseData("第二轮任务开始"),
    collapsibleDetails: true,
  })
  try {
    await Bun.sleep(10)
    const main = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress]')
    expect(main).not.toBeNull()
    expect(main!.textContent ?? "").toContain("正在处理 1 项任务")
    expect(main!.textContent ?? "").not.toContain("正在处理 2 项任务")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("historical partial task does not override a running task", async () => {
  const data = makeTwoChildData("第二个子任务报告")
  const first = data.part[parentAssistantID][0] as {
    state: { metadata: Record<string, unknown>; output?: string }
  }
  first.state.metadata.taskStatus = "partial"
  first.state.output = '<task_result status="partial">部分完成</task_result>'
  const mounted = mount("", { data, collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    const main = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress]')
    expect(main).not.toBeNull()
    expect(main!.textContent ?? "").toContain("正在处理 1 项任务")
    expect(main!.textContent ?? "").toContain("运行中")
    expect(main!.textContent ?? "").not.toContain("部分完成")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("tool group expansion survives parent details collapse and shows mixed status", async () => {
  const mounted = mount("", { data: makeParentToolData(), collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    const details = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(details).not.toBeNull()
    details!.click()
    await Bun.sleep(10)
    const group = mounted.container.querySelector<HTMLButtonElement>("[data-tool-group-toggle]")
    expect(group).not.toBeNull()
    expect(mounted.container.textContent ?? "").toContain("18 成功 · 1 失败")
    group!.click()
    expect(group!.getAttribute("aria-expanded")).toBe("true")
    expect(mounted.container.querySelectorAll("[data-tool-call-id]").length).toBe(19)
    expect(mounted.container.querySelector('[data-tool-call-id="prt_parent_bash_0"]')?.getAttribute("data-runtime-call-id")).toBe("call_parent_bash_0")

    details!.click()
    await Bun.sleep(10)
    expect(mounted.container.querySelector("[data-tool-group-toggle]")).toBeNull()
    details!.click()
    await Bun.sleep(10)
    const restored = mounted.container.querySelector<HTMLButtonElement>("[data-tool-group-toggle]")
    expect(restored).not.toBeNull()
    expect(restored!.getAttribute("aria-expanded")).toBe("true")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("tool groups without ids stay independent and keep identity when tools are appended", async () => {
  const data = makeData("")
  const tool = (name: string, command: string) => ({
    id: "",
    callID: "",
    messageID: parentAssistantID,
    sessionID: parentSessionID,
    type: "tool",
    tool: name,
    state: { status: "completed", input: { command }, time: { start: 1, end: 2 } },
  })
  data.part[parentAssistantID] = [
    tool("bash", "bash-group-1-a"),
    tool("bash", "bash-group-1-b"),
    tool("read", "read-file"),
    tool("bash", "bash-group-2-a"),
    tool("bash", "bash-group-2-b"),
  ]
  const mounted = mount("", { data, collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    const details = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(details).not.toBeNull()
    details!.click()
    await Bun.sleep(10)
    const groups = Array.from(mounted.container.querySelectorAll<HTMLElement>("[data-tool-group-key]"))
    expect(groups.length).toBe(2)
    const keys = groups.map((group) => group.getAttribute("data-tool-group-key"))
    expect(new Set(keys).size).toBe(2)
    const firstToggle = groups[0].querySelector<HTMLButtonElement>("[data-tool-group-toggle]")
    const secondToggle = groups[1].querySelector<HTMLButtonElement>("[data-tool-group-toggle]")
    expect(firstToggle).not.toBeNull()
    expect(secondToggle).not.toBeNull()

    firstToggle!.click()
    expect(firstToggle!.getAttribute("aria-expanded")).toBe("true")
    expect(secondToggle!.getAttribute("aria-expanded")).toBe("false")
    expect(groups[0].textContent ?? "").toContain("bash-group-1-a")
    expect(groups[0].textContent ?? "").not.toContain("bash-group-2-a")
    expect(groups[1].textContent ?? "").not.toContain("bash-group-1-a")
    secondToggle!.click()
    expect(firstToggle!.getAttribute("aria-expanded")).toBe("true")
    expect(secondToggle!.getAttribute("aria-expanded")).toBe("true")
    expect(groups[1].textContent ?? "").toContain("bash-group-2-a")

    mounted.setStore("part", parentAssistantID, 5, tool("bash", "bash-group-2-c"))
    await Bun.sleep(20)
    const nextGroups = Array.from(mounted.container.querySelectorAll<HTMLElement>("[data-tool-group-key]"))
    expect(nextGroups.map((group) => group.getAttribute("data-tool-group-key"))).toEqual(keys)
    expect(nextGroups[0]).toBe(groups[0])
    expect(nextGroups[1]).toBe(groups[1])
    expect(nextGroups[1].textContent ?? "").toContain("bash-group-2-c")
    expect(
      nextGroups[0].querySelector("[data-tool-group-toggle]")?.getAttribute("aria-expanded"),
    ).toBe("true")
    expect(
      nextGroups[1].querySelector("[data-tool-group-toggle]")?.getAttribute("aria-expanded"),
    ).toBe("true")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("user skill tool calls without ids get a local unique identity", async () => {
  const data = makeData("")
  data.part[parentUserID] = [
    {
      id: "",
      callID: "",
      messageID: parentUserID,
      sessionID: parentSessionID,
      type: "tool",
      tool: "skill",
      state: { input: { name: "first-skill" } },
    },
    {
      id: "prt_parent_user_text",
      messageID: parentUserID,
      sessionID: parentSessionID,
      type: "text",
      text: "写报告",
    },
    {
      id: "",
      callID: "",
      messageID: parentUserID,
      sessionID: parentSessionID,
      type: "tool",
      tool: "skill",
      state: { input: { name: "second-skill" } },
    },
  ]
  const mounted = mount("", { data, collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    const details = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(details).not.toBeNull()
    details!.click()
    await Bun.sleep(10)
    const skillGroup = mounted.container.querySelector<HTMLElement>('[data-tool-group-key^="skill:"]')
    expect(skillGroup).not.toBeNull()
    const key = skillGroup!.getAttribute("data-tool-group-key") ?? ""
    expect(key).not.toBe("skill:skill")
    expect(key).toContain("part:msg_parent_user:0")
    const toggle = skillGroup!.querySelector<HTMLButtonElement>("[data-tool-group-toggle]")
    expect(toggle).not.toBeNull()
    toggle!.click()
    expect(skillGroup!.textContent ?? "").toContain("first-skill")
    expect(skillGroup!.textContent ?? "").toContain("second-skill")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("parent and child reasoning are attributed and parent summary precedes child report", async () => {
  const data = makeData("子报告", true)
  markTaskDone(data)
  data.session_status[childSessionID] = { type: "idle" }
  data.part[parentAssistantID] = [
    ...data.part[parentAssistantID],
    {
      id: "prt_parent_reasoning",
      messageID: parentAssistantID,
      sessionID: parentSessionID,
      type: "reasoning",
      text: "父轮次思考",
    },
    {
      id: "prt_parent_summary",
      messageID: parentAssistantID,
      sessionID: parentSessionID,
      type: "text",
      text: "父总结",
    },
  ]
  const mounted = mount("", { data, collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    const details = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(details).not.toBeNull()
    details!.click()
    await Bun.sleep(10)
    const body = mounted.container.textContent ?? ""
    expect(body).toContain("主任务思考")
    expect(body).toContain("流式报告")
    expect(body).not.toContain("思考过程")
    expect(body.indexOf("子报告")).toBeGreaterThan(-1)
    expect(body.indexOf("父总结")).toBeLessThan(body.indexOf("子报告"))
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("parent summary stays above child artifact cards", async () => {
  const data = makeData(
    '子报告 <artifact title="子产物.html" type="html"><div>child artifact</div></artifact>',
    true,
  )
  markTaskDone(data)
  data.session_status[childSessionID] = { type: "idle" }
  data.part[parentAssistantID] = [
    ...data.part[parentAssistantID],
    {
      id: "prt_parent_summary_artifact",
      messageID: parentAssistantID,
      sessionID: parentSessionID,
      type: "text",
      text: "父总结",
    },
  ]
  const mounted = mount("", { data, collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    const details = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(details).not.toBeNull()
    details!.click()
    await Bun.sleep(10)
    const body = mounted.container.textContent ?? ""
    expect(body).toContain("父总结")
    expect(body).toContain("子产物.html")
    expect(body.indexOf("父总结")).toBeLessThan(body.indexOf("子产物.html"))
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("cancelled tool keeps its own semantic instead of a failure", async () => {
  const data = makeData("")
  data.part[parentAssistantID] = [
    {
      id: "prt_cancel_done",
      messageID: parentAssistantID,
      sessionID: parentSessionID,
      type: "tool",
      tool: "bash",
      callID: "call_cancel_done",
      state: { status: "completed", input: { command: "true" }, time: { start: 1, end: 2 } },
    },
    {
      id: "prt_cancel_aborted",
      messageID: parentAssistantID,
      sessionID: parentSessionID,
      type: "tool",
      tool: "bash",
      callID: "call_cancel_aborted",
      state: { status: "error", error: "Cancelled", input: { command: "sleep 10" }, time: { start: 2, end: 3 } },
    },
  ]
  const mounted = mount("", { data, collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    const details = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(details).not.toBeNull()
    details!.click()
    await Bun.sleep(10)
    const body = mounted.container.textContent ?? ""
    expect(body).toContain("1 成功 · 1 已取消")
    expect(body).not.toContain("失败")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("reopened historical running tool is shown as interrupted without rewriting its part", async () => {
  const data = makeData("")
  data.message[parentSessionID] = [
    parentUser,
    { ...parentAssistant, time: { created: 2, completed: 3 } } as unknown as Message,
  ]
  data.part[parentAssistantID] = [
    {
      id: "prt_stale_running",
      messageID: parentAssistantID,
      sessionID: parentSessionID,
      type: "tool",
      tool: "bash",
      callID: "call_stale_running",
      state: { status: "running", input: { command: "sleep 10" }, time: { start: 1 } },
    },
  ]
  data.session_status[parentSessionID] = { type: "idle" }
  data.session_status[childSessionID] = { type: "idle" }
  const mounted = mount("", { data, collapsibleDetails: true, sessionStatusReady: true })
  try {
    await Bun.sleep(10)
    const details = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(details).not.toBeNull()
    details!.click()
    await Bun.sleep(10)
    const row = mounted.container.querySelector('[data-tool-call-id="prt_stale_running"]')
    expect(row).not.toBeNull()
    expect(row!.textContent ?? "").toContain("结果未确认")
    expect(row!.textContent ?? "").not.toContain("运行中")
    const stored = mounted.store.part[parentAssistantID][0] as { state: { status: string } }
    expect(stored.state.status).toBe("running")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("running child task is not marked interrupted after the status snapshot loads", async () => {
  const data = makeData("")
  data.session_status[parentSessionID] = { type: "idle" }
  data.session_status[childSessionID] = { type: "busy" }
  const mounted = mount("", { data, sessionStatusReady: true })
  try {
    await Bun.sleep(10)
    const card = mounted.container.querySelector('[data-subtask-key="call_task_stream"]')
    expect(card).not.toBeNull()
    expect(card!.textContent ?? "").toContain("运行中")
    expect(card!.textContent ?? "").not.toContain("状态未知")
    expect(card!.textContent ?? "").not.toContain("已中断")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("reused child session keeps the old task historical while the new task runs", async () => {
  const data = makeData("")
  data.part[parentAssistantID] = [
    taskToolPart({
      id: "prt_reuse_old",
      callID: "call_reuse_old",
      description: "旧任务",
      sessionID: childSessionID,
      childMessageID: childUserID,
      status: "running",
      taskStatus: "pending",
      time: { start: 1 },
    }),
    taskToolPart({
      id: "prt_reuse_new",
      callID: "call_reuse_new",
      description: "新任务",
      sessionID: childSessionID,
      childMessageID: childUserID,
      status: "running",
      taskStatus: "pending",
      time: { start: 2 },
    }),
  ]
  data.session_status[parentSessionID] = { type: "idle" }
  data.session_status[childSessionID] = { type: "busy" }
  const mounted = mount("", { data, sessionStatusReady: true })
  try {
    await Bun.sleep(10)
    const oldCard = mounted.container.querySelector('[data-subtask-key="call_reuse_old"]')
    const newCard = mounted.container.querySelector('[data-subtask-key="call_reuse_new"]')
    expect(oldCard).not.toBeNull()
    expect(newCard).not.toBeNull()
    expect(oldCard!.textContent ?? "").toContain("状态未知")
    expect(oldCard!.textContent ?? "").not.toContain("运行中")
    expect(newCard!.textContent ?? "").toContain("运行中")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("abnormal interruption metadata is not shown as user cancellation", async () => {
  const data = makeData("")
  data.message[parentSessionID] = [
    parentUser,
    { ...parentAssistant, time: { created: 2, completed: 3 } } as unknown as Message,
  ]
  data.part[parentAssistantID] = [
    {
      id: "prt_abnormal",
      messageID: parentAssistantID,
      sessionID: parentSessionID,
      type: "tool",
      tool: "bash",
      callID: "call_abnormal",
      state: {
        status: "error",
        error: "Tool execution aborted",
        input: { command: "sleep 10" },
        metadata: { interrupted: true, resultUnknown: true },
        time: { start: 1, end: 2 },
      },
    },
  ]
  data.session_status[parentSessionID] = { type: "idle" }
  data.session_status[childSessionID] = { type: "idle" }
  const mounted = mount("", { data, collapsibleDetails: true, sessionStatusReady: true })
  try {
    await Bun.sleep(10)
    const details = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(details).not.toBeNull()
    details!.click()
    await Bun.sleep(10)
    const row = mounted.container.querySelector('[data-tool-call-id="prt_abnormal"]')
    expect(row).not.toBeNull()
    expect(row!.textContent ?? "").toContain("结果未确认")
    expect(row!.textContent ?? "").not.toContain("已取消")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("user-aborted assistant message keeps tool cancellation semantics", async () => {
  const data = makeData("")
  data.message[parentSessionID] = [
    parentUser,
    {
      ...parentAssistant,
      time: { created: 2, completed: 3 },
      error: { name: "MessageAbortedError", data: { message: "aborted" } },
    } as unknown as Message,
  ]
  data.part[parentAssistantID] = [
    {
      id: "prt_user_aborted",
      messageID: parentAssistantID,
      sessionID: parentSessionID,
      type: "tool",
      tool: "bash",
      callID: "call_user_aborted",
      state: {
        status: "error",
        error: "Tool execution aborted",
        input: { command: "sleep 10" },
        metadata: { interrupted: true, resultUnknown: true },
        time: { start: 1, end: 2 },
      },
    },
  ]
  data.session_status[parentSessionID] = { type: "idle" }
  data.session_status[childSessionID] = { type: "idle" }
  const mounted = mount("", { data, collapsibleDetails: true, sessionStatusReady: true })
  try {
    await Bun.sleep(10)
    const details = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(details).not.toBeNull()
    details!.click()
    await Bun.sleep(10)
    const row = mounted.container.querySelector('[data-tool-call-id="prt_user_aborted"]')
    expect(row).not.toBeNull()
    expect(row!.textContent ?? "").toContain("已取消")
    expect(row!.textContent ?? "").not.toContain("结果未确认")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("reasoning and text streaming keep tool group DOM nodes stable", async () => {
  const data = makeData("")
  data.part[parentAssistantID] = [
    ...Array.from({ length: 3 }, (_, index) => ({
      id: `prt_stream_bash_${index}`,
      messageID: parentAssistantID,
      sessionID: parentSessionID,
      type: "tool",
      tool: "bash",
      callID: `call_stream_bash_${index}`,
      state: { status: "completed", input: { command: `echo ${index}` }, time: { start: 1, end: 2 } },
    })),
    {
      id: "prt_stream_reasoning",
      messageID: parentAssistantID,
      sessionID: parentSessionID,
      type: "reasoning",
      text: "初始思考",
    },
    {
      id: "prt_stream_text",
      messageID: parentAssistantID,
      sessionID: parentSessionID,
      type: "text",
      text: "初始正文",
    },
  ]
  const mounted = mount("", { data, collapsibleDetails: true })
  try {
    await Bun.sleep(10)
    const details = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(details).not.toBeNull()
    details!.click()
    await Bun.sleep(10)
    const group = mounted.container.querySelector<HTMLButtonElement>("[data-tool-group-toggle]")
    expect(group).not.toBeNull()
    group!.click()
    const rows = Array.from(mounted.container.querySelectorAll("[data-tool-call-id]"))
    expect(rows.length).toBe(3)

    for (let index = 0; index < 20; index++) {
      mounted.setStore("part", parentAssistantID, 3, "text", `思考更新 ${index}`)
      mounted.setStore("part", parentAssistantID, 4, "text", `正文更新 ${index}`)
      await Bun.sleep(0)
    }

    expect(mounted.container.querySelector("[data-tool-group-toggle]")).toBe(group)
    expect(group!.getAttribute("aria-expanded")).toBe("true")
    const nextRows = Array.from(mounted.container.querySelectorAll("[data-tool-call-id]"))
    expect(nextRows.length).toBe(3)
    expect(nextRows.every((node, index) => node === rows[index])).toBe(true)
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("internal task descriptions fall back to a generic progress label", async () => {
  for (const description of ["octo_code 执行优化", "/Users/demo/project/file.ts", "bash -c \"ls\""]) {
    const data = makeData("")
    const taskPart = data.part[parentAssistantID][0] as {
      state: { input: Record<string, unknown> }
    }
    taskPart.state.input.description = description
    const mounted = mount("", { data, collapsibleDetails: true })
    try {
      await Bun.sleep(10)
      const main = mounted.container.querySelector<HTMLElement>("[data-turn-progress]")
      expect(main).not.toBeNull()
      expect(main!.textContent ?? "").toContain("正在处理请求")
      expect(main!.textContent ?? "").not.toContain(description)
    } finally {
      mounted.observer.disconnect()
      mounted.dispose()
      mounted.container.remove()
    }
  }
})

test("single task inheritance does not keep the row mounted after all details collapse", async () => {
  const states: boolean[] = []
  const { data, secondTask } = makeSequentialTaskData()
  const mounted = mount("", {
    data,
    collapsibleDetails: true,
    onExpandedChange: (expanded) => states.push(expanded),
  })
  try {
    await Bun.sleep(10)
    expect(states.at(-1)).toBe(false)
    const details = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(details).not.toBeNull()
    details!.click()
    await Bun.sleep(0)
    expect(states.at(-1)).toBe(true)

    mounted.setStore("part", parentAssistantID, 1, secondTask)
    await Bun.sleep(20)
    const firstHeader = mounted.container.querySelector<HTMLButtonElement>(
      '[data-subtask-key="call_task_first"] button[aria-expanded]',
    )
    const secondHeader = mounted.container.querySelector<HTMLButtonElement>(
      '[data-subtask-key="call_task_second"] button[aria-expanded]',
    )
    expect(firstHeader?.getAttribute("aria-expanded")).toBe("true")
    expect(secondHeader?.getAttribute("aria-expanded")).toBe("false")

    firstHeader!.click()
    await Bun.sleep(0)
    expect(firstHeader!.getAttribute("aria-expanded")).toBe("false")
    expect(states.at(-1)).toBe(true)

    details!.click()
    await Bun.sleep(0)
    // 主详情收起后，单任务继承的展开值不能再阻止虚拟列表回收该行。
    expect(states.at(-1)).toBe(false)
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("main details controls keep-mounted and tool group selection survives collapse while mounted", async () => {
  const states: boolean[] = []
  const mounted = mount("", {
    data: makeParentToolData(),
    collapsibleDetails: true,
    onExpandedChange: (expanded) => states.push(expanded),
  })
  try {
    await Bun.sleep(10)
    expect(states.at(-1)).toBe(false)
    const details = mounted.container.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(details).not.toBeNull()
    details!.click()
    await Bun.sleep(0)
    expect(states.at(-1)).toBe(true)

    const group = mounted.container.querySelector<HTMLButtonElement>("[data-tool-group-toggle]")
    expect(group).not.toBeNull()
    group!.click()
    expect(group!.getAttribute("aria-expanded")).toBe("true")
    expect(states.at(-1)).toBe(true)

    details!.click()
    await Bun.sleep(0)
    // 主详情收起，内部工具分组选择仍然保留，但不再要求虚拟列表保持该行挂载。
    expect(states.at(-1)).toBe(false)

    details!.click()
    await Bun.sleep(0)
    expect(states.at(-1)).toBe(true)
    const restored = mounted.container.querySelector<HTMLButtonElement>("[data-tool-group-toggle]")
    expect(restored).not.toBeNull()
    expect(restored!.getAttribute("aria-expanded")).toBe("true")

    details!.click()
    await Bun.sleep(0)
    expect(states.at(-1)).toBe(false)
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("expanded main details survive an offscreen scroll in the real virtualizer", async () => {
  const data = makeParentToolData()
  const [store] = createStore<TestData>(data)
  const rows = Array.from({ length: 20 }, (_, index) => `t:${index}`)
  const states: boolean[] = []
  const scroll = document.createElement("div")
  scroll.style.height = "480px"
  scroll.style.overflow = "auto"
  document.body.append(scroll)
  FakeResizeObserver.reset()
  const restoreDom = installVirtualizerDom()
  const dispose = render(() => {
    const { rows: expandedRows, setTurnExpanded } = createExpandedTurnRows(() => parentSessionID)
    const keepMounted = createMemo(() => keepMountedRowIndices(rows.map((key) => ({ key })), expandedRows()))
    return createComponent(PlatformProvider, {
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
              nativeParser: async (markdown: string) => `<p>${markdown}</p>`,
              get children() {
                return createComponent(DataProvider, {
                  data: store as never,
                  directory: "/tmp",
                  get children() {
                    return createComponent(Virtualizer, {
                      data: rows,
                      itemSize: 480,
                      overscan: 0,
                      get keepMounted() {
                        return keepMounted()
                      },
                      children: (row: string) => {
                        if (row !== "t:0") {
                          const placeholder = document.createElement("div")
                          placeholder.setAttribute("data-row", row)
                          placeholder.textContent = row
                          return placeholder
                        }
                        return createComponent(InsightTurn, {
                          sessionID: parentSessionID,
                          messageID: parentUserID,
                          status: { type: "idle" } as never,
                          active: false,
                          mainSessionID: parentSessionID,
                          childSessionIDs: [childSessionID],
                          collapsibleDetails: true,
                          onExpandedChange: (expanded: boolean) => {
                            states.push(expanded)
                            setTurnExpanded("t:0", expanded)
                          },
                          onOpenResult: () => {},
                          onFormSubmit: () => {},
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
    })
      },
    })
  }, scroll)
  try {
    await Bun.sleep(0)
    FakeResizeObserver.flush(480)
    await Bun.sleep(0)
    const turnSelector = `[data-turn-id="${parentUserID}"]`
    expect(scroll.querySelector(turnSelector)).not.toBeNull()

    const details = scroll.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')
    expect(details).not.toBeNull()
    details!.click()
    await Bun.sleep(0)
    expect(states.at(-1)).toBe(true)
    const group = scroll.querySelector<HTMLButtonElement>("[data-tool-group-toggle]")
    expect(group).not.toBeNull()
    group!.click()
    expect(group!.getAttribute("aria-expanded")).toBe("true")

    scroll.scrollTop = 480 * 15
    scroll.dispatchEvent(new Event("scroll"))
    await Bun.sleep(0)
    // 主详情持续展开：滚动离屏后该轮次仍被保持挂载。
    expect(scroll.querySelector(turnSelector)).not.toBeNull()
    expect(scroll.querySelector('[data-turn-progress="toggle"]')?.getAttribute("aria-expanded")).toBe("true")

    scroll.scrollTop = 0
    scroll.dispatchEvent(new Event("scroll"))
    await Bun.sleep(0)
    expect(scroll.querySelector('[data-turn-progress="toggle"]')?.getAttribute("aria-expanded")).toBe("true")
    expect(scroll.querySelector("[data-tool-group-toggle]")?.getAttribute("aria-expanded")).toBe("true")

    scroll.querySelector<HTMLButtonElement>('[data-turn-progress="toggle"]')!.click()
    await Bun.sleep(0)
    expect(states.at(-1)).toBe(false)
    scroll.scrollTop = 480 * 15
    scroll.dispatchEvent(new Event("scroll"))
    await Bun.sleep(0)
    // 主详情收起后允许虚拟列表回收，不再因隐藏的工具分组选择而常驻。
    expect(scroll.querySelector(turnSelector)).toBeNull()
    expect(scroll.querySelector('[data-row="t:15"]')).not.toBeNull()

    scroll.scrollTop = 0
    scroll.dispatchEvent(new Event("scroll"))
    await Bun.sleep(0)
    expect(scroll.querySelector(turnSelector)).not.toBeNull()
    expect(scroll.querySelector('[data-turn-progress="toggle"]')?.getAttribute("aria-expanded")).toBe("false")
  } finally {
    dispose()
    scroll.remove()
    restoreDom()
  }
})


const ocrReply = [
  "图片中的文本如下：",
  "",
  "```",
  "生成出错",
  'Type validation failed: Value: {"text":"[DONE]","error_code":"InferHub.002002010.429"}',
  "```",
].join("\n")

function setAssistantText(data: TestData, messageID: string, text: string) {
  data.part[messageID] = [
    { id: `prt_text_${messageID}`, messageID, sessionID: parentSessionID, type: "text", text },
  ]
}

test("completed reply renders a trailing code block without a final newline", async () => {
  const data = makeTwoTurnData()
  setAssistantText(data, latestAssistantID, ocrReply)
  const mounted = mount("", { data, messageID: latestUserID })
  try {
    await Bun.sleep(10)
    const body = mounted.container.textContent ?? ""
    expect(body).toContain("图片中的文本如下：")
    expect(body).toContain("Type validation failed")
    expect(body).toContain("[DONE]")
    expect(body).toContain("InferHub.002002010.429")
    expect(mounted.container.querySelector(".error-card")).toBeNull()
    expect(mounted.container.querySelector('[role="alert"]')).toBeNull()
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("historical session keeps a trailing code block without regeneration", async () => {
  const data = makeTwoTurnData()
  setAssistantText(data, parentAssistantID, ocrReply)
  const mounted = mount("", { data, messageID: parentUserID })
  try {
    await Bun.sleep(10)
    const body = mounted.container.textContent ?? ""
    expect(body).toContain("图片中的文本如下：")
    expect(body).toContain("Type validation failed")
    expect(body).toContain("InferHub.002002010.429")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("reply copy includes the complete OCR code block", async () => {
  const data = makeTwoTurnData()
  setAssistantText(data, latestAssistantID, ocrReply)
  const mounted = mount("", { data, messageID: latestUserID })
  const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard")
  let copied = ""
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => { copied = text } },
  })
  try {
    await Bun.sleep(10)
    const button = mounted.container.querySelector<HTMLButtonElement>('button[aria-label="复制回复"]')
    expect(button).not.toBeNull()
    button!.click()
    await Bun.sleep(10)
    expect(copied).toBe(ocrReply)
  } finally {
    if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor)
    else delete (navigator as unknown as { clipboard?: unknown }).clipboard
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("branched session keeps a trailing code block", async () => {
  const data = makeTwoTurnData()
  const branchSessionID = "ses_branch_test"
  const branchUserID = "msg_branch_user_test"
  const branchAssistantID = "msg_branch_assistant_test"
  data.session_status[branchSessionID] = { type: "idle" }
  data.message[branchSessionID] = [
    { ...parentUser, id: branchUserID, sessionID: branchSessionID, time: { created: 30 } } as unknown as Message,
    {
      ...parentAssistant,
      id: branchAssistantID,
      sessionID: branchSessionID,
      parentID: branchUserID,
      time: { created: 31, completed: 32 },
      finish: "stop",
    } as unknown as Message,
  ]
  data.part[branchUserID] = [
    { id: "prt_branch_user", messageID: branchUserID, sessionID: branchSessionID, type: "text", text: "分支问题" },
  ]
  data.part[branchAssistantID] = [
    { id: "prt_branch_text", messageID: branchAssistantID, sessionID: branchSessionID, type: "text", text: ocrReply },
  ]
  const mounted = mount("", { data, messageID: parentUserID })
  try {
    mounted.setView({
      sessionID: branchSessionID,
      messageID: branchUserID,
      mainSessionID: branchSessionID,
      childSessionIDs: [],
    })
    await Bun.sleep(10)
    const body = mounted.container.textContent ?? ""
    expect(body).toContain("图片中的文本如下：")
    expect(body).toContain("Type validation failed")
    expect(body).toContain("InferHub.002002010.429")
  } finally {
    mounted.observer.disconnect()
    mounted.dispose()
    mounted.container.remove()
  }
})

test("U05 late workspace changes open once on the producing turn only", async () => {
  const topology = await import("@/components/agent-task-center/agent-topology")
  const opened: string[] = []
  const changes = (messageID: string, path: string, turn: number, present = true) => ({
    seq: turn * 10,
    turn,
    messageID,
    summary: { turn, cwd: "/tmp", files: [{ path, present, display: path, added: 0, deleted: 1 }], total: 1, added: 0, deleted: 1 },
  })
  const history = [changes(otherUserID, "previous.md", 1)]
  const runtime = spyOn(topology, "optionalRuntimeComposition").mockReturnValue({
    workspaceChanges: async () => ({ available: true, live: true, changes: history }),
  } as unknown as ReturnType<typeof topology.optionalRuntimeComposition>)
  const mounted = mount("", { data: makeParentToolData(), projectDir: "/tmp", onOpenLocalFile: (file) => opened.push(file) })
  try {
    await Bun.sleep(10)
    expect(mounted.container.textContent).not.toContain("previous.md")
    history.push(changes(parentUserID, "gone.md", 7, false))
    history.push(changes(parentUserID, "output/report.md", 8), changes(parentUserID, "output/report.md", 9))
    mounted.setStore("session_diff", parentSessionID, [{ file: "output/report.md" }])
    await Bun.sleep(20)
    const buttons = mounted.container.querySelectorAll<HTMLButtonElement>('button[title="/tmp/output/report.md"]')
    expect(buttons.length).toBe(1)
    buttons[0].click()
    expect(opened).toEqual(["/tmp/output/report.md"])
    expect(mounted.container.textContent).not.toContain("gone.md")
    expect(mounted.container.textContent).not.toContain("previous.md")
  } finally {
    runtime.mockRestore()
    mounted.dispose()
    mounted.container.remove()
  }
})
