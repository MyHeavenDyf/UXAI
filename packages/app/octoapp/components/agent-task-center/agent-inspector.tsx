import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import type { JSX } from "solid-js"
import type { AgentTaskPlan } from "@/context/agent-task"
import { reasoningTokensFromTrace, type RuntimeAgentInstance, type RuntimeTrace } from "@/utils/runtime-composition"
import {
  RUNTIME_CAPABILITY_KEYS,
  capabilitiesReadState,
  capabilityState,
  type RuntimeCapabilitiesPayload,
} from "@/utils/runtime-capability-state"
import { optionalRuntimeComposition } from "./agent-topology"
import { useTaskText } from "./text"
import { readBeacons } from "@/pages/insight/lib/error-beacon"

export type AgentInspectorProps = {
  instance: RuntimeAgentInstance
  trace?: RuntimeTrace
  /** M15 T12: the model the session asked for; the instance shows the actual model. */
  requestedModel?: { providerID?: string; id?: string; variant?: string }
  /** M15 T12: provider-reported reasoning tokens, if the trace has them. */
  reasoningTokens?: number
  plans?: AgentTaskPlan[]
  /** M12.1-0-4: the plan/step the operator came from wins over the first match. */
  planId?: string
  stepId?: string
  loading?: boolean
  error?: string
  t?: (key: string, params?: Record<string, string | number>) => string
  onClose?: () => void
}

const clip = (value: string, max = 2000) => (value.length > max ? `${value.slice(0, max)}…` : value)
const jsonText = (value: unknown) => {
  if (typeof value === "string") return clip(value, 500)
  try {
    return clip(JSON.stringify(value) ?? String(value), 500)
  } catch {
    return clip(String(value), 500)
  }
}

/**
 * C22: a diagnostic surface must never carry credentials. Only the shapes that
 * look like secrets are masked; the rest of the reason stays readable.
 */
const redact = (value: string) =>
  clip(
    value
      .replace(/sk-[A-Za-z0-9_-]{8,}/g, "sk-***")
      .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1***")
      .replace(/((?:api[_-]?key|token|secret|password)\s*[:=]\s*)\S+/gi, "$1***"),
    200,
  )

/** The same masking as `redact`, with room for a whole stack. */
const redactStack = (value: string) =>
  clip(
    value
      .replace(/sk-[A-Za-z0-9_-]{8,}/g, "sk-***")
      .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1***")
      .replace(/((?:api[_-]?key|token|secret|password)\s*[:=]\s*)\S+/gi, "$1***"),
    2000,
  )

/**
 * M11-C-2 Inspector read surface.
 *
 * Identity and status come from the Agent Instance route; the conversation,
 * turns/steps and tool calls come from the backend trace query. Unknown values
 * stay unknown and an empty page is never rendered as a completed turn.
 */
export function AgentInspector(props: AgentInspectorProps): JSX.Element {
  const t = useTaskText(props.t)
  const label = () => props.instance.title ?? props.instance.agent ?? props.instance.preset ?? props.instance.id
  const status = () => props.instance.status || t("task.inspector.unknown")
  const model = () => [props.instance.provider, props.instance.model].filter(Boolean).join(" / ")
  const requested = () => {
    const requestedModel = props.requestedModel
    if (!requestedModel) return undefined
    const base = [requestedModel.providerID, requestedModel.id].filter(Boolean).join(" / ")
    if (!base) return undefined
    return requestedModel.variant ? `${base} · ${requestedModel.variant}` : base
  }
  const reasoning = () => props.reasoningTokens ?? reasoningTokensFromTrace(props.trace)
  const waitingReason = () => {
    switch (props.instance.status) {
      case "waiting_tool":
        return t("task.inspector.waitingTool")
      case "waiting_agent":
        return t("task.inspector.waitingAgent")
      case "waiting_approval":
        return t("task.inspector.waitingApproval")
      default:
        return undefined
    }
  }
  const matchPlan = () => {
    const plans = props.plans ?? []
    if (props.planId !== undefined) {
      const named = plans.find((plan) => plan.planId === props.planId)
      if (named === undefined) return undefined
      const step =
        (props.stepId === undefined
          ? undefined
          : named.steps.find((item) => item.stepId === props.stepId)) ??
        named.steps.find(
          (item) =>
            (props.instance.productSessionID !== undefined && item.workerSessionID === props.instance.productSessionID) ||
            (props.instance.runtimeInstanceID !== undefined && item.runtimeInstanceID === props.instance.runtimeInstanceID),
        )
      return { plan: named, step }
    }
    const product = props.instance.productSessionID
    const runtime = props.instance.runtimeInstanceID
    for (const plan of plans) {
      const step = plan.steps.find(
        (item) =>
          (product !== undefined && item.workerSessionID === product) ||
          (runtime !== undefined && item.runtimeInstanceID === runtime),
      )
      if (step) return { plan, step }
    }
    const owned = plans.find((plan) => product !== undefined && plan.sessionID === product)
    return owned === undefined ? undefined : { plan: owned, step: undefined }
  }
  const modelRequests = () => {
    const requests = (props.trace?.events ?? []).flatMap((event) => {
      if (event.type !== "request/header") return []
      const config = (
        event.data as
          | {
              header?: {
                config?: { provider?: unknown; model?: unknown; reasoningEffort?: unknown; variant?: unknown }
              }
            }
          | undefined
      )?.header?.config
      const effort =
        typeof config?.reasoningEffort === "string"
          ? config.reasoningEffort
          : typeof config?.variant === "string"
            ? config.variant
            : undefined
      return [
        {
          seq: event.seq,
          provider: typeof config?.provider === "string" ? config.provider : undefined,
          model: typeof config?.model === "string" ? config.model : undefined,
          effort,
        },
      ]
    })
    return requests.map((request, index) => {
      const previous = requests[index - 1]
      return {
        ...request,
        switched:
          previous !== undefined &&
          (previous.provider !== request.provider ||
            previous.model !== request.model ||
            previous.effort !== request.effort),
      }
    })
  }
  const [copied, setCopied] = createSignal(false)
  /**
   * C22: the detailed stack is on demand only. It reads the product's own
   * error beacons (uncaught errors and boundary crashes) and never shows a
   * response body, which could carry message text.
   */
  const [showStack, setShowStack] = createSignal(false)
  const stackBeacons = createMemo(() => {
    if (!showStack()) return []
    try {
      return readBeacons().slice(-5).reverse()
    } catch {
      return []
    }
  })
  let copyTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    if (copyTimer !== undefined) clearTimeout(copyTimer)
  })

  // C22: the runtime version belongs in a diagnostic. Without a provider (or
  // before a runtime starts) it stays unknown instead of being invented. An
  // injected/partial composition that does not serve the route is skipped, and
  // a late answer can never land on another instance (C01).
  const composition = optionalRuntimeComposition()
  const [runtimeVersion, setRuntimeVersion] = createSignal<string>()
  const [capabilities, setCapabilities] = createSignal<RuntimeCapabilitiesPayload>()
  const [capabilitiesError, setCapabilitiesError] = createSignal<unknown>()
  let readEpoch = 0
  createEffect(() => {
    const epoch = ++readEpoch
    const instanceID = props.instance.id
    setRuntimeVersion(undefined)
    setCapabilities(undefined)
    setCapabilitiesError(undefined)
    if (typeof composition?.runtimeStatus === "function") {
      void composition
        .runtimeStatus()
        .then((status) => {
          if (epoch === readEpoch && instanceID === props.instance.id) setRuntimeVersion(status.dshVersion)
        })
        .catch(() => {})
    }
    // C01: mounted services and the product-open dimension, fail-closed.
    if (typeof composition?.capabilities !== "function") return
    void composition
      .capabilities()
      .then((payload) => {
        if (epoch !== readEpoch || instanceID !== props.instance.id) return
        setCapabilities(payload)
        setCapabilitiesError(undefined)
      })
      .catch((error: unknown) => {
        if (epoch === readEpoch && instanceID === props.instance.id) setCapabilitiesError(error)
      })
  })

  const capabilitySummary = () => {
    const read = capabilitiesReadState({ payload: capabilities(), error: capabilitiesError() })
    if (read !== "available") return read
    return RUNTIME_CAPABILITY_KEYS.map((key) => `${key}=${capabilityState(capabilities(), key)}`).join(" · ")
  }

  /**
   * C22: the last step that really succeeded, by its own attempt timestamp.
   * Steps carry no completion time, so an attempt without `at` is not ranked.
   */
  const lastSucceededStep = createMemo(() => {
    const plan = matchPlan()?.plan
    if (!plan) return undefined
    let best: { title: string; at: number } | undefined
    for (const step of plan.steps) {
      for (const attempt of step.attemptHistory ?? []) {
        if (attempt.outcome !== "succeeded" || typeof attempt.at !== "number") continue
        if (best === undefined || attempt.at > best.at) {
          best = { title: step.spec.title ?? step.stepId, at: attempt.at }
        }
      }
    }
    return best
  })

  /** C22: ids and state only — no message text and no credentials. */
  const diagnosticId = () =>
    [
      "octo-diag/v1",
      `instance=${props.instance.id}`,
      `session=${props.instance.productSessionID ?? "-"}`,
      `status=${props.instance.status || "unknown"}`,
      `model=${model() || "unknown"}`,
      `step=${props.instance.currentStep ? `${props.instance.currentStep.turn}.${props.instance.currentStep.step}` : "-"}`,
      `task=${props.instance.currentTask?.id ?? "-"}`,
      `plan=${matchPlan()?.plan.planId ?? "-"}`,
      `runtime=${runtimeVersion() ?? "-"}`,
    ].join(" | ")

  const copyDiagnostic = async () => {
    try {
      await navigator.clipboard?.writeText(diagnosticId())
    } catch {
      // The clipboard can be unavailable; the id stays readable on screen.
    }
    setCopied(true)
    if (copyTimer !== undefined) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div
      data-agent-inspector
      style={{
        "margin-top": "8px",
        "border-top": "1px solid var(--octo-border-divider, rgba(0,0,0,0.10))",
        "padding-top": "8px",
      }}
    >
      <div style={{ display: "flex", "align-items": "center", "justify-content": "space-between", gap: "8px" }}>
        <div style={{ "font-size": "12px", "font-weight": 600, color: "var(--octo-text-primary, #191919)" }}>
          {t("task.inspector.title")}
        </div>
        <Show when={props.onClose}>
          <button
            type="button"
            data-agent-inspector-close
            onClick={() => props.onClose?.()}
            style={{ "font-size": "11px", color: "var(--octo-text-tertiary, #9a9a9a)", cursor: "pointer" }}
          >
            {t("task.inspector.close")}
          </button>
        </Show>
      </div>
      <div data-agent-inspector-instance={props.instance.id} style={{ "margin-top": "4px", "font-size": "12px" }}>
        <div>{label()}</div>
        <div style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>
          {t("task.inspector.identity")} {props.instance.id}
        </div>
        <div style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>
          {t("task.inspector.status")} {status()}
        </div>
        <Show when={requested()}>
          <div data-agent-inspector-requested-model style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>
            {t("task.inspector.requestedModel")} {requested()}
          </div>
        </Show>
        <div data-agent-inspector-model style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>
          {t("task.inspector.actualModel")} {model() || t("task.inspector.unknown")}
        </div>
        <Show when={reasoning() !== undefined}>
          <div data-agent-inspector-reasoning style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>
            {t("task.inspector.reasoningTokens")} {reasoning()}
          </div>
        </Show>
        <div data-agent-inspector-goal style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>
          {t("task.inspector.goal")} {props.instance.goal?.objective ?? t("task.inspector.unknown")}
          {props.instance.goal?.phase !== undefined ? ` · ${props.instance.goal.phase}` : ""}
        </div>
        <div data-agent-inspector-task style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>
          {t("task.inspector.currentTask")} {props.instance.currentTask?.subject ?? t("task.inspector.unknown")}
          {props.instance.currentTask?.status !== undefined ? ` · ${props.instance.currentTask.status}` : ""}
        </div>
        <div data-agent-inspector-current-step style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>
          {t("task.inspector.currentStep")}{" "}
          {props.instance.currentStep
            ? `${t("task.inspector.turn", { turn: props.instance.currentStep.turn })} · ${t("task.inspector.step", {
                step: props.instance.currentStep.step,
              })}`
            : t("task.inspector.unknown")}
        </div>
        <Show when={waitingReason()}>
          <div data-agent-inspector-waiting style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>
            {t("task.inspector.waitingReason")} {waitingReason()}
          </div>
        </Show>
        <Show when={props.instance.teamFailure}>
          <div data-agent-inspector-failure style={{ color: "var(--octo-danger, #d93025)" }}>
            {t("task.inspector.failureReason")} {redact(props.instance.teamFailure ?? "")}
          </div>
        </Show>
        <div style={{ display: "flex", "align-items": "center", gap: "6px", "margin-top": "2px" }}>
          <span
            data-agent-inspector-diagnostic
            style={{ color: "var(--octo-text-tertiary, #9a9a9a)", "font-size": "11px" }}
          >
            {t("task.inspector.diagnosticId")} {diagnosticId()}
          </span>
          <button
            type="button"
            data-agent-inspector-copy-diagnostic
            onClick={() => void copyDiagnostic()}
            style={{ "font-size": "11px", color: "var(--octo-text-tertiary, #9a9a9a)", cursor: "pointer" }}
          >
            {copied() ? t("task.inspector.copied") : t("task.inspector.copyDiagnostic")}
          </button>
        </div>
        <div
          data-agent-inspector-capabilities
          style={{ color: "var(--octo-text-tertiary, #9a9a9a)", "font-size": "11px", "margin-top": "2px" }}
        >
          {t("task.inspector.capabilities")} {capabilitySummary()}
        </div>
        <div style={{ "margin-top": "2px" }}>
          <button
            type="button"
            data-agent-inspector-stack-toggle
            onClick={() => setShowStack((value) => !value)}
            style={{ "font-size": "11px", color: "var(--octo-text-tertiary, #9a9a9a)", cursor: "pointer" }}
          >
            {showStack() ? t("task.inspector.stackHide") : t("task.inspector.stackToggle")}
          </button>
          <Show when={showStack()}>
            <div data-agent-inspector-stack style={{ "margin-top": "4px" }}>
              <Show
                when={stackBeacons().length > 0}
                fallback={
                  <div style={{ color: "var(--octo-text-tertiary, #9a9a9a)", "font-size": "11px" }}>
                    {t("task.inspector.stackEmpty")}
                  </div>
                }
              >
                <For each={stackBeacons()}>
                  {(beacon) => (
                    <div data-agent-inspector-stack-item style={{ "margin-top": "4px" }}>
                      <div style={{ color: "var(--octo-text-tertiary, #9a9a9a)", "font-size": "11px" }}>
                        {t("task.inspector.stackType")} {beacon.type}
                      </div>
                      <Show when={beacon.message}>
                        <div style={{ "font-size": "11px" }}>{redact(beacon.message ?? "")}</div>
                      </Show>
                      <Show when={beacon.stack}>
                        <pre
                          style={{
                            "font-size": "10px",
                            "white-space": "pre-wrap",
                            "word-break": "break-all",
                            "margin": "2px 0 0",
                          }}
                        >
                          {redactStack(beacon.stack ?? "")}
                        </pre>
                      </Show>
                    </div>
                  )}
                </For>
              </Show>
            </div>
          </Show>
        </div>
        <Show when={lastSucceededStep()}>
          {(step) => (
            <div
              data-agent-inspector-last-succeeded
              style={{ color: "var(--octo-text-tertiary, #9a9a9a)", "font-size": "11px", "margin-top": "2px" }}
            >
              {t("task.inspector.lastSucceededStep")} {step().title} · {new Date(step().at).toISOString()}
            </div>
          )}
        </Show>
      </div>
      <section data-agent-inspector-plan style={{ "margin-top": "8px" }}>
        <div style={{ "font-size": "11px", "font-weight": 600 }}>{t("task.inspector.plan")}</div>
        <Show
          when={matchPlan()}
          fallback={
            <div data-agent-inspector-plan-empty style={{ "font-size": "11px" }}>
              {t("task.inspector.noPlanStep")}
            </div>
          }
        >
          {(entry) => (
            <>
              <div data-agent-inspector-plan-title style={{ "font-size": "11px" }}>
                {entry().plan.title ?? entry().plan.planId}
              </div>
              <div style={{ "font-size": "11px" }}>
                {t("task.inspector.planAcceptance")} {entry().plan.acceptance}
              </div>
              <Show when={entry().plan.phase}>
                <div data-agent-inspector-phase>
                  {t("task.inspector.phase")} {entry().plan.phase}
                </div>
              </Show>
              <Show when={(entry().plan.recoveryEpoch ?? 0) > 0}>
                <div data-agent-inspector-recovery-epoch>
                  {t("task.inspector.recoveryEpoch")} {entry().plan.recoveryEpoch}
                </div>
              </Show>
              <Show when={entry().plan.autoContinue}>
                <div data-agent-inspector-auto-continue>
                  {t("task.inspector.autoContinue")} {entry().plan.autoContinue}
                </div>
              </Show>
              <Show when={entry().plan.waiting}>
                {(waiting) => (
                  <div data-agent-inspector-plan-waiting>
                    {t("task.inspector.planWaiting")} {waiting().reason}
                    <Show when={waiting().count !== undefined}> · {waiting().count}</Show>
                  </div>
                )}
              </Show>
              <Show when={entry().plan.blocked}>
                {(blocked) => (
                  <div data-agent-inspector-plan-blocked>
                    {t("task.inspector.planBlocked")} {blocked().reason}
                  </div>
                )}
              </Show>
              <Show when={entry().step}>
                {(step) => (
                  <div data-agent-inspector-plan-step={step().stepId} style={{ "margin-top": "4px", "font-size": "11px" }}>
                    <div>
                      {t("task.inspector.planStep")} {step().spec.title} · {step().status}
                    </div>
                    <div data-agent-inspector-attempts>
                      {t("task.inspector.attempts")} {step().attempts}/{step().maxAttempts}
                    </div>
                    <Show when={(step().attemptHistory?.length ?? 0) > 0}>
                      <div data-agent-inspector-attempt-history>
                        <div>{t("task.inspector.attemptHistory")}</div>
                        <For each={step().attemptHistory}>
                          {(attempt, index) => (
                            <div data-agent-inspector-attempt-history-item>
                              #{attempt.fence ?? index() + 1} ·{" "}
                              {attempt.outcome === "succeeded"
                                ? t("task.status.succeeded")
                                : t("task.status.failed")}
                              {attempt.error === undefined ? "" : ` · ${attempt.error}`}
                              <Show when={(attempt.evidence?.length ?? 0) > 0}>
                                <div data-agent-inspector-attempt-evidence>
                                  {t("task.inspector.attemptEvidence")}{" "}
                                  {attempt.evidence?.map((evidence) => evidence.evidenceId).join(", ")}
                                </div>
                              </Show>
                              <Show when={(attempt.checkpoints?.length ?? 0) > 0}>
                                <div data-agent-inspector-attempt-checkpoints>
                                  {t("task.inspector.checkpoints")} {attempt.checkpoints?.length}
                                </div>
                              </Show>
                            </div>
                          )}
                        </For>
                      </div>
                    </Show>
                    <Show when={step().state}>
                      <div data-agent-inspector-step-state>
                        {t("task.inspector.stepState")} {step().state}
                      </div>
                    </Show>
                    <Show when={step().resumeBlocked}>
                      <div data-agent-inspector-resume-blocked>{t("task.inspector.resumeBlocked")}</div>
                    </Show>
                    <Show when={step().effectOutcome}>
                      <div data-agent-inspector-effect-outcome>
                        {t("task.inspector.effectOutcome")} {step().effectOutcome}
                      </div>
                    </Show>
                    <Show when={step().lastError}>
                      <div data-agent-inspector-last-error>
                        {t("task.inspector.lastError")} {step().lastError}
                      </div>
                    </Show>
                    <Show when={step().verification}>
                      {(verification) => (
                        <div data-agent-inspector-verification>
                          <div>
                            {t("task.inspector.verification")}{" "}
                            {verification().passed ? t("task.inspector.passed") : t("task.inspector.failed")}
                          </div>
                          <Show when={verification().detail}>
                            <div style={{ "white-space": "pre-wrap" }}>{clip(verification().detail ?? "")}</div>
                          </Show>
                          <Show when={verification().command}>
                            <div style={{ "white-space": "pre-wrap" }}>{clip(verification().command ?? "")}</div>
                          </Show>
                          <Show when={verification().evidence}>
                            <div data-agent-inspector-evidence>
                              {t("task.inspector.evidence")} {verification().evidence}
                            </div>
                          </Show>
                          <Show when={verification().evidenceId}>
                            <div data-agent-inspector-evidence-id>
                              {t("task.inspector.evidence")} {verification().evidenceId}
                            </div>
                          </Show>
                        </div>
                      )}
                    </Show>
                    <div data-agent-inspector-checkpoints>
                      {t("task.inspector.checkpoints")} {step().checkpoints.length}
                    </div>
                    <For each={step().checkpoints}>
                      {(checkpoint, index) => (
                        <div data-agent-inspector-checkpoint={index()} style={{ "white-space": "pre-wrap" }}>
                          {jsonText(checkpoint)}
                        </div>
                      )}
                    </For>
                  </div>
                )}
              </Show>
            </>
          )}
        </Show>
      </section>
      <Show when={modelRequests().length > 0}>
        <section data-agent-inspector-model-requests style={{ "margin-top": "8px" }}>
          <div style={{ "font-size": "11px", "font-weight": 600 }}>{t("task.inspector.modelRequests")}</div>
          <For each={modelRequests()}>
            {(request) => (
              <div
                data-agent-inspector-model-request={request.seq}
                data-agent-inspector-model-switch={request.switched ? "true" : undefined}
                style={{ "font-size": "11px", color: "var(--octo-text-tertiary, #9a9a9a)" }}
              >
                #{request.seq} {request.provider ?? t("task.inspector.unknown")} /{" "}
                {request.model ?? t("task.inspector.unknown")}
                <Show when={request.effort}> · {request.effort}</Show>
                <Show when={request.switched}> {t("task.inspector.modelSwitch")}</Show>
              </div>
            )}
          </For>
        </section>
      </Show>
      <Show when={props.loading}>
        <div data-agent-inspector-loading style={{ "margin-top": "6px", "font-size": "11px" }}>
          {t("task.inspector.loading")}
        </div>
      </Show>
      <Show when={!props.loading && props.error}>
        <div
          data-agent-inspector-error role="alert"
          style={{ "margin-top": "6px", "font-size": "11px", color: "var(--octo-danger, #d93025)" }}
        >
          {t("task.inspector.error", { reason: props.error ?? "" })}
        </div>
      </Show>
      <Show when={!props.loading && !props.error && !props.trace}>
        <div data-agent-inspector-empty style={{ "margin-top": "6px", "font-size": "11px" }}>
          {t("task.inspector.empty")}
        </div>
      </Show>
      <Show when={!props.loading && !props.error ? props.trace : undefined}>
        {(trace) => (
          <>
            <section data-agent-inspector-turns style={{ "margin-top": "8px" }}>
              <div style={{ "font-size": "11px", "font-weight": 600 }}>{t("task.inspector.turns")}</div>
              <Show
                when={(trace().trace.turns?.length ?? 0) > 0}
                fallback={<div style={{ "font-size": "11px" }}>{t("task.inspector.empty")}</div>}
              >
                <For each={trace().trace.turns}>
                  {(turn) => (
                    <div data-agent-inspector-turn={turn.turn} style={{ "margin-top": "4px" }}>
                      <div style={{ "font-size": "11px", "font-weight": 600 }}>
                        {t("task.inspector.turn", { turn: turn.turn })}
                      </div>
                      <For each={turn.steps}>
                        {(step) => (
                          <div
                            data-agent-inspector-step={`${turn.turn}:${step.step}`}
                            style={{ "margin-left": "8px", "font-size": "11px" }}
                          >
                            {t("task.inspector.step", { step: step.step })} ·{" "}
                            {t("task.inspector.assistants", { count: step.assistantSeqs.length })} ·{" "}
                            {t("task.inspector.tools", { count: step.toolCallIds.length })}
                            <For each={step.attempts}>
                              {(attempt) => (
                                <div
                                  data-agent-inspector-attempt={`${turn.turn}:${step.step}:${attempt.seq}`}
                                  style={{ "margin-left": "8px", "font-size": "10px", color: "var(--octo-text-tertiary, #9a9a9a)" }}
                                >
                                  {t("task.inspector.attempt", { seq: attempt.seq })}
                                  <Show when={attempt.usage !== undefined}>
                                    {" "}· {t("task.inspector.usage")} {jsonText(attempt.usage)}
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
              </Show>
            </section>
            <section data-agent-inspector-tool-calls style={{ "margin-top": "8px" }}>
              <div style={{ "font-size": "11px", "font-weight": 600 }}>{t("task.inspector.toolCalls")}</div>
              <Show
                when={(trace().trace.toolCalls?.length ?? 0) > 0}
                fallback={<div style={{ "font-size": "11px" }}>{t("task.inspector.empty")}</div>}
              >
                <For each={trace().trace.toolCalls}>
                  {(call) => (
                    <div data-agent-inspector-tool-call={call.callId} style={{ "margin-top": "4px", "font-size": "11px" }}>
                      <div>{t("task.inspector.toolCall", { name: call.name || t("task.inspector.unknown") })}</div>
                      <Show when={call.arguments}>
                        <div style={{ "white-space": "pre-wrap" }}>{clip(call.arguments)}</div>
                      </Show>
                      <Show when={call.output !== undefined}>
                        <div style={{ "white-space": "pre-wrap" }}>{clip(call.output ?? "")}</div>
                      </Show>
                      <Show when={call.isError}>
                        <div data-agent-inspector-tool-error style={{ color: "var(--octo-danger, #d93025)" }}>
                          {t("task.inspector.toolError")}
                        </div>
                      </Show>
                    </div>
                  )}
                </For>
              </Show>
            </section>
            <section data-agent-inspector-messages style={{ "margin-top": "8px" }}>
              <div style={{ "font-size": "11px", "font-weight": 600 }}>{t("task.inspector.messages")}</div>
              <Show
                when={(trace().messages?.length ?? 0) > 0}
                fallback={<div style={{ "font-size": "11px" }}>{t("task.inspector.empty")}</div>}
              >
                <For each={trace().messages}>
                  {(message) => (
                    <div
                      data-agent-inspector-message={message.id}
                      style={{ "margin-top": "4px", "font-size": "11px" }}
                    >
                      <div style={{ color: "var(--octo-text-tertiary, #9a9a9a)" }}>
                        {message.role} · #{message.seq}
                      </div>
                      <div style={{ "white-space": "pre-wrap" }}>{clip(message.text)}</div>
                      <Show when={message.tool}>
                        {(tool) => (
                          <div style={{ "white-space": "pre-wrap" }}>
                            {tool().name} · {clip(tool().arguments)}
                            {tool().output !== undefined ? `\n${clip(tool().output ?? "")}` : ""}
                          </div>
                        )}
                      </Show>
                    </div>
                  )}
                </For>
              </Show>
            </section>
          </>
        )}
      </Show>
    </div>
  )
}
