#!/usr/bin/env bun
/**
 * M16-T2: legacy-engine inventory.
 *
 * Reports the engine bindings of runtime session mappings and the sessions
 * that still own active legacy work (an acceptance-pending plan, a
 * queued/running step, or an unresolved board compensation record — the exact
 * `hasActiveLegacyPlan` predicate that keeps a family on the old path).
 *
 * The freeze rule (task book V1.1 T2): legacy code is frozen "fix-only" and is
 * NOT deleted until this inventory reaches zero on the production database.
 *
 * Usage:
 *   cd packages/opencode
 *   bun script/legacy-inventory.ts                        # default global database
 *   OPENCODE_DB=/path/to/opencode.db bun script/legacy-inventory.ts
 */
import { hasActiveLegacyPlan } from "../src/runtime/engine"
import { RuntimeSessionMap } from "../src/runtime/session-map"
import { TaskPlan } from "../src/runtime/task-plan"

const mappings = RuntimeSessionMap.list()
const byEngine = new Map<string, number>()
for (const mapping of mappings) {
  const key = mapping.engine ?? "unbound"
  byEngine.set(key, (byEngine.get(key) ?? 0) + 1)
}

// Plan owners are checked even without a mapping: pre-M13 history must stay
// eligible for legacy recovery, so the inventory cannot assume mappings exist.
const owners = new Set<string>()
for (const mapping of mappings) owners.add(mapping.octoSessionID)
let cursor: number | undefined
let guard = 0
do {
  const page = TaskPlan.list({ limit: 200, ...(cursor === undefined ? {} : { before: cursor }) })
  for (const plan of page.items) {
    const sessionID = (plan as { sessionID?: string }).sessionID
    if (sessionID !== undefined) owners.add(sessionID)
  }
  cursor = page.cursor
} while (cursor !== undefined && guard++ < 100)

const activeLegacy: string[] = []
for (const owner of owners) {
  if (hasActiveLegacyPlan(owner)) activeLegacy.push(owner)
}

const report = {
  generatedAt: new Date().toISOString(),
  database: process.env.OPENCODE_DB ?? "(default global database)",
  sessionMappings: mappings.length,
  engineBindings: Object.fromEntries([...byEngine.entries()].sort()),
  planOwnerSessions: owners.size,
  activeLegacySessions: activeLegacy.length,
  activeLegacySessionIDs: activeLegacy.sort(),
  freezeRule: "legacy is fix-only; deletion requires activeLegacySessions = 0 on the production database",
}
console.info(JSON.stringify(report, null, 2))
