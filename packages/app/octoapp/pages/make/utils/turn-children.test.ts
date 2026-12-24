/**
 * 子代理结论收集纯函数测试(collectChildConclusions)。
 *
 * 运行: bunx --bun bun@1.3.13 test --preload ./happydom.ts ./octoapp/pages/make/utils/turn-children.test.ts（在 packages/app 下）
 */
import { describe, expect, test } from "bun:test"
import { collectChildConclusions, type TurnMessageLike, type TurnSessionLike } from "./turn-children"

const session = (id: string, parentID?: string | null): TurnSessionLike => ({ id, parentID: parentID ?? null })
const userMsg = (id: string, created: number): TurnMessageLike => ({ id, role: "user", time: { created } })
const assistantMsg = (id: string, completed: number): TurnMessageLike => ({ id, role: "assistant", time: { completed } })

const partsOf = (store: Record<string, Array<{ type: string; text?: string; synthetic?: boolean }>>) => (mid: string) => store[mid]

describe("collectChildConclusions（本轮子代理结论收集）", () => {
  test("本轮出结论的后代:按完成时间升序返回文本;孙代包含,非后代排除", () => {
    const sessions = [
      session("main"),
      session("child_a", "main"),   // 本轮:t=200 完成
      session("child_b", "main"),   // 本轮:t=100 完成 → 应排前
      session("grandchild", "child_b"), // 本轮:t=150 完成(孙代,经 child_b 链可达)
      session("other"),            // 顶层无关会话
      session("other_child", "other"),
    ]
    const messages: Record<string, TurnMessageLike[]> = {
      main: [userMsg("u1", 50), assistantMsg("a1", 80)],
      child_a: [userMsg("ca_u", 60), assistantMsg("ca_a", 200)],
      child_b: [userMsg("cb_u", 60), assistantMsg("cb_a", 100)],
      grandchild: [userMsg("gc_u", 70), assistantMsg("gc_a", 150)],
      other: [userMsg("o_u", 60), assistantMsg("o_a", 90)],
    }
    const parts = partsOf({
      ca_a: [{ type: "text", text: "结论A" }],
      cb_a: [{ type: "text", text: "结论B" }],
      gc_a: [{ type: "text", text: "孙代结论" }],
      o_a: [{ type: "text", text: "无关" }],
    })
    const { conclusions, missingMessages } = collectChildConclusions({
      sessions,
      messagesOf: (sid) => messages[sid],
      partsOf: parts,
      mainSessionID: "main",
    })
    expect(missingMessages).toEqual([])
    expect(conclusions.map((c) => c.text)).toEqual(["结论B", "孙代结论", "结论A"])
    expect(conclusions.map((c) => c.sessionID)).toEqual(["child_b", "grandchild", "child_a"])
  })

  test("上轮的子会话(完成时间早于本轮 user 起点)不推", () => {
    const sessions = [session("main"), session("old_child", "main"), session("new_child", "main")]
    const messages: Record<string, TurnMessageLike[]> = {
      main: [userMsg("u1", 1000), assistantMsg("a1", 1100)],
      old_child: [userMsg("oc_u", 10), assistantMsg("oc_a", 20)],   // 完成于上轮
      new_child: [userMsg("nc_u", 1010), assistantMsg("nc_a", 1050)],
    }
    const parts = partsOf({
      oc_a: [{ type: "text", text: "旧结论" }],
      nc_a: [{ type: "text", text: "新结论" }],
    })
    const { conclusions } = collectChildConclusions({ sessions, messagesOf: (sid) => messages[sid], partsOf: parts, mainSessionID: "main" })
    expect(conclusions.map((c) => c.text)).toEqual(["新结论"])
  })

  test("消息缺失的后代进 missingMessages(不在本轮完成与否未知);空文本/无完成时间跳过", () => {
    const sessions = [
      session("main"),
      session("missing_child", "main"),   // 无消息 → missing
      session("empty_child", "main"),     // 本轮完成但无文本 → 跳过
      session("running_child", "main"),    // assistant 无 completed → 跳过
    ]
    const messages: Record<string, TurnMessageLike[]> = {
      main: [userMsg("u1", 50)],
      empty_child: [userMsg("e_u", 60), assistantMsg("e_a", 100)],
      running_child: [userMsg("r_u", 60), { id: "r_a", role: "assistant" }],
    }
    const parts = partsOf({ e_a: [{ type: "reasoning", text: "只有思考" }] })
    const { conclusions, missingMessages } = collectChildConclusions({
      sessions,
      messagesOf: (sid) => messages[sid],
      partsOf: parts,
      mainSessionID: "main",
    })
    expect(conclusions).toEqual([])
    expect(missingMessages).toEqual(["missing_child"])
  })

  test("主会话无 user 消息(轮起点 0)→ 时间窗全量放宽,所有完成过的后代都收", () => {
    const sessions = [session("main"), session("c1", "main")]
    const messages: Record<string, TurnMessageLike[]> = {
      main: [assistantMsg("a1", 10)],
      c1: [userMsg("c_u", 5), assistantMsg("c_a", 8)],
    }
    const parts = partsOf({ c_a: [{ type: "text", text: "结论" }] })
    const { conclusions } = collectChildConclusions({ sessions, messagesOf: (sid) => messages[sid], partsOf: parts, mainSessionID: "main" })
    expect(conclusions.map((c) => c.text)).toEqual(["结论"])
  })
})
