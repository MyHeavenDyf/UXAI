import { describe, expect, test } from "bun:test"
import { stopFeedback } from "./stop-outcome"

describe("C05 stop feedback", () => {
  test("only a confirmed stop is reported as finished", () => {
    expect(stopFeedback("stopped")).toEqual({ key: "native.stop.stopped", variant: "default", retry: false })
    expect(stopFeedback("no-runtime")).toEqual({ key: "native.stop.noRuntime", variant: "default", retry: false })
  })

  test("an unconfirmed or unavailable stop stays retryable and never looks finished", () => {
    expect(stopFeedback("unconfirmed")).toEqual({ key: "native.stop.unconfirmed", variant: "warn", retry: true })
    expect(stopFeedback("unavailable")).toEqual({ key: "native.stop.unavailable", variant: "error", retry: true })
  })
})
