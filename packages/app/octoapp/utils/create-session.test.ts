import { describe, expect, test } from "bun:test"
import { createSessionInflightSize, createSessionSingleFlight } from "./create-session"

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe("createSessionSingleFlight", () => {
  test("concurrent same-key calls share one run", async () => {
    let runs = 0
    const task = () => {
      runs += 1
      return sleep(20).then(() => "session-1")
    }

    const results = await Promise.all([
      createSessionSingleFlight("insight:/dir", task),
      createSessionSingleFlight("insight:/dir", () => Promise.resolve("should-not-run")),
      createSessionSingleFlight("insight:/dir", () => Promise.resolve("should-not-run")),
    ])

    expect(runs).toBe(1)
    expect(results).toEqual(["session-1", "session-1", "session-1"])
    expect(createSessionInflightSize()).toBe(0)
  })

  test("different keys run independently", async () => {
    let runs = 0
    const task = (value: string) => () => {
      runs += 1
      return sleep(10).then(() => value)
    }

    const [a, b] = await Promise.all([
      createSessionSingleFlight("insight:/dir-a", task("a")),
      createSessionSingleFlight("insight:/dir-b", task("b")),
    ])

    expect(runs).toBe(2)
    expect([a, b]).toEqual(["a", "b"])
  })

  test("completed flight is cleared: immediate re-call creates a new session", async () => {
    let runs = 0
    const task = () => {
      runs += 1
      return Promise.resolve(`session-${runs}`)
    }

    const first = await createSessionSingleFlight("insight:/dir", task)
    const second = await createSessionSingleFlight("insight:/dir", task)

    // 完成后立刻再点 = 合法的「再开一个」,不得复用旧结果
    expect(runs).toBe(2)
    expect([first, second]).toEqual(["session-1", "session-2"])
  })

  test("failure clears the flight so retry works immediately", async () => {
    let attempts = 0
    const task = () => {
      attempts += 1
      if (attempts === 1) return Promise.reject(new Error("network"))
      return Promise.resolve("session-ok")
    }

    const first = await createSessionSingleFlight("insight:/dir", task).catch((err: Error) => err.message)
    const second = await createSessionSingleFlight("insight:/dir", task)

    expect(first).toBe("network")
    expect(attempts).toBe(2)
    expect(second).toBe("session-ok")
    expect(createSessionInflightSize()).toBe(0)
  })
})
