import { expect, test } from "bun:test"
import path from "node:path"

const { recoveryGuard } = await import(path.resolve(import.meta.dir, "../../../octo-tool-bridge/recovery.js"))

function history(code = "TOOL_OUTCOME_UNKNOWN") {
  const events: { seq: number; type: string; data: Record<string, unknown> }[] = [
    { seq: 0, type: "turn/start", data: {} },
    {
      seq: 1,
      type: "tool/call",
      data: {
        name: "bash",
        turn: 1,
        step: 1,
        callId: "old",
        arguments: JSON.stringify({ command: "sh append.sh", description: "original" }),
      },
    },
    {
      seq: 2,
      type: "tool/result",
      data: { turn: 1, step: 1, message: { isError: true, toolCallId: "old" }, error: { code } },
    },
    { seq: 3, type: "turn/start", data: {} },
  ]
  const session = {
    get seq() {
      return events.length
    },
    readEvents: async (from: number, to: number) => events.slice(from, to),
  }
  return {
    call: (callId: string, command = "sh append.sh") => ({
      agent: { session },
      signal: AbortSignal.timeout(5000),
      callId,
      name: "bash",
      arguments: { description: "new", command },
    }),
    finish: (callId: string) => {
      events.push({
        seq: 4,
        type: "tool/call",
        data: { name: "bash", turn: 2, step: 1, callId, arguments: JSON.stringify({ command: "sh append.sh" }) },
      })
      events.push({
        seq: 5,
        type: "tool/result",
        data: { turn: 2, step: 1, message: { isError: false, toolCallId: callId } },
      })
    },
  }
}

test("H07 B/C/D: replay the restored prefix, with a new identity and a changed description", async () => {
  const h = history()
  const guard = recoveryGuard(async (_: unknown, previous?: string) => !previous)
  for (const id of ["old", "new"]) {
    const result = await guard(h.call(id), () => {
      throw new Error("executed twice")
    })
    expect(result.error.info.code).toBe("OCTO_REPLAY_BLOCKED")
  }
  expect(await guard(h.call("query", "cat result.md"), async () => "read")).toBe("read")
  expect(await guard(history("TOOL_NOT_STARTED").call("new"), async () => "safe")).toBe("safe")
})

test("H07 E: competing requests share no approval; actual completion permits a later new operation", async () => {
  const h = history()
  const answer = Promise.withResolvers<boolean>()
  const pending = Promise.withResolvers<void>()
  const guard = recoveryGuard(() => {
    pending.resolve()
    return answer.promise
  })
  const first = guard(h.call("retry"), async () => "confirmed")
  await pending.promise
  expect((await guard(h.call("other"), async () => "unexpected")).isError).toBe(true)
  answer.resolve(true)
  expect(await first).toBe("confirmed")
  h.finish("retry")
  expect((await guard(h.call("retry"), async () => "unexpected")).isError).toBe(true)
  const restored = recoveryGuard(async (_: unknown, previous?: string) => !previous)
  expect(await restored(h.call("fresh"), async () => "new")).toBe("new")
})

test("H18: a settled abort after dispatch is ambiguous, a pre-dispatch abort is safe", async () => {
  const guard = recoveryGuard(async (_: unknown, prior?: string) => !prior)
  const h = history("ABORTED")
  for (const id of ["old", "changed"]) {
    expect(
      (
        await guard(h.call(id), () => {
          throw Error("replayed after host loss")
        })
      ).error.info.code,
    ).toBe("OCTO_REPLAY_BLOCKED")
  }
  expect(await guard(history("ABORTED_BEFORE_DISPATCH").call("new"), async () => "first")).toBe("first")
})
