/**
 * A browser has a small per-origin HTTP connection budget. The make page
 * mounts several native panels (goal, plan, collab, workflow, queue), and each
 * one used to open its own long-lived SSE stream to the same session. Once the
 * budget is exhausted, ordinary JSON requests wait forever behind those
 * streams. This hub keeps one stream per key and fans its events out to all
 * readers, so every panel can subscribe without spending another connection.
 */

type Listener = (event?: string, data?: unknown) => void

type StreamEntry = {
  controller: AbortController
  listeners: Set<Listener>
  connect: (signal: AbortSignal, emit: Listener) => Promise<void>
}

/** Pause before an upstream that ended is started again for the same readers. */
const RESTART_DELAY_MS = 1_000

export type SharedEventStream = {
  subscribe(input: {
    key: string
    connect: (signal: AbortSignal, emit: Listener) => Promise<void>
    listener: Listener
    signal?: AbortSignal
  }): void
  dispose(): void
}

export function createSharedEventStream(options: { restartDelayMs?: number } = {}): SharedEventStream {
  const streams = new Map<string, StreamEntry>()
  const restartDelayMs = options.restartDelayMs ?? RESTART_DELAY_MS

  /**
   * Run one upstream connection for `entry`.
   *
   * When the upstream ends (an error, or a clean close) while readers are still
   * attached, it is started again for the same entry. Dropping the entry here
   * would leave every listener bound to a dead stream: the next subscriber
   * would open a fresh connection, and the panels already listening would stay
   * silently deaf until they remount — a goal created after such a break would
   * never reach the goal bar.
   */
  const run = (key: string, entry: StreamEntry) => {
    const emit: Listener = (event, data) => {
      for (const listener of [...entry.listeners]) {
        try {
          listener(event, data)
        } catch (error) {
          // One panel's broken listener must not stop the other panels from
          // observing the same runtime stream.
          console.error("[shared-event-stream] listener failed", error)
        }
      }
    }
    let connected: Promise<void>
    try {
      connected = Promise.resolve(entry.connect(entry.controller.signal, emit))
    } catch (error) {
      console.error("[shared-event-stream] stream failed", error)
      connected = Promise.reject(error)
    }
    void connected
      .catch((error) => {
        console.warn("[shared-event-stream] stream ended with an error", error)
      })
      .finally(() => {
        if (streams.get(key) !== entry) return
        if (entry.controller.signal.aborted || entry.listeners.size === 0) {
          streams.delete(key)
          return
        }
        setTimeout(() => {
          if (streams.get(key) !== entry) return
          if (entry.controller.signal.aborted || entry.listeners.size === 0) {
            streams.delete(key)
            return
          }
          run(key, entry)
        }, restartDelayMs)
      })
  }

  const subscribe: SharedEventStream["subscribe"] = (input) => {
    if (input.signal?.aborted === true) return

    let entry = streams.get(input.key)
    if (entry === undefined) {
      const controller = new AbortController()
      entry = { controller, listeners: new Set(), connect: input.connect }
      streams.set(input.key, entry)
      run(input.key, entry)
    }

    const stream = entry
    stream.listeners.add(input.listener)

    const cleanup = () => {
      stream.listeners.delete(input.listener)
      input.signal?.removeEventListener("abort", cleanup)
      if (stream.listeners.size > 0) return
      if (streams.get(input.key) === stream) streams.delete(input.key)
      stream.controller.abort()
    }

    if (input.signal === undefined) return
    input.signal.addEventListener("abort", cleanup, { once: true })
    if (input.signal.aborted) cleanup()
  }

  return {
    subscribe,
    dispose() {
      for (const [key, stream] of streams) {
        stream.controller.abort()
        streams.delete(key)
      }
    },
  }
}
