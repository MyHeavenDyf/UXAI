// 思考把输出额度用完（finish=length、零输出）时不该静悄悄结束会话（12-21 实测）
import { describe, expect, test } from "bun:test"
import { thinkingBurnedBudget, thinkingBudgetRetries } from "../../src/session/overflow"
import type { MessageV2 } from "../../src/session/message-v2"

const assistant = (created: number, finish: string, parts: { type: string }[]) =>
  ({ info: { id: `a${created}`, role: "assistant", time: { created }, finish }, parts }) as unknown as MessageV2.WithParts
const user = (created: number) => ({ info: { id: `u${created}`, role: "user", time: { created } }, parts: [] }) as unknown as MessageV2.WithParts

describe("thinkingBurnedBudget", () => {
  test("length 且只有 reasoning / step 部件 → 是", () => {
    expect(thinkingBurnedBudget(assistant(1, "length", [{ type: "reasoning" }, { type: "step-start" }, { type: "step-finish" }]))).toBe(true)
  })
  test("length 但有文字或工具调用（正常的输出截断）→ 不是", () => {
    expect(thinkingBurnedBudget(assistant(1, "length", [{ type: "reasoning" }, { type: "text" }]))).toBe(false)
    expect(thinkingBurnedBudget(assistant(1, "length", [{ type: "tool" }]))).toBe(false)
  })
  test("其他结束原因、用户消息、空 → 不是", () => {
    expect(thinkingBurnedBudget(assistant(1, "stop", [{ type: "reasoning" }]))).toBe(false)
    expect(thinkingBurnedBudget(user(1))).toBe(false)
    expect(thinkingBurnedBudget(undefined)).toBe(false)
  })
})

describe("thinkingBudgetRetries", () => {
  test("只数最后一条用户消息之后的", () => {
    const u = user(100)
    const msgs = [user(10), assistant(20, "length", [{ type: "reasoning" }]), u, assistant(110, "tool-calls", [{ type: "tool" }]), assistant(120, "length", [{ type: "reasoning" }])]
    expect(thinkingBudgetRetries(msgs, u.info as MessageV2.User)).toBe(1)
  })
})
