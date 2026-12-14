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
 * Sources:
 *   OCTO_DSH_SOURCE  node_modules directory containing @deepseek-ai/dsh
 *                    (default: ~/dsh-spikes/S1/a/node_modules)
 *   OCTO_NODE_BIN    Node >= 24.9 binary (default: /usr/local/bin/node)
 *
 * Run: bun packages/desktop/scripts/stage-runtime-resources.ts
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

const DESKTOP = resolve(import.meta.dir, "..")
const RESOURCES = join(DESKTOP, "resources")
const DSH_DEST = join(RESOURCES, "dsh")
const NODE_DEST = join(RESOURCES, "node")
const MANIFEST = join(RESOURCES, "runtime-manifest.json")

const dshSource = resolve(process.env.OCTO_DSH_SOURCE ?? join(homedir(), "dsh-spikes", "S1", "a", "node_modules"))
const nodeSource = resolve(process.env.OCTO_NODE_BIN ?? "/usr/local/bin/node")

if (!existsSync(join(dshSource, "@deepseek-ai", "dsh", "lib", "bin.js"))) {
  console.error(`stage-runtime: no DSH install at ${dshSource} (set OCTO_DSH_SOURCE)`)
  process.exit(1)
}
if (!existsSync(nodeSource)) {
  console.error(`stage-runtime: no Node binary at ${nodeSource} (set OCTO_NODE_BIN)`)
  process.exit(1)
}

const nodeVersion = JSON.parse(
  (await import("node:child_process")).execFileSync(nodeSource, ["-p", "JSON.stringify(process.versions.node)"]).toString(),
) as string
const [major, minor] = nodeVersion.split(".").map(Number)
if (major! < 24 || (major === 24 && minor! < 9)) {
  console.error(`stage-runtime: DSH needs Node >= 24.9, ${nodeSource} is ${nodeVersion}`)
  process.exit(1)
}

const dshPkg = JSON.parse(readFileSync(join(dshSource, "@deepseek-ai", "dsh", "package.json"), "utf-8")) as {
  version: string
}

// A previous staging run is replaced wholesale so a stale pnpm store cannot leak.
rmSync(DSH_DEST, { recursive: true, force: true })
rmSync(NODE_DEST, { recursive: true, force: true })
mkdirSync(DSH_DEST, { recursive: true })
mkdirSync(join(NODE_DEST, "bin"), { recursive: true })

console.log(`stage-runtime: copying DSH ${dshPkg.version} from ${dshSource}`)
cpSync(dshSource, join(DSH_DEST, "node_modules"), { recursive: true, verbatimSymlinks: true })
cpSync(nodeSource, join(NODE_DEST, "bin", "node"))
chmodSync(join(NODE_DEST, "bin", "node"), 0o755)

const pluginRoots = [
  "octo-runtime",
  "octo-model-bridge",
  "octo-tool-bridge",
  "octo-mcp-bridge",
  "octo-agent-presets",
  "octo-task-bridge",
  "octo-agent-persona",
]
const pluginSource = join(DESKTOP, "..")
const bundledPlugins = pluginRoots.filter((name) => existsSync(join(pluginSource, name, "index.js")))
if (bundledPlugins.length !== pluginRoots.length) {
  console.error(`stage-runtime: missing plugin packages: ${pluginRoots.filter((name) => !bundledPlugins.includes(name))}`)
  process.exit(1)
}

writeFileSync(
  MANIFEST,
  JSON.stringify(
    {
      dsh: { version: dshPkg.version, bin: join("dsh", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js") },
      node: { version: nodeVersion, bin: join("node", "bin", "node") },
      plugins: bundledPlugins,
      stagedAt: new Date().toISOString(),
    },
    null,
    2,
  ),
)
console.log(`stage-runtime: staged Node ${nodeVersion} + ${bundledPlugins.length} plugins -> ${RESOURCES}`)
console.log(`stage-runtime: manifest ${MANIFEST} (${Math.round(statSync(MANIFEST).size)} bytes)`)

export * as StageRuntimeResources from "./stage-runtime-resources"
