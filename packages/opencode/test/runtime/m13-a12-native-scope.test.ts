import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import {
  createRuntimeTeamTask,
  runtimeGoalAction,
  runtimeSessionOwnedBy,
  setRuntimeTeamTasksEnabled,
  updateRuntimeTeamTask,
} from "../../src/runtime/session-view"

/**
 * A12: a session id is not authority. Native Goal/Team writes from another
 * workspace must be refused before a runtime is started or a native method is
 * called, including when the id is still present in this process's mapping.
 */
describe("M13 A12 native Goal/Team workspace scope", () => {
  beforeEach(async () => {
    const { resetDatabase } = await import("../fixture/db")
    await resetDatabase()
  })
  afterEach(async () => {
    const { resetDatabase } = await import("../fixture/db")
    await resetDatabase()
  })

  test("a foreign mapping is refused before any runtime work", async () => {
    RuntimeSessionMap.upsert({
      dshSessionID: "dsh_foreign_a12",
      octoSessionID: "ses_foreign_a12",
      directory: "/tmp/a12-foreign",
      engine: "native",
      migrated: false,
    })
    expect(runtimeSessionOwnedBy("ses_foreign_a12", "/tmp/a12-owner")).toBe(false)
    await expect(
      runtimeGoalAction("ses_foreign_a12", { action: "create", objective: "foreign" }, "/tmp/a12-owner"),
    ).rejects.toMatchObject({ code: "SESSION_NOT_MAPPED" })
    await expect(
      createRuntimeTeamTask("ses_foreign_a12", { subject: "foreign", description: "foreign" }, "/tmp/a12-owner"),
    ).rejects.toMatchObject({ code: "SESSION_NOT_MAPPED" })
    await expect(
      updateRuntimeTeamTask(
        "ses_foreign_a12",
        { taskId: "task-1", expectedRevision: 1, action: "claim" },
        "/tmp/a12-owner",
      ),
    ).rejects.toMatchObject({ code: "SESSION_NOT_MAPPED" })
    await expect(
      setRuntimeTeamTasksEnabled("ses_foreign_a12", true, "/tmp/a12-owner"),
    ).rejects.toMatchObject({ code: "SESSION_NOT_MAPPED" })
  })
})
