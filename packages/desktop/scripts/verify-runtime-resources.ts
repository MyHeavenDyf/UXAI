#!/usr/bin/env bun
/**
 * Validate the packaged DSH/Node resources before `electron-builder` runs
 * (fifth review P0-01). A packaged build with a missing runtime would fall back
 * to the in-tree loop at startup; failing the build is the honest outcome.
 *
 * Run: bun packages/desktop/scripts/verify-runtime-resources.ts
 */
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

const DESKTOP = resolve(import.meta.dir, "..")
const RESOURCES = join(DESKTOP, "runtime")
const MANIFEST = join(RESOURCES, "runtime-manifest.json")
const OPENCODE_DIST = join(DESKTOP, "..", "opencode", "dist", "node")

const problems: string[] = []

if (!existsSync(MANIFEST)) {
  problems.push(`missing runtime manifest: ${MANIFEST} (run scripts/stage-runtime-resources.ts)`)
} else {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf-8")) as {
    dsh?: { bin?: string; version?: string }
    node?: { bin?: string; version?: string }
    plugins?: string[]
    licenses?: { node?: string; dsh?: string; notices?: string; packages?: string }
    arch?: string
    platform?: string
  }
  if (!manifest.dsh?.bin || !existsSync(join(RESOURCES, manifest.dsh.bin))) problems.push("missing DSH bin")
  if (!manifest.node?.bin || !existsSync(join(RESOURCES, manifest.node.bin))) problems.push("missing Node bin")
  if (manifest.arch !== process.arch) problems.push(`runtime arch ${manifest.arch} != host ${process.arch}`)
  if (manifest.platform !== undefined && manifest.platform !== process.platform) {
    problems.push(`runtime platform ${manifest.platform} != host ${process.platform}`)
  }
  for (const [label, file] of Object.entries(manifest.licenses ?? {})) {
    if (typeof file !== "string") continue
    if (file === "licenses") continue
    if (!existsSync(join(RESOURCES, file))) problems.push(`missing license asset ${label}: ${file}`)
  }
  for (const plugin of manifest.plugins ?? []) {
    if (!existsSync(join(OPENCODE_DIST, "runtime-plugins", plugin, "index.js"))) {
      problems.push(`missing bundled plugin ${plugin} (run packages/opencode build-node)`)
    }
  }
}

if (problems.length > 0) {
  console.error("verify-runtime-resources: FAILED")
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}
console.log("verify-runtime-resources: ok")
