import { createEffect, For, Show, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import type { Session } from "@opencode-ai/sdk/v2/client"
import type { MakeGroup } from "@/hooks/use-make-groups"
import type { MakeGroupsContextValue } from "@/context/make-groups"
import { DropdownMenu } from "@opencode-ai/ui/dropdown-menu"
import { Dialog } from "@opencode-ai/ui/dialog"
import { Button } from "@opencode-ai/ui/button"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { showToast } from "@opencode-ai/ui/toast"
import { StudioBoardIcon } from "./board/studio-board-icon"
import { boardErrorMessage } from "./board/studio-board-api"

export function studioGroupMatches(
  group: MakeGroup,
  mode: "conversation" | "board",
  sessions: Session[],
  mapping: MakeGroupsContextValue["mapping"],
) {
  if (group.studio_mode) return group.studio_mode === mode
  const members = sessions.filter((session) => mapping[session.id]?.groupId === group.id)
  return members.length
    ? members.some((session) => (session.studio_mode ?? "conversation") === mode)
    : mode === "conversation"
}

export function StudioSidebarPane(props: {
  mode: "conversation" | "board"
  collapsed: boolean
  onToggle: () => void
  sessions: Session[]
  groups?: MakeGroupsContextValue
  renderList: (sessions: Session[], groupID?: string) => JSX.Element
  activeID: () => string | undefined
  onDropGroup?: (id: string) => void
  onNewInGroup?: (mode: "conversation" | "board", groupID: string) => void
  onOpenAll?: () => void
  footer?: JSX.Element
  style: JSX.CSSProperties
}) {
  const dialog = props.groups ? useDialog() : undefined
  const [state, setState] = createStore({ editing: "", draft: "", saving: false, creating: false, drop: "" })
  const label = () => (props.mode === "board" ? "画布" : "对话")
  const groups = () =>
    props.groups?.groups.filter((group) =>
      studioGroupMatches(group, props.mode, props.sessions, props.groups!.mapping),
    ) ?? []
  const members = (id: string) =>
    props.sessions
      .filter((session) => props.groups?.mapping[session.id]?.groupId === id)
      .sort((a, b) => (props.groups?.mapping[a.id]?.position ?? 0) - (props.groups?.mapping[b.id]?.position ?? 0))
  const loose = () =>
    props.sessions
      .filter((session) => !groups().some((group) => props.groups?.mapping[session.id]?.groupId === group.id))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned))
  createEffect(() => {
    const active = props.sessions.find((session) => session.id === props.activeID())
    const id = active && props.groups?.mapping[active.id]?.groupId
    if (id) props.groups?.expandGroup(id)
  })
  const fail = (error: unknown) => showToast({ title: boardErrorMessage(error, "分组操作失败，请重试") })
  async function createGroup() {
    if (!props.groups || state.creating) return
    setState("creating", true)
    await props.groups
      .addGroup("新分组", props.mode)
      .then((id) => {
        if (!id) throw new Error("新建分组失败，请重试")
        props.groups?.expandGroup(id)
        if (props.collapsed) props.onToggle()
        setState({ editing: id, draft: "新分组" })
      })
      .catch(fail)
    setState("creating", false)
  }
  async function save() {
    if (state.saving || !state.editing) return
    const id = state.editing
    const draft = state.draft.trim()
    if (!draft) {
      setState("editing", "")
      return
    }
    setState("saving", true)
    await props.groups
      ?.renameGroup(id, draft)
      .then(() => setState("editing", ""))
      .catch(fail)
    setState("saving", false)
  }
  function remove(group: MakeGroup) {
    if (!dialog) return
    dialog.show(() => {
      const [removal, setRemoval] = createStore({ busy: false, error: "" })
      return (
        <Dialog title="确定移除该分组吗" fit class="delete-dialog">
          <p>移除后，分组将从列表中消失，分组内的{label()}不会删除。此操作不可撤销。</p>
          <Show when={removal.error}>
            <p role="alert">{removal.error}</p>
          </Show>
          <div class="flex justify-end gap-2 mt-5">
            <Button variant="ghost" onClick={() => dialog.close()} disabled={removal.busy}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={removal.busy}
              onClick={async () => {
                setRemoval({ busy: true, error: "" })
                await props.groups
                  ?.removeGroup(group.id)
                  .then(() => {
                    props.groups?.clearGroup(group.id)
                    dialog.close()
                    showToast({ title: "已移除分组" })
                  })
                  .catch((error: unknown) => setRemoval("error", boardErrorMessage(error, "移除分组失败，请重试")))
                setRemoval("busy", false)
              }}
            >
              {removal.busy ? "移除中…" : "移除"}
            </Button>
          </div>
        </Dialog>
      )
    })
  }
  return (
    <section
      class="studio-sidebar-pane"
      aria-label={`${label()}区域`}
      style={props.style}
      data-collapsed={props.collapsed}
    >
      <div class="studio-sidebar-heading">
        <button type="button" aria-expanded={!props.collapsed} onClick={props.onToggle}>
          {label()}
          <span classList={{ collapsed: props.collapsed }}>
            <StudioBoardIcon name="chevron" size={12} />
          </span>
        </button>
        <Show when={props.groups}>
          <button
            type="button"
            class="studio-sidebar-create-group"
            aria-label={`新建${label()}分组`}
            disabled={state.creating}
            onClick={() => void createGroup()}
          >
            <StudioBoardIcon name="plus" size={13} />
          </button>
        </Show>
      </div>
      <Show when={!props.collapsed}>
        <div class="studio-sidebar-rows">
          <For each={groups()}>
            {(group) => (
              <div class="studio-sidebar-group" data-group-id={group.id}>
                <div
                  class="studio-sidebar-group-heading"
                  data-drag-over={state.drop === group.id}
                  onDragOver={(event) => {
                    if (
                      !event.dataTransfer?.types.some(
                        (type) => type === "application/x-session-id" || type === "application/x-studio-group",
                      )
                    )
                      return
                    event.preventDefault()
                    event.dataTransfer.dropEffect = "move"
                    setState("drop", group.id)
                  }}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setState("drop", "")
                  }}
                  onDrop={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    setState("drop", "")
                    const source = event.dataTransfer?.getData("application/x-studio-group")
                    if (source) {
                      if (event.dataTransfer?.getData("application/x-studio-group-mode") !== props.mode) return
                      void props.groups
                        ?.moveGroup(
                          source,
                          group.id,
                          event.clientY <
                            event.currentTarget.getBoundingClientRect().top + event.currentTarget.clientHeight / 2
                            ? "before"
                            : "after",
                        )
                        .catch(fail)
                      return
                    }
                    props.onDropGroup?.(group.id)
                  }}
                >
                  <Show
                    when={state.editing !== group.id}
                    fallback={
                      <div class="studio-sidebar-group-editor">
                        <StudioBoardIcon name="folder" size={15} />
                        <input
                          aria-label="分组名称"
                          maxLength={50}
                          value={state.draft}
                          disabled={state.saving}
                          ref={(element) =>
                            queueMicrotask(() => {
                              element.focus()
                              element.select()
                            })
                          }
                          onInput={(event) => setState("draft", event.currentTarget.value)}
                          onBlur={() => void save()}
                          onKeyDown={(event) => {
                            event.stopPropagation()
                            if (event.key === "Escape") {
                              event.preventDefault()
                              setState("editing", "")
                              return
                            }
                            if (event.key === "Enter") {
                              event.preventDefault()
                              void save()
                            }
                          }}
                        />
                      </div>
                    }
                  >
                    <button
                      type="button"
                      class="studio-sidebar-group-toggle"
                      draggable
                      onDragStart={(event) => {
                        event.dataTransfer?.setData("application/x-studio-group", group.id)
                        event.dataTransfer?.setData("application/x-studio-group-mode", props.mode)
                      }}
                      onDragEnd={() => setState("drop", "")}
                      aria-label={`${group.name}分组`}
                      aria-expanded={props.groups?.expandedGroups().has(group.id)}
                      onClick={() =>
                        props.groups?.setExpandedGroups((previous) => {
                          const next = new Set(previous)
                          if (next.has(group.id)) {
                            next.delete(group.id)
                            return next
                          }
                          next.add(group.id)
                          return next
                        })
                      }
                    >
                      <StudioBoardIcon name="folder" size={15} />
                      <span>{group.name}</span>
                      <span
                        class="studio-sidebar-group-chevron"
                        classList={{ collapsed: !props.groups?.expandedGroups().has(group.id) }}
                      >
                        <StudioBoardIcon name="chevron" size={11} />
                      </span>
                    </button>
                  </Show>
                  <DropdownMenu>
                    <DropdownMenu.Trigger class="studio-sidebar-group-more" aria-label={`${group.name}更多选项`}>
                      <StudioBoardIcon name="more" />
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content class="studio-sidebar-group-menu">
                        <DropdownMenu.Item onSelect={() => props.onNewInGroup?.(props.mode, group.id)}>
                          <StudioBoardIcon name="plus" />
                          新建{label()}
                        </DropdownMenu.Item>
                        <DropdownMenu.Item onSelect={() => setState({ editing: group.id, draft: group.name })}>
                          <StudioBoardIcon name="edit" />
                          重命名
                        </DropdownMenu.Item>
                        <DropdownMenu.Item onSelect={() => remove(group)}>
                          <StudioBoardIcon name="trash" />
                          移除{label()}分组
                        </DropdownMenu.Item>
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu>
                </div>
                <Show when={props.groups?.expandedGroups().has(group.id)}>
                  <div class="studio-sidebar-group-rows">{props.renderList(members(group.id), group.id)}</div>
                </Show>
              </div>
            )}
          </For>
          {props.renderList(loose())}
          {props.footer}
        </div>
        <Show when={props.onOpenAll}>
          <button type="button" class="studio-sidebar-view-all" onClick={props.onOpenAll}>
            查看全部{label()}
          </button>
        </Show>
      </Show>
    </section>
  )
}
