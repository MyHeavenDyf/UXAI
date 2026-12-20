import { For, Show, createMemo, createResource, createSignal } from "solid-js"
import type { JSX } from "solid-js"
import { Popover } from "@opencode-ai/ui/popover"
import type { AgentTaskAcceptance, AgentTaskPlan } from "@/context/agent-task"
import { optionalRuntimeComposition } from "./agent-topology"
import { useTaskText } from "./text"

export type TaskCenterSort = "newest" | "failed" | "pending"
export type TaskCenterAcceptance = "all" | AgentTaskAcceptance
export type TaskCenterScope = "all" | "active" | "history"

const STATUSES = ["queued", "running", "succeeded", "failed", "cancelled"] as const
const ACCEPTANCES = ["pending", "accepted", "rejected", "partial", "cancelled"] as const

/** H-2 first slice: search, acceptance filter and a deterministic sort over real plans. */
export function filterTaskPlans(
  plans: readonly AgentTaskPlan[],
  query: string,
  acceptance: TaskCenterAcceptance,
  sort: TaskCenterSort,
  scope: TaskCenterScope = "all",
) {
  const needle = query.trim().toLowerCase()
  const filtered = plans.filter((plan) => {
    if (scope === "active" && plan.acceptance !== "pending") return false
    if (scope === "history" && plan.acceptance === "pending" && plan.phase !== "cancelled") return false
    if (acceptance !== "all" && plan.acceptance !== acceptance) return false
    if (needle.length === 0) return true
    return (plan.title ?? plan.planId).toLowerCase().includes(needle) || plan.planId.toLowerCase().includes(needle)
  })
  const revision = (plan: AgentTaskPlan) => plan.revision ?? 0
  const failed = (plan: AgentTaskPlan) => plan.counts.failed
  const pending = (plan: AgentTaskPlan) =>
    (plan.acceptance === "pending" ? 1_000_000 : 0) +
    plan.counts.queued +
    plan.counts.running +
    plan.counts.failed
  return [...filtered].sort((a, b) => {
    if (sort === "failed" && failed(a) !== failed(b)) return failed(b) - failed(a)
    if (sort === "pending" && pending(a) !== pending(b)) return pending(b) - pending(a)
    return revision(b) - revision(a)
  })
}

export function summarizeTaskCenter(plans: readonly AgentTaskPlan[]) {
  const steps = plans.flatMap((plan) => plan.steps)
  return {
    total: plans.length,
    pendingAcceptance: plans.filter((plan) => plan.acceptance === "pending").length,
    failedSteps: plans.reduce((sum, plan) => sum + plan.counts.failed, 0),
    blockedSteps: steps.filter((step) => step.blocked || step.resumeBlocked).length,
  }
}

export type GlobalTaskCenterViewProps = {
  plans?: AgentTaskPlan[]
  loading?: boolean
  error?: string
  t?: (key: string, params?: Record<string, string | number>) => string
  onRefresh?: () => void
}

/** Project-level task center view; the surrounding entry owns the API read. */
export function GlobalTaskCenterView(props: GlobalTaskCenterViewProps): JSX.Element {
  const t = useTaskText(props.t)
  const [query, setQuery] = createSignal("")
  const [acceptance, setAcceptance] = createSignal<TaskCenterAcceptance>("all")
  const [sort, setSort] = createSignal<TaskCenterSort>("newest")
  const [scope, setScope] = createSignal<TaskCenterScope>("all")
  const scopedPlans = createMemo(() =>
    filterTaskPlans(props.plans ?? [], "", "all", "newest", scope()),
  )
  const summary = createMemo(() => summarizeTaskCenter(scopedPlans()))
  const items = createMemo(() => filterTaskPlans(props.plans ?? [], query(), acceptance(), sort(), scope()))
  return (
    <div
      data-global-task-center
      style={{
        background: "#fff",
        "border-radius": "12px",
        "box-shadow": "0 4px 16px rgba(0,0,0,0.12), 0 0 0 1px rgba(0,0,0,0.06)",
        padding: "10px",
        "max-height": "70vh",
        overflow: "auto",
      }}
    >
      <div style={{ display: "flex", "align-items": "center", "justify-content": "space-between", gap: "8px" }}>
        <span style={{ "font-size": "12px", "font-weight": 600 }}>{t("task.center.title")}</span>
        <button
          type="button"
          data-global-task-refresh
          onClick={() => props.onRefresh?.()}
          style={{ "font-size": "11px", cursor: "pointer" }}
        >
          {t("task.center.refresh")}
        </button>
      </div>
      <div style={{ display: "flex", gap: "6px", "margin-top": "6px", "flex-wrap": "wrap" }}>
        <input
          type="search"
          aria-label={t("task.center.search")}
          placeholder={t("task.center.search")}
          data-global-task-search
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
          style={{ "font-size": "11px", padding: "3px 6px", flex: "1 1 120px" }}
        />
        <select
          aria-label={t("task.center.allAcceptance")}
          data-global-task-acceptance
          value={acceptance()}
          onChange={(event) => setAcceptance(event.currentTarget.value as TaskCenterAcceptance)}
          style={{ "font-size": "11px" }}
        >
          <option value="all">{t("task.center.allAcceptance")}</option>
          <For each={ACCEPTANCES}>{(value) => <option value={value}>{t(`task.acceptance.${value}`)}</option>}</For>
        </select>
        <select
          aria-label={t("task.center.scope")}
          data-global-task-scope
          value={scope()}
          onChange={(event) => setScope(event.currentTarget.value as TaskCenterScope)}
          style={{ "font-size": "11px" }}
        >
          <option value="all">{t("task.center.all")}</option>
          <option value="active">{t("task.center.active")}</option>
          <option value="history">{t("task.center.history")}</option>
        </select>
        <select
          aria-label={t("task.center.sort")}
          data-global-task-sort
          value={sort()}
          onChange={(event) => setSort(event.currentTarget.value as TaskCenterSort)}
          style={{ "font-size": "11px" }}
        >
          <option value="newest">{t("task.center.newest")}</option>
          <option value="failed">{t("task.center.failedFirst")}</option>
          <option value="pending">{t("task.center.pendingFirst")}</option>
        </select>
      </div>
      <Show when={props.loading}>
        <div data-global-task-loading style={{ "margin-top": "6px", "font-size": "11px" }}>
          {t("task.center.loading")}
        </div>
      </Show>
      <Show when={!props.loading && props.error}>
        <div data-global-task-error style={{ "margin-top": "6px", "font-size": "11px", color: "var(--octo-danger, #d93025)" }}>
          {t("task.center.error", { reason: props.error ?? "" })}
        </div>
      </Show>
      <Show when={!props.loading && !props.error && (props.plans?.length ?? 0) === 0}>
        <div data-global-task-empty style={{ "margin-top": "6px", "font-size": "11px" }}>
          {t("task.center.empty")}
        </div>
      </Show>
      <Show when={!props.loading && !props.error && (props.plans?.length ?? 0) > 0}>
        <div data-global-task-summary style={{ "margin-top": "6px", "font-size": "11px" }}>
          <div>
            {t("task.center.total")} {summary().total} · {t("task.center.pendingAcceptance")}{" "}
            {summary().pendingAcceptance}
          </div>
          <div>
            {t("task.center.failedSteps")} {summary().failedSteps} · {t("task.center.blockedSteps")}{" "}
            {summary().blockedSteps}
          </div>
        </div>
        <div data-global-task-list style={{ "margin-top": "6px" }}>
          <For each={items()}>
            {(plan) => (
              <div
                data-global-task={plan.planId}
                style={{
                  "margin-top": "6px",
                  "padding-top": "6px",
                  "border-top": "1px solid var(--octo-border-divider, rgba(0,0,0,0.06))",
                  "font-size": "11px",
                }}
              >
                <div style={{ "font-weight": 600, "overflow-wrap": "anywhere" }}>{plan.title ?? plan.planId}</div>
                <div data-global-task-acceptance-value>{t(`task.acceptance.${plan.acceptance}`)}</div>
                <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap" }}>
                  <For each={STATUSES}>
                    {(status) => (
                      <span data-global-task-count={status}>
                        {t(`task.status.${status}`)} {plan.counts[status]}
                      </span>
                    )}
                  </For>
                </div>
                <div data-global-task-blocked>
                  {t("task.center.blockedSteps")}{" "}
                  {plan.steps.filter((step) => step.blocked || step.resumeBlocked).length}
                </div>
              </div>
            )}
          </For>
          <Show when={items().length === 0}>
            <div data-global-task-no-match style={{ "margin-top": "6px", "font-size": "11px" }}>
              {t("task.center.empty")}
            </div>
          </Show>
        </div>
      </Show>
    </div>
  )
}

export type GlobalTaskCenterEntryProps = {
  directory?: string
  t?: (key: string, params?: Record<string, string | number>) => string
}

/**
 * Titlebar entry for the project-level task center. The existing session Dock
 * remains the current-session layer; this is the project layer (H-2).
 */
export function GlobalTaskCenterEntry(props: GlobalTaskCenterEntryProps): JSX.Element {
  const [shown, setShown] = createSignal(false)
  const [tick, setTick] = createSignal(0)
  const composition = optionalRuntimeComposition()
  const t = useTaskText(props.t)
  const [plans] = createResource(
    () => (shown() ? { directory: props.directory, tick: tick() } : undefined),
    async (source) => composition?.agentTaskList(200, source.directory).then((page) => page.items),
  )
  if (composition === undefined) return null
  return (
    <Popover
      open={shown()}
      onOpenChange={setShown}
      triggerAs="button"
      triggerProps={{
        type: "button",
        "aria-label": t("task.center.title"),
        class:
          "flex items-center justify-center rounded-[6px] transition-colors hover:bg-black/[0.06] active:bg-black/[0.10]",
        style: { height: "32px", padding: "0 8px", cursor: "pointer", "font-size": "12px" },
      }}
      trigger={<span data-global-task-entry>{t("task.center.title")}</span>}
      class="[&_[data-slot=popover-body]]:p-0 w-[420px] max-w-[calc(100vw-40px)] rounded-xl"
      gutter={4}
      placement="bottom-end"
    >
      <GlobalTaskCenterView
        plans={plans()}
        loading={plans.loading}
        error={plans.error === undefined ? undefined : String(plans.error)}
        t={props.t}
        onRefresh={() => setTick((value) => value + 1)}
      />
    </Popover>
  )
}
