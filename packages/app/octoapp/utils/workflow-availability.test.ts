import { describe, expect, test } from "bun:test"
import { WORKFLOW_TOOL_NAME, workflowToolAvailable } from "./workflow-availability"

describe("C02 workflow availability", () => {
  test("a live session that lists the workflow tool is available", () => {
    expect(workflowToolAvailable({ live: true, tools: ["bash", WORKFLOW_TOOL_NAME] })).toBe(true)
  })

  test("a live session without the tool is unavailable", () => {
    expect(workflowToolAvailable({ live: true, tools: ["bash", "read"] })).toBe(false)
    expect(workflowToolAvailable({ live: true, tools: [] })).toBe(false)
    expect(workflowToolAvailable({ live: true })).toBe(false)
  })

  test("a cold session is unavailable even when the tool name is present", () => {
    expect(workflowToolAvailable({ live: false, tools: [WORKFLOW_TOOL_NAME] })).toBe(false)
  })

  test("a missing or failed read is unavailable", () => {
    expect(workflowToolAvailable(undefined)).toBe(false)
  })

  test("only the exact tool name counts", () => {
    expect(workflowToolAvailable({ live: true, tools: ["workflow_run", "dsh-workflow"] })).toBe(false)
  })
})
