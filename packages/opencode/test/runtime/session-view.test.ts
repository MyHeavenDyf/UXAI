import { describe, expect, test } from "bun:test"
import { toWithParts } from "../../src/runtime/memory"
import { mergedQueueEditContent, needsSessionModelSelect, toolSourceOf } from "../../src/runtime/session-view"
import { inspectMessages } from "../../src/server/routes/instance/message-inspect"

describe("queued item edit", () => {
  test("keeps every non-text block bound to the item", () => {
    const content = [
      { type: "text", text: "old" },
      { type: "image", attachment: { attachmentId: "att-1", mediaType: "image/png", bytes: 12 } },
      { type: "file", attachment: { attachmentId: "att-2" } },
    ]
    expect(mergedQueueEditContent(content, "new")).toEqual([
      { type: "text", text: "new" },
      { type: "image", attachment: { attachmentId: "att-1", mediaType: "image/png", bytes: 12 } },
      { type: "file", attachment: { attachmentId: "att-2" } },
    ])
  })

  test("a text-only item stays text-only", () => {
    expect(mergedQueueEditContent([{ type: "text", text: "old" }], "new")).toEqual([{ type: "text", text: "new" }])
  })

  test("the old text never survives a second edit", () => {
    const once = mergedQueueEditContent([{ type: "text", text: "old" }, { type: "image" }], "new")
    expect(mergedQueueEditContent(once, "newer")).toEqual([{ type: "text", text: "newer" }, { type: "image" }])
  })
})

describe("tool source", () => {
  test("an MCP tool names its server", () => {
    expect(toolSourceOf("mcp__uxr-tool__echo")).toEqual({ kind: "mcp", server: "uxr-tool" })
    expect(toolSourceOf("mcp__pixso__echo")).toEqual({ kind: "mcp", server: "pixso" })
  })

  test("a tool name that is not an MCP tool is a built-in", () => {
    expect(toolSourceOf("read")).toEqual({ kind: "builtin" })
    expect(toolSourceOf("plugin_tool_a")).toEqual({ kind: "builtin" })
    expect(toolSourceOf("mcp__only")).toEqual({ kind: "builtin" })
  })

  test("two servers exposing the same tool name stay distinguishable", () => {
    expect(toolSourceOf("mcp__a__echo")).not.toEqual(toolSourceOf("mcp__b__echo"))
  })
})

const events = [
  { type: "request/header", seq: 1, time: 10, data: { header: { config: { provider: "octo", model: "m1" } } } },
  { type: "user/message", seq: 2, time: 20, data: { id: "session-1-u1", content: [{ type: "text", text: "hi" }] } },
  {
    type: "assistant/message",
    seq: 3,
    time: 30,
    data: {
      message: {
        id: "session-1-a1",
        source: { provider: "octo", model: "m1" },
        content: [
          { type: "text", text: "yo" },
          { type: "reasoning", text: "think" },
        ],
      },
    },
  },
]

describe("DSH event log → product message rows", () => {
  test("produces rows that satisfy the MessageV2 response schema", () => {
    const rows = toWithParts(events, "ses_view", { directory: "/tmp/ws" })
    // `inspectMessages` is what both HTTP backends run on a history page; a row
    // it rejects would be dropped from the product's message view.
    expect(inspectMessages(rows).invalid).toEqual([])

    const [user, assistant] = rows
    expect(user?.info.role).toBe("user")
    expect(assistant?.info.role).toBe("assistant")
    expect(assistant?.parts.map((part) => part.type)).toEqual(["text", "reasoning"])
    // Ids are normalized to OctoAgent's prefixes so client-side validation holds.
    expect(user?.info.id.startsWith("msg")).toBe(true)
    expect(user?.parts[0]?.id.startsWith("prt")).toBe(true)
  })

  test("fills the assistant fields DSH does not record", () => {
    const [, assistant] = toWithParts(events, "ses_view", { directory: "/tmp/ws" })
    const info = assistant?.info as unknown as Record<string, unknown>
    expect(info.parentID).toBe("msg_session-1-u1")
    expect(info.path).toEqual({ cwd: "/tmp/ws", root: "/tmp/ws" })
    expect(info.cost).toBe(0)
    expect(info.tokens).toEqual({ input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } })
    expect(info.providerID).toBe("octo")
    expect(info.modelID).toBe("m1")
  })

  test("projects tool calls and results as tool parts", () => {
    const rows = toWithParts(
      [
        events[1]!,
        { type: "tool/call", seq: 4, time: 40, data: { callId: "c1", name: "bash", arguments: '{"command":"ls"}' } },
        {
          type: "tool/result",
          seq: 5,
          time: 50,
          data: { message: { toolCallId: "c1", content: [{ type: "text", text: "file.txt" }] } },
        },
        { type: "tool/call", seq: 6, time: 60, data: { callId: "c2", name: "websearch", arguments: "not json" } },
        {
          type: "tool/result",
          seq: 7,
          time: 70,
          data: { message: { toolCallId: "c2", isError: true, content: [{ type: "text", text: "boom" }] } },
        },
        { type: "tool/call", seq: 8, time: 80, data: { callId: "c3", name: "read", arguments: "{}" } },
        events[2]!,
      ],
      "ses_view",
      { directory: "/tmp/ws" },
    )

    expect(inspectMessages(rows).invalid).toEqual([])
    const assistant = rows.at(-1)!
    const tools = assistant.parts.filter((part) => part.type === "tool") as Array<{
      callID: string
      tool: string
      state: { status: string; output?: string; error?: string; input: Record<string, unknown> }
    }>
    // Calls logged before the assistant message are attached to it, so the
    // product renders the tool run inside the assistant turn.
    expect(tools.map((part) => part.tool)).toEqual(["bash", "websearch", "read"])
    expect(tools[0]?.state).toMatchObject({ status: "completed", output: "file.txt", input: { command: "ls" } })
    expect(tools[1]?.state).toMatchObject({ status: "error", error: "boom", input: { raw: "not json" } })
    // A call without a result is still running.
    expect(tools[2]?.state.status).toBe("running")
  })

  test("keeps the user turn when no request header was logged", () => {
    const rows = toWithParts([events[1]!], "ses_view")
    expect(rows).toHaveLength(1)
    expect(inspectMessages(rows).invalid).toEqual([])
  })
})

describe("event paging (sixth review P1-02)", () => {
  test("reads a 100k+ event log in bounded pages without truncation", async () => {
    const { collectRuntimeEvents } = await import("../../src/runtime/session-view")
    const total = 100_050
    const pages: number[] = []
    const control = {
      async events(_sessionId: string, from = 0, limit = 5_000) {
        pages.push(limit)
        const end = Math.min(from + limit, total)
        return { events: Array.from({ length: end - from }, (_, index) => ({ seq: from + index, type: "user/message" })) }
      },
    }
    const events = await collectRuntimeEvents(control, "session-1")
    expect(events).toHaveLength(total)
    expect(Math.max(...pages)).toBe(5_000)
    expect(pages.length).toBe(Math.ceil(total / 5_000))
  })

  test("reads a session DSH never materialized as an empty log", async () => {
    const { collectRuntimeEvents } = await import("../../src/runtime/session-view")
    const { ControlPlaneError } = await import("../../src/runtime/control")
    // A product session is mapped before its first prompt; the SDK creates the
    // DSH session on that prompt, so the control plane has no log to open yet.
    const control = {
      async events() {
        throw new ControlPlaneError('session "ses_new" not found', 404, "session/not-found")
      },
    }
    expect(await collectRuntimeEvents(control, "ses_new")).toEqual([])
  })

  test("still fails on a control-plane error that is not a missing session", async () => {
    const { collectRuntimeEvents } = await import("../../src/runtime/session-view")
    const { ControlPlaneError } = await import("../../src/runtime/control")
    const control = {
      async events() {
        throw new ControlPlaneError("control-plane GET /session/events failed", 500)
      },
    }
    expect(collectRuntimeEvents(control, "ses_new")).rejects.toThrow("control-plane GET /session/events failed")
  })
})

describe("selectRuntimeModel", () => {
  const runtime = { provider: "volcengine", model: "deepseek-v4.1-flash" }

  test("does not re-select the model the runtime already runs", () => {
    // The composer sends its model on every prompt; re-selecting it made DSH
    // reject the second message with session/model-unavailable (HTTP 500).
    expect(needsSessionModelSelect(runtime, { providerID: "volcengine", modelID: "deepseek-v4.1-flash" })).toBe(false)
  })

  test("selects when the prompt switches provider or model", () => {
    expect(needsSessionModelSelect(runtime, { providerID: "other", modelID: "deepseek-v4.1-flash" })).toBe(true)
    expect(needsSessionModelSelect(runtime, { providerID: "volcengine", modelID: "other-model" })).toBe(true)
  })

  test("leaves selection alone when the prompt carries no model", () => {
    expect(needsSessionModelSelect(runtime, {})).toBe(false)
    expect(needsSessionModelSelect(runtime, { providerID: "volcengine" })).toBe(false)
  })

  test("selects when only the reasoning effort changes (M10-0-3b)", () => {
    const same = { providerID: "volcengine", modelID: "deepseek-v4.1-flash" }
    // The model is unchanged, so the old rule answered `false` and the effort
    // never reached DSH at all.
    expect(needsSessionModelSelect(runtime, same, { requested: "high", applied: undefined })).toBe(true)
    expect(needsSessionModelSelect(runtime, same, { requested: "high", applied: "low" })).toBe(true)
    // Unchanged model *and* unchanged effort must still not issue the RPC.
    expect(needsSessionModelSelect(runtime, same, { requested: "high", applied: "high" })).toBe(false)
    // No effort requested: the existing tolerance stays.
    expect(needsSessionModelSelect(runtime, same, { requested: undefined, applied: "high" })).toBe(false)
    expect(needsSessionModelSelect(runtime, same)).toBe(false)
  })
})

describe("assistant turn duration", () => {
  test("uses the preceding event time as created so the UI does not show 0 秒", () => {
    const rows = toWithParts(
      [
        { type: "user/message", seq: 1, time: 1_000, data: { id: "u1", content: [{ type: "text", text: "hi" }] } },
        {
          type: "assistant/message",
          seq: 2,
          time: 3_500,
          data: { message: { id: "a1", content: [{ type: "text", text: "yo" }] } },
        },
      ],
      "ses_duration",
    )
    // Turn starts at the user message, one millisecond later so that an id tie
    // break can never sort the reply before its prompt (ninth review P0-03).
    expect(rows[1]?.info.time).toEqual({ created: 1_001, completed: 3_500 })
  })

  test("a live commit projected alone uses the caller's turn boundary", () => {
    const rows = toWithParts(
      [
        {
          type: "assistant/message",
          seq: 9,
          time: 3_500,
          data: { message: { id: "a1", content: [{ type: "text", text: "live" }] } },
        },
      ],
      "ses_duration",
      { boundary: 1_000 },
    )
    expect(rows[0]?.info.time).toEqual({ created: 1_000, completed: 3_500 })
  })

  test("multi-step assistant rows start after the previous tool boundary", () => {
    const rows = toWithParts(
      [
        { type: "user/message", seq: 1, time: 1_000, data: { id: "u1", content: [{ type: "text", text: "hi" }] } },
        {
          type: "assistant/message",
          seq: 2,
          time: 2_000,
          data: { message: { id: "a1", content: [{ type: "text", text: "one" }] } },
        },
        { type: "tool/call", seq: 3, time: 2_500, data: { callId: "c1", name: "bash", arguments: "{}" } },
        {
          type: "tool/result",
          seq: 4,
          time: 3_000,
          data: { message: { toolCallId: "c1", content: [{ type: "text", text: "ok" }] } },
        },
        {
          type: "assistant/message",
          seq: 5,
          time: 4_000,
          data: { message: { id: "a2", content: [{ type: "text", text: "two" }] } },
        },
      ],
      "ses_duration",
    )
    const assistants = rows.filter((row) => row.info.role === "assistant")
    expect(assistants[0]?.info.time).toEqual({ created: 1_001, completed: 2_000 })
    expect(assistants[1]?.info.time).toEqual({ created: 3_000, completed: 4_000 })
  })
})
