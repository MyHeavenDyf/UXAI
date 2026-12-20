import { describe, expect, test } from "bun:test"
import { ROOT_AGENT_SCOPES, scopeForRootAgent } from "@/sidebar/scope"

describe("sidebar root agent scope mapping", () => {
  test("maps the audited root entry agents", () => {
    expect(scopeForRootAgent("octo_make")).toBe("make")
    expect(scopeForRootAgent("octo_make_plan")).toBe("make")
    expect(scopeForRootAgent("octo_insight")).toBe("insight")
    expect(scopeForRootAgent("octo_studio")).toBe("studio")
    expect(scopeForRootAgent("proto_triage")).toBe("pattern")
  })

  test("system/title helpers remain general instead of leaking into module lists", () => {
    expect(scopeForRootAgent("title")).toBe("general")
    expect(scopeForRootAgent("summary")).toBe("general")
    expect(scopeForRootAgent("compaction")).toBe("general")
    expect(scopeForRootAgent("octo_ai")).toBe("general")
  })

  test("child-only agent names are not guessed as root scopes", () => {
    expect(scopeForRootAgent("ict_pattern")).toBeUndefined()
    expect(scopeForRootAgent("octo_design")).toBeUndefined()
    expect(scopeForRootAgent("octo_code")).toBeUndefined()
    expect(scopeForRootAgent(null)).toBeUndefined()
    expect(ROOT_AGENT_SCOPES.octo_make).toBe("make")
  })
})
