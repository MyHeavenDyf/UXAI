// 压缩后不应拿压缩前那条助手消息的用量再判断溢出（12-21 实测：压缩完立刻又压缩一次，第二次只压掉几十个 token）
import { describe, expect, test } from "bun:test"
import { measuredBeforeCompaction } from "../../src/session/overflow"
import type { MessageV2 } from "../../src/session/message-v2"

const assistant = (id: string, created: number, extra: Partial<MessageV2.Assistant> = {}) =>
  ({ info: { id, role: "assistant", time: { created }, ...extra }, parts: [] }) as unknown as MessageV2.WithParts
const user = (id: string, created: number) => ({ info: { id, role: "user", time: { created } }, parts: [] }) as unknown as MessageV2.WithParts

describe("measuredBeforeCompaction", () => {
  test("压缩后重排的历史里，尾部的旧助手消息算「压缩前量的」", () => {
    const old = assistant("a1", 100)
    // 重排后的顺序：压缩请求、摘要、保留的尾部
    const msgs = [user("u-compact", 200), assistant("s1", 210, { summary: true }), user("u1", 50), old]
    expect(measuredBeforeCompaction(old.info as MessageV2.Assistant, msgs)).toBe(true)
  })
  test("压缩之后新产生的助手消息照常判断", () => {
    const fresh = assistant("a2", 300)
    const msgs = [user("u-compact", 200), assistant("s1", 210, { summary: true }), user("u2", 290), fresh]
    expect(measuredBeforeCompaction(fresh.info as MessageV2.Assistant, msgs)).toBe(false)
  })
  test("没压缩过、没有已完成的助手消息：不跳过", () => {
    const a = assistant("a1", 100)
    expect(measuredBeforeCompaction(a.info as MessageV2.Assistant, [user("u1", 50), a])).toBe(false)
    expect(measuredBeforeCompaction(undefined, [user("u1", 50)])).toBe(false)
  })
})
