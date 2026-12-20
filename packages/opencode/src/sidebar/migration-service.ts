import * as Log from "@opencode-ai/core/util/log"
import { runMigration, type MigrationResult } from "./migration"

const log = Log.create({ service: "sidebar-migration" })

type State = "pending" | "running" | "done" | "failed"

type Status = {
  state: State
  startedAt?: number
  completedAt?: number
  error?: string
  result?: MigrationResult
}

let status: Status = { state: "pending" }
let current: Promise<MigrationResult | undefined> | undefined

export function getStatus(): Status {
  return status
}

export function start() {
  if (current) return current
  status = { state: "running", startedAt: Date.now() }
  const promise = (async () => {
    try {
      const result = await runMigration()
      status = { ...status, state: "done", completedAt: Date.now(), result }
      log.info("sidebar migration complete", {
        migrated: !result.scope.skipped || !result.projects.skipped || !result.links.skipped,
      })
      return result
    } catch (error) {
      status = {
        ...status,
        state: "failed",
        completedAt: Date.now(),
        error: error instanceof Error ? error.message : String(error),
      }
      log.warn("sidebar migration failed; old sidebar remains usable", { error: status.error })
      return undefined
    } finally {
      current = undefined
    }
  })()
  current = promise
  return promise
}

export async function run() {
  return start()
}

export function resetForTests() {
  status = { state: "pending" }
  current = undefined
}

export * as SidebarMigrationService from "./migration-service"
