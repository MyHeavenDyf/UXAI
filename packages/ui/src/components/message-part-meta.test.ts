import { describe, expect, test } from "bun:test"
import { commandState, readCommandMetadata, unwrapMetaTool } from "./message-part-meta"

describe("unwrapMetaTool", () => {
  test("unwraps execute_tool envelope to the inner tool and params", () => {
    expect(
      unwrapMetaTool("execute_tool", {
        tool_name: "bash",
        params: { command: "echo hi", description: "echo test" },
      }),
    ).toEqual({ tool: "bash", input: { command: "echo hi", description: "echo test" } })
  })

  test("defaults missing params to an empty object", () => {
    expect(unwrapMetaTool("execute_tool", { tool_name: "bash" })).toEqual({ tool: "bash", input: {} })
  })

  test("returns undefined for non-meta tools", () => {
    expect(unwrapMetaTool("bash", { command: "echo hi" })).toBeUndefined()
    expect(unwrapMetaTool("search_tools", { query: "select:bash" })).toBeUndefined()
  })

  test("returns undefined when envelope is malformed", () => {
    // pending 流式态 input 是 JSON 字符串,必须判型
    expect(unwrapMetaTool("execute_tool", '{"tool_name":"bash"}')).toBeUndefined()
    expect(unwrapMetaTool("execute_tool", null)).toBeUndefined()
    expect(unwrapMetaTool("execute_tool", { tool_name: "" })).toBeUndefined()
    expect(unwrapMetaTool("execute_tool", { tool_name: 123 })).toBeUndefined()
    expect(unwrapMetaTool("execute_tool", { params: { command: "echo" } })).toBeUndefined()
  })
})


describe("readCommandMetadata", () => {
  test("keeps the command input and its direct output apart", () => {
    expect(
      readCommandMetadata({
        type: "text",
        text: "/goal write a report",
        metadata: {
          command: {
            id: "cmd-1",
            name: "goal",
            arguments: " write a report",
            kind: "success",
            result: "Goal created",
            done: true,
          },
        },
      }),
    ).toEqual({
      id: "cmd-1",
      name: "goal",
      arguments: " write a report",
      kind: "success",
      result: "Goal created",
      done: true,
    })
  })

  test("a command/done-only row has output but no input", () => {
    expect(
      readCommandMetadata({
        type: "text",
        text: "Goal created",
        metadata: { command: { id: "cmd-1", kind: "success", result: "Goal created", done: true } },
      }),
    ).toEqual({ id: "cmd-1", kind: "success", result: "Goal created", done: true })
  })

  test("ignores parts without a command record", () => {
    expect(readCommandMetadata({ type: "text", text: "hello" })).toBeUndefined()
    expect(readCommandMetadata({ type: "text", metadata: { command: "goal" } })).toBeUndefined()
    expect(readCommandMetadata(undefined)).toBeUndefined()
  })

  test("maps running, success and failure to the status states", () => {
    expect(commandState({ done: false })).toBe("running")
    expect(commandState({ done: true, kind: "success" })).toBe("ok")
    expect(commandState({ done: true, kind: "error" })).toBe("error")
  })
})
