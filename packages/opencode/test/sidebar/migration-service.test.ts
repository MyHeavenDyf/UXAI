import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { SidebarMigrationService } from "@/sidebar/migration-service"
import { resetDatabase } from "../fixture/db"

beforeEach(async () => {
  SidebarMigrationService.resetForTests()
  await resetDatabase()
})

afterEach(async () => {
  SidebarMigrationService.resetForTests()
  await resetDatabase()
})

describe("sidebar startup migration service", () => {
  test("runs once in the background and exposes status without blocking reads", async () => {
    expect(SidebarMigrationService.getStatus().state).toBe("pending")
    const first = SidebarMigrationService.start()
    const second = SidebarMigrationService.start()
    expect(first).toBe(second)
    expect(SidebarMigrationService.getStatus().state).toBe("running")
    const result = await first
    expect(result).toBeDefined()
    expect(SidebarMigrationService.getStatus().state).toBe("done")
    expect(first).toBe(second)

    const rerun = await SidebarMigrationService.start()
    expect(rerun).toBeDefined()
    expect(SidebarMigrationService.getStatus().state).toBe("done")
    expect(rerun!.scope.skipped).toBe(true)
    expect(rerun!.projects.skipped).toBe(true)
    expect(rerun!.links.skipped).toBe(true)
  })
})
