import { describe, expect, test } from "bun:test"
import { readExitCode } from "../../src/runtime/tool-outcome"
import { toWithParts } from "../../src/runtime/memory"
import { continueRecoveryPrompt } from "../../src/runtime/continue-recovery"

const events = [
  { type: "request/header", seq: 1, time: 10, data: { header: { config: { provider: "octo-test", model: "test-model" } } } },
  {
    type: "user/message",
    seq: 2,
    time: 20,
    data: { id: "msg_u", role: "user", source: { kind: "user" }, content: [{ type: "text", text: "问题" }] },
  },
  {
    type: "assistant/message",
    seq: 3,
    time: 30,
    data: {
      turn: 1,
      step: 1,
      message: {
        id: "msg_a",
        role: "assistant",
        source: { kind: "model", provider: "octo-test", model: "test-model" },
        content: [
          { type: "reasoning", text: "思考" },
          { type: "text", text: "回答" },
          { type: "tool-call", id: "call_1", name: "read", arguments: "{}" },
        ],
      },
    },
  },
]

describe("DSH event → MessageV2.WithParts materialization", () => {
  test("projects user and assistant messages with text and reasoning parts", () => {
    const messages = toWithParts(events, "ses_runtime")
    expect(messages).toHaveLength(2)

    const user = messages[0]!
    expect(user.info).toMatchObject({ id: "msg_u", sessionID: "ses_runtime", role: "user" })
    expect((user.info as { model?: { providerID: string; modelID: string } }).model).toEqual({
      providerID: "octo-test",
      modelID: "test-model",
    })
    expect(user.parts).toHaveLength(1)
    expect(user.parts[0]).toMatchObject({ type: "text", text: "问题", messageID: "msg_u" })

    const assistant = messages[1]!
    expect(assistant.info).toMatchObject({ id: "msg_a", role: "assistant", providerID: "octo-test", modelID: "test-model" })
    expect(assistant.parts.map((part) => part.type)).toEqual(["reasoning", "text", "tool"])
  })

  test("hides DSH context injections (runtime/skill/time), keeping real user turns", () => {
    const injected = [
      ...events.filter((event) => event.type === "request/header"),
      {
        type: "user/message",
        seq: 2,
        time: 20,
        data: { id: "msg_u", role: "user", source: { kind: "user" }, content: [{ type: "text", text: "hi" }] },
      },
      {
        type: "user/message",
        seq: 3,
        time: 21,
        data: { id: "msg_ctx", source: { kind: "runtime-context" }, content: [{ type: "text", text: "<system-reminder>session</system-reminder>" }] },
      },
      {
        type: "user/message",
        seq: 4,
        time: 22,
        data: { id: "msg_skill", source: { kind: "skill-catalog" }, content: [{ type: "text", text: "<system-reminder>skills</system-reminder>" }] },
      },
      {
        type: "user/message",
        seq: 5,
        time: 23,
        data: { id: "msg_time", source: { kind: "time-context" }, content: [{ type: "text", text: "Time sampled" }] },
      },
      events[2]!,
    ]
    const messages = toWithParts(injected, "ses_runtime")
    expect(messages.map((message) => message.info.role)).toEqual(["user", "assistant"])
    expect((messages[0]!.parts[0] as { text?: string }).text).toBe("hi")
  })

  test("A20 duplicate command completion is idempotent and a new command keeps its own bubble", () => {
    const rows = toWithParts(
      [
        { type: "command/run", seq: 1, time: 1_000, data: { commandId: "cmd-1", name: "goal", args: " first" } },
        { type: "command/done", seq: 2, time: 1_100, data: { commandId: "cmd-1", kind: "success", text: "created" } },
        // A duplicate delivery updates the same command record.
        { type: "command/done", seq: 3, time: 1_150, data: { commandId: "cmd-1", kind: "success", text: "created" } },
        { type: "command/run", seq: 4, time: 1_200, data: { commandId: "cmd-2", name: "goal", args: " second" } },
        { type: "command/done", seq: 5, time: 1_300, data: { commandId: "cmd-2", kind: "success", text: "created again" } },
      ],
      "ses_commands",
    )
    expect(rows).toHaveLength(2)
    expect(rows.map((row) => (row.parts[0] as { text?: string }).text)).toEqual(["/goal first", "/goal second"])
    expect(rows.map((row) => (row.parts[0] as { metadata?: { command?: Record<string, unknown> } }).metadata?.command)).toEqual([
      { id: "cmd-1", name: "goal", arguments: " first", kind: "success", result: "created", done: true },
      { id: "cmd-2", name: "goal", arguments: " second", kind: "success", result: "created again", done: true },
    ])
  })

  test("shows A07 inter-agent inbox messages in the child transcript", () => {
    const rows = toWithParts(
      [
        {
          type: "user/message",
          seq: 1,
          time: 10,
          data: {
            id: "agent_msg",
            source: { kind: "agent-message", form: "relay", senderSessionId: "ses_parent" },
            content: [{ type: "text", text: "Agent worker-a sent a message: please report status" }],
          },
        },
        {
          type: "user/message",
          seq: 2,
          time: 11,
          data: {
            id: "team_msg",
            source: { kind: "team-message", teamId: "team-1", messageId: "m-1", senderId: "ses_parent", senderName: "lead" },
            content: [{ type: "text", text: "team inbox note" }],
          },
        },
        {
          type: "user/message",
          seq: 3,
          time: 12,
          data: { id: "goal_ctx", source: { kind: "goal" }, content: [{ type: "text", text: "internal goal round" }] },
        },
      ],
      "ses_child",
    )
    expect(rows.map((row) => row.info.role)).toEqual(["user", "user"])
    expect((rows[0]!.parts[0] as { text?: string }).text).toContain("please report status")
    expect((rows[1]!.parts[0] as { text?: string }).text).toBe("team inbox note")
  })

  test("returns an empty list for a log without messages", () => {
    expect(toWithParts([{ type: "turn/start", seq: 0, time: 1, data: { turn: 1 } }], "ses_runtime")).toEqual([])
  })

  test("keeps `created` strictly increasing even when the user and assistant share a timestamp", () => {
    const sameTime = [
      { type: "user/message", seq: 1, time: 20, data: { id: "msg_zzz", source: { kind: "user" }, content: [] } },
      {
        type: "assistant/message",
        seq: 2,
        time: 20,
        data: { message: { id: "msg_aaa", source: { kind: "model" }, content: [{ type: "text", text: "hi" }] } },
      },
      {
        type: "assistant/message",
        seq: 3,
        time: 20,
        data: { message: { id: "msg_bbb", source: { kind: "model" }, content: [{ type: "text", text: "again" }] } },
      },
    ]
    const created = toWithParts(sameTime, "ses_runtime").map((row) => row.info.time.created)
    // Sorted by (created, id) an assistant row must never land before its user row.
    expect(created[1]).toBeGreaterThan(created[0]!)
    expect(created[2]).toBeGreaterThan(created[1]!)
    // The turn still starts at the user message time (within a millisecond).
    expect(created[1]! - created[0]!).toBeLessThanOrEqual(1)
  })

  test("aliases DSH tool names/arguments and keeps tool metadata", () => {
    const events = [
      {
        type: "user/message",
        seq: 1,
        time: 10,
        data: { id: "u1", source: { kind: "user" }, content: [{ type: "text", text: "hi" }] },
      },
      {
        type: "assistant/message",
        seq: 2,
        time: 20,
        data: {
          message: {
            id: "a1",
            source: { kind: "model", provider: "p", model: "m" },
            content: [
              { type: "text", text: "working" },
              { type: "tool-call", id: "c1", name: "write", arguments: JSON.stringify({ file_path: "/w/a.txt", content: "hi" }) },
              { type: "tool-call", id: "c2", name: "todo_write", arguments: JSON.stringify({ todos: [] }) },
              { type: "tool-call", id: "c3", name: "web_fetch", arguments: JSON.stringify({ url: "https://example.com" }) },
              { type: "tool-call", id: "c4", name: "ask_user_question", arguments: "{}" },
              {
                type: "tool-call",
                id: "c5",
                name: "subagent",
                arguments: JSON.stringify({ description: "d", prompt: "p", agent_preset: "octo_code" }),
              },
            ],
          },
        },
      },
      { type: "tool/call", seq: 3, time: 21, data: { callId: "c1", name: "write", arguments: "{}" } },
      {
        type: "tool/result",
        seq: 4,
        time: 30,
        data: {
          message: { toolCallId: "c1", content: [{ type: "text", text: "created" }] },
          meta: { operation: "create", path: "/w/a.txt" },
        },
      },
    ]
    const rows = toWithParts(events, "ses_runtime")
    const assistant = rows.at(-1)!
    const tools = assistant.parts.filter((part) => part.type === "tool") as Array<{
      tool: string
      state: { status: string; input: Record<string, unknown>; metadata?: Record<string, unknown> }
    }>
    expect(tools.map((part) => part.tool)).toEqual(["write", "todowrite", "webfetch", "question", "task"])
    expect(tools[0]?.state).toMatchObject({
      status: "completed",
      input: { filePath: "/w/a.txt" },
      metadata: { exists: false, path: "/w/a.txt" },
    })
    expect(tools[4]?.state.input).toMatchObject({ subagent_type: "octo_code", description: "d" })
    expect(tools[4]?.state.status).toBe("running")
  })

  test("projects usage, configured agent and the model that will serve the first user turn", () => {
    const rows = toWithParts(
      [
        {
          type: "user/message",
          seq: 1,
          time: 10,
          data: { id: "u1", source: { kind: "user" }, content: [{ type: "text", text: "hi" }] },
        },
        { type: "request/header", seq: 2, time: 11, data: { header: { config: { provider: "octo", model: "m1" } } } },
        {
          type: "assistant/message",
          seq: 3,
          time: 20,
          data: {
            usage: {
              inputTokens: 10,
              outputTokens: 20,
              reasoningTokens: 2,
              cacheReadTokens: 3,
              cacheWriteTokens: 4,
              totalTokens: 30,
            },
            message: {
              id: "a1",
              source: { kind: "model", provider: "octo", model: "m1" },
              content: [{ type: "text", text: "yo" }],
            },
          },
        },
      ],
      "ses_runtime",
      { agent: "octo_make" },
    )
    expect((rows[0]!.info as { model?: unknown }).model).toEqual({ providerID: "octo", modelID: "m1" })
    expect(rows[0]!.info.agent).toBe("octo_make")
    expect(rows[1]!.info.agent).toBe("octo_make")
    expect((rows[1]!.info as { tokens?: unknown }).tokens).toEqual({
      total: 30,
      input: 10,
      output: 20,
      reasoning: 2,
      cache: { read: 3, write: 4 },
    })
  })

  test("surfaces DSH interrupted assistants and failed/aborted turns as product errors", () => {
    const user = {
      type: "user/message",
      seq: 1,
      time: 10,
      data: { id: "u1", source: { kind: "user" }, content: [{ type: "text", text: "hi" }] },
    }
    const interrupted = toWithParts(
      [
        user,
        {
          type: "assistant/message",
          seq: 2,
          time: 20,
          data: {
            interrupted: true,
            message: { id: "a1", source: { kind: "model" }, content: [{ type: "text", text: "partial" }] },
          },
        },
        { type: "turn/end", seq: 3, time: 21, data: { reason: { kind: "aborted" } } },
      ],
      "ses_runtime",
    )
    expect((interrupted.at(-1)!.info as { error?: { name?: string } }).error?.name).toBe("MessageAbortedError")
    expect(interrupted.filter((row) => row.info.role === "assistant")).toHaveLength(1)

    const failed = toWithParts(
      [
        user,
        {
          type: "turn/end",
          seq: 2,
          time: 20,
          data: {
            reason: {
              kind: "error",
              error: { code: "CONTEXT_WINDOW_EXCEEDED", message: "too large" },
            },
          },
        },
      ],
      "ses_runtime",
    )
    expect((failed.at(-1)!.info as { error?: { name?: string; data?: { message?: string } } }).error).toMatchObject({
      name: "ContextOverflowError",
      data: { message: "too large" },
    })
  })

  test("hides non-user synthetic messages such as compaction checkpoints", () => {
    const rows = toWithParts(
      [
        {
          type: "user/message",
          seq: 1,
          time: 10,
          data: { id: "u1", source: { kind: "user" }, content: [{ type: "text", text: "hi" }] },
        },
        {
          type: "user/message",
          seq: 2,
          time: 11,
          data: {
            id: "checkpoint",
            source: { kind: "compact-checkpoint" },
            content: [{ type: "text", text: "<summary>internal</summary>" }],
          },
        },
        {
          type: "user/message",
          seq: 3,
          time: 12,
          data: { id: "reply", source: { kind: "user-question-reply" }, content: [{ type: "text", text: "yes" }] },
        },
      ],
      "ses_runtime",
    )
    // The checkpoint becomes an auto-compaction anchor (hidden from user lists
    // because it carries no text), never a transcript bubble with the summary.
    expect(rows.map((row) => row.info.role)).toEqual(["user", "user"])
    expect(rows[0]!.parts[0]).toMatchObject({ type: "text", text: "hi" })
    expect(rows[1]!.parts.map((part) => part.type)).toEqual(["compaction"])
  })

  test("projects image/file blocks as product attachment parts", () => {
    const rows = toWithParts(
      [
        {
          type: "user/message",
          seq: 1,
          time: 10,
          data: {
            id: "u1",
            source: { kind: "user" },
            content: [
              { type: "text", text: "look" },
              { type: "image", attachment: { attachmentId: "att_1", mediaType: "image/png", name: "pic.png" } },
              { type: "file", attachment: { attachmentId: "att_2", name: "doc.pdf" } },
            ],
          },
        },
      ],
      "ses_runtime",
    )
    const parts = rows[0]!.parts
    expect(parts.map((part) => part.type)).toEqual(["text", "file", "file"])
    expect(parts[1]).toMatchObject({ type: "file", mime: "image/png", filename: "pic.png", url: "" })
    expect(parts[2]).toMatchObject({ type: "file", mime: "application/octet-stream", filename: "doc.pdf", url: "" })
  })

  test("links a delegated task to its child session through the catalog", () => {
    const rows = toWithParts(
      [
        {
          type: "user/message",
          seq: 1,
          time: 10,
          data: { id: "u1", source: { kind: "user" }, content: [{ type: "text", text: "delegate" }] },
        },
        {
          type: "subagent/catalog",
          seq: 2,
          time: 11,
          data: { childId: "session-child", name: "agent-1", label: "Explore code" },
        },
        {
          type: "assistant/message",
          seq: 3,
          time: 20,
          data: {
            message: {
              id: "a1",
              source: { kind: "model" },
              content: [
                {
                  type: "tool-call",
                  id: "c1",
                  name: "subagent",
                  arguments: JSON.stringify({ description: "Explore", prompt: "look around" }),
                },
              ],
            },
          },
        },
        {
          type: "tool/result",
          seq: 4,
          time: 30,
          data: {
            message: { toolCallId: "c1", content: [{ type: "text", text: "started subagent agent-1" }] },
            meta: { kind: "activation", name: "agent-1" },
          },
        },
      ],
      "ses_runtime",
      { resolveSessionID: (dshSessionID) => (dshSessionID === "session-child" ? "ses_child" : undefined) },
    )
    const tool = rows.at(-1)!.parts.find((part) => part.type === "tool") as {
      state: { metadata?: { sessionId?: string } }
    }
    expect(tool.state.metadata?.sessionId).toBe("ses_child")
  })

  test("turns DSH compaction events into the product compaction turn and continuation anchor", () => {
    const rows = toWithParts(
      [
        {
          type: "user/message",
          seq: 1,
          time: 10,
          data: { id: "u1", source: { kind: "user" }, content: [{ type: "text", text: "hi" }] },
        },
        {
          type: "compaction/start",
          seq: 2,
          time: 20,
          data: { compactionId: "cmp1", sourceCommandId: "cmd1", turn: 1 },
        },
        {
          type: "compaction/summary",
          seq: 3,
          time: 21,
          data: {
            compactionId: "cmp1",
            sourceCommandId: "cmd1",
            provider: "p",
            model: "m",
            summary: [{ type: "text", text: "summary text" }],
          },
        },
        {
          type: "user/message",
          seq: 4,
          time: 22,
          data: {
            id: "checkpoint",
            source: { kind: "compact-checkpoint", compactionId: "cmp1", sourceCommandId: "cmd1" },
            content: [{ type: "text", text: "<summary>internal</summary>" }],
          },
        },
        { type: "compaction/end", seq: 5, time: 23, data: { compactionId: "cmp1" } },
        {
          type: "assistant/message",
          seq: 6,
          time: 40,
          data: { message: { id: "a2", content: [{ type: "text", text: "after" }] } },
        },
      ],
      "ses_runtime",
      { agent: "octo_make" },
    )
    expect(rows.map((row) => row.info.role)).toEqual(["user", "user", "assistant", "user", "assistant"])
    const compactionUser = rows[1]!
    expect(compactionUser.parts.map((part) => part.type)).toEqual(["compaction", "text"])
    expect(compactionUser.parts[0]).toMatchObject({ type: "compaction", auto: false })
    expect(compactionUser.parts[1]).toMatchObject({ type: "text", text: "/compact" })

    const summary = rows[2]!
    expect(summary.info).toMatchObject({ role: "assistant", parentID: "msg_checkpoint", summary: true, finish: "stop" })
    expect(summary.parts[0]).toMatchObject({ type: "text", text: "summary text" })

    const continuation = rows[3]!
    expect(continuation.parts[0]).toMatchObject({
      type: "text",
      synthetic: true,
      metadata: { compaction_continue: true },
    })
    const after = rows[4]!
    expect(after.info).toMatchObject({ role: "assistant", parentID: continuation.info.id })
  })
})

describe("memory extraction reads the event log in bounded pages (M8 B-09)", () => {
  test("no single 100k read, and the page size is the history page", async () => {
    const { extractForRuntimeSession } = await import("../../src/runtime/memory")
    const calls: Array<{ from?: number; limit?: number }> = []
    const control = {
      events: async (_sessionID: string, from?: number, limit?: number) => {
        calls.push({ from, limit })
        return {
          events: [
            {
              type: "user/message",
              seq: 1,
              time: 10,
              data: { id: "msg_only", role: "user", source: { kind: "user" }, content: [{ type: "text", text: "问题" }] },
            },
          ],
        }
      },
    }

    // One message is below the extraction minimum, so this stays on the cheap
    // path; what is asserted is how the log was read.
    // The shared preload hard-disables memory; this case needs the reader.
    const previous = process.env.OCTO_DISABLE_MEMORY
    delete process.env.OCTO_DISABLE_MEMORY
    try {
      const result = await extractForRuntimeSession({
        control: control as never,
        dshSessionID: "ses_paged",
        directory: process.cwd(),
      })

      expect(result).toEqual({ parsed: 0, applied: 0, outcome: "no-messages" })
      expect(calls).toEqual([{ from: 0, limit: 5_000 }])
    } finally {
      if (previous === undefined) delete process.env.OCTO_DISABLE_MEMORY
      else process.env.OCTO_DISABLE_MEMORY = previous
    }
  })
})

describe("DSH continue recovery projection", () => {
  const conversation = [
    {
      type: "user/message",
      seq: 1,
      time: 10,
      data: { id: "u1", source: { kind: "user" }, content: [{ type: "text", text: "do the task" }] },
    },
    {
      type: "assistant/message",
      seq: 2,
      time: 20,
      data: { message: { id: "a1", content: [{ type: "text", text: "partial" }] } },
    },
  ]

  test("hides the recovery prompt as the synthetic turn of the previous user message", () => {
    const rows = toWithParts(
      [
        ...conversation,
        {
          type: "user/message",
          seq: 3,
          time: 30,
          data: {
            id: "u2",
            source: { kind: "user" },
            content: [{ type: "text", text: continueRecoveryPrompt({ data: { message: "stream lost" } }) }],
          },
        },
        {
          type: "assistant/message",
          seq: 4,
          time: 40,
          data: { message: { id: "a2", content: [{ type: "text", text: "done" }] } },
        },
      ],
      "ses_runtime",
    )
    expect(rows.map((row) => row.info.role)).toEqual(["user", "assistant", "user", "assistant"])
    const recovery = rows[2]!
    expect(recovery.parts[0]).toMatchObject({
      type: "text",
      synthetic: true,
      metadata: { continue_recovery: true, recovery_root_user_message_id: "msg_u1" },
    })
    const text = (recovery.parts[0] as { text?: string }).text ?? ""
    expect(text).toContain("stream lost")
    expect(text).not.toContain("octo:continue-recovery")
  })

  test("mirrors DSH's turn/end outcome onto the turn's last assistant finish", () => {
    const completed = toWithParts(
      [...conversation, { type: "turn/end", seq: 3, time: 30, data: { reason: { kind: "completed" } } }],
      "ses_runtime",
    )
    expect(completed.at(-1)?.info).toMatchObject({ role: "assistant", finish: "stop" })

    const failed = toWithParts(
      [
        ...conversation,
        {
          type: "turn/end",
          seq: 3,
          time: 30,
          data: { reason: { kind: "error", error: { code: "API_ERROR", message: "stream lost" } } },
        },
      ],
      "ses_runtime",
    )
    expect(failed.at(-1)?.info).toMatchObject({ role: "assistant" })
    expect((failed.at(-1)?.info as { error?: unknown }).error).toBeDefined()
    expect((failed.at(-1)?.info as { finish?: string }).finish).toBeUndefined()
  })
})

test("F16 correlates out-of-order bash results and trusts structured exit codes", () => {
  const calls = ["a", "b", "c"].map((id) => ({ type: "tool-call", id, name: "bash", arguments: "{}" }))
  const result = (toolCallId: string, text: string, meta = {}) => ({
    type: "tool/result",
    data: { message: { toolCallId, content: [{ type: "text", text }] }, meta },
  })
  const rows = toWithParts([
    { type: "assistant/message", data: { message: { id: "a", content: calls } } },
    result("c", "failed\n[exit code: 1]\n"),
    result("b", "[exit code: 2]", { exitCode: 0 }),
    result("a", "[exit code: 1]\nmore output"),
  ], "ses_f16")
  expect(rows.flatMap((row) => row.parts)).toMatchObject([
    { callID: "a", state: { status: "completed" } },
    { callID: "b", state: { status: "completed", metadata: { exit: 0 } } },
    { callID: "c", state: { status: "error", error: "failed\n[exit code: 1]\n", metadata: { exit: 1 } } },
  ])
})

test("F16 interrupted bash calls cannot report clean exit evidence", () => {
  const message = { content: "[exit code: 0]" }
  expect(readExitCode({}, "bash", { ...message, isError: true })).toBeUndefined()
  expect(readExitCode({ meta: { timedOut: true, exitCode: 0 } }, "bash", message)).toBeUndefined()
  expect(readExitCode({ meta: { exit: null } }, "bash", message)).toBeUndefined()
})
