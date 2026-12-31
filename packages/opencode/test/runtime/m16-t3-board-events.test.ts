import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { isTeamTaskEvent } from "../../src/runtime/agent-task-events"

/**
 * M16-T3: the board event stream reacts to native `team/task` journal events
 * (DSH appends one to the root session log on every task-board mutation —
 * public surface ①) instead of a 2-second timer. The slow interval stays as a
 * missed-notification backstop and the first read remains the cold-start seed.
 */

const hono = readFileSync("src/server/routes/instance/agent-tasks.ts", "utf8")
const httpapi = readFileSync("src/server/routes/instance/httpapi/handlers/agent-tasks.ts", "utf8")

describe("M16-T3 board event nativeness", () => {
  test("isTeamTaskEvent matches only raw team/task journal appends", () => {
    expect(isTeamTaskEvent({ type: "raw", eventType: "team/task" })).toBe(true)
    expect(isTeamTaskEvent({ type: "raw", eventType: "team/mode" })).toBe(false)
    expect(isTeamTaskEvent({ type: "raw", eventType: "turn/start" })).toBe(false)
    expect(isTeamTaskEvent({ type: "turn.started" })).toBe(false)
    expect(isTeamTaskEvent({ type: "raw" })).toBe(false)
  })

  test("the Hono board stream subscribes to team/task events with a backstop", () => {
    expect(hono).toContain("onTeamTaskEvents(Instance.directory")
    expect(hono).toContain("void pollBoard()")
    // The backstop interval is 15 seconds (a missed-notification safety net).
    expect(hono).toContain("pollBoard(), 15_000")
    expect(hono).not.toContain("pollBoard(), 2_000")
  })

  test("the httpapi board stream merges team/task triggers with a backstop", () => {
    expect(httpapi).toContain("onTeamTaskEvents(directory")
    expect(httpapi).toContain('Stream.tick("15 seconds")')
    expect(httpapi).not.toContain('Stream.tick("2 seconds")')
  })

  test("both stacks keep the unsubscribe in their abort path", () => {
    expect(hono).toContain("boardEvents?.()")
    // R2 修复后 httpapi 侧改在 handler Effect 内订阅、以 scope finalizer 退订
    // (Stream.callback 的 setup 即退订双 bug 见 runtime.ts events 同款)。
    expect(httpapi).toContain("Effect.addFinalizer")
    expect(httpapi).toContain("stopBoardSignals")
  })
})
