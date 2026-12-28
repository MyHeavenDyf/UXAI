import { describe, expect, test } from "bun:test"
import {
  interpretSessionCommandResult,
  verifyCommandState,
  type CommandStateReader,
} from "./command-receipt"

describe("M15 T5 command receipts", () => {
  test("a DSH error result is rejected even when the transport succeeded", () => {
    const result = interpretSessionCommandResult({
      data: { result: { kind: "error", text: "unknown preset \"bad\"" } },
    })
    expect(result).toEqual({ outcome: "rejected", error: "unknown preset \"bad\"" })
  })

  test("a DSH success result and an in-tree summary are accepted", () => {
    expect(
      interpretSessionCommandResult({ data: { result: { kind: "success", text: "preset read-only" } } }),
    ).toEqual({ outcome: "accepted", info: undefined })
    expect(
      interpretSessionCommandResult({ data: { info: { summary: true, finish: true } } }),
    ).toEqual({ outcome: "accepted", info: { summary: true, finish: true } })
  })

  test("transport and info errors stay rejected", () => {
    expect(
      interpretSessionCommandResult({ data: { info: { error: { data: { message: "in-tree refused" } } } } }),
    ).toEqual({
      outcome: "rejected",
      error: "in-tree refused",
      info: { error: { data: { message: "in-tree refused" } } },
    })
    expect(interpretSessionCommandResult({ error: { message: "offline" } })).toEqual({
      outcome: "rejected",
      error: "offline",
    })
  })

  test("a DSH command envelope is read from execution.result", () => {
    expect(
      interpretSessionCommandResult({
        data: { kind: "command", execution: { result: { kind: "error", text: "unknown preset" } } },
      }),
    ).toEqual({ outcome: "rejected", error: "unknown preset" })
    expect(
      interpretSessionCommandResult({
        data: { kind: "command", execution: { result: { kind: "success", text: "ok" } } },
      }),
    ).toEqual({ outcome: "accepted", info: undefined })
  })

  test("a response without a command receipt is unknown", () => {
    expect(interpretSessionCommandResult({ data: { kind: "command" } })).toEqual({ outcome: "unknown" })
    expect(interpretSessionCommandResult({ data: {} })).toEqual({ outcome: "unknown" })
  })
})

const reader = (overrides: Partial<CommandStateReader> = {}): CommandStateReader => ({
  plan: async () => ({ active: true }),
  goal: async () => ({ live: true, goal: { phase: "active", objective: "ship it", activation: "armed" } }),
  permissions: async () => ({ currentValue: "workspace-write" }),
  ...overrides,
})

describe("M15 T5 command state verification", () => {
  test("plan compares the requested active state", async () => {
    expect(await verifyCommandState({ sessionID: "s", command: "plan" }, reader())).toBe("accepted")
    expect(
      await verifyCommandState({ sessionID: "s", command: "plan", arguments: "off" }, reader({ plan: async () => ({ active: false }) })),
    ).toBe("accepted")
    expect(
      await verifyCommandState({ sessionID: "s", command: "plan", arguments: "off" }, reader()),
    ).toBe("unknown")
  })

  test("goal verifies clear, pause, resume and objective changes", async () => {
    expect(await verifyCommandState({ sessionID: "s", command: "goal", arguments: "clear" }, reader({ goal: async () => ({ goal: null }) }))).toBe("accepted")
    expect(
      await verifyCommandState(
        { sessionID: "s", command: "goal", arguments: "pause" },
        reader({ goal: async () => ({ goal: { phase: "paused", objective: "ship it" } }) }),
      ),
    ).toBe("accepted")
    expect(await verifyCommandState({ sessionID: "s", command: "goal", arguments: "resume" }, reader())).toBe("accepted")
    expect(
      await verifyCommandState(
        { sessionID: "s", command: "goal", arguments: "edit ship it" },
        reader({ goal: async () => ({ goal: { phase: "active", objective: "ship it" } }) }),
      ),
    ).toBe("accepted")
    expect(
      await verifyCommandState(
        { sessionID: "s", command: "goal", arguments: "new objective" },
        reader({ goal: async () => ({ goal: { phase: "active", objective: "new objective" } }) }),
      ),
    ).toBe("accepted")
  })

  test("goal show, edit without a replacement and permission show stay unknown", async () => {
    expect(await verifyCommandState({ sessionID: "s", command: "goal" }, reader())).toBe("unknown")
    expect(await verifyCommandState({ sessionID: "s", command: "goal", arguments: "edit" }, reader())).toBe("unknown")
    expect(await verifyCommandState({ sessionID: "s", command: "permission" }, reader())).toBe("unknown")
  })

  test("goal clear requires an explicit null goal, not a missing field", async () => {
    expect(
      await verifyCommandState(
        { sessionID: "s", command: "goal", arguments: "clear" },
        reader({ goal: async () => undefined }),
      ),
    ).toBe("unknown")
    expect(
      await verifyCommandState(
        { sessionID: "s", command: "goal", arguments: "clear" },
        reader({ goal: async () => ({}) }),
      ),
    ).toBe("unknown")
  })

  test("goal resume requires a live, armed goal", async () => {
    expect(await verifyCommandState({ sessionID: "s", command: "goal", arguments: "resume" }, reader())).toBe(
      "accepted",
    )
    expect(
      await verifyCommandState(
        { sessionID: "s", command: "goal", arguments: "resume" },
        reader({ goal: async () => ({ live: true, goal: { phase: "active", objective: "ship it", activation: "disarmed" } }) }),
      ),
    ).toBe("unknown")
    expect(
      await verifyCommandState(
        { sessionID: "s", command: "goal", arguments: "resume" },
        reader({ goal: async () => ({ live: false, goal: { phase: "active", objective: "ship it", activation: "armed" } }) }),
      ),
    ).toBe("unknown")
    expect(
      await verifyCommandState(
        { sessionID: "s", command: "goal", arguments: "resume" },
        reader({ goal: async () => ({ live: true, goal: { phase: "active", objective: "ship it" } }) }),
      ),
    ).toBe("unknown")
    expect(
      await verifyCommandState(
        { sessionID: "s", command: "goal", arguments: "resume" },
        reader({ goal: async () => ({ live: true, goal: null }) }),
      ),
    ).toBe("unknown")
  })

  test("permission compares the native current value", async () => {
    expect(
      await verifyCommandState({ sessionID: "s", command: "permission", arguments: "workspace-write" }, reader()),
    ).toBe("accepted")
    expect(
      await verifyCommandState({ sessionID: "s", command: "permission", arguments: "read-only" }, reader()),
    ).toBe("unknown")
  })

  test("a failed state read is unknown, never a rejection", async () => {
    expect(
      await verifyCommandState(
        { sessionID: "s", command: "plan" },
        reader({ plan: async () => { throw new Error("offline") } }),
      ),
    ).toBe("unknown")
  })
})
