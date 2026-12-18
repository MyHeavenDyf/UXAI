import { describe, expect, test } from "bun:test"
import { createReconnectResync, RECONNECT_RESYNC_WINDOW_MS } from "./reconnect-resync"

// M10-D-9：重连补拉此前对每个 `server.connected` 都把全部已跟踪会话强制重同步一遍，
// 没有任何去重 —— 桌面端网络抖动时会在几秒内反复触发 N 个 force 重取
// （runInflight 对 force 是串行排队，等于把 N 次重取排成一条长队）。
// 这里验证「同一窗口内的重复重连不重复补拉，但窗口内新出现的会话仍会被补拉」。

describe("M10-D-9 reconnect resync dedupe", () => {
  test("the first reconnect resyncs every tracked session", () => {
    const resync = createReconnectResync({ now: () => 1_000 })
    expect(resync.take(["ses_1", "ses_2"])).toEqual(["ses_1", "ses_2"])
  })

  test("a duplicate reconnect inside the window resyncs nothing", () => {
    let now = 1_000
    const resync = createReconnectResync({ now: () => now })
    expect(resync.take(["ses_1", "ses_2"])).toEqual(["ses_1", "ses_2"])
    now += RECONNECT_RESYNC_WINDOW_MS - 1
    expect(resync.take(["ses_1", "ses_2"])).toEqual([])
    now += 1
    expect(resync.take(["ses_1", "ses_2"])).toEqual(["ses_1", "ses_2"])
  })

  test("a session tracked after the first pass is still resynced inside the window", () => {
    let now = 1_000
    const resync = createReconnectResync({ now: () => now })
    expect(resync.take(["ses_1"])).toEqual(["ses_1"])
    now += 100
    expect(resync.take(["ses_1", "ses_2"])).toEqual(["ses_2"])
    // ses_2 已被这一轮覆盖，紧接着的第三次重连不再重复。
    expect(resync.take(["ses_1", "ses_2"])).toEqual([])
  })

  test("a session dropped from the store is not remembered forever", () => {
    let now = 1_000
    const resync = createReconnectResync({ now: () => now })
    resync.take(["ses_1"])
    now += RECONNECT_RESYNC_WINDOW_MS
    expect(resync.take([])).toEqual([])
    expect(resync.take(["ses_1"])).toEqual(["ses_1"])
  })

  test("an empty tracked set never opens a window", () => {
    const resync = createReconnectResync({ now: () => 1_000 })
    expect(resync.take([])).toEqual([])
    expect(resync.take(["ses_1"])).toEqual(["ses_1"])
  })
})
