import { expect, test } from "bun:test"
import { sanitizeDesignTrace, skillTraceFields, traceKey } from "../src/design-preview-trace"

test("the desktop retains only known preview diagnostics, never arbitrary input or errors", () => {
  const call = traceKey("call_demo")
  expect(call).not.toContain("call_demo")
  const event = { stage: "import.failed", reason: "copy_failed", call, errno: "EACCES" } as const
  expect(sanitizeDesignTrace({ ...event, path: "/private/design", args: { input: "##secret01##" } })).toEqual(event)
  for (const field of ["stage", "session", "turn", "call", "preview", "scope", "input", "reason", "errno", "files", "skill", "source", "skillKey", "agent"]) {
    expect(sanitizeDesignTrace({ ...event, [field]: "##secret01##" })).toBeUndefined()
  }
  expect(sanitizeDesignTrace(null)).toBeUndefined()
})

test("skill events retain the resource library identifier and correlate aliases without logging private names", () => {
  const name = "octoAgentDesignResourceLibrary"
  const id = "private-skill"
  expect(skillTraceFields(id, name)).toEqual({ skill: name, skillKey: traceKey(id) })
  expect(skillTraceFields("resource-library").skill).toBe("resourceLibrary")
  const event = { stage: "skill.call", source: "model", ...skillTraceFields(id, "private-label") } as const
  expect(sanitizeDesignTrace(event)).toEqual(event)
  expect(JSON.stringify(event)).not.toContain("private")
})
