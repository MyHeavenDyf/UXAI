export type PluginInspectionSource = "manual" | "local" | "conversation" | "market"

export type PluginInspectionIdentityInput = {
  directory: string
  source: PluginInspectionSource
  spec: string
  registry?: string | null
  sourceRef?: string
}

/**
 * Identity of the source a plugin inspection belongs to. A DSH profile is
 * derived from the workspace directory, so the directory is part of the
 * identity: changing the workspace/profile must never reuse the old result.
 */
export function pluginInspectionIdentity(input: PluginInspectionIdentityInput) {
  return [
    input.directory,
    input.source,
    input.spec.trim(),
    (input.registry ?? "").trim(),
    (input.sourceRef ?? "").trim(),
  ].join("\n")
}

export function isPluginInspectionCurrent(expected: string, current: string | undefined) {
  return expected.length > 0 && current !== undefined && expected === current
}
