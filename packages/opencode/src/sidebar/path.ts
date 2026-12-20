import fs from "node:fs"
import path from "node:path"

export type NormalizePathOptions = {
  platform?: NodeJS.Platform
  cwd?: string
  /** Test seam; the default resolves the existing prefix through native realpath. */
  realpath?: (path: string) => string | undefined
}

export type NormalizedSidebarPath = {
  original: string
  path: string
  pathKey: string
  resolved: boolean
}

function realpathPrefix(value: string): string | undefined {
  let current = value
  const suffix: string[] = []
  for (;;) {
    try {
      const resolved = fs.realpathSync.native(current)
      return suffix.length === 0 ? resolved : path.join(resolved, ...suffix.reverse())
    } catch {
      const parent = path.dirname(current)
      if (parent === current) return undefined
      suffix.push(path.basename(current))
      current = parent
    }
  }
}

// The server keeps the user-visible path untouched and only uses pathKey for
// identity/dedup. Windows keys are case-insensitive; POSIX keys keep the case
// returned by realpath so case-sensitive volumes remain distinct.
export function normalizeSidebarPath(
  input: string,
  options: NormalizePathOptions = {},
): NormalizedSidebarPath {
  const platform = options.platform ?? process.platform
  const pathApi = platform === "win32" ? path.win32 : path.posix
  const syntax = pathApi.isAbsolute(input)
    ? pathApi.normalize(input)
    : pathApi.resolve(options.cwd ?? process.cwd(), input)
  const pathValue =
    syntax.length > 1 &&
    !/^[A-Za-z]:[\\/]$/.test(syntax) &&
    (syntax.endsWith("/") || syntax.endsWith("\\"))
      ? syntax.slice(0, -1)
      : syntax

  const resolver =
    options.realpath ?? (platform === process.platform ? (value: string) => realpathPrefix(value) : undefined)
  const resolved = resolver?.(pathValue)
  const exists = platform === process.platform ? fs.existsSync(pathValue) : resolved !== undefined
  const canonical = resolved ?? pathValue
  const pathKey =
    platform === "win32"
      ? canonical
          .replaceAll("/", "\\")
          .toLowerCase()
          .replace(/^([a-z]):/, (_, drive: string) => `${drive.toUpperCase()}:`)
      : canonical

  return {
    original: input,
    path: pathValue,
    pathKey,
    resolved: resolved !== undefined && exists,
  }
}

export * as SidebarPath from "./path"
