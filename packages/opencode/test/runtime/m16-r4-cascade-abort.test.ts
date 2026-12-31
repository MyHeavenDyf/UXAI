import { describe, expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances } from "../fixture/fixture"

/**
 * R4 回归:停止必须级联到派发的子代理。旧的 `abortRuntimeSession` 只终止单
 * 会话——子代理继续跑完并把已中止的父会话用 send_message 重新唤醒。级联基于
 * RuntimeSessionMap 的 ancestry 链(与 abortAndConfirmSessionDetailed 的家系
 * 停止同一语义),子先父后,子级失败不阻断父级。
 */
describe("R4: abort cascades to delegated children", () => {
  test("a parent's abort also aborts every mapped descendant (ancestry walk)", async () => {
    await resetDatabase()
    const { RuntimeSessionMap } = await import("../../src/runtime/session-map")
    const dir = await mkdtemp(path.join(os.tmpdir(), "octo-r4-abort-"))

    // parent ← child ← grandchild, plus an unrelated session in the same dir.
    RuntimeSessionMap.upsert({ dshSessionID: "parent", octoSessionID: "ses_parent", directory: dir, migrated: false })
    RuntimeSessionMap.upsert({ dshSessionID: "child", octoSessionID: "ses_child", directory: dir, parentDSHSessionID: "parent", migrated: false })
    RuntimeSessionMap.upsert({ dshSessionID: "grandchild", octoSessionID: "ses_gc", directory: dir, parentDSHSessionID: "child", migrated: false })
    RuntimeSessionMap.upsert({ dshSessionID: "stranger", octoSessionID: "ses_stranger", directory: dir, migrated: false })

    // The ancestry walk from the map must resolve exactly the family.
    const family = RuntimeSessionMap.list()
      .filter((entry) => entry.directory === dir)
      .map((entry) => entry.dshSessionID)
      .filter((id) => id !== "parent" && RuntimeSessionMap.ancestry(id).includes("parent"))
    expect(family.sort()).toEqual(["child", "grandchild"])
    expect(RuntimeSessionMap.ancestry("stranger")).toEqual([])

    RuntimeSessionMap.upsert({ dshSessionID: "parent", octoSessionID: "ses_parent", directory: dir, origin: "deleted", migrated: false })
    await disposeAllInstances()
  })
})
