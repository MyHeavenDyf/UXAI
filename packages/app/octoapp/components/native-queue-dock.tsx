import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import type { JSX } from "solid-js"
import { Icon } from "@opencode-ai/ui/icon"
import { useLanguage } from "@/context/language"
import { SubmitReceipts } from "@/context/submit-receipt"
import { useSync } from "@/context/sync"
import { useRuntimeComposition } from "@/utils/runtime-composition"
import {
  canEditInboxItem,
  inboxItemAttachments,
  inboxItemText,
  isUserQueueMessage,
  parseRuntimeInbox,
  type RuntimeInboxMessage,
} from "@/utils/runtime-inbox"
import { showOctoToast } from "@/pages/make/components/octo-toast"
import { pendingQueueReceipts } from "@/utils/queue-receipt-match"
import { stopFeedback } from "@/utils/stop-outcome"
import "./native-queue-dock.css"

type QueueMutation = {
  itemId: string
  action: "remove" | "steer" | "edit"
  text?: string
}

type QueueFailureKey =
  | "native.queue.editFailed"
  | "native.queue.removeFailed"
  | "native.queue.steerFailed"

const QUEUE_GLYPH = [
  "M5 6.75H11",
  "M5 9H8",
  "M2.37067 11.2497C1.5872 9.89252 1.32042 8.29798 1.61945 6.7597C1.91847 5.22141 2.76317 3.84293 3.99801 2.87809C5.23285 1.91325 6.7747 1.427 8.33964 1.50888C9.90458 1.59076 11.3873 2.23526 12.5147 3.32369C13.6422 4.41232 14.3384 5.8717 14.4751 7.43304C14.6118 8.99438 14.1797 10.5525 13.2585 11.8205C12.3372 13.0885 10.9889 13.9809 9.4617 14.3334C8.18666 14.6277 6.8587 14.529 5.64964 14.0601C5.17095 13.8745 4.76937 13.4929 4.26509 13.3963C3.67389 13.2832 2.95232 13.5595 2.0377 14.3334",
]

function QueueGlyph() {
  return (
    <svg class="octo-queue-glyph" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true">
      <For each={QUEUE_GLYPH}>{(d) => <path d={d} vector-effect="non-scaling-stroke" />}</For>
    </svg>
  )
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Grow the inline editor to its content, capped like DSH's six-line editor. */
const fitQueueEditor = (element: HTMLTextAreaElement) => {
  element.style.height = "auto"
  element.style.height = `${Math.min(element.scrollHeight + (element.offsetHeight - element.clientHeight), 140)}px`
}

/** DSH-style queue strip above the composer. */
export function NativeQueueDock(props: { sessionID: string }): JSX.Element {
  const composition = useRuntimeComposition()
  const sync = useSync()
  const language = useLanguage()
  const runtime = createMemo(() => (sync.session.get(props.sessionID)?.slug ?? "").startsWith("dsh-"))
  const syncRunning = createMemo(() => sync.data.session_status[props.sessionID]?.type === "busy")
  const [runtimeRunning, setRuntimeRunning] = createSignal<boolean>()

  const [items, setItems] = createSignal<RuntimeInboxMessage[]>([])
  const [consumed, setConsumed] = createSignal<Record<string, true>>({})
  const [collapsed, setCollapsed] = createSignal(true)
  const [editing, setEditing] = createSignal<{ id: string; text: string; original: string }>()
  const [busy, setBusy] = createSignal<string>()
  let read = 0
  let runningRead = 0
  let refreshTimer: ReturnType<typeof setTimeout> | undefined

  const refreshRunning = async () => {
    if (!runtime()) return
    const ticket = ++runningRead
    try {
      const result = await composition.agentInstances(props.sessionID)
      if (ticket !== runningRead) return
      const target =
        result.instances.find((item) => item.productSessionID === props.sessionID) ??
        result.instances.find((item) => item.id === result.rootID) ??
        result.instances[0]
      if (target !== undefined) setRuntimeRunning(target.running === true || target.status === "running")
    } catch {
      // Keep the last known state; an event or the next poll retries.
    }
  }

  const refresh = async () => {
    if (!runtime()) return
    const ticket = ++read
    try {
      const projection = await composition.projection(props.sessionID, "inbox")
      if (ticket !== read) return
      const inbox = parseRuntimeInbox(projection)
      const next = inbox.live ? inbox.nextTurn.filter(isUserQueueMessage) : []
      setItems(next)
      const active = editing()
      if (active && !next.some((item) => item.id === active.id)) setEditing(undefined)
      const pending = busy()
      if (pending && !next.some((item) => item.id === pending)) setBusy(undefined)
    } catch {
      // A projection read can race a runtime restart. Keep the last rendered
      // queue; the event stream reconnects and the next refresh replaces it.
    }
  }

  const scheduleRefresh = () => {
    if (refreshTimer !== undefined) return
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      void refresh()
    }, 250)
  }

  const onRuntimeEvent = (event?: string, data?: unknown) => {
    if (event === "session.status") {
      const status = (data as { status?: unknown } | undefined)?.status
      if (status === "running" || status === "idle") setRuntimeRunning(status === "running")
    }
    scheduleRefresh()
  }

  const pending = createMemo(() => {
    if (!runtime()) return []
    return SubmitReceipts.forSession(props.sessionID)().filter(
      (item) =>
        (item.status === "submitting" || item.status === "reconciling" || item.status === "queued") &&
        typeof item.text === "string" &&
        item.text.trim().length > 0,
    )
  })

  // The DSH agent is authoritative for whether steering is actually available.
  // `session_status` can lag behind a reattached runtime, so the dock also
  // polls the live agent family and falls back to sync data.
  const running = createMemo(() => runtimeRunning() ?? syncRunning())

  const pendingRows = createMemo(() => pendingQueueReceipts(items(), pending()))
  const visibleItems = createMemo(() => items().filter((item) => consumed()[item.id] !== true))
  const rowCount = createMemo(() => visibleItems().length + pendingRows().length)
  const expanded = createMemo(() => !collapsed() || editing() !== undefined || busy() !== undefined)
  const listVisible = createMemo(() => rowCount() === 1 || expanded())

  createEffect(
    on(
      () => [props.sessionID, runtime()] as const,
      ([sessionID, onRuntime]) => {
        setItems([])
        setConsumed({})
        setEditing(undefined)
        setBusy(undefined)
        setCollapsed(true)
        setRuntimeRunning(undefined)
        runningRead += 1
        if (!sessionID || !onRuntime) return
        void refresh()
        void refreshRunning()
        const controller = new AbortController()
        void composition.events(sessionID, onRuntimeEvent, controller.signal).catch(() => {})
        const onVisible = () => {
          if (document.visibilityState === "hidden") return
          void refresh()
          void refreshRunning()
        }
        document.addEventListener("visibilitychange", onVisible)
        window.addEventListener("focus", onVisible)
        onCleanup(() => {
          controller.abort()
          document.removeEventListener("visibilitychange", onVisible)
          window.removeEventListener("focus", onVisible)
          if (refreshTimer !== undefined) {
            clearTimeout(refreshTimer)
            refreshTimer = undefined
          }
        })
      },
    ),
  )

  createEffect(
    on(rowCount, (count) => {
      if (count === 0 && !collapsed()) setCollapsed(true)
    }),
  )

  // A receipt transition (submitting → queued → cleared) is exactly when the
  // host inbox row becomes visible. Refresh promptly even when no runtime event
  // reaches this dock.
  createEffect(
    on(
      () =>
        pending()
          .map((item) => `${item.messageID}:${item.status}:${item.messageId ?? ""}`)
          .join("|"),
      () => scheduleRefresh(),
      { defer: true },
    ),
  )

  // While the dock has anything to show, converge on the runtime state even if
  // an inbox splice event was missed. The queue is transient, so this poll ends
  // with the last row.
  createEffect(
    on(
      () => runtime() && (rowCount() > 0 || pending().length > 0),
      (active) => {
        if (!active) return
        void refreshRunning()
        const timer = setInterval(() => {
          void refresh()
          void refreshRunning()
        }, 2_000)
        onCleanup(() => clearInterval(timer))
      },
    ),
  )

  const mutate = async (input: QueueMutation, failureKey: QueueFailureKey, succeeded?: () => void) => {
    setBusy(input.itemId)
    try {
      await composition.queueAction(props.sessionID, input)
      // M14 T5: remove/steer consume the host row. Hide it immediately so a
      // second click cannot act on an item the host already accepted.
      if (input.action === "remove" || input.action === "steer") {
        setConsumed((prev) => ({ ...prev, [input.itemId]: true }))
        if (editing()?.id === input.itemId) setEditing(undefined)
      }
      succeeded?.()
      await refresh()
    } catch (error) {
      showOctoToast({
        title: language.t(failureKey),
        description: errorMessage(error),
        variant: "error",
      })
      void refresh()
    } finally {
      setBusy((current) => (current === input.itemId ? undefined : current))
    }
  }

  const [stopping, setStopping] = createSignal(false)

  /**
   * C05: stop the session family and clear the queue, then report what the
   * host confirmed. An unconfirmed or unavailable stop keeps a retry action,
   * because a turn may still be running.
   */
  const stopAll = async () => {
    if (stopping()) return
    setStopping(true)
    try {
      const { outcome } = await composition.stop(props.sessionID)
      const feedback = stopFeedback(outcome)
      showOctoToast({
        title: language.t(feedback.key),
        variant: feedback.variant,
        ...(feedback.retry ? { action: { label: language.t("native.stop.retry"), onClick: () => void stopAll() } } : {}),
      })
      await refresh()
    } catch (error) {
      showOctoToast({
        title: language.t("native.stop.failed"),
        description: errorMessage(error),
        variant: "error",
        action: { label: language.t("native.stop.retry"), onClick: () => void stopAll() },
      })
    } finally {
      setStopping(false)
    }
  }

  const startEdit = (item: RuntimeInboxMessage) => {
    const text = inboxItemText(item.content)
    setEditing({ id: item.id, text, original: text })
    setBusy(undefined)
  }

  const saveEdit = () => {
    const current = editing()
    if (!current || current.text.trim().length === 0) return
    void mutate(
      { itemId: current.id, action: "edit", text: current.text },
      "native.queue.editFailed",
      () => setEditing(undefined),
    )
  }

  return (
    <Show when={runtime() && rowCount() > 0}>
      <div class="octo-queue-dock" data-native-queue-dock="">
        <div class="octo-queue-panel">
          <Show when={rowCount() > 1}>
            <button
              type="button"
              class="octo-queue-header"
              aria-expanded={expanded()}
              disabled={editing() !== undefined || busy() !== undefined}
              onClick={() => setCollapsed((value) => !value)}
            >
              <span class="octo-queue-lead" aria-hidden="true">
                <QueueGlyph />
              </span>
              <span class="octo-queue-count">{language.t("native.queue.count", { count: rowCount() })}</span>
              <Show when={!listVisible() && pendingRows().length > 0}>
                <span class="octo-queue-status" role="status">
                  {language.t("native.queue.sending")}
                </span>
              </Show>
              <span class="octo-queue-chevron" aria-hidden="true">
                <Icon name="chevron-down" size="small" classList={{ "octo-queue-chevron-up": !expanded() }} />
              </span>
            </button>
          </Show>
          <div
            class="octo-queue-hint"
            data-native-queue-stop-hint
            style={{ "font-size": "11px", color: "var(--octo-text-tertiary, #999)", padding: "0 10px 4px" }}
          >
            {language.t("native.queue.stopHint")}
          </div>
          <button
            type="button"
            data-native-queue-stop-all
            disabled={stopping()}
            onClick={() => void stopAll()}
            style={{
              "font-size": "11px",
              color: "var(--octo-text-tertiary, #999)",
              padding: "0 10px 6px",
              background: "transparent",
              border: "none",
              "text-decoration": "underline",
              cursor: stopping() ? "default" : "pointer",
            }}
          >
            {language.t(stopping() ? "native.queue.stopping" : "native.queue.stopAll")}
          </button>
          <ul class="octo-queue-list" hidden={!listVisible()}>
            <Show when={listVisible()}>
              <For each={visibleItems()}>
                {(item) => {
                  const attachments = () => inboxItemAttachments(item.content)
                  const text = () => inboxItemText(item.content)
                  const isEditing = () => editing()?.id === item.id
                  const mutable = () => editing() === undefined && busy() === undefined
                  return (
                    <li class="octo-queue-row" data-queue-item={item.id}>
                      <Show when={rowCount() === 1}>
                        <span class="octo-queue-lead" aria-hidden="true">
                          <QueueGlyph />
                        </span>
                      </Show>
                      <Show when={isEditing()} fallback={
                        <>
                          <Show when={attachments().length > 0}>
                            <span class="octo-queue-attachments">
                              <For each={attachments()}>
                                {(attachment) => (
                                  <span class="octo-queue-attachment" title={attachment.name}>
                                    {attachment.name ??
                                      (attachment.kind === "image"
                                        ? language.t("native.queue.image")
                                        : language.t("native.queue.fileFallback"))}
                                  </span>
                                )}
                              </For>
                            </span>
                          </Show>
                          <span class="octo-queue-preview" title={text()}>
                            {text()}
                          </span>
                        </>
                      }>
                        <textarea
                          class="octo-queue-edit"
                          rows={1}
                          value={editing()?.text ?? ""}
                          aria-label={language.t("native.queue.edit")}
                          ref={(element) => {
                            queueMicrotask(() => {
                              element.focus()
                              fitQueueEditor(element)
                            })
                          }}
                          onInput={(event) => {
                            setEditing((current) =>
                              current === undefined ? current : { ...current, text: event.currentTarget.value },
                            )
                            fitQueueEditor(event.currentTarget)
                          }}
                          onKeyDown={(event) => {
                            if (event.isComposing || event.keyCode === 229) return
                            if (event.key === "Enter" && !event.shiftKey) {
                              event.preventDefault()
                              saveEdit()
                            } else if (event.key === "Escape") {
                              event.preventDefault()
                              setEditing(undefined)
                            }
                          }}
                        />
                      </Show>
                      <div class="octo-queue-actions">
                        <Show when={isEditing()} fallback={
                          <>
                            <button
                              type="button"
                              class="octo-queue-action"
                              aria-label={language.t("native.queue.edit")}
                              title={
                                !canEditInboxItem(item.content)
                                  ? language.t("native.queue.editUnsupported")
                                  : language.t("native.queue.edit")
                              }
                              disabled={!mutable() || !canEditInboxItem(item.content)}
                              onClick={() => startEdit(item)}
                            >
                              <Icon name="edit" size="small" />
                            </button>
                            <button
                              type="button"
                              class="octo-queue-action"
                              aria-label={language.t("native.queue.remove")}
                              title={language.t("native.queue.remove")}
                              disabled={!mutable()}
                              onClick={() =>
                                void mutate({ itemId: item.id, action: "remove" }, "native.queue.removeFailed")
                              }
                            >
                              <Icon name="trash" size="small" />
                            </button>
                            <button
                              type="button"
                              class="octo-queue-action"
                              aria-label={language.t("native.queue.steer")}
                              title={
                                running()
                                  ? language.t("native.queue.steer")
                                  : language.t("native.queue.steerUnavailable")
                              }
                              disabled={!mutable() || !running()}
                              onClick={() =>
                                void mutate({ itemId: item.id, action: "steer" }, "native.queue.steerFailed")
                              }
                            >
                              <Icon name="arrow-up" size="small" />
                            </button>
                          </>
                        }>
                          <button
                            type="button"
                            class="octo-queue-action"
                            aria-label={language.t("native.queue.save")}
                            title={language.t("native.queue.save")}
                            disabled={busy() !== undefined || (editing()?.text.trim().length ?? 0) === 0}
                            onClick={saveEdit}
                          >
                            <Icon name="check" size="small" />
                          </button>
                          <button
                            type="button"
                            class="octo-queue-action"
                            aria-label={language.t("native.queue.cancelEdit")}
                            title={language.t("native.queue.cancelEdit")}
                            disabled={busy() !== undefined}
                            onClick={() => setEditing(undefined)}
                          >
                            <Icon name="close" size="small" />
                          </button>
                        </Show>
                      </div>
                    </li>
                  )
                }}
              </For>
              <For each={pendingRows()}>
                {(item) => (
                  <li class="octo-queue-row octo-queue-pending-row" data-submission-echo="">
                    <Show when={rowCount() === 1}>
                      <span class="octo-queue-lead" aria-hidden="true">
                        <QueueGlyph />
                      </span>
                    </Show>
                    <span class="octo-queue-preview" title={item.text}>
                      {item.text}
                    </span>
                    <span class="octo-queue-status" role="status">
                      {language.t("native.queue.sending")}
                    </span>
                    <div class="octo-queue-actions">
                      <button
                        type="button"
                        class="octo-queue-action"
                        aria-label={language.t("native.queue.edit")}
                        disabled
                        title={language.t("native.queue.sending")}
                      >
                        <Icon name="edit" size="small" />
                      </button>
                      <button
                        type="button"
                        class="octo-queue-action"
                        aria-label={language.t("native.queue.remove")}
                        disabled
                        title={language.t("native.queue.sending")}
                      >
                        <Icon name="trash" size="small" />
                      </button>
                      <button
                        type="button"
                        class="octo-queue-action"
                        aria-label={language.t("native.queue.steer")}
                        disabled
                        title={language.t("native.queue.sending")}
                      >
                        <Icon name="arrow-up" size="small" />
                      </button>
                    </div>
                  </li>
                )}
              </For>
            </Show>
          </ul>
        </div>
      </div>
    </Show>
  )
}
