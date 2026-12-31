import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Bus } from "@/bus"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { attachRuntimeEventBridge } from "../../src/runtime/event-bridge"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { resetDatabase } from "../fixture/db"
import { tmpdir } from "../fixture/fixture"
import { scheduledResources } from "@/schedule/insight-resources"

type Seen = { type: string; properties: Record<string, unknown> }

const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

/** Collect bus events published for one directory while `run` emits runtime events. */
async function observe(directory: string, run: (emit: (event: unknown) => void) => void, settleMs = 50) {
  const seen: Seen[] = []
  const unsubscribe = await WithInstance.provide({
    directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const bus = yield* Bus.Service
          return yield* bus.subscribeAllCallback((event: Seen) => {
            seen.push(event)
          })
        }),
      ),
  })
  let emit: (event: unknown) => void = () => {}
  attachRuntimeEventBridge({
    provider: "p",
    model: "m",
    onAnyEvent: (listener: (event: unknown) => void) => {
      emit = listener
      return () => {
        emit = () => {}
      }
    },
  } as never)
  run((event) => emit(event))
  await new Promise((resolve) => setTimeout(resolve, settleMs))
  unsubscribe()
  return seen
}

describe("AT13 a dropped live stream is caught up at commit", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("durable stream records become deltas when no live chunk arrived", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    // No `part.delta` frames at all: the control-plane stream was dropped (a
    // reconnecting client must still see the whole answer, not an empty one).
    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh" })
      emit({
        type: "message.committed",
        sessionId: "ses_dsh",
        event: {
          type: "user/message",
          seq: 1,
          time: 10,
          data: { id: "u1", source: { kind: "user" }, content: [{ type: "text", text: "hi" }] },
        },
      })
      emit({
        type: "message.committed",
        sessionId: "ses_dsh",
        event: {
          type: "assistant/message",
          seq: 2,
          time: 30,
          data: {
            message: { id: "a1", source: { kind: "model" }, content: [{ type: "text", text: "hello world" }] },
            stream: [
              { type: "text-chunks", index: 0, texts: ["hello ", "world"] },
            ],
          },
        },
      })
    })

    const deltas = seen
      .filter((event) => event.type === "message.part.delta")
      .map((event) => String(event.properties.delta))
    expect(deltas.join("")).toBe("hello world")
    // Exactly the durable chunks, in order — no duplicate delta, no ghost row.
    expect(deltas).toEqual(["hello ", "world"])
    expect(seen.some((event) => event.type === "message.removed")).toBe(false)
    // The authoritative snapshot closes the sequence with the full text.
    const parts = seen.filter((event) => event.type === "message.part.updated")
    expect((parts.at(-1)!.properties.part as { text?: string }).text).toBe("hello world")
  })

  test("live chunks are not replayed a second time at commit", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh" })
      emit({
        type: "part.delta",
        sessionId: "ses_dsh",
        attemptId: "att-1",
        chunk: { type: "text-delta", index: 0, text: "live " },
      })
      emit({
        type: "message.committed",
        sessionId: "ses_dsh",
        event: {
          type: "assistant/message",
          seq: 2,
          time: 30,
          data: {
            message: { id: "a1", source: { kind: "model" }, content: [{ type: "text", text: "live text" }] },
            stream: [{ type: "text-chunks", index: 0, texts: ["live ", "text"] }],
          },
        },
      })
    })

    const deltas = seen.filter((event) => event.type === "message.part.delta")
    // Only the one live chunk; the durable records are not replayed on top.
    expect(deltas).toHaveLength(1)
  })
})

describe("runtime event bridge streaming rows", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("streams one provisional row per attempt and removes it at commit when the ids differ", async () => {
    await using tmp = await tmpdir()
    // Forked and DSH-native sessions have a product id distinct from the DSH id.
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })
    const delta = (text: string) => ({
      type: "part.delta",
      sessionId: "ses_dsh",
      attemptId: "att-1",
      chunk: { type: "text-delta", index: 0, text },
    })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh" })
      emit(delta("hel"))
      emit(delta("lo"))
      emit({
        type: "message.committed",
        sessionId: "ses_dsh",
        event: {
          type: "assistant/message",
          seq: 3,
          time: 30,
          data: { message: { id: "msg_final", source: { kind: "model" }, content: [{ type: "text", text: "hello" }] } },
        },
      })
    })

    const of = (type: string) => seen.filter((event) => event.type === type)
    const streamed = of("message.updated").filter((event) => (event.properties.info as { id: string }).id !== "msg_final")
    // Every delta reuses the same live state instead of starting a new row.
    expect(streamed).toHaveLength(1)
    expect(streamed[0]!.properties.sessionID).toBe("ses_octo")
    expect(of("message.part.delta")).toHaveLength(2)
    // The provisional row is addressed by the product id and cleaned up at commit.
    expect(of("message.removed")).toHaveLength(1)
    expect(of("message.removed")[0]!.properties).toEqual({
      sessionID: "ses_octo",
      messageID: (streamed[0]!.properties.info as { id: string }).id,
    })
    expect(of("message.updated").at(-1)!.properties.info).toMatchObject({ id: "msg_final", sessionID: "ses_octo" })
  })

  test("keeps each live assistant row strictly after the user row it answers", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    // Ids chosen so the assistant rows sort BEFORE the user row on an equal
    // `created`: consumers order by `created` and break ties by id, so a tied
    // assistant row is scanned outside its turn and renders as an empty reply.
    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh" })
      emit({
        type: "message.committed",
        sessionId: "ses_dsh",
        event: {
          type: "user/message",
          seq: 1,
          time: 10,
          data: { id: "zz-user", source: { kind: "user" }, content: [{ type: "text", text: "hi" }] },
        },
      })
      emit({
        type: "message.committed",
        sessionId: "ses_dsh",
        event: {
          type: "assistant/message",
          seq: 2,
          time: 30,
          data: { message: { id: "aa-first", source: { kind: "model" }, content: [{ type: "text", text: "one" }] } },
        },
      })
      emit({
        type: "message.committed",
        sessionId: "ses_dsh",
        event: {
          type: "assistant/message",
          seq: 3,
          time: 40,
          data: { message: { id: "bb-second", source: { kind: "model" }, content: [{ type: "text", text: "two" }] } },
        },
      })
    })

    const infos = seen
      .filter((event) => event.type === "message.updated")
      .map((event) => event.properties.info as { id: string; role: string; parentID?: string; time: { created: number } })
    const user = infos.find((info) => info.role === "user")!
    const assistants = infos.filter((info) => info.role === "assistant")
    expect(assistants).toHaveLength(2)
    for (const assistant of assistants) expect(assistant.parentID).toBe(user.id)
    expect(assistants[0]!.time.created).toBeGreaterThan(user.time.created)
    expect(assistants[1]!.time.created).toBeGreaterThan(assistants[0]!.time.created)
  })

  test("publishes live running/completed tool parts from the assistant's advertised calls", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh" })
      emit({
        type: "message.committed",
        sessionId: "ses_dsh",
        event: {
          type: "assistant/message",
          seq: 3,
          time: 30,
          data: {
            message: {
              id: "msg_a",
              source: { kind: "model", provider: "p", model: "m" },
              content: [
                { type: "text", text: "running" },
                {
                  type: "tool-call",
                  id: "c1",
                  name: "read",
                  arguments: JSON.stringify({ file_path: "/tmp/a.txt" }),
                },
              ],
            },
          },
        },
      })
      emit({
        type: "tool.called",
        sessionId: "ses_dsh",
        callId: "c1",
        name: "read",
        arguments: JSON.stringify({ file_path: "/tmp/a.txt" }),
      })
      emit({
        type: "tool.result",
        sessionId: "ses_dsh",
        callId: "c1",
        message: { toolCallId: "c1", content: [{ type: "text", text: "file body" }] },
      })
    })

    const toolParts = seen
      .filter((event) => event.type === "message.part.updated")
      .map((event) => (event.properties.part as { type?: string; state?: { status?: string; output?: string } }) ?? {})
      .filter((part) => part.type === "tool")
    expect(toolParts.some((part) => part.state?.status === "running")).toBe(true)
    expect(toolParts.some((part) => part.state?.status === "completed" && part.state?.output === "file body")).toBe(true)
  })

  test("bridges DSH session.status into product busy/idle and session.idle", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "session.status", sessionId: "ses_dsh", status: "running" })
      emit({ type: "session.status", sessionId: "ses_dsh", status: "idle" })
    })
    const statuses = seen
      .filter((event) => event.type === "session.status")
      .map((event) => event.properties as { sessionID: string; status: { type: string } })
    expect(statuses.map((event) => [event.sessionID, event.status.type])).toEqual([
      ["ses_octo", "busy"],
      ["ses_octo", "idle"],
    ])
    expect(seen.filter((event) => event.type === "session.idle")).toHaveLength(1)
  })

  test("captures a scheduled MCP resource link from a DSH tool result", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })
    const resources = new Map<string, string>()
    scheduledResources.set("ses_octo", { files: resources, tasks: new Set() })
    try {
      await observe(tmp.path, (emit) => {
        emit({
          type: "tool.called",
          sessionId: "ses_dsh",
          callId: "c1",
          name: "uxr-tool_get_task_result",
          arguments: "{}",
        })
        emit({
          type: "tool.result",
          sessionId: "ses_dsh",
          callId: "c1",
          message: {
            toolCallId: "c1",
            content: [
              {
                type: "resource_link",
                uri: "https://example.com/report.html",
                name: "report.html",
                mimeType: "text/html",
              },
            ],
          },
        })
      })
      expect(resources.get("https://example.com/report.html")).toBe("report.html")
    } finally {
      scheduledResources.delete("ses_octo")
    }
  })

  test("mirrors DSH todo/write into the product todo list", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const seen = await observe(tmp.path, (emit) => {
      emit({
        type: "raw",
        sessionId: "ses_dsh",
        seq: 7,
        eventType: "todo/write",
        data: { todos: [{ content: "write tests", status: "in_progress" }] },
      })
    })
    const todoEvents = seen.filter((event) => event.type === "todo.updated")
    expect(todoEvents).toHaveLength(1)
    expect(todoEvents[0]!.properties).toEqual({
      sessionID: "ses_octo",
      todos: [{ content: "write tests", status: "in_progress", priority: "medium" }],
    })
  })

  test("publishes a live compaction turn, its summary, and the continuation anchor", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh" })
      emit({
        type: "message.committed",
        sessionId: "ses_dsh",
        event: {
          type: "user/message",
          seq: 1,
          time: 10,
          data: { id: "u1", source: { kind: "user" }, content: [{ type: "text", text: "hi" }] },
        },
      })
      emit({
        type: "raw",
        sessionId: "ses_dsh",
        seq: 2,
        eventType: "compaction/start",
        data: { compactionId: "cmp1", sourceCommandId: "cmd1", turn: 1 },
      })
      emit({
        type: "raw",
        sessionId: "ses_dsh",
        seq: 3,
        eventType: "compaction/summary",
        data: {
          compactionId: "cmp1",
          sourceCommandId: "cmd1",
          provider: "p",
          model: "m",
          summary: [{ type: "text", text: "summary text" }],
        },
      })
      emit({
        type: "message.committed",
        sessionId: "ses_dsh",
        event: {
          type: "user/message",
          seq: 4,
          time: 20,
          data: {
            id: "checkpoint",
            source: { kind: "compact-checkpoint", compactionId: "cmp1", sourceCommandId: "cmd1" },
            content: [{ type: "text", text: "<summary>internal</summary>" }],
          },
        },
      })
      emit({
        type: "raw",
        sessionId: "ses_dsh",
        seq: 5,
        eventType: "compaction/end",
        data: { compactionId: "cmp1" },
      })
      emit({
        type: "message.committed",
        sessionId: "ses_dsh",
        event: {
          type: "assistant/message",
          seq: 6,
          time: 40,
          data: { message: { id: "after", content: [{ type: "text", text: "after compaction" }] } },
        },
      })
    })

    const messages = new Map<string, Record<string, unknown>>()
    const parts: Record<string, unknown>[] = []
    for (const event of seen) {
      if (event.type === "message.updated") {
        const info = event.properties.info as { id: string; role: string }
        messages.set(info.id, event.properties.info as Record<string, unknown>)
      }
      if (event.type === "message.part.updated") {
        parts.push(event.properties.part as Record<string, unknown>)
      }
    }
    const summaryID = [...messages.keys()].find((id) => id.includes("compaction_summary"))
    expect(summaryID).toBeDefined()
    expect(messages.get(summaryID!)).toMatchObject({ role: "assistant", summary: true, finish: "stop" })
    const continueID = [...messages.keys()].find((id) => id.includes("compaction_continue"))
    expect(continueID).toBeDefined()
    expect(messages.get("msg_after")).toMatchObject({ parentID: continueID })
    expect(parts.some((part) => part.type === "compaction")).toBe(true)
    expect(parts.some((part) => (part.metadata as { compaction_continue?: boolean } | undefined)?.compaction_continue)).toBe(true)
    expect(seen.some((event) => event.type === "session.compacted")).toBe(true)
  })

  test("publishes a failed compaction attempt that has no checkpoint", async () => {
    await using tmp = await tmpdir()
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const seen = await observe(tmp.path, (emit) => {
      emit({ type: "turn.started", sessionId: "ses_dsh" })
      emit({
        type: "raw",
        sessionId: "ses_dsh",
        seq: 2,
        eventType: "compaction/start",
        data: { compactionId: "cmp1", sourceCommandId: "cmd1", turn: null },
      })
      emit({
        type: "raw",
        sessionId: "ses_dsh",
        seq: 3,
        eventType: "compaction/end",
        data: { compactionId: "cmp1", sourceCommandId: "cmd1", turn: null, error: "summarization failed" },
      })
    })

    const messages = new Map<string, Record<string, unknown>>()
    const parts: Record<string, unknown>[] = []
    for (const event of seen) {
      if (event.type === "message.updated") {
        const info = event.properties.info as { id: string }
        messages.set(info.id, event.properties.info as Record<string, unknown>)
      }
      if (event.type === "message.part.updated") parts.push(event.properties.part as Record<string, unknown>)
    }
    const summaryID = [...messages.keys()].find((id) => id.includes("compaction_summary"))
    expect(summaryID).toBeDefined()
    expect(messages.get(summaryID!)).toMatchObject({ role: "assistant", summary: true, finish: "error" })
    expect(parts.some((part) => part.type === "compaction" && part.auto === false)).toBe(true)
    expect(parts.some((part) => part.type === "text" && part.text === "/compact")).toBe(true)
    // A refusal is not a completed compaction.
    expect(seen.some((event) => event.type === "session.compacted")).toBe(false)
  })

  test("keeps the post-compaction estimate complete when the turn commits", async () => {
    await using tmp = await tmpdir({
      config: {
        provider: {
          "octo-bridge-estimate": {
            npm: "@ai-sdk/openai-compatible",
            name: "Octo Bridge Estimate",
            options: { baseURL: "http://127.0.0.1:1/v1", apiKey: "estimate-key" },
            models: { m: { name: "M", limit: { context: 100_000, input: 80_000, output: 4_000 } } },
          },
        },
      },
    })
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh", octoSessionID: "ses_octo", directory: tmp.path, migrated: false })

    const seen = await observe(
      tmp.path,
      (emit) => {
        emit({ type: "turn.started", sessionId: "ses_dsh" })
        emit({
          type: "message.committed",
          sessionId: "ses_dsh",
          event: {
            type: "assistant/message",
            seq: 1,
            time: 10,
            data: {
              message: {
                id: "a1",
                source: { kind: "model", provider: "octo-bridge-estimate", model: "m" },
                content: [{ type: "text", text: "before" }],
              },
              usage: { inputTokens: 70_000, outputTokens: 100 },
            },
          },
        })
        emit({ type: "raw", sessionId: "ses_dsh", seq: 2, eventType: "compaction/start", data: { compactionId: "cmp1", turn: 1 } })
        emit({
          type: "raw",
          sessionId: "ses_dsh",
          seq: 3,
          eventType: "compaction/summary",
          data: {
            compactionId: "cmp1",
            provider: "octo-bridge-estimate",
            model: "m",
            summary: [{ type: "text", text: "summary text" }],
            shadowedRange: { start: 1, end: 1 },
            shadowedSeqs: [1],
            shadowedTokenCount: 60_000,
            usage: { inputTokens: 70_000, outputTokens: 500 },
          },
        })
        emit({
          type: "message.committed",
          sessionId: "ses_dsh",
          event: {
            type: "user/message",
            seq: 4,
            time: 20,
            data: { id: "checkpoint", source: { kind: "compact-checkpoint", compactionId: "cmp1" }, content: [] },
          },
        })
        emit({ type: "raw", sessionId: "ses_dsh", seq: 5, eventType: "compaction/end", data: { compactionId: "cmp1", turn: 1 } })
        emit({
          type: "message.committed",
          sessionId: "ses_dsh",
          event: {
            type: "assistant/message",
            seq: 6,
            time: 40,
            data: { message: { id: "after", content: [{ type: "text", text: "after compaction" }] } },
          },
        })
      },
      2_000,
    )

    const compactionParts = seen
      .filter((event) => event.type === "message.part.updated")
      .map((event) => event.properties.part as Record<string, unknown>)
      .filter((part) => part.type === "compaction")
    // The anchor is published when its checkpoint commits (no estimate yet),
    // again at `compaction/end` and once more when the turn commits: both later
    // snapshots carry the complete estimate, and the last one is what stays.
    expect(compactionParts.length).toBeGreaterThan(2)
    expect(compactionParts.filter((part) => part.estimated_limit !== undefined).length).toBeGreaterThanOrEqual(2)
    expect(compactionParts.at(-1)).toMatchObject({
      estimated_tokens: 10_500,
      estimated_limit: 80_000,
      estimated_model_id: "m",
    })
    const estimated = seen.filter((event) => event.type === "session.compaction.estimated")
    expect(estimated).toHaveLength(1)
    expect(estimated[0]!.properties).toMatchObject({ sessionID: "ses_octo", tokens: 10_500, limit: 80_000 })
  })
})
