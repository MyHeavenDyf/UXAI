import { describe, expect, test } from "bun:test"
import { markSSEAlive, sseAliveWithin } from "./sse-liveness"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe("sse-liveness", () => {
  test("liveness is isolated per server", () => {
    markSSEAlive("http://server-a")
    expect(sseAliveWithin("http://server-a", 60_000)).toBe(true)
    // 未标记的服务器不受 A 的事件流活性影响:切换服务器不继承旧状态
    expect(sseAliveWithin("http://server-b", 60_000)).toBe(false)
  })

  test("liveness expires with the grace window", async () => {
    markSSEAlive("http://expiry")
    expect(sseAliveWithin("http://expiry", 5)).toBe(true)
    await sleep(20)
    // 5ms 窗口已过期;宽窗口(10s)内仍算活着
    expect(sseAliveWithin("http://expiry", 5)).toBe(false)
    expect(sseAliveWithin("http://expiry", 10_000)).toBe(true)
  })
})
