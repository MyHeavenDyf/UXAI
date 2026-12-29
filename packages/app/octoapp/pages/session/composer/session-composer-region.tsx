import { Show, createEffect, createMemo, createSignal, onCleanup, on } from "solid-js"
import { createStore } from "solid-js/store"
import { useNavigate, useSearchParams } from "@solidjs/router"
import { useSpring } from "@opencode-ai/ui/motion-spring"
import { PromptInput } from "@/components/prompt-input"
import { useLanguage } from "@/context/language"
import { useGlobalSidebar } from "@/context/global-sidebar"
import { usePrompt } from "@/context/prompt"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { getSessionHandoff, setSessionHandoff } from "@/pages/session/handoff"
import { useSessionKey } from "@/pages/session/session-layout"
import { SessionPermissionDock } from "@/pages/session/composer/session-permission-dock"
import { PermissionWaitingNotice } from "@/components/permission-dialog"
import { SessionQuestionDock } from "@/pages/session/composer/session-question-dock"
import { SessionFollowupDock } from "@/pages/session/composer/session-followup-dock"
import { QueueBanner } from "@/components/queue-banner"
import { SessionRevertDock } from "@/pages/session/composer/session-revert-dock"
import type { SessionComposerState } from "@/pages/session/composer/session-composer-state"
import { SessionTodoDock } from "@/pages/session/composer/session-todo-dock"
import type { FollowupDraft } from "@/components/prompt-input/submit"
import { createResizeObserver } from "@solid-primitives/resize-observer"

export function SessionComposerRegion(props: {
  state: SessionComposerState
  ready: boolean
  centered: boolean
  inputRef: (el: HTMLDivElement) => void
  newSessionWorktree: string
  onNewSessionWorktreeReset: () => void
  onSubmit: () => void
  onResponseSubmit: () => void
  disableAtMention?: boolean
  followup?: {
    queue: () => boolean
    items: { id: string; text: string }[]
    sending?: string
    edit?: { id: string; prompt: FollowupDraft["prompt"]; context: FollowupDraft["context"] }
    onQueue: (draft: FollowupDraft) => void
    onAbort: () => void
    onRemove: (index: number) => void
    onSend: (id: string) => void
    onEdit: (id: string) => void
    onEditLoaded: () => void
  }
  revert?: {
    items: { id: string; text: string }[]
    restoring?: string
    disabled?: boolean
    onRestore: (id: string) => void
  }
  setPromptDockRef: (el: HTMLDivElement) => void
}) {
  const navigate = useNavigate()
  const prompt = usePrompt()
  const language = useLanguage()
  const route = useSessionKey()
  const [searchParams, setSearchParams] = useSearchParams<{ hint?: string }>()
  const sync = useSync()
  const sdk = useSDK()
  const sidebar = useGlobalSidebar()

  const permissionContext = createMemo(() => {
    const request = props.state.permissionRequest()
    const target = request ? sync.data.session.find((item) => item.id === request.sessionID) : undefined
    const project = sidebar.projectByPath(sdk.directory)
    const projectLabel = project
      ? project.kind === "default"
        ? (project.displayName ?? "默认工作区")
        : (project.displayName ?? project.path.split(/[\\/]/).filter(Boolean).at(-1) ?? project.id)
      : sdk.directory
    return { task: target?.title ?? info()?.title, project: projectLabel, directory: sdk.directory }
  })

  const handoffPrompt = createMemo(() => getSessionHandoff(route.sessionKey())?.prompt)
  const info = createMemo(() => (route.params.id ? sync.session.get(route.params.id) : undefined))
  const parentID = createMemo(() => info()?.parentID)
  const child = createMemo(() => !!parentID())
  const showComposer = createMemo(() => !props.state.blocked() || child() || !!props.state.permissionRequest())

  const previewPrompt = () =>
    prompt
      .current()
      .map((part) => {
        if (part.type === "file") return `[file:${part.path}]`
        if (part.type === "agent") return `@${part.name}`
        if (part.type === "image") return `[image:${part.filename}]`
        return part.content
      })
      .join("")
      .trim()

  createEffect(() => {
    if (!prompt.ready()()) return
    setSessionHandoff(route.sessionKey(), { prompt: previewPrompt() })
  })

  const [store, setStore] = createStore({
    ready: false,
    height: 320,
    body: undefined as HTMLDivElement | undefined,
  })

  createEffect(
    on(
      [route.sessionKey, () => props.ready],
      ([key, ready]) => {
        setStore("ready", ready)
      },
    ),
  )

  const open = createMemo(() => store.ready && props.state.dock() && !props.state.closing())
  const progress = useSpring(() => (open() ? 1 : 0), { visualDuration: 0.3, bounce: 0 })
  const value = createMemo(() => Math.max(0, Math.min(1, progress())))
  const dock = createMemo(() => (store.ready && props.state.dock()) || value() > 0.001)
  const rolled = createMemo(() => (props.revert?.items.length ? props.revert : undefined))
  const lift = createMemo(() => (rolled() ? 18 : 36 * value()))
  const full = createMemo(() => Math.max(78, store.height))

  const openParent = () => {
    const id = parentID()
    if (!id) return
    navigate(`/${route.params.dir}/chat/${id}`)
  }

  createEffect(() => {
    const el = store.body
    if (!el) return
    const update = () => setStore("height", el.getBoundingClientRect().height)
    createResizeObserver(store.body, update)
    update()
  })

  const [bubbleVisible, setBubbleVisible] = createSignal(false)

  createEffect(() => {
    if (route.params.id || prompt.dirty() || !searchParams.hint) {
      setBubbleVisible(false)
      if (searchParams.hint) setSearchParams({ hint: undefined })
      return
    }
    setBubbleVisible(true)
    const timer = setTimeout(() => {
      setBubbleVisible(false)
      setSearchParams({ hint: undefined })
    }, 3000)
    onCleanup(() => clearTimeout(timer))
  })

  return (
    <div
      ref={props.setPromptDockRef}
      data-component="session-prompt-dock"
      class="shrink-0 w-full pb-3 flex flex-col justify-center items-center pointer-events-none"
    >
      <div
        classList={{
          "w-full px-6 pointer-events-auto": true,
          "md:max-w-[848px] md:mx-auto 2xl:max-w-[848px]": props.centered,
        }}
      >
        <Show when={props.state.questionRequest()} keyed>
          {(request) => (
            <div>
              <SessionQuestionDock request={request} onSubmit={props.onResponseSubmit} />
            </div>
          )}
        </Show>

        <Show when={props.state.permissionRequest()} keyed>
          {(request) => (
            <div style={{ "margin-bottom": "12px" }}>
              <SessionPermissionDock
                request={request}
                responding={props.state.permissionResponding()}
                context={permissionContext()}
                onDecide={(response) => {
                  props.state.decide(response)
                }}
              />
            </div>
          )}
        </Show>

        <Show when={!props.state.permissionRequest() && props.state.permissionWaiting()}>
          <div style={{ "margin-bottom": "12px" }}>
            <PermissionWaitingNotice />
          </div>
        </Show>

        <Show when={showComposer()}>
          <Show
            when={prompt.ready()()}
            fallback={
              <>
                <Show when={rolled()} keyed>
                  {(revert) => (
                    <div class="pb-2">
                      <SessionRevertDock
                        items={revert.items}
                        restoring={revert.restoring}
                        disabled={revert.disabled}
                        onRestore={revert.onRestore}
                      />
                    </div>
                  )}
                </Show>
                <div
                  classList={{
                    "w-full rounded-md border border-border-weak-base bg-background-base/50 px-4 py-3 text-text-weak whitespace-pre-wrap pointer-events-none":
                      true,
                    "min-h-[140px]": !route.params.id,
                    "min-h-32 md:min-h-40": !!route.params.id,
                  }}
                >
                  {handoffPrompt() || language.t("prompt.loading")}
                </div>
              </>
            }
          >
            <Show when={dock()}>
              <div
                classList={{
                  "overflow-hidden": true,
                  "pointer-events-none": value() < 0.98,
                }}
                style={{
                  "max-height": `${full() * value()}px`,
                }}
              >
                <div ref={(el) => setStore("body", el)}>
                  <SessionTodoDock
                    sessionID={route.params.id}
                    todos={props.state.todos()}
                    collapseLabel={language.t("session.todo.collapse")}
                    expandLabel={language.t("session.todo.expand")}
                    dockProgress={value()}
                  />
                </div>
              </div>
            </Show>
            <Show when={rolled()} keyed>
              {(revert) => (
                <div
                  style={{
                    "margin-top": `${-36 * value()}px`,
                  }}
                >
                  <SessionRevertDock
                    items={revert.items}
                    restoring={revert.restoring}
                    disabled={revert.disabled}
                    onRestore={revert.onRestore}
                  />
                </div>
              )}
            </Show>
            <div
              classList={{
                "relative z-10": true,
              }}
              style={{
                "margin-top": `${-lift()}px`,
              }}
            >
              <Show when={props.followup?.items.length}>
                <QueueBanner
                  items={props.followup!.items}
                  onRemove={props.followup!.onRemove}
                />
              </Show>
              <Show when={bubbleVisible()}>
                <div 
                  class="absolute left-1/2 -translate-x-1/2 z-50 pointer-events-none" 
                  style={{ top: `${-28 + lift()}px` }}
                  data-component="tooltip"
                >
                  {language.t("prompt.hint.newSession")}
                </div>
              </Show>
              <Show
                when={child()}
                fallback={
                  <PromptInput
                    ref={props.inputRef}
                    newSessionWorktree={props.newSessionWorktree}
                    onNewSessionWorktreeReset={props.onNewSessionWorktreeReset}
                    edit={props.followup?.edit}
                    onEditLoaded={props.followup?.onEditLoaded}
                    shouldQueue={props.followup?.queue}
                    onQueue={props.followup?.onQueue}
                    onAbort={props.followup?.onAbort}
                    onSubmit={props.onSubmit}
                    disableAtMention={props.disableAtMention}
                    disabled={!!props.state.permissionRequest()}
                  />
                }
              >
                <div
                  ref={props.inputRef}
                  class="w-full rounded-[12px] border border-border-weak-base bg-background-base p-3 text-16-regular text-text-weak"
                >
                  <span>{language.t("session.child.promptDisabled")} </span>
                  <Show when={parentID()}>
                    <button
                      type="button"
                      class="text-text-base transition-colors hover:text-text-strong"
                      onClick={openParent}
                    >
                      {language.t("session.child.backToParent")}
                    </button>
                  </Show>
                </div>
              </Show>
            </div>
          </Show>
        </Show>
      </div>
    </div>
  )
}
