import type { AgentTaskList, AgentTaskPlan, AgentTaskStep } from "@/context/agent-task"
import type { AgentTaskClient } from "@/utils/agent-task-client"

/**
 * The task center's view of the server's plan types.
 *
 * The real execution state (worker session, agent, lease, executor liveness,
 * interruption states) is declared on `AgentTaskPlan` / `AgentTaskStep` in
 * `@/context/agent-task`; these aliases exist so the components can keep
 * importing one name.
 */
export type PlanPhase = NonNullable<AgentTaskPlan["phase"]>
export type RuntimeStep = AgentTaskStep
export type RuntimePlan = AgentTaskPlan

export type SessionNode = { id: string; parentID?: string }

/** Server page size; the server caps `limit` at 200. */
export const PLAN_PAGE_SIZE = 200
/**
 * Protective upper bound on pages per query. It is no longer the silent end of
 * the list (M9-25): paging follows the real cursor, and reaching this bound
 * with a cursor still in hand is reported to the caller as an explicit
 * truncation so the UI can say so and offer to load more.
 */
export const PLAN_MAX_PAGES = 50

/**
 * Ceiling on the plans the switcher keeps in one bounded merge (M10-D-9).
 *
 * D-AT08-1① (M11-0-9): the bound applies to the loaded window, not to the
 * cumulative seen set. `collectPlanPages` bounds one window (`PLAN_MAX_PAGES` ×
 * `PLAN_PAGE_SIZE`); continuing to load an older window must not drop plans
 * the operator already has on screen, or 「继续加载」 can never reach the end of
 * the server's list. `max` remains available for callers that deliberately
 * want a bounded merge (R-151's explicit drop reporting still works when a
 * caller passes it).
 */
export const PLAN_LIST_MAX = 1_000

/**
 * Merge freshly read pages into the list on screen, in display order (newest
 * first): one entry per plan id, and never more than `PLAN_LIST_MAX` entries.
 *
 * The truncated list passes `[page, onScreen]` and 「继续加载」 passes
 * `[onScreen, olderPage]`, so the order the operator sees never changes when a
 * page is merged in.
 */
export function mergePlanListWithDropped(
  lists: readonly (readonly AgentTaskPlan[])[],
  max = Number.POSITIVE_INFINITY,
) {
  const seen = new Set<string>()
  const merged: AgentTaskPlan[] = []
  let dropped = 0
  for (const plan of lists.flat()) {
    if (seen.has(plan.planId)) continue
    seen.add(plan.planId)
    if (merged.length >= max) {
      dropped += 1
      continue
    }
    merged.push(plan)
  }
  return { plans: merged, dropped }
}

/**
 * R-151: the bound used to truncate silently — `loadMore` could never reach the
 * dropped plans and nothing on screen said they existed. Reporting the drop is
 * compatible with every disposal of the bound (keep it / bound the loaded
 * window / align it with the page cap), so it is not a choice between them.
 */
export function mergePlanList(lists: readonly (readonly AgentTaskPlan[])[], max = Number.POSITIVE_INFINITY) {
  return mergePlanListWithDropped(lists, max).plans
}

/**
 * The complete session family of a dock: the ids the caller passed, every
 * ancestor on the parent chain (unbounded — a depth cap is what dropped deep
 * child sessions in B11-c1) and every descendant the session store knows.
 */
export function sessionFamily(input: {
  ids: readonly string[]
  lookup: (sessionID: string) => SessionNode | undefined
  all?: readonly SessionNode[]
}): Set<string> {
  const family = new Set(input.ids.filter(Boolean))
  const parents = new Map((input.all ?? []).flatMap((node) => (node?.parentID ? [[node.id, node.parentID] as const] : [])))
  const parentOf = (sessionID: string) => input.lookup(sessionID)?.parentID ?? parents.get(sessionID)

  // Ancestors: walk the parent chain to the root, cycle-safe.
  for (const id of [...family]) {
    const seen = new Set<string>([id])
    let current = parentOf(id)
    while (current && !seen.has(current)) {
      seen.add(current)
      family.add(current)
      current = parentOf(current)
    }
  }

  // Descendants the store has loaded: fixpoint over the parent links.
  const all = input.all ?? []
  for (let changed = true; changed; ) {
    changed = false
    for (const node of all) {
      if (!node?.id || family.has(node.id)) continue
      if (node.parentID && family.has(node.parentID)) {
        family.add(node.id)
        changed = true
      }
    }
  }

  return family
}

/**
 * Whether a plan belongs to the family. The walk has no depth cap: a plan
 * created by a delegated child five levels down is still this session's plan.
 */
export function belongsToFamily(
  sessionID: string | undefined,
  family: ReadonlySet<string>,
  parentOf: (sessionID: string) => string | undefined,
): boolean {
  if (!sessionID) return false
  const seen = new Set<string>()
  let current: string | undefined = sessionID
  while (current && !seen.has(current)) {
    if (family.has(current)) return true
    seen.add(current)
    current = parentOf(current)
  }
  return false
}

export type PlanQuery = { sessionIDs?: readonly string[]; limit?: number; before?: number }

/** What one collection of pages produced: the plans plus whether the server still has more. */
export type PlanPages = { items: AgentTaskPlan[]; truncated: boolean; cursor?: number }

/**
 * One page of `/agent-tasks`. `sessionIDs` asks the server for exactly this
 * session family instead of scanning the newest plans of the workspace.
 */
export async function listPlanPage(
  client: AgentTaskClient,
  query: PlanQuery,
  signal?: AbortSignal,
): Promise<AgentTaskList> {
  const response = await client.get({
    url: "/agent-tasks",
    query: {
      ...(query.sessionIDs && query.sessionIDs.length > 0 ? { sessionIDs: query.sessionIDs.join(",") } : {}),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.before === undefined ? {} : { before: query.before }),
    },
    ...(signal ? { signal } : {}),
  })
  const data = response.data as AgentTaskList | undefined
  return { items: data?.items ?? [], ...(data?.cursor === undefined ? {} : { cursor: data.cursor }) }
}

/**
 * Every plan the server has for a query, following `cursor` → `before` until
 * the family is exhausted (B11-c2: a plan past the first page must not be lost;
 * M9-25: past the protective cap too, as long as the cursor keeps advancing).
 *
 * `truncated` is true only when the cap (or a cursor that stopped advancing)
 * ended the walk while the server still had rows: the caller must surface it
 * instead of presenting the short list as the whole family. `cursor` is the
 * `before` a follow-up call needs to continue (`startBefore`).
 *
 * Returns `undefined` when the caller was superseded while paging.
 */
export async function collectPlanPages(
  client: AgentTaskClient,
  query: PlanQuery,
  signal: AbortSignal | undefined,
  current: () => boolean,
  options: { maxPages?: number; startBefore?: number } = {},
): Promise<PlanPages | undefined> {
  const maxPages = options.maxPages ?? PLAN_MAX_PAGES
  const items: AgentTaskPlan[] = []
  let before = options.startBefore
  for (let page = 0; page < maxPages; page++) {
    const data = await listPlanPage(client, { ...query, limit: PLAN_PAGE_SIZE, ...(before === undefined ? {} : { before }) }, signal)
    if (!current()) return undefined
    items.push(...data.items)
    if (data.cursor === undefined || data.items.length === 0) return { items, truncated: false }
    // A cursor that does not move can never make progress: stop and say so.
    if (data.cursor === before) return { items, truncated: true, cursor: data.cursor }
    before = data.cursor
  }
  return { items, truncated: true, ...(before === undefined ? {} : { cursor: before }) }
}

export async function fetchPlan(client: AgentTaskClient, planId: string, signal?: AbortSignal): Promise<AgentTaskPlan> {
  const response = await client.get({
    url: `/agent-tasks/${encodeURIComponent(planId)}`,
    ...(signal ? { signal } : {}),
  })
  return response.data as AgentTaskPlan
}
