import { join } from "node:path"
import { existsSync, readFileSync } from "node:fs"

/**
 * DeepSeek Harness runtime environment for the desktop sidecar (phase 8.5).
 *
 * The runtime never runs inside Electron's Node: Electron 42 is outside DSH's
 * supported runtime fingerprints (decision D-011, risk R-37), so the sidecar
 * starts DSH as an independent Node child process. This module resolves the
 * environment the sidecar needs and refuses to enable the switch when the
 * pieces are missing, so a packaged build falls back to the in-tree runtime
 * instead of failing at startup.
 */
export type RuntimeEnvOptions = {
  /** Electron `userData` directory; the isolated DSH home lives below it. */
  userDataPath: string
  /** Environment to read explicit overrides from (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv
  /** Electron `process.resourcesPath`, where a bundled runtime would live. */
  resourcesPath?: string
  /** Electron's own executable; never usable as the DSH Node runtime. */
  electronExecPath?: string
  /** Injectable existence check for tests. */
  exists?: (path: string) => boolean
  /** Platform the app runs on (defaults to this process's); injectable for tests. */
  platform?: NodeJS.Platform
}

export type RuntimeEnvResult = {
  enabled: boolean
  /** Entries to merge into the sidecar environment; empty when disabled. */
  env: Record<string, string>
  /** Why the switch stayed off; undefined when enabled. */
  reason?: string
}

const IN_TREE_VALUES = new Set(["in-tree", "intree", "legacy", "off", "false", "0"])

const BUNDLED_DSH_BIN = ["dsh", "lib", "bin.js"] as const

/** Windows cannot execute a file without the `.exe` suffix (M8 B-07). */
const bundledNodeBin = (platform: NodeJS.Platform) => ["node", "bin", platform === "win32" ? "node.exe" : "node"] as const

export function resolveRuntimeEnv(options: RuntimeEnvOptions): RuntimeEnvResult {
  const env = options.env ?? process.env
  const exists = options.exists ?? existsSync
  const platform = options.platform ?? process.platform

  // DeepSeek Harness is the default backend (D-062); the legacy in-tree loop is
  // an explicit compatibility / rollback switch.
  const mode = env.OPENCODE_RUNTIME?.trim().toLowerCase()
  if (mode !== undefined && IN_TREE_VALUES.has(mode)) {
    return { enabled: false, env: {}, reason: `OPENCODE_RUNTIME=${mode} selects the legacy in-tree loop` }
  }

  // A test/packaging override keeps the resolution logic identical without an
  // actual installer (the UI E2E points this at `packages/desktop/resources`).
  const resourcesPath = env.OPENCODE_RESOURCES_PATH ?? options.resourcesPath
  // The staged tree records the exact entry points (`dsh/node_modules/...`), so
  // the manifest wins over the legacy flat guess.
  const manifest = (() => {
    if (!resourcesPath) return undefined
    const file = join(resourcesPath, "runtime-manifest.json")
    if (!exists(file)) return undefined
    try {
      return JSON.parse(readFileSync(file, "utf-8")) as {
        dsh?: { bin?: unknown }
        node?: { bin?: unknown }
        platform?: unknown
      }
    } catch {
      return undefined
    }
  })()
  // A manifest written by another platform's staging run describes a runtime
  // this app cannot execute; the switch stays off instead of half-booting.
  if (typeof manifest?.platform === "string" && manifest.platform !== platform) {
    return { enabled: false, env: {}, reason: `the bundled runtime is for ${manifest.platform}, this app runs on ${platform}` }
  }
  // Only a string is a usable path: a malformed manifest must not throw here.
  const manifestDshBin = typeof manifest?.dsh?.bin === "string" ? manifest.dsh.bin : undefined
  const manifestNodeBin = typeof manifest?.node?.bin === "string" ? manifest.node.bin : undefined
  const dshBin =
    env.OPENCODE_RUNTIME_DSH_BIN ??
    (resourcesPath && manifestDshBin ? join(resourcesPath, manifestDshBin) : undefined) ??
    (resourcesPath ? join(resourcesPath, ...BUNDLED_DSH_BIN) : undefined)
  if (!dshBin) return { enabled: false, env: {}, reason: "no DSH entry point (set OPENCODE_RUNTIME_DSH_BIN)" }
  if (!env.OPENCODE_RUNTIME_DSH_BIN && !exists(dshBin)) {
    return { enabled: false, env: {}, reason: `bundled DSH entry point is missing: ${dshBin}` }
  }

  // Electron's Node cannot host DSH; an explicit override wins, then a bundled
  // Node, then whatever `node` resolves to on PATH (the runtime verifies the
  // version before spawning).
  const nodeBin =
    env.OPENCODE_RUNTIME_NODE_BIN ??
    env.OCTO_NODE_BIN ??
    (resourcesPath && manifestNodeBin && exists(join(resourcesPath, manifestNodeBin))
      ? join(resourcesPath, manifestNodeBin)
      : resourcesPath && exists(join(resourcesPath, ...bundledNodeBin(platform)))
        ? join(resourcesPath, ...bundledNodeBin(platform))
        : "node")
  if (options.electronExecPath && nodeBin === options.electronExecPath) {
    return { enabled: false, env: {}, reason: "the DSH Node runtime must not be Electron's own executable" }
  }

  // The routed model is resolved by the sidecar from the user's configuration
  // (`model: provider/model`), so a clean installation does not need runtime
  // environment variables (P0-01); an explicit override still wins.
  const provider = env.OPENCODE_RUNTIME_PROVIDER
  const model = env.OPENCODE_RUNTIME_MODEL
  const pluginRoot =
    env.OPENCODE_RUNTIME_PLUGIN_ROOT ??
    (resourcesPath && exists(join(resourcesPath, "runtime-plugins"))
      ? join(resourcesPath, "runtime-plugins")
      : undefined)

  return {
    enabled: true,
    env: {
      OPENCODE_RUNTIME: "dsh",
      OPENCODE_RUNTIME_DSH_BIN: dshBin,
      // Isolated DSH home: never the user's real harness data directory.
      OPENCODE_RUNTIME_DSH_HOME: env.OPENCODE_RUNTIME_DSH_HOME ?? join(options.userDataPath, "dsh"),
      OPENCODE_RUNTIME_PROFILE: env.OPENCODE_RUNTIME_PROFILE ?? "octo",
      OPENCODE_RUNTIME_NODE_BIN: nodeBin,
      ...(pluginRoot === undefined ? {} : { OPENCODE_RUNTIME_PLUGIN_ROOT: pluginRoot }),
      ...(provider === undefined ? {} : { OPENCODE_RUNTIME_PROVIDER: provider }),
      ...(model === undefined ? {} : { OPENCODE_RUNTIME_MODEL: model }),
    },
  }
}
