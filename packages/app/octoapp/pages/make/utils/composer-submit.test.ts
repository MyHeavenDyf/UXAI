import { describe, expect, test } from "bun:test"
import { composerPrimary } from "./composer-submit"

const base = { busy: false, sending: false, hasText: true, blocked: false, native: true }

describe("composerPrimary", () => {
  test("idle sends a non-empty native draft", () => {
    expect(composerPrimary(base)).toEqual({ action: "send", disabled: false, queueWhileBusy: false })
  })

  test("idle disables an empty draft", () => {
    expect(composerPrimary({ ...base, hasText: false })).toEqual({
      action: "send",
      disabled: true,
      queueWhileBusy: false,
    })
  })

  test("a native busy session sends a non-empty draft into the follow-up queue", () => {
    expect(composerPrimary({ ...base, busy: true })).toEqual({
      action: "send",
      disabled: false,
      queueWhileBusy: true,
    })
  })

  test("a busy session without a draft keeps the stop action", () => {
    expect(composerPrimary({ ...base, busy: true, hasText: false })).toEqual({
      action: "stop",
      disabled: false,
      queueWhileBusy: false,
    })
  })

  test("legacy sessions keep the original stop-while-busy behavior", () => {
    expect(composerPrimary({ ...base, busy: true, native: false })).toEqual({
      action: "stop",
      disabled: false,
      queueWhileBusy: false,
    })
  })

  test("a blocked busy draft keeps stop instead of queueing", () => {
    expect(composerPrimary({ ...base, busy: true, blocked: true })).toEqual({
      action: "stop",
      disabled: false,
      queueWhileBusy: false,
    })
  })

  test("a submission already in flight disables the send action", () => {
    expect(composerPrimary({ ...base, busy: true, sending: true })).toEqual({
      action: "send",
      disabled: true,
      queueWhileBusy: true,
    })
  })
})
