import type { RuntimePluginChangeResult } from "./runtime-composition"

/**
 * What to tell the user about a failed plugin installation, and what they can do next.
 *
 * DSH classifies the failed package run (`packageResult.kind`), where the run got
 * stuck (`failedAt`) and which dependency scripts await approval
 * (`pendingBuilds`). This turns those facts into one sentence and the actions
 * that can actually help, following DSH's own install dialog.
 */
export type PluginInstallFailureView = {
  /** i18n key of the one-line reason. */
  reason: string
  /** The raw diagnostic, for the "details" block. */
  detail?: string
  retry: boolean
  /** Another registry may have the package: open the source picker. */
  changeRegistry: boolean
  /** The public China mirror can serve this registry package. */
  useMirror: boolean
  /** Dependency build scripts pnpm held back; approving them retries the install. */
  approveBuilds: string[]
}

const KIND_REASON: Record<string, string> = {
  "pnpm-missing": "settings.plugins.install.failure.pnpm-missing",
  timeout: "settings.plugins.install.failure.timeout",
  "not-found": "settings.plugins.install.failure.not-found",
  "no-matching-version": "settings.plugins.install.failure.no-matching-version",
  network: "settings.plugins.install.failure.network",
  "disk-full": "settings.plugins.install.failure.disk-full",
  permission: "settings.plugins.install.failure.permission",
  "build-blocked": "settings.plugins.install.failure.build-blocked",
  integrity: "settings.plugins.install.failure.integrity",
}

const CODE_REASON: Record<string, string> = {
  "incompatible-version": "settings.plugins.install.failure.incompatible",
  "unsupported-platform": "settings.plugins.install.failure.unsupported-platform",
  "not-a-bundle": "settings.plugins.inspect.notBundle",
}

/** A registry package name (`pkg`, `@scope/pkg`, with an optional version), as opposed to a path, URL or tarball. */
const isRegistrySpec = (spec: string) => /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*(@[^/\s]*)?$/i.test(spec.trim())

export function pluginInstallFailure(
  result: RuntimePluginChangeResult,
  spec: string,
  mirrorRegistry: string | undefined,
): PluginInstallFailureView {
  const detail = result.error?.diagnostic ?? result.packageResult?.output ?? undefined
  const approveBuilds = result.pendingBuilds ?? []
  const kind = result.packageResult?.kind
  const reason =
    KIND_REASON[kind ?? ""] ??
    CODE_REASON[result.error?.code ?? ""] ??
    "settings.plugins.install.failure.unknown"
  return {
    reason,
    ...(detail === undefined ? {} : { detail }),
    retry: true,
    changeRegistry: result.failedAt === "registry",
    // The mirror serves registry packages; it cannot stand in for a Git host or a path.
    useMirror:
      mirrorRegistry !== undefined && isRegistrySpec(spec) && result.failedAt === "registry" && kind !== "not-found",
    approveBuilds,
  }
}

/** Whether a version string carries a prerelease tag (`1.0.0-beta.1`), as opposed to a release. */
export const isPrereleaseVersion = (version: string) => /-[0-9A-Za-z.-]+$/.test(version)

/** `1735689600` → the user's calendar date; invalid input yields `undefined`. */
export function formatPublishDate(timestamp: number | undefined, locale: string): string | undefined {
  if (timestamp === undefined || !Number.isFinite(timestamp) || timestamp <= 0) return undefined
  return new Intl.DateTimeFormat(locale, { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(timestamp * 1000))
}
