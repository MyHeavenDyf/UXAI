import { expect, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { AssistantMessage, Message } from "@opencode-ai/sdk/v2"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "insight-turn-recovery-dom-test",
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

const { InsightTurn } = await import("./insight-turn")
const { DataProvider, DialogProvider, FileComponentProvider } = await import("@opencode-ai/ui/context")
const { LanguageProvider } = await import("@/context/language")
const { PlatformProvider } = await import("@/context/platform")
const { MarkedProvider } = await import("@opencode-ai/ui/context/marked")

const sessionID = "ses_parent"
const childSessionID = "ses_child"
// 合并后的消息按 time.created 排序以兼容 DSH UUID；夹具使用递增时间保持插入顺序。
let messageSeq = 0

const user = (id: string, session: string, text: string): Message => ({
  id,
  sessionID: session,
  role: "user",
  time: { created: ++messageSeq },
  agent: "octo_make",
  model: { providerID: "test", modelID: "test-model" },
})

const assistant = (id: string, parentID: string, session: string, parts: unknown[]): Message =>
  ({
    id,
    sessionID: session,
    role: "assistant",
    parentID,
    time: { created: ++messageSeq, completed: ++messageSeq },
    modelID: "test-model",
    providerID: "test",
    mode: "primary",
    agent: "octo_make",
    path: { cwd: "/tmp", root: "/tmp" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    finish: "stop",
    ...(parts.some((part) => (part as { summary?: boolean }).summary === true) ? { summary: true } : {}),
  }) as unknown as AssistantMessage

const text = (id: string, messageID: string, sessionID: string, value: string, extra?: Record<string, unknown>) => ({
  id,
  messageID,
  sessionID,
  type: "text" as const,
  text: value,
  ...extra,
})

function mount(input: {
  messages: Message[]
  parts: Record<string, unknown[]>
  rootID: string
  childSessionIDs?: string[]
}) {
  const container = document.createElement("div")
  document.body.append(container)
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
                get children() {
                  return createComponent(DataProvider, {
                    data: {
                      session: [],
                      session_status: { [sessionID]: { type: "idle" }, [childSessionID]: { type: "idle" } },
                      session_diff: {},
                      message: {
                        [sessionID]: input.messages.filter((message) => message.sessionID === sessionID),
                        [childSessionID]: input.messages.filter((message) => message.sessionID === childSessionID),
                      },
                      part: input.parts,
                    } as never,
                    directory: "/tmp",
                    get children() {
                      return createComponent(InsightTurn, {
                        sessionID,
                        messageID: input.rootID,
                        status: { type: "idle" },
                        active: false,
                        mainSessionID: sessionID,
                        childSessionIDs: input.childSessionIDs,
                        onOpenResult: () => {},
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
  return { container, dispose }
}

test("manual continue keeps the original and continued prose in one visible reply", () => {
  const messages: Message[] = [
    user("msg_root", sessionID, "写一份报告"),
    assistant("msg_a1", "msg_root", sessionID, [text("p1", "msg_a1", sessionID, "第1章\n第2章\n第3章\n第4章\n第5章")]),
    user("msg_continue", sessionID, ""),
    assistant("msg_a2", "msg_continue", sessionID, [text("p2", "msg_a2", sessionID, "第6章\n第7章\n第8章\n第9章\n第10章")]),
  ]
  const mounted = mount({
    messages,
    rootID: "msg_root",
    parts: {
      msg_root: [text("p_root", "msg_root", sessionID, "写一份报告")],
      msg_a1: [text("p1", "msg_a1", sessionID, "第1章\n第2章\n第3章\n第4章\n第5章")],
      msg_continue: [
        text("p_continue", "msg_continue", sessionID, "继续", {
          synthetic: true,
          metadata: { continue_recovery: true, recovery_root_user_message_id: "msg_root" },
        }),
      ],
      msg_a2: [text("p2", "msg_a2", sessionID, "第6章\n第7章\n第8章\n第9章\n第10章")],
    },
  })
  try {
    const body = mounted.container.textContent ?? ""
    for (const chapter of ["第1章", "第5章", "第6章", "第10章"]) expect(body).toContain(chapter)
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("two consecutive manual continuations keep all generated chapters", () => {
  const messages: Message[] = [
    user("msg_root", sessionID, "写一份报告"),
    assistant("msg_a1", "msg_root", sessionID, [text("p1", "msg_a1", sessionID, "第1章\n第2章\n第3章\n第4章\n第5章")]),
    user("msg_continue_1", sessionID, ""),
    assistant("msg_a2", "msg_continue_1", sessionID, [text("p2", "msg_a2", sessionID, "第6章\n第7章\n第8章")]),
    user("msg_continue_2", sessionID, ""),
    assistant("msg_a3", "msg_continue_2", sessionID, [text("p3", "msg_a3", sessionID, "第9章\n第10章")]),
  ]
  const mounted = mount({
    messages,
    rootID: "msg_root",
    parts: {
      msg_root: [text("p_root", "msg_root", sessionID, "写一份报告")],
      msg_a1: [text("p1", "msg_a1", sessionID, "第1章\n第2章\n第3章\n第4章\n第5章")],
      msg_continue_1: [
        text("p_continue_1", "msg_continue_1", sessionID, "继续", {
          synthetic: true,
          metadata: { continue_recovery: true, recovery_root_user_message_id: "msg_root" },
        }),
      ],
      msg_a2: [text("p2", "msg_a2", sessionID, "第6章\n第7章\n第8章")],
      msg_continue_2: [
        text("p_continue_2", "msg_continue_2", sessionID, "继续", {
          synthetic: true,
          metadata: { continue_recovery: true, recovery_root_user_message_id: "msg_root" },
        }),
      ],
      msg_a3: [text("p3", "msg_a3", sessionID, "第9章\n第10章")],
    },
  })
  try {
    const body = mounted.container.textContent ?? ""
    for (const chapter of ["第1章", "第5章", "第6章", "第8章", "第9章", "第10章"]) expect(body).toContain(chapter)
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("auto compaction summary stays hidden while post-compaction reply is visible", () => {
  const messages: Message[] = [
    user("msg_root", sessionID, "继续任务"),
    assistant("msg_before", "msg_root", sessionID, [text("p_before", "msg_before", sessionID, "压缩前正文")]),
    user("msg_compact", sessionID, ""),
    assistant("msg_summary", "msg_compact", sessionID, [
      { ...text("p_summary", "msg_summary", sessionID, "内部压缩摘要"), summary: true },
    ]),
    user("msg_continue", sessionID, ""),
    assistant("msg_after", "msg_continue", sessionID, [text("p_after", "msg_after", sessionID, "压缩后正文")]),
  ]
  const mounted = mount({
    messages,
    rootID: "msg_root",
    parts: {
      msg_root: [text("p_root", "msg_root", sessionID, "继续任务")],
      msg_before: [text("p_before", "msg_before", sessionID, "压缩前正文")],
      msg_compact: [{ id: "p_compact", messageID: "msg_compact", sessionID, type: "compaction", auto: true }],
      msg_summary: [{ ...text("p_summary", "msg_summary", sessionID, "内部压缩摘要"), summary: true }],
      msg_continue: [
        text("p_continue", "msg_continue", sessionID, "继续", {
          synthetic: true,
          metadata: { compaction_continue: true },
        }),
      ],
      msg_after: [text("p_after", "msg_after", sessionID, "压缩后正文")],
    },
  })
  try {
    const body = mounted.container.textContent ?? ""
    expect(body).toContain("压缩前正文")
    expect(body).toContain("压缩后正文")
    expect(body).not.toContain("内部压缩摘要")
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("auto compaction followed by an interrupted stream and manual continue keeps every body segment", () => {
  const messages: Message[] = [
    user("msg_root", sessionID, "继续任务"),
    assistant("msg_before", "msg_root", sessionID, [text("p_before", "msg_before", sessionID, "压缩前正文")]),
    user("msg_compact", sessionID, ""),
    assistant("msg_summary", "msg_compact", sessionID, [
      { ...text("p_summary", "msg_summary", sessionID, "内部压缩摘要"), summary: true },
    ]),
    user("msg_continue", sessionID, ""),
    assistant("msg_after", "msg_continue", sessionID, [text("p_after", "msg_after", sessionID, "压缩后正文")]),
    user("msg_recovery", sessionID, ""),
    assistant("msg_recovered", "msg_recovery", sessionID, [
      text("p_recovered", "msg_recovered", sessionID, "超时后续写正文"),
    ]),
  ]
  const mounted = mount({
    messages,
    rootID: "msg_root",
    parts: {
      msg_root: [text("p_root", "msg_root", sessionID, "继续任务")],
      msg_before: [text("p_before", "msg_before", sessionID, "压缩前正文")],
      msg_compact: [{ id: "p_compact", messageID: "msg_compact", sessionID, type: "compaction", auto: true }],
      msg_summary: [{ ...text("p_summary", "msg_summary", sessionID, "内部压缩摘要"), summary: true }],
      msg_continue: [
        text("p_continue", "msg_continue", sessionID, "继续", {
          synthetic: true,
          metadata: { compaction_continue: true },
        }),
      ],
      msg_after: [text("p_after", "msg_after", sessionID, "压缩后正文")],
      msg_recovery: [
        text("p_recovery", "msg_recovery", sessionID, "继续", {
          synthetic: true,
          metadata: { continue_recovery: true, recovery_root_user_message_id: "msg_root" },
        }),
      ],
      msg_recovered: [text("p_recovered", "msg_recovered", sessionID, "超时后续写正文")],
    },
  })
  try {
    const body = mounted.container.textContent ?? ""
    expect(body).toContain("压缩前正文")
    expect(body).toContain("压缩后正文")
    expect(body).toContain("超时后续写正文")
    expect(body).not.toContain("内部压缩摘要")
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})

test("child report stays expanded when the parent only has pre-dispatch narration or a trivial acknowledgement", () => {
  const taskInput = { description: "技术报告", prompt: "写完整报告", subagent_type: "octo_code" }
  const taskTool = (id: string, messageID: string) => ({
    id,
    messageID,
    sessionID,
    type: "tool" as const,
    tool: "task",
    callID: "call_task_1",
    state: {
      status: "completed" as const,
      input: taskInput,
      output: "<task_result>\n完整技术报告正文\n</task_result>",
      title: "技术报告",
      metadata: {
        sessionId: childSessionID,
        childMessageID: "msg_child_user",
        taskStatus: "complete",
        recoveryStatus: "complete",
      },
      time: { start: 1, end: 2 },
    },
  })
  const childReport = '完整技术报告正文 <artifact title="报告.html" type="html"><div>报告</div></artifact>'
  for (const finalText of ["", "已完成"]) {
    const parentAssistantID = "msg_parent_assistant"
    const messages: Message[] = [
      user("msg_root", sessionID, "生成技术报告"),
      assistant("msg_parent_assistant", "msg_root", sessionID, [
        text("p_narration", parentAssistantID, sessionID, "我将派发给子 Agent 进行详细分析。"),
        taskTool("p_task", parentAssistantID),
      ]),
      ...(finalText
        ? [assistant("msg_parent_final", "msg_root", sessionID, [text("p_final", "msg_parent_final", sessionID, finalText)])]
        : []),
      user("msg_child_user", childSessionID, "写完整报告"),
      assistant("msg_child_assistant", "msg_child_user", childSessionID, [
        text("p_child_report", "msg_child_assistant", childSessionID, childReport),
      ]),
    ]
    const mounted = mount({
      messages,
      rootID: "msg_root",
      childSessionIDs: [childSessionID],
      parts: {
        msg_root: [text("p_root", "msg_root", sessionID, "生成技术报告")],
        msg_parent_assistant: [
          text("p_narration", parentAssistantID, sessionID, "我将派发给子 Agent 进行详细分析。"),
          taskTool("p_task", parentAssistantID),
        ],
        ...(finalText
          ? { msg_parent_final: [text("p_final", "msg_parent_final", sessionID, finalText)] }
          : {}),
        msg_child_user: [
          text("p_child_user", "msg_child_user", childSessionID, "写完整报告", {
            metadata: { task_call_id: "call_task_1" },
          }),
        ],
        msg_child_assistant: [
          text("p_child_report", "msg_child_assistant", childSessionID, childReport),
        ],
      },
    })
    try {
      const body = mounted.container.textContent ?? ""
      expect(body).toContain("完整技术报告正文")
      expect(body).toContain("报告.html")
    } finally {
      mounted.dispose()
      mounted.container.remove()
    }
  }
})


test("collapsed child turn stays mounted so artifact auto-save and delivery effects still run", () => {
  const taskInput = { description: "技术报告", prompt: "写完整报告", subagent_type: "octo_code" }
  const parentAssistantID = "msg_parent_assistant"
  const childReport = "完整技术报告正文"
  const messages: Message[] = [
    user("msg_root", sessionID, "生成技术报告"),
    assistant(parentAssistantID, "msg_root", sessionID, [
      text("p_narration", parentAssistantID, sessionID, "我将派发给子 Agent 进行详细分析。"),
      {
        id: "p_task",
        messageID: parentAssistantID,
        sessionID,
        type: "tool",
        tool: "task",
        callID: "call_task_collapsed",
        state: {
          status: "completed",
          input: taskInput,
          output: "<task_result>\n完整技术报告正文\n</task_result>",
          title: "技术报告",
          metadata: {
            sessionId: childSessionID,
            childMessageID: "msg_child_user",
            taskStatus: "complete",
            recoveryStatus: "complete",
          },
          time: { start: 1, end: 2 },
        },
      },
    ]),
    assistant("msg_parent_final", "msg_root", sessionID, [
      text(
        "p_final",
        "msg_parent_final",
        sessionID,
        "综合结论：完整技术报告已完成，包含架构、风险和下一步计划。",
      ),
    ]),
    user("msg_child_user", childSessionID, "写完整报告"),
    assistant("msg_child_assistant", "msg_child_user", childSessionID, [
      text("p_child_report", "msg_child_assistant", childSessionID, childReport),
    ]),
  ]
  const mounted = mount({
    messages,
    rootID: "msg_root",
    childSessionIDs: [childSessionID],
    parts: {
      msg_root: [text("p_root", "msg_root", sessionID, "生成技术报告")],
      msg_parent_assistant: [
        text("p_narration", parentAssistantID, sessionID, "我将派发给子 Agent 进行详细分析。"),
        {
          id: "p_task",
          messageID: parentAssistantID,
          sessionID,
          type: "tool",
          tool: "task",
          callID: "call_task_collapsed",
          state: {
            status: "completed",
            input: taskInput,
            output: "<task_result>\n完整技术报告正文\n</task_result>",
            title: "技术报告",
            metadata: {
              sessionId: childSessionID,
              childMessageID: "msg_child_user",
              taskStatus: "complete",
              recoveryStatus: "complete",
            },
            time: { start: 1, end: 2 },
          },
        },
      ],
      msg_parent_final: [
        text(
          "p_final",
          "msg_parent_final",
          sessionID,
          "综合结论：完整技术报告已完成，包含架构、风险和下一步计划。",
        ),
      ],
      msg_child_user: [
        text("p_child_user", "msg_child_user", childSessionID, "写完整报告", {
          metadata: { task_call_id: "call_task_collapsed" },
        }),
      ],
      msg_child_assistant: [
        text("p_child_report", "msg_child_assistant", childSessionID, childReport),
      ],
    },
  })
  try {
    const turns = mounted.container.querySelectorAll(".octo-make-turn")
    expect(turns.length).toBeGreaterThan(1)
    expect(mounted.container.textContent ?? "").toContain("完整技术报告正文")
    let hidden = false
    for (let node = turns[1]?.parentElement; node && node !== mounted.container; node = node.parentElement) {
      if (node.style.display === "none") hidden = true
    }
    expect(hidden).toBe(false)
  } finally {
    mounted.dispose()
    mounted.container.remove()
  }
})
