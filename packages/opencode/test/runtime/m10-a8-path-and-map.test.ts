import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { resetDatabase } from "../fixture/db"

/**
 * M10-A-8 — one path comparison and one mapping write that used to disagree.
 *
 * - `authorizePlanAccess` compared `path.resolve` while `planIsManagedFrom`
 *   compared `realpathSync`, so the same workspace reached through a symlink
 *   (macOS `/var` vs `/private/var`) was "another workspace" for a delegated
 *   child session.
 * - `setRoute` / `setAgentPreset` updated zero rows without a word when the
 *   session was unknown, so a route or a preset could silently never be
 *   recorded while the caller believed it was.
 */
describe("M10-A-8 path and mapping consistency", () => {
  let TaskPlan: typeof import("../../src/runtime/task-plan").TaskPlan
  let authorizePlanAccess: typeof import("../../src/runtime/task-plan").authorizePlanAccess
  let planIsManagedFrom: typeof import("../../src/runtime/task-plan").planIsManagedFrom
  let RuntimeSessionMap: typeof import("../../src/runtime/session-map").RuntimeSessionMap

  let root: string
  let workspace: string
  let linked: string
  let foreign: string

  beforeEach(async () => {
    await resetDatabase()
    TaskPlan = (await import("../../src/runtime/task-plan")).TaskPlan
    authorizePlanAccess = (await import("../../src/runtime/task-plan")).authorizePlanAccess
    planIsManagedFrom = (await import("../../src/runtime/task-plan")).planIsManagedFrom
    RuntimeSessionMap = (await import("../../src/runtime/session-map")).RuntimeSessionMap

    root = mkdtempSync(path.join(os.tmpdir(), "m10-a8-"))
    workspace = path.join(root, "workspace")
    foreign = path.join(root, "foreign")
    mkdirSync(workspace)
    mkdirSync(foreign)
    // The same directory reached through a symlink: `path.resolve` keeps the
    // two spellings apart, the filesystem does not.
    linked = path.join(root, "workspace-link")
    symlinkSync(workspace, linked)
  })

  afterEach(async () => {
    rmSync(root, { recursive: true, force: true })
    await resetDatabase()
  })

  const delegated = () => {
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_m10a8_owner",
      octoSessionID: "ses_m10a8_owner_octo",
      directory: realpathSync(workspace),
      migrated: false,
    })
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_m10a8_child",
      octoSessionID: "ses_m10a8_child_octo",
      directory: realpathSync(workspace),
      migrated: false,
      parentDSHSessionID: "ses_m10a8_owner",
    })
    return TaskPlan.create({ title: "m10-a8", sessionID: "ses_m10a8_owner_octo", steps: [{ id: "a", title: "a" }] })
  }

  test("a delegated child in the same workspace reached through a symlink is authorized", () => {
    const plan = delegated()

    expect(realpathSync(linked)).toBe(realpathSync(workspace))
    expect(authorizePlanAccess(plan.planId, { dshSessionID: "ses_m10a8_child", directory: linked })).toMatchObject({
      ok: true,
    })
    // Both checks must answer the same way for the same workspace.
    expect(planIsManagedFrom({ sessionID: "ses_m10a8_owner_octo" }, linked)).toBe(true)
    expect(planIsManagedFrom({ sessionID: "ses_m10a8_owner_octo" }, workspace)).toBe(true)
  })

  test("a delegated child of another workspace stays refused", () => {
    const plan = delegated()

    expect(authorizePlanAccess(plan.planId, { dshSessionID: "ses_m10a8_child", directory: foreign })).toMatchObject({
      ok: false,
    })
    expect(planIsManagedFrom({ sessionID: "ses_m10a8_owner_octo" }, foreign)).toBe(false)
  })

  test("the owner is still the only one who may change the plan", () => {
    const plan = delegated()

    expect(
      authorizePlanAccess(plan.planId, { dshSessionID: "ses_m10a8_child", directory: linked }, { ownerOnly: true }),
    ).toMatchObject({ ok: false })
  })

  test("recording a route for an unknown session fails instead of doing nothing", () => {
    expect(() => RuntimeSessionMap.setRoute("ses_m10a8_unknown", { provider: "octo", model: "m" })).toThrow()

    RuntimeSessionMap.upsert({
      dshSessionID: "ses_m10a8_known",
      octoSessionID: "ses_m10a8_known_octo",
      directory: workspace,
      migrated: false,
    })
    RuntimeSessionMap.setRoute("ses_m10a8_known", { provider: "octo", model: "m" })
    expect(RuntimeSessionMap.get("ses_m10a8_known")).toMatchObject({ provider: "octo", model: "m" })
  })

  test("recording a preset for an unknown session fails instead of doing nothing", () => {
    expect(() => RuntimeSessionMap.setAgentPreset("ses_m10a8_unknown", "octo_code")).toThrow()

    RuntimeSessionMap.upsert({
      dshSessionID: "ses_m10a8_known",
      octoSessionID: "ses_m10a8_known_octo",
      directory: workspace,
      migrated: false,
    })
    RuntimeSessionMap.setAgentPreset("ses_m10a8_known", "octo_code")
    expect(RuntimeSessionMap.get("ses_m10a8_known")).toMatchObject({ agentPreset: "octo_code" })
  })

  test("a removed session can no longer be written to", () => {
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_m10a8_removed",
      octoSessionID: "ses_m10a8_removed_octo",
      directory: workspace,
      migrated: false,
    })
    RuntimeSessionMap.remove("ses_m10a8_removed")

    expect(() => RuntimeSessionMap.setRoute("ses_m10a8_removed", { provider: "octo", model: "m" })).toThrow()
    expect(() => RuntimeSessionMap.setAgentPreset("ses_m10a8_removed", "octo_code")).toThrow()
  })
})
