const MAX_LENGTH = 500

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

/**
 * Redact secret-bearing ModelStatus config fields before returning config over
 * HTTP (GET/UPDATE responses and any config export surface). Never mutates.
 */
export function config<T>(input: T): T {
  const root = record(input)
  const modelStatus = root ? record(root.model_status) : undefined
  const ascend = modelStatus ? record(modelStatus.ascend) : undefined
  if (!root || !modelStatus || !ascend) return input

  const nextAscend: Record<string, unknown> = { ...ascend }
  if (typeof ascend.api_key === "string" && ascend.api_key !== "") nextAscend.api_key = "***"
  const rawHeaders = record(ascend.headers)
  if (rawHeaders) nextAscend.headers = headers(rawHeaders as Record<string, string>)
  if (typeof ascend.summary_url === "string") nextAscend.summary_url = url(ascend.summary_url)

  return {
    ...root,
    model_status: { ...modelStatus, ascend: nextAscend },
  } as T
}

export * as Redact from "./redact"
