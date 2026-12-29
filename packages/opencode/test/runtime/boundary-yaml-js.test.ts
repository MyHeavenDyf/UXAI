import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * M16-T0 boundary guard: profile YAML `!!js` snippets may only resolve against a
 * whitelisted set of DSH packages.
 *
 * Charter: docs/goal/deepseek-harness-migration/CONTRACTS/boundary-charter.md
 * (forbidden list item 5 — no reliance on DSH's internal file layout outside the
 * whitelist). Adding a new resolution target is a contract change: bump the
 * whitelist here AND in the charter, then record the decision.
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

const runtimeDir = join(repoRoot, "packages", "opencode", "src", "runtime")

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".")) return []
    const full = join(dir, entry.name)
    return entry.isDirectory() ? filesUnder(full) : entry.name.endsWith(".ts") ? [full] : []
  })
}

/** Scoped package names the `!!js` snippets are allowed to resolve against. */
const WHITELIST = new Set(["dsh-agent-preset"])

const yamlJsLines = filesUnder(runtimeDir).flatMap((file) =>
  readFileSync(file, "utf8")
    .split("\n")
    .map((text, index) => ({ file, line: index + 1, text }))
    .filter((row) => row.text.includes("!!js")),
)

describe("M16-T0 boundary-yaml-js guard", () => {
  test("the profile generator still contains !!js snippets (guard is not vacuous)", () => {
    expect(yamlJsLines.length).toBeGreaterThanOrEqual(2)
    expect(yamlJsLines.some((row) => row.file.endsWith("profile.ts"))).toBe(true)
  })

  test("every @deepseek-ai reference inside !!js lines is whitelisted", () => {
    const violations = yamlJsLines.flatMap((row) =>
      [...row.text.matchAll(/@deepseek-ai\/([^/"'\s]+)/g)]
        .filter((match) => !WHITELIST.has(match[1]!))
        .map(
          (match) =>
            `${row.file.replace(`${repoRoot}/`, "")}:${row.line} resolves @deepseek-ai/${match[1]} — not in the charter whitelist`,
        ),
    )
    expect(violations).toEqual([])
  })

  test("the whitelisted resolution actually exists in the profile generator", () => {
    expect(
      yamlJsLines.some((row) => row.file.endsWith("profile.ts") && row.text.includes("@deepseek-ai/dsh-agent-preset")),
    ).toBe(true)
  })
})
