import { createEffect, For, on, Show, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { Portal } from "solid-js/web"
import type { Session } from "@opencode-ai/sdk/v2/client"
import type { MakeGroup } from "@/hooks/use-make-groups"
import type { MakeGroupsContextValue } from "@/context/make-groups"
import { DropdownMenu } from "@opencode-ai/ui/dropdown-menu"
import { StudioDialogRemoveGroup } from "./studio-dialog-remove-group"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { showToast } from "@opencode-ai/ui/toast"
import { tracker } from "@/utils/tracker"
import { StudioBoardIcon } from "./board/studio-board-icon"
import { boardErrorMessage } from "./board/studio-board-api"
import { showStudioGroupDialog } from "./studio-group-dialog"
import folderLinePng from "@/pages/_shell/icons/Folder_line.png"
import folderLineClosePng from "@/pages/_shell/icons/Folder_line_close.png"
import folderOpenedPng from "@/pages/_shell/icons/ic_bpit_floder_opened.png"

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
  selectedGroupID: () => string
  onSelectGroup: (id: string) => void
  onDropGroup?: (id: string) => void
  onNewInGroup?: (mode: "conversation" | "board", groupID: string) => void
  onOpenAll?: () => void
  footer?: JSX.Element
  style: JSX.CSSProperties
}) {
  const dialog = props.groups ? useDialog() : undefined
  const [state, setState] = createStore({
    drop: "",
    dragging: "",
    position: "before" as "before" | "after",
    removal: undefined as MakeGroup | undefined,
    pendingRemoval: undefined as MakeGroup | undefined,
    busy: false,
  })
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
  createEffect(on(props.activeID, () => props.onSelectGroup(""), { defer: true }))
  const fail = (error: unknown) => showToast({ title: boardErrorMessage(error, "分组操作失败，请重试") })
  function nameGroup(group?: MakeGroup) {
    if (!props.groups || !dialog) return
    showStudioGroupDialog({
      dialog,
      groups: props.groups,
      mode: props.mode,
      group,
      onCreated: () => {
        if (props.collapsed) props.onToggle()
      },
    })
  }
  async function remove() {
    if (!props.groups || !state.removal || state.busy) return
    const id = state.removal.id
    setState("busy", true)
    await props.groups
      .removeGroup(id)
      .then(() => {
        props.groups?.clearGroup(id)
        props.groups?.setExpandedGroups((previous) => {
          const next = new Set(previous)
          next.delete(id)
          return next
        })
        if (props.selectedGroupID() === id) props.onSelectGroup("")
        setState("removal", undefined)
        tracker.interaction({ module: "studio", name: "remove-group" })
        showToast({ title: "已移除分组" })
      })
      .catch(fail)
    setState("busy", false)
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
            onClick={() => nameGroup()}
          >
            <StudioBoardIcon name="plus" size={13} />
          </button>
        </Show>
      </div>
      <Show when={!props.collapsed}>
        <div
          class="studio-sidebar-rows"
          onClick={(event) => {
            if ((event.target as Element).closest("[data-session-id]")) props.onSelectGroup("")
          }}
        >
          <For each={groups()}>
            {(group) => (
              <div class="studio-sidebar-group" data-group-id={group.id}>
                <div
                  class="studio-sidebar-group-heading"
                  data-dragging={state.dragging === group.id}
                  data-drop-position={state.dragging && state.drop === group.id ? state.position : undefined}
                  draggable={true}
                  onDragStart={(event) => {
                    if ((event.target as Element).closest(".studio-sidebar-group-more")) {
                      event.preventDefault()
                      return
                    }
                    if (!event.dataTransfer) return
                    event.stopPropagation()
                    event.dataTransfer.effectAllowed = "move"
                    event.dataTransfer.setData("application/x-studio-group", group.id)
                    event.dataTransfer.setData("application/x-studio-group-mode", props.mode)
                    event.dataTransfer.setData("text/plain", group.id)
                    setState({ dragging: group.id, drop: "" })
                  }}
                  onDragEnd={() => setState({ dragging: "", drop: "" })}
                  data-selected={props.selectedGroupID() === group.id}
                  data-drag-over={!state.dragging && state.drop === group.id}
                  onDragOver={(event) => {
                    if (state.dragging) {
                      if (state.dragging === group.id) return
                      event.preventDefault()
                      if (event.dataTransfer) event.dataTransfer.dropEffect = "move"
                      const rect = event.currentTarget.getBoundingClientRect()
                      setState({
                        drop: group.id,
                        position: event.clientY < rect.top + rect.height / 2 ? "before" : "after",
                      })
                      return
                    }
                    if (!event.dataTransfer?.types.includes("application/x-session-id")) return
                    event.preventDefault()
                    event.dataTransfer.dropEffect = "move"
                    setState("drop", group.id)
                  }}
                  onDragLeave={(event) => {
                    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
                    if (state.drop === group.id) setState("drop", "")
                  }}
                  onDrop={(event) => {
                    const source = event.dataTransfer?.getData("application/x-studio-group")
                    if (source) {
                      event.preventDefault()
                      event.stopPropagation()
                      const rect = event.currentTarget.getBoundingClientRect()
                      const position = event.clientY < rect.top + rect.height / 2 ? "before" : "after"
                      setState({ dragging: "", drop: "" })
                      if (
                        source === group.id ||
                        event.dataTransfer?.getData("application/x-studio-group-mode") !== props.mode
                      )
                        return
                      if (!groups().some((item) => item.id === source)) return
                      void props.groups?.moveGroup(source, group.id, position).catch(fail)
                      return
                    }
                    if (!event.dataTransfer?.types.includes("application/x-session-id")) return
                    event.preventDefault()
                    event.stopPropagation()
                    setState("drop", "")
                    props.onDropGroup?.(group.id)
                  }}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    class="studio-sidebar-group-toggle"
                    aria-label={`${group.name}分组`}
                    aria-expanded={props.groups?.expandedGroups().has(group.id)}
                    aria-pressed={props.selectedGroupID() === group.id}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" && event.key !== " ") return
                      event.preventDefault()
                      event.currentTarget.click()
                    }}
                    onClick={() => {
                      const expanded = props.groups?.expandedGroups().has(group.id)
                      props.onSelectGroup(
                        expanded || members(group.id).some((session) => session.id === props.activeID())
                          ? ""
                          : group.id,
                      )
                      props.groups?.setExpandedGroups((previous) => {
                        const next = new Set(previous)
                        if (next.has(group.id)) {
                          next.delete(group.id)
                          return next
                        }
                        next.add(group.id)
                        return next
                      })
                    }}
                  >
                    <img
                      src={
                        props.selectedGroupID() === group.id
                          ? folderOpenedPng
                          : props.groups?.expandedGroups().has(group.id)
                            ? folderLinePng
                            : folderLineClosePng
                      }
                      class="studio-sidebar-group-icon"
                      alt=""
                      draggable={false}
                    />
                    <span>{group.name}</span>
                    <span
                      class="studio-sidebar-group-chevron"
                      classList={{ collapsed: !props.groups?.expandedGroups().has(group.id) }}
                    >
                      <StudioBoardIcon name="chevron" size={11} />
                    </span>
                  </div>
                  <DropdownMenu
                    onOpenChange={(open) => {
                      const group = state.pendingRemoval
                      if (open || !group) return
                      requestAnimationFrame(() => setState({ pendingRemoval: undefined, removal: group }))
                    }}
                  >
                    <DropdownMenu.Trigger class="studio-sidebar-group-more" aria-label={`${group.name}更多选项`}>
                      <StudioBoardIcon name="more" />
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content
                        class="studio-sidebar-group-menu"
                        onCloseAutoFocus={(event) => {
                          if (state.pendingRemoval || state.removal) event.preventDefault()
                        }}
                      >
                        <DropdownMenu.Item onSelect={() => props.onNewInGroup?.(props.mode, group.id)}>
                          <StudioBoardIcon name="plus" />
                          新建{label()}
                        </DropdownMenu.Item>
                        <DropdownMenu.Item onSelect={() => nameGroup(group)}>
                          <StudioBoardIcon name="edit" />
                          重命名
                        </DropdownMenu.Item>
                        <DropdownMenu.Item onSelect={() => setState("pendingRemoval", group)}>
                          <StudioBoardIcon name="trash" />
                          移除{label()}分组
                        </DropdownMenu.Item>
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu>
                </div>
                <Show when={props.groups?.expandedGroups().has(group.id)}>
                  <div class="studio-sidebar-group-rows">
                    <Show
                      when={members(group.id).length}
                      fallback={
                        <div
                          class="studio-sidebar-group-empty"
                          onDragOver={(event) => {
                            if (!event.dataTransfer?.types.includes("application/x-session-id")) return
                            event.preventDefault()
                            event.dataTransfer.dropEffect = "move"
                          }}
                          onDrop={(event) => {
                            if (event.dataTransfer?.types.includes("application/x-studio-group")) return
                            event.preventDefault()
                            props.onDropGroup?.(group.id)
                          }}
                        >
                          暂无{label()}
                        </div>
                      }
                    >
                      {props.renderList(members(group.id), group.id)}
                    </Show>
                  </div>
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
      <Show when={state.removal}>
        <Portal>
          <StudioDialogRemoveGroup
            mode={props.mode}
            busy={state.busy}
            onCancel={() => {
              if (!state.busy) setState("removal", undefined)
            }}
            onConfirm={() => void remove()}
          />
        </Portal>
      </Show>
    </section>
  )
}
