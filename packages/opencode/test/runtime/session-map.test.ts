import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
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

  test("removes a mapping", () => {
    RuntimeSessionMap.upsert({ dshSessionID: "ses_dsh_3", octoSessionID: "ses_octo_3", directory: "/tmp/c", migrated: false })
    RuntimeSessionMap.remove("ses_dsh_3")
    expect(RuntimeSessionMap.get("ses_dsh_3")).toBeUndefined()
    expect(RuntimeSessionMap.list()).toHaveLength(0)
  })
})
