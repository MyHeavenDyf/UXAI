import { Icon } from "@opencode-ai/ui/icon"
import { createEffect, createSignal, For, on, onCleanup, Show, type Component } from "solid-js"
import { useLanguage } from "@/context/language"
import { useRuntimeComposition } from "@/utils/runtime-composition"
import {
  applyWorkflowEvent,
  mergeWorkflowRuns,
  workflowPhases,
  workflowRunsFromTrace,
  type WorkflowAgentOutcome,
  type WorkflowRunView,
  type WorkflowStopReason,
} from "@/utils/workflow-runs"

const barStyle = {
  padding: "4px 5px 4px 12px",
  "border-radius": "12px",
  border: "1px solid var(--octo-border-default, #E5E7EB)",
  background: "var(--octo-surface-page, #fff)",
  "box-shadow": "0 1px 2px rgba(0,0,0,0.04)",
  "font-size": "13px",
  "line-height": "20px",
  "box-sizing": "border-box",
  "min-width": 0,
} as const

const subtle = { color: "var(--octo-text-secondary, #777)", "font-size": "11px", "line-height": "16px" } as const

/**
 * Read-only workflow history for one native DSH session.
 *
 * Runs come from the durable `tool-workflow/*` session events (live or from the
 * trace), never from a local timer or a placeholder. A background job id is
 * taken from the matching `workflow` tool result; the panel itself has no
 * stop/start controls, so history cannot be rewritten from the UI.
 */
export const NativeWorkflowPanel: Component<{
  sessionID: string
  /** True when the currently visible conversation already shows a workflow tool call. */
  hasWorkflow?: boolean
  /** False when the session does not mount the DSH workflow tool (C02). */
  toolAvailable?: boolean
  onOpenSession?: (id: string) => void
}> = (props) => {
  const language = useLanguage()
  const composition = useRuntimeComposition()
  const [runs, setRuns] = createSignal<WorkflowRunView[]>([])
  const [expanded, setExpanded] = createSignal(false)
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>()
  const [incomplete, setIncomplete] = createSignal(false)
  const [olderSeq, setOlderSeq] = createSignal<number | undefined>()
  const [openError, setOpenError] = createSignal<string | undefined>()

  let generation = 0
  let eventsController: AbortController | undefined
  let reloadTimer: ReturnType<typeof setTimeout> | undefined

  const loadHistory = async (beforeSeq?: number) => {
    const id = props.sessionID
    if (!id) return
    const current = ++generation
    setLoading(true)
    setError(undefined)
    try {
      const result = await composition.workflowTrace(id, 5_000, beforeSeq)
      if (current !== generation) return
      const nextOldest =
        beforeSeq === undefined
          ? Math.min(olderSeq() ?? result.fromSeq, result.fromSeq)
          : result.fromSeq
      setOlderSeq(nextOldest)
      setIncomplete(nextOldest > 0)
      setRuns((previous) => mergeWorkflowRuns(previous, workflowRunsFromTrace(result)))
    } catch (failure) {
      if (current !== generation) return
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      if (current === generation) setLoading(false)
    }
  }

  const loadOlder = () => {
    const before = olderSeq()
    if (before === undefined || before <= 0 || loading()) return
    void loadHistory(before)
  }

  const scheduleHistoryReload = () => {
    if (reloadTimer !== undefined) clearTimeout(reloadTimer)
    reloadTimer = setTimeout(() => {
      reloadTimer = undefined
      void loadHistory()
    }, 500)
  }

  createEffect(
    on(
      () => props.sessionID,
      (id) => {
        generation += 1
        eventsController?.abort()
        if (reloadTimer !== undefined) {
          clearTimeout(reloadTimer)
          reloadTimer = undefined
        }
        setRuns([])
        setIncomplete(false)
        setOlderSeq(undefined)
        setOpenError(undefined)
        if (!id) return
        const current = new AbortController()
        eventsController = current
        void composition
          .events(
            id,
            (event, data) => {
              if (!event?.startsWith("tool-workflow/")) return
              setRuns((previous) => applyWorkflowEvent(previous, event, data))
              const value = data as { stopReason?: string; outcome?: string } | undefined
              if (
                (event === "tool-workflow/run-end" && value?.stopReason === "error") ||
                (event === "tool-workflow/agent-end" && value?.outcome === "failed")
              ) {
                setExpanded(true)
              }
              if (event === "tool-workflow/run-start" || event === "tool-workflow/run-end") scheduleHistoryReload()
            },
            current.signal,
          )
          .catch(() => {})
      },
    ),
  )

  createEffect(
    on(
      () => [props.sessionID, props.hasWorkflow] as const,
      ([id, hasWorkflow]) => {
        if (!id || !hasWorkflow) return
        void loadHistory()
      },
    ),
  )

  const openChild = async (childId: string) => {
    setOpenError(undefined)
    try {
      const instances = await composition.agentInstances(props.sessionID)
      const normalized = childId.startsWith("dsh:") ? childId : `dsh:${childId}`
      const target = instances.instances.find((instance) => instance.id === childId || instance.id === normalized)
      if (!target?.productSessionID) {
        setOpenError(language.t("native.workflow.childUnavailable"))
        return
      }
      props.onOpenSession?.(target.productSessionID)
    } catch {
      setOpenError(language.t("native.workflow.childUnavailable"))
    }
  }

  onCleanup(() => {
    generation += 1
    eventsController?.abort()
    if (reloadTimer !== undefined) clearTimeout(reloadTimer)
  })

  const runStatus = (run: WorkflowRunView) => {
    const reason: WorkflowStopReason | undefined = run.stopReason
    if (reason === "completed") return language.t("native.workflow.status.completed")
    if (reason === "cancelled") return language.t("native.workflow.status.cancelled")
    if (reason === "error") return language.t("native.workflow.status.error")
    return language.t("native.workflow.status.open")
  }

  const agentStatus = (outcome: WorkflowAgentOutcome | undefined) => {
    if (outcome === "completed") return language.t("native.workflow.agent.completed")
    if (outcome === "failed") return language.t("native.workflow.agent.failed")
    if (outcome === "cancelled") return language.t("native.workflow.agent.cancelled")
    return language.t("native.workflow.agent.running")
  }

  return (
    <Show when={runs().length > 0 || loading() || error() || incomplete()}>
      <div
        data-native-workflow-panel
        role="region"
        aria-label={language.t("native.workflow.title")}
        style={{ margin: "0 0 8px 0", display: "flex", "flex-direction": "column", gap: "6px" }}
      >
        <div style={barStyle}>
          <button
            type="button"
            data-native-workflow-toggle
            aria-expanded={expanded()}
            onClick={() => setExpanded((value) => !value)}
            style={{
              all: "unset",
              display: "flex",
              "align-items": "center",
              gap: "8px",
              width: "100%",
              cursor: "pointer",
              "min-width": 0,
              "padding-right": "7px",
            }}
          >
            <span style={{ color: "var(--octo-text-secondary, #777)", display: "inline-flex", "flex-shrink": 0 }}>
              <Icon name="fork" size="small" />
            </span>
            <span style={{ color: "var(--octo-text-primary, #191919)", "font-weight": 500, "flex-shrink": 0 }}>
              {language.t("native.workflow.title")}
            </span>
            <span data-native-workflow-count style={subtle}>
              {language.t("native.workflow.count", { count: runs().length })}
            </span>
            <Show when={loading()}>
              <span style={subtle}>{language.t("native.workflow.loading")}</span>
            </Show>
            <Show when={!loading() && error()}>
              <span data-native-workflow-error style={{ ...subtle, color: "#C62828" }}>
                {language.t("native.workflow.error")}
              </span>
            </Show>
            <span style={{ margin: "0 0 0 auto", color: "var(--octo-text-secondary, #777)", "flex-shrink": 0 }}>
              {expanded() ? language.t("native.workflow.collapse") : language.t("native.workflow.expand")}
            </span>
          </button>
          <Show when={props.toolAvailable === false}>
            <div data-workflow-unavailable style={{ ...subtle, padding: "0 12px 6px" }}>
              {language.t("native.workflow.unavailable")}
            </div>
          </Show>
          <Show when={expanded()}>
            <div
              data-native-workflow-runs
              style={{
                display: "flex",
                "flex-direction": "column",
                gap: "8px",
                padding: "8px 12px 10px",
                "border-top": "1px solid var(--octo-border-default, #E5E7EB)",
              }}
            >
              <Show when={error()}>
                <div role="alert" style={{ color: "#C62828", "font-size": "11px" }}>
                  {language.t("native.workflow.error")}
                </div>
              </Show>
              <Show when={incomplete()}>
                <div data-workflow-incomplete style={subtle}>
                  {language.t("native.workflow.incomplete")}
                  <button
                    type="button"
                    data-workflow-load-older
                    disabled={loading()}
                    onClick={loadOlder}
                    style={{
                      all: "unset",
                      cursor: loading() ? "default" : "pointer",
                      "text-decoration": "underline",
                      "margin-left": "8px",
                    }}
                  >
                    {loading() ? language.t("common.loading") : language.t("common.loadMore")}
                  </button>
                </div>
              </Show>
              <Show when={openError()}>
                <div role="alert" data-workflow-open-error style={subtle}>
                  {openError()}
                </div>
              </Show>
              <Show when={runs().length === 0 && !loading()}>
                <div style={subtle}>{language.t("native.workflow.empty")}</div>
              </Show>
              <For each={runs()}>
                {(run) => (
                  <div
                    data-workflow-run={run.runId}
                    style={{
                      display: "flex",
                      "flex-direction": "column",
                      gap: "4px",
                      padding: "6px 8px",
                      "border-radius": "8px",
                      background: "rgba(0,0,0,0.03)",
                    }}
                  >
                    <div style={{ display: "flex", "align-items": "center", gap: "8px", "flex-wrap": "wrap" }}>
                      <span
                        data-workflow-run-name
                        style={{ "font-weight": 500, color: "var(--octo-text-primary, #191919)" }}
                      >
                        {run.name || run.runId}
                      </span>
                      <Show when={!run.name}>
                        <span data-workflow-run-incomplete style={subtle}>
                          {language.t("native.workflow.unknown")}
                        </span>
                      </Show>
                      <span data-workflow-status style={subtle}>
                        {runStatus(run)}
                      </span>
                      <span style={subtle}>
                        {run.jobId
                          ? language.t("native.workflow.background")
                          : run.mode === "foreground"
                            ? language.t("native.workflow.foreground")
                            : language.t("native.workflow.unknown")}
                      </span>
                      <Show when={run.jobId}>
                        <span data-workflow-job style={subtle} title={run.jobId}>
                          {language.t("native.workflow.job")}: {run.jobId}
                        </span>
                      </Show>
                      <span style={{ ...subtle, "margin-left": "auto" }}>
                        {language.t("native.workflow.members", { count: run.agents.length })}
                      </span>
                    </div>
                    <For each={workflowPhases(run)}>
                      {(group) => (
                        <div style={{ display: "flex", "flex-direction": "column", gap: "2px" }}>
                          <Show when={group.phase}>
                            <div style={subtle}>{group.phase}</div>
                          </Show>
                          <For each={group.agents}>
                            {(agent) => (
                              <div
                                data-workflow-agent={agent.seq}
                                style={{
                                  display: "flex",
                                  "align-items": "center",
                                  gap: "8px",
                                  "min-width": 0,
                                }}
                              >
                                <span style={subtle}>{agent.seq}</span>
                                <span
                                  title={agent.label}
                                  style={{
                                    "min-width": 0,
                                    flex: "1 1 auto",
                                    overflow: "hidden",
                                    "text-overflow": "ellipsis",
                                    "white-space": "nowrap",
                                    color: "var(--octo-text-primary, #191919)",
                                  }}
                                >
                                  {agent.label}
                                </span>
                                <span data-workflow-agent-status style={subtle}>
                                  {agentStatus(agent.outcome)}
                                </span>
                                <Show when={props.onOpenSession}>
                                  <button
                                    type="button"
                                    data-workflow-open-session
                                    title={agent.childId}
                                    onClick={() => void openChild(agent.childId)}
                                    style={{
                                      all: "unset",
                                      cursor: "pointer",
                                      color: "var(--octo-text-secondary, #777)",
                                      "font-size": "11px",
                                      "text-decoration": "underline",
                                      "flex-shrink": 0,
                                    }}
                                  >
                                    {language.t("native.workflow.openChild")}
                                  </button>
                                </Show>
                              </div>
                            )}
                          </For>
                        </div>
                      )}
                    </For>
                  </div>
                )}
              </For>
              <div style={subtle}>{language.t("native.workflow.readonly")}</div>
            </div>
          </Show>
        </div>
      </div>
    </Show>
  )
}
