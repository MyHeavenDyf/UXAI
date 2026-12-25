/** M13 native-agent UI formatting helpers (kept pure for tests). */

/** Elapsed wall time between two timestamps, or from `from` to now. */
export function formatElapsed(from: number | undefined, to: number | undefined) {
  if (from === undefined) return ""
  const ms = Math.max(0, (to ?? Date.now()) - from)
  if (ms < 1_000) return `${ms}ms`
  if (ms < 60_000) return `${Math.round(ms / 1_000)}s`
  return `${Math.round(ms / 60_000)}m`
}

/** Redact credentials from job output before it is cached or shown. */
export function redactSensitive(value: string) {
  return value
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/((?:token|secret|password|api[_-]?key)\s*[=:]\s*)[^\s]+/gi, "$1[redacted]")
}
