import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * M16-T4: the injected-service inventory guard (charter §4, decision D-123).
 *
 * The cordis services the octo-* plugins consume are the coupling point
 * between the isolation layer and DSH's (semi-)internal service shapes. The
 * charter freezes this inventory: any addition or removal is a contract
 * change — update `CONTRACTS/boundary-charter.md` §4 and record it in
 * `DECISIONS.md`, then re-freeze this set.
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

const octoFiles = readdirSync(join(repoRoot, "packages"))
  .filter((name) => name.startsWith("octo-"))
  .map((name) => join(repoRoot, "packages", name, "index.js"))

/** Cordis framework members that are not DSH services. */
const FRAMEWORK = new Set(["effect", "get", "on", "provide", "inject", "logger"])

/**
 * The frozen inventory (2026-12-29, D-123 completed by mechanical scan;
 * `octoAgentPresets` is a service the octo-agent-presets plugin itself
 * registers and consumes — self-owned, kept here for completeness).
 */
const FROZEN = new Set([
  "agentDefaultModel",
  "agentPresets",
  "agentTeams",
  "agents",
  "attachments",
  "commands",
  "compaction",
  "configEditor",
  "connection",
  "goals",
  "jobs",
  "llm",
  "mcpManager",
  "modelController",
  "octoAgentPresets",
  "pluginManager",
  "pluginMarket",
  "sessionController",
  "sessionPersistence",
  "sessionProjections",
  "sessions",
  "settings",
  "settingsController",
  "subagents",
  "systemPrompt",
  "tokenMeter",
  "toolResultPruner",
  "tools",
  "workspaceChanges",
])

const servicesOf = (source: string) =>
  new Set<string>([
    ...[...source.matchAll(/ctx\.get\('([^']+)'\)/g)].map((match) => match[1]!),
    ...[...source.matchAll(/export const inject = \[([^\]]*)\]/g)].flatMap((match) =>
      match[1]!
        .split(",")
        .map((entry) => entry.trim().replace(/^['"]|['"]$/g, ""))
        .filter((entry) => entry.length > 0),
    ),
    ...[...source.matchAll(/\bctx\.([a-zA-Z]+)/g)]
      .map((match) => match[1]!)
      .filter((name) => !FRAMEWORK.has(name)),
  ])

describe("M16-T4 boundary-services guard", () => {
  test("the octo-* plugin set is discovered (guard is not vacuous)", () => {
    expect(octoFiles.length).toBeGreaterThanOrEqual(7)
  })

  test("the injected-service inventory matches the frozen contract", () => {
    const observed = new Set<string>()
    const perPlugin: Record<string, string[]> = {}
    for (const file of octoFiles) {
      const services = servicesOf(readFileSync(file, "utf8"))
      perPlugin[file.replace(`${repoRoot}/packages/`, "")] = [...services].sort()
      for (const service of services) observed.add(service)
    }
    const added = [...observed].filter((service) => !FROZEN.has(service)).sort()
    const removed = [...FROZEN].filter((service) => !observed.has(service)).sort()
    expect(
      { added, removed },
      `the injected-service inventory changed (charter §4 / D-123): added=[${added.join(", ")}] removed=[${removed.join(
        ", ",
      )}] — update CONTRACTS/boundary-charter.md §4, record the decision, then re-freeze; current per-plugin usage: ${JSON.stringify(perPlugin)}`,
    ).toEqual({ added: [], removed: [] })
  })
})
