/**
 * Idempotent submit cache (P0-05).
 *
 * A prompt submission that is retried (network hiccup, client retry, duplicate
 * click) must not enqueue the same turn twice. Callers pass a client-chosen
 * idempotency key; the first call runs, concurrent and later calls with the same
 * key receive the same receipt until the entry expires.
 */
export type SubmitCache<T> = { run: (key: string, task: () => Promise<T>) => Promise<T>; size: () => number }

export function createSubmitCache<T>(options: { ttlMs: number; now?: () => number }): SubmitCache<T> {
  const now = options.now ?? Date.now
  const entries = new Map<string, { value?: T; pending?: Promise<T>; at: number }>()

  const prune = () => {
    const cutoff = now() - options.ttlMs
    for (const [key, entry] of entries) {
      if (entry.pending !== undefined) continue
      if (entry.at < cutoff) entries.delete(key)
    }
  }

  return {
    run(key, task) {
      prune()
      const existing = entries.get(key)
      if (existing?.pending !== undefined) return existing.pending
      if (existing !== undefined) return Promise.resolve(existing.value as T)
      const entry: { value?: T; pending?: Promise<T>; at: number } = { at: now() }
      entry.pending = task().then(
        (value) => {
          entry.value = value
          entry.pending = undefined
          entry.at = now()
          return value
        },
        (error) => {
          // A failed submit is not cached: retrying it is exactly what the client
          // should do.
          entries.delete(key)
          throw error
        },
      )
      entries.set(key, entry)
      return entry.pending
    },
    size() {
      return entries.size
    },
  }
}

export * as SubmitCache from "./submit-cache"
