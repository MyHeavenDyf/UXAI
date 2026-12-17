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
/** Upper bound on pages per query: a cursor that stops advancing must not loop forever. */
export const PLAN_MAX_PAGES = 8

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
 * the family is exhausted (B11-c2: a plan past the first page must not be lost).
 * Returns `undefined` when the caller was superseded while paging.
 */
export async function collectPlanPages(
  client: AgentTaskClient,
  query: PlanQuery,
  signal: AbortSignal | undefined,
  current: () => boolean,
): Promise<AgentTaskPlan[] | undefined> {
  const items: AgentTaskPlan[] = []
  let before: number | undefined
  for (let page = 0; page < PLAN_MAX_PAGES; page++) {
    const data = await listPlanPage(client, { ...query, limit: PLAN_PAGE_SIZE, ...(before === undefined ? {} : { before }) }, signal)
    if (!current()) return undefined
    items.push(...data.items)
    if (data.cursor === undefined || data.items.length === 0) break
    before = data.cursor
  }
  return items
}

export async function fetchPlan(client: AgentTaskClient, planId: string, signal?: AbortSignal): Promise<AgentTaskPlan> {
  const response = await client.get({
    url: `/agent-tasks/${encodeURIComponent(planId)}`,
    ...(signal ? { signal } : {}),
  })
  return response.data as AgentTaskPlan
}
