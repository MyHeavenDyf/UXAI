import { describe, expect, test } from "bun:test"
import {
  createChildSessionRestorer,
  decideCachedChildRestore,
  mergeIdSet,
  removeIdSet,
  restoreChildSessions,
  selectRestorableChildren,
  type RestorableChildSession,
} from "./child-session-restore"

const child = (input: Partial<RestorableChildSession> & { id: string }): RestorableChildSession => ({
  parentID: "parent",
  agent: "octo_make_plan",
  ...input,
})

describe("mergeIdSet", () => {
  test("重复通知不产生新引用", () => {
    const prev = new Set(["a"])
    expect(mergeIdSet(prev, ["a", "a"])).toBe(prev)
  })

  test("新增 ID 合并为一次新集合", () => {
    const prev = new Set(["a"])
    const next = mergeIdSet(prev, ["a", "b", "c", "b"])
    expect(next).not.toBe(prev)
    expect([...next]).toEqual(["a", "b", "c"])
    expect([...prev]).toEqual(["a"])
  })
})

describe("removeIdSet", () => {
  test("不存在 ID 时不产生新引用", () => {
    const prev = new Set(["a"])
    expect(removeIdSet(prev, ["b"])).toBe(prev)
  })

  test("移除 ID 返回新集合", () => {
    const prev = new Set(["a", "b"])
    const next = removeIdSet(prev, ["a", "x"])
    expect(next).not.toBe(prev)
    expect([...next]).toEqual(["b"])
    expect([...prev]).toEqual(["a", "b"])
  })
})

describe("selectRestorableChildren", () => {
  test("keeps visible, non-archived direct children only", () => {
    const selected = selectRestorableChildren("parent", [
      child({ id: "plan", agent: "octo_make_plan" }),
      child({ id: "pattern", agent: "ict_pattern" }),
      child({ id: "hidden", agent: "proto_replanner" }),
      child({ id: "archived", agent: "octo_make_plan", time: { archived: 1 } }),
      child({ id: "other-parent", parentID: "someone-else" }),
      child({ id: "design", agent: "octo_design" }),
    ])

    expect(selected.all.map((item) => item.id)).toEqual(["plan", "pattern", "design"])
    expect(selected.plan?.id).toBe("plan")
    expect(selected.pattern?.id).toBe("pattern")
  })

  test("returns no plan/pattern when only other visible agents exist", () => {
    const selected = selectRestorableChildren("parent", [child({ id: "code", agent: "octo_code" })])
    expect(selected.all.map((item) => item.id)).toEqual(["code"])
    expect(selected.plan).toBeUndefined()
    expect(selected.pattern).toBeUndefined()
  })

  test("picks the most recently updated plan and pattern among siblings", () => {
    const selected = selectRestorableChildren("parent", [
      child({ id: "plan-old", agent: "octo_make_plan", time: { updated: 10 } }),
      child({ id: "plan-new", agent: "octo_make_plan", time: { updated: 30 } }),
      child({ id: "plan-mid", agent: "octo_make_plan", time: { updated: 20 } }),
      child({ id: "pattern-old", agent: "ict_pattern", time: { updated: 5 } }),
      child({ id: "pattern-new", agent: "ict_pattern", time: { updated: 40 } }),
    ])

    expect(selected.plan?.id).toBe("plan-new")
    expect(selected.pattern?.id).toBe("pattern-new")
    expect(selected.all.map((item) => item.id)).toEqual(["pattern-new", "plan-new", "plan-mid", "plan-old", "pattern-old"])
  })
})

describe("decideCachedChildRestore", () => {
  test("keeps the cached id when it matches the latest valid child", () => {
    expect(decideCachedChildRestore({ cachedID: "plan", activeID: "plan", latest: { id: "plan" }, ended: false })).toEqual({
      action: "keep",
    })
  })

  test("activates the latest valid child when the cache is stale", () => {
    expect(decideCachedChildRestore({ cachedID: "old", activeID: "old", latest: { id: "new" }, ended: false })).toEqual({
      action: "activate",
      id: "new",
    })
  })

  test("marks ended instead of activating an ended latest child", () => {
    expect(decideCachedChildRestore({ cachedID: "old", activeID: "old", latest: { id: "new" }, ended: true })).toEqual({
      action: "ended",
      id: "new",
    })
  })

  test("clears a stale cache when no valid child exists", () => {
    expect(decideCachedChildRestore({ cachedID: "old", activeID: "old", ended: false })).toEqual({ action: "clear" })
  })

  test("does not override a different active child", () => {
    expect(decideCachedChildRestore({ cachedID: "old", activeID: "user-new", latest: { id: "new" }, ended: false })).toEqual({
      action: "keep",
    })
  })

  test("activates a freshly discovered child when there was no cache", () => {
    expect(decideCachedChildRestore({ cachedID: null, activeID: null, latest: { id: "new" }, ended: false })).toEqual({
      action: "activate",
      id: "new",
    })
  })
})

describe("restoreChildSessions", () => {
  test("fetches children once and syncs each newly discovered child", async () => {
    const synced: string[] = []
    const discovered: string[] = []
    const loaded = new Set<string>()

    const result = await restoreChildSessions({
      sessionID: "parent",
      fetchChildren: async () => ({
        data: [child({ id: "plan" }), child({ id: "pattern", agent: "ict_pattern" })],
      }),
      syncSession: async (id) => {
        synced.push(id)
      },
      isCurrent: () => true,
      loaded,
      onDiscovered: (item) => discovered.push(item.id),
    })

    expect(result?.plan?.id).toBe("plan")
    expect(result?.pattern?.id).toBe("pattern")
    expect(synced.sort()).toEqual(["pattern", "plan"])
    expect(discovered.sort()).toEqual(["pattern", "plan"])
    expect([...loaded].sort()).toEqual(["pattern", "plan"])
  })

  test("does not re-sync children already marked loaded", async () => {
    const synced: string[] = []
    const loaded = new Set(["plan"])

    await restoreChildSessions({
      sessionID: "parent",
      fetchChildren: async () => ({ data: [child({ id: "plan" })] }),
      syncSession: async (id) => {
        synced.push(id)
      },
      isCurrent: () => true,
      loaded,
    })

    expect(synced).toEqual([])
  })

  test("returns null and skips sync when the session is no longer current", async () => {
    let current = true
    const synced: string[] = []

    const result = await restoreChildSessions({
      sessionID: "parent",
      fetchChildren: async () => {
        current = false
        return { data: [child({ id: "plan" })] }
      },
      syncSession: async (id) => {
        synced.push(id)
      },
      isCurrent: () => current,
      loaded: new Set(),
    })

    expect(result).toBeNull()
    expect(synced).toEqual([])
  })

  test("reports a child whose sync failed as existing-but-failed and keeps it retryable", async () => {
    const discovered: string[] = []
    const loaded = new Set<string>()
    const result = await restoreChildSessions({
      sessionID: "parent",
      fetchChildren: async () => ({
        data: [child({ id: "plan" }), child({ id: "pattern", agent: "ict_pattern" })],
      }),
      syncSession: async (id) => {
        if (id === "plan") throw new Error("sync down")
      },
      isCurrent: () => true,
      loaded,
      onDiscovered: (item) => discovered.push(item.id),
    })

    expect(discovered).toEqual(["pattern"])
    // 服务端确实存在 plan，同步失败不能用 undefined 冒充「不存在」。
    expect(result?.plan?.id).toBe("plan")
    expect(result?.failed.has("plan")).toBe(true)
    expect(result?.failed.has("pattern")).toBe(false)
    expect(result?.pattern?.id).toBe("pattern")
    expect(loaded.has("plan")).toBe(false)
    expect(loaded.has("pattern")).toBe(true)
  })

  test("keeps the cached id when the child exists on the server but sync failed", () => {
    // 缓存存在 + 服务端存在 + sync 失败：必须保留，不能 clear。
    expect(
      decideCachedChildRestore({
        cachedID: "plan",
        activeID: "plan",
        latest: { id: "plan" },
        ended: false,
        syncFailed: true,
      }),
    ).toEqual({ action: "keep" })
  })

  test("cancels not-started syncs and clears their loaded state after a session switch", async () => {
    let current = true
    const synced: string[] = []
    const discovered: string[] = []
    const loaded = new Set<string>()

    const result = await restoreChildSessions({
      sessionID: "parent",
      fetchChildren: async () => ({
        data: [child({ id: "plan" }), child({ id: "pattern", agent: "ict_pattern" })],
      }),
      syncSession: async (id) => {
        synced.push(id)
        current = false
      },
      isCurrent: () => current,
      loaded,
      onDiscovered: (item) => discovered.push(item.id),
      concurrency: 1,
    })

    expect(result).toBeNull()
    expect(synced).toEqual(["plan"])
    expect(discovered).toEqual([])
    expect([...loaded]).toEqual([])
  })

  test("retries a failed child fetch with bounded attempts", async () => {
    let calls = 0
    const result = await restoreChildSessions({
      sessionID: "parent",
      fetchChildren: async () => {
        calls++
        if (calls < 3) throw new Error("flaky")
        return { data: [child({ id: "plan" })] }
      },
      syncSession: async () => {},
      isCurrent: () => true,
      loaded: new Set(),
      retries: 2,
      retryDelayMs: 1,
    })

    expect(calls).toBe(3)
    expect(result?.plan?.id).toBe("plan")
  })

  test("propagates a failed fetch after retries instead of treating it as no children", async () => {
    const loaded = new Set<string>()
    let calls = 0
    let failure: unknown
    try {
      await restoreChildSessions({
        sessionID: "parent",
        fetchChildren: async () => {
          calls++
          throw new Error("network down")
        },
        syncSession: async () => {},
        isCurrent: () => true,
        loaded,
        retries: 2,
        retryDelayMs: 1,
      })
    } catch (error) {
      failure = error
    }
    expect(String(failure)).toContain("network down")
    expect(calls).toBe(3)
    expect(loaded.size).toBe(0)
  })

  test("并发恢复受 concurrency 限制且全部完成后才返回", async () => {
    let active = 0
    let maxActive = 0
    const synced: string[] = []
    const loaded = new Set<string>()
    const children = Array.from({ length: 7 }, (_, i) => child({ id: `child-${i}` }))

    const result = await restoreChildSessions({
      sessionID: "parent",
      fetchChildren: async () => ({ data: children }),
      syncSession: async (id) => {
        active++
        maxActive = Math.max(maxActive, active)
        await new Promise((resolve) => setTimeout(resolve, 2))
        synced.push(id)
        active--
      },
      isCurrent: () => true,
      loaded,
      concurrency: 2,
    })

    expect(maxActive).toBe(2)
    expect(result?.failed.size).toBe(0)
    expect(synced).toHaveLength(7)
    expect(loaded.size).toBe(7)
  })
})

describe("createChildSessionRestorer", () => {
  test("merges concurrent calls for the same key into one fetch", async () => {
    const restorer = createChildSessionRestorer()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let fetches = 0

    const options = {
      sessionID: "parent",
      fetchChildren: async () => {
        fetches++
        await gate
        return { data: [child({ id: "plan" })] }
      },
      syncSession: async () => {},
      isCurrent: () => true,
      loaded: new Set<string>(),
    }

    const first = restorer("dir\nparent", options)
    const second = restorer("dir\nparent", options)
    release()
    const [a, b] = await Promise.all([first, second])

    expect(fetches).toBe(1)
    expect(a).toBe(b)
    expect(a?.plan?.id).toBe("plan")
  })

  test("deduplicates by key, not only by session id", async () => {
    const restorer = createChildSessionRestorer()
    let fetches = 0

    const options = (loaded: Set<string>) => ({
      sessionID: "parent",
      fetchChildren: async () => {
        fetches++
        return { data: [child({ id: "plan" })] }
      },
      syncSession: async () => {},
      isCurrent: () => true,
      loaded,
    })

    await restorer("dirA\nparent", options(new Set()))
    await restorer("dirB\nparent", options(new Set()))
    expect(fetches).toBe(2)
  })
})
