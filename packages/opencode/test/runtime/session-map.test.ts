import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { RuntimeSessionMap, governedAgent } from "../../src/runtime/session-map"
import { resetDatabase } from "../fixture/db"

describe("runtime session map", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
  })

  test("upserts and resolves by both identities", () => {
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_dsh_1",
      octoSessionID: "ses_octo_1",
      directory: "/tmp/project",
      agent: "octo_make",
      title: "first",
      migrated: true,
    })

    const byDsh = RuntimeSessionMap.get("ses_dsh_1")
    expect(byDsh).toMatchObject({
      dshSessionID: "ses_dsh_1",
      octoSessionID: "ses_octo_1",
      directory: "/tmp/project",
      agent: "octo_make",
      title: "first",
      migrated: true,
    })
    expect(RuntimeSessionMap.byOctoSession("ses_octo_1")?.dshSessionID).toBe("ses_dsh_1")
    expect(RuntimeSessionMap.get("ses_missing")).toBeUndefined()
  })

  test("updates an existing mapping without duplicating it", () => {
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_dsh_2",
      octoSessionID: "ses_octo_2",
      directory: "/tmp/a",
      migrated: false,
      createdAt: 1000,
    })
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_dsh_2",
      octoSessionID: "ses_octo_2",
      directory: "/tmp/b",
      agent: "octo_code",
      migrated: true,
    })

    const all = RuntimeSessionMap.list()
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ directory: "/tmp/b", agent: "octo_code", migrated: true, createdAt: 1000 })
  })

  test("persists the selected workspace and keeps it when a later upsert omits it", () => {
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_dsh_workspace",
      octoSessionID: "ses_octo_workspace",
      directory: "/tmp/workspace",
      workspaceID: "wrk_selected",
      migrated: false,
    })
    expect(RuntimeSessionMap.get("ses_dsh_workspace")?.workspaceID).toBe("wrk_selected")

    RuntimeSessionMap.upsert({
      dshSessionID: "ses_dsh_workspace",
      octoSessionID: "ses_octo_workspace",
      directory: "/tmp/workspace",
      title: "renamed",
      migrated: false,
    })
    expect(RuntimeSessionMap.get("ses_dsh_workspace")).toMatchObject({
      workspaceID: "wrk_selected",
      title: "renamed",
    })
  })

  test("removes a mapping", () => {
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh_3", octoSessionID: "ses_octo_3", directory: "/tmp/c", migrated: false })
    RuntimeSessionMap.remove("ses_dsh_3")
    expect(RuntimeSessionMap.get("ses_dsh_3")).toBeUndefined()
    expect(RuntimeSessionMap.list()).toHaveLength(0)
  })

  /** M9-15: the DSH agent preset a session was composed from is persisted. */
  test("records the DSH agent preset of a session", () => {
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_dsh_preset",
      octoSessionID: "ses_octo_preset",
      directory: "/tmp/project",
      parentDSHSessionID: "ses_dsh_root",
      migrated: false,
    })
    expect(RuntimeSessionMap.get("ses_dsh_preset")?.agentPreset).toBeUndefined()

    RuntimeSessionMap.setAgentPreset("ses_dsh_preset", "octo_code")
    expect(RuntimeSessionMap.get("ses_dsh_preset")?.agentPreset).toBe("octo_code")

    // A later upsert that names no preset must not erase it.
    RuntimeSessionMap.upsert({
      dshSessionID: "ses_dsh_preset",
      octoSessionID: "ses_octo_preset",
      directory: "/tmp/project",
      parentDSHSessionID: "ses_dsh_root",
      migrated: false,
    })
    expect(RuntimeSessionMap.get("ses_dsh_preset")?.agentPreset).toBe("octo_code")
  })

  test("a delegated child is governed by its preset, a product session by its agent", () => {
    const child = {
      dshSessionID: "ses_child",
      octoSessionID: "ses_child_octo",
      directory: "/tmp/project",
      agent: "open",
      agentPreset: "octo_code",
      parentDSHSessionID: "ses_root",
      createdAt: 0,
      updatedAt: 0,
      migrated: false,
      materialized: false,
    }
    // The child was delegated to `octo_code`: that preset decides, not the
    // agent the product recorded and not the default agent.
    expect(governedAgent(child)).toBe("octo_code")
    expect(governedAgent({ ...child, agentPreset: undefined })).toBe("open")

    const root = { ...child, parentDSHSessionID: undefined }
    expect(governedAgent(root)).toBe("open")
    expect(governedAgent({ ...root, agent: undefined })).toBe("octo_code")
    expect(governedAgent({ ...root, agent: undefined, agentPreset: undefined })).toBeUndefined()
  })
})
