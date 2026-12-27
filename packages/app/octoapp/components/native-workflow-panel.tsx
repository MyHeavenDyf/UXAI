import { Icon } from "@opencode-ai/ui/icon"
import { createEffect, createSignal, For, on, onCleanup, Show, type Component } from "solid-js"
import { useLanguage } from "@/context/language"
import { useRuntimeComposition, type RuntimeTrace } from "@/utils/runtime-composition"
import {
  applyWorkflowEvent,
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
  onOpenSession?: (id: string) => void
}> = (props) => {
  const language = useLanguage()
  const composition = useRuntimeComposition()
  const [runs, setRuns] = createSignal<WorkflowRunView[]>([])
  const [expanded, setExpanded] = createSignal(false)
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>()

  let generation = 0
  let eventsController: AbortController | undefined
  let reloadTimer: ReturnType<typeof setTimeout> | undefined

  const loadHistory = async () => {
    const id = props.sessionID
    if (!id) return
    const current = ++generation
    setLoading(true)
    setError(undefined)
    try {
      const events: RuntimeTrace["events"] = []
      const toolCalls: RuntimeTrace["trace"]["toolCalls"] = []
      let fromSeq = 0
      for (let page = 0; page < 10; page++) {
        const result = await composition.trace(id, fromSeq, 1000)
        events.push(...result.events)
        toolCalls.push(...result.trace.toolCalls)
        if (!result.hasMore || result.nextFromSeq <= fromSeq) break
        fromSeq = result.nextFromSeq
      }
      if (current !== generation) return
      setRuns(
        workflowRunsFromTrace({
          sessionID: id,
          dshSessionID: "",
          fromSeq: 0,
          limit: events.length,
          events,
          messages: [],
          trace: { turns: [], toolCalls },
          nextFromSeq: fromSeq,
          hasMore: false,
        }),
      )
    } catch (failure) {
      if (current !== generation) return
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      if (current === generation) setLoading(false)
    }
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
        eventsController?.abort()
        if (reloadTimer !== undefined) {
          clearTimeout(reloadTimer)
          reloadTimer = undefined
        }
        if (!id) return
        const current = new AbortController()
        eventsController = current
        void loadHistory()
        void composition
          .events(
            id,
            (event, data) => {
              if (!event?.startsWith("tool-workflow/")) return
              setRuns((previous) => applyWorkflowEvent(previous, event, data))
              if (event === "tool-workflow/run-start" || event === "tool-workflow/run-end") scheduleHistoryReload()
            },
            current.signal,
          )
          .catch(() => {})
      },
    ),
  )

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
    <Show when={runs().length > 0 || loading() || error()}>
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
            <span style={{ margin: "0 0 0 auto", color: "var(--octo-text-secondary, #777)", "flex-shrink": 0 }}>
              {expanded() ? language.t("native.workflow.collapse") : language.t("native.workflow.expand")}
            </span>
          </button>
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
                      <span style={{ "font-weight": 500, color: "var(--octo-text-primary, #191919)" }}>
                        {run.name}
                      </span>
                      <span data-workflow-status style={subtle}>
                        {runStatus(run)}
                      </span>
                      <span style={subtle}>
                        {run.jobId ? language.t("native.workflow.background") : language.t("native.workflow.foreground")}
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
                                    onClick={() => props.onOpenSession?.(agent.childId)}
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
