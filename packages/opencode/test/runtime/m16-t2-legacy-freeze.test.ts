import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * M16-T2: the legacy-engine freeze (task book V1.1 T2, decision D-124).
 *
 * Legacy is "fix-only": new capability lands on the native engine only, the
 * rollback switch stays available, and the legacy plan state machine stops
 * growing. These guards make the freeze a regression assertion.
 */

const repoRoot = (() => {
  let dir = import.meta.dir
  for (let depth = 0; depth < 10; depth++) {
    if (existsSync(join(dir, "packages", "octo-runtime"))) return dir
    const parent = join(dir, "..")
    if (parent === dir) break
    dir = parent
  }
  throw new Error(`cannot locate the repo root from ${import.meta.dir}`)
})()

/** The line count of the legacy plan state machine at the freeze (M16-T2). */
const FROZEN_TASK_PLAN_LINES = 2055

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".")) return []
    const full = join(dir, entry.name)
    return entry.isDirectory() ? filesUnder(full) : entry.name.endsWith(".ts") ? [full] : []
  })
}

describe("M16-T2 legacy freeze guards", () => {
  test("the legacy plan state machine does not grow (fix-only freeze)", () => {
    const source = readFileSync(join(repoRoot, "packages", "opencode", "src", "runtime", "task-plan.ts"), "utf8")
    const lines = source.split("\n").length
    expect(lines, `task-plan.ts grew to ${lines} lines; the legacy engine is frozen fix-only (D-124) — move new capability to the native engine`).toBeLessThanOrEqual(FROZEN_TASK_PLAN_LINES)
  })

  test("the engine mutual-exclusion table stays single-authority (octo-runtime)", () => {
    const plugin = readFileSync(join(repoRoot, "packages", "octo-runtime", "index.js"), "utf8")
    expect(plugin).toContain("const LEGACY_DENY =")
    expect(plugin).toContain("const NATIVE_DENY =")
    expect(plugin).toContain("const ENGINE_TOOLS = new Set([...LEGACY_DENY, ...NATIVE_DENY])")

    const hostDuplicates = filesUnder(join(repoRoot, "packages", "opencode", "src", "runtime"))
      .filter((file) => /LEGACY_DENY|NATIVE_DENY/.test(readFileSync(file, "utf8")))
    expect(hostDuplicates).toEqual([])
  })

  test("the rollback switch and the legacy eligibility predicate stay exported", async () => {
    const engine = await import("../../src/runtime/engine")
    expect(typeof engine.nativeAgentEnabled).toBe("function")
    expect(typeof engine.engineForNewRoot).toBe("function")
    expect(typeof engine.hasActiveLegacyPlan).toBe("function")
    expect(typeof engine.legacyRecoveryEligible).toBe("function")
    // The switch keeps its documented semantics (deep coverage: m13-engine.test.ts).
    process.env.OPENCODE_RUNTIME_NATIVE_AGENT = "0"
    expect(engine.nativeAgentEnabled()).toBe(false)
    expect(engine.engineForNewRoot("ses_m16_freeze")).toBe("legacy")
    delete process.env.OPENCODE_RUNTIME_NATIVE_AGENT
    expect(engine.engineForNewRoot("ses_m16_freeze")).toBe("native")
  })

  test("the legacy inventory script exists and documents the deletion gate", () => {
    const script = readFileSync(join(repoRoot, "packages", "opencode", "script", "legacy-inventory.ts"), "utf8")
    expect(script).toContain("hasActiveLegacyPlan")
    expect(script).toContain("activeLegacySessions = 0")
  })
})
