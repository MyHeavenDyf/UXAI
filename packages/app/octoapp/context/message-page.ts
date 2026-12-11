/** Validate before updating caches: an unsuccessful response is never an empty session. */
export function requireMessagePage<T>(result: { data?: T[]; error?: unknown; response: Response }, sessionID: string) {
  if (!result.response.ok || result.error !== undefined) {
    throw new Error(`Failed to load messages for ${sessionID} (HTTP ${result.response.status})`)
  }
  if (!Array.isArray(result.data)) {
    throw new Error(`Invalid message page for ${sessionID} (HTTP ${result.response.status})`)
  }
  return result.data
}
