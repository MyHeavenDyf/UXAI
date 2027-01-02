#!/usr/bin/env bun
/**
 * Stage the DeepSeek Harness runtime + a standalone Node 24 into the desktop
 * resources directory (fifth review P0-01).
 *
 * The packaged app cannot resolve a monorepo/pnpm layout, so the runtime is
 * copied into a fixed tree:
 *
 *   resources/dsh/node_modules/@deepseek-ai/dsh/...  (plus the pnpm store)
 *   resources/node/bin/node
 *   resources/runtime-manifest.json
 *
 * Sources (reproducible build: no build-machine-private path is used):
 *   OCTO_DSH_SOURCE  REQUIRED. Extracted node_modules directory containing
 *                    @deepseek-ai/dsh (an ASAR directory cannot be copied).
 *   OCTO_NODE_BIN    Node binary satisfying DSH 0.3's `^24.22.3 || >=26.13.1`
 *                    (default: /usr/local/bin/node)
 *
 * Run: bun packages/desktop/scripts/stage-runtime-resources.ts
 */
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs"
import { join, resolve } from "node:path"

const DESKTOP = resolve(import.meta.dir, "..")
const RESOURCES = join(DESKTOP, "runtime")
const DSH_DEST = join(RESOURCES, "dsh")
const NODE_DEST = join(RESOURCES, "node")
const PNPM_DEST = join(RESOURCES, "pnpm")
const MANIFEST = join(RESOURCES, "runtime-manifest.json")
const LICENSE_SRC = join(DESKTOP, "resources", "licenses")
const LICENSE_DEST = join(RESOURCES, "licenses")
const DOCS = join(DESKTOP, "..", "..", "docs", "goal", "deepseek-harness-migration")
const NOTICES = ["THIRD_PARTY_NOTICES.md", "THIRD_PARTY_PACKAGES.md"]

const dshSourceInput = process.env.OCTO_DSH_SOURCE
if (!dshSourceInput) {
  console.error(
    "stage-runtime: set OCTO_DSH_SOURCE to the extracted node_modules containing @deepseek-ai/dsh (DSH 0.4.0-rc.2)",
  )
  process.exit(1)
}
const dshSource = resolve(dshSourceInput)
// Homebrew nodes are symlinks into the Cellar; copy the real binary so the
// packaged runtime does not point back at the build machine (sixth review P1-08).
const nodeLink = resolve(process.env.OCTO_NODE_BIN ?? "/usr/local/bin/node")
const nodeSource = (() => {
  try {
    return realpathSync(nodeLink)
  } catch {
    return nodeLink
  }
})()

if (!existsSync(join(dshSource, "@deepseek-ai", "dsh", "lib", "bin.js"))) {
  console.error(`stage-runtime: no DSH install at ${dshSource} (set OCTO_DSH_SOURCE)`)
  process.exit(1)
}
// The packaged app ships its own pnpm: DSH's plugin manager resolves `pnpm`
// from PATH, and a machine without a global one could not install a plugin.
const pnpmSource = resolve(process.env.OCTO_PNPM_SOURCE ?? "/usr/local/lib/node_modules/pnpm")
if (!existsSync(join(pnpmSource, "bin", "pnpm.mjs"))) {
  console.error(`stage-runtime: no pnpm at ${pnpmSource} (set OCTO_PNPM_SOURCE)`)
  process.exit(1)
}

if (!existsSync(nodeSource)) {
  console.error(`stage-runtime: no Node binary at ${nodeSource} (set OCTO_NODE_BIN)`)
  process.exit(1)
}

// The staged binary's own facts, not the staging host's: under Rosetta the two
// differ, and the manifest is what afterPack compares with the package target
// (M8 B-07).
const nodeInfo = JSON.parse(
  (
    await import("node:child_process")
  ).execFileSync(nodeSource, ["-p", "JSON.stringify({ version: process.versions.node, platform: process.platform, arch: process.arch })"]).toString(),
) as { version: string; platform: string; arch: string }
const nodeVersion = nodeInfo.version
/** Windows cannot execute a file without the `.exe` suffix. */
const NODE_BIN_NAME = nodeInfo.platform === "win32" ? "node.exe" : "node"
const [major, minor, patch] = nodeVersion.split(".").map(Number)
const supportedNode =
  (major === 24 && (minor! > 22 || (minor === 22 && patch! >= 3))) ||
  major! > 26 ||
  (major === 26 && (minor! > 13 || (minor === 13 && patch! >= 1)))
if (!supportedNode) {
  console.error(`stage-runtime: DSH 0.3 needs Node ^24.22.3 || >=26.13.1, ${nodeSource} is ${nodeVersion}`)
  process.exit(1)
}

const dshPkg = JSON.parse(readFileSync(join(dshSource, "@deepseek-ai", "dsh", "package.json"), "utf-8")) as {
  version: string
}
const pnpmPkg = JSON.parse(readFileSync(join(pnpmSource, "package.json"), "utf-8")) as { version: string }
// Pin the runtime version/arch so a build machine cannot silently ship a
// different DSH or a Node built for another architecture (sixth review P0-02).
const EXPECTED_DSH = process.env.OCTO_DSH_VERSION ?? "0.4.0-rc.2"
if (dshPkg.version !== EXPECTED_DSH) {
  console.error(`stage-runtime: expected DSH ${EXPECTED_DSH}, found ${dshPkg.version} (set OCTO_DSH_VERSION to override)`)
  process.exit(1)
}

const pluginRoots = [
  "octo-runtime",
  "octo-model-bridge",
  "octo-tool-bridge",
  "octo-mcp-bridge",
  "octo-agent-presets",
  "octo-agent-persona",
  "octo-agent-tools",
]
const pluginSource = join(DESKTOP, "..")
const bundledPlugins = pluginRoots.filter((name) => existsSync(join(pluginSource, name, "index.js")))
if (bundledPlugins.length !== pluginRoots.length) {
  console.error(`stage-runtime: missing plugin packages: ${pluginRoots.filter((name) => !bundledPlugins.includes(name))}`)
  process.exit(1)
}


// Skip a clean re-run when the staged tree already matches the sources.
if (existsSync(MANIFEST)) {
  try {
    const current = JSON.parse(readFileSync(MANIFEST, "utf-8")) as {
      dsh?: { version?: string }
      node?: { version?: string; bin?: string }
      arch?: string
      platform?: string
      plugins?: string[]
    }
    const nodeVersion = JSON.parse(
      (await import("node:child_process")).execFileSync(nodeSource, ["-p", "JSON.stringify(process.versions.node)"]).toString(),
    ) as string
    const dshVersion = JSON.parse(readFileSync(join(dshSource, "@deepseek-ai", "dsh", "package.json"), "utf-8")).version as string
    const stagedBin = join(DSH_DEST, "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js")
    const stagedPlugins = JSON.stringify(bundledPlugins)
    if (
      current.dsh?.version === dshVersion &&
      current.node?.version === nodeVersion &&
      // The manifest must describe the staged binary, not the staging host
      // (M8 B-07): a manifest written before platform was recorded has to be
      // restaged, or afterPack cannot enforce the target.
      current.arch === nodeInfo.arch &&
      current.platform === nodeInfo.platform &&
      current.node?.bin === join("node", "bin", NODE_BIN_NAME) &&
      JSON.stringify(current.plugins ?? []) === stagedPlugins &&
      existsSync(stagedBin) &&
      existsSync(join(LICENSE_DEST, "LGPL-3.0.txt")) &&
      NOTICES.every((name) => existsSync(join(RESOURCES, name)))
    ) {
      console.log(`stage-runtime: up to date (DSH ${dshVersion}, Node ${nodeVersion})`)
      process.exit(0)
    }
  } catch {
    // fall through to a full restage
  }
}

// A previous staging run is replaced wholesale so a stale pnpm store cannot leak.
rmSync(DSH_DEST, { recursive: true, force: true })
rmSync(NODE_DEST, { recursive: true, force: true })
mkdirSync(DSH_DEST, { recursive: true })
mkdirSync(join(NODE_DEST, "bin"), { recursive: true })

console.log(`stage-runtime: copying DSH ${dshPkg.version} from ${dshSource}`)
cpSync(dshSource, join(DSH_DEST, "node_modules"), { recursive: true, verbatimSymlinks: true })
cpSync(nodeSource, join(NODE_DEST, "bin", NODE_BIN_NAME))
chmodSync(join(NODE_DEST, "bin", NODE_BIN_NAME), 0o755)

// pnpm travels with the app; the wrapper runs it on the staged Node so the
// plugin manager never has to find a `pnpm` on the user's PATH.
rmSync(PNPM_DEST, { recursive: true, force: true })
mkdirSync(PNPM_DEST, { recursive: true })
cpSync(pnpmSource, PNPM_DEST, { recursive: true, verbatimSymlinks: true })
const pnpmWrapper = join(PNPM_DEST, "bin", "pnpm")
writeFileSync(
  pnpmWrapper,
  [
    "#!/bin/sh",
    'HERE="$(cd "$(dirname "$0")" && pwd)"',
    'RES="$(cd "$HERE/../.." && pwd)"',
    'exec "$RES/node/bin/node" "$HERE/pnpm.mjs" "$@"',
    "",
  ].join("\n"),
)
chmodSync(pnpmWrapper, 0o755)
cpSync(join(dshSource, "@deepseek-ai", "dsh", "LICENSE"), join(DSH_DEST, "LICENSE"))

// Licence texts for the closed runtime (Node itself, plus LGPL/MPL obligations
// of the bundled binaries). The dependency inventory is generated by
// scripts/third-party-notices.mjs and shipped beside them.
rmSync(LICENSE_DEST, { recursive: true, force: true })
cpSync(LICENSE_SRC, LICENSE_DEST, { recursive: true })
for (const name of NOTICES) cpSync(join(DOCS, name), join(RESOURCES, name))

writeFileSync(
  MANIFEST,
  JSON.stringify(
    {
      dsh: { version: dshPkg.version, bin: join("dsh", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js") },
      node: { version: nodeVersion, bin: join("node", "bin", NODE_BIN_NAME), platform: nodeInfo.platform, arch: nodeInfo.arch },
      pnpm: { version: pnpmPkg.version, bin: join("pnpm", "bin", "pnpm") },
      plugins: bundledPlugins,
      licenses: {
        texts: "licenses",
        node: "licenses/NODE-LICENSE.txt",
        dsh: "dsh/LICENSE",
        notices: "THIRD_PARTY_NOTICES.md",
        packages: "THIRD_PARTY_PACKAGES.md",
      },
      platform: nodeInfo.platform,
      arch: nodeInfo.arch,
      stagedAt: new Date().toISOString(),
    },
    null,
    2,
  ),
)
console.log(`stage-runtime: staged Node ${nodeVersion} + ${bundledPlugins.length} plugins -> ${RESOURCES}`)
console.log(`stage-runtime: manifest ${MANIFEST} (${Math.round(statSync(MANIFEST).size)} bytes)`)

export * as StageRuntimeResources from "./stage-runtime-resources"
