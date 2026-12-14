import { expect, test } from "bun:test"
import type { Part, ToolPart } from "@opencode-ai/sdk/v2"
import { belongsToSubtask, insightCall, insightStatus, insightToolGroups } from "./insight-tool-groups"

const message = { messageID: "answer", sessionID: "session" }
function tool(id: string, name: string, input = {}): ToolPart {
  return { ...message, type: "tool", id, tool: name, callID: id, state: { status: "pending", raw: "", input } }
}

function groups(...parts: Part[]) {
  return insightToolGroups(parts.map((part) => ({ messageID: part.messageID, part })))
}

test("groups adjacent calls by actual tool and preserves all paragraph boundaries", () => {
  const first = tool("a", "bash")
  const result = groups(
    first,
    tool("b", "execute_tool", { tool_name: "bash", params: { command: "pwd" } }),
    { ...message, type: "text", id: "intro", text: "intro" },
    tool("c", "bash"),
    { ...message, type: "reasoning", id: "thought", text: "thought", time: { start: 1 } },
    tool("d", "bash"),
    tool("e", "read"),
    tool("f", "grep"),
  )
  expect(result[0].key).toBe(groups(first)[0].key)
  expect(
    result.map((group) => (group.type === "part" ? group.ref.partID : group.refs.map((ref) => ref.partID))),
  ).toEqual([["a", "b"], "intro", ["c"], "thought", ["d"], ["e"], ["f"]])
})

test("separates delegated tasks, interactive questions and tool discovery", () => {
  expect(groups(tool("a", "task"), tool("b", "task"), tool("c", "question")).map((group) => group.type)).toEqual([
    "insight",
    "insight",
    "part",
  ])
  expect(insightCall(tool("a", "search_tools")).label).toBe("查找工具")
  expect(insightCall(tool("b", "websearch")).label).toBe("网络搜索")
})

test("distinguishes cancellation, command exit codes and successful empty output", () => {
  const part = tool("a", "bash")
  const time = { start: 1, end: 2 }
  const state = { status: "completed" as const, title: "", input: {}, time, output: "", metadata: {} }
  expect(insightStatus(part)).toBe("running")
  expect(insightStatus({ ...part, state })).toBe("done")
  const missing = { ...state, metadata: { error: "not-found" } }
  expect(insightStatus({ ...tool("doc", "extract_document"), state: missing })).toBe("failed")
  expect(insightStatus({ ...tool("search", "glob"), state })).toBe("done")
  expect(insightStatus({ ...part, state: { ...state, metadata: { exit: 1 } } })).toBe("failed")
  expect(insightStatus({ ...part, state: { ...state, metadata: { exit: null, timedOut: true } } })).toBe("failed")
  expect(insightStatus({ ...part, state: { ...state, metadata: { exit: null, aborted: true } } })).toBe("cancelled")
  const legacy = { ...state, metadata: { exit: null } }
  expect(insightStatus({ ...part, state: legacy })).toBe("failed")
  const output = "(no output)\n\n<shell_metadata>\nUser aborted the command\n</shell_metadata>"
  expect(insightStatus({ ...part, state: { ...legacy, output } })).toBe("cancelled")
  expect(insightStatus({ ...part, state: { status: "error", time, input: {}, error: "Cancelled" } })).toBe("cancelled")
})

test("resumed tasks isolate records by prompt ID and fall back to execution time for old calls", () => {
  const state = { status: "completed" as const, title: "", input: {}, time: { start: 10, end: 20 }, output: "" }
  const task = (childMessageID?: string): ToolPart => ({
    ...tool("task", "task"),
    state: { ...state, metadata: { sessionId: "child", childMessageID } },
  })
  const reply = { parentID: "first", time: { created: 15 } }
  expect(belongsToSubtask(task("first"), reply)).toBe(true)
  expect(belongsToSubtask(task("second"), reply)).toBe(false)
  expect(belongsToSubtask(task(), reply)).toBe(true)
  expect(belongsToSubtask(task(), { ...reply, time: { created: 9 } })).toBe(false)
  expect(belongsToSubtask(task(), { ...reply, time: { created: 21 } })).toBe(false)
})
