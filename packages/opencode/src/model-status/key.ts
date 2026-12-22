const SEPARATOR = "::"

/**
 * Stable model identity.
 *
 * `providerID` never contains `::` (custom provider ids are validated against
 * `/^[a-z0-9][a-z0-9-_]*$/`), and the model id is percent-encoded so it can
 * never contain the separator either. That makes the key reversible.
 *
 * Callers using the key as a URL path segment must `encodeURIComponent` it.
 */
export function make(providerID: string, modelID: string): string {
  return `${providerID}${SEPARATOR}${encodeURIComponent(modelID)}`
}

export interface Parsed {
  providerID: string
  modelID: string
}

export function parse(modelKey: string): Parsed | undefined {
  const index = modelKey.indexOf(SEPARATOR)
  if (index <= 0) return undefined
  const encoded = modelKey.slice(index + SEPARATOR.length)
  if (!encoded) return undefined
  try {
    return { providerID: modelKey.slice(0, index), modelID: decodeURIComponent(encoded) }
  } catch {
    return undefined
  }
}

/**
 * Provider instance identity. The config and auth stores are keyed by
 * providerID only (one config + one credential per providerID), so the
 * instance id is the provider id itself. See DECISIONS D-02.
 */
export function providerInstanceId(providerID: string): string {
  return providerID
}

export const SEPARATOR_LENGTH = SEPARATOR.length

export * as ModelKey from "./key"
