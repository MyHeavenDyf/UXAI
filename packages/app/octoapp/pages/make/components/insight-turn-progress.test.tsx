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
  name: "insight-turn-progress-test",
  setup(build) {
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
      createComponent(DialogProvider, {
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
