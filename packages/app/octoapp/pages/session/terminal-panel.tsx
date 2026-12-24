import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { makeEventListener } from "@solid-primitives/event-listener"
import { Tabs } from "@opencode-ai/ui/tabs"
import { ResizeHandle } from "@opencode-ai/ui/resize-handle"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { Icon } from "@opencode-ai/ui/icon"
import { TooltipKeybind } from "@opencode-ai/ui/tooltip"
import { Popover } from "@opencode-ai/ui/popover"
import { DragDropProvider, DragDropSensors, DragOverlay, SortableProvider, closestCenter } from "@thisbeyond/solid-dnd"
import type { DragEvent } from "@thisbeyond/solid-dnd"
import { ConstrainDragYAxis, getDraggableId } from "@/utils/solid-dnd"

import { SortableTerminalTab } from "@/components/session"
import { Terminal } from "@/components/terminal"
import { useCommand } from "@/context/command"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { useTerminal } from "@/context/terminal"
import { useSDK } from "@/context/sdk"
import { terminalTabLabel } from "@/pages/session/terminal-label"
import { createSizing, focusTerminalById } from "@/pages/session/helpers"
import { getTerminalHandoff, setTerminalHandoff } from "@/pages/session/handoff"
import { useSessionLayout } from "@/pages/session/session-layout"

const SHELL_STORAGE_KEY = "octo.terminal.shell"
type ShellItem = { path: string; name: string; acceptable: boolean }

function readStoredShell() {
  if (typeof localStorage !== "object") return undefined
  return localStorage.getItem(SHELL_STORAGE_KEY) ?? undefined
}

function TerminalGuide(props: {
  shells: ShellItem[] | undefined
  shell: string | undefined
  loading: boolean
  error: string | undefined
  onLoadShells: () => void
  onSelectShell: (path: string) => void
  onLaunch: () => void
  t: (key: string, params?: Record<string, string | number>) => string
  shortcut: string | undefined
}) {
  const [open, setOpen] = createSignal(false)
  return (
    <div
      class="relative flex w-full items-center gap-3 rounded-[12px] p-4"
      style={{
        border: "1px solid var(--octo-border-divider, rgba(0,0,0,0.10))",
        background: "var(--octo-surface-page, #fff)",
      }}
    >
      <button
        type="button"
        class="absolute inset-0 rounded-[12px] cursor-pointer"
        aria-label={`${props.t("command.terminal.new")} ${props.t("terminal.guide.description")}`}
        onClick={props.onLaunch}
      />
      <span
        class="relative flex size-7 shrink-0 items-center justify-center pointer-events-none"
        style={{ color: "var(--octo-text-secondary, #666)" }}
      >
        <Icon name="terminal" class="size-5" />
      </span>
      <div class="relative flex min-w-0 flex-1 flex-col gap-[3px] pointer-events-none">
        <div class="flex min-w-0 items-center gap-1">
          <span
            class="truncate"
            style={{ "font-size": "14px", "line-height": "1.4", color: "var(--octo-text-primary, #191919)" }}
          >
            {props.t("command.terminal.new")}
          </span>
          <div class="pointer-events-auto">
            <Popover
              open={open()}
              onOpenChange={(next) => {
                setOpen(next)
                if (next) props.onLoadShells()
              }}
              triggerAs="button"
              triggerProps={{
                type: "button",
                "aria-label": props.t("terminal.shell"),
                "aria-haspopup": "menu",
                class:
                  "flex size-5 items-center justify-center rounded-[4px] cursor-pointer hover:bg-[var(--octo-surface-hover,rgba(0,0,0,0.05))]",
                style: { color: "var(--octo-text-tertiary, #9a9a9a)", background: "transparent", border: "none", padding: "0" },
              }}
              trigger={<Icon name="chevron-down" class="size-3.5" />}
              placement="bottom-start"
              gutter={4}
              class="[&_[data-slot=popover-body]]:p-0"
            >
              <div
                role="menu"
                class="flex min-w-[200px] max-w-[280px] flex-col gap-0.5 p-1"
                style={{
                  background: "var(--octo-surface-page, #fff)",
                  border: "1px solid var(--octo-border-divider, rgba(0,0,0,0.10))",
                  "border-radius": "8px",
                  "box-shadow": "0 8px 24px rgba(0,0,0,0.12)",
                }}
              >
                <Show when={props.loading}>
                  <div class="px-2 py-1.5" style={{ "font-size": "12px", color: "var(--octo-text-tertiary, #9a9a9a)" }}>
                    {props.t("terminal.shell.loading")}
                  </div>
                </Show>
                <Show when={!props.loading && props.error !== undefined}>
                  <div class="px-2 py-1.5" style={{ "font-size": "12px", color: "var(--octo-danger, #d93025)" }}>
                    {props.t("terminal.shell.error", { reason: props.error ?? "" })}
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    class="rounded-md px-2 py-1 text-left hover:bg-[var(--octo-surface-hover,rgba(0,0,0,0.05))] cursor-pointer"
                    style={{ "font-size": "12px", background: "transparent", border: "none" }}
                    onClick={props.onLoadShells}
                  >
                    {props.t("terminal.shell.retry")}
                  </button>
                </Show>
                <Show when={!props.loading && props.error === undefined}>
                  <Show
                    when={(props.shells?.length ?? 0) > 0}
                    fallback={
                      <div
                        class="px-2 py-1.5"
                        style={{ "font-size": "12px", color: "var(--octo-text-tertiary, #9a9a9a)" }}
                      >
                        {props.t("terminal.shell.empty")}
                      </div>
                    }
                  >
                    <For each={props.shells}>
                      {(item) => (
                        <button
                          type="button"
                          role="menuitem"
                          class="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-left hover:bg-[var(--octo-surface-hover,rgba(0,0,0,0.05))] cursor-pointer"
                          style={{
                            "font-size": "12px",
                            color: "var(--octo-text-primary, #191919)",
                            background: "transparent",
                            border: "none",
                          }}
                          onClick={() => {
                            setOpen(false)
                            props.onSelectShell(item.path)
                          }}
                        >
                          <span class="truncate">{item.name}</span>
                          <Show when={props.shell === item.path}>
                            <Icon name="check" class="size-3.5 shrink-0" />
                          </Show>
                        </button>
                      )}
                    </For>
                  </Show>
                </Show>
              </div>
            </Popover>
          </div>
        </div>
        <span
          class="truncate"
          style={{ "font-size": "11px", "line-height": "1.4", color: "var(--octo-text-tertiary, #9a9a9a)" }}
        >
          {props.t("terminal.guide.description")}
        </span>
      </div>
      <Show when={props.shortcut}>
        <span
          class="relative shrink-0 pointer-events-none"
          style={{ "font-size": "11px", color: "var(--octo-text-tertiary, #9a9a9a)" }}
        >
          {props.shortcut}
        </span>
      </Show>
    </div>
  )
}

export function TerminalPanel() {
  const delays = [120, 240]
  const layout = useLayout()
  const terminal = useTerminal()
  const language = useLanguage()
  const command = useCommand()
  const { params, view } = useSessionLayout()
  const sdk = useSDK()
  // D12① / M11-0-6: /make/:id and /insight/:id carry no `:dir` param.
  const dir = createMemo(() => params.dir || sdk.directory)

  const opened = createMemo(() => view().terminal.opened())
  const size = createSizing()
  const width = createMemo(() => layout.terminal.width())
  const close = () => view().terminal.close()
  let root: HTMLDivElement | undefined

  const [store, setStore] = createStore({
    activeDraggable: undefined as string | undefined,
    recovered: {} as Record<string, boolean>,
    viewportWidth: typeof window === "undefined" ? 1280 : window.innerWidth,
  })

  const max = () => store.viewportWidth * 0.7
  const paneWidth = () => Math.min(width(), store.viewportWidth)
  const shortcut = createMemo(() => command.keybind("terminal.new"))

  const [shell, setShell] = createSignal<string | undefined>(readStoredShell())
  const [shellList, setShellList] = createSignal<ShellItem[]>()
  const [shellLoading, setShellLoading] = createSignal(false)
  const [shellError, setShellError] = createSignal<string>()

  const loadShells = async () => {
    setShellLoading(true)
    setShellError(undefined)
    try {
      const result = await sdk.client.pty.shells()
      setShellList(result.data ?? [])
    } catch (error) {
      setShellError(error instanceof Error ? error.message : String(error))
    } finally {
      setShellLoading(false)
    }
  }

  const launchShell = (path?: string) => {
    terminal.new(path)
  }

  const selectShell = (path: string) => {
    setShell(path)
    if (typeof localStorage === "object") localStorage.setItem(SHELL_STORAGE_KEY, path)
    launchShell(path)
  }

  onMount(() => {
    if (typeof window === "undefined") return

    const sync = () => setStore("viewportWidth", window.innerWidth)
    sync()
    makeEventListener(window, "resize", sync)
  })

  const focus = (id: string) => {
    focusTerminalById(id)

    const frame = requestAnimationFrame(() => {
      if (!opened()) return
      if (terminal.active() !== id) return
      focusTerminalById(id)
    })

    const timers = delays.map((ms) =>
      window.setTimeout(() => {
        if (!opened()) return
        if (terminal.active() !== id) return
        focusTerminalById(id)
      }, ms),
    )

    return () => {
      cancelAnimationFrame(frame)
      for (const timer of timers) clearTimeout(timer)
    }
  }

  createEffect(
    on(
      () => [opened(), terminal.active()] as const,
      ([next, id]) => {
        if (!next || !id) return
        const stop = focus(id)
        onCleanup(stop)
      },
    ),
  )

  createEffect(() => {
    if (opened()) return
    const active = document.activeElement
    if (!(active instanceof HTMLElement)) return
    if (!root?.contains(active)) return
    active.blur()
  })

  createEffect(() => {
    const currentDir = dir()
    if (!currentDir) return
    if (!terminal.ready()) return
    language.locale()

    setTerminalHandoff(
      currentDir,
      terminal.all().map((pty) =>
        terminalTabLabel({
          title: pty.title,
          titleNumber: pty.titleNumber,
          t: language.t as (key: string, vars?: Record<string, string | number | boolean>) => string,
        }),
      ),
    )
  })

  const handoff = createMemo(() => {
    const currentDir = dir()
    if (!currentDir) return []
    return getTerminalHandoff(currentDir) ?? []
  })

  const all = terminal.all
  const ids = createMemo(() => all().map((pty) => pty.id))

  const recoverTerminal = (key: string, id: string, clone: (id: string) => Promise<void>) => {
    if (store.recovered[key]) return
    setStore("recovered", key, true)
    void clone(id)
  }

  const terminalRecoveryKey = (pty: { id: string; title: string; titleNumber: number }) => {
    return String(pty.titleNumber || pty.title || pty.id)
  }

  const markTerminalConnected = (key: string, id: string, trim: (id: string) => void) => {
    setStore("recovered", key, false)
    trim(id)
  }

  const handleTerminalDragStart = (event: unknown) => {
    const id = getDraggableId(event)
    if (!id) return
    setStore("activeDraggable", id)
  }

  const handleTerminalDragOver = (event: DragEvent) => {
    const { draggable, droppable } = event
    if (!draggable || !droppable) return

    const terminals = terminal.all()
    const fromIndex = terminals.findIndex((t) => t.id === draggable.id.toString())
    const toIndex = terminals.findIndex((t) => t.id === droppable.id.toString())
    if (fromIndex !== -1 && toIndex !== -1 && fromIndex !== toIndex) {
      terminal.move(draggable.id.toString(), toIndex)
    }
  }

  const handleTerminalDragEnd = () => {
    setStore("activeDraggable", undefined)

    const activeId = terminal.active()
    if (!activeId) return
    requestAnimationFrame(() => {
      if (terminal.active() !== activeId) return
      focusTerminalById(activeId)
    })
  }

  const sidebarStyle = () => ({
    width: opened() ? `${paneWidth()}px` : "0px",
    background: "var(--octo-surface-page, #fff)",
    "border-left": opened() ? "1px solid var(--octo-border-divider, rgba(0,0,0,0.10))" : "none",
    "box-shadow": opened() ? "-8px 0 24px rgba(0,0,0,0.06)" : "none",
  })

  const header = () => (
    <div
      class="flex h-10 shrink-0 items-center justify-between gap-1 border-b px-2"
      style={{ "border-color": "var(--octo-border-divider, rgba(0,0,0,0.08))" }}
    >
      <div class="flex min-w-0 items-center gap-1">
        <Icon name="terminal" class="size-4 shrink-0" style={{ color: "var(--octo-text-secondary, #666)" }} />
        <span class="truncate" style={{ "font-size": "12px", "font-weight": 600, color: "var(--octo-text-primary, #191919)" }}>
          {language.t("terminal.title")}
        </span>
      </div>
      <IconButton
        icon="close"
        variant="ghost"
        size="small"
        onClick={close}
        aria-label={language.t("terminal.close")}
      />
    </div>
  )

  return (
    <div
      ref={root}
      id="terminal-panel"
      role="region"
      aria-label={language.t("terminal.title")}
      aria-hidden={!opened()}
      inert={!opened()}
      class="fixed top-[48px] right-0 bottom-0 z-40 flex min-h-0 flex-col overflow-hidden"
      style={{
        ...sidebarStyle(),
        transition: size.active() ? "none" : "width 160ms cubic-bezier(0.4, 0, 0.2, 1)",
      }}
    >
      <Show when={opened()}>
        <div class="hidden md:block absolute left-0 top-0 bottom-0 z-10" onPointerDown={() => size.start()}>
          <ResizeHandle
            direction="horizontal"
            size={paneWidth()}
            min={300}
            max={max()}
            collapseThreshold={50}
            onResize={(next) => {
              size.touch()
              layout.terminal.resizeWidth(next)
            }}
            onCollapse={close}
          />
        </div>

        <Show
          when={terminal.ready()}
          fallback={
            <div class="flex h-full flex-col">
              {header()}
              <div class="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
                <For each={handoff()}>
                  {(title) => (
                    <div
                      class="max-w-40 truncate rounded-md px-2 py-1"
                      style={{ background: "var(--octo-surface-hover, rgba(0,0,0,0.04))" }}
                    >
                      {title}
                    </div>
                  )}
                </For>
                <div style={{ "font-size": "12px", color: "var(--octo-text-tertiary, #9a9a9a)" }}>
                  {language.t("terminal.loading")}
                </div>
              </div>
            </div>
          }
        >
          <Show
            when={all().length > 0}
            fallback={
              <div class="flex h-full flex-col">
                {header()}
                <div class="flex flex-1 items-center justify-center p-4">
                  <TerminalGuide
                    shells={shellList()}
                    shell={shell()}
                    loading={shellLoading()}
                    error={shellError()}
                    onLoadShells={() => void loadShells()}
                    onSelectShell={selectShell}
                    onLaunch={() => launchShell(shell())}
                    t={language.t}
                    shortcut={shortcut()}
                  />
                </div>
              </div>
            }
          >
            <DragDropProvider
              onDragStart={handleTerminalDragStart}
              onDragEnd={handleTerminalDragEnd}
              onDragOver={handleTerminalDragOver}
              collisionDetector={closestCenter}
            >
              <DragDropSensors />
              <ConstrainDragYAxis />
              <Tabs
                variant="alt"
                value={terminal.active()}
                onChange={(id) => terminal.open(id)}
                class="flex h-full min-h-0 flex-col !h-full !flex-none"
              >
                <div
                  class="flex h-10 shrink-0 items-center gap-1 border-b pl-2 pr-1"
                  style={{ "border-color": "var(--octo-border-divider, rgba(0,0,0,0.08))" }}
                >
                  <Tabs.List class="!h-full flex min-w-0 flex-1 items-center overflow-x-auto !border-b-0">
                    <SortableProvider ids={ids()}>
                      <For each={all()}>{(pty) => <SortableTerminalTab terminal={pty} />}</For>
                    </SortableProvider>
                  </Tabs.List>
                  <div class="flex h-full shrink-0 items-center">
                    <TooltipKeybind
                      title={language.t("command.terminal.new")}
                      keybind={command.keybind("terminal.new")}
                      class="flex items-center"
                    >
                      <IconButton
                        icon="plus-small"
                        variant="ghost"
                        iconSize="large"
                        onClick={() => launchShell(shell())}
                        aria-label={language.t("command.terminal.new")}
                      />
                    </TooltipKeybind>
                    <IconButton
                      icon="close"
                      variant="ghost"
                      size="small"
                      onClick={close}
                      aria-label={language.t("terminal.close")}
                    />
                  </div>
                </div>
                <div class="relative min-h-0 flex-1">
                  <Show when={terminal.active()} keyed>
                    {(id) => {
                      const ops = terminal.bind()
                      return (
                        <Show when={all().find((pty) => pty.id === id)}>
                          {(pty) => (
                            <div id={`terminal-wrapper-${id}`} class="absolute inset-0">
                              <Terminal
                                pty={pty()}
                                autoFocus={opened()}
                                onConnect={() => markTerminalConnected(terminalRecoveryKey(pty()), id, ops.trim)}
                                onCleanup={ops.update}
                                onConnectError={() => recoverTerminal(terminalRecoveryKey(pty()), id, ops.clone)}
                              />
                            </div>
                          )}
                        </Show>
                      )
                    }}
                  </Show>
                </div>
              </Tabs>
              <DragOverlay>
                <Show when={store.activeDraggable} keyed>
                  {(id) => (
                    <Show when={all().find((pty) => pty.id === id)}>
                      {(t) => (
                        <div
                          class="relative flex h-10 items-center p-1"
                          style={{ background: "var(--octo-surface-page, #fff)" }}
                        >
                          {terminalTabLabel({
                            title: t().title,
                            titleNumber: t().titleNumber,
                            t: language.t as (key: string, vars?: Record<string, string | number | boolean>) => string,
                          })}
                        </div>
                      )}
                    </Show>
                  )}
                </Show>
              </DragOverlay>
            </DragDropProvider>
          </Show>
        </Show>
      </Show>
    </div>
  )
}
