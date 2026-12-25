import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import {
  engineForNewChild,
  engineForNewRoot,
  engineForSession,
  hasActiveLegacyPlan,
  legacyRecoveryEligible,
  nativeAgentEnabled,
} from "../../src/runtime/engine"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { TaskPlan } from "../../src/runtime/task-plan"
import { toWithParts } from "../../src/runtime/memory"
import { resetDatabase } from "../fixture/db"

describe("M13 execution engine binding", () => {
  beforeEach(async () => {
    await resetDatabase()
    delete process.env.OPENCODE_RUNTIME_NATIVE_AGENT
  })
  afterEach(async () => {
    delete process.env.OPENCODE_RUNTIME_NATIVE_AGENT
    await resetDatabase()
  })

  test("the rollback switch only affects new roots", () => {
    expect(nativeAgentEnabled()).toBe(true)
    process.env.OPENCODE_RUNTIME_NATIVE_AGENT = "0"
    expect(nativeAgentEnabled()).toBe(false)
    expect(engineForNewRoot("ses_rollback")).toBe("legacy")
    process.env.OPENCODE_RUNTIME_NATIVE_AGENT = "1"
    expect(engineForNewRoot("ses_rollback")).toBe("native")
  })

  test("an active legacy plan keeps the family on the old path", () => {
    const plan = TaskPlan.create({
      title: "legacy work",
      sessionID: "ses_legacy_family",
      steps: [{ id: "build", title: "build" }],
    })
    expect(hasActiveLegacyPlan("ses_legacy_family")).toBe(true)
    expect(engineForNewRoot("ses_legacy_family")).toBe("legacy")
    TaskPlan.cancel(plan.planId)
    expect(hasActiveLegacyPlan("ses_legacy_family")).toBe(false)
    expect(engineForNewRoot("ses_legacy_family")).toBe("native")
  })

  test("an engine binds once and children inherit their root", () => {
    RuntimeSessionMap.upsert({
      dshSessionID: "dsh_root",
      octoSessionID: "ses_root",
      directory: "/tmp/root",
      engine: "native",
      migrated: false,
    })
    RuntimeSessionMap.upsert({
      dshSessionID: "dsh_child",
      octoSessionID: "ses_child",
      directory: "/tmp/root",
      parentDSHSessionID: "dsh_root",
      engine: "native",
      migrated: false,
    })
    // A second binding cannot move an already-bound root.
    expect(RuntimeSessionMap.bindEngine("dsh_root", "legacy")).toBe("native")
    expect(engineForSession("ses_root")).toBe("native")
    expect(engineForSession("ses_child")).toBe("native")
    expect(engineForNewChild("dsh_root")).toBe("native")
    // Unknown trees fail closed.
    expect(engineForNewChild("dsh_unknown")).toBe("legacy")
    expect(engineForSession("ses_unknown")).toBeUndefined()
  })

  test("a pre-M13 mapping with no engine fails closed to legacy", () => {
    RuntimeSessionMap.upsert({
      dshSessionID: "dsh_old",
      octoSessionID: "ses_old",
      directory: "/tmp/old",
      migrated: false,
    })
    expect(RuntimeSessionMap.get("dsh_old")?.engine).toBeUndefined()
    expect(engineForSession("ses_old")).toBe("legacy")
    expect(engineForNewChild("dsh_old")).toBe("legacy")
  })

  test("legacy recovery never targets a native session", () => {
    RuntimeSessionMap.upsert({
      dshSessionID: "dsh_native_recovery",
      octoSessionID: "ses_native_recovery",
      directory: "/tmp/native",
      engine: "native",
      migrated: false,
    })
    RuntimeSessionMap.upsert({
      dshSessionID: "dsh_legacy_recovery",
      octoSessionID: "ses_legacy_recovery",
      directory: "/tmp/legacy",
      engine: "legacy",
      migrated: false,
    })
    expect(legacyRecoveryEligible("ses_native_recovery")).toBe(false)
    expect(legacyRecoveryEligible("dsh_native_recovery")).toBe(false)
    expect(legacyRecoveryEligible("ses_legacy_recovery")).toBe(true)
    // Unknown and pre-M13 sessions still recover on the old path.
    expect(legacyRecoveryEligible("ses_unknown")).toBe(true)
    expect(legacyRecoveryEligible(undefined)).toBe(true)
  })

  test("a command/run + command/done pair projects one command bubble", () => {
    const rows = toWithParts(
      [
        {
          type: "command/run",
          seq: 1,
          time: 1_000,
          data: { commandId: "cmd-1", name: "goal", args: " write a report" },
        },
        {
          type: "command/done",
          seq: 2,
          time: 1_100,
          data: { commandId: "cmd-1", kind: "success", text: "Goal created" },
        },
      ],
      "ses_command",
      { directory: "/tmp/command" },
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]!.info.role).toBe("user")
    const part = rows[0]!.parts[0] as { type: string; text?: string; metadata?: { command?: Record<string, unknown> } }
    expect(part.text).toBe("/goal write a report")
    expect(part.metadata?.command).toMatchObject({
      id: "cmd-1",
      name: "goal",
      kind: "success",
      result: "Goal created",
      done: true,
    })
  })
})
