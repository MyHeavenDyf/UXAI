import { For, Show } from "solid-js"
import { formatElapsed } from "../native-agent-text"
import { jobStatusText } from "./format"
import { CollabSection, visibleRows } from "./section"
import { jobTone, type JobEntry, type JobOutput, type JobStopState, type Translate } from "./types"

/** Background jobs of the root session and every child, deduplicated by job id. */
export function JobSection(props: {
  jobs: JobEntry[]
  expanded: boolean
  onToggle: () => void
  outputs: Record<string, JobOutput>
  stopResults: Record<string, JobStopState>
  stopping: string | undefined
  /** The job whose stop button is armed and waits for a second click. */
  confirmStop: string | undefined
  onToggleOutput: (entry: JobEntry) => void
  onStop: (entry: JobEntry) => void
  stopText: (result: JobStopState) => string
  outputText: (jobId: string) => string
  t: Translate
}) {
  return (
    <CollabSection
      id="jobs"
      title={props.t("native.jobs.title")}
      count={props.jobs.length}
      expanded={props.expanded}
      onToggle={props.onToggle}
      t={props.t}
    >
      {/* C12: say what a job is not — a session or a scheduled task — and that it is process-local. */}
      <p class="octo-collab-row-note" data-native-jobs-hint>
        {props.t("native.jobs.hint")}
      </p>
      <For each={visibleRows(props.jobs, props.expanded)}>
        {(entry) => (
          <div class="octo-collab-row" data-native-job>
            <span class={`octo-collab-dot octo-collab-dot-${jobTone(entry.job.status)}`} aria-hidden="true" />
            <div class="octo-collab-row-main">
              <span class="octo-collab-row-title">{entry.job.label}</span>
              <span class="octo-collab-row-meta">
                <span class="octo-collab-badge" data-native-job-status>
                  {jobStatusText(props.t, entry.job.status)}
                </span>
                <span class="octo-collab-row-time">{formatElapsed(entry.job.startedAt, entry.job.finishedAt)}</span>
                <Show when={entry.job.exitCode !== undefined}>
                  <span class="octo-collab-row-note">{props.t("native.jobs.exit", { code: entry.job.exitCode! })}</span>
                </Show>
                <Show when={entry.job.owner}>
                  <span class="octo-collab-row-note" data-native-job-owner>
                    {props.t("native.jobs.owner", { owner: entry.job.owner! })}
                  </span>
                </Show>
                <Show when={entry.job.detail}>
                  <span class="octo-collab-row-note octo-collab-row-truncate" data-native-job-detail title={entry.job.detail}>
                    {props.t("native.jobs.detail", { detail: entry.job.detail! })}
                  </span>
                </Show>
                <Show when={props.stopResults[entry.job.id]}>
                  {(result) => (
                    <span class="octo-collab-row-note" data-native-job-stop-status>
                      {props.stopText(result())}
                    </span>
                  )}
                </Show>
              </span>
            </div>
            <div class="octo-collab-row-actions">
              <button
                type="button"
                class="octo-collab-button"
                data-native-job-output
                disabled={props.outputs[entry.job.id]?.loading === true}
                onClick={() => props.onToggleOutput(entry)}
              >
                {props.outputs[entry.job.id] ? props.t("native.jobs.hideOutput") : props.t("native.jobs.output")}
              </button>
              <Show when={entry.job.status === "running" || entry.job.status === "stopping"}>
                <button
                  type="button"
                  class="octo-collab-button"
                  classList={{ "octo-collab-button-danger": props.confirmStop === entry.job.id }}
                  data-native-job-stop
                  disabled={props.stopping === entry.job.id}
                  onClick={() => props.onStop(entry)}
                >
                  {props.stopping === entry.job.id
                    ? props.t("native.jobs.stopping")
                    : props.confirmStop === entry.job.id
                      ? props.t("native.jobs.stopConfirm")
                      : props.t("native.jobs.stop")}
                </button>
              </Show>
            </div>
            <Show when={props.outputs[entry.job.id]}>
              <pre class="octo-collab-output" data-native-job-output-text>
                {props.outputText(entry.job.id)}
              </pre>
            </Show>
          </div>
        )}
      </For>
    </CollabSection>
  )
}
