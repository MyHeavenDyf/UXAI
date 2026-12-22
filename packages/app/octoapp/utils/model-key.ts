const SEPARATOR = "::"

/**
 * Stable model identity, identical to the server implementation
 * (`packages/opencode/src/model-status/key.ts`).
 *
 * `providerID` never contains `::` and the model id is percent-encoded, so the
 * key is reversible. Callers using it as a URL path segment must
 * `encodeURIComponent` it again.
 */
export function modelKey(providerID: string, modelID: string): string {
  return `${providerID}${SEPARATOR}${encodeURIComponent(modelID)}`
}

export interface ParsedModelKey {
  providerID: string
  modelID: string
}

export function parseModelKey(key: string): ParsedModelKey | undefined {
  const index = key.indexOf(SEPARATOR)
  if (index <= 0) return undefined
  const encoded = key.slice(index + SEPARATOR.length)
  if (!encoded) return undefined
  try {
    return { providerID: key.slice(0, index), modelID: decodeURIComponent(encoded) }
  } catch {
    return undefined
  }
}
