import { describe, expect, test } from "bun:test"
import { toWithParts } from "../../src/runtime/memory"
import { needsSessionModelSelect } from "../../src/runtime/session-view"
import { inspectMessages } from "../../src/server/routes/instance/message-inspect"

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
})
