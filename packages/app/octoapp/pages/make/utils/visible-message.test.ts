/**
 * InsightTurn 可见 user 消息判定(供 userMessages 过滤 / Fix 8 发送后自愈 / Fix 9 切换校验共用)
 * + 自动压缩回填轮判定(isHiddenCompactionTurn)
 * + task 子会话隐藏 prompt 判定(isHiddenTaskPromptMessage)。
 *
 * 运行: bun test --preload ./happydom.ts ./octoapp/pages/make/utils/visible-message.test.ts(在 packages/app 下)
 */
import { describe, expect, test } from "bun:test"
import type { Message, Part } from "@opencode-ai/sdk/v2/client"
import {
  collectAssistantTurnSegments,
  collectRecoveryReplyText,
  isContinueRecoveryTurn,
  isHiddenCompactionTurn,
  isHiddenTaskPromptMessage,
  isTaskChildAgent,
  isTrivialAcknowledgement,
  isVisibleUserMessage,
  joinRecoveryReplyTexts,
  logicalRootUserMessageID,
  selectLogicalUserMessages,
  type PartLike,
} from "./visible-message"

const sessionID = "ses_1"

const userMessage = (id: string): Message => ({
  id,
  sessionID,
  role: "user",
  time: { created: 1 },
  agent: "assistant",
  model: { providerID: "openai", modelID: "gpt" },
})

const assistantMessage = (id: string): Message => ({
  id,
  sessionID,
  role: "assistant",
  time: { created: 1 },
  parentID: "msg_0",
  modelID: "gpt",
  providerID: "openai",
  mode: "primary",
  agent: "assistant",
  path: { cwd: "/", root: "/" },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
})

const textPart = (id: string, messageID: string): Part => ({
  id,
  sessionID,
  messageID,
  type: "text",
  text: id,
})

const compactionPart = (id: string, messageID: string): Part => ({
  id,
  sessionID,
  messageID,
  type: "compaction",
  auto: true,
})

const filePart = (id: string, messageID: string): Part => ({
  id,
  sessionID,
  messageID,
  type: "file",
  mime: "image/png",
  url: "https://example.com/a.png",
})

describe("isVisibleUserMessage", () => {
  test("assistant 消息不可见", () => {
    expect(isVisibleUserMessage(assistantMessage("msg_1"), [textPart("prt_1", "msg_1")])).toBe(false)
  })

  test("user 消息 parts 为 undefined 不可见(SSE gap 丢 part 事件)", () => {
    expect(isVisibleUserMessage(userMessage("msg_1"), undefined)).toBe(false)
  })

  test("user 消息 parts 为空数组不可见", () => {
    expect(isVisibleUserMessage(userMessage("msg_1"), [])).toBe(false)
  })

  test("user 消息带 text part 可见", () => {
    expect(isVisibleUserMessage(userMessage("msg_1"), [textPart("prt_1", "msg_1")])).toBe(true)
  })

  test("user 消息带 file part 可见(纯附件消息)", () => {
    expect(isVisibleUserMessage(userMessage("msg_1"), [filePart("prt_1", "msg_1")])).toBe(true)
  })

  test("仅 compaction part 不可见(自动压缩)", () => {
    expect(isVisibleUserMessage(userMessage("msg_1"), [compactionPart("prt_1", "msg_1")])).toBe(false)
  })

  test("compaction + text part 可见(手动 /compact 回显)", () => {
    expect(
      isVisibleUserMessage(userMessage("msg_1"), [compactionPart("prt_1", "msg_1"), textPart("prt_2", "msg_1")]),
    ).toBe(true)
  })
})

describe("isHiddenCompactionTurn", () => {
  test("replay: text part 带 metadata.compaction_replay 判定为隐藏轮", () => {
    expect(
      isHiddenCompactionTurn([{ type: "text", text: "做个落地页", metadata: { compaction_replay: true } }]),
    ).toBe(true)
  })

  test("replay 轮同时带附件占位 part 也判定为隐藏轮", () => {
    expect(
      isHiddenCompactionTurn([
        { type: "text", text: "做个落地页", metadata: { compaction_replay: true } },
        { type: "text", text: "[Attached image/png: a.png]", synthetic: true, metadata: { compaction_replay: true } },
      ]),
    ).toBe(true)
  })

  test("continue: synthetic text 带 metadata.compaction_continue 判定为隐藏轮", () => {
    expect(
      isHiddenCompactionTurn([
        { type: "text", text: "Continue if you have next steps", synthetic: true, metadata: { compaction_continue: true } },
      ]),
    ).toBe(true)
  })

  test("session.continue 错误恢复:synthetic text 带 metadata.continue_recovery 判定为隐藏轮", () => {
    expect(
      isHiddenCompactionTurn([
        { type: "text", text: "上一轮生成因以下错误中断…", synthetic: true, metadata: { continue_recovery: true } },
      ]),
    ).toBe(true)
    // 非 synthetic 或无标记的同文文本不隐藏(用户手打这段话仍是正常轮)
    expect(isHiddenCompactionTurn([{ type: "text", text: "上一轮生成因以下错误中断…" }])).toBe(false)
    expect(
      isHiddenCompactionTurn([{ type: "text", text: "上一轮生成因以下错误中断…", synthetic: true }]),
    ).toBe(false)
  })

  test("isContinueRecoveryTurn 只认 continue_recovery 标记", () => {
    expect(isContinueRecoveryTurn([{ type: "text", text: "x", synthetic: true, metadata: { continue_recovery: true } }])).toBe(true)
    expect(
      isContinueRecoveryTurn([{ type: "text", text: "x", synthetic: true, metadata: { compaction_continue: true } }]),
    ).toBe(false)
    expect(isContinueRecoveryTurn([{ type: "text", text: "x" }])).toBe(false)
    expect(isContinueRecoveryTurn(undefined)).toBe(false)
  })

  test("普通消息不为隐藏轮", () => {
    expect(isHiddenCompactionTurn([{ type: "text", text: "hi" }])).toBe(false)
    expect(isHiddenCompactionTurn(undefined)).toBe(false)
    expect(isHiddenCompactionTurn([])).toBe(false)
  })

  test("含 compaction part 的消息优先走压缩 turn 逻辑,不在此隐藏", () => {
    expect(
      isHiddenCompactionTurn([
        { type: "compaction", auto: false },
        { type: "text", text: "/compact", synthetic: true, metadata: { compaction_continue: true } },
      ]),
    ).toBe(false)
  })

  test("synthetic 但无 compaction_continue 标记不为隐藏轮(手动 /compact 回显等)", () => {
    expect(isHiddenCompactionTurn([{ type: "text", text: "/compact", synthetic: true }])).toBe(false)
  })

  test("metadata 非对象或标记非 true 不判定为隐藏轮", () => {
    expect(isHiddenCompactionTurn([{ type: "text", text: "hi", metadata: null }])).toBe(false)
    expect(
      isHiddenCompactionTurn([{ type: "text", text: "hi", metadata: { compaction_replay: "true" } }]),
    ).toBe(false)
  })
})

describe("isHiddenTaskPromptMessage", () => {
  const childUser = (agent: string): Message =>
    ({ ...userMessage("msg_1"), sessionID: "ses_child", agent }) as Message
  const mainUser = (agent: string): Message => ({ ...userMessage("msg_1"), agent }) as Message

  test("octo_design/octo_code/plan 子会话消息是隐藏 task prompt", () => {
    for (const agent of ["octo_design", "octo_code", "plan"]) {
      expect(isHiddenTaskPromptMessage(childUser(agent), sessionID)).toBe(true)
    }
  })

  test("主会话消息不是隐藏 task prompt", () => {
    for (const agent of ["octo_design", "octo_code", "plan", "octo_make"]) {
      expect(isHiddenTaskPromptMessage(mainUser(agent), sessionID)).toBe(false)
    }
  })

  test("其他子代理(octo_make_plan/ict_pattern)的子会话消息不是隐藏 task prompt", () => {
    for (const agent of ["octo_make_plan", "ict_pattern"]) {
      expect(isHiddenTaskPromptMessage(childUser(agent), sessionID)).toBe(false)
    }
  })

  test("消息缺 sessionID 时按主会话处理,不是隐藏 task prompt", () => {
    const noSession = { ...userMessage("msg_1"), agent: "octo_design" } as Message
    delete (noSession as { sessionID?: string }).sessionID
    expect(isHiddenTaskPromptMessage(noSession, sessionID)).toBe(false)
  })

  test("主会话 id 为空时恒为 false", () => {
    expect(isHiddenTaskPromptMessage(childUser("octo_design"), undefined)).toBe(false)
  })
})

describe("isTaskChildAgent", () => {
  test("only task-dispatched agents are treated as task children", () => {
    expect(isTaskChildAgent("octo_design")).toBe(true)
    expect(isTaskChildAgent("octo_code")).toBe(true)
    expect(isTaskChildAgent("plan")).toBe(true)
    expect(isTaskChildAgent("octo_make_plan")).toBe(false)
    expect(isTaskChildAgent("ict_pattern")).toBe(false)
    expect(isTaskChildAgent(undefined)).toBe(false)
  })
})

describe("selectLogicalUserMessages", () => {
  const continuation = (id: string, messageID: string, root?: string): PartLike => ({
    ...textPart(id, messageID),
    synthetic: true,
    metadata: { continue_recovery: true, ...(root ? { recovery_root_user_message_id: root } : {}) },
  })

  test("merges continuation messages into the previous real user turn", () => {
    const messages = [userMessage("msg_1"), userMessage("msg_2"), userMessage("msg_3")]
    const parts: Record<string, PartLike[]> = {
      msg_1: [textPart("prt_1", "msg_1")],
      msg_2: [continuation("prt_2", "msg_2", "msg_1")],
      msg_3: [textPart("prt_3", "msg_3")],
    }
    expect(
      selectLogicalUserMessages(messages, (id) => parts[id]).map((message) => message.id),
    ).toEqual(["msg_1", "msg_3"])
  })

  test("keeps a leading continuation when there is no earlier turn", () => {
    const messages = [userMessage("msg_1")]
    const parts: Record<string, PartLike[]> = { msg_1: [continuation("prt_1", "msg_1")] }
    expect(selectLogicalUserMessages(messages, (id) => parts[id]).map((message) => message.id)).toEqual([
      "msg_1",
    ])
  })
})

describe("logicalRootUserMessageID", () => {
  const continuation = (id: string, messageID: string, root?: string): PartLike => ({
    ...textPart(id, messageID),
    synthetic: true,
    metadata: { continue_recovery: true, ...(root ? { recovery_root_user_message_id: root } : {}) },
  })

  test("follows explicit continue root and compaction continuation to the original turn", () => {
    const messages = [userMessage("msg_1"), userMessage("msg_2"), userMessage("msg_3")]
    const parts: Record<string, PartLike[]> = {
      msg_1: [textPart("prt_1", "msg_1")],
      msg_2: [continuation("prt_2", "msg_2", "msg_1")],
      msg_3: [
        {
          ...textPart("prt_3", "msg_3"),
          synthetic: true,
          metadata: { compaction_continue: true },
        },
      ],
    }
    expect(logicalRootUserMessageID(messages, (id) => parts[id], "msg_2")).toBe("msg_1")
    expect(logicalRootUserMessageID(messages, (id) => parts[id], "msg_3")).toBe("msg_1")
    expect(logicalRootUserMessageID(messages, (id) => parts[id], "msg_1")).toBe("msg_1")
  })
})


describe("自动压缩逻辑轮次", () => {
  test("自动压缩 user 消息属于续跑轮次，手动 /compact 仍为独立轮次", () => {
    expect(isHiddenCompactionTurn([{ type: "compaction", auto: true }])).toBe(true)
    expect(isHiddenCompactionTurn([{ type: "compaction", auto: false }])).toBe(false)
    expect(isHiddenCompactionTurn([{ type: "compaction", auto: false }, { type: "text", text: "/compact" }])).toBe(false)
  })

  test("自动压缩与 compaction_continue 归属原始真实用户轮次", () => {
    const messages = [
      userMessage("msg_1"),
      userMessage("msg_2"),
      userMessage("msg_3"),
      userMessage("msg_4"),
    ]
    const parts: Record<string, PartLike[]> = {
      msg_1: [textPart("prt_1", "msg_1")],
      msg_2: [{ type: "compaction", auto: true }],
      msg_3: [{ ...textPart("prt_3", "msg_3"), synthetic: true, metadata: { compaction_continue: true } }],
      msg_4: [textPart("prt_4", "msg_4")],
    }
    expect(
      selectLogicalUserMessages(messages, (id) => parts[id]).map((message) => message.id),
    ).toEqual(["msg_1", "msg_4"])
    expect(logicalRootUserMessageID(messages, (id) => parts[id], "msg_2")).toBe("msg_1")
    expect(logicalRootUserMessageID(messages, (id) => parts[id], "msg_3")).toBe("msg_1")
  })
})

describe("恢复段正文收集", () => {
  const assistantWith = (id: string, summary = false): Message =>
    ({ ...assistantMessage(id), ...(summary ? { summary: true } : {}) }) as Message

  test("手动继续生成保留前后正文，并排除工具调用前过程说明", () => {
    const messages = [
      userMessage("msg_root"),
      assistantWith("msg_a1"),
      assistantWith("msg_a2"),
      userMessage("msg_continue"),
      assistantWith("msg_a3"),
    ]
    const parts: Record<string, PartLike[]> = {
      msg_root: [textPart("prt_root", "msg_root")],
      msg_a1: [
        { type: "text", text: "我将派发给子 Agent 进行分析。" },
        { type: "tool", tool: "task" },
      ],
      msg_a2: [{ type: "text", text: "第1章\n第2章\n第3章\n第4章\n第5章" }],
      msg_continue: [
        {
          ...textPart("prt_continue", "msg_continue"),
          synthetic: true,
          metadata: { continue_recovery: true, recovery_root_user_message_id: "msg_root" },
        },
      ],
      msg_a3: [{ type: "text", text: "第6章\n第7章\n第8章\n第9章\n第10章" }],
    }
    const segments = collectAssistantTurnSegments(messages, (id) => parts[id], "msg_root")
    expect(segments.map((segment) => segment.map((message) => message.id))).toEqual([
      ["msg_a1", "msg_a2"],
      ["msg_a3"],
    ])
    expect(collectRecoveryReplyText(segments, (id) => parts[id])).toBe(
      "第1章\n第2章\n第3章\n第4章\n第5章\n\n第6章\n第7章\n第8章\n第9章\n第10章",
    )
  })

  test("自动压缩摘要不进入最终正文，压缩后回复正常收集", () => {
    const messages = [
      userMessage("msg_root"),
      assistantWith("msg_before"),
      userMessage("msg_compact"),
      assistantWith("msg_summary", true),
      userMessage("msg_continue"),
      assistantWith("msg_after"),
    ]
    const parts: Record<string, PartLike[]> = {
      msg_root: [textPart("prt_root", "msg_root")],
      msg_before: [{ type: "text", text: "压缩前正文" }],
      msg_compact: [{ type: "compaction", auto: true }],
      msg_summary: [{ type: "text", text: "内部压缩摘要" }],
      msg_continue: [
        {
          ...textPart("prt_continue", "msg_continue"),
          synthetic: true,
          metadata: { compaction_continue: true },
        },
      ],
      msg_after: [{ type: "text", text: "压缩后正文" }],
    }
    const segments = collectAssistantTurnSegments(messages, (id) => parts[id], "msg_root")
    expect(collectRecoveryReplyText(segments, (id) => parts[id])).toBe("压缩前正文压缩后正文")
  })

  test("自动续写已追加到原 text part 时不重复拼接", () => {
    const messages = [userMessage("msg_root"), assistantWith("msg_a1")]
    const parts: Record<string, PartLike[]> = {
      msg_root: [textPart("prt_root", "msg_root")],
      msg_a1: [{ type: "text", text: "第1章\n第2章\n第3章" }],
    }
    const segments = collectAssistantTurnSegments(messages, (id) => parts[id], "msg_root")
    expect(collectRecoveryReplyText(segments, (id) => parts[id])).toBe("第1章\n第2章\n第3章")
  })

  test("工具后的自动续写正文正常展示，工具前过程说明不进入最终正文", () => {
    const messages = [userMessage("msg_root"), assistantWith("msg_a1")]
    const parts: Record<string, PartLike[]> = {
      msg_root: [textPart("prt_root", "msg_root")],
      msg_a1: [
        { type: "text", text: "我先查询一下。" },
        { type: "tool", tool: "read", state: { status: "completed" } },
        { type: "text", text: "答案是42。" },
      ],
    }
    const segments = collectAssistantTurnSegments(messages, (id) => parts[id], "msg_root")
    expect(collectRecoveryReplyText(segments, (id) => parts[id])).toBe("答案是42。")
  })

  test("任意字符位置断流保持数字、代码、URL、JSON、表格与中文原文", () => {
    const samples = [
      "总金额为 12345 元。",
      "const text = 'hello world'\nconst count = 123",
      "Vue3 的响应式系统主要依赖于 Proxy 实现。",
      "https://example.com/path?x=123&y=abc",
      '{"value":123,"label":"hello"}',
      "| 名称 | 数值 |\n| --- | --- |\n| A | 1 |",
      "第一段。\n\n第二段。",
      "```ts\nconst value = 1\n```",
    ]
    for (const sample of samples) {
      for (let index = 1; index < sample.length; index++) {
        expect(joinRecoveryReplyTexts([sample.slice(0, index), sample.slice(index)])).toBe(sample)
      }
    }
  })

  test("短重叠按连续性去重，不插入空行", () => {
    expect(joinRecoveryReplyTexts(["总金额为 12", "12345 元"])).toBe("总金额为 12345 元")
    expect(joinRecoveryReplyTexts(["const text = 'hello", "hello world'"])).toBe("const text = 'hello world'")
    expect(joinRecoveryReplyTexts(["Vue3 的响应式系统主要依赖于", "依赖于Proxy 实现。"])).toBe(
      "Vue3 的响应式系统主要依赖于Proxy 实现。",
    )
    expect(joinRecoveryReplyTexts(["https://example.com/path", "path?x=123"])).toBe(
      "https://example.com/path?x=123",
    )
  })

  test("无重叠断流默认保持字符边界，不再强制插入空行", () => {
    expect(joinRecoveryReplyTexts(["总金额为 12", "345 元"])).toBe("总金额为 12345 元")
    expect(joinRecoveryReplyTexts(["const text = 'hello", "world'"])).toBe("const text = 'helloworld'")
    expect(joinRecoveryReplyTexts(["Vue3 的响应式系统主要依赖于", "Proxy 实现。"])).toBe(
      "Vue3 的响应式系统主要依赖于Proxy 实现。",
    )
    expect(joinRecoveryReplyTexts(["第一段", "第二段"])).toBe("第一段第二段")
  })

  test("仅在明确 Markdown 块级结构或章节边界补分隔", () => {
    expect(joinRecoveryReplyTexts(["第一段", "## 第二段"])).toBe("第一段\n\n## 第二段")
    expect(joinRecoveryReplyTexts(["第一段", "```ts\nconst x = 1\n```"])).toBe(
      "第一段\n\n```ts\nconst x = 1\n```",
    )
    expect(joinRecoveryReplyTexts(["- 第一项", "- 第二项"])).toBe("- 第一项\n- 第二项")
    expect(joinRecoveryReplyTexts(["| a | b |", "| c | d |"])).toBe("| a | b |\n| c | d |")
    expect(joinRecoveryReplyTexts(["第一段", "第6章\n第六段"])).toBe("第一段\n\n第6章\n第六段")
    expect(joinRecoveryReplyTexts(["```ts\nconst x = 1", "2\n```"])).toBe("```ts\nconst x = 12\n```")
    expect(joinRecoveryReplyTexts(["```ts\nconst x = 1", "```"])).toBe("```ts\nconst x = 1\n```")
  })

  test("拼接时避免整段重复并保留已有换行", () => {
    expect(joinRecoveryReplyTexts(["第一段", "第一段"])).toBe("第一段")
    expect(joinRecoveryReplyTexts(["第一段\n", "第二段"])).toBe("第一段\n第二段")
    expect(joinRecoveryReplyTexts(["第一段", "\n第二段"])).toBe("第一段\n第二段")
  })

  test("简单确认不视为有效最终总结", () => {
    expect(isTrivialAcknowledgement("已完成")).toBe(true)
    expect(isTrivialAcknowledgement("已完成。")).toBe(true)
    expect(isTrivialAcknowledgement("已完成，报告已生成。")).toBe(true)
    expect(isTrivialAcknowledgement("报告已生成，包含完整技术方案与风险分析。")).toBe(false)
    expect(isTrivialAcknowledgement("")).toBe(true)
  })
})
