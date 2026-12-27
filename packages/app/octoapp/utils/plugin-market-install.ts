export type PluginMarketInstallCandidate = {
  name: string
  version?: string
  target: string
  registry?: string
}

export type PluginMarketToolResult = {
  name: string
  done: boolean
  output?: string
}

/**
 * M15 T2.3: read the structured install target from a native plugin_market
 * result. Market titles and descriptions are third-party text; only the
 * native `install.target`/`registry` fields are used, and the user still
 * confirms in the native settings page.
 */
export function pluginMarketInstallCandidates(
  results: ReadonlyArray<PluginMarketToolResult>,
): PluginMarketInstallCandidate[] {
  const candidates: PluginMarketInstallCandidate[] = []
  const seen = new Set<string>()
  const addVersion = (record: Record<string, unknown>, version: unknown) => {
    if (typeof version !== "object" || version === null) return
    const entry = version as Record<string, unknown>
    const install = entry.install
    if (typeof install !== "object" || install === null) return
    const target = (install as Record<string, unknown>).target
    if (typeof target !== "string") return
    const registry = (install as Record<string, unknown>).registry
    const name = typeof record.name === "string" ? record.name : target
    const versionText = typeof entry.version === "string" ? entry.version : undefined
    const key = `${target}\u0000${typeof registry === "string" ? registry : ""}`
    if (seen.has(key)) return
    seen.add(key)
    candidates.push({
      name,
      ...(versionText === undefined ? {} : { version: versionText }),
      target,
      ...(typeof registry === "string" ? { registry } : {}),
    })
  }
  const addEntry = (entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return
    const record = entry as Record<string, unknown>
    if (Array.isArray(record.versions)) {
      for (const version of record.versions) addVersion(record, version)
      return
    }
    addVersion(record, record.defaultVersion)
  }
  for (const result of results) {
    if (result.name !== "plugin_market" || !result.done || !result.output) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(result.output)
    } catch {
      continue
    }
    if (typeof parsed !== "object" || parsed === null) continue
    const record = parsed as Record<string, unknown>
    if (Array.isArray(record.entries)) for (const entry of record.entries) addEntry(entry)
    if (Array.isArray(record.versions)) addEntry(record)
  }
  return candidates
}
