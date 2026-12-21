/**
 * Retry a session -> group mapping without recreating the session or resending
 * the first message. In-flight calls are deduplicated per session+group so a
 * user retry cannot produce duplicate mappings.
 */
type GroupClient = {
  sessionGroup: {
    mapSession: (input: { sessionId: string; groupId: string; position?: number }) => Promise<unknown>
  }
}

type Result = { error?: unknown } | unknown

const inflight = new Map<string, Promise<boolean>>()

export function mapSessionToGroupWithRetry(
  client: GroupClient,
  input: { sessionId: string; groupId: string; position?: number },
  options?: { onFailure?: (error: unknown) => void; attempts?: number },
): Promise<boolean> {
  const key = `${input.sessionId}:${input.groupId}`
  const existing = inflight.get(key)
  if (existing) return existing
  const attempts = options?.attempts ?? 3
  const promise = (async () => {
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const result = (await client.sessionGroup.mapSession(input)) as Result
        if (result && typeof result === "object" && "error" in result && (result as { error?: unknown }).error) {
          throw (result as { error?: unknown }).error
        }
        return true
      } catch (error) {
        if (attempt === attempts - 1) {
          options?.onFailure?.(error)
          return false
        }
        await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)))
      }
    }
    return false
  })()
  inflight.set(key, promise)
  void promise.finally(() => {
    if (inflight.get(key) === promise) inflight.delete(key)
  })
  return promise
}

/** Test helper. */
export function resetSessionGroupRetries() {
  inflight.clear()
}
