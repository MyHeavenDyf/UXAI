import { createStore } from "solid-js/store"
import { AgentSidebar, type AgentSidebarProps, type RecentSectionApi } from "@/components/agent-sidebar"
import { StudioSidebarPane } from "./studio-sidebar-pane"
import { useMakeGroupsContext, setPendingGroup, clearPendingGroup } from "@/context/make-groups"
import { showToast } from "@opencode-ai/ui/toast"
import "./studio-sidebar.css"
import type { Session } from "@opencode-ai/sdk/v2/client"
import { createEffect, createMemo, on, onCleanup, onMount, Show, type JSX } from "solid-js"
import { useLocation, useNavigate } from "@solidjs/router"
import { Spinner } from "@opencode-ai/ui/spinner"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { tracker } from "@/utils/tracker"
import { decode64 } from "@/utils/base64"
import type { ThumbnailMap } from "./session-thumbnail"
import { StudioSessionThumbnail } from "./studio-session-thumbnail"
import { resolveStudioThumbnailUrl } from "./studio-media"
import { boardErrorMessage } from "./board/studio-board-api"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { showStudioGroupDialog } from "./studio-group-dialog"
import { navigateAfterStudioSessionDelete } from "./studio-session-delete"

const PAGE_SIZE = 30

export type StudioSidebarProps = {
  directory: string
  routeSlug: string
  historyActive?: boolean
  onOpenHistory?: () => void
  onOpenAll?: (mode: "conversation" | "board") => void
  onNewBoard?: (groupID?: string) => void
  onNewConversation: () => void
  toggleDrawer?: () => void
  thumbnails?: ThumbnailMap
  thumbnailsLoading?: boolean
  onLoadThumbnails?: (sessions: Session[]) => void
  onSessionDeleted?: (session: Session) => void
}

export function studioSidebarPolicy(scope: {
  url: () => string
  directory: () => string
  groupMode?: (id: string) => "conversation" | "board" | undefined
  onSessionDeleted?: (session: Session) => void
}) {
  return {
    canMoveSession: (source, target, destination) => {
      const group = target.type === "group" ? target.groupId : target.type === "session" ? target.groupId : undefined
      const mode = group && scope.groupMode?.(group)
      if (mode && mode !== (source.studio_mode ?? "conversation")) return false
      if (target.type !== "session" || target.section !== "recent" || !destination) return true
      return (source.studio_mode ?? "conversation") === (destination.studio_mode ?? "conversation")
    },
    retainSessionOnRefresh: (session) =>
      session.agent === "octo_studio" && session.studio_mode === "board" && session.directory === scope.directory(),
    onSessionDeleted: (session) => {
      if (session.agent !== "octo_studio") return
      localStorage.removeItem(`studio.board.backup:${scope.url()}:${session.directory}:${session.id}`)
      scope.onSessionDeleted?.(session)
    },
  } satisfies Pick<AgentSidebarProps, "canMoveSession" | "retainSessionOnRefresh" | "onSessionDeleted">
}

/**
 * Studio v2 侧栏：共享会话操作和分组数据，按对话/画布分为独立滚动区域。
 * 缩略图使用 20px 封面，空画布保留虚线点阵占位。
 */
export function StudioSidebar(props: StudioSidebarProps): JSX.Element {
  const globalSDK = useGlobalSDK()
  const globalSync = useGlobalSync()
  const language = useLanguage()
  const layout = useLayout()
  const navigate = useNavigate()
  const location = useLocation()
  const groups = useMakeGroupsContext()
  const dialog = useDialog()
  const [selection, setSelection] = createStore({ group: "" })
  let sessions: Session[] = []
  const activeID = () => location.pathname.match(/\/studio\/([^/?]+)/)?.[1]
  createEffect(on(() => [activeID(), props.directory], () => setSelection("group", ""), { defer: true }))

  const fetchSessionPage = async (dir: string, cursor?: string) => {
    const client = globalSDK.createClient({ directory: dir })
    const result = await client.experimental.session.list(
      {
        directory: dir,
        limit: PAGE_SIZE,
        cursor,
        agent: "octo_studio",
        studio_mode: "conversation",
        roots: true,
        // 按侧栏「最近」显示顺序分页(sort_order 优先、time 次之)，否则后续页
        // 会含 sort_order 更小的会话，追加后被 recentSessions 重排到已显示条目
        // 之上，把列表第一条顶下去。
        order: "sort_order",
      },
      { throwOnError: true },
    )
    const sessions = (result.data ?? []) as Session[]
    const next = result.response.headers.get("x-next-cursor")
    return { sessions, nextCursor: next ?? undefined }
  }

  const fetchPinnedSessions = async (dir: string) => {
    const client = globalSDK.createClient({ directory: dir })
    const result = await client.experimental.session.list(
      {
        directory: dir,
        pinned: true,
        agent: "octo_studio",
        roots: true,
      },
      { throwOnError: true },
    )
    return (result.data ?? []) as Session[]
  }

  const fetchGroupSessions = async (dir: string) => {
    const client = globalSDK.createClient({ directory: dir })
    const result = await client.experimental.session.list(
      {
        directory: dir,
        grouped: "true",
        agent: "octo_studio",
        roots: true,
        limit: 9999,
      },
      { throwOnError: true },
    )
    return (result.data ?? []) as Session[]
  }

  const fetchSessionById = async (dir: string, sessionID: string) => {
    const client = globalSDK.createClient({ directory: dir })
    const result = await client.session.get({ sessionID, directory: dir })
    return (result.data as Session | undefined) ?? null
  }

  const renderLeading = (session: Session): JSX.Element => {
    const entry = () => props.thumbnails?.[session.id]
    return (
      <div
        style={{
          width: "20px",
          height: "20px",
          "flex-shrink": "0",
          "border-radius": "5px",
          overflow: "hidden",
          background: "rgba(0,0,0,0.06)",
          display: "flex",
          "align-items": "center",
          "justify-content": "center",
        }}
      >
        <StudioSessionThumbnail
          entry={entry()}
          mediaURL={(value) => resolveStudioThumbnailUrl({ value, sdkUrl: globalSDK.url, directory: props.directory })}
          fallback={
            <Show
              when={props.thumbnailsLoading}
              fallback={
                <Show
                  when={session.studio_mode === "board"}
                  fallback={
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="rgba(0,0,0,0.2)"
                      stroke-width="2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    >
                      <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
                      <circle cx="9" cy="9" r="2" />
                      <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
                    </svg>
                  }
                >
                  <span title={language.t("studio.emptyCanvas")} class="studio-sidebar-empty-cover" />
                </Show>
              }
            >
              <Spinner class="size-3" />
            </Show>
          }
        />
      </div>
    )
  }

  return (
    <div class="studio-sidebar-v2">
      <AgentSidebar
        {...studioSidebarPolicy({
          url: () => globalSDK.url,
          directory: () => props.directory,
          onSessionDeleted: (session) => {
            props.onSessionDeleted?.(session)
            const directory = props.directory
            void navigateAfterStudioSessionDelete({
              session,
              client: globalSDK.createClient({ directory }),
              activeID: () => props.directory === directory ? activeID() : undefined,
              deleted: (id) => !!globalSync.child(directory, { bootstrap: false })[0].deleted?.[id],
              fallback: () => sessions,
              onError: (error) => showToast({ title: "加载对话失败", description: boardErrorMessage(error) }),
              openSession: (next) => {
                setSelection("group", "")
                clearPendingGroup("studio")
                navigate(`/${props.routeSlug}/studio/${next.id}`)
              },
              openEmpty: () => {
                setSelection("group", "")
                clearPendingGroup("studio")
                const decoded = decode64(props.routeSlug)
                if (decoded) layout.lastSessionPerTab.setStudio(decoded, "")
                props.onNewConversation()
              },
            })
          },
          groupMode: (id) => groups?.groups.find((group) => group.id === id)?.studio_mode,
        })}
        studioLayout
        activeSessionId={() => {
          const id = activeID()
          // Studio chooses the successor itself; suppress the shared mixed-mode deletion fallback.
          if (!id || selection.group || globalSync.child(props.directory, { bootstrap: false })[0].deleted?.[id]) return
          return id
        }}
        onSessionClick={() => setSelection("group", "")}
        groups={groups?.groups}
        sessionGroupMapping={groups?.mapping}
        onMoveToGroup={async (session, id) => {
          await groups?.moveSessionToGroup(session.id, id)
          groups?.expandGroup(id)
        }}
        onRemoveFromGroup={async (session) => {
          await groups?.removeSessionFromGroup(session.id)
          showToast({ title: language.t("studio.removedFromGroup") })
        }}
        onReorderGroupSessions={async (id, source, target, position) => {
          const ids = Object.entries(groups?.mapping ?? {})
            .filter(([, item]) => item.groupId === id)
            .sort((a, b) => a[1].position - b[1].position)
            .map(([session]) => session)
            .filter((session) => session !== source)
          const index = ids.indexOf(target)
          ids.splice(index < 0 ? ids.length : index + Number(position === "after"), 0, source)
          await groups?.reorderGroupSessions(id, ids)
        }}
        onCreateGroupForSession={(session) => {
          if (!groups) return
          showStudioGroupDialog({ dialog, groups, mode: session.studio_mode ?? "conversation", sessionID: session.id })
        }}
        loadMoreMode="manual"
        directory={props.directory}
        agentFilter="octo_studio"
        showFirstPageEarly
        fetchSessionPage={fetchSessionPage}
        fetchPinnedSessions={fetchPinnedSessions}
        fetchGroupSessions={fetchGroupSessions}
        fetchSessionById={fetchSessionById}
        buildSessionRoute={(s: Session) => `/${props.routeSlug}/studio/${s.id}`}
        // 带 ?hint 跳过页面的 last-session 恢复 effect：分组右键「新建对话」经
        // GroupedSidebar.handleNewSessionInGroup 直接 navigate(buildNewRoute())，
        // 不带 hint 会被恢复到上一个会话，pendingGroup 滞留并误归组后续新会话。
        // 顶部「新建对话」按钮走 onNewSession 返回 false，不会用到该路由。
        buildNewRoute={() => `/${props.routeSlug}/studio?hint=${Date.now()}`}
        buildDeleteFallback={() => {
          const decoded = decode64(props.routeSlug)
          if (decoded) layout.lastSessionPerTab.setStudio(decoded, "")
          return `/${props.routeSlug}/studio?hint=${Date.now()}`
        }}
        renderRecent={(api) => (
          <StudioSessionSections
            api={api}
            activeID={activeID}
            selectedGroupID={() => selection.group}
            onSelectGroup={(id) => setSelection("group", id)}
            directory={props.directory}
            sdk={globalSDK}
            groups={groups}
            onOpenAll={props.onOpenAll}
            onNewInGroup={(mode, id) => {
              if (mode === "board") props.onNewBoard?.(id)
              if (mode === "conversation") {
                props.onNewConversation()
                setPendingGroup("studio", id, props.directory)
              }
              groups?.expandGroup(id)
            }}
          />
        )}
        sectionTitle={language.t("sidebar.recent")}
        trackerModule="studio"
        showProjectInfo={false}
        showBottomNav={false}
        inlineBeforeSection
        renderLeading={renderLeading}
        newButtonSuffix={() => (
          <Show when={typeof props.toggleDrawer === "function"}>
            <button
              type="button"
              class="flex items-center justify-center rounded-lg transition-colors hover:bg-[rgba(25,25,25,0.06)] shrink-0"
              style={{ width: "36px", height: "36px" }}
              onClick={(e) => {
                e.stopPropagation()
                tracker.interaction({ module: "studio", name: "history-drawer-toggle" })
                props.toggleDrawer!()
              }}
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="12"
                height="15"
                viewBox="0 0 12 15"
                fill="none"
                class="shrink-0"
              >
                <rect x="0.5" y="0.5" width="11" height="14" rx="2" stroke="#000000" />
                <line x1="2.67" y1="0.5" x2="2.67" y2="14.5" stroke="#000000" />
              </svg>
            </button>
          </Show>
        )}
        headerExtra={() => (
          <button
            type="button"
            class="relative flex items-center gap-3 w-full rounded-lg text-left transition-colors"
            classList={{
              "bg-[rgba(10,89,247,0.08)]": props.historyActive,
              "hover:bg-surface-base-hover": !props.historyActive,
            }}
            style={{
              height: "36px",
              padding: "0 12px",
              color: props.historyActive ? "#0A59F7" : "#191919",
              "font-size": "12px",
              "line-height": "20px",
            }}
            onClick={() => {
              tracker.interaction({ module: "studio", name: "history-open" })
              if (props.onOpenHistory) props.onOpenHistory()
              else navigate(`/${props.routeSlug}/studio?history=1`)
            }}
          >
            <img
              src={props.historyActive ? "/studio/studio_panels_active.png" : "/studio/studio_panels.png"}
              alt=""
              style={{ width: "20px", height: "20px", "flex-shrink": "0" }}
            />
            <span>{language.t("sidebar.history.title")}</span>
            <Show when={props.historyActive}>
              <span
                class="absolute rounded-full pointer-events-none"
                style={{
                  right: "4px",
                  top: "50%",
                  transform: "translateY(-50%)",
                  width: "4px",
                  height: "28px",
                  background: "#0A59F7",
                }}
              />
            </Show>
          </button>
        )}
        onNewSession={() => {
          clearPendingGroup("studio")
          props.onNewConversation()
          return false
        }}
        onSessionsChange={(items) => {
          sessions = items
          props.onLoadThumbnails?.(items)
        }}
      />
    </div>
  )
}

export function StudioSessionSections(props: {
  api: RecentSectionApi
  activeID?: () => string | undefined
  selectedGroupID?: () => string
  onSelectGroup?: (id: string) => void
  groups?: ReturnType<typeof useMakeGroupsContext>
  onOpenAll?: (mode: "conversation" | "board") => void
  onNewInGroup?: (mode: "conversation" | "board", groupID: string) => void
  directory: string
  sdk: Pick<ReturnType<typeof useGlobalSDK>, "url" | "createClient">
}) {
  const language = useLanguage()
  const [state, setState] = createStore({
    height: 469,
    split: 230,
    dragging: false,
    selectedGroup: "",
    conversation: false,
    board: false,
    cursor: undefined as string | undefined,
    loading: false,
    loaded: false,
    error: "",
  })
  const key = () => `studio.sections:${props.sdk.url}:${props.directory}`
  let container!: HTMLDivElement
  const sessions = () => props.api.allSessions?.() ?? props.api.sessions()
  const activeID = () => props.activeID ? props.activeID() : props.api.activeID()
  const selectedGroupID = () => props.selectedGroupID ? props.selectedGroupID() : state.selectedGroup
  const selectGroup = (id: string) => {
    setState("selectedGroup", id)
    props.onSelectGroup?.(id)
  }
  const minimum = () => Math.min(128, Math.max(30, (state.height - 9) / 2))
  const split = () => Math.max(minimum(), Math.min(state.height - minimum() - 9, state.split))
  onMount(() => {
    const observer = new ResizeObserver(() => setState("height", container.clientHeight || 469))
    observer.observe(container)
    onCleanup(() => observer.disconnect())
  })
  let token = 0
  createEffect(
    on(
      () => [props.sdk.url, props.directory],
      () => {
        token++
        const saved = {
          conversation: localStorage.getItem(`${key()}:conversation`) === "true",
          board: localStorage.getItem(`${key()}:board`) === "true",
        }
        setState({
          selectedGroup: "",
          split: Number(localStorage.getItem(`${key()}:split`)) || 230,
          conversation: saved.conversation === true,
          board: saved.board === true,
          cursor: undefined,
          loading: false,
          loaded: false,
          error: "",
        })
        selectGroup("")
        void loadBoards()
      },
    ),
  )
  async function loadBoards() {
    if (state.loading || !props.directory || (state.loaded && state.cursor === undefined)) return
    const current = ++token
    setState({ loading: true, error: "" })
    await props.sdk
      .createClient({ directory: props.directory })
      .experimental.session.list(
        {
          directory: props.directory,
          agent: "octo_studio",
          roots: true,
          studio_mode: "board",
          order: "sort_order",
          limit: 30,
          cursor: state.cursor,
        },
        { throwOnError: true },
      )
      .then((response) => {
        if (current !== token) return
        props.api.append(response.data ?? [])
        setState({ cursor: response.response.headers.get("x-next-cursor") ?? undefined, loaded: true })
      })
      .catch((error: unknown) => {
        if (current !== token) return
        setState("error", boardErrorMessage(error, language.t("studio.boardListFailed")))
      })
    if (current === token) setState("loading", false)
  }
  const toggle = (kind: "conversation" | "board") => {
    setState(kind, (collapsed) => !collapsed)
    localStorage.setItem(`${key()}:${kind}`, String(state[kind]))
  }
  const activeKey = createMemo(() => {
    const active = sessions().find((session) => session.id === activeID())
    return active ? `${active.id}:${active.studio_mode ?? "conversation"}` : ""
  })
  createEffect(
    on(activeKey, () => {
      const active = sessions().find((session) => session.id === activeID())
      if (active) setState(active.studio_mode === "board" ? "board" : "conversation", false)
    }),
  )
  onCleanup(() => {
    token++
  })
  return (
    <div ref={container} class="studio-sidebar-sections">
      <StudioSidebarPane
        mode="conversation"
        collapsed={state.conversation}
        onToggle={() => toggle("conversation")}
        sessions={sessions().filter((session) => session.studio_mode !== "board")}
        groups={props.groups}
        activeID={activeID}
        selectedGroupID={selectedGroupID}
        onSelectGroup={selectGroup}
        renderList={props.api.renderList}
        onDropGroup={props.api.dropGroup}
        onNewInGroup={props.onNewInGroup}
        onOpenAll={props.onOpenAll ? () => props.onOpenAll!("conversation") : undefined}
        style={{ flex: state.conversation ? "0 0 30px" : state.board ? "1 1 0" : `0 0 ${split()}px` }}
        footer={
          <Show when={props.api.hasMore()}>
            <button
              type="button"
              class="studio-sidebar-load-more"
              disabled={props.api.loading()}
              onClick={props.api.loadMore}
            >
              {props.api.loading()
                ? language.t("sidebar.loadingMore")
                : language.t("studio.loadMoreConversations")}
            </button>
          </Show>
        }
      />
      <Show when={!state.conversation && !state.board} fallback={<div class="studio-sidebar-divider" />}>
        <div
          class="studio-sidebar-split"
          role="separator"
          aria-label={language.t("studio.resizeAria")}
          aria-orientation="horizontal"
          aria-valuemin={Math.round(minimum())}
          aria-valuemax={Math.round(state.height - minimum() - 9)}
          aria-valuenow={Math.round(split())}
          tabIndex={0}
          data-dragging={state.dragging}
          onKeyDown={(event) => {
            if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return
            event.preventDefault()
            const next =
              event.key === "Home"
                ? minimum()
                : event.key === "End"
                  ? state.height - minimum() - 9
                  : split() + (event.key === "ArrowUp" ? -20 : 20)
            setState("split", Math.max(minimum(), Math.min(state.height - minimum() - 9, next)))
            localStorage.setItem(`${key()}:split`, String(state.split))
          }}
          onPointerDown={(event) => {
            if (event.button !== 0) return
            event.preventDefault()
            const element = event.currentTarget
            const start = { y: event.clientY, height: split() }
            element.setPointerCapture(event.pointerId)
            setState("dragging", true)
            const move = (next: PointerEvent) =>
              setState(
                "split",
                Math.max(minimum(), Math.min(state.height - minimum() - 9, start.height + next.clientY - start.y)),
              )
            const end = () => {
              setState("dragging", false)
              localStorage.setItem(`${key()}:split`, String(state.split))
              element.removeEventListener("pointermove", move)
              element.removeEventListener("lostpointercapture", end)
            }
            element.addEventListener("pointermove", move)
            element.addEventListener("lostpointercapture", end, { once: true })
          }}
        />
      </Show>
      <StudioSidebarPane
        mode="board"
        collapsed={state.board}
        onToggle={() => toggle("board")}
        sessions={sessions().filter((session) => session.studio_mode === "board")}
        groups={props.groups}
        activeID={activeID}
        selectedGroupID={selectedGroupID}
        onSelectGroup={selectGroup}
        renderList={props.api.renderList}
        onDropGroup={props.api.dropGroup}
        onNewInGroup={props.onNewInGroup}
        onOpenAll={props.onOpenAll ? () => props.onOpenAll!("board") : undefined}
        style={{ flex: state.board ? "0 0 30px" : "1 1 0" }}
        footer={
          <>
            <Show when={state.error}>
              <div role="status" class="text-xs p-2">
                {state.error}
                <button type="button" onClick={() => void loadBoards()}>
                  {language.t("studio.retry")}
                </button>
              </div>
            </Show>
            <Show when={state.cursor || state.loading}>
              <button
                type="button"
                class="studio-sidebar-load-more"
                disabled={state.loading}
                onClick={() => void loadBoards()}
              >
                {state.loading
                  ? language.t("sidebar.loadingMore")
                  : language.t("studio.loadMoreBoards")}
              </button>
            </Show>
          </>
        }
      />
    </div>
  )
}
