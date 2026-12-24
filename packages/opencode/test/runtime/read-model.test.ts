import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { createServer } from "node:http"
import {
  buildMessageViews,
  getProjection,
  projectEvents,
  readTokenUsage,
  refreshSessionProjection,
  setProjectionTitle,
  visibleSessionTitle,
} from "../../src/runtime/read-model"
import { ControlPlane } from "../../src/runtime/control"
import { resetDatabase } from "../fixture/db"

const events = [
  { type: "permission/preset", seq: 0, time: 10, data: { preset: "workspace-write" } },
  { type: "turn/start", seq: 1, time: 20, data: { turn: 1 } },
  { type: "user/message", seq: 2, time: 30, data: { id: "msg_u", role: "user", content: [{ type: "text", text: "问题" }] } },
  { type: "assistant/message", seq: 3, time: 40, data: { turn: 1, step: 1, message: { id: "msg_a", role: "assistant", content: [{ type: "text", text: "回答" }, { type: "tool-call", id: "call_1", name: "read", arguments: "{}" }] } } },
  { type: "tool/call", seq: 4, time: 50, data: { callId: "call_1", name: "read", arguments: "{}" } },
  { type: "tool/result", seq: 5, time: 60, data: { message: { toolCallId: "call_1", content: [{ type: "text", text: "文件内容" }], isError: false } } },
  { type: "session/title", seq: 6, time: 70, data: { title: "会话标题" } },
  { type: "turn/end", seq: 7, time: 80, data: { turn: 1, reason: { kind: "completed" } } },
]

describe("runtime read model title lock", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  const identity = { octoSessionID: "ses_octo", directory: "/tmp/lock", migrated: false }

  test("a rename that lands while a refresh is reading the log wins", async () => {
    // The refresh reads its base first, then awaits the event log; a rename in
    // that window used to be overwritten (and the lock cleared) by the write.
    const gate = Promise.withResolvers<void>()
    const control = {
      events: async () => {
        await gate.promise
        return { events: [{ type: "session/title", seq: 1, time: 10, data: { title: "dsh auto title" } }] }
      },
      state: async () => ({ running: false }),
    }

    const refreshing = refreshSessionProjection(control as never, {
      dshSessionID: "ses_lock",
      octoSessionID: identity.octoSessionID,
      directory: identity.directory,
      migrated: false,
    })
    await new Promise((resolve) => setTimeout(resolve, 10))

    // The user renames while the refresh is in flight.
    setProjectionTitle("ses_lock", "explicit title", identity)
    gate.resolve()

    const projection = await refreshing
    expect(projection.title).toBe("explicit title")
    expect(projection.titleLocked).toBe(true)
    expect(getProjection("ses_lock")?.title).toBe("explicit title")
  })

  test("an unlocked projection still follows DSH's own title", async () => {
    const control = {
      events: async () => ({ events: [{ type: "session/title", seq: 1, time: 10, data: { title: "dsh auto title" } }] }),
      state: async () => ({ running: false }),
    }
    const projection = await refreshSessionProjection(control as never, {
      dshSessionID: "ses_free",
      octoSessionID: identity.octoSessionID,
      directory: identity.directory,
      migrated: false,
    })
    expect(projection.title).toBe("dsh auto title")
    expect(projection.titleLocked).toBeUndefined()
  })

  test("M12.1-4-2 a fallback title made only of injected context is not shown", () => {
    const foreign = projectEvents([
      {
        type: "session/title",
        seq: 1,
        time: 10,
        data: { title: "[Workspace]: /Users/me/project", source: { kind: "fallback" } },
      },
    ])
    expect(foreign.title).toBeUndefined()

    const partial = projectEvents([
      {
        type: "session/title",
        seq: 1,
        time: 10,
        data: { title: "[Workspace]: /Users/me/project Fix the login bug", source: { kind: "fallback" } },
      },
    ])
    expect(partial.title).toBe("Fix the login bug")

    const provider = projectEvents([
      {
        type: "session/title",
        seq: 1,
        time: 10,
        data: { title: "[Workspace]: /Users/me/project", source: { kind: "provider", provider: "first-prompt" } },
      },
    ])
    expect(provider.title).toBe("[Workspace]: /Users/me/project")
  })

  test("stored fallback titles from injected context are sanitized on read", () => {
    expect(visibleSessionTitle("[Workspace]: /Users/me/project")).toBeUndefined()
    expect(visibleSessionTitle("[Workspace]: /Users/me/project Fix the login bug")).toBe("Fix the login bug")
    expect(visibleSessionTitle("[Workspace]: /Users/me/project", true)).toBe("[Workspace]: /Users/me/project")
    expect(visibleSessionTitle("")).toBeUndefined()
  })
})

describe("runtime read model", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("projects counts, title and last seq", () => {
    expect(projectEvents(events)).toEqual({
      lastSeq: 7,
      messageCount: 2,
      toolCallCount: 1,
      title: "会话标题",
      updatedAt: 80,
    })
  })

  test("continues an incremental projection from a base watermark", () => {
    const base = projectEvents(events.slice(0, 4))
    expect(base).toMatchObject({ lastSeq: 3, messageCount: 2, toolCallCount: 0 })
    // The tail overlaps the base by one event; it must not be counted twice.
    expect(projectEvents(events.slice(3), base)).toEqual(projectEvents(events))
  })

  test("keeps the base when no new events arrived", () => {
    const base = projectEvents(events)
    expect(projectEvents(events, base)).toEqual(base)
  })

  test("projects an empty log", () => {
    expect(projectEvents([])).toEqual({ lastSeq: 0, messageCount: 0, toolCallCount: 0, updatedAt: 0 })
  })

  test("builds message views and attaches tool output", () => {
    const views = buildMessageViews(events)
    expect(views.map((view) => view.role)).toEqual(["user", "assistant", "tool"])
    expect(views[0]).toMatchObject({ id: "msg_u", text: "问题", seq: 2 })
    expect(views[1]).toMatchObject({ id: "msg_a", text: "回答", seq: 3 })
    expect(views[2]!.tool).toEqual({
      callId: "call_1",
      name: "read",
      arguments: "{}",
      output: "文件内容",
      isError: false,
    })
  })

  test("reads the DSH token-meter projection", async () => {
    // A real control plane against a one-page runtime list: the reader has to
    // walk the list itself (M8 B-06).
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          items: [
            {
              sessionId: "ses_1",
              projections: {
                values: {
                  tokenUsage: { uncachedInputTokens: 120, outputTokens: 34, cacheReadTokens: 8, cacheWriteTokens: 2 },
                },
              },
            },
          ],
        }),
      )
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const address = server.address()
    const control = new ControlPlane({
      url: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`,
      token: "read-model",
    })
    try {
      expect(await readTokenUsage(control, "ses_1")).toEqual({
        uncachedInputTokens: 120,
        outputTokens: 34,
        cacheReadTokens: 8,
        cacheWriteTokens: 2,
      })
      expect(await readTokenUsage(control, "ses_missing")).toBeUndefined()
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test("ignores tool results without a matching call", () => {
    const views = buildMessageViews([
      { type: "tool/result", seq: 1, time: 1, data: { message: { toolCallId: "missing", content: [] } } },
    ])
    expect(views).toEqual([])
  })
})
