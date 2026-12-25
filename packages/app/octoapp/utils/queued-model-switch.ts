/**
 * M11-0-13 / R-120: the polling state behind the composer's "queued model
 * switch" hint. Kept apart from the view so the polling contract (busy polling,
 * pending polling after a turn, quiet when idle) is testable without a server.
 */
import { createEffect, createSignal, onCleanup } from "solid-js"
import type { RuntimeQueuedRoute } from "@/utils/runtime-composition"

export type QueuedSwitch = NonNullable<RuntimeQueuedRoute["queued"]>

/** `provider/model` of a queued switch, with its reasoning effort when it has one. */
export function queuedRouteLabel(route: QueuedSwitch) {
  const name = `${route.provider}/${route.model}`
  return route.reasoningEffort === undefined ? name : `${name} (${route.reasoningEffort})`
}

/**
 * The polling state of the queued switch hint.
 *
 * It polls while the session is busy and keeps polling while a switch is still
 * pending after the turn ended, because the queue survives until the next
 * prompt applies it. Idle with nothing queued stays quiet — no request loop.
 */
export function createQueuedModelSwitch(input: {
  sessionID: () => string | undefined
  busy: () => boolean | undefined
  load: (sessionID: string) => Promise<RuntimeQueuedRoute>
  pollMs?: number
  /**
   * Whether the session can have a runtime queue at all. The queued-route
   * endpoint answers 404 for sessions the runtime never mapped; polling those
   * turns a normal "nothing queued" answer into a failed-resource console
   * error. Callers pass the runtime-session check; default is enabled.
   */
  enabled?: () => boolean
}) {
  const [queued, setQueued] = createSignal<QueuedSwitch | null>(null)
  let generation = 0
  let disposed = false
  const enabled = () => input.enabled?.() ?? true

  const refresh = async () => {
    const sessionID = input.sessionID()
    if (!sessionID || !enabled()) {
      setQueued(null)
      return
    }
    const current = generation
    try {
      const payload = await input.load(sessionID)
      if (disposed || current !== generation) return
      setQueued(payload.queued ?? null)
    } catch {
      // Disabled runtime / unmapped session / transient error: nothing to show.
      if (!disposed && current === generation) setQueued(null)
    }
  }

  createEffect(() => {
    input.sessionID()
    enabled()
    generation += 1
    setQueued(null)
    if (!enabled()) return
    void refresh()
  })

  createEffect(() => {
    const active = Boolean(input.sessionID()) && enabled() && (input.busy() === true || queued() !== null)
    if (!active) return
    const timer = setInterval(() => void refresh(), input.pollMs ?? 1_500)
    onCleanup(() => clearInterval(timer))
  })

  onCleanup(() => {
    disposed = true
  })

  return { queued }
}
