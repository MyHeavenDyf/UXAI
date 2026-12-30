/**
 * 个人助手回复推送文本提取测试（extractReplyText / isTurnAborted）。
 *
 * 覆盖：轮次边界（最后一条 user 消息之后）、多 assistant 消息聚合、最后一个非
 * synthetic/ignored text part 选取、<artifact> 块剥离、aborted 判定。
 *
 * 运行: bunx --bun bun@1.3.13 test --preload ./happydom.ts ./octoapp/pages/make/utils/reply-text.test.ts（在 packages/app 下）
 */
import { describe, expect, test } from "bun:test"
import { extractReplyText, isTurnAborted, type ReplyPartLike } from "./reply-text"

const msg = (id: string, role: string, error?: unknown) => ({ id, role, error })
const partsOf =
  (store: Record<string, ReplyPartLike[]>) =>
  (messageID: string): ReplyPartLike[] =>
    store[messageID] ?? []

describe("isTurnAborted（中断轮判定——轮次作用域：仅最后一条 user 之后）", () => {
  test("MessageAbortedError → true；其他错误/无错误 → false", () => {
    expect(isTurnAborted([msg("m1", "assistant", { name: "MessageAbortedError" })])).toBe(true)
    expect(isTurnAborted([msg("m1", "assistant", { name: "OtherError" })])).toBe(false)
    expect(isTurnAborted([msg("m1", "assistant")])).toBe(false)
  })

  test("回归：历史轮中断不毒化后续轮——abort 在更早轮，新 user 之后正常回复 → false", () => {
    expect(
      isTurnAborted([
        msg("u1", "user"),
        msg("a1", "assistant", { name: "MessageAbortedError" }), // 被中断的历史轮
        msg("u2", "user"),
        msg("a2", "assistant"), // 本轮正常完成
      ]),
    ).toBe(false)
  })

  test("本轮中断（abort 在最后一条 user 之后）→ true", () => {
    expect(
      isTurnAborted([
        msg("u1", "user"),
        msg("a1", "assistant", { name: "MessageAbortedError" }), // 本轮被中断
      ]),
    ).toBe(true)
  })

  test("多轮历史：最后一条 user 之前的任何 abort 都不影响本轮", () => {
    expect(
      isTurnAborted([
        msg("u1", "user"),
        msg("a1", "assistant", { name: "MessageAbortedError" }),
        msg("u2", "user"),
        msg("a2", "assistant", { name: "MessageAbortedError" }), // 又一轮中断
        msg("u3", "user"),
        msg("a3", "assistant"),
      ]),
    ).toBe(false)
  })

  test("中断后未续聊（abort 是最新一轮）→ true", () => {
    expect(
      isTurnAborted([
        msg("u1", "user"),
        msg("a1", "assistant"),
        msg("u2", "user"),
        msg("a2", "assistant", { name: "MessageAbortedError" }),
      ]),
    ).toBe(true)
  })
})

describe("extractReplyText（一轮回复最终文本提取）", () => {
  test("基础：最后一条 user 之后的 assistant 消息，取最后一个 text part", () => {
    const messages = [
      msg("u1", "user"),
      msg("a1", "assistant"),
      msg("u2", "user"),
      msg("a2", "assistant"),
      msg("a3", "assistant"),
    ]
    const store: Record<string, ReplyPartLike[]> = {
      a1: [{ type: "text", text: "旧一轮的回复" }],
      a2: [{ type: "reasoning", text: "思考过程不该出现" }, { type: "text", text: "前半" }],
      a3: [{ type: "text", text: "本轮最终回复" }],
    }
    expect(extractReplyText(messages, partsOf(store))).toBe("本轮最终回复")
  })

  test("synthetic / ignored / 空 text part 被跳过（sendMessage 注入的 manifest 不回显）", () => {
    const messages = [msg("u1", "user"), msg("a1", "assistant"), msg("a2", "assistant")]
    const store: Record<string, ReplyPartLike[]> = {
      a1: [{ type: "text", text: "[Artifact Folder] xxx" }],
      a2: [
        { type: "text", text: "真实回复", synthetic: false },
      ],
    }
    expect(extractReplyText(messages, partsOf(store))).toBe("真实回复")
  })

  test("synthetic 标记过滤：最后一个 text part 是 synthetic 时回退取前一个真实 part", () => {
    const messages = [msg("u1", "user"), msg("a1", "assistant")]
    const store: Record<string, ReplyPartLike[]> = {
      a1: [
        { type: "text", text: "真实回复" },
        { type: "text", text: "[附件] 附件清单", synthetic: true },
        { type: "text", text: "hidden", ignored: true },
      ],
    }
    expect(extractReplyText(messages, partsOf(store))).toBe("真实回复")
  })

  test("<artifact> 块被剥离（前后 prose 保留）", () => {
    const raw = '页面做好了。\n<artifact identifier="x1" type="text/html" title="落地页">\n<html>...</html>\n</artifact>\n请查看。'
    const messages = [msg("u1", "user"), msg("a1", "assistant")]
    const store: Record<string, ReplyPartLike[]> = { a1: [{ type: "text", text: raw }] }
    const result = extractReplyText(messages, partsOf(store))
    expect(result).toContain("页面做好了。")
    expect(result).toContain("请查看。")
    expect(result).not.toContain("<html>")
    expect(result).not.toContain("artifact")
  })

  test("末尾无换行的完整代码块不会丢失", () => {
    const raw = [
      "图片中的文本如下：",
      "",
      "```",
      "生成出错",
      'Type validation failed: Value: {"text":"[DONE]","error_code":"InferHub.002002010.429"}',
      "```",
    ].join("\n")
    const messages = [msg("u1", "user"), msg("a1", "assistant")]
    const store: Record<string, ReplyPartLike[]> = { a1: [{ type: "text", text: raw }] }
    expect(extractReplyText(messages, partsOf(store))).toBe(raw)
  })

  test("无 user 消息 → 全部消息视为本轮（纯 assistant 列表）", () => {
    const messages = [msg("a1", "assistant")]
    const store: Record<string, ReplyPartLike[]> = { a1: [{ type: "text", text: "回复" }] }
    expect(extractReplyText(messages, partsOf(store))).toBe("回复")
  })

  test("无有效 text part（只有 reasoning/artifact）→ 空串", () => {
    const messages = [msg("u1", "user"), msg("a1", "assistant")]
    const store: Record<string, ReplyPartLike[]> = {
      a1: [{ type: "reasoning", text: "思考" }, { type: "tool", tool: "write" }],
    }
    expect(extractReplyText(messages, partsOf(store))).toBe("")
  })
})
