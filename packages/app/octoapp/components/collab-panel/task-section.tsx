import { For, Show } from "solid-js"
import type { RuntimeTeamTask } from "@/utils/runtime-composition"
import { dependencyLabels, taskStatusText } from "./format"
import { CollabSection, visibleRows } from "./section"
import { taskTone, type Translate } from "./types"

/**
 * The shared task board. It is read-only: the model owns every board write
 * through DSH's `team_task_*` tools.
 */
export function TaskSection(props: {
  tasks: RuntimeTeamTask[]
  /** Team mode is off; tasks and child sessions are retained. */
  closed: boolean
  failure?: string
  waiting: boolean
  expanded: boolean
  onToggle: () => void
  t: Translate
}) {
  return (
    <CollabSection
      id="team"
      title={props.t("native.team.tasks")}
      count={props.tasks.length}
      expanded={props.expanded}
      onToggle={props.onToggle}
      t={props.t}
    >
      <Show when={props.waiting}>
        <div class="octo-collab-note">{props.t("native.panel.waitingConnection")}</div>
      </Show>
      <Show when={props.failure}>
        <div class="octo-collab-alert" role="alert">
          {props.t("native.team.failure", { reason: props.failure ?? "" })}
        </div>
      </Show>
      <Show when={props.closed}>
        <div class="octo-collab-note">{props.t("native.team.closed")}</div>
      </Show>
      <For each={visibleRows(props.tasks, props.expanded)}>
        {(task) => (
          <div class="octo-collab-row" data-native-team-task>
            <span class={`octo-collab-dot octo-collab-dot-${taskTone(task)}`} aria-hidden="true" />
            <div class="octo-collab-row-main">
              <span class="octo-collab-row-title">{task.subject}</span>
              <span class="octo-collab-row-meta">
                <span class="octo-collab-badge" data-native-team-task-status>
                  {taskStatusText(props.t, task)}
                </span>
                <span class="octo-collab-row-note">{task.ownerName ?? task.ownerId ?? props.t("native.team.unowned")}</span>
              </span>
              <Show when={task.description}>
                <span class="octo-collab-row-desc">{task.description}</span>
              </Show>
              <Show when={task.blockedBy.length > 0}>
                <span class="octo-collab-warn">
                  {props.t("native.team.blockedBy", { ids: dependencyLabels(task, props.tasks).join(", ") })}
                </span>
              </Show>
              <Show when={task.writeScopeWarnings.length > 0}>
                <span class="octo-collab-warn">
                  {props.t("native.team.overlap", { warnings: task.writeScopeWarnings.join("; ") })}
                </span>
              </Show>
            </div>
          </div>
        )}
      </For>
    </CollabSection>
  )
}
