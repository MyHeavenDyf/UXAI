import { describe, expect, test } from "bun:test"
import { sessionLoadError, type SessionLoadErrors } from "./session-load-error"

// M10-0-6 / AT-18：`sync.session.error(sessionID)` 是失败可见的唯一出口。
// 合并规则保持为纯函数（与乐观更新 reducer 同样的做法），因此无需渲染 Provider 即可覆盖：
// 消息页失败与 `session.get` 失败都必须可见，且消息页成功不得抹掉元数据失败。
const empty = (): SessionLoadErrors => ({ error: {}, metaError: {} })

describe("M10-0-6 session load error", () => {
  test("a session nobody failed has no error", () => {
    expect(sessionLoadError(empty(), "/dir\nses_1")).toBeUndefined()
  })

  test("a failed message page is visible", () => {
    const meta = empty()
    meta.error["/dir\nses_1"] = "session messages failed (500)"
    expect(sessionLoadError(meta, "/dir\nses_1")).toBe("session messages failed (500)")
  })

  test("a failed session.get is visible even when the message page succeeded", () => {
    const meta = empty()
    meta.metaError["/dir\nses_1"] = "session get failed with HTTP 500"
    expect(sessionLoadError(meta, "/dir\nses_1")).toBe("session get failed with HTTP 500")
  })

  test("both failures: the message page failure wins", () => {
    const meta = empty()
    meta.error["/dir\nses_1"] = "messages"
    meta.metaError["/dir\nses_1"] = "meta"
    expect(sessionLoadError(meta, "/dir\nses_1")).toBe("messages")
  })

  test("failures stay per session key", () => {
    const meta = empty()
    meta.metaError["/dir\nses_1"] = "meta"
    expect(sessionLoadError(meta, "/dir\nses_2")).toBeUndefined()
    expect(sessionLoadError(meta, "/other\nses_1")).toBeUndefined()
  })

  test("clearing one channel keeps the other visible", () => {
    const meta = empty()
    meta.error["/dir\nses_1"] = "messages"
    meta.metaError["/dir\nses_1"] = "meta"
    // 消息页重试成功后只清 error：元数据失败必须仍然可见。
    meta.error["/dir\nses_1"] = undefined
    expect(sessionLoadError(meta, "/dir\nses_1")).toBe("meta")
    // 元数据重试成功后两者都消失。
    meta.metaError["/dir\nses_1"] = undefined
    expect(sessionLoadError(meta, "/dir\nses_1")).toBeUndefined()
  })
})
