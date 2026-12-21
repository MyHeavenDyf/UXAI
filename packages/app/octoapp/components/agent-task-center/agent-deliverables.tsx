import { For, Show, createEffect, createSignal, on } from "solid-js"
import type { JSX } from "solid-js"
import type { AgentTaskPlan, AgentTaskStep } from "@/context/agent-task"
import type { RuntimeAgentInstance } from "@/utils/runtime-composition"
import { useTaskText } from "./text"
import type { UiCheckResult } from "./ui-consistency"

export type DeliverableManifest = {
  planId: string
  title: string
  sessionID?: string
  acceptance: AgentTaskPlan["acceptance"]
  exportedAt: string
  steps: Array<{
    stepId: string
    title: string
    status: string
    agent?: string
    attempt?: number
    files: Array<{ path: string; kind: ReturnType<typeof deliverableKind>; signedVersion?: string }>
    verification?: { passed: boolean; approver?: string; detail?: string; at?: number }
  }>
}

export type AgentDeliverablesProps = {
  plans?: AgentTaskPlan[]
  planId?: string
  /** True while the explicitly requested plan is still being fetched. */
  planLoading?: boolean
  instance?: RuntimeAgentInstance
  approving?: string
  approveError?: string
  onApprove?: (planId: string, stepId: string, passed: boolean, detail: string) => Promise<unknown> | void
  downloading?: string
  downloadError?: string
  onDownload?: (file: string) => void
  preview?: {
    path: string
    kind: "html" | "image"
    content: string
    encoding?: "base64"
    mimeType?: string
  }
  previewing?: string
  previewError?: string
  onPreview?: (file: string) => void
  onClosePreview?: () => void
  downloadingAll?: boolean
  onDownloadAll?: (files: string[], title: string, manifest?: DeliverableManifest) => void
  uiChecks?: UiCheckResult[]
  checkingUi?: boolean
  uiCheckError?: string
  onCheckUi?: (files: string[]) => void
  currentVersions?: Record<string, string>
  checkingVersions?: boolean
  versionError?: string
  onCheckVersions?: (files: string[]) => void
  t?: (key: string, params?: Record<string, string | number>) => string
}

const stepMatches = (step: AgentTaskStep, instance: RuntimeAgentInstance) =>
  (instance.productSessionID !== undefined && step.workerSessionID === instance.productSessionID) ||
  (instance.runtimeInstanceID !== undefined && step.runtimeInstanceID === instance.runtimeInstanceID)

const clip = (value: string, max = 1000) => (value.length > max ? `${value.slice(0, max)}…` : value)
const jsonText = (value: unknown) => {
  try {
    return clip(JSON.stringify(value) ?? String(value))
  } catch {
    return clip(String(value))
  }
}

export const resultFiles = (value: unknown): string[] => {
  if (value === null || typeof value !== "object") return []
  const files = (value as { files?: unknown }).files
  return Array.isArray(files) ? files.filter((file): file is string => typeof file === "string") : []
}

const planFiles = (plan: AgentTaskPlan) => [
  ...new Set(plan.steps.flatMap((step) => resultFiles(step.result))),
]

export const previewKind = (file: string): "html" | "image" | undefined => {
  const lower = file.split("?")[0]?.toLowerCase() ?? file.toLowerCase()
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html"
  if (/\.(png|jpe?g|gif|webp|svg|bmp)$/.test(lower)) return "image"
  return undefined
}

export const deliverableKind = (file: string): "prototype" | "image" | "zip" | "source" | "file" => {
  const lower = file.split("?")[0]?.toLowerCase() ?? file.toLowerCase()
  if (lower.endsWith(".zip")) return "zip"
  const preview = previewKind(file)
  if (preview === "html") return "prototype"
  if (preview === "image") return "image"
  if (/\.(?:jsx?|tsx?|css|scss|vue|svelte|json|md|txt|xml|ya?ml|toml|sh)$/.test(lower)) return "source"
  return "file"
}

const previewSrc = (preview: NonNullable<AgentDeliverablesProps["preview"]>) => {
  const mime = preview.mimeType ?? (preview.kind === "html" ? "text/html" : "image/png")
  if (preview.encoding === "base64") return `data:${mime};base64,${preview.content}`
  return `data:${mime};charset=utf-8,${encodeURIComponent(preview.content)}`
}

/**
 * M11-C-5 first slice: plan step results and acceptance evidence.
 *
 * File/prototype/version deliverables, automatic UI consistency checks and
 * the merge/disposition center remain open work; this view only shows what the
 * real plan step already recorded.
 */
export function AgentDeliverables(props: AgentDeliverablesProps): JSX.Element {
  const t = useTaskText(props.t)
  // The executor belongs to the step; the currently inspected instance is only
  // a fallback for plans that predate workerAgent.
  const agentLabel = (step: AgentTaskStep) =>
    step.workerAgent ?? props.instance?.title ?? props.instance?.agent ?? props.instance?.id ?? "—"
  const attemptLabel = (step: AgentTaskStep) => {
    const last = step.attemptHistory?.at(-1)
    return last === undefined ? `${step.attempts}/${step.maxAttempts}` : `#${last.fence ?? "—"}`
  }
  const categoryLabel = (category: "design" | "functional" | "interaction") => {
    switch (category) {
      case "design":
        return t("task.uiCheck.category.design")
      case "functional":
        return t("task.uiCheck.category.functional")
      case "interaction":
        return t("task.uiCheck.category.interaction")
    }
  }
  const checkLabel = (id: string) => {
    switch (id) {
      case "viewport":
        return t("task.uiCheck.viewport")
      case "styling":
        return t("task.uiCheck.styling")
      case "alt":
        return t("task.uiCheck.alt")
      case "lang":
        return t("task.uiCheck.lang")
      case "reduced-motion":
        return t("task.uiCheck.reducedMotion")
      case "doctype":
        return t("task.uiCheck.doctype")
      case "title":
        return t("task.uiCheck.title")
      case "heading":
        return t("task.uiCheck.heading")
      case "duplicate-ids":
        return t("task.uiCheck.duplicateIds")
      case "hover":
        return t("task.uiCheck.hover")
      case "focus":
        return t("task.uiCheck.focus")
      case "labels":
        return t("task.uiCheck.labels")
      case "button-type":
        return t("task.uiCheck.buttonType")
      case "render-body":
        return t("task.uiCheck.renderBody")
      case "render-heading":
        return t("task.uiCheck.renderHeading")
      case "render-controls":
        return t("task.uiCheck.renderControls")
      case "render-overflow":
        return t("task.uiCheck.renderOverflow")
      default:
        return id
    }
  }
  const fileKindLabel = (kind: ReturnType<typeof deliverableKind>) => {
    switch (kind) {
      case "prototype":
        return t("task.deliverables.kind.prototype")
      case "image":
        return t("task.deliverables.kind.image")
      case "zip":
        return t("task.deliverables.kind.zip")
      case "source":
        return t("task.deliverables.kind.source")
      default:
        return t("task.deliverables.kind.file")
    }
  }
  const manifestFor = (plan: AgentTaskPlan, onlyFiles?: string[]): DeliverableManifest => ({
    planId: plan.planId,
    title: plan.title ?? plan.planId,
    ...(plan.sessionID === undefined ? {} : { sessionID: plan.sessionID }),
    acceptance: plan.acceptance,
    exportedAt: new Date().toISOString(),
    steps: plan.steps.map((step) => {
      const last = step.attemptHistory?.at(-1)
      return {
        stepId: step.stepId,
        title: step.spec.title,
        status: step.status,
        ...(step.workerAgent === undefined ? {} : { agent: step.workerAgent }),
        ...(last === undefined || last.fence === undefined ? {} : { attempt: last.fence }),
        files: resultFiles(step.result)
          .filter((path) => onlyFiles === undefined || onlyFiles.includes(path))
          .map((path) => ({
          path,
          kind: deliverableKind(path),
            ...(step.verification?.files?.[path] === undefined ? {} : { signedVersion: step.verification.files[path] }),
          })),
        ...(step.verification === undefined
          ? {}
          : {
              verification: {
                passed: step.verification.passed,
                ...(step.verification.approver === undefined ? {} : { approver: step.verification.approver }),
                ...(step.verification.detail === undefined ? {} : { detail: step.verification.detail }),
                ...(step.verification.at === undefined ? {} : { at: step.verification.at }),
              },
            }),
      }
    }),
  })
  const [formStep, setFormStep] = createSignal<string>()
  const [detail, setDetail] = createSignal("")
  createEffect(
    on(
      () => [props.instance?.id, plan()?.planId] as const,
      (next, previous) => {
        if (previous === undefined || (next[0] === previous[0] && next[1] === previous[1])) return
        setFormStep(undefined)
        setDetail("")
      },
    ),
  )
  const plan = () => {
    const plans = props.plans ?? []
    // M12-0-1: an explicitly named plan must match exactly (see AgentDag).
    if (props.planId !== undefined) return plans.find((candidate) => candidate.planId === props.planId)
    const instance = props.instance
    if (instance !== undefined) {
      const matched = plans.find((candidate) => candidate.steps.some((step) => stepMatches(step, instance)))
      if (matched) return matched
      const owned = plans.find(
        (candidate) => instance.productSessionID !== undefined && candidate.sessionID === instance.productSessionID,
      )
      if (owned) return owned
    }
    return plans[0]
  }
  return (
    <div data-agent-deliverables style={{ "margin-top": "8px" }}>
      <div style={{ "font-size": "12px", "font-weight": 600, color: "var(--octo-text-primary, #191919)" }}>
        {t("task.deliverables.title")}
      </div>
      <Show
        when={plan()}
        fallback={
          <Show
            when={props.planId !== undefined}
            fallback={
              <div data-agent-deliverables-empty style={{ "margin-top": "6px", "font-size": "11px" }}>
                {t("task.deliverables.empty")}
              </div>
            }
          >
            <div
              data-agent-deliverables-unavailable
              style={{ "margin-top": "6px", "font-size": "11px", color: "var(--octo-text-secondary, #777)" }}
            >
              {props.planLoading === true ? t("task.plan.loading") : t("task.plan.unavailable")}
            </div>
          </Show>
        }
      >
        {(current) => (
          <>
            <div data-agent-deliverables-plan style={{ "margin-top": "4px", "font-size": "11px", "font-weight": 600 }}>
              {current().title ?? current().planId}
            </div>
            <div style={{ "font-size": "11px" }}>
              {t("task.deliverables.acceptance")} {current().acceptance}
            </div>
            <Show when={props.onDownloadAll !== undefined && planFiles(current()).length > 0}>
              <button
                type="button"
                data-agent-deliverable-download-all
                disabled={props.downloadingAll}
                onClick={() =>
                  props.onDownloadAll?.(planFiles(current()), current().title ?? current().planId, manifestFor(current()))
                }
                style={{ "font-size": "10px", cursor: "pointer", "margin-top": "4px" }}
              >
                {props.downloadingAll
                  ? t("task.deliverables.downloading")
                  : t("task.deliverables.downloadAll")}
              </button>
            </Show>
            <Show
              when={
                props.onDownloadAll !== undefined &&
                planFiles(current()).some((file) => deliverableKind(file) !== "zip")
              }
            >
              <button
                type="button"
                data-agent-deliverable-download-source
                disabled={props.downloadingAll}
                onClick={() => {
                  const files = planFiles(current()).filter((file) => deliverableKind(file) !== "zip")
                  props.onDownloadAll?.(
                    files,
                    `${current().title ?? current().planId}-source`,
                    manifestFor(current(), files),
                  )
                }}
                style={{ "font-size": "10px", cursor: "pointer", "margin-top": "4px" }}
              >
                {props.downloadingAll
                  ? t("task.deliverables.downloading")
                  : t("task.deliverables.downloadSource")}
              </button>
            </Show>
            <Show when={props.onCheckUi !== undefined && planFiles(current()).some((file) => previewKind(file) === "html")}>
              <button
                type="button"
                data-agent-deliverable-check-ui
                disabled={props.checkingUi}
                onClick={() => props.onCheckUi?.(planFiles(current()))}
                style={{ "font-size": "10px", cursor: "pointer", "margin-top": "4px" }}
              >
                {props.checkingUi ? t("task.deliverables.checkingUi") : t("task.deliverables.checkUi")}
              </button>
            </Show>
            <Show when={props.onCheckVersions !== undefined && planFiles(current()).length > 0}>
              <button
                type="button"
                data-agent-deliverable-check-versions
                disabled={props.checkingVersions}
                onClick={() => props.onCheckVersions?.(planFiles(current()))}
                style={{ "font-size": "10px", cursor: "pointer", "margin-top": "4px" }}
              >
                {props.checkingVersions
                  ? t("task.deliverables.checkingVersions")
                  : t("task.deliverables.checkVersions")}
              </button>
            </Show>
            <Show when={props.versionError}>
              <div data-agent-version-error role="alert" style={{ "font-size": "11px", color: "var(--octo-danger, #d93025)" }}>
                {t("task.deliverables.versionError", { reason: props.versionError ?? "" })}
              </div>
            </Show>
            <Show when={props.uiCheckError}>
              <div data-agent-ui-check-error role="alert" style={{ "font-size": "11px", color: "var(--octo-danger, #d93025)" }}>
                {t("task.deliverables.uiCheckError", { reason: props.uiCheckError ?? "" })}
              </div>
            </Show>
            <Show when={props.uiChecks !== undefined && props.uiChecks.length > 0}>
              <div data-agent-ui-checks style={{ "margin-top": "6px", "font-size": "11px" }}>
                <div style={{ "font-weight": 600 }}>{t("task.deliverables.uiChecks")}</div>
                <For each={props.uiChecks}>
                  {(result) => (
                    <div data-agent-ui-check={result.path}>
                      <div>{result.path}</div>
                      <For each={["design", "functional", "interaction"] as const}>
                        {(category) => (
                          <div data-agent-ui-check-category={category}>
                            <div>{categoryLabel(category)}</div>
                            <For each={result.checks.filter((check) => check.category === category)}>
                              {(check) => (
                                <div
                                  data-agent-ui-check-item={check.id}
                                  data-passed={check.passed ? "true" : "false"}
                                >
                                  {checkLabel(check.id)} ·{" "}
                                  {check.passed
                                    ? t("task.deliverables.uiCheckPassed")
                                    : t("task.deliverables.uiCheckFailed")}
                                </div>
                              )}
                            </For>
                          </div>
                        )}
                      </For>
                    </div>
                  )}
                </For>
              </div>
            </Show>
            <Show when={props.approveError}>
              <div
                data-agent-deliverable-sign-off-error
                style={{ "font-size": "11px", color: "var(--octo-danger, #d93025)" }}
              >
                {t("task.deliverables.signOffError", { reason: props.approveError ?? "" })}
              </div>
            </Show>
            <Show when={props.downloadError}>
              <div
                data-agent-deliverable-download-error
                role="alert"
                style={{ "font-size": "11px", color: "var(--octo-danger, #d93025)" }}
              >
                {t("task.deliverables.downloadError", { reason: props.downloadError ?? "" })}
              </div>
            </Show>
            <Show when={props.previewError}>
              <div
                data-agent-deliverable-preview-error
                role="alert"
                style={{ "font-size": "11px", color: "var(--octo-danger, #d93025)" }}
              >
                {t("task.deliverables.previewError", { reason: props.previewError ?? "" })}
              </div>
            </Show>
            <Show when={props.preview}>
              {(preview) => (
                <div data-agent-deliverable-preview style={{ "margin-top": "6px", "font-size": "11px" }}>
                  <div style={{ display: "flex", "align-items": "center", gap: "6px" }}>
                    <span style={{ "font-weight": 600 }}>{preview().path}</span>
                    <Show when={props.onClosePreview !== undefined}>
                      <button
                        type="button"
                        data-agent-deliverable-preview-close
                        onClick={() => props.onClosePreview?.()}
                        style={{ "font-size": "10px", cursor: "pointer" }}
                      >
                        {t("task.deliverables.closePreview")}
                      </button>
                    </Show>
                  </div>
                  <Show
                    when={preview().kind === "html"}
                    fallback={
                      <img
                        data-agent-deliverable-preview-image
                        src={previewSrc(preview())}
                        alt={preview().path}
                        style={{ "max-width": "100%", "max-height": "240px", "margin-top": "4px" }}
                      />
                    }
                  >
                    <iframe
                      data-agent-deliverable-preview-frame
                      title={preview().path}
                      sandbox="allow-scripts"
                      srcdoc={preview().content}
                      style={{ width: "100%", height: "260px", border: "1px solid var(--octo-border-divider)", "margin-top": "4px" }}
                    />
                  </Show>
                </div>
              )}
            </Show>
            <For each={current().steps}>
              {(step) => (
                <div
                  data-agent-deliverable={step.stepId}
                  style={{
                    "margin-top": "6px",
                    "padding-top": "6px",
                    "border-top": "1px solid var(--octo-border-divider, rgba(0,0,0,0.06))",
                    "font-size": "11px",
                  }}
                >
                  <div style={{ "font-weight": 600 }}>
                    {step.spec.title} · {step.status}
                  </div>
                  <Show when={props.instance !== undefined || step.workerAgent !== undefined}>
                    <div data-agent-deliverable-attribution>
                      <div data-agent-deliverable-agent>
                        {t("task.deliverables.agent")} {agentLabel(step)}
                      </div>
                      <div data-agent-deliverable-attempt>
                        {t("task.deliverables.attempt")} {attemptLabel(step)}
                      </div>
                    </div>
                  </Show>
                  <Show when={step.result !== undefined}>
                    <div data-agent-deliverable-result>
                      {t("task.deliverables.result")} {jsonText(step.result)}
                    </div>
                  </Show>
                  <Show when={resultFiles(step.result).length > 0}>
                    <div data-agent-deliverable-files>
                      <For each={resultFiles(step.result)}>
                        {(file) => (
                          <div data-agent-deliverable-file data-agent-deliverable-kind={deliverableKind(file)}>
                            <span>{file}</span>
                            <span
                              data-agent-deliverable-kind-label
                              style={{ "font-size": "10px", color: "var(--octo-text-tertiary, #9a9a9a)", "margin-left": "6px" }}
                            >
                              {fileKindLabel(deliverableKind(file))}
                            </span>
                            <Show when={props.onDownload !== undefined}>
                              <button
                                type="button"
                                data-agent-deliverable-download
                                disabled={props.downloading === file}
                                onClick={() => props.onDownload?.(file)}
                                style={{ "font-size": "10px", cursor: "pointer", "margin-left": "6px" }}
                              >
                                {props.downloading === file
                                  ? t("task.deliverables.downloading")
                                  : t("task.deliverables.download")}
                              </button>
                            </Show>
                            <Show when={props.onPreview !== undefined && previewKind(file) !== undefined}>
                              <button
                                type="button"
                                data-agent-deliverable-preview-button
                                disabled={props.previewing === file}
                                onClick={() => props.onPreview?.(file)}
                                style={{ "font-size": "10px", cursor: "pointer", "margin-left": "4px" }}
                              >
                                {props.previewing === file
                                  ? t("task.deliverables.previewing")
                                  : t("task.deliverables.preview")}
                              </button>
                            </Show>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>
                  <Show when={step.verification}>
                    {(verification) => (
                      <div data-agent-deliverable-acceptance>
                        <div>
                          {t("task.deliverables.acceptance")}{" "}
                          {verification().passed ? t("task.inspector.passed") : t("task.inspector.failed")}
                          {verification().kind !== undefined ? ` · ${verification().kind}` : ""}
                        </div>
                        <Show when={verification().detail}>
                          <div style={{ "white-space": "pre-wrap" }}>{clip(verification().detail ?? "")}</div>
                        </Show>
                        <Show when={verification().command}>
                          <div style={{ "white-space": "pre-wrap" }}>{clip(verification().command ?? "")}</div>
                        </Show>
                        <Show when={verification().evidence}>
                          <div data-agent-deliverable-evidence>
                            {t("task.inspector.evidence")} {verification().evidence}
                          </div>
                        </Show>
                        <Show when={verification().evidenceId}>
                          <div data-agent-deliverable-evidence-id>
                            {t("task.inspector.evidence")} {verification().evidenceId}
                          </div>
                        </Show>
                        <Show when={verification().approver}>
                          <div data-agent-deliverable-approver>
                            {t("task.deliverables.approver")} {verification().approver}
                          </div>
                        </Show>
                        <Show when={verification().at !== undefined}>
                          <div data-agent-deliverable-verification-time>
                            {t("task.deliverables.time")} {new Date(verification().at ?? 0).toISOString()}
                          </div>
                        </Show>
                        <Show
                          when={
                            verification().files !== undefined &&
                            Object.keys(verification().files ?? {}).length > 0
                          }
                        >
                          <div data-agent-deliverable-signed-files>
                            <div>{t("task.deliverables.signedFiles")}</div>
                            <For each={Object.entries(verification().files ?? {})}>
                              {([path, version]) => {
                                const current = () => props.currentVersions?.[path]
                                return (
                                  <div
                                    data-agent-deliverable-signed-file={path}
                                    data-agent-deliverable-version-stale={
                                      current() !== undefined && current() !== version ? "true" : undefined
                                    }
                                  >
                                    {path} @ {version}
                                    <Show when={current() !== undefined}>
                                      <span data-agent-deliverable-current-version>
                                        {" "}
                                        · {t("task.deliverables.currentVersion")} {current()}
                                      </span>
                                    </Show>
                                    <Show when={current() !== undefined && current() !== version}>
                                      <span data-agent-deliverable-version-changed>
                                        {" "}
                                        · {t("task.deliverables.versionChanged")}
                                      </span>
                                    </Show>
                                  </div>
                                )
                              }}
                            </For>
                          </div>
                        </Show>
                        <Show when={(step.verificationHistory?.length ?? 0) > 0}>
                          <div data-agent-deliverable-verification-history>
                            <div>{t("task.deliverables.verificationHistory")}</div>
                            <For each={step.verificationHistory}>
                              {(prior) => (
                                <div data-agent-deliverable-verification-history-item>
                                  {prior.approver ?? "—"} · {prior.detail ?? "—"}
                                  <Show when={prior.at !== undefined}>
                                    <span data-agent-deliverable-history-time>
                                      {" "}· {new Date(prior.at ?? 0).toISOString()}
                                    </span>
                                  </Show>
                                  <For each={Object.entries(prior.files ?? {})}>
                                    {([path, version]) => {
                                      const current = () => props.currentVersions?.[path]
                                      return (
                                        <div
                                          data-agent-deliverable-history-file={path}
                                          data-agent-deliverable-history-stale={
                                            current() !== undefined && current() !== version ? "true" : undefined
                                          }
                                        >
                                          {path} @ {version}
                                          <Show when={current() !== undefined}>
                                            <span data-agent-deliverable-history-current>
                                              {" "}
                                              · {t("task.deliverables.currentVersion")} {current()}
                                            </span>
                                          </Show>
                                          <Show when={current() !== undefined && current() !== version}>
                                            <span data-agent-deliverable-history-changed>
                                              {" "}
                                              · {t("task.deliverables.versionChanged")}
                                            </span>
                                          </Show>
                                        </div>
                                      )
                                    }}
                                  </For>
                                </div>
                              )}
                            </For>
                          </div>
                        </Show>
                      </div>
                    )}
                  </Show>
                  <Show when={step.lastError}>
                    <div data-agent-deliverable-last-error>
                      {t("task.inspector.lastError")} {step.lastError}
                    </div>
                  </Show>
                  <Show when={step.status === "succeeded" && props.onApprove !== undefined}>
                    <Show
                      when={formStep() === step.stepId}
                      fallback={
                        <button
                          type="button"
                          data-agent-deliverable-sign-off
                          disabled={props.approving === step.stepId}
                          onClick={() => {
                            setDetail("")
                            setFormStep(step.stepId)
                          }}
                          style={{ "font-size": "11px", "margin-top": "4px", cursor: "pointer" }}
                        >
                          {props.approving === step.stepId
                            ? t("task.deliverables.signingOff")
                            : step.verification === undefined
                              ? t("task.deliverables.signOff")
                              : t("task.deliverables.resign")}
                        </button>
                      }
                    >
                      <div data-agent-deliverable-sign-off-form style={{ "margin-top": "4px" }}>
                        <textarea
                          data-agent-deliverable-sign-off-detail
                          aria-label={t("task.deliverables.signOffDetail")}
                          placeholder={t("task.deliverables.signOffDetail")}
                          value={detail()}
                          onInput={(event) => setDetail(event.currentTarget.value)}
                          style={{ width: "100%", "min-height": "36px", "font-size": "11px" }}
                        />
                        <div style={{ display: "flex", gap: "6px", "margin-top": "3px" }}>
                          <button
                            type="button"
                            data-agent-deliverable-sign-off-confirm
                            disabled={props.approving === step.stepId || detail().trim().length === 0}
                            onClick={() => {
                              const result = props.onApprove?.(current().planId, step.stepId, true, detail())
                              if (result instanceof Promise) {
                                void result.then((ok) => {
                                  if (ok === false) return
                                  setFormStep(undefined)
                                })
                                return
                              }
                              setFormStep(undefined)
                            }}
                            style={{ "font-size": "11px", cursor: "pointer" }}
                          >
                            {t("task.deliverables.confirmSignOff")}
                          </button>
                          <button
                            type="button"
                            data-agent-deliverable-sign-off-reject
                            disabled={props.approving === step.stepId}
                            onClick={() => {
                              const result = props.onApprove?.(current().planId, step.stepId, false, detail())
                              if (result instanceof Promise) {
                                void result.then((ok) => {
                                  if (ok === false) return
                                  setFormStep(undefined)
                                })
                                return
                              }
                              setFormStep(undefined)
                            }}
                            style={{ "font-size": "11px", cursor: "pointer" }}
                          >
                            {t("task.deliverables.reject")}
                          </button>
                        </div>
                      </div>
                    </Show>
                  </Show>
                  <Show when={step.result === undefined && step.verification === undefined}>
                    <div data-agent-deliverable-empty>{t("task.deliverables.empty")}</div>
                  </Show>
                </div>
              )}
            </For>
          </>
        )}
      </Show>
    </div>
  )
}
