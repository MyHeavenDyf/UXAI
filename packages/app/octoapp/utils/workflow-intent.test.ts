import { describe, expect, test } from "bun:test"
import { workflowIntentPart, workflowIntentText } from "./workflow-intent"

describe("M15 T4 workflow intent", () => {
  test("a selected workflow is a hidden context part with its mode", () => {
    const part = workflowIntentPart({ mode: "background" })
    expect(part?.metadata).toEqual({ context: true, workflow: "background" })
    expect(part?.synthetic).toBe(true)
    expect(part?.text).toContain("workflow tool")
  })

  test("no selection produces no part", () => {
    expect(workflowIntentPart(undefined)).toBeUndefined()
    expect(workflowIntentPart(null)).toBeUndefined()
    expect(workflowIntentText(undefined)).toBeUndefined()
  })
})
