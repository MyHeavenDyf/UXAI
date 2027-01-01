import { describe, expect, test } from "bun:test"
import { NATIVE_GATED_TOOLS, nativeWriteRuleset } from "@/runtime/approval"
import { evaluate } from "@/permission/evaluate"
import type { Ruleset } from "@/permission"

const blanket: Ruleset = [{ permission: "*", pattern: "*", action: "allow" }]

describe("native write gate", () => {
  test("the host gates bash and the native write tools", () => {
    expect([...NATIVE_GATED_TOOLS].sort()).toEqual(["apply_patch", "bash", "edit", "write"])
  })

  test("a blanket allow does not admit a native write silently", () => {
    for (const tool of ["write", "edit", "apply_patch"]) {
      expect(evaluate(tool, tool, nativeWriteRuleset(tool, blanket, true)).action).toBe("ask")
    }
  })

  test("an explicit rule for the tool still decides", () => {
    const allow: Ruleset = [...blanket, { permission: "write", pattern: "*", action: "allow" }]
    expect(nativeWriteRuleset("write", allow, true)).toBe(allow)
    expect(evaluate("write", "write", nativeWriteRuleset("write", allow, true)).action).toBe("allow")
    const deny: Ruleset = [...blanket, { permission: "edit", pattern: "*", action: "deny" }]
    expect(evaluate("edit", "edit", nativeWriteRuleset("edit", deny, true)).action).toBe("deny")
  })

  test("bash and DSH's own approval requests keep the ruleset as it is", () => {
    expect(nativeWriteRuleset("bash", blanket, true)).toBe(blanket)
    expect(nativeWriteRuleset("write", blanket)).toBe(blanket)
  })

  test("a pattern-scoped rule for the tool is explicit too", () => {
    const scoped: Ruleset = [...blanket, { permission: "write", pattern: "output/**", action: "allow" }]
    expect(nativeWriteRuleset("write", scoped, true)).toBe(scoped)
  })
})
