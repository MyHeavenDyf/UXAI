import { describe, expect, test } from "bun:test"
import type { Message } from "@opencode-ai/sdk/v2/client"
import {
  groupChildMessagesByTask,
  messagesInTaskWindow,
  taskDisplayStatus,
  taskResultOf,
} from "./task-call"
import type { PartLike } from "./visible-message"

const userMessage = (id: string, created = 1): Message => ({
  id,
  sessionID: "ses_child",
  role: "user",
  time: { created },
  agent: "octo_code",
  model: { providerID: "openai", modelID: "gpt" },
})

const assistantMessage = (id: string, created = 2): Message => ({
  id,
  sessionID: "ses_child",
  role: "assistant",
  time: { created },
  parentID: "msg_user",
  modelID: "gpt",
  providerID: "openai",
  mode: "primary",
  agent: "octo_code",
  path: { cwd: "/", root: "/" },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
})

const taskPrompt = (id: string, callID: string): PartLike => ({
  id,
  type: "text",
  text: "task prompt",
  metadata: { task_call_id: callID },
})

const plainText = (id: string): PartLike => ({ id, type: "text", text: "continue" })

describe("taskResultOf", () => {
  test("parses normal, partial and error task results", () => {
    expect(taskResultOf("task_id: ses_1\n\n<task_result>\nfull report\n</task_result>")).toEqual({
      status: undefined,
      content: "full report",
    })
    expect(taskResultOf('<task_result status="partial">\npart\n</task_result>')).toEqual({
      status: "partial",
      content: "part",
    })
    expect(taskResultOf('<task_result status="error">\nfailed\n</task_result>')).toEqual({
      status: "error",
      content: "failed",
    })
  })
})

describe("groupChildMessagesByTask", () => {
  test("keeps task_id reuse turns separate by real task call marker", () => {
    const messages = [
      userMessage("msg_task_a"),
      assistantMessage("msg_a1"),
      userMessage("msg_continue"),
      assistantMessage("msg_a2"),
      userMessage("msg_task_b"),
      assistantMessage("msg_b1"),
    ]
    const parts: Record<string, PartLike[]> = {
      msg_task_a: [taskPrompt("prt_a", "call_a")],
      msg_a1: [],
      msg_continue: [plainText("prt_continue")],
      msg_a2: [],
      msg_task_b: [taskPrompt("prt_b", "call_b")],
      msg_b1: [],
    }
    const grouped = groupChildMessagesByTask(messages, (id) => parts[id])

    expect(grouped.groups.get("call_a")?.map((message) => message.id)).toEqual([
      "msg_task_a",
      "msg_a1",
      "msg_continue",
      "msg_a2",
    ])
    expect(grouped.groups.get("call_b")?.map((message) => message.id)).toEqual(["msg_task_b", "msg_b1"])
    expect(grouped.unmarked).toEqual([])
  })
})

describe("taskDisplayStatus", () => {
  test("does not treat a partial/error result as done just because output exists", () => {
    expect(
      taskDisplayStatus({
        stateStatus: "completed",
        metadata: { taskStatus: "pending" },
        output: "<task_result>partial</task_result>",
      }),
    ).toBe("partial")
    expect(
      taskDisplayStatus({
        stateStatus: "completed",
        metadata: { taskStatus: "complete" },
        output: '<task_result status="partial">partial</task_result>',
      }),
    ).toBe("partial")
    expect(
      taskDisplayStatus({
        stateStatus: "completed",
        metadata: { taskStatus: "failed" },
        output: "<task_result>error</task_result>",
      }),
    ).toBe("error")
    expect(
      taskDisplayStatus({
        stateStatus: "completed",
        metadata: { taskStatus: "unknown" },
        output: "<task_result>unknown</task_result>",
      }),
    ).toBe("unknown")
  })

  test("uses tool terminal state for running/cancelled and normal completion", () => {
    expect(taskDisplayStatus({ stateStatus: "running" })).toBe("running")
    expect(taskDisplayStatus({ stateStatus: "error", stateError: "Cancelled" })).toBe("cancelled")
    expect(taskDisplayStatus({ stateStatus: "error", stateError: "boom" })).toBe("error")
    expect(
      taskDisplayStatus({
        stateStatus: "completed",
        metadata: { taskStatus: "complete" },
        output: "<task_result>done</task_result>",
      }),
    ).toBe("done")
  })
})

describe("messagesInTaskWindow", () => {
  test("keeps only messages created inside the task call window", () => {
    const messages = [
      userMessage("old", 100),
      userMessage("during", 200),
      assistantMessage("after", 400),
    ]
    expect(messagesInTaskWindow(messages, 150, 300).map((message) => message.id)).toEqual(["during"])
  })
})
