const MAX_LENGTH = 500
const REDACTED = "***"

const SENSITIVE_QUERY = /([?&](?:key|api[_-]?key|token|access[_-]?token|secret|signature|password|auth)=)[^&\s"']+/gi
const AUTH_SCHEME = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi
const PREFIXED_TOKEN = /\b(?:sk|rk|pk|ak)-[A-Za-z0-9_-]{8,}/g
const HEADER_LINE =
  /((?:authorization|proxy-authorization|x-api-key|api-key|cookie|set-cookie|uiplustoken|x-auth-token|octo-authorization|ascend-authorization)\s*[:=]\s*)([^\r\n]+)/gi

const SENSITIVE_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "x-api-key",
  "api-key",
  "cookie",
  "set-cookie",
  "uiplustoken",
  "x-auth-token",
  "octo-authorization",
  "ascend-authorization",
])

function mask(value: string): string {
  return `${value.slice(0, 6)}***${value.slice(-2)} (${value.length} chars)`
}

function isMaskedValue(value: string): boolean {
  return /^.{0,6}\*\*\*.* \(\d+ chars\)$/s.test(value)
}

function isMaskedUrl(value: string): boolean {
  return /([?&](?:key|api[_-]?key|token|access[_-]?token|secret|signature|password|auth)=\*\*\*)/i.test(value)
}

/** Redact secrets from free-form error text. Never returns more than MAX_LENGTH chars. */
export function text(input: string | undefined): string | undefined {
  if (input === undefined) return undefined
  const redacted = input
    .replace(HEADER_LINE, (_match, prefix: string, value: string) => `${prefix}${mask(value)}`)
    .replace(AUTH_SCHEME, (_match, scheme: string) => `${scheme} ***`)
    .replace(PREFIXED_TOKEN, "***")
    .replace(SENSITIVE_QUERY, "$1***")
  return redacted.length > MAX_LENGTH ? `${redacted.slice(0, MAX_LENGTH)}…` : redacted
}

export function headers(input: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!input) return undefined
  return Object.fromEntries(
    Object.entries(input).map(([key, value]) => [key, SENSITIVE_HEADERS.has(key.toLowerCase()) ? mask(value) : value]),
  )
}

export function url(input: string): string {
  return input.replace(SENSITIVE_QUERY, "$1***")
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function redactSource(input: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...input }
  if (typeof next.api_key === "string" && next.api_key !== "") next.api_key = REDACTED
  const rawHeaders = record(next.headers)
  if (rawHeaders) next.headers = headers(rawHeaders as Record<string, string>)
  if (typeof next.summary_url === "string") next.summary_url = url(next.summary_url)
  return next
}

function restoreSource(
  incoming: Record<string, unknown>,
  existing: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...incoming }
  if (typeof next.api_key === "string") {
    if (next.api_key === REDACTED) {
      // Omit the field from the update patch so the stored secret is untouched.
      delete next.api_key
    } else if (next.api_key === "") {
      // Keep "" as an explicit override that clears a lower-priority config file.
    }
  }
  if (typeof next.summary_url === "string") {
    if (
      isMaskedUrl(next.summary_url) ||
      (typeof existing.summary_url === "string" && next.summary_url === url(existing.summary_url))
    ) {
      delete next.summary_url
    }
  }
  const incomingHeaders = record(next.headers)
  if (incomingHeaders) {
    const existingHeaders = record(existing.headers)
    const restoredHeaders: Record<string, unknown> = { ...incomingHeaders }
    for (const [key, value] of Object.entries(restoredHeaders)) {
      if (typeof value !== "string" || value === "") continue
      if (SENSITIVE_HEADERS.has(key.toLowerCase()) && isMaskedValue(value)) {
        delete restoredHeaders[key]
        continue
      }
      const existingKey = existingHeaders
        ? Object.keys(existingHeaders).find((candidate) => candidate.toLowerCase() === key.toLowerCase())
        : undefined
      const existingValue = existingKey ? existingHeaders?.[existingKey] : undefined
      if (typeof existingValue === "string") {
        const maskedExisting = headers({ [key]: existingValue })?.[key]
        if (maskedExisting !== existingValue && value === maskedExisting) {
          // Omit the masked header so the stored value is preserved.
          delete restoredHeaders[key]
        }
      }
    }
    if (Object.keys(restoredHeaders).length > 0) next.headers = restoredHeaders
    else delete next.headers
  }
  return next
}

/**
 * Redact secret-bearing ModelStatus config fields before returning config over
 * HTTP (GET/UPDATE responses and any config export surface). Never mutates.
 */
export function config<T>(input: T): T {
  const root = record(input)
  const modelStatus = root ? record(root.model_status) : undefined
  const ascend = modelStatus ? record(modelStatus.ascend) : undefined
  if (!root || !modelStatus || !ascend) return input

  const nextAscend = redactSource(ascend)
  const originSources = record(ascend.origin_sources)
  if (originSources) {
    const nextSources: Record<string, unknown> = {}
    for (const [origin, value] of Object.entries(originSources)) {
      const source = record(value)
      nextSources[origin] = source ? redactSource(source) : value
    }
    nextAscend.origin_sources = nextSources
  }

  return {
    ...root,
    model_status: { ...modelStatus, ascend: nextAscend },
  } as T
}

/**
 * Restore redacted secrets when a client submits a config previously obtained
 * from GET. "***" preserves the stored secret; "" clears it; a new value
 * replaces it. Applies to both top-level Ascend fields and origin_sources.
 */
export function restoreConfig<T>(incoming: T, existing: T): T {
  const root = record(incoming)
  const existingRoot = record(existing)
  const modelStatus = root ? record(root.model_status) : undefined
  const existingModelStatus = existingRoot ? record(existingRoot.model_status) : undefined
  const ascend = modelStatus ? record(modelStatus.ascend) : undefined
  const existingAscend = existingModelStatus ? record(existingModelStatus.ascend) : undefined
  if (!root || !modelStatus || !ascend) return incoming

  const nextAscend = restoreSource(ascend, existingAscend ?? {})
  const originSources = record(ascend.origin_sources)
  if (originSources) {
    const existingSources = existingAscend ? record(existingAscend.origin_sources) : undefined
    const nextSources: Record<string, unknown> = {}
    for (const [origin, value] of Object.entries(originSources)) {
      const source = record(value)
      const existingSource = existingSources ? record(existingSources[origin]) : undefined
      const restored = source ? restoreSource(source, existingSource ?? {}) : value
      if (record(restored) && Object.keys(restored as Record<string, unknown>).length === 0) continue
      nextSources[origin] = restored
    }
    if (Object.keys(nextSources).length > 0) nextAscend.origin_sources = nextSources
    else delete nextAscend.origin_sources
  }

  return {
    ...root,
    model_status: { ...modelStatus, ascend: nextAscend },
  } as T
}

export * as Redact from "./redact"
