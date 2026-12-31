import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js"
import type { JSX } from "solid-js"
import { createStore, produce } from "solid-js/store"
import { useNavigate, useParams } from "@solidjs/router"
import type { Session } from "@opencode-ai/sdk/v2/client"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { Icon } from "@opencode-ai/ui/icon"
import { Spinner } from "@opencode-ai/ui/spinner"
import { InlineInput } from "@opencode-ai/ui/inline-input"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { showToast } from "@opencode-ai/ui/toast"
import { useSync } from "@/context/sync"
import { useSDK } from "@/context/sdk"
import { INSIGHT_AGENT } from "@/constants/agent"
import { sessionTitle } from "@/utils/session-title"
import { tracker } from "@/utils/tracker"
import { pickNextSession, sessionErrorMessage, sortedActiveSessions } from "@/utils/session-delete"
import { useSessionDelete } from "@/hooks/use-session-delete"
import { useSessionPin, peekRecentPositionBeforePin, orderRecentIds, recentAnchor, reinsertRecent } from "@/hooks/use-session-pin"
import { useScheduleSessions } from "@/hooks/use-schedule-sessions"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { useSettings } from "@/context/settings"
import { DialogDeleteSession } from "@/components/dialog-delete-session"
import { DialogCreateGroup } from "@/components/dialog-create-group"
import { SessionContextMenu } from "@/components/session-context-menu"
import { ScheduleCreateDialog } from "@/components/schedule-create-dialog"
import { IconScheduleAlarm } from "@/components/schedule-icons"
import { useMakeGroupsContext } from "@/context/make-groups"
import { ContextUsageTrigger } from "@/components/context-usage-trigger"
import { DialogSessionInsights } from "./session-insights"
import { isRuntimeSession } from "@/utils/runtime-capability"

/**
 * ConversationHeader —— Insight 对话面板顶部的会话标题栏
 *
 * 上游已实现:✓ —— 参照 opencode 原生 packages/app/src/pages/session/message-timeline.tsx
 * 的标题 header（showHeader / childTitle / 双击改名 / dot-grid 菜单 / DialogDeleteSession）。
 * Insight 是单层用研会话，无父子/subagent/share/archive，故精简为：
 *   标题 + busy spinner + 双击改名(session.update) + dot-grid 菜单(重命名 / 删除)。
 *
 * 数据层复用 sync（sync.session.get / sync.set）+ useSDK（带 directory 的 sdk.client）。
 * 视觉走 insight 的 --octo token，保持页面自包含。
 */

export function ConversationHeader(
  props: {
    sidebarToggle?: JSX.Element
    panelToggle?: JSX.Element
    terminalToggle?: JSX.Element
    context?: {
      tokens: number | undefined
      limit?: number
      usage: number | undefined
      disabled: boolean
      onCompact: () => void
    }
  } = {},
) {
  const params = useParams<{ id?: string }>()
  const navigate = useNavigate()
  const sync = useSync()
  const sdk = useSDK()
  const dialog = useDialog()
  const layout = useLayout()
  const settings = useSettings()
  const language = useLanguage()
  const removeSession = useSessionDelete()

  const sessionID = () => params.id
  const info = createMemo(() => {
    const id = sessionID()
    if (!id) return
    return sync.session.get(id)
  })
  // 当前会话的定时任务:run.session_id → task 映射(任务删除后映射失效,按钮随之消失)
  const { bySession: scheduleTaskBySession } = useScheduleSessions(() => sdk.directory || undefined)
  const scheduleTask = createMemo(() => (sessionID() ? scheduleTaskBySession().get(sessionID()!) : undefined))
  const titleValue = createMemo(() => info()?.title)
  // 占位标题（"New session - <iso>"）尚未由 LLM 生成真标题，展示为「新会话」
  const realTitle = createMemo(() => {
    const v = titleValue()
    if (!v || /^New session/.test(v)) return ""
    return sessionTitle(v) ?? ""
  })
  const displayTitle = createMemo(() => realTitle() || language.t("session.header.newSession"))
  const busy = createMemo(() => {
    const id = sessionID()
    if (!id) return false
    return sync.data.session_status[id]?.type === "busy"
  })

  const [progress, setProgress] = createStore({ visible: false })
  const working = createMemo(() => {
    const id = sessionID()
    const status = id ? sync.data.session_status[id]?.type : undefined
    return status === "busy" || status === "retry"
  })
  createEffect(() => {
    if (working()) {
      setProgress("visible", true)
      return
    }
    const timer = setTimeout(() => setProgress("visible", false), 260)
    onCleanup(() => clearTimeout(timer))
  })

  const [title, setTitle] = createStore({ draft: "", editing: false, menuOpen: false })
  const [pending, setPending] = createSignal(false)
  let titleRef: HTMLInputElement | undefined

  const openTitleEditor = () => {
    if (!sessionID()) return
    setTitle({ editing: true, draft: realTitle() })
    requestAnimationFrame(() => {
      titleRef?.focus()
      titleRef?.select()
    })
  }

  const closeTitleEditor = () => {
    if (pending()) return
    setTitle("editing", false)
  }

  const saveTitleEditor = async () => {
    const id = sessionID()
    if (!id || pending()) return

    const next = title.draft.trim()
    if (!next || next === realTitle()) {
      setTitle("editing", false)
      return
    }

    setPending(true)
    try {
      await sdk.client.session.update({ sessionID: id, title: next })
      tracker.interaction({ module: "insight", name: "session-rename", extend: JSON.stringify({ entry: "header" }) })
      sync.set(
        produce((draft) => {
          const index = draft.session.findIndex((s) => s.id === id)
          if (index !== -1) draft.session[index].title = next
        }),
      )
      setTitle("editing", false)
    } catch (err) {
      showToast({
        title: language.t("session.header.renameFailed"),
        description: sessionErrorMessage(err, language.t("common.requestFailed")),
      })
    } finally {
      setPending(false)
    }
  }

  const deleteSession = async (id: string) => {
    const listResult = await sdk.client.session.list({ directory: sdk.directory })
    const sessions = sortedActiveSessions((listResult.data ?? []) as Session[], INSIGHT_AGENT)
    const nextSession = pickNextSession(sessions, id)

    const ok = await removeSession(sdk.client, id)
    if (!ok) return
    sync.set("deleted", id, true)

    tracker.interaction({ module: "insight", name: "session-delete", extend: JSON.stringify({ entry: "header" }) })
    sync.set(
      produce((draft) => {
        const i = draft.session.findIndex((s) => s.id === id)
        if (i !== -1) draft.session.splice(i, 1)
      }),
    )
    if (layout.lastSessionPerTab.cowork()?.id === id) layout.lastSessionPerTab.clearCowork()
    if (params.id === id) navigate(nextSession ? `/insight/${nextSession.id}` : "/insight")
  }

  // ── 会话区三点菜单（与左侧栏 session 右键菜单一致）──
  const groupsCtx = useMakeGroupsContext()
  const [menuPos, setMenuPos] = createSignal({ x: 0, y: 0 })
  const [menuTriggerEl, setMenuTriggerEl] = createSignal<HTMLElement | undefined>(undefined)

  const menuHasMessages = () => {
    const s = info()
    return !!s && s.time.updated > s.time.created
  }

  function closeMenu() {
    setTitle("menuOpen", false)
  }

  const { togglePin: togglePinSession } = useSessionPin()

  /** 置顶/取消置顶当前会话，逻辑与左侧栏 togglePin 一致（update + reorder） */
  async function togglePinCurrent(session: Session) {
    const newPinned = !session.pinned
    const isGrouped = (id: string) => !!groupsCtx?.mapping[id]
    const recentIds = () => orderRecentIds(sync.data.session.filter((s) => s.agent === INSIGHT_AGENT), isGrouped)
    // Remember where it sits in "最近" so unpin can drop it back: sort_order
    // alone can't pin the slot because sessions sharing sort_order 0 are then
    // ordered by the activity time that pin/unpin itself bumps.
    const anchor = recentAnchor(recentIds(), session.id)
    const remembered = peekRecentPositionBeforePin(session.id)
    const restore = remembered?.order ?? 0
    await togglePinSession(
      session.id,
      newPinned,
      sdk.directory,
      newPinned
        ? { rememberRecentOrder: Number(session.sort_order), rememberNextId: anchor.nextId, rememberAtEnd: anchor.atEnd }
        : { restoreRecentOrder: restore },
    )
    const ids = newPinned ? undefined : reinsertRecent(recentIds(), session.id, remembered ?? { atEnd: false })
    sync.set(
      produce((draft) => {
        if (ids) ids.forEach((id, i) => {
          const idx = draft.session.findIndex((s) => s.id === id)
          if (idx >= 0) draft.session[idx].sort_order = i
        })
        const index = draft.session.findIndex((s) => s.id === session.id)
        if (index === -1) return
        draft.session[index].pinned = newPinned
        draft.session[index].sort_order = ids ? ids.indexOf(session.id) : newPinned ? -1 : restore
      }),
    )
    if (ids) {
      try {
        await sdk.client.session.reorder({ ids, directory: sdk.directory })
      } catch (err) {
        console.error("[insight] restore unpinned session position failed", { id: session.id, error: String(err) })
      }
    }
  }

  function handleMenuRename() {
    closeMenu()
    openTitleEditor()
  }

  function handleMenuTogglePin(session: Session) {
    closeMenu()
    tracker.interaction({ module: "insight", name: session.pinned ? "unpin-session" : "pin-session" })
    void togglePinCurrent(session)
  }

  function handleMenuDelete(session: Session) {
    closeMenu()
    dialog.show(() => <DialogDeleteSession name={sessionTitle(info()?.title) ?? language.t("command.session.new")} onDelete={() => deleteSession(session.id)} />)
  }

  function handleMenuMoveToGroup(session: Session, groupId: string) {
    closeMenu()
    tracker.interaction({ module: "insight", name: "move-session-to-group" })
    if (session.pinned) void togglePinCurrent(session)
    void groupsCtx?.moveSessionToGroup(session.id, groupId)
    groupsCtx?.expandGroup(groupId)
  }

  function handleMenuRemoveFromGroup(session: Session) {
    closeMenu()
    tracker.interaction({ module: "insight", name: "remove-session-from-group" })
    void groupsCtx?.removeSessionFromGroup(session.id)
  }

  function handleMenuCreateGroupForSession(session: Session) {
    closeMenu()
    if (session.pinned) void togglePinCurrent(session)
    dialog.show(() => (
      <DialogCreateGroup
        existingNames={groupsCtx?.groups.map(g => g.name) ?? []}
      onCreate={async (name) => {
        tracker.interaction({ module: "insight", name: "create-group-for-session" })
        const id = await groupsCtx?.addGroup(name)
        if (id) {
          await groupsCtx?.moveSessionToGroup(session.id, id)
          groupsCtx?.expandGroup(id)
        }
      }}
      />
    ))
  }

  // 闹钟入口:定时执行会话的头部按钮,打开当前任务的查看/编辑弹窗(hook 监听
  // schedule.* 事件,保存后任务数据自动刷新)
  function openScheduleTaskDialog() {
    const task = scheduleTask()
    if (!task) return
    tracker.interaction({ module: "insight", name: "schedule-task-edit-open", extend: JSON.stringify({ entry: "header" }) })
    dialog.show(() => <ScheduleCreateDialog directory={sdk.directory} task={task} onSaved={() => {}} />)
  }

  return (
    <Show when={sessionID()}>
      {(id) => (
        <div
          class="relative shrink-0 h-12 flex items-center justify-between gap-2 px-4"
          style={{ "border-bottom": "1px solid var(--octo-border-default, #E5E7EB)" }}
        >
          <Show when={progress.visible && settings.general.showSessionProgressBar()}>
            <div class="insight-session-progress" data-state={working() ? "showing" : "hiding"} aria-hidden="true">
              <div class="insight-session-progress-bar" />
            </div>
          </Show>
          <div class="flex items-center gap-2 min-w-0 flex-1">
            {props.sidebarToggle}
            <Show when={busy()}>
              <Spinner class="size-4 shrink-0" style={{ color: "var(--octo-brand, #0067D1)" }} />
            </Show>
            <Show
              when={title.editing}
              fallback={
                <h1
                  class="text-[14px] font-bold truncate min-w-0 cursor-default"
                  style={{ color: "var(--octo-text-primary, #191919)" }}
                  title={displayTitle()}
                  onDblClick={openTitleEditor}
                >
                  {displayTitle()}
                </h1>
              }
            >
              <InlineInput
                ref={(el: HTMLInputElement) => {
                  titleRef = el
                }}
                value={title.draft}
                maxlength={1000}
                disabled={pending()}
                class="text-[14px] font-bold grow min-w-0 rounded-[6px] pl-1 -ml-1"
                onInput={(event) => setTitle("draft", event.currentTarget.value)}
                onKeyDown={(event) => {
                  event.stopPropagation()
                  if (event.key === "Enter") {
                    event.preventDefault()
                    void saveTitleEditor()
                    return
                  }
                  if (event.key === "Escape") {
                    event.preventDefault()
                    closeTitleEditor()
                  }
                }}
                onBlur={() => void saveTitleEditor()}
              />
            </Show>
            <Show when={!title.editing && props.context}>
              {(context) => (
                <ContextUsageTrigger {...context()} locale={language.intl()} />
              )}
            </Show>
          </div>

          <Show when={scheduleTask()}>
            <button
              type="button"
              class="flex items-center justify-center size-6 rounded-md shrink-0 cursor-pointer transition-colors hover:bg-black/5 active:bg-black/10"
              style={{ color: "var(--octo-text-secondary)" }}
              title={language.t("session.schedule.title")}
              aria-label={language.t("session.schedule.view")}
              onClick={openScheduleTaskDialog}
            >
              <IconScheduleAlarm size={16} />
            </button>
          </Show>
          <Show when={info() && isRuntimeSession(info())}>
            <button
              type="button"
              class="flex items-center justify-center size-6 rounded-md shrink-0 cursor-pointer transition-colors hover:bg-black/5 active:bg-black/10"
              style={{ color: "var(--octo-text-secondary)" }}
              title={language.t("session.insights.entry.title")}
              aria-label={language.t("session.insights.entry.label")}
              onClick={() => {
                const id = sessionID()
                if (!id) return
                tracker.interaction({ module: "insight", name: "session-insights-open", extend: JSON.stringify({ entry: "header" }) })
                dialog.show(() => <DialogSessionInsights sessionID={id} />)
              }}
            >
              <Icon name="info-circle" class="size-4" />
            </button>
          </Show>
          <IconButton
            type="button"
            icon="ellipsis"
            variant="ghost"
            class="size-6 rounded-md shrink-0 cursor-pointer"
            aria-label={language.t("session.header.moreActions")}
            onClick={(e) => {
              setMenuTriggerEl(e.currentTarget as HTMLElement)
              setMenuPos({ x: e.clientX, y: e.clientY })
              setTitle("menuOpen", !title.menuOpen)
            }}
          />
          <Show when={scheduleTask()}>
            <button
              type="button"
              class="flex items-center justify-center size-6 rounded-md shrink-0 cursor-pointer transition-colors hover:bg-black/5 active:bg-black/10"
              style={{ color: "var(--octo-text-secondary)" }}
              title="定时任务"
              aria-label="查看定时任务"
              onClick={openScheduleTaskDialog}
            >
              <IconScheduleAlarm size={16} />
            </button>
          </Show>
          <SessionContextMenu
            show={title.menuOpen && !!info()}
            x={menuPos().x}
            y={menuPos().y}
            triggerEl={menuTriggerEl}
            session={info() ?? null}
            hasMessages={menuHasMessages()}
            groups={groupsCtx?.groups}
            sessionGroupMapping={groupsCtx?.mapping}
            trackerModule="insight"
            onClose={closeMenu}
            onRename={handleMenuRename}
            onTogglePin={handleMenuTogglePin}
            onDelete={handleMenuDelete}
            onMoveToGroup={handleMenuMoveToGroup}
            onRemoveFromGroup={handleMenuRemoveFromGroup}
            onCreateGroupForSession={handleMenuCreateGroupForSession}
          />

          {props.terminalToggle}
          {props.panelToggle}
        </div>
      )}
    </Show>
  )
}
