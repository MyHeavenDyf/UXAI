import { describe, expect, test } from "bun:test"
import {
  createEventStreamAlerts,
  createEventStreamResume,
  eventStreamText,
  EVENT_STREAM_ALERT_AFTER_FAILURES,
} from "./event-stream"

// M10-D-9（可靠性）：
// 1) SSE 错误提示 —— 断线/离线此前只有 console.error / perf.warn，用户不可见；
// 2) 离线提示 —— navigator.onLine 变化此前无人监听；
// 3) Last-Event-ID —— 外层重连循环每次都新建 SDK 调用，SDK 内部的 lastEventId
//    随之丢失，因此补发请求头必须由调用方自己续上。
// 判定逻辑保持为纯函数，测试不需要渲染 Provider（与 sync.tsx / submit-receipt 同做法）。

describe("M10-D-9 event stream alerts", () => {
  test("a single transient failure stays silent", () => {
    const alerts = createEventStreamAlerts()
    expect(alerts.failed("network down")).toBeUndefined()
    expect(alerts.status).toBe("reconnecting")
  })

  test("a failure that survives one retry is shown to the user", () => {
    const alerts = createEventStreamAlerts()
    for (let i = 1; i < EVENT_STREAM_ALERT_AFTER_FAILURES; i++) expect(alerts.failed("boom")).toBeUndefined()
    const alert = alerts.failed("boom")
    expect(alert?.key).toBe("eventStream.lost")
    expect(alert?.variant).toBe("error")
    expect(alert?.params?.error).toBe("boom")
  })

  test("an announced outage is not announced again on every retry", () => {
    const alerts = createEventStreamAlerts()
    alerts.failed("boom")
    expect(alerts.failed("boom")?.key).toBe("eventStream.lost")
    for (let i = 0; i < 5; i++) expect(alerts.failed("boom")).toBeUndefined()
  })

  test("recovering tells the user once, a later reconnect is silent", () => {
    const alerts = createEventStreamAlerts()
    alerts.failed("boom")
    alerts.failed("boom")
    const restored = alerts.connected()
    expect(restored?.key).toBe("eventStream.restored")
    expect(restored?.variant).toBe("success")
    expect(alerts.status).toBe("connected")
    expect(alerts.connected()).toBeUndefined()
  })

  test("the first connection of a session is not announced", () => {
    const alerts = createEventStreamAlerts()
    expect(alerts.connected()).toBeUndefined()
    expect(alerts.status).toBe("connected")
  })

  test("a failure after a healthy connection announces again", () => {
    const alerts = createEventStreamAlerts()
    alerts.connected()
    alerts.failed("boom")
    expect(alerts.failed("boom")?.key).toBe("eventStream.lost")
  })

  test("going offline is announced and suppresses the retry noise behind it", () => {
    const alerts = createEventStreamAlerts()
    const offline = alerts.offline()
    expect(offline?.key).toBe("eventStream.offline")
    expect(offline?.variant).toBe("error")
    expect(alerts.status).toBe("offline")
    // 离线期间的重连失败不能顶掉「网络已断开」这条提示。
    expect(alerts.failed("boom")).toBeUndefined()
    expect(alerts.failed("boom")).toBeUndefined()
    // 恢复联网本身不算恢复连接，只有真的连上才提示恢复。
    expect(alerts.online()).toBeUndefined()
    expect(alerts.connected()?.key).toBe("eventStream.restored")
  })

  test("offline while an outage is already announced keeps the first message", () => {
    const alerts = createEventStreamAlerts()
    alerts.failed("boom")
    alerts.failed("boom")
    expect(alerts.offline()).toBeUndefined()
  })

  test("text is localized without an i18n dictionary", () => {
    expect(eventStreamText("eventStream.offline", "zh")).toContain("网络")
    expect(eventStreamText("eventStream.offline", "en")).toContain("offline")
    expect(eventStreamText("eventStream.lost", "en")).toContain("{{error}}")
  })
})

describe("M10-D-9 Last-Event-ID resume", () => {
  test("the first connection sends no resume header", () => {
    expect(createEventStreamResume().headers()).toBeUndefined()
  })

  test("an id seen on one connection is replayed on the next", () => {
    const resume = createEventStreamResume()
    resume.record("evt_42")
    expect(resume.headers()).toEqual({ "Last-Event-ID": "evt_42" })
    expect(resume.lastEventId).toBe("evt_42")
  })

  test("the newest id wins and empty ids are ignored", () => {
    const resume = createEventStreamResume()
    resume.record("evt_1")
    resume.record(undefined)
    resume.record("")
    expect(resume.headers()).toEqual({ "Last-Event-ID": "evt_1" })
    resume.record("evt_2")
    expect(resume.headers()).toEqual({ "Last-Event-ID": "evt_2" })
  })
})
