import { describe, expect, test } from "bun:test"
import {
  beginSendRound,
  claimStopSessions,
  collectStopSessionIDs,
  invalidateSendRound,
  isActiveSessionStatus,
  isPatternSessionBusy,
  isSendRoundStale,
  isSessionStopping,
  releaseStopSessions,
} from "./session-abort"

describe("session abort scope", () => {
  test("treats busy and retry as active, idle as inactive", () => {
    expect(isActiveSessionStatus({ type: "busy" })).toBe(true)
    expect(isActiveSessionStatus({ type: "retry" })).toBe(true)
    expect(isActiveSessionStatus({ type: "idle" })).toBe(false)
    expect(isActiveSessionStatus(undefined)).toBe(false)
  })

  test("collects main, plan, active pattern and all active child sessions without early return", () => {
    const statuses: Record<string, { type: string }> = {
      main: { type: "busy" },
      plan: { type: "idle" },
      code: { type: "busy" },
      design: { type: "retry" },
      pattern: { type: "busy" },
      idleChild: { type: "idle" },
      other: { type: "busy" },
    }
    const targets = collectStopSessionIDs({
      mainSessionID: "main",
      childSessionIDs: ["plan", "code", "design", "pattern", "idleChild"],
      activePlanSessionID: "plan",
      activePatternSessionID: "pattern",
      patternParentSessionID: "main",
      statusOf: (id) => statuses[id],
    })

    expect(new Set(targets)).toEqual(new Set(["main", "plan", "code", "design", "pattern"]))
    expect(targets).not.toContain("idleChild")
    expect(targets).not.toContain("other")
  })

  test("does not include a pattern child that belongs to another session", () => {
    const targets = collectStopSessionIDs({
      mainSessionID: "main",
      childSessionIDs: [],
      activePatternSessionID: "pattern",
      patternParentSessionID: "other",
      statusOf: () => undefined,
    })
    expect(targets).toEqual(["main"])
  })
})

describe("send round isolation", () => {
  test("A01 stopping A does not invalidate B's pending send", () => {
    const epochs = new Map<string, number>()
    const roundB = beginSendRound(epochs, "B")
    invalidateSendRound(epochs, "A")
    expect(isSendRoundStale(epochs, roundB)).toBe(false)
  })

  test("A02 B preparing while switching to A and stopping A still sends", async () => {
    const epochs = new Map<string, number>()
    const roundB = beginSendRound(epochs, "B")
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const pending = (async () => {
      await gate
      return isSendRoundStale(epochs, roundB) ? "cancelled" : "sent"
    })()
    invalidateSendRound(epochs, "A")
    release()
    expect(await pending).toBe("sent")
  })

  test("A03 stopping during spec reading prevents A's model send", async () => {
    const epochs = new Map<string, number>()
    const roundA = beginSendRound(epochs, "A")
    let release: () => void = () => {}
    const readGate = new Promise<void>((resolve) => {
      release = resolve
    })
    const pending = (async () => {
      await readGate
      return isSendRoundStale(epochs, roundA) ? "no-request" : "send-request"
    })()
    invalidateSendRound(epochs, "A")
    release()
    expect(await pending).toBe("no-request")
  })

  test("A04 stopping during delivery preparation prevents A's model send", async () => {
    const epochs = new Map<string, number>()
    const roundA = beginSendRound(epochs, "A")
    let release: () => void = () => {}
    const deliveryGate = new Promise<void>((resolve) => {
      release = resolve
    })
    const pending = (async () => {
      await deliveryGate
      return isSendRoundStale(epochs, roundA) ? "no-request" : "send-request"
    })()
    invalidateSendRound(epochs, "A")
    release()
    expect(await pending).toBe("no-request")
  })

  test("A05 A can send normally after stopping", () => {
    const epochs = new Map<string, number>()
    const oldRound = beginSendRound(epochs, "A")
    invalidateSendRound(epochs, "A")
    const newRound = beginSendRound(epochs, "A")
    expect(isSendRoundStale(epochs, oldRound)).toBe(true)
    expect(isSendRoundStale(epochs, newRound)).toBe(false)
  })

  test("A06 stopping A includes all associated active children and excludes B", () => {
    const statuses: Record<string, { type: string }> = {
      A: { type: "busy" },
      codeA: { type: "busy" },
      designA: { type: "retry" },
      patternA: { type: "busy" },
      B: { type: "busy" },
    }
    const targets = collectStopSessionIDs({
      mainSessionID: "A",
      childSessionIDs: ["codeA", "designA", "patternA"],
      activePatternSessionID: "patternA",
      patternParentSessionID: "A",
      statusOf: (id) => statuses[id],
    })
    expect(new Set(targets)).toEqual(new Set(["A", "codeA", "designA", "patternA"]))
    expect(targets).not.toContain("B")
  })

  test("A07 switching sessions repeatedly keeps the captured owner/round", () => {
    const epochs = new Map<string, number>()
    const roundB = beginSendRound(epochs, "B")
    let currentSession = "B"
    currentSession = "A"
    invalidateSendRound(epochs, currentSession)
    currentSession = "C"
    expect(isSendRoundStale(epochs, roundB)).toBe(false)
    invalidateSendRound(epochs, "B")
    expect(isSendRoundStale(epochs, roundB)).toBe(true)
  })
})

describe("stop session claims", () => {
  test("B06 repeated clicks do not create duplicate concurrent stop requests", () => {
    const stopping = new Set<string>()
    expect(claimStopSessions(stopping, ["A", "child"])).toEqual(["A", "child"])
    for (let i = 0; i < 4; i++) {
      expect(claimStopSessions(stopping, ["A", "child"])).toEqual([])
    }
  })

  test("B07 claiming A's stop does not block B", () => {
    const stopping = new Set<string>()
    claimStopSessions(stopping, ["A", "child"])
    expect(stopping.has("B")).toBe(false)
    expect(claimStopSessions(stopping, ["B"])).toEqual(["B"])
  })

  test("B08 delayed release of A's stop does not release B's stop state", () => {
    const stopping = new Set<string>()
    claimStopSessions(stopping, ["A"])
    claimStopSessions(stopping, ["B"])
    releaseStopSessions(stopping, ["A"])
    expect(stopping.has("A")).toBe(false)
    expect(stopping.has("B")).toBe(true)
  })

  test("B10 releasing a failed stop allows retrying the same session", () => {
    const stopping = new Set<string>()
    expect(claimStopSessions(stopping, ["A"])).toEqual(["A"])
    releaseStopSessions(stopping, ["A"])
    expect(claimStopSessions(stopping, ["A"])).toEqual(["A"])
  })

  test("B01/B02 a stopping session stays busy while abort is pending even after workflow exit", () => {
    const stopping = new Set<string>()
    claimStopSessions(stopping, ["A"])
    expect(
      isPatternSessionBusy({
        stopping: isSessionStopping(stopping, "A"),
        sending: false,
        workflowActive: false,
        sessionIDs: ["A"],
        statusOf: () => ({ type: "idle" }),
        messagesOf: () => [],
      }),
    ).toBe(true)
  })

  test("B03 releasing the stop restores non-busy input state", () => {
    const stopping = new Set<string>()
    claimStopSessions(stopping, ["A"])
    releaseStopSessions(stopping, ["A"])
    expect(
      isPatternSessionBusy({
        stopping: isSessionStopping(stopping, "A"),
        sending: false,
        workflowActive: false,
        sessionIDs: ["A"],
        statusOf: () => ({ type: "idle" }),
        messagesOf: () => [],
      }),
    ).toBe(false)
  })

  test("B04/B05 retains real backend busy state when stop failed", () => {
    const stopping = new Set<string>()
    expect(
      isPatternSessionBusy({
        stopping: isSessionStopping(stopping, "A"),
        sending: false,
        workflowActive: false,
        sessionIDs: ["A"],
        statusOf: (id) => (id === "A" ? { type: "busy" } : undefined),
        messagesOf: () => [],
      }),
    ).toBe(true)
  })

  test("B07 stopping A does not make B busy", () => {
    const stopping = new Set<string>()
    claimStopSessions(stopping, ["A"])
    expect(isSessionStopping(stopping, "B")).toBe(false)
    expect(
      isPatternSessionBusy({
        stopping: isSessionStopping(stopping, "B"),
        sending: false,
        workflowActive: false,
        sessionIDs: ["B"],
        statusOf: () => ({ type: "idle" }),
        messagesOf: () => [],
      }),
    ).toBe(false)
  })

  test("B11 a child with only a user message is not permanently busy after cancellation", () => {
    const messages = [{ role: "user", time: { created: 1 } }]
    expect(
      isPatternSessionBusy({
        stopping: false,
        sending: false,
        workflowActive: false,
        sessionIDs: ["root", "child"],
        statusOf: () => ({ type: "idle" }),
        messagesOf: (id) => (id === "child" ? messages : []),
      }),
    ).toBe(false)
  })

  test("B11 an incomplete assistant message still keeps the session busy", () => {
    const messages = [
      { role: "user", time: { created: 1 } },
      { role: "assistant", time: { created: 2 } },
    ]
    expect(
      isPatternSessionBusy({
        stopping: false,
        sending: false,
        workflowActive: false,
        sessionIDs: ["root", "child"],
        statusOf: () => ({ type: "idle" }),
        messagesOf: (id) => (id === "child" ? messages : []),
      }),
    ).toBe(true)
  })

  test("a running workflow keeps a user-only child busy until cancelled", () => {
    expect(
      isPatternSessionBusy({
        stopping: false,
        sending: false,
        workflowActive: true,
        sessionIDs: ["root", "child"],
        statusOf: () => ({ type: "idle" }),
        messagesOf: () => [{ role: "user", time: { created: 1 } }],
      }),
    ).toBe(true)
  })
})
