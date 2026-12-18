import { describe, expect, test } from "bun:test"
import {
  createChildRestoreFailures,
  restoreChildSessions,
  type RestorableChildSession,
} from "./child-session-restore"

// 运行方式:
//   cd packages/app && /Users/blue-zone-mac/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe \
//     test --conditions=browser --preload ./happydom.ts ./octoapp/utils/child-session-restore.m10.test.ts --timeout 300000
//
// M10-D-5：子会话恢复失败必须可见且可手动重试；重试必须幂等。

const child = (input: Partial<RestorableChildSession> & { id: string }): RestorableChildSession => ({
  parentID: "parent",
  agent: "octo_make_plan",
  ...input,
})

/** The restore of one session: children whose sync failed, plus whether the restore itself threw. */
const status = (ids: string[], restoreFailed = false) => ({ ids, restoreFailed })

describe("M10-D-5 子会话恢复失败可见 + 手动重试", () => {
  test("同步失败的子会话被报告给操作员（存在但没加载出来）", async () => {
    const reports: Array<{ sessionID: string; ids: string[]; restoreFailed: boolean }> = []
    const failures = createChildRestoreFailures({
      restore: (sessionID) =>
        restoreChildSessions({
          sessionID,
          fetchChildren: async () => ({ data: [child({ id: "plan" }), child({ id: "pattern", agent: "ict_pattern" })] }),
          syncSession: async (id) => {
            if (id === "plan") throw new Error("sync down")
          },
          isCurrent: () => true,
          loaded: new Set<string>(),
        }),
      onChange: (sessionID, value) => reports.push({ sessionID, ...value }),
    })

    expect(await failures.report("parent")).toEqual(status(["plan"]))
    expect(reports).toEqual([{ sessionID: "parent", ids: ["plan"], restoreFailed: false }])
  })

  test("没有失败时不打扰操作员", async () => {
    const reports: unknown[] = []
    const failures = createChildRestoreFailures({
      restore: (sessionID) =>
        restoreChildSessions({
          sessionID,
          fetchChildren: async () => ({ data: [child({ id: "plan" })] }),
          syncSession: async () => {},
          isCurrent: () => true,
          loaded: new Set<string>(),
        }),
      onChange: (_sessionID, value) => reports.push(value),
    })

    expect(await failures.report("parent")).toEqual(status([]))
    expect(reports).toEqual([status([])])
  })

  test("手动重试只重跑失败的那一个，成功后清除提示", async () => {
    const synced: string[] = []
    let down = true
    const loaded = new Set<string>()
    const reports: unknown[] = []
    const failures = createChildRestoreFailures({
      restore: (sessionID) =>
        restoreChildSessions({
          sessionID,
          fetchChildren: async () => ({ data: [child({ id: "plan" }), child({ id: "pattern", agent: "ict_pattern" })] }),
          syncSession: async (id) => {
            synced.push(id)
            if (id === "plan" && down) throw new Error("sync down")
          },
          isCurrent: () => true,
          loaded,
        }),
      onChange: (_sessionID, value) => reports.push(value),
    })

    expect(await failures.report("parent")).toEqual(status(["plan"]))
    down = false
    expect(await failures.retry("parent")).toEqual(status([]))
    // 已成功加载的 pattern 不再重跑；失败的 plan 重跑成功。
    expect(synced.filter((id) => id === "plan")).toHaveLength(2)
    expect(synced.filter((id) => id === "pattern")).toHaveLength(1)
    expect(reports).toEqual([status(["plan"]), status([])])
  })

  test("重复点击重试只产生一次恢复动作（幂等）", async () => {
    let fetches = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const failures = createChildRestoreFailures({
      restore: async (sessionID) => {
        fetches++
        await gate
        return restoreChildSessions({
          sessionID,
          fetchChildren: async () => ({ data: [child({ id: "plan" })] }),
          syncSession: async () => {},
          isCurrent: () => true,
          loaded: new Set<string>(),
        })
      },
      onChange: () => undefined,
    })

    const first = failures.retry("parent")
    const second = failures.retry("parent")
    const third = failures.retry("parent")
    release()
    expect(await Promise.all([first, second, third])).toEqual([status([]), status([]), status([])])
    expect(fetches).toBe(1)
  })

  test("重试仍然失败时提示保留，可再次重试", async () => {
    const reports: unknown[] = []
    const failures = createChildRestoreFailures({
      restore: (sessionID) =>
        restoreChildSessions({
          sessionID,
          fetchChildren: async () => ({ data: [child({ id: "plan" })] }),
          syncSession: async () => {
            throw new Error("still down")
          },
          isCurrent: () => true,
          loaded: new Set<string>(),
        }),
      onChange: (_sessionID, value) => reports.push(value),
    })

    expect(await failures.retry("parent")).toEqual(status(["plan"]))
    expect(await failures.retry("parent")).toEqual(status(["plan"]))
    expect(reports).toEqual([status(["plan"]), status(["plan"])])
  })

  test("恢复整体抛错时同样报告为失败并可重试", async () => {
    let down = true
    const reports: unknown[] = []
    const failures = createChildRestoreFailures({
      restore: (sessionID) =>
        restoreChildSessions({
          sessionID,
          fetchChildren: async () => {
            if (down) throw new Error("network down")
            return { data: [child({ id: "plan" })] }
          },
          syncSession: async () => {},
          isCurrent: () => true,
          loaded: new Set<string>(),
          retries: 0,
        }),
      onChange: (_sessionID, value) => reports.push(value),
    })

    expect(await failures.retry("parent")).toEqual(status([], true))
    down = false
    expect(await failures.retry("parent")).toEqual(status([]))
    expect(reports).toEqual([status([], true), status([])])
  })

  test("会话已切走（restore 返回 null）不算失败", async () => {
    const failures = createChildRestoreFailures({
      restore: async () => null,
      onChange: () => undefined,
    })
    expect(await failures.retry("parent")).toEqual(status([]))
  })

  test("页面自己跑完的恢复可以直接登记，不再多发一次请求", () => {
    const reports: unknown[] = []
    const failures = createChildRestoreFailures({
      restore: async () => {
        throw new Error("must not run")
      },
      onChange: (_sessionID, value) => reports.push(value),
    })
    const restored = {
      all: [child({ id: "plan" })],
      plan: child({ id: "plan" }),
      failed: new Set(["plan"]),
    }
    expect(failures.record("parent", restored)).toEqual(status(["plan"]))
    expect(failures.record("parent", null)).toEqual(status([]))
    expect(reports).toEqual([status(["plan"]), status([])])
  })

  test("页面自己跑的那次恢复抛错时，登记为整体失败", () => {
    const reports: unknown[] = []
    const failures = createChildRestoreFailures({
      restore: async () => {
        throw new Error("must not run")
      },
      onChange: (_sessionID, value) => reports.push(value),
    })
    expect(failures.failed("parent")).toEqual(status([], true))
    expect(reports).toEqual([status([], true)])
  })
})
