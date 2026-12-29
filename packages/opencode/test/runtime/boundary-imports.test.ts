import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * M16-T0 boundary guard: the isolation layer must not statically import DSH.
 *
 * Charter: docs/goal/deepseek-harness-migration/CONTRACTS/boundary-charter.md
 * (forbidden list item 3). The only tolerated `@deepseek-ai/*` reference is the
 * JSDoc type import of `@deepseek-ai/cordis`'s public `Context`.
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

const packagesDir = join(repoRoot, "packages")
const octoPackages = readdirSync(packagesDir).filter((name) => name.startsWith("octo-"))

/** Every non-dot file of one directory tree (recursive). */
function filesUnder(dir: string, suffixes: string[]): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".")) return []
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return filesUnder(full, suffixes)
    return suffixes.some((suffix) => entry.name.endsWith(suffix)) ? [full] : []
  })
}

const octoSources = octoPackages.flatMap((name) => filesUnder(join(packagesDir, name), [".js", ".ts"]))
const hostRuntimeSources = filesUnder(join(packagesDir, "opencode", "src", "runtime"), [".ts"])

/** Static/dynamic import of a `@deepseek-ai/*` specifier, with the specifier captured. */
const DSH_IMPORT = /\b(?:from\s+|require\s*\(\s*|import\s*\(\s*)(["'])@deepseek-ai\/([^"']*)\1/g

type Violation = { file: string; line: number; text: string }

function importViolations(sources: string[]): Violation[] {
  const violations: Violation[] = []
  for (const file of sources) {
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((text, index) => {
        if (!text.includes("@deepseek-ai/")) return
        for (const match of text.matchAll(DSH_IMPORT)) {
          const specifier = `@deepseek-ai/${match[2]}`
          if (specifier === "@deepseek-ai/cordis") continue
          violations.push({ file: `${file.replace(`${repoRoot}/`, "")}:${index + 1}`, line: index + 1, text: text.trim() })
        }
      })
  }
  return violations
}

const declaredDependencies = (packageJsonPath: string) => {
  const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8")) as Record<string, unknown>
  return Object.keys({
    ...(pkg.dependencies as Record<string, unknown> ?? {}),
    ...(pkg.devDependencies as Record<string, unknown> ?? {}),
    ...(pkg.peerDependencies as Record<string, unknown> ?? {}),
  }).filter((dep) => dep.startsWith("@deepseek-ai/"))
}

describe("M16-T0 boundary-imports guard", () => {
  test("the octo-* plugin set is discovered (guard is not vacuous)", () => {
    expect(octoPackages.length).toBeGreaterThanOrEqual(7)
    expect(octoSources.length).toBeGreaterThanOrEqual(7)
  })

  test("the host runtime tree is discovered (guard is not vacuous)", () => {
    expect(hostRuntimeSources.length).toBeGreaterThanOrEqual(50)
  })

  test("octo-* plugins import no @deepseek-ai code (cordis JSDoc types allowed)", () => {
    const violations = importViolations(octoSources)
    expect(violations.map((violation) => `${violation.file} :: ${violation.text}`)).toEqual([])
  })

  test("the host runtime imports no @deepseek-ai code", () => {
    const violations = importViolations(hostRuntimeSources)
    expect(violations.map((violation) => `${violation.file} :: ${violation.text}`)).toEqual([])
  })

  test("octo-* package.json files declare no @deepseek-ai dependencies", () => {
    const declared = octoPackages.flatMap((name) =>
      declaredDependencies(join(packagesDir, name, "package.json")).map((dep) => `${name}: ${dep}`),
    )
    expect(declared).toEqual([])
  })
})
