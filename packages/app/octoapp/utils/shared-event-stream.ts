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
}

export type SharedEventStream = {
  subscribe(input: {
    key: string
    connect: (signal: AbortSignal, emit: Listener) => Promise<void>
    listener: Listener
    signal?: AbortSignal
  }): void
  dispose(): void
}

export function createSharedEventStream(): SharedEventStream {
  const streams = new Map<string, StreamEntry>()

  const subscribe: SharedEventStream["subscribe"] = (input) => {
    if (input.signal?.aborted === true) return

    let entry = streams.get(input.key)
    if (entry === undefined) {
      const controller = new AbortController()
      entry = { controller, listeners: new Set() }
      streams.set(input.key, entry)
      const created = entry
      const emit: Listener = (event, data) => {
        for (const listener of created.listeners) {
          try {
            listener(event, data)
          } catch (error) {
            // One panel's broken listener must not stop the other panels from
            // observing the same runtime stream.
            console.error("[shared-event-stream] listener failed", error)
          }
        }
      }
      let run: Promise<void>
      try {
        run = input.connect(created.controller.signal, emit)
      } catch (error) {
        if (streams.get(input.key) === created) streams.delete(input.key)
        console.error("[shared-event-stream] stream failed", error)
        return
      }
      void run
        .catch((error) => {
          console.warn("[shared-event-stream] stream ended with an error", error)
        })
        .finally(() => {
          if (streams.get(input.key) === created) streams.delete(input.key)
        })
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
