import { describe, expect, test } from "bun:test"
import { PLAN_LIST_MAX, PLAN_MAX_PAGES, PLAN_PAGE_SIZE, belongsToFamily, collectPlanPages, mergePlanList, mergePlanListWithDropped, sessionFamily } from "./plan-runtime"
import type { AgentTaskPlan } from "@/context/agent-task"
import type { AgentTaskClient } from "@/utils/agent-task-client"

// 运行方式:
//   cd packages/app && /Users/blue-zone-mac/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe \
//     test --conditions=browser --preload ./happydom.ts ./octoapp/components/agent-task-center/plan-runtime.at08.test.ts --timeout 300000
//
// AT-08：主会话与未加载子会话均有计划、总数 > 1600；续页 / 切换计划 / 筛选 / 重连后
// 无漏项无重复。
//
// 只 import `.ts` 模块（`plan-runtime.ts`）：直接 import `.tsx` provider 会因套件级 JSX
// 变换缓存污染同进程后续 `.tsx` 测试（R-136）。因此这里用 `createList` 复刻
// `session-task-plan.tsx` 的列表状态机（`load` / `loadMore` 的分支与合并顺序），其余
// 全部走真实实现：`collectPlanPages` / `mergePlanList` / `sessionFamily` /
// `belongsToFamily`。

const MAIN = "ses_main"
/** 委派出来的子会话：客户端 session store 从未加载它，只有服务端知道它的父子关系。 */
const CHILD = "ses_child"
const SESSIONS: Record<string, string | undefined> = { [MAIN]: undefined, [CHILD]: MAIN }

type Row = { planId: string; sessionID: string; createdAt: number }

const toPlan = (row: Row): AgentTaskPlan => ({
  planId: row.planId,
  sessionID: row.sessionID,
  steps: [],
  milestones: [],
  counts: { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 },
  acceptance: "pending",
})

/** `i = 0` 最新；每 5 条里 2 条属于未加载的子会话。 */
const buildRows = (total: number): Row[] =>
  Array.from({ length: total }, (_, index) => ({
    planId: `plan_${index}`,
    sessionID: index % 5 < 2 ? CHILD : MAIN,
    createdAt: 1_000_000 + (total - index),
  }))

/**
 * 服务端 `TaskPlan.list` 的等价实现（`packages/opencode/src/runtime/task-plan.ts`）：
 * `limit` 夹在 [1, 200]、`sessionIDs` 由服务端展开到委派子树、`before` 是
 * `createdAt < before`、只有还有剩余行时才返回 `cursor`（最后一行的 createdAt）。
 */
const createServer = (rows: readonly Row[], options: { failFirst?: number } = {}) => {
  const queries: Array<{ limit?: number; before?: number; sessionIDs?: string }> = []
  let failures = options.failFirst ?? 0
  const client = {
    get: async ({ query }: { query?: Record<string, string | number | undefined> }) => {
      if (failures > 0) {
        failures -= 1
        throw new Error("connection dropped")
      }
      const limit = Math.min(Math.max(Number(query?.limit ?? 50), 1), 200)
      const before = query?.before === undefined ? undefined : Number(query.before)
      const sessionIDs = typeof query?.sessionIDs === "string" && query.sessionIDs.length > 0 ? query.sessionIDs.split(",") : []
      queries.push({
        ...(query?.limit === undefined ? {} : { limit: Number(query.limit) }),
        ...(before === undefined ? {} : { before }),
        ...(sessionIDs.length === 0 ? {} : { sessionIDs: sessionIDs.join(",") }),
      })
      const wanted = new Set(sessionIDs)
      for (let changed = true; changed; ) {
        changed = false
        for (const [id, parent] of Object.entries(SESSIONS)) {
          if (wanted.has(id) || parent === undefined || !wanted.has(parent)) continue
          wanted.add(id)
          changed = true
        }
      }
      const matching = rows
        .filter((row) => (wanted.size === 0 || wanted.has(row.sessionID)) && (before === undefined || row.createdAt < before))
        .sort((a, b) => b.createdAt - a.createdAt)
      const page = matching.slice(0, limit)
      return {
        data: {
          items: page.map(toPlan),
          ...(matching.length > limit && page.length > 0 ? { cursor: page[page.length - 1]!.createdAt } : {}),
        },
      }
    },
  } as unknown as AgentTaskClient
  return { client, queries }
}

/**
 * `useSessionPlan` 列表状态机的复刻（`session-task-plan.tsx`）：
 * 截断时 `mergePlanList([candidates, previous])` + 记下 moreState，否则整体替换；
 * 「继续加载」走 `mergePlanList([previous, next.items])`。
 */
const createList = (client: AgentTaskClient, maxPages?: number) => {
  let plans: AgentTaskPlan[] = []
  let more: { key: string; ids: string[]; cursor?: number } | undefined
  const load = async (ids: string[]) => {
    const key = [...ids].sort().join(",")
    const exact = await collectPlanPages(client, { sessionIDs: ids }, undefined, () => true, maxPages === undefined ? {} : { maxPages })
    if (!exact) return
    if (more && more.key !== key) more = undefined
    if (exact.truncated) {
      plans = mergePlanList([exact.items, plans])
      more = { key, ids, ...(exact.cursor === undefined ? {} : { cursor: exact.cursor }) }
      return
    }
    plans = exact.items
    more = undefined
  }
  const loadMore = async () => {
    if (!more) return
    const state = more
    const next = await collectPlanPages(
      client,
      { sessionIDs: state.ids },
      undefined,
      () => true,
      maxPages === undefined ? { startBefore: state.cursor } : { maxPages, startBefore: state.cursor },
    )
    if (!next) return
    plans = mergePlanList([plans, next.items])
    more = next.truncated ? { ...state, ...(next.cursor === undefined ? {} : { cursor: next.cursor }) } : undefined
  }
  return { get plans() { return plans }, get more() { return more }, load, loadMore }
}

const ids = (plans: readonly AgentTaskPlan[]) => plans.map((plan) => plan.planId)
const unique = (plans: readonly AgentTaskPlan[]) => new Set(ids(plans)).size

const TOTAL = 1_700
const rows = buildRows(TOTAL)
const everyId = new Set(rows.map((row) => row.planId))
const childCount = rows.filter((row) => row.sessionID === CHILD).length

describe("AT-08 组合场景：主会话 + 未加载子会话 + 总数 > 1600", () => {
  test("一次列表读全：主会话与未加载子会话的计划都在，不漏不重", async () => {
    expect(TOTAL).toBeGreaterThan(1_600)
    const server = createServer(rows)
    const list = createList(server.client)

    await list.load([MAIN])

    expect(list.plans).toHaveLength(TOTAL)
    expect(unique(list.plans)).toBe(TOTAL)
    expect(new Set(ids(list.plans))).toEqual(everyId)
    expect(list.more).toBeUndefined()
    // 未加载子会话的计划没有被客户端再过滤掉（服务端展开是权威的，M9-24）。
    expect(list.plans.filter((plan) => plan.sessionID === CHILD)).toHaveLength(childCount)
    expect(childCount).toBeGreaterThan(0)
    // 客户端 session store 里没有这个子会话：本地家族推断看不到它，所以精确家族查询
    // 是这些计划不丢的唯一原因。
    const family = sessionFamily({ ids: [MAIN], lookup: () => undefined, all: [{ id: MAIN }] })
    expect(family.has(CHILD)).toBe(false)
    expect(belongsToFamily(CHILD, family, () => undefined)).toBe(false)
    // 每页都按服务端上限 200 读取，且游标严格向前。
    expect(server.queries.every((query) => query.limit === PLAN_PAGE_SIZE)).toBe(true)
    const befores = server.queries.slice(1).map((query) => query.before!)
    expect(befores.every((before, index) => index === 0 || before < befores[index - 1]!)).toBe(true)
  })

  test("切换计划后重列：不漏不重", async () => {
    const server = createServer(rows)
    const list = createList(server.client)
    await list.load([MAIN])

    // 操作者选中另一条计划（`select` → refresh），随后后台重列。
    await list.load([MAIN])

    expect(list.plans).toHaveLength(TOTAL)
    expect(unique(list.plans)).toBe(TOTAL)
    expect(new Set(ids(list.plans))).toEqual(everyId)
    expect(list.more).toBeUndefined()
  })

  test("筛选（会话家族变化）后重列：不漏不重、不残留旧范围", async () => {
    const server = createServer(rows)
    const list = createList(server.client)
    await list.load([MAIN])

    // 筛选收窄到子会话：列表必须正好是这个范围，不残留主会话的计划。
    await list.load([CHILD])
    expect(list.plans).toHaveLength(childCount)
    expect(list.plans.every((plan) => plan.sessionID === CHILD)).toBe(true)
    expect(unique(list.plans)).toBe(childCount)

    // 家族扩大（发现新的子会话 id）：仍然不漏不重。
    await list.load([MAIN, CHILD])
    expect(list.plans).toHaveLength(TOTAL)
    expect(unique(list.plans)).toBe(TOTAL)
    expect(new Set(ids(list.plans))).toEqual(everyId)
  })

  test("重连后重列：不漏不重", async () => {
    // 第一次连接在第一页就断了。
    const dropped = createServer(rows, { failFirst: 1 })
    const first = createList(dropped.client)
    await expect(first.load([MAIN])).rejects.toThrow("connection dropped")
    expect(first.plans).toEqual([])

    // 重连：新的连接、同一份服务端数据，从头重列。
    const reconnected = createServer(rows)
    const list = createList(reconnected.client)
    await list.load([MAIN])

    expect(list.plans).toHaveLength(TOTAL)
    expect(unique(list.plans)).toBe(TOTAL)
    expect(new Set(ids(list.plans))).toEqual(everyId)
    expect(list.more).toBeUndefined()
  })
})

describe("AT-08 续页（截断后继续加载）", () => {
  // 下面两条是 AT-08 判据本身，当前**红**：`mergePlanList` 的 `PLAN_LIST_MAX`（1000）
  // 上界作用在「已见集合」上，截断路径下继续加载永远到不了第 1001 条。
  // 用 `test.failing` 记录「已知不满足」——它不是 skip：一旦上界与分页策略对齐、
  // 判据成立，这两条会立刻变红提醒去掉标记。决策点见
  // docs/goal/deepseek-harness-migration/m10/M10-AT-05_AT-08.md。
  test.failing("保护上限截断后继续加载到耗尽：不漏不重", async () => {
    const server = createServer(rows)
    const list = createList(server.client, 2)

    await list.load([MAIN])
    expect(list.more).toBeDefined()
    for (let guard = 0; list.more && guard < 50; guard += 1) await list.loadMore()

    // 判据：继续加载到游标耗尽后，列表必须正好是服务端的那份全集。
    expect(list.more).toBeUndefined()
    expect(unique(list.plans)).toBe(TOTAL)
    expect(new Set(ids(list.plans))).toEqual(everyId)
  })

  test.failing("默认参数下总数超过保护上限（> 10000）时，续页也必须不漏不重", async () => {
    const big = buildRows(PLAN_MAX_PAGES * PLAN_PAGE_SIZE + 2_000)
    const server = createServer(big)
    const list = createList(server.client)

    await list.load([MAIN])
    for (let guard = 0; list.more && guard < 200; guard += 1) await list.loadMore()

    expect(list.more).toBeUndefined()
    expect(unique(list.plans)).toBe(big.length)
    expect(new Set(ids(list.plans))).toEqual(new Set(big.map((row) => row.planId)))
  })

  // R-151 的最小缓解：上界丢弃必须**显式可回报**，否则「继续加载」永远到不了被丢弃的条目，
  // 而界面没有任何提示（三种边界处置方案都与本条兼容）。
  test("上界丢弃必须可回报：mergePlanListWithDropped 给出被丢弃的唯一计划数", () => {
    const rows = buildRows(1_200).map(toPlan)
    const merged = mergePlanListWithDropped([rows])
    expect(merged.plans.length).toBe(PLAN_LIST_MAX)
    expect(merged.dropped).toBe(1_200 - PLAN_LIST_MAX)
    // 不截断时为 0。
    expect(mergePlanListWithDropped([buildRows(10).map(toPlan)]).dropped).toBe(0)
    // 现有 mergePlanList 的返回值不变（characterization 仍成立）。
    expect(mergePlanList([rows]).length).toBe(PLAN_LIST_MAX)
  })

  test("上界现状（characterization）：截断路径的合并列表被 PLAN_LIST_MAX 截断，最旧的条目被丢弃", async () => {
    const server = createServer(rows)
    const list = createList(server.client, 2)

    await list.load([MAIN])
    let pages = 0
    for (let guard = 0; list.more && guard < 50; guard += 1) {
      await list.loadMore()
      pages += 1
    }

    // 游标确实走到了尽头（服务端已无更多行）……
    expect(list.more).toBeUndefined()
    expect(pages).toBeGreaterThan(0)
    // ……但列表停在 PLAN_LIST_MAX，且丢掉的正是最旧的那批。
    expect(list.plans).toHaveLength(PLAN_LIST_MAX)
    expect(ids(list.plans)).toEqual(rows.slice(0, PLAN_LIST_MAX).map((row) => row.planId))
    expect(unique(list.plans)).toBe(PLAN_LIST_MAX)
  })
})
