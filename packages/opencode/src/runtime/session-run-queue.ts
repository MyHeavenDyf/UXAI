/**
 * Serialize work that shares a session-scoped runtime resource. The DSH
 * turn-context bridge is keyed by session, so overlapping commands must not
 * interleave set/query/clear; otherwise A's cleanup can clear B's material.
 */
export function createSessionRunQueue() {
  const tails = new Map<string, Promise<void>>()

  return async function run<T>(sessionID: string, task: () => Promise<T>): Promise<T> {
    const previous = tails.get(sessionID) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const next = previous.then(() => current)
    tails.set(sessionID, next)
    await previous
    try {
      return await task()
    } finally {
      release()
      if (tails.get(sessionID) === next) tails.delete(sessionID)
    }
  }
}
