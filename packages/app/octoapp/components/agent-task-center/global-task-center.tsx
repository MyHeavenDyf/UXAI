import { For, Show, createEffect, createMemo, createResource, createSignal } from "solid-js"
import type { JSX } from "solid-js"
import { Popover } from "@opencode-ai/ui/popover"
import type { AgentTaskAcceptance, AgentTaskPlan } from "@/context/agent-task"
import { SubmitReceipts } from "@/context/submit-receipt"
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
    awaitingDispositionSteps: steps.filter((step) => step.state === "awaiting_disposition").length,
  }
}

export type GoalSummary = {
  objective?: string
  phase?: string
  instances: number
}

/** Group real Agent Instance goals by objective/phase; instances without a goal are omitted. */
export function summarizeGoals(
  instances: readonly { goal?: { objective?: string; phase?: string } }[],
): GoalSummary[] {
  const groups = new Map<string, GoalSummary>()
  for (const instance of instances) {
    const objective = instance.goal?.objective
    const phase = instance.goal?.phase
    if (objective === undefined && phase === undefined) continue
    const key = `${objective ?? ""}\u0000${phase ?? ""}`
    const existing = groups.get(key)
    if (existing !== undefined) {
      existing.instances += 1
      continue
    }
    groups.set(key, {
      ...(objective === undefined ? {} : { objective }),
      ...(phase === undefined ? {} : { phase }),
      instances: 1,
    })
  }
  return [...groups.values()].sort((a, b) => a.objective?.localeCompare(b.objective ?? "") ?? 0)
}

export type TaskBatchResult = { planId: string; ok: boolean; error?: string }

export type GlobalTaskCenterViewProps = {
  plans?: AgentTaskPlan[]
  loading?: boolean
  error?: string
  t?: (key: string, params?: Record<string, string | number>) => string
  onPause?: (planIds: string[]) => Promise<TaskBatchResult[] | void>
  onCancel?: (planIds: string[]) => Promise<TaskBatchResult[] | void>
  onDispose?: (
    planId: string,
    stepId: string,
    input: { action: "completed" | "terminated" | "retry"; detail?: string },
  ) => Promise<void> | void
  onRefresh?: () => void | Promise<void>
  goals?: GoalSummary[]
  goalsLoading?: boolean
  goalsError?: string
  onLoadGoals?: () => void
}

/** Project-level task center view; the surrounding entry owns the API read. */
export function GlobalTaskCenterView(props: GlobalTaskCenterViewProps): JSX.Element {
  const t = useTaskText(props.t)
  const [query, setQuery] = createSignal("")
  const [acceptance, setAcceptance] = createSignal<TaskCenterAcceptance>("all")
  const [sort, setSort] = createSignal<TaskCenterSort>("newest")
  const [scope, setScope] = createSignal<TaskCenterScope>("all")
  const [selected, setSelected] = createSignal<Set<string>>(new Set())
  const [showGoals, setShowGoals] = createSignal(false)
  const [acting, setActing] = createSignal<"pause" | "cancel">()
  const [confirmingAction, setConfirmingAction] = createSignal<"pause" | "cancel">()
  const [actionResults, setActionResults] = createSignal<TaskBatchResult[]>()
  const [discardConfirm, setDiscardConfirm] = createSignal<string>()
  const [actionError, setActionError] = createSignal<string>()
  const [dispositionDetails, setDispositionDetails] = createSignal<Record<string, string>>({})
  const [dispositionBusy, setDispositionBusy] = createSignal<string>()
  const [dispositionError, setDispositionError] = createSignal<string>()
  const scopedPlans = createMemo(() =>
    filterTaskPlans(props.plans ?? [], "", "all", "newest", scope()),
  )
  const summary = createMemo(() => summarizeTaskCenter(scopedPlans()))
  const needsOperatorReceipts = () => SubmitReceipts.needsOperatorCount()
  const needsOperatorItems = () => SubmitReceipts.needsOperatorItems()
  const items = createMemo(() => filterTaskPlans(props.plans ?? [], query(), acceptance(), sort(), scope()))
  // M12-0-3: a filter/scope change must not leave invisible plans selected —
  // batch actions only ever touch what the operator can still see.
  createEffect(() => {
    const visible = new Set(items().map((plan) => plan.planId))
    const current = selected()
    if ([...current].every((planId) => visible.has(planId))) return
    setSelected(new Set([...current].filter((planId) => visible.has(planId))))
  })
  const dispositionSteps = createMemo(() =>
    scopedPlans().flatMap((plan) =>
      plan.steps
        .filter((step) => step.state === "awaiting_disposition")
        .map((step) => ({ plan, step })),
    ),
  )
  const disposeStep = async (
    planId: string,
    stepId: string,
    action: "completed" | "terminated" | "retry",
  ) => {
    if (props.onDispose === undefined) return
    const key = `${planId}:${stepId}`
    setDispositionBusy(key)
    setDispositionError(undefined)
    try {
      const detail = dispositionDetails()[key]?.trim()
      await props.onDispose(planId, stepId, {
        action,
        ...(detail === undefined || detail.length === 0 ? {} : { detail }),
      })
      await props.onRefresh?.()
    } catch (error) {
      setDispositionError(String(error))
    } finally {
      setDispositionBusy(undefined)
    }
  }
  const toggle = (planId: string, checked: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous)
      if (checked) next.add(planId)
      else next.delete(planId)
      return next
    })
  }
  const runAction = (action: "pause" | "cancel") => {
    const callback = action === "pause" ? props.onPause : props.onCancel
    if (selected().size === 0 || callback === undefined || acting() !== undefined) return
    setActionError(undefined)
    setActionResults(undefined)
    setConfirmingAction(action)
  }
  const confirmAction = async () => {
    const action = confirmingAction()
    const callback = action === "pause" ? props.onPause : props.onCancel
    if (action === undefined || callback === undefined || acting() !== undefined) return
    const planIds = [...selected()]
    if (planIds.length === 0) return
    setConfirmingAction(undefined)
    setActing(action)
    setActionError(undefined)
    try {
      const results = await callback(planIds)
      const settled: TaskBatchResult[] = Array.isArray(results)
        ? results
        : planIds.map((planId) => ({ planId, ok: true }))
      setActionResults(settled)
      // Keep only failed plans selected so a retry never re-submits successes.
      setSelected(new Set(settled.filter((item) => !item.ok).map((item) => item.planId)))
      await props.onRefresh?.()
    } catch (error) {
      setActionError(String(error))
    } finally {
      setActing(undefined)
    }
  }
  return (
    <div
      data-global-task-center
      style={{
        background: "var(--octo-surface-page, #fff)",
        "border-radius": "12px",
        "box-shadow": "0 4px 16px rgba(0,0,0,0.12), 0 0 0 1px rgba(0,0,0,0.06)",
        padding: "10px",
        "max-height": "70vh",
        overflow: "auto",
      }}
    >
      <div style={{ display: "flex", "align-items": "center", "justify-content": "space-between", gap: "8px" }}>
        <span style={{ "font-size": "12px", "font-weight": 600 }}>{t("task.center.title")}</span>
        <div style={{ display: "flex", gap: "6px" }}>
          <button
            type="button"
            data-global-task-goals-toggle
            aria-pressed={showGoals()}
            onClick={() => {
              const next = !showGoals()
              setShowGoals(next)
              if (next) props.onLoadGoals?.()
            }}
            style={{ "font-size": "11px", cursor: "pointer" }}
          >
            {t("task.center.goals")}
          </button>
          <button
            type="button"
            data-global-task-refresh
            onClick={() => props.onRefresh?.()}
            style={{ "font-size": "11px", cursor: "pointer" }}
          >
            {t("task.center.refresh")}
          </button>
        </div>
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
      <Show when={showGoals()}>
        <div data-global-task-goals style={{ "margin-top": "8px", "font-size": "11px" }}>
          <div style={{ "font-weight": 600 }}>{t("task.center.goalOverview")}</div>
          <Show when={props.goalsLoading}>
            <div data-global-task-goals-loading>{t("task.center.goalsLoading")}</div>
          </Show>
          <Show when={!props.goalsLoading && props.goalsError}>
            <div data-global-task-goals-error style={{ color: "var(--octo-danger, #d93025)" }}>
              {t("task.center.goalsError", { reason: props.goalsError ?? "" })}
            </div>
          </Show>
          <Show when={!props.goalsLoading && !props.goalsError}>
            <For each={props.goals ?? []}>
              {(goal) => (
                <div data-global-task-goal>
                  {goal.objective ?? t("task.center.goalUnknown")} · {goal.phase ?? t("task.center.goalUnknown")} ·{" "}
                  {t("task.center.goalInstances", { count: goal.instances })}
                </div>
              )}
            </For>
            <Show when={(props.goals?.length ?? 0) === 0}>
              <div data-global-task-goals-empty>{t("task.center.goalsEmpty")}</div>
            </Show>
          </Show>
        </div>
      </Show>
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
          <div data-global-task-center-disposition>
            {t("task.center.dispositionSteps")} {summary().awaitingDispositionSteps}
          </div>
          <div data-global-task-center-needs-operator>
            {t("task.center.needsOperator")} {needsOperatorReceipts()}
          </div>
          <Show when={needsOperatorItems().length > 0}>
            <div data-global-task-center-needs-operator-list style={{ "margin-top": "4px" }}>
              <For each={needsOperatorItems()}>
                {(receipt) => (
                  <div
                    data-global-task-needs-operator={receipt.messageID}
                    style={{
                      "margin-top": "4px",
                      padding: "4px",
                      border: "1px solid var(--octo-border-divider, rgba(0,0,0,0.08))",
                      "border-radius": "6px",
                    }}
                  >
                    <div>
                      {receipt.sessionID} · {receipt.messageID}
                    </div>
                    <div style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>{receipt.error ?? "—"}</div>
                    <div style={{ display: "flex", gap: "6px", "margin-top": "3px" }}>
                      <Show when={receipt.retry !== undefined}>
                        <button
                          type="button"
                          data-global-task-needs-operator-retry
                          onClick={() => SubmitReceipts.get(receipt.sessionID, receipt.messageID)?.retry?.()}
                          style={{ "font-size": "11px", cursor: "pointer" }}
                        >
                          {t("task.center.receiptRetry")}
                        </button>
                      </Show>
                      <Show
                        when={discardConfirm() === receipt.messageID}
                        fallback={
                          <button
                            type="button"
                            data-global-task-needs-operator-clear
                            onClick={() => setDiscardConfirm(receipt.messageID)}
                            style={{ "font-size": "11px", cursor: "pointer" }}
                          >
                            {t("task.center.receiptDiscard")}
                          </button>
                        }
                      >
                        <button
                          type="button"
                          data-global-task-needs-operator-confirm
                          onClick={() => {
                            setDiscardConfirm(undefined)
                            SubmitReceipts.clear(receipt.sessionID, receipt.messageID)
                          }}
                          style={{ "font-size": "11px", cursor: "pointer" }}
                        >
                          {t("task.center.receiptConfirm")}
                        </button>
                        <button
                          type="button"
                          data-global-task-needs-operator-cancel
                          onClick={() => setDiscardConfirm(undefined)}
                          style={{ "font-size": "11px", cursor: "pointer" }}
                        >
                          {t("task.center.receiptCancel")}
                        </button>
                      </Show>
                    </div>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>
        <Show when={props.onDispose !== undefined && dispositionSteps().length > 0}>
          <div data-global-task-center-disposition-list style={{ "margin-top": "6px" }}>
            <div style={{ "font-weight": 600 }}>{t("task.center.dispositionTitle")}</div>
            <Show when={dispositionError()}>
              <div data-global-task-disposition-error style={{ color: "var(--octo-danger, #d93025)" }}>
                {dispositionError()}
              </div>
            </Show>
            <For each={dispositionSteps()}>
              {({ plan, step }) => {
                const key = `${plan.planId}:${step.stepId}`
                return (
                  <div
                    data-global-task-disposition={key}
                    style={{
                      "margin-top": "4px",
                      padding: "4px",
                      border: "1px solid var(--octo-border-divider, rgba(0,0,0,0.08))",
                      "border-radius": "6px",
                    }}
                  >
                    <div>
                      {plan.title ?? plan.planId} · {step.spec.title}
                    </div>
                    <Show when={step.lastError}>
                      <div style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>{step.lastError}</div>
                    </Show>
                    <textarea
                      data-global-task-disposition-detail
                      aria-label={t("task.disposition.detail.label")}
                      placeholder={t("task.disposition.detail.placeholder")}
                      value={dispositionDetails()[key] ?? ""}
                      onInput={(event) =>
                        setDispositionDetails((previous) => ({ ...previous, [key]: event.currentTarget.value }))
                      }
                      style={{ width: "100%", "min-height": "30px", "font-size": "11px" }}
                    />
                    <div style={{ display: "flex", gap: "6px", "margin-top": "3px" }}>
                      <button
                        type="button"
                        data-global-task-disposition-completed
                        disabled={dispositionBusy() === key}
                        onClick={() => void disposeStep(plan.planId, step.stepId, "completed")}
                        style={{ "font-size": "11px", cursor: "pointer" }}
                      >
                        {t("task.disposition.action.completed")}
                      </button>
                      <button
                        type="button"
                        data-global-task-disposition-terminated
                        disabled={dispositionBusy() === key}
                        onClick={() => void disposeStep(plan.planId, step.stepId, "terminated")}
                        style={{ "font-size": "11px", cursor: "pointer" }}
                      >
                        {t("task.disposition.action.terminated")}
                      </button>
                      <button
                        type="button"
                        data-global-task-disposition-retry
                        disabled={dispositionBusy() === key}
                        onClick={() => void disposeStep(plan.planId, step.stepId, "retry")}
                        style={{ "font-size": "11px", cursor: "pointer" }}
                      >
                        {t("task.disposition.action.retry")}
                      </button>
                    </div>
                  </div>
                )
              }}
            </For>
          </div>
        </Show>
        <Show when={confirmingAction()}>
          {(action) => (
            <div
              data-global-task-confirm={action()}
              style={{ "margin-top": "6px", "font-size": "11px", border: "1px solid var(--octo-border-divider, rgba(0,0,0,0.12))", "border-radius": "6px", padding: "6px" }}
            >
              <div>
                {t(action() === "pause" ? "task.center.confirmPause" : "task.center.confirmCancel", {
                  count: selected().size,
                })}
              </div>
              <div data-global-task-confirm-list>
                {items()
                  .filter((plan) => selected().has(plan.planId))
                  .map((plan) => plan.title ?? plan.planId)
                  .join(" · ")}
              </div>
              <div style={{ display: "flex", gap: "6px", "margin-top": "4px" }}>
                <button
                  type="button"
                  data-global-task-confirm-accept
                  disabled={acting() !== undefined}
                  onClick={() => void confirmAction()}
                  style={{ "font-size": "11px", cursor: "pointer" }}
                >
                  {t("task.center.confirmAction")}
                </button>
                <button
                  type="button"
                  data-global-task-confirm-cancel
                  onClick={() => setConfirmingAction(undefined)}
                  style={{ "font-size": "11px", cursor: "pointer" }}
                >
                  {t("task.center.confirmDismiss")}
                </button>
              </div>
            </div>
          )}
        </Show>
        <Show when={actionResults()}>
          <div data-global-task-results style={{ "margin-top": "6px", "font-size": "11px" }}>
            <div style={{ "font-weight": 600 }}>{t("task.center.results")}</div>
            <For each={actionResults()}>
              {(result) => (
                <div
                  data-global-task-result={result.planId}
                  data-ok={result.ok ? "true" : "false"}
                >
                  {items().find((plan) => plan.planId === result.planId)?.title ?? result.planId} ·{" "}
                  {result.ok ? t("task.center.resultOk") : t("task.center.resultFailed", { reason: result.error ?? "" })}
                </div>
              )}
            </For>
          </div>
        </Show>
        <Show when={props.onPause !== undefined || props.onCancel !== undefined}>
          <div
            data-global-task-actions
            style={{ "margin-top": "6px", display: "flex", gap: "6px", "align-items": "center", "font-size": "11px" }}
          >
            <span>{t("task.center.selected", { count: selected().size })}</span>
            <Show when={props.onPause !== undefined}>
              <button
                type="button"
                data-global-task-pause
                disabled={selected().size === 0 || acting() !== undefined || confirmingAction() !== undefined}
                onClick={() => runAction("pause")}
                style={{ "font-size": "11px", cursor: "pointer" }}
              >
                {acting() === "pause" ? t("task.center.working") : t("task.center.pause")}
              </button>
            </Show>
            <Show when={props.onCancel !== undefined}>
              <button
                type="button"
                data-global-task-cancel
                disabled={selected().size === 0 || acting() !== undefined || confirmingAction() !== undefined}
                onClick={() => runAction("cancel")}
                style={{ "font-size": "11px", cursor: "pointer" }}
              >
                {acting() === "cancel" ? t("task.center.working") : t("task.center.cancel")}
              </button>
            </Show>
          </div>
        </Show>
        <Show when={actionError()}>
          <div data-global-task-action-error style={{ "font-size": "11px", color: "var(--octo-danger, #d93025)" }}>
            {t("task.center.actionError", { reason: actionError() ?? "" })}
          </div>
        </Show>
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
                <div style={{ display: "flex", gap: "6px", "align-items": "center" }}>
                  <input
                    type="checkbox"
                    aria-label={plan.title ?? plan.planId}
                    data-global-task-select={plan.planId}
                    checked={selected().has(plan.planId)}
                    onChange={(event) => toggle(plan.planId, event.currentTarget.checked)}
                  />
                  <div style={{ "font-weight": 600, "overflow-wrap": "anywhere" }}>{plan.title ?? plan.planId}</div>
                </div>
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
  const [goalTick, setGoalTick] = createSignal(0)
  const composition = optionalRuntimeComposition()
  const t = useTaskText(props.t)
  const [plans] = createResource(
    () => (shown() ? { directory: props.directory, tick: tick() } : undefined),
    async (source) => composition?.agentTaskList(200, source.directory).then((page) => page.items),
  )
  const [goals] = createResource(
    () => (goalTick() > 0 ? { tick: goalTick() } : undefined),
    async () => {
      if (composition === undefined) return []
      const page = await composition.goals()
      return summarizeGoals(page.items)
    },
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
        onPause={
          composition === undefined
            ? undefined
            : async (planIds) => {
                const results = await Promise.allSettled(
                  planIds.map((planId) => composition.pauseTask(planId, props.directory)),
                )
                return results.map((result, index) => ({
                  planId: planIds[index]!,
                  ok: result.status === "fulfilled",
                  ...(result.status === "rejected"
                    ? { error: result.reason instanceof Error ? result.reason.message : String(result.reason) }
                    : {}),
                }))
              }
        }
        onDispose={
          composition === undefined
            ? undefined
            : async (planId, stepId, input) => {
                await composition.disposeTaskStep(planId, stepId, input, props.directory)
              }
        }
        onCancel={
          composition === undefined
            ? undefined
            : async (planIds) => {
                const results = await Promise.allSettled(
                  planIds.map((planId) => composition.cancelTask(planId, props.directory)),
                )
                return results.map((result, index) => ({
                  planId: planIds[index]!,
                  ok: result.status === "fulfilled",
                  ...(result.status === "rejected"
                    ? { error: result.reason instanceof Error ? result.reason.message : String(result.reason) }
                    : {}),
                }))
              }
        }
        onRefresh={() => {
          setTick((value) => value + 1)
        }}
        goals={goals()}
        goalsLoading={goals.loading}
        goalsError={goals.error === undefined ? undefined : String(goals.error)}
        onLoadGoals={() => {
          setGoalTick((value) => value + 1)
        }}
      />
    </Popover>
  )
}
