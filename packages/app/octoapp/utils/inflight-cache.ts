export type InflightLoadOptions = { force?: boolean }

export function createInflightCache<K extends string, V, C>(config: {
  read?: (key: K, context: C) => V | undefined
  write?: (key: K, value: V, context: C) => void
  load: (key: K, context: C) => Promise<V | undefined>
}) {
  const inflight = new Map<K, Promise<V | undefined>>()

  return {
    get(key: K, context: C, opts?: InflightLoadOptions): Promise<V | undefined> {
      if (!opts?.force) {
        const cached = config.read?.(key, context)
        if (cached !== undefined) return Promise.resolve(cached)
      }
      const pending = inflight.get(key)
      if (pending && !opts?.force) return pending
      const chained = pending ? pending.catch(() => undefined) : Promise.resolve(undefined)
      const promise = chained
        .then(() => config.load(key, context))
        .then((value) => {
          if (value !== undefined) config.write?.(key, value, context)
          return value
        })
        .finally(() => {
          if (inflight.get(key) === promise) inflight.delete(key)
        })
      inflight.set(key, promise)
      return promise
    },
    get size() {
      return inflight.size
    },
  }
}
