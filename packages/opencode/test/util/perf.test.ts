import { describe, expect, test } from "bun:test"
import { elapsedMs, PerfPrefix, TRACE_HEADER, traceIDFrom } from "@/util/perf"

describe("perf logging helpers", () => {
  test("exposes stable, grep-able prefixes", () => {
    for (const prefix of Object.values(PerfPrefix)) {
      expect(prefix.startsWith("[OCTO-PERF]")).toBe(true)
    }
  })

  test("reuses the client trace header", () => {
    expect(traceIDFrom({ [TRACE_HEADER]: "trace-123" })).toBe("trace-123")
  })

  test("generates a trace id when the header is absent or oversized", () => {
    expect(traceIDFrom({}).length).toBeGreaterThan(10)
    expect(traceIDFrom({ [TRACE_HEADER]: "x".repeat(300) })).not.toBe("x".repeat(300))
  })

  test("elapsedMs returns a non-negative duration", () => {
    expect(elapsedMs(performance.now())).toBeGreaterThanOrEqual(0)
  })
})
