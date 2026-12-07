/**
 * 个人助手 WS 协议纯函数测试。
 *
 * 运行: bunx --bun bun@1.3.13 test --preload ./happydom.ts ./octoapp/utils/personal-assistant.test.ts（在 packages/app 下）
 */
import { describe, expect, test } from "bun:test"
import {
  ASSISTANT_SEND_TEXT_MAX,
  assistantWsUrl,
  buildInitFrame,
  buildPingFrame,
  buildSendFrame,
  classifyInitResult,
  classifySendResult,
  currentAccount,
  splitSendText,
} from "./personal-assistant"

describe("assistantWsUrl（WS 地址：account 拼接 + 编码）", () => {
  test("普通 account 原样拼接", () => {
    expect(assistantWsUrl("user01")).toBe("ws://10.68.114.211:3211/ws?account=user01")
  })

  test("特殊字符 encodeURIComponent", () => {
    expect(assistantWsUrl("a b")).toBe("ws://10.68.114.211:3211/ws?account=a%20b")
  })
})

describe("splitSendText（send 帧 text 拆分 ≤4000）", () => {
  test("短文本原样返回；空文本不产生空帧", () => {
    expect(splitSendText("hello")).toEqual(["hello"])
    expect(splitSendText("")).toEqual([])
  })

  test("超长文本按上限拆分，拼接无损", () => {
    const text = "a".repeat(9000)
    const chunks = splitSendText(text)
    expect(chunks.length).toBe(3)
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(ASSISTANT_SEND_TEXT_MAX)
    expect(chunks.join("")).toBe(text)
  })

  test("UTF-16 代理对不在中间截断（emoji / 扩展字符无乱码）", () => {
    const emoji = "😀".repeat(2001) // length = 4002
    const chunks = splitSendText(emoji)
    for (const chunk of chunks) expect(chunk.length % 2).toBe(0)
    expect(chunks.join("")).toBe(emoji)
  })

  test("自定义上限拆分", () => {
    expect(splitSendText("abcdef", 4)).toEqual(["abcd", "ef"])
  })
})

describe("帧构造（上行 action 帧）", () => {
  test("init 帧：action + account + mac", () => {
    expect(buildInitFrame("user01", "01:23:45:67:89:ab")).toEqual({
      action: "init",
      account: "user01",
      mac: "01:23:45:67:89:ab",
    })
  })

  test("send 帧：action + account + ctx 原样 + text", () => {
    const ctx = { sessionId: "s1", sessionTitle: "落地页", agent: "octo_make", project: "P", version: "V1", folder: "/d" }
    expect(buildSendFrame("user01", ctx, "回复文本")).toEqual({
      action: "send",
      account: "user01",
      ctx,
      text: "回复文本",
    })
  })

  test("ping 帧", () => {
    expect(buildPingFrame()).toEqual({ action: "ping" })
  })
})

describe("classifyInitResult（init_result 分类）", () => {
  test("ready / pending(webUrl) / expired", () => {
    expect(classifyInitResult({ type: "init_result", status: "ready", assistant: "a1" })).toEqual({ kind: "ready" })
    expect(classifyInitResult({ type: "init_result", status: "pending", webUrl: "https://auth/x" })).toEqual({
      kind: "pending",
      webUrl: "https://auth/x",
    })
    expect(classifyInitResult({ type: "init_result", status: "expired" })).toEqual({ kind: "expired" })
  })

  test("error 帧优先于 status（INVALID_PARAMS / 502 等错误码透出）", () => {
    expect(classifyInitResult({ type: "init_result", error: "INVALID_PARAMS", msg: "缺少account或mac" })).toEqual({
      kind: "error",
      error: "INVALID_PARAMS",
      msg: "缺少account或mac",
    })
    expect(classifyInitResult({ type: "init_result", error: "502" })).toEqual({ kind: "error", error: "502", msg: "" })
  })

  test("pending 无 webUrl → webUrl 空串（调用方判定不开浏览器）", () => {
    expect(classifyInitResult({ type: "init_result", status: "pending" })).toEqual({ kind: "pending", webUrl: "" })
  })

  test("非 init_result / 未定义 status / 畸形帧 → unknown", () => {
    expect(classifyInitResult({ type: "message", text: "x" })).toEqual({ kind: "unknown" })
    expect(classifyInitResult({ type: "init_result", status: "whatever" })).toEqual({ kind: "unknown" })
    expect(classifyInitResult(null)).toEqual({ kind: "unknown" })
  })
})

describe("classifySendResult（send_result 分类）", () => {
  test("code 200（字符串/数字形态）→ ok", () => {
    expect(classifySendResult({ type: "send_result", code: "200" })).toEqual({ kind: "ok" })
    expect(classifySendResult({ type: "send_result", code: 200 })).toEqual({ kind: "ok" })
  })

  test("错误码透出（TEXT_TOO_LONG / ASSISTANT_NOT_CONNECTED / UNKNOWN / 502 等）", () => {
    expect(classifySendResult({ type: "send_result", error: "TEXT_TOO_LONG", msg: "text超过4000" })).toEqual({
      kind: "error",
      error: "TEXT_TOO_LONG",
      msg: "text超过4000",
    })
    expect(classifySendResult({ type: "send_result", error: "UNKNOWN" })).toEqual({ kind: "error", error: "UNKNOWN", msg: "" })
  })

  test("非 send_result / 无 code 无 error → unknown（忽略，挂起超时兜底）", () => {
    expect(classifySendResult({ type: "pong" })).toEqual({ kind: "unknown" })
    expect(classifySendResult({ type: "send_result" })).toEqual({ kind: "unknown" })
    expect(classifySendResult(undefined)).toEqual({ kind: "unknown" })
  })
})

describe("currentAccount（localStorage.userInfo.account 读取）", () => {
  test("缺失/非法 JSON/非字符串 → 空串", () => {
    localStorage.removeItem("userInfo")
    expect(currentAccount()).toBe("")
    localStorage.setItem("userInfo", "{not json")
    expect(currentAccount()).toBe("")
    localStorage.setItem("userInfo", JSON.stringify({ userId: 1 }))
    expect(currentAccount()).toBe("")
  })

  test("正常读取", () => {
    localStorage.setItem("userInfo", JSON.stringify({ account: "user01", userId: 1 }))
    expect(currentAccount()).toBe("user01")
    localStorage.removeItem("userInfo")
  })
})
