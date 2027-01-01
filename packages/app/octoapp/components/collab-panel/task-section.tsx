import { For, Show, createSignal } from "solid-js"
import { Icon } from "@opencode-ai/ui/icon"
import type { RuntimeAgentInstance, RuntimeTeamTask } from "@/utils/runtime-composition"
import { dependencyLabels, taskStatusText } from "./format"
import { CollabSection, visibleRows } from "./section"
import { taskTone, type Translate } from "./types"
import { dependencyCycle, parseDependencyInput } from "@/utils/team-task-deps"

/** C10: the board writes the UI offers. Every one carries the task's revision. */
export type TaskWriteAction = "claim" | "release" | "complete" | "reopen" | "delete"

const ACTION_KEYS: Record<TaskWriteAction, string> = {
  claim: "native.team.action.claim",
  release: "native.team.action.release",
  complete: "native.team.action.complete",
  reopen: "native.team.action.reopen",
  delete: "native.team.action.delete",
}

function actionsFor(task: RuntimeTeamTask): TaskWriteAction[] {
  if (task.status === "deleted") return []
  if (task.status === "completed") return ["reopen", "delete"]
  return ["claim", "release", "complete", "delete"]
}

/**
 * The shared task board.
 *
 * Reads are always available. Writes appear only while the board is live and
 * Team mode is on; this section only collects the intent, and the panel owns
 * every mutation so each one can carry the task's current revision.
 */
export function TaskSection(props: {
  tasks: RuntimeTeamTask[]
  /** Team mode is off; tasks and child sessions are retained. */
  closed: boolean
  failure?: string
  waiting: boolean
  expanded: boolean
  onToggle: () => void
  /** C09: the member that currently owns the task, when the panel can resolve one. */
  ownerOf?: (task: RuntimeTeamTask) => RuntimeAgentInstance | undefined
  onOpenOwner?: (instance: RuntimeAgentInstance) => void
  /** C10: writes are offered only while the board is live and Team mode is on. */
  writable?: boolean
  busyTaskId?: string
  onAction?: (task: RuntimeTeamTask, action: TaskWriteAction) => void
  onCreate?: (input: { subject: string; description: string }) => void
  creating?: boolean
  /** C10: content and dependency edits carry the same revision as every other write. */
  onEdit?: (task: RuntimeTeamTask, input: { subject: string; description: string }) => void
  onDependencies?: (task: RuntimeTeamTask, blockedBy: string[]) => void
  /** C10: reassign targets are DSH session ids of continuable descendants. */
  assignees?: Array<{ id: string; label: string }>
  onReassign?: (task: RuntimeTeamTask, owner: string | undefined) => void
  t: Translate
}) {
  const [openMenu, setOpenMenu] = createSignal<string | undefined>()
  const [confirmDelete, setConfirmDelete] = createSignal<string | undefined>()
  const [composing, setComposing] = createSignal(false)
  const [editing, setEditing] = createSignal<{ id: string; subject: string; description: string } | undefined>()
  const [dependencies, setDependencies] = createSignal<{ id: string; value: string; error?: string } | undefined>()
  const [assigning, setAssigning] = createSignal<string | undefined>()
  const [assignee, setAssignee] = createSignal("")
  const [subject, setSubject] = createSignal("")
  const [description, setDescription] = createSignal("")

  const run = (task: RuntimeTeamTask, action: TaskWriteAction) => {
    setOpenMenu(undefined)
    // Deleting a task is destructive: the first click only arms the action.
    if (action === "delete" && confirmDelete() !== task.id) {
      setConfirmDelete(task.id)
      return
    }
    setConfirmDelete(undefined)
    props.onAction?.(task, action)
  }

  const startEdit = (task: RuntimeTeamTask) => {
    setOpenMenu(undefined)
    setDependencies(undefined)
    setEditing({ id: task.id, subject: task.subject, description: task.description })
  }

  const startDependencies = (task: RuntimeTeamTask) => {
    setOpenMenu(undefined)
    setEditing(undefined)
    setDependencies({ id: task.id, value: task.blockedBy.join(", ") })
  }

  const submitEdit = (task: RuntimeTeamTask) => {
    const current = editing()
    if (!current || current.subject.trim().length === 0) return
    setEditing(undefined)
    props.onEdit?.(task, { subject: current.subject.trim(), description: current.description })
  }

  const startAssign = (task: RuntimeTeamTask) => {
    setOpenMenu(undefined)
    setEditing(undefined)
    setDependencies(undefined)
    setAssignee("")
    setAssigning(task.id)
  }

  const submitAssign = (task: RuntimeTeamTask) => {
    const owner = assignee()
    setAssigning(undefined)
    // An empty selection unassigns; DSH resolves the id and refuses a member
    // that is not a continuable descendant.
    props.onReassign?.(task, owner.length > 0 ? owner : undefined)
  }

  const submitDependencies = (task: RuntimeTeamTask) => {
    const blockedBy = parseDependencyInput(dependencies()?.value ?? "")
    // C10: a set that would close a cycle is refused here, with the reason, and
    // never reaches the board.
    if (dependencyCycle(props.tasks, task.id, blockedBy)) {
      setDependencies((current) =>
        current ? { ...current, error: props.t("native.team.dependenciesCycle") } : current,
      )
      return
    }
    setDependencies(undefined)
    props.onDependencies?.(task, blockedBy)
  }

  const submitCreate = () => {
    const nextSubject = subject().trim()
    if (nextSubject.length === 0) return
    props.onCreate?.({ subject: nextSubject, description: description().trim() })
    setSubject("")
    setDescription("")
    setComposing(false)
  }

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
      <Show when={props.writable && props.onCreate}>
        <Show
          when={composing()}
          fallback={
            <button
              type="button"
              class="octo-collab-button"
              data-native-team-task-create
              disabled={props.creating}
              onClick={() => setComposing(true)}
            >
              {props.t("native.team.create")}
            </button>
          }
        >
          <div class="octo-collab-form" data-native-team-task-form>
            <input
              data-native-team-task-subject
              value={subject()}
              placeholder={props.t("native.team.subjectPlaceholder")}
              onInput={(event) => setSubject(event.currentTarget.value)}
            />
            <input
              data-native-team-task-description
              value={description()}
              placeholder={props.t("native.team.descriptionPlaceholder")}
              onInput={(event) => setDescription(event.currentTarget.value)}
            />
            <button
              type="button"
              class="octo-collab-button octo-collab-button-primary"
              data-native-team-task-create-submit
              disabled={props.creating || subject().trim().length === 0}
              onClick={submitCreate}
            >
              {props.t("native.team.createSubmit")}
            </button>
            <button type="button" class="octo-collab-button" onClick={() => setComposing(false)}>
              {props.t("common.cancel")}
            </button>
          </div>
        </Show>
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
                <Show
                  when={props.ownerOf?.(task)?.productSessionID}
                  fallback={
                    <span class="octo-collab-row-note">
                      {task.ownerName ?? task.ownerId ?? props.t("native.team.unowned")}
                    </span>
                  }
                >
                  <button
                    type="button"
                    class="octo-collab-row-note"
                    data-native-team-task-owner
                    onClick={() => {
                      const owner = props.ownerOf?.(task)
                      if (owner) props.onOpenOwner?.(owner)
                    }}
                  >
                    {task.ownerName ?? task.ownerId ?? props.t("native.team.unowned")}
                  </button>
                </Show>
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
            <Show when={props.writable && props.onAction && actionsFor(task).length > 0}>
              <div class="octo-collab-row-actions" onClick={(event) => event.stopPropagation()}>
                <button
                  type="button"
                  class="octo-collab-icon-button"
                  data-native-team-task-menu
                  aria-haspopup="menu"
                  aria-expanded={openMenu() === task.id}
                  aria-label={props.t("native.collab.menu")}
                  title={props.t("native.collab.menu")}
                  disabled={props.busyTaskId === task.id}
                  onClick={() => setOpenMenu((id) => (id === task.id ? undefined : task.id))}
                >
                  <Icon name="ellipsis" size="small" />
                </button>
                <Show when={openMenu() === task.id}>
                  <div class="octo-collab-menu" role="menu">
                    <For each={actionsFor(task)}>
                      {(action) => (
                        <button
                          type="button"
                          role="menuitem"
                          data-native-team-task-action={action}
                          onClick={() => run(task, action)}
                        >
                          {props.t(ACTION_KEYS[action])}
                        </button>
                      )}
                    </For>
                    <Show when={task.status !== "deleted"}>
                      <button
                        type="button"
                        role="menuitem"
                        data-native-team-task-edit
                        onClick={() => startEdit(task)}
                      >
                        {props.t("native.team.action.edit")}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        data-native-team-task-dependencies
                        onClick={() => startDependencies(task)}
                      >
                        {props.t("native.team.action.dependencies")}
                      </button>
                      <Show when={task.status === "pending" || task.status === "in_progress"}>
                        <button
                          type="button"
                          role="menuitem"
                          data-native-team-task-reassign
                          onClick={() => startAssign(task)}
                        >
                          {props.t("native.team.action.reassign")}
                        </button>
                      </Show>
                    </Show>
                  </div>
                </Show>
              </div>
            </Show>
            <Show when={editing()?.id === task.id}>
              <div class="octo-collab-form" data-native-team-task-edit-form onClick={(event) => event.stopPropagation()}>
                <input
                  data-native-team-task-edit-subject
                  value={editing()?.subject ?? ""}
                  onInput={(event) =>
                    setEditing((current) => (current ? { ...current, subject: event.currentTarget.value } : current))
                  }
                />
                <input
                  data-native-team-task-edit-description
                  value={editing()?.description ?? ""}
                  onInput={(event) =>
                    setEditing((current) => (current ? { ...current, description: event.currentTarget.value } : current))
                  }
                />
                <button
                  type="button"
                  class="octo-collab-button octo-collab-button-primary"
                  data-native-team-task-edit-save
                  disabled={props.busyTaskId === task.id || (editing()?.subject.trim().length ?? 0) === 0}
                  onClick={() => submitEdit(task)}
                >
                  {props.t("native.team.save")}
                </button>
                <button type="button" class="octo-collab-button" onClick={() => setEditing(undefined)}>
                  {props.t("common.cancel")}
                </button>
              </div>
            </Show>
            <Show when={dependencies()?.id === task.id}>
              <div
                class="octo-collab-form"
                data-native-team-task-dependencies-form
                onClick={(event) => event.stopPropagation()}
              >
                <input
                  data-native-team-task-dependencies-input
                  value={dependencies()?.value ?? ""}
                  placeholder={props.t("native.team.dependenciesPlaceholder")}
                  onInput={(event) =>
                    setDependencies((current) =>
                      current ? { id: current.id, value: event.currentTarget.value } : current,
                    )
                  }
                />
                <Show when={dependencies()?.error}>
                  <span class="octo-collab-warn" data-native-team-task-dependencies-error>
                    {dependencies()?.error}
                  </span>
                </Show>
                <button
                  type="button"
                  class="octo-collab-button octo-collab-button-primary"
                  data-native-team-task-dependencies-save
                  disabled={props.busyTaskId === task.id}
                  onClick={() => submitDependencies(task)}
                >
                  {props.t("native.team.save")}
                </button>
                <button type="button" class="octo-collab-button" onClick={() => setDependencies(undefined)}>
                  {props.t("common.cancel")}
                </button>
              </div>
            </Show>
            <Show when={assigning() === task.id}>
              <div
                class="octo-collab-form"
                data-native-team-task-reassign-form
                onClick={(event) => event.stopPropagation()}
              >
                <select
                  data-native-team-task-reassign-select
                  value={assignee()}
                  onChange={(event) => setAssignee(event.currentTarget.value)}
                >
                  <option value="">{props.t("native.team.unassign")}</option>
                  <For each={props.assignees ?? []}>
                    {(member) => <option value={member.id}>{member.label}</option>}
                  </For>
                </select>
                <button
                  type="button"
                  class="octo-collab-button octo-collab-button-primary"
                  data-native-team-task-reassign-save
                  disabled={props.busyTaskId === task.id}
                  onClick={() => submitAssign(task)}
                >
                  {props.t("native.team.save")}
                </button>
                <button type="button" class="octo-collab-button" onClick={() => setAssigning(undefined)}>
                  {props.t("common.cancel")}
                </button>
              </div>
            </Show>
            <Show when={confirmDelete() === task.id}>
              <div
                class="octo-collab-confirm"
                data-native-team-task-delete-confirm
                onClick={(event) => event.stopPropagation()}
              >
                <span>{props.t("native.team.deleteConfirm", { subject: task.subject })}</span>
                <button
                  type="button"
                  class="octo-collab-button octo-collab-button-danger"
                  disabled={props.busyTaskId === task.id}
                  onClick={() => run(task, "delete")}
                >
                  {props.t(ACTION_KEYS.delete)}
                </button>
                <button type="button" class="octo-collab-button" onClick={() => setConfirmDelete(undefined)}>
                  {props.t("common.cancel")}
                </button>
              </div>
            </Show>
          </div>
        )}
      </For>
    </CollabSection>
  )
}
