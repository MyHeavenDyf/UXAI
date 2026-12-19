import { afterEach, describe, expect, test } from "bun:test"
import { startLongTaskMonitor } from "./long-task"

describe("M11-0-12 / D-9 long task monitor", () => {
  const original = globalThis.PerformanceObserver
  afterEach(() => {
    globalThis.PerformanceObserver = original
    globalThis.localStorage?.removeItem("octo-perf-log")
  })

  test("dispose disconnects the observer and allows a later start", () => {
    globalThis.localStorage?.setItem("octo-perf-log", "1")
    let observed = 0
    let disconnected = 0
    globalThis.PerformanceObserver = class {
      constructor(_callback: PerformanceObserverCallback) {}
      observe() {
        observed += 1
      }
      disconnect() {
        disconnected += 1
      }
      takeRecords() {
        return []
      }
    } as unknown as typeof PerformanceObserver

    const stop = startLongTaskMonitor({ warn: () => {} })
    expect(observed).toBe(1)
    stop()
    expect(disconnected).toBe(1)

    const stopAgain = startLongTaskMonitor({ warn: () => {} })
    expect(observed).toBe(2)
    stopAgain()
    expect(disconnected).toBe(2)
  })
})
