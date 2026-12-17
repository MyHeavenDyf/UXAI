import { describe, expect, test } from "bun:test"
import { PLAN_MAX_PAGES, PLAN_PAGE_SIZE, collectPlanPages } from "./plan-runtime"
import type { AgentTaskPlan } from "@/context/agent-task"
import type { AgentTaskClient } from "@/utils/agent-task-client"

const plan = (index: number): AgentTaskPlan => ({
  planId: `plan_${index}`,
  steps: [],
  milestones: [],
  counts: { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 },
  acceptance: "pending",
})

/**
 * A server that pages `total` plans newest-first with `cursor` = the createdAt
 * of the last row of the page, exactly like `TaskPlan.list`.
 */
const pagingClient = (total: number, options: { alwaysCursor?: boolean } = {}) => {
  const queries: Array<{ limit?: number; before?: number; sessionIDs?: string }> = []
  const client = {
    get: async ({ query }: { query?: Record<string, string | number | undefined> }) => {
      queries.push({
        ...(query?.limit === undefined ? {} : { limit: Number(query.limit) }),
        ...(query?.before === undefined ? {} : { before: Number(query.before) }),
        ...(query?.sessionIDs === undefined ? {} : { sessionIDs: String(query.sessionIDs) }),
      })
      const limit = Number(query?.limit ?? 50)
      const before = query?.before === undefined ? Number.MAX_SAFE_INTEGER : Number(query.before)
      // createdAt = index + 1, newest first.
      const matching = Array.from({ length: total }, (_, index) => index + 1)
        .filter((createdAt) => createdAt < before)
        .sort((a, b) => b - a)
      const page = matching.slice(0, limit)
      const hasMore = matching.length > page.length
      return {
        data: {
          items: page.map((createdAt) => plan(createdAt)),
          ...(hasMore || (options.alwaysCursor === true && page.length > 0)
            ? { cursor: page[page.length - 1]! }
            : {}),
        },
      }
    },
  } as unknown as AgentTaskClient
  return { client, queries }
}

describe("M9-25 plan pagination", () => {
  test("follows the real cursor past the protective cap instead of stopping at 8 pages", async () => {
    // 12 pages of 200 = 2400 plans: the old loop stopped after 8 pages and
    // silently returned 1600 of them.
    const pages = 12
    const { client, queries } = pagingClient(PLAN_PAGE_SIZE * pages)
    const result = await collectPlanPages(client, {}, undefined, () => true)
    expect(result).toBeDefined()
    expect(result!.items).toHaveLength(PLAN_PAGE_SIZE * pages)
    expect(result!.truncated).toBe(false)
    // Every page but the first one asks for the cursor of the page before it
    // (the createdAt of that page's oldest row).
    expect(queries[0]!.before).toBeUndefined()
    expect(queries.slice(1).map((query) => query.before)).toEqual(
      Array.from({ length: pages - 1 }, (_, index) => PLAN_PAGE_SIZE * (pages - index - 1) + 1),
    )
    // No duplicates, no gaps.
    expect(new Set(result!.items.map((item) => item.planId)).size).toBe(result!.items.length)
    expect(pages).toBeGreaterThan(8)
  })

  test("a cursor that never advances is reported as truncated, not as a short list", async () => {
    const { client } = pagingClient(PLAN_PAGE_SIZE * 50, { alwaysCursor: true })
    const result = await collectPlanPages(client, {}, undefined, () => true, { maxPages: 3 })
    expect(result!.items).toHaveLength(PLAN_PAGE_SIZE * 3)
    // The caller must be able to say "there is more" instead of silently
    // showing 600 of 10 000 plans.
    expect(result!.truncated).toBe(true)
    expect(result!.cursor).toBeDefined()
  })

  test("an exhausted cursor is not truncated", async () => {
    const { client } = pagingClient(3)
    const result = await collectPlanPages(client, {}, undefined, () => true)
    expect(result!.items).toHaveLength(3)
    expect(result!.truncated).toBe(false)
  })

  test("load more continues from the returned cursor without repeating a page", async () => {
    const { client } = pagingClient(PLAN_PAGE_SIZE * 10, { alwaysCursor: true })
    const first = await collectPlanPages(client, {}, undefined, () => true, { maxPages: 2 })
    expect(first!.truncated).toBe(true)
    const second = await collectPlanPages(client, {}, undefined, () => true, { maxPages: 2, startBefore: first!.cursor })
    expect(second!.items).toHaveLength(PLAN_PAGE_SIZE * 2)
    const ids = new Set([...first!.items, ...second!.items].map((item) => item.planId))
    expect(ids.size).toBe(PLAN_PAGE_SIZE * 4)
    expect(second!.items[0]!.planId).not.toBe(first!.items[first!.items.length - 1]!.planId)
  })

  test("a superseded caller still gets undefined", async () => {
    const { client } = pagingClient(10)
    expect(await collectPlanPages(client, {}, undefined, () => false)).toBeUndefined()
  })
})
